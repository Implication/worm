// Observe session contract tests (worm#122).
//
// Issue work items under test:
//  1. "Use the existing spectator control group for one Observe entry/exit" —
//     the session brackets every watch: enter starts one fresh seeded planner,
//     exit drops it, and re-entering replays the seeded sequence from the top.
//  2. "Feed A2 local wide and worm targets, apply through A1 before final
//     camera placement" — frame() is the planner pass-through; candidates and
//     pose are caller-supplied per frame (the renderer collects them from
//     live render state). User takeover adopts the input pose verbatim (no
//     snap-back); a vanishing/teleported subject (death, rebuild, world
//     change) triggers a bounded reframe, never a cut.
//  3. "Reacquire on death, rebuild or world change" — the session traces
//     death/hop events; reacquisition rides the planner's subject-integrity
//     contract plus per-frame candidate re-collection.
//
// The module under test is pure: elapsed time is injected per call, so every
// scenario runs on synthetic time and replays deterministically.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createObserveSession, OBSERVE_EVENT } from "../src/observe.js";
import { MOTION, SHOT_DEFAULTS, wrapAngle } from "../src/shot-planner.js";

const D = SHOT_DEFAULTS;
const T0 = 1000; // synthetic clock origin (ms) for session events

// A worm head + one local wide anchor — the renderer's arena candidate shape.
const CANDIDATES = () => [
  { id: "worm", x: 3, y: 0.4, z: -2 },
  { id: "wide", x: 13, y: 0.4, z: -12 },
];

function poseOf(shot) {
  return {
    azimuth: shot.azimuth,
    elevation: shot.elevation,
    distance: shot.distance,
    target: { x: shot.target.x, y: shot.target.y, z: shot.target.z },
  };
}

function grid60(fromS, toS) {
  const n = Math.round((toS - fromS) * 60);
  const out = [];
  for (let k = 0; k <= n; k++) out.push(fromS + k / 60);
  return out;
}

/**
 * Drive a session over a synthetic time grid. scenario(t) may return
 * { candidates, motion } overrides; the previous output pose is fed back as
 * the input pose (simulating a renderer that applies the commanded pose).
 * Returns the per-frame shot descriptors.
 */
function runSession(session, { grid, aspect = 16 / 9, motion = MOTION.FULL, scenario = () => ({}) }) {
  const shots = [];
  let lastPose = null;
  for (const t of grid) {
    const over = scenario(t) || {};
    const shot = session.frame({
      t,
      aspect: over.aspect === undefined ? aspect : over.aspect,
      motion: over.motion === undefined ? motion : over.motion,
      pose: over.pose === undefined ? lastPose : over.pose,
      candidates: over.candidates === undefined ? CANDIDATES() : over.candidates,
    });
    assert.ok(shot, `frame at t=${t} returned a shot`);
    lastPose = poseOf(shot);
    shots.push(shot);
  }
  return shots;
}

test("lifecycle: frame is null while inactive; enter starts one session; exit drops the planner", () => {
  const s = createObserveSession();
  assert.equal(s.active, false);
  assert.equal(s.frame({ t: 0 }), null, "no session, no shot");
  assert.equal(s.enter(T0), true);
  assert.equal(s.active, true);
  assert.equal(s.enter(T0 + 1), false, "one session at a time — re-entering while active is a no-op");
  const snap = s.snapshot();
  assert.equal(snap.active, true);
  assert.ok(snap.planner, "a fresh planner exists while active");
  assert.equal(s.exit(T0 + 2), true);
  assert.equal(s.active, false);
  assert.equal(s.exit(T0 + 3), false, "double exit is a no-op");
  assert.equal(s.frame({ t: 0 }), null);
  assert.equal(s.snapshot().planner, null, "the planner is dropped, not paused");
});

test("re-entering replays the seeded sequence from the top (determinism is per session)", () => {
  const grid = grid60(0, 8);
  const runOnce = () => {
    const s = createObserveSession();
    s.enter(T0);
    const shots = runSession(s, { grid });
    s.exit(T0 + 9000);
    return shots.map(poseOf);
  };
  const first = runOnce();
  const second = runOnce();
  assert.deepEqual(second, first, "the same seed replays the identical shot list");
  // and within one session, exit + enter restarts the sequence
  const s = createObserveSession();
  s.enter(T0);
  const a = runSession(s, { grid });
  s.exit(T0 + 9000);
  s.enter(T0 + 10000);
  const b = runSession(s, { grid });
  assert.deepEqual(b.map(poseOf), a.map(poseOf), "a fresh watch replays from shot-0001");
});

test("determinism: identical input scripts yield identical traces (incl. moving candidates)", () => {
  // The head moves on a seeded walk; the wide anchor trails it — the
  // renderer's candidate re-collection every frame, simulated.
  const script = (t) => ({
    candidates: [
      { id: "worm", x: 3 + 4 * Math.sin(t * 0.7), y: 0.4, z: -2 + 4 * Math.cos(t * 0.5) },
      { id: "wide", x: 13 + 2 * Math.sin(t * 0.3), y: 0.4, z: -12 },
    ],
  });
  const grid = grid60(0, 20);
  const run = () => {
    const s = createObserveSession();
    s.enter(T0);
    return runSession(s, { grid, scenario: script }).map(poseOf);
  };
  assert.deepEqual(run(), run());
});

test("session trace: enter/exit bracket the watch; death/hop record while active; unknown kinds and inactive events drop; trace stays bounded", () => {
  const s = createObserveSession();
  assert.equal(s.onWorldEvent(OBSERVE_EVENT.DEATH, T0), false, "events while inactive drop");
  s.enter(T0);
  assert.equal(s.onWorldEvent(OBSERVE_EVENT.DEATH, T0 + 100), true);
  assert.equal(s.onWorldEvent(OBSERVE_EVENT.HOP, T0 + 200), true);
  assert.equal(s.onWorldEvent("bogus", T0 + 300), false, "unknown kinds are rejected");
  s.exit(T0 + 400);
  let snap = s.snapshot();
  assert.deepEqual(snap.events.map((e) => e.kind), ["enter", "death", "hop", "exit"]);
  assert.deepEqual(snap.lastEvent, { kind: "exit", t: T0 + 400 });
  for (const ev of snap.events) {
    assert.ok(Object.isFrozen(ev));
    assert.equal(typeof ev.t, "number");
  }
  // bounded trace: a long watch never grows an unbounded list in a probe
  const s2 = createObserveSession();
  s2.enter(T0);
  for (let i = 0; i < 30; i++) s2.onWorldEvent(OBSERVE_EVENT.HOP, T0 + i);
  snap = s2.snapshot();
  assert.ok(snap.events.length <= 8, `trace bounded (got ${snap.events.length})`);
  assert.equal(snap.lastEvent.kind, OBSERVE_EVENT.HOP);
});

test("takeover: a deviating input pose is adopted verbatim — the next frame does not snap back; the schedule resumes after the cooldown", () => {
  const s = createObserveSession();
  s.enter(T0);
  // Run into the opening hold at 60 Hz.
  let lastPose = null;
  let cmd = null;
  for (const t of grid60(0, 3)) {
    cmd = s.frame({ t, aspect: 16 / 9, motion: MOTION.FULL, pose: lastPose, candidates: CANDIDATES() });
    lastPose = poseOf(cmd);
  }
  // The user drags: the renderer applies the drag, so the NEXT plan sees a
  // pose that deviates from the commanded one (az by 0.3 rad > 0.05 threshold).
  const deviated = {
    azimuth: cmd.azimuth + 0.3,
    elevation: cmd.elevation,
    distance: cmd.distance,
    target: { x: cmd.target.x, y: cmd.target.y, z: cmd.target.z },
  };
  const adopted = s.frame({
    t: 3 + 1 / 60, aspect: 16 / 9, motion: MOTION.FULL, pose: deviated, candidates: CANDIDATES(),
  });
  // Adopted verbatim: azimuth wrapped, elevation/distance clamped (in band),
  // target untouched — NOT the previous command (no snap-back).
  assert.ok(Math.abs(wrapAngle(adopted.azimuth) - wrapAngle(deviated.azimuth)) < 1e-9,
    "the input pose is adopted verbatim");
  assert.ok(Math.abs(adopted.distance - deviated.distance) < 1e-9);
  assert.deepEqual(adopted.target, deviated.target);
  const dAzFromCmd = Math.abs(wrapAngle(adopted.azimuth - cmd.azimuth));
  assert.ok(dAzFromCmd > 0.25, "the held pose is the dragged pose, not the old command");
  // The cooldown descriptor holds no subject: the schedule is paused, the
  // user's pose is the only truth for one beat.
  assert.equal(s.snapshot().planner.targetId, null, "takeover cooldown holds no subject");
  // Quiet beat: during the cooldown the held pose stays put.
  const heldTarget = { ...adopted.target };
  let held = adopted;
  for (const t of grid60(3 + 2 / 60, 3 + 2)) {
    const shot = s.frame({ t, aspect: 16 / 9, motion: MOTION.FULL, pose: poseOf(held), candidates: CANDIDATES() });
    assert.deepEqual(shot.target, heldTarget, "the cooldown holds the adopted pose");
    held = shot;
  }
  // After the cooldown (2.5 s) the schedule resumes: the paused shot
  // re-anchors on the adopted pose and tracks a subject again — bounded,
  // never a cut, and never a snap back to the pre-drag command.
  let resumed = false;
  let prev = poseOf(held);
  for (const t of grid60(3 + 2 + 1 / 60, 3 + 8)) {
    const shot = s.frame({ t, aspect: 16 / 9, motion: MOTION.FULL, pose: prev, candidates: CANDIDATES() });
    const cur = poseOf(shot);
    const step = Math.hypot(cur.target.x - prev.target.x, cur.target.z - prev.target.z);
    assert.ok(step <= D.maxTargetSpeed / 60 + 1e-6,
      `resumed motion stays within the target speed bound (step ${step})`);
    if (!resumed && s.snapshot().planner.targetId !== null) resumed = true;
    prev = cur;
  }
  assert.ok(resumed, "the schedule resumes after the takeover cooldown (subject tracked again)");
  s.exit(T0 + 99000);
});

test("reacquisition: a teleporting subject (death respawn) triggers a bounded reframe — no single-frame jump exceeds the target speed bound", () => {
  const s = createObserveSession();
  s.enter(T0);
  const grid = grid60(0, 14);
  let jumped = false;
  let prev = null;
  let maxStep = 0;
  let trackedId = null;
  for (const t of grid) {
    const candidates = CANDIDATES();
    if (!jumped && t >= 2) {
      // The subject teleports (respawn far away / rebuilt window): keep the
      // id, move the position — the planner must reframe, never cut.
      const id = trackedId ?? candidates[0].id;
      const c = candidates.find((x) => x.id === id) ?? candidates[0];
      c.x += 30; c.z -= 20; // > teleportUnits (12)
      jumped = true;
    }
    const shot = s.frame({ t, aspect: 16 / 9, motion: MOTION.FULL, pose: prev, candidates });
    trackedId = s.snapshot().planner.targetId ?? trackedId;
    const cur = poseOf(shot);
    if (prev) {
      const step = Math.hypot(cur.target.x - prev.target.x, cur.target.z - prev.target.z);
      maxStep = Math.max(maxStep, step);
      assert.ok(step <= D.maxTargetSpeed / 60 + 1e-6,
        `bounded reframe: single-frame target step ${step} at t=${t}`);
    }
    prev = cur;
  }
  assert.ok(jumped);
  // The reframed target converges on the new subject position — no frozen target.
  const snap = s.snapshot();
  assert.ok(snap.planner.targetId, "a subject is still tracked after the reframe");
  s.exit(T0 + 99000);
});

test("empty candidates fall back to safe wide framing; returning candidates recover without a cut", () => {
  const s = createObserveSession();
  s.enter(T0);
  let prev = null;
  let sawFallback = false;
  // 3 s normal, 3 s empty, 3 s recovered.
  for (const t of grid60(0, 9)) {
    const empty = t >= 3 && t < 6;
    const shot = s.frame({
      t, aspect: 16 / 9, motion: MOTION.FULL, pose: prev,
      candidates: empty ? [] : CANDIDATES(),
    });
    if (empty && shot.phase === "fallback") sawFallback = true;
    assert.ok(Number.isFinite(shot.azimuth) && Number.isFinite(shot.elevation) && Number.isFinite(shot.distance),
      "the fallback pose stays finite");
    assert.ok(shot.elevation >= D.elMin && shot.elevation <= D.elMax);
    assert.ok(shot.distance >= D.distMin && shot.distance <= D.finalDistMax);
    const cur = poseOf(shot);
    if (prev) {
      const step = Math.hypot(cur.target.x - prev.target.x, cur.target.z - prev.target.z);
      assert.ok(step <= D.maxTargetSpeed / 60 + 1e-6, `bounded recovery step ${step} at t=${t}`);
    }
    prev = cur;
  }
  assert.ok(sawFallback, "the empty window reaches the fallback phase");
  // After recovery the cinematic tracks a candidate again.
  const snap = s.snapshot();
  assert.ok(snap.planner.phase !== "fallback" || snap.planner.targetId !== null);
  s.exit(T0 + 99000);
});

test("reduced motion freezes to static framing: azimuth constant, distance eases to the wide default", () => {
  const s = createObserveSession();
  s.enter(T0);
  let prev = null;
  let az0 = null;
  for (const t of grid60(0, 12)) {
    const shot = s.frame({ t, aspect: 16 / 9, motion: MOTION.REDUCED, pose: prev, candidates: CANDIDATES() });
    if (az0 === null) az0 = shot.azimuth;
    assert.ok(Math.abs(wrapAngle(shot.azimuth - az0)) < 1e-12,
      "reduced motion never orbits");
    assert.equal(s.snapshot().planner.motion, MOTION.REDUCED);
    prev = poseOf(shot);
  }
  // The eased distance converges on the wide default.
  assert.ok(Math.abs(prev.distance - D.wideDist) < 0.5,
    `reduced framing eases to wide (dist ${prev.distance})`);
  // Leaving reduced motion resumes full motion.
  const shot = s.frame({ t: 12 + 1 / 60, aspect: 16 / 9, motion: MOTION.FULL, pose: prev, candidates: CANDIDATES() });
  assert.equal(s.snapshot().planner.motion, MOTION.FULL);
  assert.ok(shot, "full motion resumes with a shot");
  s.exit(T0 + 99000);
});

test("elevation overrides pass through to the planner: every commanded pose stays inside the constructed band", () => {
  // The renderer constructs the session with its user orbit band
  // [0.32, 1.25] rad so no commanded pose can dip below the sightline floor.
  const s = createObserveSession({ elMin: 0.32, elMax: 1.25 });
  s.enter(T0);
  let prev = null;
  let minEl = Infinity, maxEl = -Infinity;
  for (const t of grid60(0, 45)) {
    const shot = s.frame({ t, aspect: 16 / 9, motion: MOTION.FULL, pose: prev, candidates: CANDIDATES() });
    minEl = Math.min(minEl, shot.elevation);
    maxEl = Math.max(maxEl, shot.elevation);
    assert.ok(shot.elevation >= 0.32 - 1e-12 && shot.elevation <= 1.25 + 1e-12,
      `elevation ${shot.elevation} leaves the sightline band at t=${t}`);
    prev = poseOf(shot);
  }
  assert.ok(minEl < maxEl, "the band actually contains moving elevation");
  s.exit(T0 + 99000);
});

test("snapshot is frozen and read-only; probes cannot corrupt the session", () => {
  const s = createObserveSession();
  s.enter(T0);
  runSession(s, { grid: grid60(0, 1) });
  const snap = s.snapshot();
  assert.ok(Object.isFrozen(snap));
  assert.ok(Object.isFrozen(snap.events));
  assert.throws(() => { snap.active = false; }, TypeError);
  assert.throws(() => { snap.events.push({ kind: "hacked", t: 0 }); }, TypeError);
  assert.equal(s.active, true, "internal state untouched by probe mutation");
  s.exit(T0 + 99000);
});

test("the module is DOM-free: no DOM, timer or clock references in source", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/observe.js", import.meta.url)), "utf8");
  for (const token of [
    "document", "window", "performance", "requestAnimationFrame",
    "setInterval", "setTimeout", "addEventListener",
  ]) {
    assert.equal(src.includes(token), false, `source must not reference ${token}`);
  }
});

test("theme hop requests an eased reacquisition instead of cutting the camera", () => {
  const s = createObserveSession();
  s.enter(T0);
  let pose = null;
  for (const t of grid60(0, 2)) {
    const shot = s.frame({ t, aspect: 16 / 9, motion: MOTION.FULL, pose, candidates: CANDIDATES() });
    pose = poseOf(shot);
  }
  const before = s.snapshot().planner.version;
  assert.equal(s.onWorldEvent(OBSERVE_EVENT.HOP, T0 + 2000), true);
  const shot = s.frame({ t: 2 + 1 / 60, aspect: 16 / 9, motion: MOTION.FULL, pose, candidates: CANDIDATES() });
  assert.equal(shot.targetId, "worm", "the new world reacquires its worm subject");
  assert.ok(s.snapshot().planner.version > before, "the hop starts a bounded reframe");
  s.exit(T0 + 3000);
});

test("death event: a sub-threshold respawn reacquires the worm with a bounded ease (no cut, no false takeover)", () => {
  // Blocker 3 at the session layer: onWorldEvent(DEATH) must drive the
  // planner's eased reframe. The respawn lands inside the teleport threshold,
  // so without the hook the camera would cut up to the threshold distance in
  // one frame (shots are written straight to the camera).
  const s = createObserveSession();
  s.enter(T0);
  let worm = { x: 3, z: -2 };
  let pose = null;
  let prev = null;
  let dead = false;
  const tBound = (1.5 * D.maxTargetSpeed) / 60;
  for (const t of grid60(0, 12)) {
    if (!dead && t >= 3) {
      worm = { x: 8, z: 1 }; // 5.83-unit respawn — under the teleport guard
      assert.equal(s.onWorldEvent(OBSERVE_EVENT.DEATH, T0 + 3000), true);
      dead = true;
    }
    const shot = s.frame({
      t, aspect: 16 / 9, motion: MOTION.FULL, pose,
      candidates: [
        { id: "worm", x: worm.x, y: 0.4, z: worm.z },
        { id: "wide", x: 13, y: 0.4, z: -12 },
      ],
    });
    assert.ok(shot, "a frame always returns a shot while active");
    assert.ok(shot.targetId !== null, `no subject tracked at t=${t} — false takeover`);
    if (prev) {
      const step = Math.hypot(shot.target.x - prev.target.x, shot.target.z - prev.target.z);
      assert.ok(step <= tBound, `target cut at t=${t}: step ${step} > ${tBound}`);
    }
    if (dead && t >= 8 && t <= 9.5) {
      // Inside the reframe hold (the ease lands ~4 s after the death): the
      // camera must be on the respawned worm, converged and tracking.
      assert.equal(shot.targetId, "worm", "the session must reacquire the worm after death");
      assert.ok(Math.hypot(shot.target.x - 8, shot.target.z - 1) < 0.5, "the reframe must converge on the respawn");
    }
    prev = poseOf(shot);
    pose = prev;
  }
  const snap = s.snapshot();
  assert.ok(snap.events.some((e) => e.kind === "death"), "the death is recorded in the trace");
  s.exit(T0 + 13000);
});