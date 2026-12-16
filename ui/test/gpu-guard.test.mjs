import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveGpuBudget,
  createFramePacer,
  DEFAULT_FPS_CAP,
  DEFAULT_DPR_CAP,
  DEFAULT_SHADOW_MAP_SIZE,
} from "../src/gpu-guard.js";

test("resolveGpuBudget applies safe defaults for high-DPI laptops", () => {
  const b = resolveGpuBudget("", 2);
  assert.equal(b.fpsCap, DEFAULT_FPS_CAP);
  assert.equal(b.dprCap, DEFAULT_DPR_CAP);
  assert.equal(b.pixelRatio, 1.5, "2x display is capped at 1.5x by default");
  assert.equal(b.shadowMapSize, DEFAULT_SHADOW_MAP_SIZE);
  assert.equal(b.powerPreference, "low-power");
  assert.equal(b.pauseWhenHidden, true);

  const b14 = resolveGpuBudget("", 1.4);
  assert.equal(b14.pixelRatio, 1.4, "1.4x display stays native under 1.5x cap");
});

test("resolveGpuBudget honors query overrides and clamps extremes", () => {
  const uncapped = resolveGpuBudget("?fps=0&dpr=2&shadows=2048&gpu=high&bg=1", 2);
  assert.equal(uncapped.fpsCap, 0);
  assert.equal(uncapped.pixelRatio, 2);
  assert.equal(uncapped.shadowMapSize, 2048);
  assert.equal(uncapped.powerPreference, "high-performance");
  assert.equal(uncapped.pauseWhenHidden, false);

  const clamped = resolveGpuBudget("?fps=5&dpr=9&shadows=9999&gpu=default", 3);
  assert.equal(clamped.fpsCap, 15, "fps lower bound clamped to 15");
  assert.equal(clamped.dprCap, 2, "dpr upper bound clamped to 2");
  assert.equal(clamped.pixelRatio, 2);
  assert.equal(clamped.shadowMapSize, 2048, "shadows clamped to 2048");
  assert.equal(clamped.powerPreference, "default");

  const noShadows = resolveGpuBudget("?fps=uncapped&shadows=0", 1);
  assert.equal(noShadows.fpsCap, 0);
  assert.equal(noShadows.shadowMapSize, 0);
});

test("createFramePacer halves 120 Hz renders to 60 fps and keeps 60 Hz jitter-safe", () => {
  const pacer120 = createFramePacer({ fpsCap: 60 });
  const renderedAt = [];
  // Simulate 120 Hz display (8.333ms per rAF) for 12 frames (~100ms).
  for (let i = 0; i < 12; i++) {
    const res = pacer120.tick(i * (1000 / 120), false);
    if (res.render) renderedAt.push(i);
  }
  assert.equal(renderedAt.length, 6, "120 Hz input renders every other frame (60 fps)");
  assert.equal(pacer120.debug().skipped, 6);

  // Simulate slightly jittery 60 Hz display (16.4ms intervals): should never drop to 30 fps.
  const pacer60 = createFramePacer({ fpsCap: 60 });
  let count60 = 0;
  for (let i = 0; i < 10; i++) {
    if (pacer60.tick(i * 16.4, false).render) count60++;
  }
  assert.equal(count60, 10, "60 Hz panel with 0.27ms jitter renders every frame");
});

test("createFramePacer skips hidden frames and supports uncapped mode", () => {
  const pacer = createFramePacer({ fpsCap: 60, pauseWhenHidden: true });
  assert.equal(pacer.tick(0, false).render, true);
  assert.equal(pacer.tick(100, true).render, false);
  assert.equal(pacer.tick(200, true).render, false);
  assert.equal(pacer.debug().hiddenSkipped, 2);

  // Returning visible renders immediately with clamped dt.
  const resume = pacer.tick(216.7, false);
  assert.equal(resume.render, true);
  assert.equal(resume.dt, 0.1, "long hidden gap clamps dt to 0.1s");

  // Uncapped mode renders every visible tick.
  const uncapped = createFramePacer({ fpsCap: 0 });
  for (let i = 0; i < 5; i++) {
    assert.equal(uncapped.tick(i * 4, false).render, true);
  }
});
