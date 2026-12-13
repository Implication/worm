// Motivation input contract tests (worm#125, A6) for the A2 shot planner.
//
// A6 lets an occasional live event (resident milestone / weather front)
// motivate the NEXT selection entry without ever interrupting a shot:
//
//  - The planner consumes an optional `motivation: { id }` input. At the next
//    SELECTION event (opening hold / arc generation) an available, non-recent
//    motivated subject takes that selection. The current shot is never
//    touched — the hold finishes first ("finish the current hold, then favor
//    an available subject").
//  - The event draw stream is a pure function of the attempt counter: a
//    motivation override changes which candidate RESOLVES the draw, never the
//    draws themselves. With no (or an unusable) motivation the schedule stays
//    byte-identical to the pre-A6 planner.
//  - Quiet wides are never starved by construction: the override applies to
//    exactly one selection per grant, and the renderer only presents the
//    motivated subject as a candidate while the episode is live.
//  - Reduced motion ignores motivation entirely (static framing contract).
//  - A vanished motivated subject falls back through the existing bounded
//    reframe path — no cut, no error.
//
// Harness mirrors ui/test/shot-planner.test.mjs (synthetic time grid, pose
// feedback, frozen candidate copies).
import test from "node:test";
import assert from "node:assert/strict";
import { createShotPlanner, MOTION, SHOT_DEFAULTS as D } from "../src/shot-planner.js";

const SEED = 121;
const STORY_ID = "story:weather:HURRICANE";

const BASE_CANDIDATES = Object.freeze([
  Object.freeze({ id: "worm", x: 0, y: 0, z: 0, radius: 1.2 }),
  Object.freeze({ id: "wide", x: 6, y: 0, z: -4, radius: 8 }),
  Object.freeze({ id: STORY_ID, x: 12, y: 0.5, z: 3, radius: 2 }),
]);

function poseOf(shot) {
  return {
    target: { x: shot.target.x, y: shot.target.y, z: shot.target.z },
    azimuth: shot.azimuth,
    elevation: shot.elevation,
    distance: shot.distance,
  };
}

function uniformGrid(from, to, hz) {
  const out = [];
  const step = 1 / hz;
  for (let t = from; t < to - 1e-9; t += step) out.push(Number(t.toFixed(6)));
  return out;
}

/**
 * Drive a planner over a grid. scenario(t) returns the optional input
 * overrides ({ motivation }); everything else is fed back (pose, candidates,
 * motion) so takeover/vanish detection behaves like the renderer loop.
 */
function run({ seed = SEED, grid, motion = MOTION.FULL, scenario = () => ({}) }) {
  const planner = createShotPlanner({ seed });
  const samples = [];
  let lastPose = null;
  let lastCandidates = BASE_CANDIDATES;
  for (const t of grid) {
    const over = scenario(t) || {};
    if (over.candidates !== undefined) lastCandidates = over.candidates;
    if (over.motion !== undefined) motion = over.motion;
    const shot = planner.plan({
      t,
      aspect: 16 / 9,
      motion: over.motion === undefined ? motion : over.motion,
      pose: lastPose,
      candidates: lastCandidates,
      motivation: over.motivation,
    });
    lastPose = poseOf(shot);
    samples.push({ t, shot, snap: planner.snapshot() });
  }
  return { planner, samples };
}

function sampleKey(s) {
  return `${s.shot.shotId}|${s.shot.phase}|${s.shot.targetId}|`
    + `${s.shot.azimuth.toFixed(9)}|${s.shot.elevation.toFixed(9)}|${s.shot.distance.toFixed(9)}|`
    + `${s.shot.target.x.toFixed(9)}|${s.shot.target.y.toFixed(9)}|${s.shot.target.z.toFixed(9)}`;
}

function firstBoundaryIndex(samples) {
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].shot.shotId !== samples[i - 1].shot.shotId) return i;
  }
  return -1;
}

function segmentsOf(samples) {
  const segs = [];
  for (const s of samples) {
    const last = segs[segs.length - 1];
    if (!last || last.shotId !== s.shot.shotId) {
      segs.push({ shotId: s.shot.shotId, phase: s.shot.phase, targetIds: new Set([s.shot.targetId]) });
    } else {
      last.targetIds.add(s.shot.targetId);
    }
  }
  return segs;
}

const GRID_45S = uniformGrid(0, 45, 10);
const BOUND = D.maxAzSpeed * 0.1 * 1.6 + 1e-6; // 10 Hz bound with smoothstep slack
const BOUND_T = D.maxTargetSpeed * 0.1 * 1.6 + 1e-6;

// ---- 1. the opening selection can be motivated ---------------------------------

test("motivation at the opening hold frames the motivated subject", () => {
  const { samples } = run({ grid: uniformGrid(0, 2, 10), scenario: () => ({ motivation: { id: STORY_ID } }) });
  const first = samples[0].shot;
  assert.equal(first.shotId, "shot-0001");
  assert.equal(first.phase, "hold");
  assert.equal(first.targetId, STORY_ID, "the first selection resolves to the motivated subject");
});

// ---- 2. finish the current hold, then favor the subject --------------------------

test("motivation never changes an in-flight shot; it takes the next selection", () => {
  // A: motivated from t=2 s (mid opening-hold). B: never motivated.
  const a = run({ grid: GRID_45S, scenario: (t) => (t >= 2 ? { motivation: { id: STORY_ID } } : {}) });
  const b = run({ grid: GRID_45S, scenario: () => ({}) });
  const boundary = firstBoundaryIndex(a.samples);
  assert.ok(boundary > 20, `expected the opening hold to finish well inside 45 s (boundary at ${boundary})`);
  // Everything up to the boundary is IDENTICAL — the hold finishes untouched,
  // no rapid cut, no pose nudge while the motivated event is pending.
  for (let i = 0; i < boundary; i++) {
    assert.equal(sampleKey(a.samples[i]), sampleKey(b.samples[i]),
      `sample ${i} (t=${a.samples[i].t}) diverges before the first selection boundary`);
  }
  // The selection that follows the hold (the arc) resolves to the subject.
  const segsA = segmentsOf(a.samples);
  const arcSeg = segsA.find((s) => s.phase === "arc");
  assert.ok(arcSeg, "an arc selection must exist inside 45 s");
  assert.ok(arcSeg.targetIds.has(STORY_ID), `the arc frames the motivated subject (got ${[...arcSeg.targetIds]})`);
  assert.equal(arcSeg.targetIds.size, 1, "the arc holds one subject end to end");
  // The transition is bounded motion, not a cut: worst per-step moves respect
  // the planner's speed caps across the boundary.
  let worstAz = 0;
  let worstTarget = 0;
  for (let i = Math.max(1, boundary - 5); i < Math.min(a.samples.length, boundary + 40); i++) {
    const p = a.samples[i - 1].shot;
    const q = a.samples[i].shot;
    worstAz = Math.max(worstAz, Math.abs(q.azimuth - p.azimuth));
    worstTarget = Math.max(worstTarget,
      Math.abs(q.target.x - p.target.x), Math.abs(q.target.y - p.target.y), Math.abs(q.target.z - p.target.z));
  }
  assert.ok(worstAz <= BOUND, `azimuth step ${worstAz} exceeds the bound across the motivated transition`);
  assert.ok(worstTarget <= BOUND_T, `target step ${worstTarget} exceeds the bound across the motivated transition`);
});

// ---- 3. byte-identical without usable motivation ---------------------------------

test("unusable motivation leaves the schedule byte-identical", () => {
  // A subject that is not a live candidate can never apply: the draws and the
  // resolutions are untouched.
  const withBad = run({ grid: GRID_45S, scenario: () => ({ motivation: { id: "story:weather:UNKNOWN" } }) });
  const plain = run({ grid: GRID_45S, scenario: () => ({}) });
  for (let i = 0; i < GRID_45S.length; i++) {
    assert.equal(sampleKey(withBad.samples[i]), sampleKey(plain.samples[i]),
      `t=${GRID_45S[i]}: an unusable motivation changed the schedule`);
  }
  // A raw string motivation behaves the same (input shape tolerance).
  const withStr = run({ grid: uniformGrid(0, 10, 10), scenario: () => ({ motivation: "story:weather:UNKNOWN" }) });
  const plain10 = run({ grid: uniformGrid(0, 10, 10), scenario: () => ({}) });
  for (let i = 0; i < withStr.samples.length; i++) {
    assert.equal(sampleKey(withStr.samples[i]), sampleKey(plain10.samples[i]));
  }
});

test("motivation never repeats the just-framed subject", () => {
  // Motivate the opening hold; the NEXT selection must not take the same
  // subject twice in a row even while the motivation keeps asking.
  const { samples } = run({
    grid: GRID_45S,
    scenario: (t) => (t < 2 ? { motivation: { id: STORY_ID } } : { motivation: { id: STORY_ID } }),
  });
  assert.equal(samples[0].shot.targetId, STORY_ID);
  const segs = segmentsOf(samples);
  const arcSeg = segs.find((s) => s.phase === "arc");
  assert.ok(arcSeg);
  for (const id of arcSeg.targetIds) {
    assert.notEqual(id, STORY_ID, "no back-to-back repeat of the motivated subject");
  }
});

test("reduced motion ignores motivation (static framing stays static)", () => {
  const red = run({ grid: GRID_45S, motion: MOTION.REDUCED, scenario: () => ({ motion: MOTION.REDUCED, motivation: { id: STORY_ID } }) });
  const redPlain = run({ grid: GRID_45S, motion: MOTION.REDUCED, scenario: () => ({ motion: MOTION.REDUCED }) });
  for (let i = 0; i < GRID_45S.length; i++) {
    assert.equal(sampleKey(red.samples[i]), sampleKey(redPlain.samples[i]),
      `t=${GRID_45S[i]}: reduced motion must not consume motivation differently`);
  }
  // Static framing: the pose never moves.
  let worstAz = 0;
  for (let i = 1; i < red.samples.length; i++) {
    worstAz = Math.max(worstAz, Math.abs(red.samples[i].shot.azimuth - red.samples[i - 1].shot.azimuth));
  }
  assert.ok(worstAz < 1e-12, `reduced-motion framing must be static (worst step ${worstAz})`);
});

// ---- 4. stream purity + determinism ------------------------------------------------

test("the event stream is a pure function of attempts: draws are identical with motivation", () => {
  const a = run({ grid: GRID_45S, scenario: () => ({ motivation: { id: STORY_ID } }) });
  const b = run({ grid: GRID_45S, scenario: () => ({}) });
  assert.equal(a.planner.snapshot().attempts, b.planner.snapshot().attempts,
    "motivation resolves draws differently but must not consume extra draws");
  // Determinism: the same inputs replay the same schedule.
  const a2 = run({ grid: GRID_45S, scenario: () => ({ motivation: { id: STORY_ID } }) });
  for (let i = 0; i < GRID_45S.length; i++) {
    assert.equal(sampleKey(a.samples[i]), sampleKey(a2.samples[i]), "motivated runs must replay exactly");
  }
});

// ---- 5. invalidation falls back without a cut ----------------------------------------

test("a motivated subject that vanishes falls back through the bounded reframe", () => {
  const withoutStory = BASE_CANDIDATES.filter((c) => c.id !== STORY_ID);
  const { samples } = run({
    grid: uniformGrid(0, 8, 10),
    scenario: (t) => (t === 0
      ? { motivation: { id: STORY_ID } }
      : { candidates: withoutStory }),
  });
  assert.equal(samples[0].shot.targetId, STORY_ID, "the opening frames the motivated subject");
  // Once the subject disappears from the live set, the planner falls back —
  // never an exception, never a cut.
  for (let i = 1; i < samples.length; i++) {
    assert.notEqual(samples[i].shot.targetId, STORY_ID, "a vanished subject is never re-framed");
    const p = samples[i - 1].shot;
    const q = samples[i].shot;
    const step = Math.max(Math.abs(q.azimuth - p.azimuth),
      Math.abs(q.target.x - p.target.x), Math.abs(q.target.y - p.target.y), Math.abs(q.target.z - p.target.z));
    assert.ok(step <= Math.max(BOUND, BOUND_T), `t=${samples[i].t}: invalidation step ${step} is unbounded`);
    assert.ok(Number.isFinite(q.azimuth) && Number.isFinite(q.distance));
  }
});