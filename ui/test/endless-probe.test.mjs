// Endless-mode acceptance probe (worm#99): headless harness for the
// deathless-all-modes + length-cap contract. The probe drives the REAL game
// loop (stepGame) headlessly with the same DOM-stub harness as the worm#72
// llm-drive probe — game.js's import chain needs a minimal DOM stub, the pilot
// needs initWasm(), Math.random is a seeded PRNG and performance.now() a fixed
// simulated clock, so every assertion is deterministic under `node --test`.
//
// Acceptance criteria covered (issue #99):
//   1. Endless MANUAL play forced into a lethal move: gameOver stays false,
//      the collision degrades (slide/phase/hold) and NO run-end event fires.
//   2. Endless manual eating past the cap: fruit still scores, worm length
//      never exceeds ENDLESS_MAX_LENGTH.
//   3. LLM drive: the cap applies UNCONDITIONALLY (endless flag off) — the
//      overgrowth fix; plus a 3000-tick overload run that never exceeds the
//      cap and never dies.
//   4. Determinism (worm#68): toggling `endless` mid-run starts a fresh run
//      (endless is part of simConfigKey).
//   5. Regression pin: non-endless manual play keeps FULL death semantics
//      (sim.stepWorld unchanged — the worm still dies).
// The sim-engine half of the cap (stepWorld, endless manual/AI + scrubber
// replay path) is pinned in test/endless.test.mjs (pure, no DOM).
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
globalThis.fetch = async () => ({ json: async () => ({ ok: false }) });

// Fixed simulated clock (dreams/stall lanes read performance.now()).
let simNow = 0;
globalThis.performance = { now: () => simNow };

// Seeded RNG stand-in: every test reseeds so streams stay isolated.
const SEED = 20261210;
let rng = mulberry32(SEED);
Math.random = () => rng();
const reseed = (s) => { rng = mulberry32(s); };

const { game, stepGame, resetGame } = await import("../src/game.js");
const { initWasm } = await import("../src/pilot.js");
const { ENDLESS_MAX_LENGTH } = await import("../src/data.js");
await initWasm();

// Exact death counter: every run-end appends a CRASH_SITE milestone before the
// respawn reset (same trick as the worm#72 probe).
function withDeathCounter(fn) {
  const chron = game.chron;
  const orig = chron.append.bind(chron);
  let deaths = 0;
  chron.append = (ev) => { if (ev && ev.kind === "CRASH_SITE") deaths++; return orig(ev); };
  try { return { result: fn(), deaths }; } finally { chron.append = orig; }
}

// Scenario setup. Config keys (aiMode/walls/endless) are set BEFORE
// resetGame — worm#68's replay guard stamps _replayCfg there, so a later
// change would reset the run mid-scenario. Dream scheduler is nulled to keep
// the RNG stream clean; env is pinned explicitly so tests can't leak into
// each other through the shared game.env object.
function scenario(opts) {
  reseed(opts.seed);
  game.aiMode = opts.aiMode !== false;
  game.endless = !!opts.endless;
  game.llmDrive = opts.llmDrive || null;
  game.env.walls = opts.walls || "WRAP";
  game.env.obstacles = opts.obstacles || "CLEAR";
  game.env.food = opts.food || "FEAST";
  resetGame();
  game.dreamScheduler = null;
  game.pendingDir = null;
  game.llmDriveStats.phases = 0;
  game.llmDriveStats.holds = 0;
}

// A worm of `length` segments lying along y=8 (head at x=10, body trailing
// left) with one fruit directly ahead at (fx, 8), heading RIGHT.
function pinEatSetup(length, fx) {
  game.worm = Array.from({ length }, (_, i) => ({ x: 10 - i, y: 8 }));
  game.foods = [{ x: fx, y: 8, phase: 0, shape: "apple" }];
  game.rocks = [];
  game.dirIdx = 0;
}

// ---- 1. endless manual: lethal move degrades, never dies -------------------

test("endless manual: forced lethal move degrades — gameOver stays false, no run-end event", () => {
  scenario({ seed: SEED + 1, aiMode: false, endless: true, walls: "SOLID" });
  // Head pinned at the right wall facing RIGHT: straight = bounds (lethal).
  // The degrade helper must slide (DOWN is free) instead of killWorm.
  game.worm = [{ x: 21, y: 8 }, { x: 20, y: 8 }, { x: 19, y: 8 }, { x: 18, y: 8 }];
  game.rocks = [];
  game.foods = [];
  game.dirIdx = 0;
  const { deaths } = withDeathCounter(() => { stepGame(); });
  assert.equal(game.gameOver, false, "endless manual play never game-overs");
  assert.equal(deaths, 0, "no World Scribe run-end events in endless mode");
  assert.deepEqual(game.worm[0], { x: 21, y: 9 }, "the lethal move degraded into a slide");
  assert.equal(game.dirIdx, 1, "slid along the wall (DOWN)");
  assert.equal(game.llmDriveStats.phases + game.llmDriveStats.holds, 0,
    "degrade telemetry stays LLM-only — endless manual runs never touch it");
});

// ---- 2. endless manual: eating past the cap scores but doesn't grow --------

test("endless manual: eats past the cap — fruit still scores, length never exceeds the cap", () => {
  scenario({ seed: SEED + 2, aiMode: false, endless: true });
  // Start one below the cap: the first fruit grows INTO the cap exactly...
  pinEatSetup(ENDLESS_MAX_LENGTH - 1, 11);
  stepGame();
  assert.equal(game.score, 10, "the first fruit scored");
  assert.equal(game.worm.length, ENDLESS_MAX_LENGTH, "growth reached the cap exactly");
  // ...every fruit after that pops the tail anyway: score, no growth.
  game.foods = [{ x: 12, y: 8, phase: 0, shape: "apple" }];
  stepGame();
  assert.equal(game.score, 20, "eating past the cap still scores");
  assert.equal(game.worm.length, ENDLESS_MAX_LENGTH, "the tail popped — no growth past the cap");
  assert.equal(game.gameOver, false);
});

// ---- 3. LLM drive: the cap applies UNCONDITIONALLY (overgrowth fix) --------

test("LLM drive: cap holds with the endless flag OFF — eats past cap, no growth", () => {
  scenario({ seed: SEED + 3, aiMode: false, endless: false,
    llmDrive: { frozen: false, speedMul: 1.0, chaos: 0.0, hunger: 0.0 } });
  pinEatSetup(ENDLESS_MAX_LENGTH, 11);
  stepGame();
  assert.equal(game.score, 10, "the fruit scored under LLM drive");
  assert.equal(game.worm.length, ENDLESS_MAX_LENGTH, "LLM overgrowth fix: length held at the cap");
  game.foods = [{ x: 12, y: 8, phase: 0, shape: "apple" }];
  stepGame();
  assert.equal(game.score, 20);
  assert.equal(game.worm.length, ENDLESS_MAX_LENGTH, "still capped on the second fruit");
  assert.equal(game.gameOver, false);
});

test("LLM overload probe: 3000 ticks — never exceeds the cap, never dies", () => {
  scenario({ seed: SEED + 4, aiMode: true,
    llmDrive: { frozen: false, speedMul: 3.2, chaos: 0.35, hunger: 0.8 } });
  let maxLen = 0;
  const { deaths } = withDeathCounter(() => {
    for (let i = 0; i < 3000; i++) {
      simNow += 40; // governed overload interval at TURBO (52 / 3.2 clamped)
      stepGame();
      if (game.worm.length > maxLen) maxLen = game.worm.length;
    }
  });
  assert.equal(deaths, 0, "the overload run must survive (degrade path, as worm#72)");
  assert.equal(game.gameOver, false);
  assert.ok(maxLen <= ENDLESS_MAX_LENGTH,
    `LLM overgrowth fix: max length ${maxLen} must stay <= ${ENDLESS_MAX_LENGTH}`);
  assert.ok(game.score > 0, "the capped worm still eats and scores");
  assert.ok(game.llmDriveStats.phases + game.llmDriveStats.holds > 0,
    "collision degradation engaged during the run (the cap makes it survivable)");
});

// ---- 4. determinism: toggling endless mid-run starts a fresh run -----------

test("determinism: endless toggling mid-run resets to a fresh run (simConfigKey)", () => {
  scenario({ seed: SEED + 5, aiMode: false, endless: false });
  for (let i = 0; i < 20; i++) { simNow += 40; stepGame(); }
  assert.ok(game.tick > 0, "the run advanced before the toggle");
  game.endless = true; // part of simConfigKey — stepGame's guard must reset
  stepGame();
  assert.equal(game.tick, 0, "toggling endless started a fresh run");
  assert.equal(game.score, 0, "fresh run — score reset");
  assert.equal(game.worm.length, 4, "fresh run — spawn worm");
  assert.equal(game.gameOver, false);
  // The fresh endless run ticks normally from here (no repeated resets). The
  // degrade path doesn't mirror sim's game.tick (pre-existing LLM-path
  // behavior) — the replay log's tick is the authority on the degrade path.
  stepGame();
  assert.equal(game.replay.tick, 1, "the endless run continues without another reset");
  assert.deepEqual(game.worm[0], { x: 11, y: 8 }, "the fresh endless run moves");
});

// ---- 5. regression pin: non-endless manual death semantics unchanged -------

test("non-endless manual: full death semantics preserved (sim.stepWorld unchanged)", () => {
  scenario({ seed: SEED + 6, aiMode: false, endless: false, walls: "SOLID" });
  // Head pinned at the right wall facing RIGHT — the classic kill.
  game.worm = [{ x: 21, y: 8 }, { x: 20, y: 8 }, { x: 19, y: 8 }, { x: 18, y: 8 }];
  game.rocks = [];
  game.foods = [];
  game.dirIdx = 0;
  const { deaths } = withDeathCounter(() => { stepGame(); });
  assert.equal(game.gameOver, true, "manual non-endless play still dies");
  assert.equal(deaths, 1, "the death is recorded (World Scribe run-end fires)");
  assert.deepEqual(game.worm[0], { x: 21, y: 8 }, "the worm did not move — it died");
});
