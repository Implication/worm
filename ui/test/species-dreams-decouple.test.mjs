// Decoupling tests: the main worm's species/brain, world dream sweeps, and
// sandbox NPC ecosystem are independent systems — toggling or resetting one
// must not disable, clear, or override the others.
import test from "node:test";
import assert from "node:assert/strict";

// Minimal DOM + localStorage stubs so game.js can be imported headlessly.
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
  setItem: (k, v) => { store.set(k, String(v)); },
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

const {
  game, setSandbox, setSpecies, cycleSpecies,
  setDreamsEnabled, forceDream, clearDream, resetDreams,
  setEcoEnabled, resetEco,
} = await import("../src/game.js");

const initialDreamsEnabled = game.dreamsEnabled;

function resetAll() {
  store.clear();
  setSandbox(false, 1337);
  setEcoEnabled(true);
  setDreamsEnabled(true);
  clearDream();
  setSpecies(null);
}

test("dreams default to off when no preference is stored", () => {
  assert.equal(initialDreamsEnabled, false, "dreams should be off by default");
});

test("species selection works independently when both dreams and NPC ecosystem are off", () => {
  resetAll();
  setEcoEnabled(false);
  setDreamsEnabled(false);

  assert.equal(game.ecoEnabled, false);
  assert.equal(game.dreamsEnabled, false);

  const picked = setSpecies("APEX");
  assert.equal(picked.ok, true);
  assert.equal(game.species, "APEX");
  assert.equal(picked.pilotBrain, "autopilot-v2");

  const next = cycleSpecies(1);
  assert.equal(next.ok, true);
  assert.notEqual(game.species, "APEX");

  const bad = setSpecies("NOT_A_SPECIES");
  assert.equal(bad.ok, false);

  // Clearing override falls back to world default without touching eco/dreams.
  const cleared = setSpecies(null);
  assert.equal(cleared.ok, true);
  assert.equal(game.species, "FORAGER");
  assert.equal(game.ecoEnabled, false);
  assert.equal(game.dreamsEnabled, false);
});

test("toggling NPC ecosystem off/on does not reset species or stop active dreams", () => {
  resetAll();
  setSandbox(true, 42);
  setSpecies("CAUTIOUS");
  const forced = forceDream("SOLAR_FLARE");
  assert.equal(forced.ok, true);
  assert.equal(game.dream?.id, "SOLAR_FLARE");
  assert.ok(game.eco, "sandbox NPCs active before toggle");

  setEcoEnabled(false);
  assert.equal(game.eco, null, "NPC population cleared");
  assert.equal(game.species, "CAUTIOUS", "main worm species survives eco toggle");
  assert.equal(game.dreamsEnabled, true, "dreams stay enabled");
  assert.equal(game.dream?.id, "SOLAR_FLARE", "active dream survives eco toggle");
  assert.ok(game.dreamScheduler, "dream scheduler survives eco toggle");

  setEcoEnabled(true);
  assert.ok(game.eco, "NPC population restored");
  assert.equal(game.species, "CAUTIOUS");
  assert.equal(game.dream?.id, "SOLAR_FLARE");
});

test("toggling dreams off/on resolves dreams without affecting species or NPC ecosystem", () => {
  resetAll();
  setSandbox(true, 99);
  setSpecies("SPRINT");
  assert.ok(game.eco, "sandbox NPCs running");
  const prevEco = game.eco;

  const f = forceDream("GLITCH_ECLIPSE");
  assert.equal(f.ok, true);
  assert.equal(game.dream?.id, "GLITCH_ECLIPSE");

  setDreamsEnabled(false);
  assert.equal(game.dream, null, "active dream resolved when dreams disabled");
  assert.equal(game.dreamScheduler, null, "dream scheduler cleared");
  assert.equal(forceDream("SOLAR_FLARE").ok, false, "forceDream refused while dreams off");
  assert.equal(game.species, "SPRINT", "main worm species unaffected by dreams toggle");
  assert.equal(game.eco, prevEco, "NPC ecosystem unaffected by dreams toggle");

  setDreamsEnabled(true);
  assert.ok(game.dreamScheduler, "dream scheduler restored");
  assert.equal(forceDream("NEON_BLACKOUT").ok, true, "forceDream works again");
  assert.equal(game.species, "SPRINT");
  assert.equal(game.eco, prevEco);
});

test("resetEco and resetDreams are independent", () => {
  resetAll();
  setSandbox(true, 7);
  setSpecies("SCAVENGER");
  assert.equal(forceDream("BLOSSOM_MIGRATION").ok, true);

  const ecoRes = resetEco();
  assert.equal(ecoRes.on, true);
  assert.equal(game.dream?.id, "BLOSSOM_MIGRATION", "resetEco must not cancel active dream");
  assert.equal(game.species, "SCAVENGER", "resetEco must not wipe species pick");

  const ecoBeforeDreamReset = game.eco;
  const dreamRes = resetDreams();
  assert.equal(dreamRes.on, true);
  assert.equal(game.dream, null, "resetDreams clears active dream");
  assert.equal(game.eco, ecoBeforeDreamReset, "resetDreams must not respawn NPCs");
  assert.equal(game.species, "SCAVENGER", "resetDreams must not wipe species pick");
});
