// Server World bridge tests (worm#111): the client half of the Living World
// bridge. The server (src/world_sim.rs) evolves the ledger + feed lazily and
// serves them in the `living` block of GET /api/world/:theme; this suite pins
// the client hydration contract:
//   (1) server ledger entries apply through the ledger store's own
//       normalizeStoredMutation (v:1 gate, kind vocabulary, slot bounds),
//   (2) id dedup makes repeated syncs idempotent,
//   (3) server-evicted ids are pruned from the seen-set (bounded, never
//       re-applies an entry the server no longer serves),
//   (4) feed rows become chronicle events via makeEvent (same kind/data
//       vocabulary the client already renders),
//   (5) fail-open: no server / bad response / missing living block leaves the
//       client-only Living World untouched,
//   (6) sandbox off ⇒ the sync is idle (offline/client-only fallback).
import test from "node:test";
import assert from "node:assert/strict";
import {
  SERVER_WORLD_SYNC_MS, livingBlock, ledgerEntries, feedRows,
  hydrateLedger, hydrateFeed, createServerWorldSync,
} from "../src/server-world.js";
import { createWorldLedger } from "../src/world-ledger.js";
import { createChronicle } from "../src/chronicle.js";

const SEED = 1337;

function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

/** A server ledger entry in the exact wire shape of ledger_entry_wire(). */
function serverEntry(overrides = {}) {
  return {
    v: 1,
    id: "sw-CYBER-100-3x2-0",
    kind: "CONSTRUCT",
    sx: 3,
    sy: 2,
    t: 1000,
    seed: SEED,
    seq: 0,
    data: { bp: "tower" },
    ...overrides,
  };
}

/** A server feed row in the exact wire shape of feed_row_wire(). */
function serverFeedRow(overrides = {}) {
  return {
    id: "sw-CYBER-fe-100-0",
    kind: "WORLD_BUILD",
    x: 24,
    y: 16,
    t: 5000,
    seed: SEED,
    data: { bp: "tower", district: "NE-1" },
    ...overrides,
  };
}

/** A full living block (living_wire shape) with the given entries + rows. */
function livingBlockFixture(entries = [], feed = []) {
  return {
    ledger: { total: entries.length, capacity: 512, entries },
    feed,
    director: { clock: 100, next_at: 240, count: 1, skipped: 0, active_front: null, history: [], caps: { built: 8, damaged: 6, coated: 12 } },
    residents: [{ id: "r1", name: "Vex", archetype: "HERO", state: "WANDER", mood: 0.5, pos: [0, 0], home: [0, 0], visited: 0, sheltered: 0 }],
  };
}

test("livingBlock validates the snapshot shape", () => {
  assert.equal(livingBlock(null), null);
  assert.equal(livingBlock({}), null);
  assert.equal(livingBlock({ living: null }), null);
  assert.equal(livingBlock({ living: "nope" }), null);
  const living = livingBlockFixture();
  assert.equal(livingBlock({ living }), living);
});

test("ledgerEntries / feedRows read the wire arrays defensively", () => {
  assert.deepEqual(ledgerEntries(null), []);
  assert.deepEqual(ledgerEntries({}), []);
  assert.deepEqual(feedRows(null), []);
  const living = livingBlockFixture([serverEntry()], [serverFeedRow()]);
  assert.equal(ledgerEntries(living).length, 1);
  assert.equal(feedRows(living).length, 1);
});

test("hydrateLedger applies server entries through the real store", () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const state = { appliedIds: new Set() };
  const living = livingBlockFixture([serverEntry()]);
  const r = hydrateLedger(living, ledger, state);
  assert.equal(r.applied, 1);
  assert.equal(r.skipped, 0);
  assert.equal(r.serverTotal, 1);
  assert.equal(ledger.list().length, 1);
  assert.equal(ledger.list()[0].id, "sw-CYBER-100-3x2-0");
  assert.equal(state.appliedIds.has("sw-CYBER-100-3x2-0"), true);
});

test("hydrateLedger is idempotent across repeated syncs (id dedup)", () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const state = { appliedIds: new Set() };
  const living = livingBlockFixture([serverEntry()]);
  assert.equal(hydrateLedger(living, ledger, state).applied, 1);
  const again = hydrateLedger(living, ledger, state);
  assert.equal(again.applied, 0);
  assert.equal(again.skipped, 1); // already seen ⇒ skipped, not re-applied
  assert.equal(ledger.list().length, 1); // store unchanged
});

test("hydrateLedger skips malformed entries without throwing", () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const state = { appliedIds: new Set() };
  const bad = [
    serverEntry({ v: 2 }),                       // wrong version
    serverEntry({ id: "sw-CYBER-bad-kind", kind: "TEAPOT" }), // unknown kind
    serverEntry({ id: "sw-CYBER-oob", sx: 40000 }),  // slot out of bounds
    serverEntry({ id: "sw-CYBER-bad-coat", kind: "COAT", data: { surface: "lava" } }),
    null,                                         // not an object at all
    { ...serverEntry(), id: "" },                 // missing id
  ];
  const r = hydrateLedger(livingBlockFixture(bad), ledger, state);
  assert.equal(r.applied, 0);
  assert.equal(r.skipped, bad.length);
  assert.equal(ledger.list().length, 0);
});

test("hydrateLedger prunes ids the server evicted (bounded seen-set)", () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const state = { appliedIds: new Set() };
  const a = serverEntry({ id: "sw-CYBER-a" });
  const b = serverEntry({ id: "sw-CYBER-b" });
  hydrateLedger(livingBlockFixture([a, b]), ledger, state);
  assert.equal(state.appliedIds.size, 2);
  // Server evicts `a` (LEDGER_CAP eviction) ⇒ next sync only serves `b`.
  const r = hydrateLedger(livingBlockFixture([b]), ledger, state);
  assert.equal(r.applied, 0);
  assert.equal(state.appliedIds.has("sw-CYBER-a"), false); // pruned
  assert.equal(state.appliedIds.has("sw-CYBER-b"), true);
  // An evicted id can never be re-sent, so pruning loses no dedup; if it
  // somehow reappeared it would apply fresh (never double-applied while live).
  const re = hydrateLedger(livingBlockFixture([a]), ledger, state);
  assert.equal(re.applied, 1);
});

test("hydrateFeed turns server rows into chronicle events (idempotent)", () => {
  const chron = createChronicle({ storage: memStorage(), capacity: 64 });
  const living = livingBlockFixture([], [serverFeedRow()]);
  const r = hydrateFeed(living, chron, SEED);
  assert.equal(r.applied, 1);
  assert.equal(r.skipped, 0);
  const evs = chron.events().filter((e) => e.id === "sw-CYBER-fe-100-0");
  assert.equal(evs.length, 1);
  assert.equal(evs[0].kind, "WORLD_BUILD");
  assert.equal(evs[0].seed, SEED);
  // Second sync of the same row: chronicle dedups by id ⇒ no duplicate.
  const again = hydrateFeed(living, chron, SEED);
  assert.equal(again.applied, 0);
  assert.equal(again.skipped, 1);
  assert.equal(chron.events().filter((e) => e.id === "sw-CYBER-fe-100-0").length, 1);
});

test("hydrateFeed skips unknown kinds and malformed rows", () => {
  const chron = createChronicle({ storage: memStorage(), capacity: 64 });
  const bad = [
    serverFeedRow({ kind: "WORLD_TEAPOT" }), // not in CHRONICLE_KINDS
    serverFeedRow({ id: "" }),               // missing id
    null,
  ];
  const r = hydrateFeed(livingBlockFixture([], bad), chron, SEED);
  assert.equal(r.applied, 0);
  assert.equal(r.skipped, bad.length);
  assert.equal(chron.events().length, 0);
});

test("hydrateFeed carries World Journal rows into the chronicle (worm#112)", () => {
  const chron = createChronicle({ storage: memStorage(), capacity: 64 });
  const living = livingBlockFixture([], [serverFeedRow({
    id: "sw-CYBER-fe-300-9",
    kind: "WORLD_JOURNAL",
    x: 24,
    y: 16,
    data: {
      resident: "Vex of the Short Cut",
      archetype: "VILLAIN",
      text: "The rain slicks my construct; Meridian idles like a statue.",
      source: "llm",
    },
  })]);
  const r = hydrateFeed(living, chron, SEED);
  assert.equal(r.applied, 1);
  assert.equal(r.skipped, 0);
  const evs = chron.events().filter((e) => e.id === "sw-CYBER-fe-300-9");
  assert.equal(evs.length, 1);
  assert.equal(evs[0].kind, "WORLD_JOURNAL");
  assert.equal(evs[0].data.resident, "Vex of the Short Cut");
  assert.equal(evs[0].data.text, "The rain slicks my construct; Meridian idles like a statue.");
  assert.equal(evs[0].data.source, "llm");
  // Idempotent on re-sync (chronicle dedups by id).
  const again = hydrateFeed(living, chron, SEED);
  assert.equal(again.applied, 0);
  assert.equal(chron.events().filter((e) => e.id === "sw-CYBER-fe-300-9").length, 1);
});

test("createServerWorldSync hydrates ledger + feed end to end", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const chron = createChronicle({ storage: memStorage(), capacity: 64 });
  const game = {
    sandbox: true,
    seed: SEED,
    env: { theme: "CYBER" },
    ledger,
    chron,
  };
  const snapshot = { theme: "CYBER", seed: SEED, living: livingBlockFixture([serverEntry()], [serverFeedRow()]) };
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    assert.match(url, /^\/api\/world\/CYBER\?seed=1337$/);
    return { ok: true, status: 200, json: async () => snapshot };
  };
  const sync = createServerWorldSync({ game, fetchImpl });
  await sync.syncNow();
  assert.equal(calls, 1);
  assert.equal(sync.state.ok, true);
  assert.equal(sync.state.syncs, 1);
  assert.equal(sync.state.appliedLedger, 1);
  assert.equal(sync.state.appliedFeed, 1);
  assert.equal(ledger.list().length, 1);
  assert.equal(chron.events().filter((e) => e.id === "sw-CYBER-fe-100-0").length, 1);
  // Director/resident summaries ride along for HUD/debug probes.
  assert.equal(sync.state.living.director.clock, 100);
  assert.equal(sync.state.living.residents.length, 1);
  assert.equal(sync.state.living.ledgerTotal, 1);
  // Idempotent second sync: nothing new applied.
  await sync.syncNow();
  assert.equal(sync.state.syncs, 2);
  assert.equal(sync.state.appliedLedger, 1);
  assert.equal(sync.state.appliedFeed, 1);
  assert.equal(ledger.list().length, 1);
});

test("createServerWorldSync fails open: errors leave the client world untouched", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const chron = createChronicle({ storage: memStorage(), capacity: 64 });
  const game = { sandbox: true, seed: SEED, env: { theme: "CYBER" }, ledger, chron };

  // (a) network failure
  let sync = createServerWorldSync({ game, fetchImpl: async () => { throw new Error("ECONNREFUSED"); } });
  await sync.syncNow();
  assert.equal(sync.state.ok, false);
  assert.match(sync.state.error, /ECONNREFUSED/);
  assert.equal(ledger.list().length, 0);

  // (b) non-200
  sync = createServerWorldSync({ game, fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }) });
  await sync.syncNow();
  assert.equal(sync.state.ok, false);
  assert.match(sync.state.error, /HTTP 503/);

  // (c) snapshot without a living block (older server) ⇒ fail-open, no throw
  sync = createServerWorldSync({ game, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ theme: "CYBER" }) }) });
  await sync.syncNow();
  assert.equal(sync.state.ok, false);
  assert.match(sync.state.error, /no living block/);
  assert.equal(ledger.list().length, 0);
  assert.equal(chron.events().length, 0);

  // (d) recovery: a good snapshot after failures still hydrates cleanly
  const snapshot = { living: livingBlockFixture([serverEntry()], [serverFeedRow()]) };
  sync = createServerWorldSync({ game, fetchImpl: async () => ({ ok: true, status: 200, json: async () => snapshot }) });
  await sync.syncNow();
  assert.equal(sync.state.ok, true);
  assert.equal(sync.state.appliedLedger, 1);
  assert.equal(sync.state.appliedFeed, 1);
});

test("createServerWorldSync stays idle when the sandbox is off (offline fallback)", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const game = { sandbox: false, seed: SEED, env: { theme: "CYBER" }, ledger, chron: null };
  let calls = 0;
  const sync = createServerWorldSync({
    game,
    fetchImpl: async () => { calls++; return { ok: true, status: 200, json: async () => ({}) }; },
  });
  await sync.syncNow();
  assert.equal(calls, 0); // no fetch issued at all
  assert.equal(sync.state.ok, false);
  assert.equal(sync.state.syncs, 0);
  // No game either ⇒ still idle, never throws.
  const orphan = createServerWorldSync({ fetchImpl: async () => { calls++; return { ok: true, status: 200, json: async () => ({}) }; } });
  await orphan.syncNow();
  assert.equal(calls, 0);
});

test("SERVER_WORLD_SYNC_MS is a bounded positive cadence", () => {
  assert.ok(Number.isInteger(SERVER_WORLD_SYNC_MS) && SERVER_WORLD_SYNC_MS > 0);
});

test("requestJournal sends ?journal=1, works outside sandbox, and exposes state.living.journal", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const chron = createChronicle({ storage: memStorage(), capacity: 64 });
  const game = { sandbox: false, seed: SEED, env: { theme: "CYBER" }, ledger, chron };
  const journalEntry = {
    day: 20800,
    wall_ms: 1797000000000,
    author: "Vex of the Short Cut",
    archetype: "VILLAIN",
    text: "Static tasted sharp over sector four.",
    source: "llm",
  };
  const living = {
    ...livingBlockFixture([], [serverFeedRow({
      id: "sw-CYBER-fe-10-1",
      kind: "WORLD_JOURNAL",
      x: 8,
      y: 8,
      data: { resident: journalEntry.author, archetype: journalEntry.archetype, text: journalEntry.text, source: "llm" },
    })]),
    journal: { last_day: 20800, cooldown_ms: 0, entries: [journalEntry] },
  };
  let seenUrl = null;
  let notified = 0;
  const sync = createServerWorldSync({
    game,
    onSync: () => { notified++; },
    fetchImpl: async (url) => {
      seenUrl = url;
      return { ok: true, status: 200, json: async () => ({ theme: "CYBER", seed: SEED, living }) };
    },
  });
  await sync.requestJournal();
  assert.equal(seenUrl, `/api/world/CYBER?seed=${SEED}&journal=1`);
  assert.equal(sync.state.ok, true);
  assert.equal(notified, 1);
  assert.equal(sync.state.living.journal.entries.length, 1);
  assert.equal(sync.state.living.journal.entries[0].source, "llm");
  assert.equal(chron.events().filter((e) => e.kind === "WORLD_JOURNAL").length, 1);
});