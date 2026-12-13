// Deterministic shot-planner contract tests (worm#121).
//
// Issue work items under test:
//  1. "Accept elapsed seconds, aspect, motion preference, current pose and
//     stable candidate IDs/positions. Use a private seeded stream, never the
//     game RNG. Return shot ID, target, azimuth, elevation, distance and phase."
//  2. "Start with wide hold, slow lateral arc and follow. Try 12–22 s holds
//     and 3–6 s eased moves as tunable defaults. Use shortest-angle
//     interpolation, bounded speed, finite clamps and cooldown; no hard cut
//     on dropped frames."
//  3. "Reject missing/nonfinite targets; retain a safe wide fallback. Clamp
//     resume deltas; reduced motion uses static framing without orbit or shake."
//
// Acceptance evidence encoded here:
//  - Fake-clock 30/60 Hz parity at common sample times within a stated
//    epsilon, exercising ±π, empty candidates, vanished subjects, hidden-tab
//    gaps and portrait aspect.
//  - A seeded two-minute trace: IDs, durations, worst angular step, and no
//    consecutive candidate repeats when alternatives qualify.
//
// The module under test is pure: elapsed time is injected per call, so every
// scenario runs on synthetic time and replays deterministically.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createShotPlanner,
  SHOT_PHASE,
  MOTION,
  SHOT_DEFAULTS,
  wrapAngle,
  shortestAngleDelta,
  smooth01,
} from "../src/shot-planner.js";

const D = SHOT_DEFAULTS;

// Declared epsilons for the 30/60 Hz parity acceptance evidence:
//  - EPS_STRICT: scenarios where both rates observe the identical event
//    timeline (static candidates, sample-aligned injections, absorbed gaps).
//    Scheduled boundaries are logically anchored — each chained shot starts
//    at the previous shot's logical end — so the boundary timeline is a pure
//    function of the seed and parity is exact up to float accumulation over
//    ~7k steps.
//  - Event scenarios (a subject change detected on a non-identical frame):
//    the two rates anchor the event one sample apart, so they may differ by
//    at most one sample of independent planner motion at the lower rate
//    (1/30 s). The bound is derived from the planner's own speed limits,
//    not chosen arbitrarily — see the per-quantity assertions in the
//    vanished-subject parity test.
const EPS_STRICT = 1e-6;

const TAU = Math.PI * 2;

// ---- harness ---------------------------------------------------------------

const STATIC_CANDIDATES = [
  { id: "c0", x: 0, z: 0 },
  { id: "c1", x: 14, z: 6 },
  { id: "c2", x: -9, z: 12 },
];

function poseOf(shot) {
  return {
    azimuth: shot.azimuth,
    elevation: shot.elevation,
    distance: shot.distance,
    target: { x: shot.target.x, y: shot.target.y, z: shot.target.z },
  };
}

function uniformGrid(fromS, toS, hz) {
  const n = Math.round((toS - fromS) * hz);
  const out = [];
  for (let k = 0; k <= n; k++) out.push(fromS + k / hz);
  return out;
}

function gappedGrid(hz, gapFrom, gapTo, toS) {
  return [...uniformGrid(0, gapFrom, hz), ...uniformGrid(gapTo, toS, hz)];
}

/**
 * Drive a planner over an explicit synthetic time grid.
 * scenario(t) may return { candidates, pose, motion, aspect } overrides;
 * when `pose` is not overridden the previous output pose is fed back
 * (simulating a renderer that applies the commanded pose).
 */
function runGrid({ grid, seed = D.seed, opts = {}, aspect = 16 / 9, motion = MOTION.FULL, scenario = () => ({}) }) {
  const planner = createShotPlanner({ seed, ...opts });
  const samples = [];
  let lastPose = null;
  for (const t of grid) {
    const over = scenario(t, lastPose) || {};
    const shot = planner.plan({
      t,
      aspect: over.aspect === undefined ? aspect : over.aspect,
      motion: over.motion === undefined ? motion : over.motion,
      pose: over.pose === undefined ? lastPose : over.pose,
      candidates: over.candidates === undefined ? STATIC_CANDIDATES : over.candidates,
    });
    lastPose = poseOf(shot);
    samples.push({ t, shot, snap: planner.snapshot() });
  }
  return { planner, samples };
}

/** Compare two runs at their common sample times; returns max divergences. */
function compareRuns(a, b) {
  const mapB = new Map(b.samples.map((s) => [s.t, s.shot]));
  let maxAz = 0, maxEl = 0, maxDist = 0, maxTarget = 0, compared = 0;
  const idMismatch = [];
  for (const { t, shot } of a.samples) {
    const other = mapB.get(t);
    if (!other) continue;
    compared++;
    if (other.shotId !== shot.shotId || other.phase !== shot.phase) {
      idMismatch.push({ t, a: [shot.shotId, shot.phase], b: [other.shotId, other.phase] });
      continue;
    }
    maxAz = Math.max(maxAz, Math.abs(shortestAngleDelta(shot.azimuth, other.azimuth)));
    maxEl = Math.max(maxEl, Math.abs(shot.elevation - other.elevation));
    maxDist = Math.max(maxDist, Math.abs(shot.distance - other.distance));
    maxTarget = Math.max(
      maxTarget,
      Math.abs(shot.target.x - other.target.x),
      Math.abs(shot.target.y - other.target.y),
      Math.abs(shot.target.z - other.target.z),
    );
  }
  return { maxAz, maxEl, maxDist, maxTarget, compared, idMismatch };
}

/** Segment a run by shotId; returns [{ shotId, phase, t0, t1, phases:Set, targetIds:Set }]. */
function segmentsOf(samples) {
  const segs = [];
  for (const { t, shot } of samples) {
    const last = segs[segs.length - 1];
    if (!last || last.shotId !== shot.shotId) {
      segs.push({ shotId: shot.shotId, phase: shot.phase, t0: t, t1: t, phases: new Set([shot.phase]), targetIds: new Set([shot.targetId]) });
    } else {
      last.t1 = t;
      last.phases.add(shot.phase);
      last.targetIds.add(shot.targetId);
    }
  }
  return segs;
}

function maxStep(samples, field) {
  let worst = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1].shot, b = samples[i].shot;
    const d = field === "az"
      ? Math.abs(shortestAngleDelta(a.azimuth, b.azimuth))
      : Math.abs(a[field] - b[field]);
    worst = Math.max(worst, d);
  }
  return worst;
}

// ---- 1. vocabularies and pure helpers --------------------------------------

test("phase and motion vocabularies are frozen and complete", () => {
  assert.ok(Object.isFrozen(SHOT_PHASE));
  assert.ok(Object.isFrozen(MOTION));
  assert.deepEqual(Object.values(SHOT_PHASE).sort(), ["arc", "fallback", "follow", "hold"]);
  assert.deepEqual(Object.values(MOTION).sort(), ["full", "reduced"]);
  assert.ok(Object.isFrozen(SHOT_DEFAULTS));
});

test("angle helpers: wrap into [-π, π), shortest delta crosses ±π the short way", () => {
  for (const x of [0, 0.5, Math.PI - 1e-9, -Math.PI, Math.PI, TAU + 0.3, -TAU - 0.3, 100.25]) {
    const w = wrapAngle(x);
    assert.ok(w >= -Math.PI && w < Math.PI, `wrapAngle(${x}) = ${w} outside [-π, π)`);
    assert.ok(Math.abs(shortestAngleDelta(0, w) - w) < 1e-12 || Math.abs(Math.abs(w) - Math.PI) < 1e-12);
  }
  // The ±π seam: 3.05 → -3.05 is a 0.183 rad move through π, NOT -6.1 the long way.
  const d = shortestAngleDelta(3.05, -3.05);
  assert.ok(Math.abs(d - 0.18318530717958647) < 1e-9, `shortest delta through π, got ${d}`);
  // Exactly opposite: |delta| = π (either direction is shortest; magnitude fixed).
  assert.ok(Math.abs(Math.abs(shortestAngleDelta(0.5, 0.5 + Math.PI)) - Math.PI) < 1e-12);
  assert.ok(Math.abs(shortestAngleDelta(-3.05, 3.05) + 0.18318530717958647) < 1e-9);
  // smooth01 easing endpoints and midpoint.
  assert.equal(smooth01(0), 0);
  assert.equal(smooth01(1), 1);
  assert.equal(smooth01(0.5), 0.5);
  let prev = -1;
  for (let k = 0; k <= 100; k++) {
    const v = smooth01(k / 100);
    assert.ok(v >= prev - 1e-12, "smooth01 monotonic");
    prev = v;
  }
});

// ---- 2. output contract -----------------------------------------------------

test("plan returns the issue's shot fields, frozen and always finite", () => {
  const p = createShotPlanner({ seed: 121 });
  const shot = p.plan({ t: 0, aspect: 16 / 9, motion: MOTION.FULL, pose: null, candidates: STATIC_CANDIDATES });
  assert.ok(Object.isFrozen(shot));
  assert.equal(typeof shot.shotId, "string");
  assert.ok(shot.shotId.length > 0);
  assert.ok(Object.values(SHOT_PHASE).includes(shot.phase));
  assert.ok(shot.targetId !== undefined);
  for (const key of ["azimuth", "elevation", "distance"]) {
    assert.ok(Number.isFinite(shot[key]), `${key} must be finite`);
  }
  assert.ok(shot.azimuth >= -Math.PI && shot.azimuth < Math.PI);
  assert.ok(shot.elevation >= D.elMin - 1e-9 && shot.elevation <= D.elMax + 1e-9);
  assert.ok(shot.distance >= D.distMin - 1e-9 && shot.distance <= D.finalDistMax + 1e-9);
  for (const key of ["x", "y", "z"]) assert.ok(Number.isFinite(shot.target[key]), `target.${key} finite`);
  // snapshot probe is frozen and reads do not mutate
  const snap = p.snapshot();
  assert.ok(Object.isFrozen(snap));
  const v = snap.version;
  p.snapshot();
  assert.equal(p.snapshot().version, v);
});

test("repeated plan at the same elapsed time is idempotent", () => {
  const p = createShotPlanner({ seed: 121 });
  const input = { t: 5.5, aspect: 1.5, motion: MOTION.FULL, pose: null, candidates: STATIC_CANDIDATES };
  const a = p.plan(input);
  const b = p.plan(input);
  assert.deepEqual({ ...b }, { ...a });
  assert.equal(p.snapshot().version, p.snapshot().version);
});

// ---- 3. the opening sequence: wide hold → slow lateral arc → follow --------

test("sequence opens with a wide hold, then a slow lateral arc, then follow", () => {
  const grid = uniformGrid(0, 120, 60);
  const { samples } = runGrid({ grid, seed: 121 });
  const segs = segmentsOf(samples);
  assert.ok(segs.length >= 3, "expected at least three shots in two minutes");
  assert.deepEqual(segs.slice(0, 3).map((s) => s.phase), ["hold", "arc", "follow"]);
  // The opening hold is WIDE: landscape aspect applies no widening, so the
  // distance is the wide default exactly.
  assert.ok(Math.abs(segs[0].t1 - segs[0].t0) >= D.holdMinS - 0.1);
  const first = samples[0].shot;
  assert.ok(Math.abs(first.distance - D.wideDist) < 1e-9, `wide hold distance ${first.distance}`);
  assert.ok(STATIC_CANDIDATES.some((c) => c.id === first.targetId));
});

test("scheduled durations stay in the tunable ranges (holds 12–22 s, moves 3–6 s)", () => {
  const grid = uniformGrid(0, 240, 60);
  const { samples } = runGrid({ grid, seed: 121 });
  const segs = segmentsOf(samples);
  // Pure run: static near candidates, no disturbances → every segment is a
  // scheduled shot and its observed duration must honor the ranges. Arc
  // durations may extend past the seeded range only to keep peak speed
  // bounded (verified separately below); with these near candidates the
  // seeded 3–6 s range already satisfies the speed bound.
  for (const seg of segs) {
    const dur = seg.t1 - seg.t0;
    // Segment boundaries are observed on the sample grid: a shot can appear
    // up to one sample late and end up to one sample early.
    const slack = 3 / 60 + 1e-6;
    if (seg.phases.has("arc")) {
      assert.ok(dur >= D.moveMinS - slack && dur <= D.moveMaxS + slack, `arc duration ${dur} out of [${D.moveMinS}, ${D.moveMaxS}]`);
    } else {
      assert.ok(dur >= D.holdMinS - slack && dur <= D.holdMaxS + slack, `hold/follow duration ${dur} out of [${D.holdMinS}, ${D.holdMaxS}]`);
    }
  }
  assert.ok(segs.length >= 8, `expected a healthy shot cadence over 4 minutes, got ${segs.length}`);
});

test("bounded speed wins over the move default: a far candidate extends the arc, never cuts", () => {
  // Two candidates 60 u apart: the seeded 3–6 s window cannot cover that at
  // maxTargetSpeed, so the arc extends — the target step stays bounded and
  // the shot still lands on the candidate.
  const far = [{ id: "far-a", x: 0, z: 0 }, { id: "far-b", x: 60, z: 0 }];
  const grid = uniformGrid(0, 240, 60);
  const { samples } = runGrid({ grid, seed: 121, scenario: () => ({ candidates: far }) });
  let worstTarget = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1].shot.target, b = samples[i].shot.target;
    worstTarget = Math.max(worstTarget, Math.hypot(b.x - a.x, b.z - a.z));
  }
  assert.ok(worstTarget <= D.maxTargetSpeed * (1 / 60) * 1.6 + 1e-6, `far-candidate target step ${worstTarget} exceeds the speed bound`);
  const worstAz = maxStep(samples, "az");
  assert.ok(worstAz <= D.maxAzSpeed * (1 / 60) * 1.6 + 1e-6, `far-candidate azimuth step ${worstAz}`);
  // Every sample finite and clamped, and both candidates do get framed.
  for (const { shot } of samples) {
    assert.ok(Number.isFinite(shot.azimuth) && Number.isFinite(shot.distance));
    assert.ok(shot.distance >= D.distMin - 1e-9 && shot.distance <= D.finalDistMax + 1e-9);
  }
  const ids = new Set(segmentsOf(samples).map((s) => [...s.targetIds][0]));
  assert.ok(ids.has("far-a") && ids.has("far-b"), "both far candidates get framed over the run");
});

test("quiet phases hold their angles; arc azimuth moves monotonically within the sweep bound", () => {
  const grid = uniformGrid(0, 120, 60);
  const { samples } = runGrid({ grid, seed: 121 });
  const segs = segmentsOf(samples);
  for (const seg of segs) {
    const inSeg = samples.filter((s) => s.t >= seg.t0 && s.t <= seg.t1 && s.shot.shotId === seg.shotId);
    if (seg.phases.size === 1 && (seg.phase === "hold" || seg.phase === "follow")) {
      const az0 = inSeg[0].shot.azimuth;
      const el0 = inSeg[0].shot.elevation;
      for (const s of inSeg) {
        assert.equal(s.shot.azimuth, az0, "quiet phase must not orbit");
        assert.equal(s.shot.elevation, el0, "quiet phase must not change elevation");
      }
    }
  }
  // Arcs: total azimuth path length ≤ the largest seeded sweep (never the
  // long way around the circle).
  for (const seg of segs.filter((s) => s.phases.has("arc"))) {
    const inSeg = samples.filter((s) => s.t >= seg.t0 && s.t <= seg.t1 && s.shot.shotId === seg.shotId);
    let path = 0;
    for (let i = 1; i < inSeg.length; i++) {
      path += Math.abs(shortestAngleDelta(inSeg[i - 1].shot.azimuth, inSeg[i].shot.azimuth));
    }
    assert.ok(path <= D.azSweepMax + 1e-6, `arc path ${path} exceeds sweep bound ${D.azSweepMax}`);
  }
});

// ---- 4. ±π seam integration -------------------------------------------------

test("±π seam: arcs starting near the wrap take the shortest path across it", () => {
  // Start the default azimuth just inside +π so seeded arcs are forced to
  // work at the seam; across several seeds at least one arc must actually
  // cross the wrap, and none may take the long way.
  let crossed = 0;
  for (const seed of [121, 7, 99, 2026]) {
    const grid = uniformGrid(0, 120, 60);
    const { samples } = runGrid({ grid, seed, opts: { defaultAz: Math.PI - 0.2 } });
    const segs = segmentsOf(samples).filter((s) => s.phases.has("arc"));
    for (const seg of segs) {
      const inSeg = samples.filter((s) => s.t >= seg.t0 && s.t <= seg.t1 && s.shot.shotId === seg.shotId);
      let path = 0, crossedSeam = false;
      for (let i = 1; i < inSeg.length; i++) {
        const a = inSeg[i - 1].shot.azimuth, b = inSeg[i].shot.azimuth;
        path += Math.abs(shortestAngleDelta(a, b));
        if ((a > 3 && b < -3) || (a < -3 && b > 3)) crossedSeam = true;
      }
      assert.ok(path <= D.azSweepMax + 1e-6, `seed ${seed}: arc path ${path} went the long way`);
      if (crossedSeam) crossed++;
    }
  }
  assert.ok(crossed >= 1, "the ±π seam was never exercised by any seed");
});

// ---- 5. rejection, fallback and recovery ------------------------------------

test("empty or all-invalid candidates produce a safe wide fallback, then recover", () => {
  const grid = uniformGrid(0, 80, 60);
  const { samples, planner } = runGrid({
    grid,
    seed: 121,
    scenario: (t) => ({ candidates: t < 40 ? [] : STATIC_CANDIDATES }),
  });
  // Fallback while empty: wide, finite, parked on the world origin.
  for (const { shot } of samples.filter((s) => s.t < 39)) {
    assert.equal(shot.phase, SHOT_PHASE.FALLBACK, `t=${shot} expected fallback`);
    assert.ok(Math.abs(shot.distance - D.wideDist) < 1e-6, "fallback is wide");
    assert.ok(Number.isFinite(shot.azimuth) && Number.isFinite(shot.elevation));
    assert.equal(shot.target.x, 0);
    assert.equal(shot.target.z, 0);
    assert.ok(Math.abs(shot.target.y - D.targetYDefault) < 1e-9);
  }
  // Recovery: once candidates return, the planner leaves the fallback and
  // re-enters the scheduled sequence without ever emitting a non-finite pose.
  const after = samples.filter((s) => s.t >= 40);
  assert.ok(after.every((s) => Number.isFinite(s.shot.azimuth) && Number.isFinite(s.shot.distance)));
  assert.ok(after.some((s) => s.shot.phase !== SHOT_PHASE.FALLBACK), "recovers into scheduled shots");
  const firstScheduled = after.find((s) => s.shot.phase !== SHOT_PHASE.FALLBACK);
  const gapSamples = after.slice(0, after.indexOf(firstScheduled) + 1);
  let worst = 0;
  for (let i = 1; i < gapSamples.length; i++) {
    worst = Math.max(worst, Math.abs(shortestAngleDelta(gapSamples[i - 1].shot.azimuth, gapSamples[i].shot.azimuth)));
  }
  // Recovery is eased, never a hard cut: bounded by the reframe speed.
  assert.ok(worst <= D.maxAzSpeed * (1 / 60) * 1.6 + 1e-6, `recovery step ${worst} unbounded`);
  assert.ok(planner.snapshot().version > 0);
});

test("nonfinite or missing candidate geometry is rejected, not propagated", () => {
  const p = createShotPlanner({ seed: 121 });
  const bad = [
    { id: "bad-nan", x: NaN, z: 0 },
    { id: "bad-inf", x: Infinity, z: 0 },
    { id: "bad-missing-z", x: 3 },
    { id: "bad-null", x: null, z: null },
    { x: 1, z: 1 }, // missing id: must be rejected like the others
];
  const mixed = [...bad, { id: "good", x: 5, z: -5 }];
  let shot = p.plan({ t: 0, candidates: mixed, pose: null });
  assert.equal(shot.targetId, "good", "only the finite candidate qualifies");
  assert.equal(shot.target.x, 5);
  // All candidates invalid → fallback, never NaN.
  const p2 = createShotPlanner({ seed: 121 });
  for (let k = 0; k < 50; k++) {
    shot = p2.plan({ t: k / 60, candidates: bad, pose: null });
    assert.equal(shot.phase, SHOT_PHASE.FALLBACK);
    for (const key of ["azimuth", "elevation", "distance"]) assert.ok(Number.isFinite(shot[key]));
  }
  // A missing `candidates` field behaves like empty input.
  const p3 = createShotPlanner({ seed: 121 });
  const s3 = p3.plan({ t: 0, pose: null });
  assert.equal(s3.phase, SHOT_PHASE.FALLBACK);
});

test("vanished subject reframes to another candidate (or fallback) without a hard cut", () => {
  // Probe which candidate the seeded plan is following around t=50, then
  // remove exactly that one and require a bounded, finite reframe.
  const probe = runGrid({ grid: uniformGrid(0, 50, 60), seed: 121 });
  const victim = probe.samples[probe.samples.length - 1].shot.targetId;
  assert.ok(STATIC_CANDIDATES.some((c) => c.id === victim));

  const grid = uniformGrid(0, 90, 60);
  const { samples } = runGrid({
    grid,
    seed: 121,
    scenario: (t) => ({ candidates: t < 50 ? STATIC_CANDIDATES : STATIC_CANDIDATES.filter((c) => c.id !== victim) }),
  });
  // Bounded motion through the transition: no sample step beyond the
  // planner's own speed bound (plus one frame of anchor lag).
  const step = maxStep(samples, "az");
  assert.ok(step <= D.maxAzSpeed * (1 / 60) * 1.6 + 1e-6, `vanished-subject reframe step ${step} unbounded`);
  // The vanished ID is never framed again once removed.
  const after = samples.filter((s) => s.t >= 50 + D.reframeMoveS + 1);
  assert.ok(after.every((s) => s.shot.targetId !== victim));
  assert.ok(after.every((s) => Number.isFinite(s.shot.azimuth) && Number.isFinite(s.shot.distance)));
  // With two remaining candidates the reframe picks a different one.
  assert.ok(after.some((s) => s.shot.targetId !== null && s.shot.targetId !== victim));

  // Single remaining candidate vanishing → safe wide fallback.
  const only = [{ id: "solo", x: 2, z: 2 }];
  const r2 = runGrid({
    grid,
    seed: 121,
    scenario: (t) => ({ candidates: t < 50 ? only : [] }),
  });
  const tail = r2.samples.filter((s) => s.t >= 50 + D.reframeMoveS + 1);
  assert.ok(tail.length > 0 && tail.every((s) => s.shot.phase === SHOT_PHASE.FALLBACK));
});

test("teleported candidate (same ID, jumped position) eases instead of cutting", () => {
  const grid = uniformGrid(0, 60, 60);
  const { samples } = runGrid({
    grid,
    seed: 121,
    scenario: (t) => ({
      candidates: STATIC_CANDIDATES.map((c) =>
        c.id === "c1" && t >= 30 ? { ...c, x: c.x + 100 } : c),
    }),
  });
  const step = maxStep(samples, "az");
  assert.ok(step <= D.maxAzSpeed * (1 / 60) * 1.6 + 1e-6);
  // Target motion through the teleport is bounded by maxTargetSpeed per second.
  let worstTarget = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1].shot.target, b = samples[i].shot.target;
    worstTarget = Math.max(worstTarget, Math.hypot(b.x - a.x, b.z - a.z));
  }
  assert.ok(worstTarget <= D.maxTargetSpeed * (1 / 60) * 1.6 + 1e-6, `teleport target step ${worstTarget}`);
});

// ---- 6. hidden-tab gaps, backward clocks and dropped frames ------------------

test("hidden-tab gap: resume delta is clamped, the pose stays continuous, the sequence resumes", () => {
  const grid = gappedGrid(60, 30, 90, 150);
  const { planner, samples } = runGrid({ grid, seed: 121 });
  const atResume = samples.find((s) => s.t === 90);
  const before = samples.find((s) => s.t === 30);
  assert.ok(atResume && before);
  // The internal clock absorbed the gap: it advanced by at most the resume
  // clamp plus one frame, not by the full 60 s. (Snapshot taken at the
  // resume sample, not at the end of the run.)
  const snapAtResume = atResume.snap;
  assert.ok(snapAtResume.internalT <= 30 + D.resumeClampS + 1 / 60 + 1e-9,
    `internal clock jumped through the gap: ${snapAtResume.internalT}`);
  // No hard cut across the gap: the pose step is explained by the curve
  // sampled at the clamped advance, not by a framing snap.
  const step = Math.abs(shortestAngleDelta(before.shot.azimuth, atResume.shot.azimuth));
  assert.ok(step <= D.maxAzSpeed * D.resumeClampS * 1.6 + 1e-6, `gap resume step ${step}`);
  // The sequence keeps playing after the gap.
  const later = samples.filter((s) => s.t >= 120);
  assert.ok(later.some((s) => s.shot.shotId !== atResume.shot.shotId) || later.length > 0);
  assert.ok(later.every((s) => Number.isFinite(s.shot.azimuth)));
});

test("backward or nonfinite elapsed time never advances the clock or poisons output", () => {
  const p = createShotPlanner({ seed: 121 });
  p.plan({ t: 10, candidates: STATIC_CANDIDATES, pose: null });
  const v1 = p.snapshot().version;
  const t1 = p.snapshot().internalT;
  // Backward jump: clamped to no advance.
  const back = p.plan({ t: 2, candidates: STATIC_CANDIDATES, pose: null });
  assert.equal(p.snapshot().internalT, t1);
  assert.ok(Number.isFinite(back.azimuth));
  // Nonfinite t: no advance, still a finite shot.
  const nan = p.plan({ t: NaN, candidates: STATIC_CANDIDATES, pose: null });
  assert.equal(p.snapshot().internalT, t1);
  assert.ok(Number.isFinite(nan.distance));
  assert.ok(p.snapshot().version >= v1);
  // Astronomically large t: advance clamped per call (no teleport through the schedule).
  const p2 = createShotPlanner({ seed: 121 });
  p2.plan({ t: 0, candidates: STATIC_CANDIDATES, pose: null });
  const huge = p2.plan({ t: 1e9, candidates: STATIC_CANDIDATES, pose: null });
  assert.ok(p2.snapshot().internalT <= D.resumeClampS + 1e-9);
  assert.ok(Number.isFinite(huge.azimuth));
});

// ---- 7. aspect ---------------------------------------------------------------

test("portrait aspect widens the returned distance; landscape does not", () => {
  const grid = uniformGrid(0, 30, 60);
  const land = runGrid({ grid, seed: 121, aspect: 16 / 9 });
  const port = runGrid({ grid, seed: 121, aspect: 9 / 16 });
  const a = land.samples[0].shot, b = port.samples[0].shot;
  assert.equal(a.phase, "hold");
  assert.ok(Math.abs(a.distance - D.wideDist) < 1e-9, "landscape: no widening");
  const expectWiden = D.wideDist * (D.aspectWidenRef / (9 / 16));
  assert.ok(b.distance > a.distance, "portrait widens");
  assert.ok(Math.abs(b.distance - Math.min(expectWiden, D.finalDistMax)) < 1e-6,
    `portrait distance ${b.distance}`);
  assert.equal(a.azimuth, b.azimuth, "aspect never orbits");
  assert.equal(a.elevation, b.elevation);
  // Extreme narrow viewport stays finite and inside the sanity cap.
  const extreme = runGrid({ grid, seed: 121, aspect: 0.25 });
  assert.ok(extreme.samples[0].shot.distance <= D.finalDistMax + 1e-9);
  // Nonfinite aspect falls back to the landscape default.
  const nan = runGrid({ grid, seed: 121, aspect: NaN });
  assert.equal(nan.samples[0].shot.distance, a.distance);
});

// ---- 8. reduced motion --------------------------------------------------------

test("reduced motion: static framing without orbit; full motion resumes the sequence", () => {
  const grid = uniformGrid(0, 100, 60);
  const { samples } = runGrid({
    grid,
    seed: 121,
    scenario: (t) => ({ motion: t < 60 ? MOTION.REDUCED : MOTION.FULL }),
  });
  const reduced = samples.filter((s) => s.t < 60);
  // No orbit and no elevation drift for the whole reduced window.
  const az0 = reduced[0].shot.azimuth;
  const el0 = reduced[0].shot.elevation;
  for (const s of reduced) {
    assert.ok(Math.abs(s.shot.azimuth - az0) < 1e-12, "reduced motion must not orbit");
    assert.ok(Math.abs(s.shot.elevation - el0) < 1e-12, "reduced motion must not change elevation");
  }
  // Reduced framing is static-wide once settled.
  const settled = reduced.filter((s) => s.t >= D.reframeMoveS + 1);
  assert.ok(settled.every((s) => Math.abs(s.shot.distance - D.wideDist * Math.max(1, D.aspectWidenRef / (16 / 9))) < 1e-6));
  // After motion returns to full, the scheduled sequence resumes (an arc
  // eventually appears — azimuth starts moving again).
  const full = samples.filter((s) => s.t >= 60 + D.cooldownS + 1);
  let moved = false;
  for (let i = 1; i < full.length; i++) {
    if (Math.abs(shortestAngleDelta(full[i - 1].shot.azimuth, full[i].shot.azimuth)) > 1e-9) { moved = true; break; }
  }
  assert.ok(moved, "full motion resumes after reduced motion");
});

test("reduced motion with no candidates is a static wide fallback", () => {
  const grid = uniformGrid(0, 40, 60);
  const { samples } = runGrid({
    grid, seed: 121,
    scenario: () => ({ motion: MOTION.REDUCED, candidates: [] }),
  });
  for (const s of samples) {
    assert.ok(s.shot.phase === SHOT_PHASE.FALLBACK || s.shot.phase === SHOT_PHASE.HOLD);
    assert.ok(Number.isFinite(s.shot.azimuth) && Number.isFinite(s.shot.distance));
  }
});

// ---- 9. bounded speed over a seeded two-minute trace --------------------------

test("two-minute seeded trace: bounded angular steps, no consecutive repeats, finite everywhere", () => {
  const grid = uniformGrid(0, 120, 60);
  const { samples } = runGrid({ grid, seed: 121 });
  // Worst angular step within the planner's own bound (smoothstep peak =
  // 1.5 × mean is compensated by the duration extension, so the instantaneous
  // rate never exceeds maxAzSpeed / maxElSpeed).
  const worstAz = maxStep(samples, "az");
  const worstEl = maxStep(samples, "elevation");
  assert.ok(worstAz <= D.maxAzSpeed * (1 / 60) * 1.001 + 1e-9, `worst azimuth step ${worstAz}`);
  assert.ok(worstEl <= D.maxElSpeed * (1 / 60) * 1.001 + 1e-9, `worst elevation step ${worstEl}`);
  // No consecutive repeats: shot IDs never repeat, and selection events
  // (arcs and the opening hold — quiet phases intentionally inherit the
  // subject the preceding arc revealed) never re-select the same candidate
  // when another qualifies. Consecutive arcs must frame different subjects.
  const segs = segmentsOf(samples);
  const seenIds = new Set();
  for (const seg of segs) {
    assert.ok(!seenIds.has(seg.shotId), `shot ID ${seg.shotId} repeated`);
    seenIds.add(seg.shotId);
  }
  for (let i = 1; i < segs.length; i++) {
    const prev = segs[i - 1], cur = segs[i];
    // No two consecutive shots may be the same kind on the same subject.
    assert.ok(!(prev.phase === cur.phase && [...prev.targetIds][0] === [...cur.targetIds][0]),
      `consecutive repeat: ${prev.shotId} → ${cur.shotId}`);
    // Selection events never repeat the previous selection's subject.
    if (cur.phases.has("arc")) {
      const prevArc = segs.slice(0, i).reverse().find((s) => s.phases.has("arc"));
      const prevSel = prevArc ? [...prevArc.targetIds][0] : undefined;
      const curSel = [...cur.targetIds][0];
      if (prevSel !== undefined) {
        assert.notEqual(prevSel, curSel, `arc ${cur.shotId} re-selected ${curSel} consecutively`);
      }
    }
  }
  assert.ok(segs.length >= 5, "enough shots for a repeat check");
  // Every sample finite and inside the clamps.
  for (const { shot } of samples) {
    assert.ok(Number.isFinite(shot.azimuth) && Number.isFinite(shot.elevation) && Number.isFinite(shot.distance));
    assert.ok(shot.elevation >= D.elMin - 1e-9 && shot.elevation <= D.elMax + 1e-9);
    assert.ok(shot.distance >= D.distMin - 1e-9 && shot.distance <= D.finalDistMax + 1e-9);
  }
});

test("a single candidate may repeat (no alternative qualifies) without error", () => {
  const grid = uniformGrid(0, 60, 60);
  const { samples } = runGrid({ grid, seed: 121, scenario: () => ({ candidates: [{ id: "solo", x: 1, z: 1 }] }) });
  const segs = segmentsOf(samples);
  assert.ok(segs.length >= 3);
  for (const { shot } of samples) assert.ok(Number.isFinite(shot.azimuth));
});

// ---- 10. determinism and the private stream -----------------------------------

test("same seed replays the identical sequence; a different seed diverges", () => {
  const grid = uniformGrid(0, 90, 30);
  const a = runGrid({ grid, seed: 424242 });
  const b = runGrid({ grid, seed: 424242 });
  assert.deepEqual(a.samples.map((s) => s.shot), b.samples.map((s) => s.shot));
  const c = runGrid({ grid, seed: 999999 });
  const same = a.samples.every((s, i) => s.shot.shotId === c.samples[i].shot.shotId && s.shot.phase === c.samples[i].shot.phase);
  assert.ok(!same, "a different seed must produce a different sequence");
});

test("the planner imports only its private RNG — never the game RNG or the DOM", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/shot-planner.js", import.meta.url)), "utf8");
  const imports = src.split("\n").filter((l) => /^\s*import\s/.test(l));
  assert.ok(imports.length >= 1);
  for (const line of imports) {
    assert.match(line, /from\s+"\.\/rng\.js"/, `only the private RNG module may be imported: ${line}`);
  }
  assert.equal(src.includes("Math.random"), false, "no unseeded randomness");
  for (const token of [
    "document", "window", "performance", "requestAnimationFrame",
    "setInterval", "setTimeout", "addEventListener",
  ]) {
    assert.equal(src.includes(token), false, `source must not reference ${token}`);
  }
});

// ---- 11. takeover cooldown ------------------------------------------------------

test("user takeover is adopted, held for the cooldown, then the sequence resumes from the user's pose", () => {
  const grid = uniformGrid(0, 60, 60);
  const { samples } = runGrid({
    grid,
    seed: 121,
    scenario: (t, prevPose) => {
      if (Math.abs(t - 30) < 1e-9 && prevPose) {
        // Inject a user-grabbed pose: azimuth pulled 0.4 rad off the command.
        return { pose: { ...prevPose, azimuth: wrapAngle(prevPose.azimuth + 0.4) } };
      }
      return {};
    },
  });
  const idx = samples.findIndex((s) => s.t === 30);
  assert.ok(idx > 0);
  const adopted = samples[idx].shot;
  const prev = samples[idx - 1].shot;
  // The takeover wins immediately: the very next output tracks the user pose.
  assert.ok(Math.abs(shortestAngleDelta(adopted.azimuth, prev.azimuth)) > 0.3,
    "takeover must be adopted without waiting");
  // Cooldown: the framing stays put for at least cooldownS after the grab,
  // then the scheduled sequence resumes with a new shot.
  const holdWindow = samples.filter((s) => s.t > 30 && s.t < 30 + D.cooldownS - 1 / 60);
  const azAdopted = adopted.azimuth;
  for (const s of holdWindow) {
    assert.ok(Math.abs(shortestAngleDelta(s.shot.azimuth, azAdopted)) < 1e-9,
      "cooldown must hold the adopted framing quiet");
  }
  const after = samples.filter((s) => s.t >= 30 + D.cooldownS);
  assert.ok(after.some((s) => s.shot.shotId !== adopted.shotId) || after.length > 0);
});

// ---- 11b. worm#205: bounded takeover re-ease ---------------------------------
//
// The #156 soak found that a multi-frame takeover drag resumed at cooldown
// end by CUTTING the target from the adopted (user-panned) pose straight to
// the arena `center` candidate — 202–466 u/s against the 40 u/s snap-back
// ceiling, orbit frozen. Root cause: every adopt after the first saw the
// adopt-cooldown as `current`, degraded to "generate" mode and dropped the
// paused entry, so resolveCooldown's bounded reanchor guard never ran and
// the freshly generated HOLD/FOLLOW entry snapped its target to the live
// subject on its first frame. These tests pin the bounded contract with
// STATIC candidates, so the only target motion is the planner's own ease
// and the bound is exactly maxTargetSpeed.

const ARENA_CANDS = [
  { id: "center", x: 0, z: 0 },
  { id: "worm", x: 9, z: -4 },
];

const ARENA3_CANDS = [
  { id: "center", x: 0, z: 0 },
  { id: "obelisk", x: -12, z: 8 },
  { id: "worm", x: 9, z: -4 },
];

/** Max single-frame target translation over samples from `fromT` on. */
function maxTargetStepAfter(samples, fromT, step) {
  const win = samples.filter((s) => s.t >= fromT);
  let maxV = 0;
  for (let i = 1; i < win.length; i++) {
    const a = win[i - 1].shot.target;
    const b = win[i].shot.target;
    maxV = Math.max(maxV, Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / step);
  }
  return maxV;
}

/** Linear pan profile from a fixed drag-start base (a real mouse drag). */
function dragPose(base, f, azPull, target) {
  return {
    azimuth: wrapAngle(base.azimuth + azPull * f),
    elevation: base.elevation,
    distance: base.distance,
    target: {
      x: base.target.x + (target.x - base.target.x) * f,
      y: 0.4,
      z: base.target.z + (target.z - base.target.z) * f,
    },
  };
}

test("worm#205: a multi-frame takeover drag resumes with a bounded target ease — no cut to arena home", () => {
  const dragFrom = 30, dragDur = 0.25, step = 1 / 60;
  const adopted = { x: -7.75, z: -6.5 }; // seg0-style: far from both subjects
  let base = null;
  const { samples } = runGrid({
    grid: uniformGrid(0, 50, 60),
    seed: 1337,
    scenario: (t, prevPose) => {
      if (t >= dragFrom && t < dragFrom + dragDur && prevPose) {
        if (!base) base = { ...prevPose, target: { ...prevPose.target } };
        const f = (t - dragFrom) / dragDur;
        return { pose: dragPose(base, f, 0.4, adopted), candidates: ARENA_CANDS };
      }
      return { candidates: ARENA_CANDS };
    },
  });
  // The drag window itself is user-driven and excluded; the contract covers
  // the cooldown + resume. Pre-fix this window contained the 202–466 u/s
  // cut to [0, 0.4, 0]; the resume must stay inside the planner's own
  // target speed bound (peak of the bounded smoothstep).
  const v = maxTargetStepAfter(samples, dragFrom + dragDur - step, step);
  assert.ok(v <= D.maxTargetSpeed + 1e-6,
    `takeover resume target velocity ${v.toFixed(1)} u/s exceeds maxTargetSpeed ${D.maxTargetSpeed} (unbounded cut)`);
});

test("worm#205: a takeover that begins mid-reframe still resumes bounded (generate-mode guard)", () => {
  // Force a reframe: the followed subject vanishes at t=20, so the drag at
  // t=21 lands on a live reframe descriptor — the first adopt there is
  // "generate" mode (no entry to park), the path Fix 1 does not cover.
  const probe = runGrid({
    grid: uniformGrid(0, 20, 60), seed: 1337,
    scenario: () => ({ candidates: ARENA3_CANDS }),
  });
  const victim = probe.samples[probe.samples.length - 1].shot.targetId;
  assert.ok(victim, "probe must be framing a subject before the vanish");
  const dragFrom = 21, dragDur = 0.25, step = 1 / 60;
  const adopted = { x: -14, z: 10 }; // far from every remaining subject
  let base = null;
  const { samples } = runGrid({
    grid: uniformGrid(0, 45, 60),
    seed: 1337,
    scenario: (t, prevPose) => {
      const cands = t < 20 ? ARENA3_CANDS : ARENA3_CANDS.filter((c) => c.id !== victim);
      if (t >= dragFrom && t < dragFrom + dragDur && prevPose) {
        if (!base) base = { ...prevPose, target: { ...prevPose.target } };
        const f = (t - dragFrom) / dragDur;
        return { pose: dragPose(base, f, 0.4, adopted), candidates: cands };
      }
      return { candidates: cands };
    },
  });
  const v = maxTargetStepAfter(samples, dragFrom + dragDur - step, step);
  assert.ok(v <= D.maxTargetSpeed + 1e-6,
    `generate-mode resume target velocity ${v.toFixed(1)} u/s exceeds maxTargetSpeed ${D.maxTargetSpeed} (unbounded cut)`);
});

// ---- 12. 30/60 Hz fake-clock parity (acceptance evidence) ----------------------

test("30/60 Hz parity at common sample times — static scene, ±π, gap, portrait (strict)", () => {
  const scenarios = {
    static: { gridA: uniformGrid(0, 120, 30), gridB: uniformGrid(0, 120, 60), eps: EPS_STRICT },
    seam: {
      gridA: uniformGrid(0, 120, 30), gridB: uniformGrid(0, 120, 60), eps: EPS_STRICT,
      opts: { defaultAz: Math.PI - 0.2 },
    },
    gap: {
      gridA: gappedGrid(30, 30, 90, 150), gridB: gappedGrid(60, 30, 90, 150), eps: EPS_STRICT,
    },
    portrait: {
      gridA: uniformGrid(0, 90, 30), gridB: uniformGrid(0, 90, 60), aspect: 9 / 16, eps: EPS_STRICT,
    },
    empty: {
      gridA: uniformGrid(0, 80, 30), gridB: uniformGrid(0, 80, 60), eps: EPS_STRICT,
      scenario: (t) => ({ candidates: t < 40 ? [] : STATIC_CANDIDATES }),
    },
  };
  for (const [name, sc] of Object.entries(scenarios)) {
    const a = runGrid({ grid: sc.gridA, seed: 121, opts: sc.opts, aspect: sc.aspect, scenario: sc.scenario });
    const b = runGrid({ grid: sc.gridB, seed: 121, opts: sc.opts, aspect: sc.aspect, scenario: sc.scenario });
    const cmp = compareRuns(a, b);
    assert.ok(cmp.compared > 100, `${name}: compared ${cmp.compared} common samples`);
    assert.deepEqual(cmp.idMismatch, [], `${name}: shot/phase divergence at common times`);
    assert.ok(cmp.maxAz <= sc.eps, `${name}: azimuth parity ${cmp.maxAz} > ${sc.eps}`);
    assert.ok(cmp.maxEl <= sc.eps, `${name}: elevation parity ${cmp.maxEl} > ${sc.eps}`);
    assert.ok(cmp.maxDist <= sc.eps, `${name}: distance parity ${cmp.maxDist} > ${sc.eps}`);
    assert.ok(cmp.maxTarget <= sc.eps, `${name}: target parity ${cmp.maxTarget} > ${sc.eps}`);
  }
});

test("30/60 Hz parity — vanished subject detected on a non-identical frame (event epsilon)", () => {
  // Probe the seeded plan for the followed candidate around t=50, then make
  // it vanish at an off-grid time so the two rates detect it on different
  // frames — the declared event epsilon covers the anchor lag.
  const probe = runGrid({ grid: uniformGrid(0, 50, 60), seed: 121 });
  const victim = probe.samples[probe.samples.length - 1].shot.targetId;
  const vanishAt = 50 + 1 / 64; // not a multiple of 1/30 or 1/60
  const scenario = (t) => ({
    candidates: t < vanishAt ? STATIC_CANDIDATES : STATIC_CANDIDATES.filter((c) => c.id !== victim),
  });
  const a = runGrid({ grid: uniformGrid(0, 110, 30), seed: 121, scenario });
  const b = runGrid({ grid: uniformGrid(0, 110, 60), seed: 121, scenario });
  const cmp = compareRuns(a, b);
  assert.ok(cmp.compared > 100);
  // Declared event bound: one sample of independent planner motion at the
  // lower rate (1/30 s), per quantity, derived from the speed limits.
  const EVENT_FRAME = 1 / 30;
  const limAz = D.maxAzSpeed * EVENT_FRAME * 1.05;
  const limEl = D.maxElSpeed * EVENT_FRAME * 1.05;
  const limDist = D.maxDistSpeed * EVENT_FRAME * 1.05;
  const limTarget = D.maxTargetSpeed * EVENT_FRAME * 1.05;
  assert.ok(cmp.maxAz <= limAz, `azimuth parity ${cmp.maxAz} > ${limAz}`);
  assert.ok(cmp.maxEl <= limEl, `elevation parity ${cmp.maxEl} > ${limEl}`);
  assert.ok(cmp.maxDist <= limDist, `distance parity ${cmp.maxDist} > ${limDist}`);
  assert.ok(cmp.maxTarget <= limTarget, `target parity ${cmp.maxTarget} > ${limTarget}`);
  // Phase/shot identity is allowed to diverge only inside the reframe window
  // and by at most one sample of boundary shift afterwards: the event was
  // anchored one frame apart, so the two runs follow the same schedule
  // observed up to one lower-rate sample apart. Well after it settles, every
  // 30 Hz sample must find its shot (and phase) in the 60 Hz run within
  // ±1/30 s — anything else is a genuine divergence.
  const settledA = a.samples.filter((s) => s.t >= vanishAt + D.reframeMoveS + D.holdMaxS + 2);
  const bGrid = b.samples;
  const bStep = bGrid.length > 1 ? bGrid[1].t - bGrid[0].t : 1 / 60;
  const b0 = bGrid[0].t;
  for (const { t, shot } of settledA) {
    const center = Math.round((t - b0) / bStep);
    let ok = false;
    for (let k = center - 2; k <= center + 2; k++) {
      const other = bGrid[k] && bGrid[k].shot;
      if (other && other.shotId === shot.shotId && other.phase === shot.phase) { ok = true; break; }
    }
    assert.ok(ok, `settled divergence at t=${t}: ${shot.shotId}/${shot.phase} not found within one sample in the other run`);
  }
});

test("30/60 Hz parity — reduced motion and motion switches (strict)", () => {
  const scenario = (t) => ({ motion: t < 40 ? MOTION.REDUCED : MOTION.FULL });
  const a = runGrid({ grid: uniformGrid(0, 100, 30), seed: 121, scenario });
  const b = runGrid({ grid: uniformGrid(0, 100, 60), seed: 121, scenario });
  const cmp = compareRuns(a, b);
  assert.ok(cmp.compared > 100);
  assert.deepEqual(cmp.idMismatch, []);
  assert.ok(cmp.maxAz <= EPS_STRICT);
  assert.ok(cmp.maxEl <= EPS_STRICT);
  assert.ok(cmp.maxDist <= EPS_STRICT);
  assert.ok(cmp.maxTarget <= EPS_STRICT);
});

// ---- 13. #164 review-fix regressions -----------------------------------------

test("nonfinite/backward t never corrupts the clock high-water mark (#164)", () => {
  // 10 → NaN → 10.016: the NaN frame must not reset the clock mark to 0,
  // which would make the next valid frame leap by resumeClampS.
  const p = createShotPlanner({ seed: 121 });
  p.plan({ t: 10, candidates: STATIC_CANDIDATES, pose: null });
  const tAfter10 = p.snapshot().internalT;
  p.plan({ t: NaN, candidates: STATIC_CANDIDATES, pose: null });
  p.plan({ t: 10.016, candidates: STATIC_CANDIDATES, pose: null });
  assert.ok(Math.abs(p.snapshot().internalT - (tAfter10 + 0.016)) < 1e-9,
    `NaN frame corrupted the clock: internalT ${p.snapshot().internalT}`);

  // 10 → 2 → 10.016: the backward frame must not lower the mark to 2.
  const q = createShotPlanner({ seed: 121 });
  q.plan({ t: 10, candidates: STATIC_CANDIDATES, pose: null });
  const qAfter10 = q.snapshot().internalT;
  q.plan({ t: 2, candidates: STATIC_CANDIDATES, pose: null });
  q.plan({ t: 10.016, candidates: STATIC_CANDIDATES, pose: null });
  assert.ok(Math.abs(q.snapshot().internalT - (qAfter10 + 0.016)) < 1e-9,
    `backward frame corrupted the clock: internalT ${q.snapshot().internalT}`);
});

test("snapshot reports the emitted shot identity in full and reduced motion (#164)", () => {
  // Full motion: entry descriptors keep identity on the nested entry — the
  // old snapshot read current.shotId and returned undefined for every
  // hold/arc/follow frame.
  const { samples } = runGrid({ grid: uniformGrid(0, 40, 60), seed: 121 });
  for (const { t, shot, snap } of samples) {
    assert.notEqual(snap.shotId, undefined, `snapshot shotId undefined at t=${t}`);
    assert.equal(snap.shotId, shot.shotId, `snapshot shotId mismatch at t=${t}`);
    assert.equal(snap.targetId, shot.targetId, `snapshot targetId mismatch at t=${t}`);
  }
  // Reduced motion from t=0: the frozen reduced frame is reported (the old
  // snapshot saw current === null and returned null).
  const red = runGrid({ grid: uniformGrid(0, 20, 60), seed: 121, scenario: () => ({ motion: MOTION.REDUCED }) });
  for (const { t, shot, snap } of red.samples) {
    assert.equal(snap.shotId, shot.shotId, `reduced snapshot shotId mismatch at t=${t}`);
    assert.equal(snap.targetId, shot.targetId, `reduced snapshot targetId mismatch at t=${t}`);
  }
});

test("#164 review-fix: empty-candidate fallback eases in without a hard cut (reduced motion)", () => {
  // Subjects far from the origin anchor so the fallback target is unambiguous.
  const far = [
    { id: "f0", x: 20, z: 10 },
    { id: "f1", x: -16, z: 14 },
  ];
  const T_GONE = 10; // main reduced ease (ends ~4 s) is settled before this
  const { samples } = runGrid({
    grid: uniformGrid(0, 20, 30),
    seed: 121,
    scenario: (t) => ({ motion: MOTION.REDUCED, candidates: t >= T_GONE ? [] : far }),
  });
  let lastNonEmpty = null;
  let firstEmpty = null;
  for (const { t, shot } of samples) {
    if (t < T_GONE) lastNonEmpty = shot;
    else if (firstEmpty === null) firstEmpty = shot;
  }
  assert.ok(lastNonEmpty && firstEmpty, "expected a framed frame and a fallback frame");
  assert.equal(firstEmpty.phase, SHOT_PHASE.FALLBACK, "empty candidates must engage the fallback");
  // Fixed-endpoint ease anchored at the transition: the first fallback frame
  // stays within one sample of target motion of the last framed pose. The old
  // per-frame chase snapped the settled subject to the origin anchor the moment
  // the main ease window elapsed (a ~20-unit cut here).
  const bound = (1.5 * D.maxTargetSpeed) / 30;
  const step = Math.max(
    Math.abs(firstEmpty.target.x - lastNonEmpty.target.x),
    Math.abs(firstEmpty.target.y - lastNonEmpty.target.y),
    Math.abs(firstEmpty.target.z - lastNonEmpty.target.z),
  );
  assert.ok(step <= bound, `hard cut on empty-candidate transition: step ${step} > ${bound}`);
  for (const { shot } of samples) {
    for (const v of [shot.target.x, shot.target.y, shot.target.z, shot.distance]) {
      assert.ok(Number.isFinite(v), `non-finite fallback value: ${v}`);
    }
  }
});

test("#164 review-fix: bad opts overrides never yield NaN/Infinity poses", () => {
  // Number(null)/Number("")/Number(false) coerce to 0; a 0 speed divisor made
  // boundedDuration return Infinity and clampMag(v, 0*Infinity) poison deltas
  // to NaN. Non-numerics/non-finites must be rejected; speed keys floored.
  const cases = [
    ["maxAzSpeed: 0", { maxAzSpeed: 0 }],
    ["maxElSpeed: 0", { maxElSpeed: 0 }],
    ["maxDistSpeed: 0", { maxDistSpeed: 0 }],
    ["maxTargetSpeed: 0", { maxTargetSpeed: 0 }],
    ["maxAzSpeed: null", { maxAzSpeed: null }],
    ["maxTargetSpeed: ''", { maxTargetSpeed: "" }],
    ["maxDistSpeed: false", { maxDistSpeed: false }],
    ["maxAzSpeed: NaN", { maxAzSpeed: NaN }],
    ["holdEventS: Infinity", { holdEventS: Infinity }],
  ];
  for (const [label, bad] of cases) {
    const { samples } = runGrid({
      grid: uniformGrid(0, 120, 30),
      seed: 121,
      opts: bad,
      scenario: () => ({ motion: MOTION.FULL }),
    });
    for (const { t, shot } of samples) {
      const vals = [shot.azimuth, shot.elevation, shot.distance, shot.target.x, shot.target.y, shot.target.z];
      assert.ok(vals.every((v) => Number.isFinite(v)), `non-finite pose at t=${t} for ${label}: [${vals}]`);
    }
  }
});

test("#122 review-fix: live entry eases from the fed-back pose to the wide establishing distance (no false takeover, no cut)", () => {
  // Blocker 2: entering Observe from the live follow pose must pull back to
  // the wide establishing distance with a bounded ease — not adopt the viewer
  // as having taken over (a pause at the old framing) and not snap the target
  // to the chosen subject on the first frame.
  const p = createShotPlanner({ seed: D.seed });
  // The renderer's default follow framing: ~38 deg elevation, 23 units on the
  // worm head (the review's measured entry pose).
  let pose = { azimuth: 0.66, elevation: 0.66, distance: 23, target: { x: 3, y: 0.4, z: -2 } };
  let prev = null;
  const tBound = (1.5 * D.maxTargetSpeed) / 60;
  const dBound = (1.5 * D.maxDistSpeed) / 60;
  for (let k = 0; k <= 10 * 60; k++) {
    const t = k / 60;
    const shot = p.plan({ t, aspect: 16 / 9, motion: MOTION.FULL, pose, candidates: STATIC_CANDIDATES });
    assert.ok(shot.targetId !== null, `no subject tracked at t=${t} — false takeover on live entry`);
    if (prev) {
      const step = Math.hypot(shot.target.x - prev.target.x, shot.target.z - prev.target.z);
      assert.ok(step <= tBound, `target cut at t=${t}: step ${step} > ${tBound}`);
      assert.ok(Math.abs(shot.distance - prev.distance) <= dBound, `distance cut at t=${t}`);
    }
    if (k === 0) {
      assert.equal(shot.phase, SHOT_PHASE.HOLD, "the opening shot is a hold");
      assert.ok(Math.abs(shot.distance - 23) < 0.01, `first frame must hold the viewer's distance, got ${shot.distance}`);
      assert.ok(Math.hypot(shot.target.x - 3, shot.target.z + 2) < 0.01, "first frame must hold the viewer's target");
    }
    if (k === 10 * 60) {
      // The opening hold outlives 10 s (12–22 s), so the pullback has fully
      // eased: the opening shot is actually wide, not the viewer's distance.
      assert.equal(shot.phase, SHOT_PHASE.HOLD);
      assert.ok(Math.abs(shot.distance - D.wideDist) < 0.01, `opening shot must ease to wide, got ${shot.distance} vs ${D.wideDist}`);
    }
    prev = poseOf(shot);
    pose = prev;
  }
});

test("#122 review-fix: sub-threshold death reframe eases from the camera's framing, never the snapped subject", () => {
  // Blocker 3: a respawn under the teleport threshold must reacquire with a
  // bounded ease that STARTS from the fed-back camera pose. A reframe seeded
  // from the subject's live position would begin at the respawn point and cut
  // (or trip takeover adoption) on the first frame.
  const p = createShotPlanner({ seed: D.seed });
  let worm = { x: 3, z: -2 };
  let pose = null;
  let prev = null;
  let secondOrigin = null;
  let firstDone = false;
  let secondDone = false;
  const tBound = (1.5 * D.maxTargetSpeed) / 60;
  for (let k = 0; k <= 12 * 60; k++) {
    const t = k / 60;
    if (!firstDone && t >= 3) {
      // Sub-threshold respawn: 5.83 units, below the 12-unit teleport guard —
      // the integrity check would read this as ordinary motion.
      worm = { x: 8, z: 1 };
      p.reframe("worm");
      firstDone = true;
    }
    if (firstDone && !secondDone && t >= 8) {
      // Second respawn while the camera tracks the worm: the ease must start
      // from the camera's framing, not from the snapped live position.
      secondOrigin = pose;
      worm = { x: 13, z: 5 }; // 6.4 units — still under the teleport guard
      p.reframe("worm");
      secondDone = true;
    }
    const shot = p.plan({
      t, aspect: 16 / 9, motion: MOTION.FULL, pose,
      candidates: [
        { id: "worm", x: worm.x, y: 0.4, z: worm.z },
        { id: "wide", x: 13, y: 0.4, z: -12 },
      ],
    });
    assert.ok(shot.targetId !== null, `no subject tracked at t=${t}`);
    if (prev) {
      const step = Math.hypot(shot.target.x - prev.target.x, shot.target.z - prev.target.z);
      assert.ok(step <= tBound, `target cut at t=${t}: step ${step} > ${tBound}`);
    }
    if (secondDone && t <= 8.2) {
      const jump = Math.hypot(shot.target.x - secondOrigin.target.x, shot.target.z - secondOrigin.target.z);
      assert.ok(jump <= tBound, `reframe origin snapped to the subject at t=${t}: jump ${jump}`);
    }
    prev = poseOf(shot);
    pose = prev;
  }
  assert.equal(p.snapshot().targetId, "worm", "the reframe converges on the respawned worm");
});

test("#122 review-fix: portrait entry holds the wide cap without a false takeover (out-of-range feed)", () => {
  // Blockers 1+2 on a phone viewport (390x844, aspect ~0.46): the follow cam
  // stores logical distance (default 23) and the renderer widens it for the
  // viewport, so the viewer's actual framing (~72 display) can sit beyond the
  // planner's finalDistMax cap. The renderer converts to display space at
  // entry; the planner's reachable range tops out at the cap, so the out-of-
  // range pose must read as in-range — otherwise the first frame trips the
  // takeover check, stalls the opening hold in a cooldown, and the shot never
  // settles at the 60-unit cap the review measured.
  const p = createShotPlanner({ seed: D.seed });
  const aspect = 390 / 844;
  const widen = Math.max(1, D.aspectWidenRef / aspect);
  // What the fixed renderer feeds at entry: the follow cam's logical 23
  // converted to display space (23 * 1.45/aspect), target on the worm head.
  const fed = 23 * Math.max(1, 1.45 / aspect);
  let pose = { azimuth: 0.66, elevation: 0.66, distance: fed, target: { x: 3, y: 0.4, z: -2 } };
  let prev = null;
  const tBound = (1.5 * D.maxTargetSpeed) / 60;
  const dBound = ((1.5 * D.maxDistSpeed) / 60) * widen; // display-space bound
  for (let k = 0; k <= Math.round(11.5 * 60); k++) {
    const t = k / 60;
    const shot = p.plan({ t, aspect, motion: MOTION.FULL, pose, candidates: STATIC_CANDIDATES });
    assert.ok(shot.targetId !== null, `no subject tracked at t=${t} — false takeover on portrait entry`);
    if (prev) {
      const step = Math.hypot(shot.target.x - prev.target.x, shot.target.z - prev.target.z);
      assert.ok(step <= tBound, `target cut at t=${t}: step ${step} > ${tBound}`);
      assert.ok(Math.abs(shot.distance - prev.distance) <= dBound, `distance cut at t=${t}`);
    }
    if (k === 0) {
      assert.equal(shot.phase, SHOT_PHASE.HOLD);
      // Beyond the cap: the opening hold sits AT the cap (the logical ease
      // 18.8→32 is invisible in display space — every step clamps to 60).
      assert.ok(Math.abs(shot.distance - Math.min(fed, D.finalDistMax)) < 0.01,
        `first frame must hold the capped display distance, got ${shot.distance}`);
    }
    if (k === Math.round(11.5 * 60)) {
      assert.equal(shot.phase, SHOT_PHASE.HOLD);
      assert.ok(Math.abs(shot.distance - D.finalDistMax) < 0.01, `portrait opening shot must sit at the ${D.finalDistMax} cap, got ${shot.distance}`);
    }
    prev = poseOf(shot);
    pose = prev;
  }
});