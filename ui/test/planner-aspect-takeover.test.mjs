// Aspect-change takeover contract tests — worm#124 (found while verifying
// against main with the merged #195 ambient HUD).
//
// #195's ambient HUD hides chrome automatically after an idle window; its
// ResizeObserver then resizes the canvas, so the viewport aspect changes
// mid-Observe. The takeover check compared the display-space commanded
// distance (base × widenOf(aspect)) against the display-space feedback pose
// that was commanded at the PREVIOUS frame's aspect, so a bare aspect change
// shifted the distance by base × |Δwiden| — ≈8.8 units across the docked
// 947/759 → 1280/800 transition, far past takeoverDistUnits (0.75) — and
// false-triggered a user takeover: a verbatim freeze beat plus a re-ease
// from the wrong distance on every idle cycle. The comparison is now in
// logical (un-widened) space, anchored at the aspect the feedback was
// commanded at.
//
// Contracts encoded here:
//  1. An aspect change with verbatim feedback never false-triggers a
//     takeover (the target survives; no cooldown hold beat).
//  2. A real takeover (pose deviation at a fixed aspect) is still detected —
//     azimuth drag and wheel-zoom distance alike.
//  3. A real takeover DURING an aspect change is still detected (the fix
//     must not mask it).
//  4. Sub-threshold feedback jitter is not a takeover.
import test from "node:test";
import assert from "node:assert/strict";
import { createShotPlanner, MOTION } from "../src/shot-planner.js";

const CANDIDATES = [
  { id: "worm", x: 0, y: 0.4, z: 0 },
  { id: "sig", x: 20, y: 0.4, z: 10, frame: { az: 1.0, el: 0.55, dist: 30 } },
];

const DOCKED = 947 / 759; // chrome visible: ≈1.248 → widenOf ≈ 1.424
const FULL = 1280 / 800; // chrome hidden: 1.6 → widenOf ≈ 1.111

function freshPlanner() {
  return createShotPlanner({ seed: 121 });
}

// The renderer applies the shot verbatim and feeds it back next frame.
function feedbackOf(shot) {
  return {
    azimuth: shot.azimuth,
    elevation: shot.elevation,
    distance: shot.distance,
    target: { ...shot.target },
  };
}

test("aspect change with verbatim feedback never false-triggers takeover (dock → full)", () => {
  const planner = freshPlanner();
  const s1 = planner.plan({ t: 1.0, aspect: DOCKED, motion: MOTION.FULL, pose: null, candidates: CANDIDATES });
  assert.notEqual(s1.targetId, null, "opening hold selects a subject");
  const pose = feedbackOf(s1);
  // Chrome hides: canvas resizes to the wider aspect. Same pose, same
  // candidates, +0.1 s. Pre-fix this false-adopted (targetId → null plus a
  // verbatim freeze beat); post-fix the entry simply continues.
  const s2 = planner.plan({ t: 1.1, aspect: FULL, motion: MOTION.FULL, pose, candidates: CANDIDATES });
  const snap = planner.snapshot();
  assert.equal(snap.targetId, s1.targetId, "target must survive an aspect change");
  assert.equal(s2.phase, s1.phase, "phase must not reset to a cooldown hold");
});

test("aspect change with verbatim feedback never false-triggers takeover (full → portrait)", () => {
  const planner = freshPlanner();
  const s1 = planner.plan({ t: 1.0, aspect: FULL, motion: MOTION.FULL, pose: null, candidates: CANDIDATES });
  assert.notEqual(s1.targetId, null);
  const pose = feedbackOf(s1);
  const s2 = planner.plan({ t: 1.1, aspect: 0.5, motion: MOTION.FULL, pose, candidates: CANDIDATES });
  const snap = planner.snapshot();
  assert.equal(snap.targetId, s1.targetId, "rotation to portrait must not adopt");
  assert.equal(s2.phase, s1.phase);
});

test("a real azimuth-drag takeover is still detected at a fixed aspect", () => {
  const planner = freshPlanner();
  const s1 = planner.plan({ t: 1.0, aspect: 16 / 9, motion: MOTION.FULL, pose: null, candidates: CANDIDATES });
  const pose = feedbackOf(s1);
  pose.azimuth = s1.azimuth + 0.3; // ≫ takeoverAzRad (0.05)
  const s2 = planner.plan({ t: 1.1, aspect: 16 / 9, motion: MOTION.FULL, pose, candidates: CANDIDATES });
  assert.equal(s2.targetId, null, "a drag adopts: the cooldown hold carries no target");
  assert.equal(planner.snapshot().targetId, null);
});

test("a real wheel-zoom takeover is still detected at a fixed aspect", () => {
  const planner = freshPlanner();
  const s1 = planner.plan({ t: 1.0, aspect: 16 / 9, motion: MOTION.FULL, pose: null, candidates: CANDIDATES });
  const pose = feedbackOf(s1);
  pose.distance = s1.distance + 5; // ≫ takeoverDistUnits (0.75) in logical space at widen 1.0
  const s2 = planner.plan({ t: 1.1, aspect: 16 / 9, motion: MOTION.FULL, pose, candidates: CANDIDATES });
  assert.equal(s2.targetId, null, "a zoom adopts");
});

test("a real takeover DURING an aspect change is still detected", () => {
  const planner = freshPlanner();
  const s1 = planner.plan({ t: 1.0, aspect: DOCKED, motion: MOTION.FULL, pose: null, candidates: CANDIDATES });
  const pose = feedbackOf(s1);
  pose.azimuth = s1.azimuth + 0.3; // drag on top of the dock → full resize
  const s2 = planner.plan({ t: 1.1, aspect: FULL, motion: MOTION.FULL, pose, candidates: CANDIDATES });
  assert.equal(s2.targetId, null, "the logical-space fix must not mask a real drag");
});

test("sub-threshold feedback jitter is not a takeover", () => {
  const planner = freshPlanner();
  const s1 = planner.plan({ t: 1.0, aspect: DOCKED, motion: MOTION.FULL, pose: null, candidates: CANDIDATES });
  const pose = feedbackOf(s1);
  pose.distance = s1.distance + 0.5; // ≈0.35 logical at widen 1.424 < 0.75
  pose.elevation = s1.elevation + 0.02; // < takeoverElRad (0.05)
  const s2 = planner.plan({ t: 1.1, aspect: DOCKED, motion: MOTION.FULL, pose, candidates: CANDIDATES });
  assert.equal(s2.targetId, s1.targetId, "jitter below every threshold must not adopt");
});