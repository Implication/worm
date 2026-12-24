// Seed lifecycle (worm#365): world identity rolls a FRESH random seed on
// boot, on theme hops and on sandbox on/off flips — death/respawn keeps the
// seed, and an explicit seed (share-a-number) applies verbatim.
//
// Headless pattern mirrors residents-toggle.test.mjs (DOM + localStorage
// stubs). The getElementById stub caches per id so the #sandbox-seed mirror
// (syncSeedInput) is observable.
import test from "node:test";
import assert from "node:assert/strict";

// ---- DOM stubs (game.js touches document at import time) ------------------
const els = new Map();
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
  removeItem: (k) => { store.delete(String(k)); },
  clear: () => { store.clear(); },
  key: (i) => Array.from(store.keys())[i] ?? null,
  get length() { return store.size; },
};
globalThis.document = {
  getElementById: (id) => {
    if (!els.has(id)) els.set(id, stubEl());
    return els.get(id);
  },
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
let simNow = 0;
globalThis.performance = { now: () => simNow };

const { game, setSandbox, reseedWorld, resetGame } = await import("../src/game.js");

const MAX_SEED = 0x7fffffff; // 2^31 - 1 — randomSeed's positive 31-bit ceiling

test("module default seed stays the deterministic library fallback", () => {
  // Node imports (probes, harvest harness) keep 1337; the browser boot
  // re-rolls via reseedWorld() before the first frame (main.js).
  assert.equal(game.seed, 1337);
});

test("sandbox flip without an explicit seed rolls a fresh world seed", () => {
  const before = game.seed;
  const r = setSandbox(true); // flip, no seed
  assert.equal(r.on, true);
  assert.notEqual(game.seed, before, "a mode flip must re-roll the seed");
  assert.ok(game.seed >= 1 && game.seed <= MAX_SEED, `seed out of range: ${game.seed}`);
  // The run config rebuilt around the new seed (stepGame's config-key key).
  assert.ok(game._replayCfg.startsWith(`${game.seed}|`),
    `fresh run must be stamped with the new seed: ${game._replayCfg}`);
  // The seed input mirrors the live seed.
  assert.equal(els.get("sandbox-seed").value, String(game.seed));
});

test("sandbox flip WITH an explicit seed applies it verbatim (share-a-number)", () => {
  const r = setSandbox(false, 4242); // flip back, explicit seed
  assert.equal(r.on, false);
  assert.equal(game.seed, 4242);
  assert.equal(els.get("sandbox-seed").value, "4242");
});

test("explicit re-apply of the current seed is a no-op roll (Rebuild button)", () => {
  setSandbox(true, 4242);
  const before = game.seed;
  setSandbox(true, 4242); // same mode + same explicit seed
  assert.equal(game.seed, before, "an explicit same-seed apply must not re-roll");
});

test("same-mode call without a seed does not re-roll (idempotent re-apply)", () => {
  setSandbox(true, 4242);
  const before = game.seed;
  setSandbox(true); // already sandbox, no seed
  assert.equal(game.seed, before, "a no-flip call must not re-roll");
});

test("reseedWorld() rolls a new seed, rebuilds the run and mirrors the input", () => {
  setSandbox(true, 4242);
  const before = game.seed;
  const s = reseedWorld();
  assert.equal(s, game.seed, "reseedWorld returns the new seed");
  assert.notEqual(game.seed, before);
  assert.ok(game._replayCfg.startsWith(`${game.seed}|`),
    `reseeded run must be stamped with the new seed: ${game._replayCfg}`);
  assert.equal(els.get("sandbox-seed").value, String(game.seed));
});

test("death/respawn keeps the seed (resetGame is the respawn primitive)", () => {
  setSandbox(true, 999);
  const seedAtDeath = game.seed;
  game.score = 120; // a run in progress
  resetGame(); // what killWorm / btn-reset / restart-overlay all funnel into
  assert.equal(game.seed, seedAtDeath, "respawn must stay in the same world");
  assert.equal(game.score, 0);
});

test("consecutive flips yield distinct seeds (lifecycle variance)", () => {
  const seen = new Set();
  let on = game.sandbox;
  for (let i = 0; i < 25; i++) {
    on = !on; // always flip so every iteration re-rolls
    setSandbox(on);
    seen.add(game.seed);
  }
  assert.ok(seen.size >= 20, `25 flips should yield ~25 distinct seeds (got ${seen.size})`);
});