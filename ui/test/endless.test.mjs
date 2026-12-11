// Endless-mode length cap contracts (worm#99). Pure-module tests: no DOM, no
// WASM. The cap lives in TWO movement engines — sim.stepWorld (the endless
// manual/AI + scrubber-replay path) and game.js moveHead (the llmDrive
// degrade path, covered by the headless probe below) — so the same contract is
// pinned here for the sim engine: at ENDLESS_MAX_LENGTH fruit still scores but
// the tail pops anyway (no growth), and the cap is gated on config.endless.
import test from "node:test";
import assert from "node:assert/strict";
import { createWorld, stepWorld } from "../src/sim.js";
import { ENDLESS_MAX_LENGTH } from "../src/data.js";
import { createRng } from "../src/rng.js";

const ARENA = { seed: 1337, sandbox: false, walls: "WRAP", obstacles: "CLEAR", food: "FEAST", fruits: ["apple", "gem"], aiMode: true };

function snapshot(state) {
  return JSON.stringify({
    worm: state.worm, foods: state.foods, rocks: state.rocks,
    score: state.score, dirIdx: state.dirIdx, gameOver: state.gameOver, tick: state.tick,
  });
}

// Deterministic direction policy (stands in for the WASM pilot in tests).
function policyDirs(n, policySeed) {
  const r = createRng(policySeed);
  const dirs = [];
  for (let i = 0; i < n; i++) dirs.push(r.nextInt(0, 3));
  return dirs;
}

// Synthetic scenario: a `length`-segment worm lying along y=8 (head at x=10,
// body trailing left), one fruit directly ahead at (11,8), heading RIGHT.
// Stepping once eats it. Synthetic body cells are fine — stepWorld only reads
// the worm for collision + growth.
function eatScenario(length, endless) {
  const cfg = endless ? { ...ARENA, endless: true } : ARENA;
  const state = createWorld(cfg);
  state.worm = Array.from({ length }, (_, i) => ({ x: 10 - i, y: 8 }));
  state.foods = [{ x: 11, y: 8, phase: 0, shape: "apple" }];
  state.dirIdx = 0;
  const outcome = stepWorld(state, cfg, 0);
  return { cfg, state, outcome };
}

test("endless: eating at the cap still scores, but the tail pops (no growth)", () => {
  const { state, outcome } = eatScenario(ENDLESS_MAX_LENGTH, true);
  assert.equal(outcome.ate, true, "fruit was eaten");
  assert.equal(outcome.died, false);
  assert.equal(state.score, 10, "the fruit still scored");
  assert.equal(state.worm.length, ENDLESS_MAX_LENGTH, "length held at the cap");
  assert.deepEqual(state.worm[0], { x: 11, y: 8 }, "head still advanced");
});

test("endless: growth reaches the cap exactly (cap-1 eats -> cap, not cap-1)", () => {
  const { state } = eatScenario(ENDLESS_MAX_LENGTH - 1, true);
  assert.equal(state.worm.length, ENDLESS_MAX_LENGTH, "the cap is reachable, not one short");
});

test("non-endless: the cap does NOT apply — growth past the cap is unchanged", () => {
  const { state } = eatScenario(ENDLESS_MAX_LENGTH, false);
  assert.equal(state.worm.length, ENDLESS_MAX_LENGTH + 1, "classic growth semantics preserved");
});

test("endless: cap never breaks determinism (same config + headings => same world)", () => {
  const cfg = { ...ARENA, endless: true };
  const a = createWorld(cfg), b = createWorld(cfg);
  const dirs = policyDirs(300, 7);
  for (const d of dirs) { stepWorld(a, cfg, d); stepWorld(b, cfg, d); }
  assert.equal(snapshot(a), snapshot(b));
  assert.ok(a.worm.length <= ENDLESS_MAX_LENGTH,
    "an endless run never exceeds the cap, whatever it eats");
});
