// Resident movement cadence QA (worm#327 follow-up).
//
// The cast used to move one cell per *worm tick*, so TURBO / LLM drive / a
// slower-rendering machine all made the residents sprint (~1.3 cells/tick,
// 3-7 cells/s — "rugrats"). Movement is now driven by the wall clock at
// RESIDENT_WALK_CELLS_PER_SEC. These tests pin that so the coupling cannot
// come back.
import test from "node:test";
import assert from "node:assert/strict";
import { resolveArchitecture } from "../src/architecture.js";
import {
  RESIDENT_WALK_CELLS_PER_SEC,
  RESIDENT_MAX_STEP_SEC,
  createResidents,
  stepResidents,
} from "../src/residents.js";

const SEED = 4242;
const CYBER = resolveArchitecture("CYBER", null);
const FOCUS = { x: 0, y: 0 };

function fresh() {
  return createResidents({ seed: SEED, themeId: "CYBER", focus: FOCUS });
}

/** One driver call at wall-clock `nowMs`. */
function step(res, nowMs) {
  const ctx = { seed: SEED, themeId: "CYBER", weather: "CLEAR", arch: CYBER };
  if (nowMs !== undefined) ctx.nowMs = nowMs;
  return stepResidents(res, ctx);
}

/** Move-steps performed by the whole cast (one per accumulator firing). */
function moveSteps(res) {
  return res.residents.reduce((s, r) => s + r.stateTicks, 0);
}

/** Expected move-steps for the cast over `secs` of real time. */
function expectedSteps(res, secs) {
  return res.residents.reduce((s, r) => s + RESIDENT_WALK_CELLS_PER_SEC * r.speedMul * secs, 0);
}

/** Run `calls` steps spread evenly over `totalMs` of wall clock. */
function runWallClock(totalMs, calls) {
  const res = fresh();
  const per = totalMs / calls;
  for (let i = 1; i <= calls; i++) step(res, i * per);
  return res;
}

test("cast walks at human pace on the wall clock, not the worm tick", () => {
  const res = runWallClock(10_000, 600); // 10 s at 60 Hz
  const got = moveSteps(res);
  const want = expectedSteps(res, 10);
  // Each resident can be off by at most one accumulator boundary.
  assert.ok(
    Math.abs(got - want) <= res.residents.length,
    `10 s of wall clock must yield ~${want.toFixed(1)} move-steps, got ${got}`,
  );
});

test("cadence is independent of tick/frame rate (same elapsed time, same distance)", () => {
  const slowLoop = runWallClock(8_000, 80);   // 100 ms per call
  const fastLoop = runWallClock(8_000, 800);  // 10 ms per call
  const a = moveSteps(slowLoop);
  const b = moveSteps(fastLoop);
  assert.ok(
    Math.abs(a - b) <= slowLoop.residents.length,
    `10x the call rate must not change distance: ${a} vs ${b}`,
  );
});

test("fast worm tick no longer drags the cast along", () => {
  // 60 calls of 16.7 ms (1 s) must NOT equal 60 legacy ticks (~1 cell each).
  const res = runWallClock(1_000, 60);
  const got = moveSteps(res);
  const legacy = res.residents.reduce((s, r) => s + r.speedMul * 60, 0);
  assert.ok(got < legacy * 0.5, `wall-clock cadence must be far below the legacy ${legacy.toFixed(1)} steps, got ${got}`);
});

test("a long pause is clamped, never a teleport", () => {
  const res = fresh();
  step(res, 1_000);
  const before = moveSteps(res);
  step(res, 1_000 + 60_000); // tab hidden for a minute
  const fired = moveSteps(res) - before;
  const maxFired = res.residents.reduce(
    (s, r) => s + RESIDENT_MAX_STEP_SEC * RESIDENT_WALK_CELLS_PER_SEC * r.speedMul, 0,
  );
  assert.ok(fired <= Math.ceil(maxFired), `60 s gap must clamp to <=${maxFired.toFixed(2)} steps, got ${fired}`);
});

test("no wall clock keeps the legacy one-move-per-tick cadence", () => {
  const res = fresh();
  for (let i = 0; i < 10; i++) step(res);
  const got = moveSteps(res);
  const want = res.residents.reduce((s, r) => s + r.speedMul * 10, 0);
  assert.ok(Math.abs(got - want) <= res.residents.length, `legacy fallback: ~${want.toFixed(1)} steps, got ${got}`);
  assert.equal(res.lastMoveMs, null, "legacy mode leaves the wall clock untouched");
});

test("no resident exceeds a human walking bound", () => {
  const secs = 30;
  const res = runWallClock(secs * 1000, 1800);
  for (const r of res.residents) {
    const cellsPerSec = (RESIDENT_WALK_CELLS_PER_SEC * r.speedMul);
    assert.ok(cellsPerSec <= 2.0, `${r.archetype} walks ${cellsPerSec.toFixed(2)} cells/s — above the 2.0 human bound`);
  }
  // And the whole cast stays in the same order of magnitude as a stroll.
  const mean = moveSteps(res) / res.residents.length / secs;
  assert.ok(mean > 0.4 && mean < 2.0, `mean cast speed ${mean.toFixed(2)} cells/s is outside the stroll band`);
});
