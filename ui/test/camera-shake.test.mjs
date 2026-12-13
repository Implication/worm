// worm#199: contract tests for the damped camera shake module
// (ui/src/camera-shake.js). Pins the acceptance evidence for the shake
// rework: bounded displacement, smooth (non-jittery) motion, clean decay
// to exactly zero with no residual leak, hard reduced-motion gating, and
// exact Observe owner-damping scale. Pure module — no DOM, no browser.

import test from "node:test";
import assert from "node:assert/strict";
import { createCameraShake, SHAKE } from "../src/camera-shake.js";

const DT = 1 / 60; // nominal 60 Hz frame step

/** Run `frames` updates, returning a copy of every frame's offset. */
function trace(sh, frames, dt = DT, scale = 1) {
  const out = [];
  for (let i = 0; i < frames; i++) {
    const o = sh.update(dt, scale);
    out.push({ x: o.x, y: o.y, z: o.z });
  }
  return out;
}

test("trigger is clamped to MAX_AMPLITUDE (single huge or piled-up)", () => {
  const sh = createCameraShake();
  assert.equal(sh.trigger(1000), SHAKE.MAX_AMPLITUDE);
  assert.equal(sh.trigger(1000), SHAKE.MAX_AMPLITUDE); // pile-up can't exceed the cap
  const sh2 = createCameraShake();
  for (let i = 0; i < 50; i++) sh2.trigger(0.05);
  assert.equal(sh2.amplitude, SHAKE.MAX_AMPLITUDE);
});

test("non-positive / non-finite triggers are ignored", () => {
  const sh = createCameraShake();
  assert.equal(sh.trigger(0), 0);
  assert.equal(sh.trigger(-5), 0);
  assert.equal(sh.trigger(NaN), 0);
  sh.trigger(0.1);
  const before = sh.amplitude;
  assert.equal(sh.trigger(NaN), before);
  assert.equal(sh.amplitude, before);
});

test("displacement stays within the per-axis cap for any trigger", () => {
  const sh = createCameraShake();
  sh.trigger(999); // clamped to MAX_AMPLITUDE
  const caps = {
    x: SHAKE.MAX_AMPLITUDE * SHAKE.AXIS.x,
    y: SHAKE.MAX_AMPLITUDE * SHAKE.AXIS.y,
    z: SHAKE.MAX_AMPLITUDE * SHAKE.AXIS.z,
  };
  for (const o of trace(sh, 240)) {
    assert.ok(Math.abs(o.x) <= caps.x + 1e-12, `x ${o.x} exceeds ${caps.x}`);
    assert.ok(Math.abs(o.y) <= caps.y + 1e-12, `y ${o.y} exceeds ${caps.y}`);
    assert.ok(Math.abs(o.z) <= caps.z + 1e-12, `z ${o.z} exceeds ${caps.z}`);
  }
});

test("shake is smooth: per-frame deltas stay far below the old white-noise scale", () => {
  // The old shake was per-frame uniform noise: consecutive-frame |Δ| of the
  // order of the full amplitude (~0.4 wu). A band-limited wobble at these
  // frequencies moves at most ~1.7 wu/s → ~0.03 wu per 60 Hz frame.
  const sh = createCameraShake();
  sh.trigger(SHAKE.DEATH);
  const frames = trace(sh, 120);
  let maxDelta = 0;
  for (let i = 1; i < frames.length; i++) {
    for (const k of ["x", "y", "z"]) {
      maxDelta = Math.max(maxDelta, Math.abs(frames[i][k] - frames[i - 1][k]));
    }
  }
  assert.ok(maxDelta <= 0.05, `per-frame delta ${maxDelta} is jittery (> 0.05)`);
  // And it actually moves (a dead-zero module would pass the bound vacuously).
  const maxAbs = Math.max(...frames.flatMap((o) => [Math.abs(o.x), Math.abs(o.y), Math.abs(o.z)]));
  assert.ok(maxAbs > 0.05, "shake never displaced anything");
});

test("decay is monotonic and snaps to exactly zero — no residual leak", () => {
  const sh = createCameraShake();
  sh.trigger(SHAKE.DEATH);
  let prev = sh.amplitude;
  let frames = 0;
  while (sh.amplitude > 0 && frames < 1000) {
    sh.update(DT);
    assert.ok(sh.amplitude <= prev + 1e-15, "amplitude grew during decay");
    prev = sh.amplitude;
    frames++;
  }
  assert.equal(sh.amplitude, 0, "amplitude never snapped to zero");
  const o = sh.offset;
  assert.equal(o.x, 0); assert.equal(o.y, 0); assert.equal(o.z, 0);
  // The death beat: ~1.2 s tail from full strength (not a stub, not forever).
  assert.ok(frames > 30 && frames < 100, `decay took ${frames} frames, outside the death-beat window`);
  // Long tail: stays exactly zero forever after the snap.
  for (const f of trace(sh, 600)) {
    assert.equal(f.x, 0); assert.equal(f.y, 0); assert.equal(f.z, 0);
  }
});

test("reduced motion: triggers are no-ops and offsets stay exactly zero", () => {
  const sh = createCameraShake();
  sh.setReducedMotion(true);
  assert.equal(sh.trigger(SHAKE.DEATH), 0);
  for (const f of trace(sh, 120)) {
    assert.equal(f.x, 0); assert.equal(f.y, 0); assert.equal(f.z, 0);
  }
  assert.equal(sh.amplitude, 0);
});

test("reduced motion mid-shake zeroes instantly and does not resume on exit", () => {
  const sh = createCameraShake();
  sh.trigger(SHAKE.DEATH);
  const early = trace(sh, 5);
  assert.ok(Math.abs(early[4].x) > 1e-9 || Math.abs(early[4].y) > 1e-9 || Math.abs(early[4].z) > 1e-9,
    "expected a live shake before the gate");
  sh.setReducedMotion(true);
  const o = sh.update(DT);
  assert.equal(o.x, 0); assert.equal(o.y, 0); assert.equal(o.z, 0);
  assert.equal(sh.amplitude, 0);
  sh.setReducedMotion(false); // leaving reduced motion must not resurrect the shake
  for (const f of trace(sh, 60)) {
    assert.equal(f.x, 0); assert.equal(f.y, 0); assert.equal(f.z, 0);
  }
});

test("owner scale multiplies displacement exactly (Observe damping)", () => {
  const full = createCameraShake();
  const half = createCameraShake();
  full.trigger(SHAKE.DEATH);
  half.trigger(SHAKE.DEATH);
  const a = trace(full, 90, DT, 1);
  const b = trace(half, 90, DT, 0.5);
  for (let i = 0; i < a.length; i++) {
    for (const k of ["x", "y", "z"]) {
      assert.ok(Math.abs(b[i][k] - a[i][k] * 0.5) < 1e-12,
        `frame ${i} ${k}: ${b[i][k]} != 0.5 * ${a[i][k]}`);
    }
  }
});

test("deterministic: identical trigger + dt sequence replays an identical trace", () => {
  const run = () => {
    const sh = createCameraShake();
    sh.trigger(SHAKE.DEATH);
    return trace(sh, 150);
  };
  assert.deepEqual(run(), run());
});

test("reset returns to rest immediately", () => {
  const sh = createCameraShake();
  sh.trigger(SHAKE.DEATH);
  trace(sh, 10);
  sh.reset();
  assert.equal(sh.amplitude, 0);
  const o = sh.update(DT);
  assert.equal(o.x, 0); assert.equal(o.y, 0); assert.equal(o.z, 0);
});
