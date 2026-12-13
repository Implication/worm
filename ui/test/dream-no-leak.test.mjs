// Dream no-leak contract tests (worm#200): with the persisted Dreams toggle
// OFF, the world must show zero dream activation — no scheduler, no sweep, no
// morph state — no matter which lane reaches for it (timeline tick, forced
// probe, world reseed, or an externally dropped scheduler/sweep object). The
// persisted flag is the single source of truth: every activation path in
// game.js consults it, and tickDreams cleans anything that outlived the
// toggle. Also pins the subtler-presentation constant the renderer caps dream
// blends at (#200 work item 3).
//
// Headless harness: DOM/localStorage stubs + a fixed performance.now clock,
// same pattern as species-dreams-decouple.test.mjs. Pure modules ⇒ node --test.
import test from "node:test";
import assert from "node:assert/strict";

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

// Fixed clock: game.js reads performance.now() for the dream timeline, so
// the test controls exactly when sweeps would be due.
let simNow = 0;
globalThis.performance = { now: () => simNow };

const {
  game, setSandbox, setDreamsEnabled, forceDream, clearDream, resetDreams,
  newWorldSchedule, stepGame,
} = await import("../src/game.js");
const { createDreamScheduler } = await import("../src/dreams.js");
const { DREAM_MOOD_INTENSITY } = await import("../src/data.js");

// Back to a known off-state world. aiMode is set BEFORE setSandbox so the
// replay config stamps the manual lane (no wasm/pilot work inside stepGame).
function resetAll() {
  store.clear();
  simNow = 0;
  game.aiMode = false;
  game.paused = false;
  game.gameOver = false;
  setSandbox(false, 1337);
  setDreamsEnabled(false);
}

test("off state: no world path ever creates a dream scheduler", () => {
  resetAll();
  assert.equal(game.dreamsEnabled, false);
  assert.equal(game.dreamScheduler, null);
  // Every world-schedule lane consults the flag before creating a timeline.
  newWorldSchedule();
  assert.equal(game.dreamScheduler, null, "reseed created a scheduler while off");
  setSandbox(true, 42);
  assert.equal(game.dreamScheduler, null, "sandbox reseed created a scheduler while off");
  resetDreams();
  assert.equal(game.dreamScheduler, null, "resetDreams created a scheduler while off");
  assert.equal(game.dream, null);
  const f = forceDream("SOLAR_FLARE");
  assert.equal(f.ok, false);
  assert.match(f.reason, /dreams are off/);
});

test("toggle off mid-sweep restores the captured baseline (zero state activation)", () => {
  resetAll();
  setSandbox(true, 99);
  setDreamsEnabled(true);
  const baselineWeather = game.env.weather;
  const f = forceDream("SOLAR_FLARE");
  assert.equal(f.ok, true);
  assert.equal(game.dream?.id, "SOLAR_FLARE");
  assert.equal(game.env.weather, "EMBERFALL", "sweep morphed the weather");
  setDreamsEnabled(false);
  assert.equal(game.dream, null, "sweep cleared");
  assert.equal(game.dreamScheduler, null, "scheduler stopped");
  assert.equal(game.env.weather, baselineWeather, "weather restored to the pre-sweep baseline");
  assert.equal(forceDream("NEON_BLACKOUT").ok, false, "force refused while off");
  // Re-enable: the timeline comes back and forcing works again.
  setDreamsEnabled(true);
  assert.ok(game.dreamScheduler, "scheduler restored");
  assert.equal(forceDream("NEON_BLACKOUT").ok, true);
  clearDream();
  assert.equal(game.dream, null);
  assert.equal(game.env.weather, baselineWeather);
});

test("flag is the source of truth: an injected scheduler cannot activate while off", () => {
  resetAll();
  setSandbox(false, 7);
  setDreamsEnabled(false);
  const baselineWeather = game.env.weather;
  // The exact orphan shape #200 must survive: something drops a live
  // scheduler behind the flag's back (first sweep due at t=1s).
  game.dreamScheduler = createDreamScheduler({ seed: 5, firstDelayMs: 1000, minGapMs: 1000 });
  simNow = 5000; // past firstDelay — a live scheduler WOULD fire right here
  stepGame();
  assert.equal(game.dreamScheduler, null, "off-state tick discards an injected scheduler");
  assert.equal(game.dream, null, "no sweep activated while off");
  assert.equal(game.env.weather, baselineWeather, "weather untouched");
  // Keep ticking for several seeded gaps: still nothing activates.
  for (let i = 0; i < 6; i++) { simNow += 20000; stepGame(); }
  assert.equal(game.dream, null);
  assert.equal(game.dreamScheduler, null);
  // An injected sweep OBJECT is resolved by the same guard, not held:
  // resolveDream restores the captured baseline (weather field) cleanly.
  game.dream = {
    id: "SOLAR_FLARE",
    def: { id: "SOLAR_FLARE", label: "Solar Flare" },
    weather: baselineWeather,
    fruit: {},
  };
  stepGame();
  assert.equal(game.dream, null, "injected sweep object resolved while off");
  assert.equal(game.env.weather, baselineWeather, "resolve restored the captured baseline");
});

test("dream presentation is capped subtler than a full morph (#200)", () => {
  // The renderer caps a dream's palette/atmosphere blend at this fraction —
  // the subtler leaked presentation IS the intended style; reactive moods
  // keep the full k=1 blend.
  assert.ok(DREAM_MOOD_INTENSITY > 0 && DREAM_MOOD_INTENSITY < 1,
    `dream blend intensity ${DREAM_MOOD_INTENSITY} must be a strict sub-morph fraction`);
});