// Server World bridge tests (worm#111 + worm#175): the client half of the
// Living World bridge. The server (src/world_sim.rs) evolves the ledger +
// feed lazily and serves them in the `living` block of GET /api/world/:theme;
// this suite pins the client hydration contract:
//   (1) server ledger entries apply through the ledger store's own
//       normalizeStoredMutation (v:1 gate, kind vocabulary, slot bounds),
//   (2) id dedup makes repeated syncs idempotent,
//   (3) server-evicted ids are pruned from the seen-set (bounded, never
//       re-applies an entry the server no longer serves),
//   (4) feed rows become chronicle events via makeEvent (same kind/data
//       vocabulary the client already renders),
//   (5) fail-open: no server / bad response / missing living block leaves the
//       client-only Living World untouched,
//   (6) sandbox off + no landmark profile ⇒ the sync is idle (offline/
//       client-only fallback); a supported ARENA theme still polls the
//       existing snapshot for the read-only landmark lane (worm#175),
//   (7) worm#175 landmark lane: arena boot hydrates ONLY the landmark (no
//       ledger append, no feed, no journal flag), validation (wire version,
//       world key, ranges), monotonic rejection of stale/out-of-order
//       poses, clear-on-key-change vs keep-last-safe-pose-on-failure,
//       switch-during-fetch + stale A→B→A generation gates, replay
//       suppression, preview prefixes, duplicate-poll guard, and the pure
//       pose sampler (snap on first hydration, ease between confirmed
//       poses, one install per new site id, no backlog, no extrapolation).
import test from "node:test";
import assert from "node:assert/strict";
import {
  SERVER_WORLD_SYNC_MS, livingBlock, ledgerEntries, feedRows,
  hydrateLedger, hydrateFeed, createServerWorldSync,
} from "../src/server-world.js";
import {
  LANDMARK_THEMES, LANDMARK_WIRE_VERSION, LANDMARK_POSE_EASE_MS,
  landmarkSupported, landmarkSiteId, validateLandmarkBlock, freezeLandmarkPose,
  createLandmarkPoseSampler,
} from "../src/landmark-view.js";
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

// ---- worm#175 landmark fixtures (real landmark_wire shape) -----------------

/** A `living.landmark` block in the exact wire shape of landmark_wire(). */
function landmarkFixture(overrides = {}) {
  return {
    version: 2,
    profile: "CYBER",
    site_id: `cyber:${SEED}`,
    phase: "WORKING",
    cycle: 1,
    stage: { index: 0, name: "FOUNDATION", work: 720, target: 1440 },
    pieces: 1,
    revision: 1,
    hold: { elapsed_ms: 0, duration_ms: 900000 },
    repair: null,
    last_scar: null,
    last_change: { id: "chg:1:1:stage", kind: "STAGE", cycle: 1, revision: 1 },
    // worm#176: the bounded outcome ring is on the wire since #176 (empty
    // before the first recorded transition); pre-#176 blocks omit it.
    recent_outcomes: [],
    crew_beat: 40,
    ...overrides,
  };
}

/**
 * worm#176 real-shape outcome-ring entry — parity with the Outcome wire
 * block in world_sim.rs::landmark_wire (vector mirrored from
 * landmark_wire_carries_outcomes_with_action_keys).
 */
function outcomeFixture(overrides = {}) {
  return {
    id: "out:1:1",
    action: "STAGE_COMPLETE",
    detail: "",
    resident_id: 1,
    resident_name: "Test Resident",
    archetype: "HERO",
    change_id: "chg:1:1:stage",
    cycle: 1,
    revision: 1,
    at_ms: 1000,
    delay_ms: 0,
    ...overrides,
  };
}

/** Living block carrying a landmark + optional ledger/feed lanes. */
function livingWithLandmark(landmark, entries = [], feed = []) {
  return { ...livingBlockFixture(entries, feed), landmark };
}

/** Full snapshot envelope of GET /api/world/:theme. */
function worldSnapshot(theme, seed, living) {
  return { theme, seed, living };
}

/** A fake fetch that hangs on its first call, then serves `later`.
 *  Both `resolveFirst(x)` and `later` take a raw SNAPSHOT; the fixture wraps
 *  it in the well-formed response envelope the driver expects (ok/json). */
function deferredFirstFetch(later) {
  const state = { calls: 0, urls: [], resolveFirst: null };
  let firstResolve = null;
  const first = new Promise((r) => { firstResolve = r; });
  state.resolveFirst = firstResolve;
  const envelope = (snap) => ({ ok: true, status: 200, json: async () => snap });
  const fetchImpl = async (url) => {
    state.calls++;
    state.urls.push(url);
    if (state.calls === 1) return first.then(envelope);
    return envelope(later);
  };
  return { state, fetchImpl };
}

/** Real-timer wait for the driver's one-shot follow-up (setTimeout 0). */
const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));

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

test("createServerWorldSync stays idle for unsupported worlds and orphan drivers (offline fallback)", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  // (a) sandbox off + a theme with NO landmark profile ⇒ idle (no fetch).
  //     worm#175: the arena landmark lane only polls supported themes
  //     (CYBER/GARDEN/VOLCANO); everything else keeps the old offline shape.
  const game = { sandbox: false, seed: SEED, env: { theme: "MATRIX" }, ledger, chron: null };
  let calls = 0;
  const sync = createServerWorldSync({
    game,
    fetchImpl: async () => { calls++; return { ok: true, status: 200, json: async () => ({}) }; },
  });
  await sync.syncNow();
  assert.equal(calls, 0); // no fetch issued at all
  assert.equal(sync.state.ok, false);
  assert.equal(sync.state.syncs, 0);
  // (b) No game either ⇒ still idle, never throws.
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

// ===========================================================================
// worm#175 (epic H leaf 3): read-only landmark hydration in Arena + Sandbox
// ===========================================================================

test("landmark view: the supported list is explicit and site_id mirrors the Rust seam", () => {
  // Explicit list per the issue contract: CYBER, GARDEN, VOLCANO — nothing else.
  assert.deepEqual([...LANDMARK_THEMES], ["CYBER", "GARDEN", "VOLCANO"]);
  assert.ok(Object.isFrozen(LANDMARK_THEMES));
  assert.equal(landmarkSupported("CYBER"), true);
  assert.equal(landmarkSupported("GARDEN"), true);
  assert.equal(landmarkSupported("VOLCANO"), true);
  assert.equal(landmarkSupported("MATRIX"), false);
  assert.equal(landmarkSupported(null), false);
  // Wire version parity: landmark::LANDMARK_VERSION in src/landmark.rs is 2
  // since worm#177 (weather-bay fields); worm#179 restores client parity.
  assert.equal(LANDMARK_WIRE_VERSION, 2);
  // site_id parity: landmark::site_id = "<theme lowercase>:<seed>".
  assert.equal(landmarkSiteId("CYBER", 1337), "cyber:1337");
  assert.equal(landmarkSiteId("GARDEN", 42), "garden:42");
  assert.notEqual(landmarkSiteId("CYBER", 1337), landmarkSiteId("CYBER", 1338));
});

test("validateLandmarkBlock accepts the real wire shape and rejects malformed blocks", () => {
  const good = landmarkFixture();
  const ok = validateLandmarkBlock(good, "CYBER", SEED);
  assert.ok(ok, "the fixture must validate");
  assert.equal(ok.site_id, "cyber:1337");
  assert.equal(ok.stage.name, "FOUNDATION");
  // A validated pose is a fresh plain copy (not the wire object itself).
  assert.notEqual(ok, good);

  const bad = [
    [null, "null block"],
    ["nope", "not an object"],
    [[]  , "array"],
    [landmarkFixture({ version: 3 }), "wrong wire version"],
    [landmarkFixture({ profile: "GARDEN" }), "profile mismatch (CYBER world)"],
    [landmarkFixture({ site_id: "cyber:999" }), "world key mismatch (wrong seed)"],
    [landmarkFixture({ site_id: "teapot:1337" }), "unknown site"],
    [landmarkFixture({ phase: "TEAPOT" }), "unknown phase"],
    [landmarkFixture({ cycle: 0 }), "cycle below 1"],
    [landmarkFixture({ pieces: -1 }), "negative pieces"],
    [landmarkFixture({ revision: 1.5 }), "non-integer revision"],
    [landmarkFixture({ stage: { index: 0, name: "FOUNDATION", work: 2000, target: 1440 } }), "stage work over target"],
    [landmarkFixture({ hold: { elapsed_ms: 1200000, duration_ms: 900000 } }), "hold elapsed over duration"],
    [landmarkFixture({ repair: { work: 400, target: 360, weather: "RAIN" } }), "repair work over target"],
    [landmarkFixture({ repair: { work: 10, target: 360, weather: "TEAPOT" } }), "unknown repair weather"],
    [landmarkFixture({ last_scar: { id: "scar:1:1", weather: "TEAPOT", cycle: 1, revision: 1 } }), "unknown scar weather"],
    [landmarkFixture({ last_change: { id: "chg:1:1:stage", kind: "TEAPOT", cycle: 1, revision: 1 } }), "unknown change kind"],
    [landmarkFixture({ crew_beat: -3 }), "negative crew beat"],
  ];
  for (const [block, label] of bad) {
    assert.equal(validateLandmarkBlock(block, "CYBER", SEED), null, `must reject: ${label}`);
  }
  // Optional lanes validate when present.
  const withScar = validateLandmarkBlock(landmarkFixture({
    phase: "REPAIRING",
    repair: { work: 120, target: 360, weather: "STORM" },
    last_scar: { id: "scar:1:2", weather: "STORM", cycle: 1, revision: 2 },
    last_change: { id: "chg:1:2:repair", kind: "REPAIR", cycle: 1, revision: 2 },
  }), "CYBER", SEED);
  assert.ok(withScar);
  assert.equal(withScar.repair.weather, "STORM");
});

test("freezeLandmarkPose deep-freezes the read-only copy", () => {
  const pose = validateLandmarkBlock(landmarkFixture(), "CYBER", SEED);
  const frozen = freezeLandmarkPose(pose);
  assert.ok(Object.isFrozen(frozen));
  assert.ok(Object.isFrozen(frozen.stage));
  assert.ok(Object.isFrozen(frozen.hold));
  assert.throws(() => { frozen.pieces = 99; }, TypeError);
  assert.throws(() => { frozen.stage.work = 99; }, TypeError);
});

test("the #176 outcome ring is optional, bounded and strictly typed (worm#176 parity)", () => {
  // Present + valid ⇒ accepted and carried into the pose.
  const withRing = validateLandmarkBlock(landmarkFixture({
    recent_outcomes: [outcomeFixture()],
  }), "CYBER", SEED);
  assert.ok(withRing);
  assert.equal(withRing.recent_outcomes.length, 1);
  assert.equal(withRing.recent_outcomes[0].action, "STAGE_COMPLETE");
  assert.equal(withRing.recent_outcomes[0].id, "out:1:1");
  assert.equal(withRing.recent_outcomes[0].change_id, "chg:1:1:stage");

  // Absent (a pre-#176 block) ⇒ normalized to [] — the additive contract.
  const pre176 = landmarkFixture();
  delete pre176.recent_outcomes;
  const okPre = validateLandmarkBlock(pre176, "CYBER", SEED);
  assert.ok(okPre);
  assert.deepEqual(okPre.recent_outcomes, []);

  // An explicit null ring normalizes the same way.
  const okNull = validateLandmarkBlock(
    landmarkFixture({ recent_outcomes: null }), "CYBER", SEED);
  assert.ok(okNull);
  assert.deepEqual(okNull.recent_outcomes, []);

  // The bound is pinned to landmark::OUTCOME_RING (4): at the bound OK,
  // over the bound rejected.
  const atBound = [1, 2, 3, 4].map((i) => outcomeFixture({ id: `out:1:${i}` }));
  assert.ok(validateLandmarkBlock(
    landmarkFixture({ recent_outcomes: atBound }), "CYBER", SEED),
  "ring at the bound must accept");
  const overBound = [1, 2, 3, 4, 5].map((i) => outcomeFixture({ id: `out:1:${i}` }));
  assert.equal(validateLandmarkBlock(
    landmarkFixture({ recent_outcomes: overBound }), "CYBER", SEED), null,
  "ring over the bound must reject");

  // Malformed ring entries reject the whole block (strict whole-block
  // parity — the same fail-safe as every other field).
  const badRing = [
    [outcomeFixture({ action: "TEAPOT" }), "unknown action key"],
    [outcomeFixture({ action: "StageComplete" }), "action not SCREAMING_SNAKE_CASE"],
    [outcomeFixture({ id: "" }), "empty outcome id"],
    [outcomeFixture({ resident_id: 256 }), "resident_id over u8"],
    [outcomeFixture({ resident_id: -1 }), "negative resident_id"],
    [outcomeFixture({ detail: 5 }), "non-string detail"],
    [outcomeFixture({ archetype: "" }), "empty archetype"],
    [outcomeFixture({ change_id: "" }), "empty change_id"],
    [outcomeFixture({ at_ms: -1 }), "negative at_ms"],
    [outcomeFixture({ delay_ms: 1.5 }), "non-integer delay_ms"],
    [outcomeFixture({ cycle: 0 }), "outcome cycle below 1"],
    ["nope", "entry not an object"],
    [null, "null entry"],
    [[], "array entry"],
  ];
  for (const [entry, label] of badRing) {
    assert.equal(
      validateLandmarkBlock(landmarkFixture({ recent_outcomes: [entry] }), "CYBER", SEED),
      null, `must reject ring entry: ${label}`);
  }
  assert.equal(
    validateLandmarkBlock(landmarkFixture({ recent_outcomes: "nope" }), "CYBER", SEED),
    null, "ring must be an array");
});

test("freezeLandmarkPose carries the outcome ring read-only", () => {
  const pose = validateLandmarkBlock(landmarkFixture({
    recent_outcomes: [outcomeFixture()],
  }), "CYBER", SEED);
  const frozen = freezeLandmarkPose(pose);
  assert.ok(Object.isFrozen(frozen.recent_outcomes));
  assert.ok(Object.isFrozen(frozen.recent_outcomes[0]));
  assert.throws(() => { frozen.recent_outcomes[0].action = "TEAPOT"; }, TypeError);
  assert.throws(() => { frozen.recent_outcomes.push(outcomeFixture()); }, TypeError);
});

// ---- worm#177 weather-bay fields (consumed by worm#181 / I4) ---------------
// The additive v2 wire fields landmark_wire() has published since #177:
// prep, affected, bays, renewed_module, repair.bay and last_scar.bay/seam.
// They are OPTIONAL here (absent ⇒ normalized exactly like the Rust
// #[serde(default)]s) so pre-#177 fixtures keep validating; whole fields are
// strict-when-present (a malformed one rejects the block — the same
// whole-block fail-safe as the outcome ring), while the additive subfield
// strings (repair.bay, scar.bay/seam) normalize leniently to "" so a drifted
// bay degrades to "no bay-scoped response" instead of darkening the lane.

test("the #177 weather-bay fields are additive, bounded and strictly typed (worm#181 consumption)", () => {
  // Present + valid ⇒ accepted and carried into the pose.
  const full = validateLandmarkBlock(landmarkFixture({
    phase: "REPAIRING",
    repair: { work: 120, target: 360, weather: "HURRICANE", bay: "BRIDGE_SPAN" },
    prep: { weather: "SNOW", kind: "THAW", ms_done: 10000, target_ms: 30000 },
    last_scar: { id: "scar:1:2", weather: "STORM", cycle: 1, revision: 2, bay: "CORE_EAST", seam: "seam:1:2" },
    affected: { bay: "BRIDGE_SPAN", reason: "HURRICANE", phase: "REPAIRING", seam: "seam:1:2" },
    bays: ["WORK_DECK", "CORE_WEST", "CORE_EAST", "BRIDGE_SPAN", "CROWN", "GLAZING"],
    renewed_module: "EAST_WING",
  }), "CYBER", SEED);
  assert.ok(full, "the full #177 block must validate");
  assert.equal(full.repair.bay, "BRIDGE_SPAN");
  assert.deepEqual(full.prep, { weather: "SNOW", kind: "THAW", ms_done: 10000, target_ms: 30000 });
  assert.equal(full.last_scar.bay, "CORE_EAST");
  assert.equal(full.last_scar.seam, "seam:1:2");
  assert.deepEqual(full.affected, { bay: "BRIDGE_SPAN", reason: "HURRICANE", phase: "REPAIRING", seam: "seam:1:2" });
  assert.equal(full.bays.length, 6);
  assert.equal(full.renewed_module, "EAST_WING");

  // Absent (a pre-#177 block) ⇒ normalized to the additive defaults.
  const pre177 = landmarkFixture({
    repair: { work: 120, target: 360, weather: "STORM" },
    last_scar: { id: "scar:1:2", weather: "STORM", cycle: 1, revision: 2 },
  });
  const okPre = validateLandmarkBlock(pre177, "CYBER", SEED);
  assert.ok(okPre, "a pre-#177 block must still validate");
  assert.equal(okPre.prep, null);
  assert.deepEqual(okPre.affected, { bay: "", reason: null, phase: "", seam: null });
  assert.deepEqual(okPre.bays, []);
  assert.equal(okPre.renewed_module, "");
  assert.equal(okPre.repair.bay, "");
  assert.equal(okPre.last_scar.bay, "");
  assert.equal(okPre.last_scar.seam, "");

  // Whole fields are strict-when-present: a malformed one rejects the block.
  const bad = [
    [landmarkFixture({ prep: { weather: "SNOW", kind: "TEAPOT", ms_done: 0, target_ms: 30000 } }), "unknown prep kind"],
    [landmarkFixture({ prep: { weather: "TEAPOT", kind: "THAW", ms_done: 0, target_ms: 30000 } }), "unknown prep weather"],
    [landmarkFixture({ prep: { weather: "SNOW", kind: "THAW", ms_done: -1, target_ms: 30000 } }), "negative prep ms_done"],
    [landmarkFixture({ prep: { weather: "SNOW", kind: "THAW", ms_done: 1.5, target_ms: 30000 } }), "non-integer prep ms_done"],
    [landmarkFixture({ prep: "nope" }), "prep not an object"],
    [landmarkFixture({ affected: { bay: "CORE_WEST", reason: "TEAPOT", phase: "WORKING", seam: null } }), "unknown affected reason"],
    [landmarkFixture({ affected: { bay: 5, reason: null, phase: "WORKING", seam: null } }), "non-string affected bay"],
    [landmarkFixture({ affected: "nope" }), "affected not an object"],
    [landmarkFixture({ bays: "nope" }), "bays not an array"],
    [landmarkFixture({ bays: ["WORK_DECK", 5] }), "bays with a non-string entry"],
  ];
  for (const [block, label] of bad) {
    assert.equal(validateLandmarkBlock(block, "CYBER", SEED), null, `must reject: ${label}`);
  }

  // An explicit null on an optional whole field normalizes like absence.
  const okNull = validateLandmarkBlock(landmarkFixture({ prep: null, bays: null }), "CYBER", SEED);
  assert.ok(okNull);
  assert.equal(okNull.prep, null);
  assert.deepEqual(okNull.bays, []);
});

test("freezeLandmarkPose carries the #177 weather-bay fields read-only", () => {
  const pose = validateLandmarkBlock(landmarkFixture({
    prep: { weather: "SNOW", kind: "THAW", ms_done: 0, target_ms: 30000 },
    affected: { bay: "CORE_WEST", reason: null, phase: "WORKING", seam: null },
    bays: ["WORK_DECK", "CORE_WEST"],
    renewed_module: "WEST_WING",
  }), "CYBER", SEED);
  const frozen = freezeLandmarkPose(pose);
  assert.ok(Object.isFrozen(frozen.prep));
  assert.ok(Object.isFrozen(frozen.affected));
  assert.ok(Object.isFrozen(frozen.bays));
  assert.throws(() => { frozen.prep.kind = "CLEAN"; }, TypeError);
  assert.throws(() => { frozen.affected.bay = "CROWN"; }, TypeError);
  assert.throws(() => { frozen.bays.push("CROWN"); }, TypeError);
});

test("pose sampler: outcome-ring churn is provenance — never an install, never eased progress", () => {
  const s = createLandmarkPoseSampler({ durationMs: 1000 });
  const p1 = freezeLandmarkPose(landmarkFixture({ revision: 1, pieces: 1 }));
  s.observe(p1, 0);
  // A hand-built ring-only change (same revision/pieces/ids): poseKey
  // excludes the ring, so nothing installs and nothing eases — the ring is
  // provenance for the read-only copy, not visual state.
  const p1b = freezeLandmarkPose(landmarkFixture({
    revision: 1,
    pieces: 1,
    recent_outcomes: [outcomeFixture()],
  }));
  const r = s.observe(p1b, 10);
  assert.equal(r.installed, false);
  assert.equal(r.changed, false);
  assert.equal(s.sample(10).installing, false);
  assert.equal(s.sample(10).t, 1);
});

test("pose sampler: initial hydration snaps, confirmed poses ease, clamped, no backlog", () => {
  const s = createLandmarkPoseSampler({ durationMs: 1000 });
  const p1 = freezeLandmarkPose(landmarkFixture({ revision: 1, pieces: 1 }));
  // Initial hydration SNAPS to the current state — no ease-in from nothing.
  const snap = s.observe(p1, 0);
  assert.equal(snap.snapped, true);
  assert.equal(snap.installed, true);
  let v = s.sample(0);
  assert.equal(v.pose, p1);
  assert.equal(v.t, 1);
  assert.equal(v.installing, false);
  assert.equal(v.siteId, "cyber:1337");
  // A later confirmed pose for the same site EASES in over the duration.
  const p2 = freezeLandmarkPose(landmarkFixture({ revision: 2, pieces: 2, stage: { index: 1, name: "FRAME", work: 0, target: 2160 } }));
  s.observe(p2, 100);
  assert.equal(s.sample(100).t, 0);
  assert.equal(s.sample(100).installing, true);
  assert.equal(s.sample(600).t, 0.5);
  assert.equal(s.sample(1100).t, 1);
  assert.equal(s.sample(1100).installing, false);
  // No extrapolation: the eased value clamps at 1 and never runs ahead of
  // or behind the confirmed window (also clamped at 0 before the window).
  assert.equal(s.sample(10 ** 9).t, 1);
  const p3 = freezeLandmarkPose(landmarkFixture({ revision: 3, pieces: 3 }));
  s.observe(p3, 5000);
  assert.equal(s.sample(4000).t, 0, "sample before the ease window clamps to 0");
  // No replay backlog: only the LATEST confirmed pose is kept; a newer pose
  // replaces an in-flight ease instead of queueing.
  const p4 = freezeLandmarkPose(landmarkFixture({ revision: 4, pieces: 4 }));
  const p5 = freezeLandmarkPose(landmarkFixture({ revision: 5, pieces: 5 }));
  s.observe(p4, 6000);
  s.observe(p5, 6100);
  v = s.sample(6100);
  assert.equal(v.pose, p5, "latest confirmed pose wins");
  assert.equal(v.t, 0);
  assert.equal(s.sample(6600).t, 0.5, "ease runs from the LAST observe, not a backlog");
  // Garbage never installs.
  const before = s.sample(7000);
  s.observe(null, 7000);
  s.observe({ site_id: "" }, 7000);
  assert.deepEqual(s.sample(7000), before);
});

test("pose sampler: one install per new site id — no phantom cross-world ease", () => {
  const s = createLandmarkPoseSampler({ durationMs: 1000 });
  const cyber = freezeLandmarkPose(landmarkFixture({ revision: 3, pieces: 3 }));
  s.observe(cyber, 0);
  // A different world's pose must SNAP (one install per new ID) — easing in
  // from the previous world's pose would be a phantom arrival animation.
  const garden = freezeLandmarkPose(landmarkFixture({ profile: "GARDEN", site_id: `garden:${SEED}`, revision: 1, pieces: 0 }));
  const r = s.observe(garden, 10);
  assert.equal(r.snapped, true);
  assert.equal(s.sample(10).t, 1, "new site id snaps, never eases from the old world");
  assert.equal(s.sample(10).installing, false);
  assert.equal(s.sample(10).siteId, `garden:${SEED}`);
  // Re-observing the SAME pose (or one differing only in derived visual
  // beat/work fields) is a no-op — idle motion never triggers an install.
  const settled = s.sample(20);
  s.observe(garden, 20);
  assert.deepEqual(s.sample(20), settled);
  const beatOnly = freezeLandmarkPose(landmarkFixture({ profile: "GARDEN", site_id: `garden:${SEED}`, revision: 1, pieces: 0, crew_beat: 999, stage: { index: 0, name: "FOUNDATION", work: 300, target: 1440 } }));
  s.observe(beatOnly, 30);
  const v = s.sample(30);
  assert.equal(v.t, 1, "beat/work churn inside one confirmed pose is not an install");
  assert.equal(v.installing, false);
});

test("arena boot hydrates the landmark read-only — no ledger append, no feed, no journal flag", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const chron = createChronicle({ storage: memStorage(), capacity: 64 });
  const game = { sandbox: false, seed: SEED, env: { theme: "CYBER" }, ledger, chron };
  // The snapshot carries ledger + feed rows too — the arena lane must NOT
  // consume them (scenery only; the server log stays server-side here).
  const snapshot = worldSnapshot("CYBER", SEED, livingWithLandmark(
    landmarkFixture(),
    [serverEntry()],
    [serverFeedRow()],
  ));
  let seenUrl = null;
  const sync = createServerWorldSync({
    game,
    fetchImpl: async (url) => { seenUrl = url; return { ok: true, status: 200, json: async () => snapshot }; },
  });
  await sync.syncNow();
  // The EXISTING snapshot endpoint, no journal flag, one poll.
  assert.equal(seenUrl, `/api/world/CYBER?seed=${SEED}`);
  assert.equal(sync.state.ok, true);
  assert.equal(sync.state.syncs, 1);
  // Landmark hydrated: frozen read-only copy with the right world key.
  assert.ok(sync.state.landmark, "landmark pose hydrated");
  assert.ok(Object.isFrozen(sync.state.landmark));
  assert.equal(sync.state.landmark.site_id, `cyber:${SEED}`);
  assert.equal(sync.state.landmarkMeta.siteId, `cyber:${SEED}`);
  assert.equal(sync.state.landmarkApplied, 1);
  // NO Arena ledger append, NO feed events, NO living-summary churn.
  assert.equal(ledger.list().length, 0);
  assert.equal(chron.events().length, 0);
  assert.equal(sync.state.appliedLedger, 0);
  assert.equal(sync.state.appliedFeed, 0);
  assert.equal(sync.state.living, null);
  // Install state: settled (initial hydration snapped, no phantom ease).
  const install = sync.landmarkInstall();
  assert.equal(install.siteId, `cyber:${SEED}`);
  assert.equal(install.t, 1);
  assert.equal(install.installing, false);
  // A second poll of the same pose is idempotent — no duplicate install.
  await sync.syncNow();
  assert.equal(sync.state.syncs, 2);
  assert.equal(sync.landmarkInstall().installing, false);
  assert.equal(ledger.list().length, 0);
});

test("unactivated profile (GARDEN null landmark) produces no live project", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const game = { sandbox: false, seed: SEED, env: { theme: "GARDEN" }, ledger, chron: null };
  // The server has no activated GARDEN profile yet ⇒ living.landmark is null.
  const snapshot = worldSnapshot("GARDEN", SEED, livingWithLandmark(null));
  let calls = 0;
  const sync = createServerWorldSync({
    game,
    fetchImpl: async () => { calls++; return { ok: true, status: 200, json: async () => snapshot }; },
  });
  await sync.syncNow();
  assert.equal(calls, 1, "a supported theme still polls (the profile may activate later)");
  assert.equal(sync.state.ok, true);
  assert.equal(sync.state.landmark, null, "no live project without an activated profile");
  assert.equal(sync.state.landmarkMeta, null);
  assert.equal(sync.landmarkInstall().pose, null);
  assert.equal(ledger.list().length, 0);
});

test("sandbox sync hydrates the landmark alongside ledger + feed", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const chron = createChronicle({ storage: memStorage(), capacity: 64 });
  const game = { sandbox: true, seed: SEED, env: { theme: "CYBER" }, ledger, chron };
  const snapshot = worldSnapshot("CYBER", SEED, livingWithLandmark(
    landmarkFixture(), [serverEntry()], [serverFeedRow()],
  ));
  const sync = createServerWorldSync({
    game,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => snapshot }),
  });
  await sync.syncNow();
  // Sandbox keeps its full hydration...
  assert.equal(sync.state.appliedLedger, 1);
  assert.equal(sync.state.appliedFeed, 1);
  assert.equal(ledger.list().length, 1);
  assert.equal(sync.state.living.ledgerTotal, 1);
  // ...plus the read-only landmark lane.
  assert.equal(sync.state.landmark.site_id, `cyber:${SEED}`);
  assert.equal(sync.state.landmarkApplied, 1);
  assert.equal(sync.landmarkInstall().installing, false);
});

test("the #176 outcome ring rides the driver into the read-only pose (Arena: scenery, never a ledger append)", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const game = { sandbox: false, seed: SEED, env: { theme: "CYBER" }, ledger, chron: null };
  const snapshot = worldSnapshot("CYBER", SEED, livingWithLandmark(
    landmarkFixture({ recent_outcomes: [outcomeFixture()] }),
  ));
  const sync = createServerWorldSync({
    game,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => snapshot }),
  });
  await sync.syncNow();
  assert.equal(sync.state.landmarkApplied, 1);
  assert.equal(sync.state.landmark.recent_outcomes.length, 1);
  assert.equal(sync.state.landmark.recent_outcomes[0].action, "STAGE_COMPLETE");
  assert.ok(Object.isFrozen(sync.state.landmark.recent_outcomes),
    "the rig-facing copy is read-only");
  // Arena semantics unchanged: the ring is provenance scenery, never a
  // mutation-lane append.
  assert.equal(ledger.list().length, 0);
  assert.equal(sync.state.appliedLedger, 0);
});

test("forced journal still works outside sandbox and carries the landmark", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const chron = createChronicle({ storage: memStorage(), capacity: 64 });
  const game = { sandbox: false, seed: SEED, env: { theme: "CYBER" }, ledger, chron };
  const snapshot = worldSnapshot("CYBER", SEED, livingWithLandmark(landmarkFixture(), [serverEntry()], [serverFeedRow()]));
  let seenUrl = null;
  const sync = createServerWorldSync({
    game,
    fetchImpl: async (url) => { seenUrl = url; return { ok: true, status: 200, json: async () => snapshot }; },
  });
  await sync.requestJournal();
  assert.equal(seenUrl, `/api/world/CYBER?seed=${SEED}&journal=1`);
  assert.equal(sync.state.ok, true);
  // The forced-journal lane keeps its existing full hydration...
  assert.equal(sync.state.appliedLedger, 1);
  assert.equal(sync.state.appliedFeed, 1);
  // ...and now also carries the landmark (same validated pipeline).
  assert.equal(sync.state.landmark.site_id, `cyber:${SEED}`);
});

test("switch during fetch: the stale response is dropped and a one-shot follow-up services the new world", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const game = { sandbox: false, seed: SEED, env: { theme: "CYBER" }, ledger, chron: null };
  const gardenSnapshot = worldSnapshot("GARDEN", SEED, livingWithLandmark(
    landmarkFixture({ profile: "GARDEN", site_id: `garden:${SEED}` }),
  ));
  const { state: fx, fetchImpl } = deferredFirstFetch(gardenSnapshot);
  const sync = createServerWorldSync({ game, fetchImpl });
  const first = sync.syncNow(); // fetch for CYBER starts and hangs
  game.env.theme = "GARDEN";    // world switch DURING the fetch
  fx.resolveFirst(worldSnapshot("CYBER", SEED, livingWithLandmark(landmarkFixture({ revision: 9 }))));
  await first;
  await waitMs(25); // let the one-shot follow-up fire (no second interval)
  // The stale CYBER response was dropped wholesale; the follow-up fetched
  // the CURRENT world exactly once.
  assert.equal(fx.calls, 2);
  assert.deepEqual(fx.urls, [`/api/world/CYBER?seed=${SEED}`, `/api/world/GARDEN?seed=${SEED}`]);
  assert.equal(sync.state.staleDrops, 1);
  assert.equal(sync.state.landmarkApplied, 1, "only the fresh GARDEN pose applied");
  assert.equal(sync.state.landmark.site_id, `garden:${SEED}`);
  assert.equal(ledger.list().length, 0, "arena never appends the ledger");
});

test("stale A→B→A: the generation gate drops an old-generation response even when the key text matches", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const game = { sandbox: false, seed: SEED, env: { theme: "CYBER" }, ledger, chron: null };
  // Fresh A response carries revision 2 — if the stale rev-1 response had
  // been applied, landmarkApplied would be 2 and the pose rev-1-then-2.
  const freshA = worldSnapshot("CYBER", SEED, livingWithLandmark(landmarkFixture({ revision: 2, pieces: 2 })));
  const { state: fx, fetchImpl } = deferredFirstFetch(freshA);
  const sync = createServerWorldSync({ game, fetchImpl });
  const first = sync.syncNow();               // fetch A (generation 0), hangs
  game.env.theme = "GARDEN";
  await sync.syncNow();                        // observes B: generation 1, in-flight ⇒ no second poll
  game.env.theme = "CYBER";
  await sync.syncNow();                        // observes A again: generation 2
  fx.resolveFirst(worldSnapshot("CYBER", SEED, livingWithLandmark(landmarkFixture({ revision: 1 }))));
  await first;
  await waitMs(25);
  // Key text matches (A→…→A) but the response belongs to generation 0 ⇒ dropped.
  assert.equal(sync.state.staleDrops, 1);
  assert.equal(fx.calls, 2, "the follow-up serviced the current world");
  assert.deepEqual(fx.urls, [`/api/world/CYBER?seed=${SEED}`, `/api/world/CYBER?seed=${SEED}`]);
  assert.equal(sync.state.landmarkApplied, 1);
  assert.equal(sync.state.landmark.revision, 2, "the FRESH response applied, not the stale one");
  assert.equal(ledger.list().length, 0);
});

test("seed change clears the old world's pose and hydrates the new site", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const game = { sandbox: false, seed: SEED, env: { theme: "CYBER" }, ledger, chron: null };
  const sync = createServerWorldSync({
    game,
    fetchImpl: async (url) => {
      const seed = /seed=(\d+)/.exec(url)[1];
      return {
        ok: true, status: 200,
        json: async () => worldSnapshot("CYBER", +seed, livingWithLandmark(
          landmarkFixture({ site_id: `cyber:${seed}`, revision: seed === String(SEED) ? 1 : 5, pieces: seed === String(SEED) ? 1 : 6 }),
        )),
      };
    },
  });
  await sync.syncNow();
  assert.equal(sync.state.landmark.site_id, `cyber:${SEED}`);
  game.seed = 2024;
  const pending = sync.syncNow();
  // Clear-on-key-change is synchronous with the observing call: the old
  // world's pose can never linger as a phantom after a switch.
  assert.equal(sync.state.landmark, null);
  assert.equal(sync.state.landmarkMeta, null);
  await pending;
  assert.equal(sync.state.landmark.site_id, "cyber:2024");
  assert.equal(sync.state.landmark.revision, 5);
  // New site id ⇒ the sampler snaps once (one install per new ID).
  assert.equal(sync.landmarkInstall().siteId, "cyber:2024");
  assert.equal(sync.landmarkInstall().t, 1);
  assert.equal(sync.landmarkInstall().installing, false);
});

test("regressed/stale landmark snapshots are rejected; the last safe same-world pose is kept", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const game = { sandbox: false, seed: SEED, env: { theme: "CYBER" }, ledger, chron: null };
  let block = landmarkFixture({ revision: 3, pieces: 7 });
  const sync = createServerWorldSync({
    game,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => worldSnapshot("CYBER", SEED, livingWithLandmark(block)) }),
  });
  await sync.syncNow();
  assert.equal(sync.state.landmark.revision, 3);
  // Older revision ⇒ stale/out-of-order: rejected, pose kept.
  block = landmarkFixture({ revision: 2, pieces: 9 });
  await sync.syncNow();
  assert.equal(sync.state.landmarkStale, 1);
  assert.equal(sync.state.landmark.revision, 3, "last safe same-world pose kept");
  // Same revision, fewer pieces ⇒ also a regression: rejected.
  block = landmarkFixture({ revision: 3, pieces: 5 });
  await sync.syncNow();
  assert.equal(sync.state.landmarkStale, 2);
  assert.equal(sync.state.landmark.pieces, 7);
  // Same revision, MORE pieces ⇒ a legitimate increment: applied.
  block = landmarkFixture({ revision: 3, pieces: 8 });
  await sync.syncNow();
  assert.equal(sync.state.landmarkStale, 2);
  assert.equal(sync.state.landmark.pieces, 8);
  assert.equal(sync.state.landmarkApplied, 2);
  // Malformed block ⇒ rejected by validation, pose kept, never fabricated.
  block = { ...landmarkFixture({ revision: 4 }), version: 3 };
  await sync.syncNow();
  assert.equal(sync.state.landmarkRejected, 1);
  assert.equal(sync.state.landmark.revision, 3);
  assert.equal(sync.state.landmark.pieces, 8);
});

test("no phantom arrival: rejected poses never reach the sampler (install stays settled)", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const game = { sandbox: false, seed: SEED, env: { theme: "CYBER" }, ledger, chron: null };
  let block = landmarkFixture({ revision: 1, pieces: 1 });
  const sync = createServerWorldSync({
    game,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => worldSnapshot("CYBER", SEED, livingWithLandmark(block)) }),
  });
  await sync.syncNow();
  assert.equal(sync.landmarkInstall().installing, false);
  // A regressed response is rejected BEFORE the sampler sees it: no ease-in
  // (arrival animation) for a state the server never confirmed for this world.
  block = landmarkFixture({ revision: 0, pieces: 0 });
  await sync.syncNow();
  const v = sync.landmarkInstall();
  assert.equal(v.installing, false, "a rejected pose must not start an install ease");
  assert.equal(v.pose.revision, 1);
});

test("disconnect/reconnect keeps the last safe pose and recovers", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const game = { sandbox: false, seed: SEED, env: { theme: "CYBER" }, ledger, chron: null };
  let mode = "up";
  const sync = createServerWorldSync({
    game,
    fetchImpl: async () => {
      if (mode === "down") throw new Error("ECONNREFUSED");
      return {
        ok: true, status: 200,
        json: async () => worldSnapshot("CYBER", SEED, livingWithLandmark(
          landmarkFixture({ revision: mode === "rev2" ? 2 : 1, pieces: mode === "rev2" ? 2 : 1 }),
        )),
      };
    },
  });
  await sync.syncNow();
  assert.equal(sync.state.landmark.revision, 1);
  // Disconnect: fail-open — the last safe SAME-WORLD pose survives.
  mode = "down";
  await sync.syncNow();
  assert.equal(sync.state.ok, false);
  assert.match(sync.state.error, /ECONNREFUSED/);
  assert.equal(sync.state.landmark.revision, 1, "last safe pose kept through the outage");
  // Reconnect: a newer confirmed pose applies. It EASES in from the kept
  // safe pose (easing between confirmed poses — the outage froze the view,
  // the recovery transitions it; never a snap-from-nothing, never a phantom).
  mode = "rev2";
  await sync.syncNow();
  assert.equal(sync.state.ok, true);
  assert.equal(sync.state.landmark.revision, 2);
  const rec = sync.landmarkInstall();
  assert.equal(rec.siteId, `cyber:${SEED}`);
  assert.equal(rec.installing, true, "reconnect eases in from the last safe pose");
  assert.ok(rec.t >= 0 && rec.t < 1, "ease is in flight, not extrapolated");
});

test("historical replay suppresses landmark reads (arena: no fetch; sandbox: landmark skipped)", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const chron = createChronicle({ storage: memStorage(), capacity: 64 });
  const snapshot = worldSnapshot("CYBER", SEED, livingWithLandmark(
    landmarkFixture(), [serverEntry()], [serverFeedRow()],
  ));

  // (a) Arena + reviewing: the landmark lane is the arena's only reason to
  //     fetch ⇒ fully suppressed, no request at all.
  let calls = 0;
  const arenaGame = { sandbox: false, seed: SEED, env: { theme: "CYBER" }, ledger, chron };
  const arenaSync = createServerWorldSync({
    game: arenaGame,
    isReplaying: () => true,
    fetchImpl: async () => { calls++; return { ok: true, status: 200, json: async () => snapshot }; },
  });
  await arenaSync.syncNow();
  assert.equal(calls, 0, "no live read while reviewing in arena");
  assert.equal(arenaSync.state.landmark, null);

  // (b) Sandbox + reviewing: the ledger/feed poll keeps its existing
  //     behavior, but the landmark lane never applies live data.
  const sandboxGame = { sandbox: true, seed: SEED, env: { theme: "CYBER" }, ledger, chron };
  const sandboxSync = createServerWorldSync({
    game: sandboxGame,
    isReplaying: () => true,
    fetchImpl: async () => { calls++; return { ok: true, status: 200, json: async () => snapshot }; },
  });
  await sandboxSync.syncNow();
  assert.equal(calls, 1);
  assert.equal(sandboxSync.state.appliedLedger, 1, "sandbox ledger/feed sync is unchanged");
  assert.equal(sandboxSync.state.landmark, null, "landmark suppressed during replay");

  // (c) Review entered DURING a sandbox fetch: same suppression at apply time.
  let replaying = false;
  const { state: fx, fetchImpl } = deferredFirstFetch(snapshot);
  const raceGame = { sandbox: true, seed: SEED, env: { theme: "CYBER" }, ledger, chron };
  const raceSync = createServerWorldSync({ game: raceGame, isReplaying: () => replaying, fetchImpl });
  const p = raceSync.syncNow();
  replaying = true; // viewer opens the scrubber while the fetch is in flight
  fx.resolveFirst(snapshot);
  await p;
  assert.equal(raceSync.state.appliedLedger, 1);
  assert.equal(raceSync.state.landmark, null, "a pose confirmed mid-review is not applied");
});

test("duplicate poll guard: concurrent syncNow calls issue exactly one fetch", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const game = { sandbox: false, seed: SEED, env: { theme: "CYBER" }, ledger, chron: null };
  const snapshot = worldSnapshot("CYBER", SEED, livingWithLandmark(landmarkFixture()));
  const { state: fx, fetchImpl } = deferredFirstFetch(snapshot);
  const sync = createServerWorldSync({ game, fetchImpl });
  // Start both calls WITHOUT awaiting the pair first: the first suspends on
  // the hanging fetch, the second must be blocked by the in-flight guard
  // (exactly one fetch issued), then the first resolves and hydrates once.
  const p1 = sync.syncNow();
  const p2 = sync.syncNow();
  assert.equal(fx.calls, 1, "the in-flight guard blocks a duplicate poll");
  fx.resolveFirst(snapshot);
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(fx.calls, 1);
  assert.equal(sync.state.syncs, 1);
  assert.equal(sync.state.landmarkApplied, 1);
  assert.equal(r1, r2, "both calls resolve to the same driver state");
});

test("arena landmark poll honors the preview prefix (apiPath)", async () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const game = { sandbox: false, seed: SEED, env: { theme: "CYBER" }, ledger, chron: null };
  const snapshot = worldSnapshot("CYBER", SEED, livingWithLandmark(landmarkFixture()));
  const origLocation = globalThis.location;
  globalThis.location = { pathname: "/pr/42/" };
  try {
    let seenUrl = null;
    const sync = createServerWorldSync({
      game,
      fetchImpl: async (url) => { seenUrl = url; return { ok: true, status: 200, json: async () => snapshot }; },
    });
    await sync.syncNow();
    assert.equal(seenUrl, `/pr/42/api/world/CYBER?seed=${SEED}`);
    assert.equal(sync.state.landmark.site_id, `cyber:${SEED}`, "hydration works under the prefix");
  } finally {
    if (origLocation === undefined) delete globalThis.location;
    else globalThis.location = origLocation;
  }
});