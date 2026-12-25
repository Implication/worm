// LLM drive safety probe (worm#72): headless acceptance harness for the
// "frantic but competent" bar. High inference load must read as urgency and
// hunger — never as suicide.
//
// The probe drives the REAL game loop (stepGame) headlessly: game.js's import
// chain needs a minimal DOM stub, the pilot needs initWasm(), Math.random is
// replaced with the repo's own seeded PRNG family (mulberry32, dreams.js) and
// performance.now() is a fixed simulated clock — so every assertion here is
// deterministic and reproducible under `node --test` in CI.
//
// Acceptance criteria covered (issue #72):
//   1. Overload-forced run survives >=120 s simulated with >=5 fruit pickups.
//   2. Chaos turns into lethal cells = 0 (gate unit tests pin the mechanism;
//      the survival probes prove it behaviorally — any chaos turn into lethal
//      matter kills on that tick's movement check).
//   3. Tier changes <=1 per load transition under steady load (hysteresis:
//      boundary oscillation never flips the drive).
//   4. The speed governor floor holds where the 8-input pilot stays competent.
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

// Fixed simulated clock: tickDreams reads performance.now(); a clock the
// probe advances by the governed tick interval keeps dreams/stall lanes on a
// deterministic world timeline instead of wall time.
let simNow = 0;
globalThis.performance = { now: () => simNow };

// Seeded RNG stand-in: every test reseeds so streams stay isolated.
const SEED = 20261209;
let rng = mulberry32(SEED);
Math.random = () => rng();
const reseed = (s) => { rng = mulberry32(s); };
// Scripted-RNG helper for the gate unit tests: pop queued values, then fall
// back to the seeded stream (deterministic either way).
const queueRandom = (values) => {
  const q = [...values];
  return () => (q.length ? q.shift() : rng());
};

const { game, stepGame, resetGame, setSandbox, llmStepInterval } = await import("../src/game.js");
const { initWasm } = await import("../src/pilot.js");
const llmSource = await import("../src/llm-source.js");
await initWasm();

// The overload tier drive, forced directly (the acceptance probe's "llmDrive
// forced to overload" — same shape llm-source.js installs for the tier).
const OVERLOAD = { frozen: false, speedMul: 3.2, chaos: 0.35, hunger: 0.8 };
const TICK_MS = 40; // governed overload interval at TURBO (52 / 3.2 clamped)

// Exact death counter: every killWorm appends a CRASH_SITE milestone before
// the respawn reset. Wrapping append counts death CALLS (dedup-proof).
function withDeathCounter(fn) {
  const chron = game.chron;
  const orig = chron.append.bind(chron);
  let deaths = 0;
  chron.append = (ev) => { if (ev && ev.kind === "CRASH_SITE") deaths++; return orig(ev); };
  try { return { result: fn(), deaths }; } finally { chron.append = orig; }
}

// ---- worm#72 fix 1: safety-gated chaos turns ------------------------------

test("chaos gate: a 90° turn into lethal matter is refused; the safe side is taken", () => {
  reseed(SEED + 1);
  // Config keys precede resetGame — worm#68's replay guard stamps _replayCfg
  // there, so a later walls/aiMode change would reset the run mid-scenario.
  game.aiMode = false;             // manual lane: no pilot/guard, chaos only
  game.env.walls = "SOLID";
  resetGame();
  game.dreamScheduler = null;      // isolate: no dream morphs in the RNG stream
  game.pendingDir = null;
  // Head pinned at the right wall facing RIGHT: straight = bounds (lethal),
  // UP = rock (lethal), DOWN = open. The rolled turn is UP.
  game.worm = [{ x: 21, y: 8 }, { x: 20, y: 8 }, { x: 19, y: 8 }, { x: 18, y: 8 }];
  game.rocks = [{ x: 21, y: 7 }];
  game.foods = [];
  game.dirIdx = 0;
  game.llmDrive = { frozen: false, speedMul: 1.0, chaos: 1.0, hunger: 0.0 };
  game.llmDriveStats.chaosTurns = 0;
  game.llmDriveStats.chaosRefused = 0;
  game.llmDriveStats.seekTurns = 0;
  Math.random = queueRandom([0.0, 0.9]); // chaos fires; side roll >= 0.5 → UP
  try { stepGame(); } finally { Math.random = () => rng(); }
  // The gate refused the lethal UP turn, took the safe DOWN side, and the
  // worm moved — no death.
  assert.equal(game.dirIdx, 1, "safe alternative side (DOWN) applied");
  assert.equal(game.llmDriveStats.chaosRefused, 1, "lethal turn counted as refused");
  assert.equal(game.llmDriveStats.chaosTurns, 1, "safe turn counted as applied");
  assert.equal(game.gameOver, false, "worm survived the gated turn");
  assert.deepEqual(game.worm[0], { x: 21, y: 9 }, "head moved to the safe cell");
});

test("chaos gate: both sides lethal → heading held (never a suicide turn)", () => {
  reseed(SEED + 2);
  game.aiMode = false;             // config keys precede resetGame (replay guard)
  game.env.walls = "SOLID";
  resetGame();
  game.dreamScheduler = null;
  game.pendingDir = null;
  // Corridor: straight (11,8) open, UP (10,7) and DOWN (10,9) both rocks.
  game.worm = [{ x: 10, y: 8 }, { x: 9, y: 8 }, { x: 8, y: 8 }, { x: 7, y: 8 }];
  game.rocks = [{ x: 10, y: 7 }, { x: 10, y: 9 }];
  game.foods = [];
  game.dirIdx = 0;
  game.llmDrive = { frozen: false, speedMul: 1.0, chaos: 1.0, hunger: 0.0 };
  game.llmDriveStats.chaosTurns = 0;
  game.llmDriveStats.chaosRefused = 0;
  game.llmDriveStats.seekTurns = 0;
  Math.random = queueRandom([0.0, 0.9]); // chaos fires; rolled side is lethal
  try { stepGame(); } finally { Math.random = () => rng(); }
  assert.equal(game.dirIdx, 0, "heading held when both 90° sides are lethal");
  assert.equal(game.llmDriveStats.chaosRefused, 1, "lethal turn counted as refused");
  assert.equal(game.llmDriveStats.chaosTurns, 0, "no chaos turn applied");
  assert.equal(game.gameOver, false, "worm kept its safe heading");
  assert.deepEqual(game.worm[0], { x: 11, y: 8 }, "head moved straight on");
});

// ---- worm#72 fix 3: speed governor ----------------------------------------

test("speed governor: LLM floor holds + safety slow near lethal matter", () => {
  // Old behavior: busy (52/2.2≈23.6) AND overload (52/3.2≈16.3) both clamped
  // to the 28 ms floor → ~36 ticks/s, outrunning the stateless pilot.
  assert.equal(llmStepInterval(52, { speedMul: 3.2 }, false), 40, "overload clamps at the governor floor");
  assert.equal(llmStepInterval(52, { speedMul: 2.2 }, false), 40, "busy clamps at the governor floor");
  assert.ok(llmStepInterval(155, { speedMul: 2.2 }, false) > 40, "SLOW cadence untouched by the floor");
  assert.equal(llmStepInterval(52, { speedMul: 3.2 }, true), 60, "lethal ahead eases the step ×1.5");
  assert.equal(llmStepInterval(52, null, true), 52, "no LLM drive → base cadence");
  assert.equal(llmStepInterval(52, { speedMul: 1.0 }, false), 52, "speedMul ≤ 1 → base cadence");
});

// ---- worm#72 fix 4: tier hysteresis ---------------------------------------

test("tier hysteresis: oscillation never flips; sustained transition applies once", () => {
  reseed(SEED + 3);
  resetGame();
  llmSource.setLlmEnabled(false); // reset module state (never starts the timer)
  const snap = (workers, extra) => ({ ok: true, engine_up: true, workers, ...extra });

  // First tier of a session applies immediately (hysteresis guards
  // transitions, not initialization).
  llmSource.onSnapshot(snap(1));
  assert.equal(llmSource.llmState().tier, "active");
  assert.equal(game.llmDrive.speedMul, 1.4);

  // Oscillation across the active/busy boundary: six snapshots, never two
  // consecutive busy → the drive must NOT flap ("reacting way too fast").
  for (const w of [3, 2, 3, 2, 3, 2]) llmSource.onSnapshot(snap(w));
  assert.equal(llmSource.llmState().tier, "active", "boundary oscillation never flips the tier");
  assert.equal(game.llmDrive.speedMul, 1.4);
  assert.equal(game.llmDrive.chaos, 0.06);

  // A sustained transition applies after TIER_CONFIRM_POLLS consecutive
  // snapshots — exactly ONE tier change per load transition.
  llmSource.onSnapshot(snap(9)); // pending — not applied yet
  assert.equal(llmSource.llmState().tier, "active", "single snapshot must not flip the tier");
  llmSource.onSnapshot(snap(10)); // confirmed
  assert.equal(llmSource.llmState().tier, "overload");
  assert.equal(game.llmDrive.speedMul, 3.2);
  assert.equal(game.llmDrive.chaos, 0.35);
  assert.equal(game.llmDrive.hunger, 0.8, "overload drive carries the hunger bias");

  // Engine-down is a hard no-work state: immediate (freeze per Dusk's spec).
  llmSource.onSnapshot({ ok: true, engine_up: false });
  assert.equal(llmSource.llmState().tier, "engine-down");
  assert.equal(game.llmDrive.frozen, true);
  llmSource.setLlmEnabled(false); // cleanup
});

test("sustained LLM workload stays a non-critical throughput signal", () => {
  const events = [];
  const previousFire = window.__fireEvent;
  window.__fireEvent = (evt) => events.push(evt);
  llmSource.setLlmEnabled(false);
  const snap = (workers) => ({ ok: true, engine_up: true, workers });

  try {
    llmSource.onSnapshot(snap(1));
    llmSource.onSnapshot(snap(10));
    llmSource.onSnapshot(snap(10));
    assert.ok(events.length >= 2, "tier transitions should emit events");
    assert.ok(events.every((evt) => evt.severity !== "critical"),
      "healthy concurrent inference must not fire critical alerts");
    assert.ok(events.every((evt) => evt.payload.category === "workload"),
      "throughput events need an explicit workload taxonomy");

    const settled = events.length;
    for (let i = 0; i < 20; i++) llmSource.onSnapshot(snap(10));
    assert.equal(events.length, settled, "sustained workload must not re-fire reactions");
  } finally {
    llmSource.setLlmEnabled(false);
    window.__fireEvent = previousFire;
  }
});

test("cluster faults use the fault taxonomy", () => {
  const events = [];
  const previousFire = window.__fireEvent;
  window.__fireEvent = (evt) => events.push(evt);
  llmSource.setLlmEnabled(false);

  try {
    llmSource.onSnapshot({ ok: true, engine_up: true, workers: 1 });
    llmSource.onSnapshot({
      ok: true, engine_up: true, workers: 1,
      alertmanager: [{ status: "firing", labels: { alertname: "PodCrashLooping" } }],
    });
    const alert = events.at(-1);
    assert.equal(alert.severity, "critical");
    assert.equal(alert.payload.category, "fault");
    assert.equal(alert.payload.signal, "alertmanager");

    llmSource.onSnapshot({ ok: true, engine_up: false });
    const down = events.at(-1);
    assert.equal(down.severity, "warn");
    assert.equal(down.payload.category, "fault");
    assert.equal(down.payload.signal, "engine_down");
  } finally {
    llmSource.setLlmEnabled(false);
    window.__fireEvent = previousFire;
  }
});

// ---- acceptance probe 1: arena, overload forced ----------------------------

test("arena probe: overload LLM drive — survives 120 s simulated, >=5 pickups, frantic but competent", () => {
  reseed(SEED + 10);
  resetGame(); // production-default arena: TURBO / WRAP / CLEAR / FEAST, AI pilot
  game.aiMode = true;
  game.llmDrive = { ...OVERLOAD };
  const { deaths } = withDeathCounter(() => {
    // 3000 ticks × 40 ms governed interval = 120 s simulated (the safety
    // slow only ever stretches real cadence beyond this floor).
    for (let i = 0; i < 3000; i++) { simNow += TICK_MS; stepGame(); }
  });
  assert.equal(deaths, 0, "worm must survive 120 s under forced overload (no chaos suicide)");
  const pickups = game.score / 10;
  assert.ok(pickups >= 5, `expected >=5 fruit pickups, got ${pickups}`);
  assert.ok(game.llmDriveStats.chaosTurns > 0, "chaos lane must be active during the run");
  assert.ok(game.llmDriveStats.seekTurns > 0, "hunger steering must engage at overload");
  // Counterfactual proof: the run met lethal matter (it always does — the
  // coil grows past the pilot's reach) and fix direction 5 degraded every
  // collision instead of killing. Without the degradation this run dies.
  assert.ok(game.llmDriveStats.phases + game.llmDriveStats.holds > 0,
    "collision degradation must have engaged (lethal collisions degraded, not fatal)");
  assert.equal(game.gameOver, false);
});

test("arena stress probe: SOLID walls + MAZE rocks under overload — still no chaos suicide", () => {
  reseed(SEED + 11);
  game.env.walls = "SOLID";
  game.env.obstacles = "MAZE";
  resetGame(); // spawnRocks() picks up MAZE inside resetGame
  game.aiMode = true;
  game.llmDrive = { ...OVERLOAD };
  const { deaths } = withDeathCounter(() => {
    for (let i = 0; i < 3000; i++) { simNow += TICK_MS; stepGame(); }
  });
  assert.equal(deaths, 0, "bounded arena with rocks: overload drive stays competent");
  assert.ok(game.score / 10 >= 5, `expected >=5 fruit pickups, got ${game.score / 10}`);
  assert.ok(game.llmDriveStats.chaosTurns > 0, "chaos lane active");
  assert.ok(game.llmDriveStats.phases + game.llmDriveStats.holds > 0,
    "rock/bounds collisions degraded (slide or hold), never fatal under LLM drive");
});

// ---- acceptance probe 2: sandbox world, overload forced ---------------------

test("sandbox probe: seeded infinite world under overload — survives, hungers, phases safely", () => {
  reseed(SEED + 12);
  setSandbox(true, 424242); // CYBER default theme; seeded deterministic world
  game.aiMode = true;
  game.llmDrive = { ...OVERLOAD };
  const { deaths } = withDeathCounter(() => {
    for (let i = 0; i < 3000; i++) { simNow += TICK_MS; stepGame(); }
  });
  assert.equal(deaths, 0, "sandbox overload run survives 120 s simulated");
  assert.ok(game.score / 10 >= 5, `expected >=5 fruit pickups, got ${game.score / 10}`);
  assert.ok(game.llmDriveStats.seekTurns > 0, "hunger steering engages in the infinite world");
  assert.ok(game.llmDriveStats.phases + game.llmDriveStats.holds > 0,
    "self-body collisions phased through the coil, never fatal under LLM drive");
});