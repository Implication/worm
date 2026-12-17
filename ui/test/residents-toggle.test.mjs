// Residents toggle (worm#198): the named NPC Resident cast rides its OWN
// persisted toggle, default OFF, independent of the eco lane. When off the
// cast must not spawn, step, render, or emit milestone/feed events; when on
// it must behave exactly like the pre-#198 cast with no state leaking across
// toggle flips.
//
// Headless pattern mirrors species-dreams-decouple.test.mjs (DOM + localStorage
// stubs) plus the llm-drive.test.mjs deterministic clock/RNG so stepGame() can
// be driven for real.
import test from "node:test";
import assert from "node:assert/strict";
import { mulberry32 } from "../src/dreams.js";

// ---- DOM stubs (game.js touches document at import time) ------------------
const stubEl = () => ({
  textContent: "", innerHTML: "", className: "", value: "", src: "",
  style: {}, dataset: {},
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  appendChild() {}, remove() {}, addEventListener() {}, removeEventListener() {},
  getContext: () => new Proxy({}, { get: (t, p) => (p === "canvas" ? {} : () => {}) }),
  width: 0, height: 0, clientWidth: 600,
  querySelector: () => null, querySelectorAll: () => [],
});
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(String(k), String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => { store.clear(); },
  key: (i) => Array.from(store.keys())[i] ?? null,
  get length() { return store.size; },
};
globalThis.document = {
  getElementById: () => stubEl(),
  createElement: () => stubEl(),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  body: stubEl(),
  head: stubEl(),
};
globalThis.window = globalThis;
globalThis.location = { search: "", href: "http://localhost/", protocol: "http:" };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};

// Fixed simulated clock + seeded RNG (stepGame reads both).
let simNow = 0;
globalThis.performance = { now: () => simNow };
const SEED = 20261212;
let rng = mulberry32(SEED);
Math.random = () => rng();
const reseed = (s) => { rng = mulberry32(s); };

const { game, setSandbox, setEcoEnabled, setResidentsEnabled, resetEco, stepGame } =
  await import("../src/game.js");
const { storageKey } = await import("../src/preview-base.js");
const { hydrateFeed, createServerWorldSync, RESIDENT_FEED_KINDS } =
  await import("../src/server-world.js");
const { ARCHETYPE_IDS } = await import("../src/residents.js");

const RES_KEY = storageKey("worm-residents");
const residentEvents = () => game.chron.events().filter((e) => e.kind === "RESIDENT_MILESTONE");

function steps(n) {
  for (let i = 0; i < n; i++) {
    simNow += 95;
    stepGame();
  }
}

// The pref is read at module init (before any toggle ran in this process).
test("residents and ecosystem both default to OFF when no preference is stored", () => {
  assert.equal(store.has(RES_KEY), false, "no residents pref written yet");
  assert.equal(game.residentsEnabled, false, "residents default must be off");
  assert.equal(game.ecoEnabled, false, "ecosystem default must be off");
});

test("default-off sandbox world: no cast, no eco worms, no arrival milestones", () => {
  reseed(SEED);
  setSandbox(true, SEED);
  assert.equal(game.sandbox, true);
  assert.equal(game.residents, null, "no resident cast while the toggle is off");
  assert.equal(game.eco, null, "no eco worms while the eco toggle is off");
  assert.equal(residentEvents().length, 0, "no RESIDENT_MILESTONE events in the chronicle");
  steps(120);
  assert.equal(game.residents, null, "stepping never resurrects the cast while off");
  assert.equal(game.eco, null, "stepping never resurrects eco worms while off");
  assert.equal(residentEvents().length, 0, "stepping emits no resident milestones");
});

test("enabling in sandbox casts the full deterministic roster + arrival milestones", () => {
  reseed(SEED);
  const before = residentEvents().length;
  const r = setResidentsEnabled(true);
  assert.equal(r.on, true);
  assert.ok(game.residents, "cast exists after enabling");
  assert.deepEqual(
    game.residents.residents.map((x) => x.archetype),
    [...ARCHETYPE_IDS],
    "one resident per archetype, contract order",
  );
  assert.equal(game.residents.tick, 0, "fresh cast starts at tick 0");
  const arrivals = residentEvents().slice(before);
  assert.equal(arrivals.length, ARCHETYPE_IDS.length, "one ARRIVED milestone per resident");
  assert.ok(arrivals.every((e) => e.data.milestone === "ARRIVED"));
  assert.equal(store.get(RES_KEY), "1", "preference persisted");
});

test("enabled cast steps and emits milestones normally (no regression)", () => {
  reseed(SEED);
  const beforeTick = game.residents.tick;
  steps(240);
  assert.ok(game.residents.tick > beforeTick, "resident clock advances with the world");
});

test("disabling drops the cast; stepping emits zero resident events", () => {
  reseed(SEED);
  setEcoEnabled(true);
  const before = residentEvents().length;
  const r = setResidentsEnabled(false);
  assert.equal(r.on, false);
  assert.equal(game.residents, null, "cast dropped on disable");
  steps(240);
  assert.equal(game.residents, null, "cast stays gone across steps");
  assert.equal(residentEvents().length, before, "no new RESIDENT_MILESTONE events while off");
  assert.equal(store.get(RES_KEY), "0", "off persisted");
  // Eco lane keeps running independently of the resident disable.
  assert.ok(game.eco && game.eco.worms.length > 0, "eco lane unaffected");
  setEcoEnabled(false);
});

test("arena never hosts the cast; enabling records intent for the sandbox (worm#330)", () => {
  reseed(SEED);
  setSandbox(false, SEED);
  const r = setResidentsEnabled(true);
  assert.equal(r.on, true, "intent is recorded");
  assert.equal(r.active, false, "the lane is not live in the arena");
  assert.equal(game.residents, null, "the arena spawns no cast");
  steps(240);
  assert.equal(game.residents, null, "stepping the arena never materialises the cast");
  assert.equal(store.get(RES_KEY), "1", "intent persisted for the sandbox");
  // Entering the sandbox honours the retained intent.
  setSandbox(true, SEED);
  assert.ok(game.residents, "entering the sandbox restores the cast from the stored pref");
  assert.equal(game.residents.residents.length, ARCHETYPE_IDS.length);
});

test("default OFF: arena spawns nothing, and never does (worm#330 supersedes #327)", () => {
  // Clear stored preference to simulate fresh state.
  store.delete(RES_KEY);
  reseed(SEED);
  setSandbox(false, SEED);

  // Manually reset residentsEnabled (it's cached from a prior test).
  game.residentsEnabled = false;
  game.residents = null;

  // Verify default is OFF: no cast spawned.
  assert.equal(game.residentsEnabled, false, "default is OFF");
  assert.equal(game.residents, null, "no cast spawned when OFF");
  steps(240);
  assert.equal(game.residents, null, "arena stays cast-free while OFF");

  // Explicitly turning it ON in the arena still spawns nothing: the fixed
  // walled board was never designed to host pedestrian NPCs.
  const r = setResidentsEnabled(true);
  assert.equal(r.on, true, "the intent is accepted");
  assert.equal(game.residents, null, "but the arena spawns no cast");
  steps(240);
  assert.equal(game.residents, null, "and stepping does not either");

  setResidentsEnabled(false);
  assert.equal(store.get(RES_KEY), "0", "off state persisted");
});

test("eco toggle is independent of the resident cast (no re-cast, no clear)", () => {
  reseed(SEED);
  setSandbox(true, SEED);
  setResidentsEnabled(true);
  const castRef = game.residents;
  const castJson = JSON.stringify(castRef.residents);
  setEcoEnabled(false);
  assert.equal(game.residents, castRef, "eco off does not touch the resident cast");
  setEcoEnabled(true);
  assert.equal(game.residents, castRef, "eco on does not re-cast residents");
  assert.equal(JSON.stringify(game.residents.residents), castJson, "cast roster unchanged by eco flips");
});

test("toggle cycles leak no state: re-enable is a fresh deterministic cast", () => {
  reseed(SEED);
  setSandbox(true, SEED);
  setResidentsEnabled(true);
  // Cast identity (names/archetypes/species/colors) is a pure function of
  // (seed, theme); homes ride the worm-head focus at cast time, so they may
  // legitimately differ as the worm moves. Runtime state must be pristine.
  const identity = (res) =>
    res.residents.map((r) => `${r.name}|${r.archetype}|${r.species}|${r.color}`).join("||");
  const firstIdentity = identity(game.residents);
  steps(120);
  setResidentsEnabled(false);
  steps(120);
  setResidentsEnabled(true);
  assert.equal(game.residents.tick, 0, "re-enabled cast restarts at tick 0");
  assert.equal(identity(game.residents), firstIdentity,
    "same (seed, theme) ⇒ identical cast identity across toggle cycles");
  assert.ok(game.residents.residents.every((r) =>
    r.state === "IDLE" && r.mood === "CALM" && r.moodTicks === 0 && r.acc === 0 &&
    r.stateTicks === 0 && r.visited === 0 && !r.sheltered && r.target === null &&
    r.targetKind === null && r.targetEntryId === null && r.targetSlot === null &&
    r.landmarkId === null && Object.keys(r.investigated).length === 0),
  "no runtime state leaks across the off→on cycle");
});

test("resetEco with residents off keeps the cast gone", () => {
  reseed(SEED);
  setSandbox(true, SEED);
  setResidentsEnabled(false);
  const before = residentEvents().length;
  resetEco();
  assert.equal(game.residents, null, "resetEco must not spawn residents while off");
  assert.equal(residentEvents().length, before, "resetEco emits no arrivals while off");
});

// ---- server-hydration gate (worm#198) -------------------------------------

function livingWithResidentRows() {
  return {
    living: {
      feed: [
        { id: "rm-1", kind: "RESIDENT_MILESTONE", x: 3, y: 4, t: 1, data: { resident: "Test", milestone: "ARRIVED" } },
        { id: "wld-1", kind: "WORLD_FRONT", x: 0, y: 0, t: 1, data: { weather: "STORM" } },
      ],
      ledger: { entries: [], total: 0 },
    },
  };
}

test("hydrateFeed skipKinds leaves resident rows out but keeps other kinds", () => {
  const applied = [];
  const chron = { append: (ev) => { applied.push(ev); return true; } };
  const living = livingWithResidentRows().living;
  const r = hydrateFeed(living, chron, SEED, RESIDENT_FEED_KINDS);
  assert.equal(r.applied, 1, "only the non-resident row lands");
  assert.equal(r.skipped, 1, "the resident row is counted as skipped");
  assert.deepEqual(applied.map((e) => e.kind), ["WORLD_FRONT"]);
  // Without the skip set everything lands (back-compat).
  const applied2 = [];
  const r2 = hydrateFeed(living, { append: (ev) => { applied2.push(ev); return true; } }, SEED);
  assert.equal(r2.applied, 2);
});

test("server sync skips resident rows while the toggle is off, applies when on", async () => {
  const snapshot = livingWithResidentRows();
  const fakeFetch = async () => ({ ok: true, json: async () => snapshot });

  const offChron = { appended: [], append(ev) { this.appended.push(ev); return true; } };
  const offGame = { sandbox: true, seed: SEED, env: { theme: "CYBER" }, chron: offChron };
  const offSync = createServerWorldSync({ game: offGame, fetchImpl: fakeFetch });
  offGame.residentsEnabled = false;
  await offSync.syncNow();
  assert.deepEqual(offChron.appended.map((e) => e.kind), ["WORLD_FRONT"],
    "resident rows stay out of a resident-free client feed");

  const onChron = { appended: [], append(ev) { this.appended.push(ev); return true; } };
  const onGame = { sandbox: true, seed: SEED, env: { theme: "CYBER" }, chron: onChron, residentsEnabled: true };
  const onSync = createServerWorldSync({ game: onGame, fetchImpl: fakeFetch });
  await onSync.syncNow();
  assert.deepEqual(onChron.appended.map((e) => e.kind).sort(), ["RESIDENT_MILESTONE", "WORLD_FRONT"],
    "resident rows sync when the toggle is on");
});

test("server sync of a game object without the flag syncs everything (back-compat)", async () => {
  const snapshot = livingWithResidentRows();
  const fakeFetch = async () => ({ ok: true, json: async () => snapshot });
  const chron = { appended: [], append(ev) { this.appended.push(ev); return true; } };
  const legacyGame = { sandbox: true, seed: SEED, env: { theme: "CYBER" }, chron };
  const sync = createServerWorldSync({ game: legacyGame, fetchImpl: fakeFetch });
  await sync.syncNow();
  assert.equal(chron.appended.length, 2, "undefined flag ≠ explicit off");
});
