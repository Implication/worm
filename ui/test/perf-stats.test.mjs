#!/usr/bin/env node
// worm#129 (B2): unit tests for the dependency-free perf statistics module
// (scripts/perf-stats.mjs) behind the frame-budget ceilings, the theme-switch
// leak bounds and the loop-parity contracts. A silently wrong percentile or
// band would make the "meaningful limits" meaningless, so the math, the
// empty-input honesty and every loud-failure path are pinned here.
// Runs under `npm test` (node --test), no browser.

import test from "node:test";
import assert from "node:assert/strict";
import {
  median, mean, percentile, rangeStats, summarizeFrameMs,
  deriveWarningBand, checkFrameBudget, checkLeakGrowth, checkChunkBounds,
  checkTrialEquality, checkLoopParity, checkCountParity,
  aggregateScenario, formatSummaryMd,
} from "../scripts/perf-stats.mjs";

// ---- median / mean / percentile -------------------------------------------

test("median: odd, even, empty, unsorted, non-finite dropped", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([7]), 7);
  assert.equal(median([]), null);
  assert.equal(median(null), null);
  // Non-finite values are dropped, not poisoned into the result.
  assert.equal(median([1, NaN, 3, Infinity, 5]), 3);
});

test("mean: basic, empty, non-finite dropped", () => {
  assert.equal(mean([2, 4, 6]), 4);
  assert.equal(mean([]), null);
  assert.equal(mean([1, NaN, 4]), 2.5);
});

test("percentile: linear interpolation, endpoints, single value, empty", () => {
  const seq = Array.from({ length: 100 }, (_, i) => i + 1); // 1..100
  assert.equal(percentile(seq, 95), 95.05);
  assert.equal(percentile(seq, 0), 1);
  assert.equal(percentile(seq, 100), 100);
  assert.equal(percentile([42], 95), 42);
  assert.equal(percentile([], 95), null);
  // Unsorted input must not change the result.
  assert.equal(percentile([100, 1, 2], 50), 2); // sorted [1,2,100] → p50 = 2
  // p > 100 clamps to max; p < 0 clamps to min.
  assert.equal(percentile(seq, 150), 100);
  assert.equal(percentile(seq, -10), 1);
});

test("rangeStats: min/max/spread, empty safe", () => {
  const r = rangeStats([5, 1, 9, 3]);
  assert.deepEqual(r, { min: 1, max: 9, spread: 8 });
  assert.deepEqual(rangeStats([]), { min: null, max: null, spread: null });
});

test("summarizeFrameMs: full shape, dropped counter, empty is null not zero", () => {
  const s = summarizeFrameMs([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110]);
  assert.equal(s.n, 11);
  assert.equal(s.dropped, 0);
  assert.equal(s.min, 10);
  assert.equal(s.max, 110);
  assert.equal(s.median, 60);
  assert.equal(s.mean, 60);
  assert.ok(Math.abs(s.p95 - 105) < 1e-9, `p95 ${s.p95}`); // rank 9.5 → 100 + 10*0.5
  const empty = summarizeFrameMs([]);
  assert.equal(empty.n, 0);
  assert.equal(empty.median, null); // honesty: null, never 0
  assert.equal(empty.p95, null);
  const dirty = summarizeFrameMs([10, NaN, 20, Infinity]);
  assert.equal(dirty.n, 2);
  assert.equal(dirty.dropped, 2);
});

// ---- warning bands from variance -------------------------------------------

test("deriveWarningBand: zero-variance floors at floorFactor", () => {
  const band = deriveWarningBand([40, 40, 40]);
  assert.equal(band.center, 40);
  assert.equal(band.mad, 0);
  assert.equal(band.relMad, 0);
  assert.equal(band.factor, 1.25);
  assert.equal(band.warnAbove, 50);
  assert.equal(band.trials, 3);
});

test("deriveWarningBand: MAD widens the factor (k * mad/center)", () => {
  // medians 40/50/60 → center 50, deviations 10/0/10 → mad 10 → relMad 0.2
  // → factor max(1.25, 1 + 2*0.2) = 1.4
  const band = deriveWarningBand([40, 50, 60], { k: 2, floorFactor: 1.25 });
  assert.equal(band.center, 50);
  assert.equal(band.mad, 10);
  assert.equal(band.factor, 1.4);
  assert.equal(band.warnAbove, 70);
});

test("deriveWarningBand: one outlier trial is catchable (MAD stays 0)", () => {
  // medians 20/20/80 → center 20, deviations 0/0/60 → mad 0 → floor factor.
  // A max−min band would have widened to 140 and missed the outlier; MAD
  // keeps warnAbove at 25 so trial 2 (80) is flagged.
  const band = deriveWarningBand([20, 20, 80]);
  assert.equal(band.center, 20);
  assert.equal(band.mad, 0);
  assert.equal(band.factor, 1.25);
  assert.equal(band.warnAbove, 25);
});

test("deriveWarningBand: single trial still defines a band (floor)", () => {
  const band = deriveWarningBand([33]);
  assert.equal(band.center, 33);
  assert.equal(band.factor, 1.25);
  assert.equal(band.trials, 1);
});

test("deriveWarningBand: empty/null medians → null band (honest)", () => {
  const band = deriveWarningBand([]);
  assert.equal(band.center, null);
  assert.equal(band.warnAbove, null);
  assert.equal(deriveWarningBand(null).trials, 0);
});

test("deriveWarningBand: custom floorFactor/k honored", () => {
  const band = deriveWarningBand([10, 10], { floorFactor: 2, k: 5 });
  assert.equal(band.factor, 2);
  const wide = deriveWarningBand([10, 30], { floorFactor: 1, k: 1 });
  // center 20, deviations 10/10 → mad 10 → relMad 0.5 → factor max(1, 1.5) = 1.5
  assert.equal(wide.factor, 1.5);
});

// ---- hard frame-budget ceilings --------------------------------------------

test("checkFrameBudget: under ceiling passes, over fails with reason", () => {
  assert.equal(checkFrameBudget(100, 250, "x").ok, true);
  assert.equal(checkFrameBudget(250, 250, "x").ok, true); // inclusive
  const bad = checkFrameBudget(251, 250, "fixed-render");
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /p95 251 ms > ceiling 250 ms/);
});

test("checkFrameBudget: missing p95 is a violation, never a pass", () => {
  assert.equal(checkFrameBudget(null, 250, "x").ok, false);
  assert.equal(checkFrameBudget(NaN, 250, "x").ok, false);
  assert.match(checkFrameBudget(null, 250, "x").reason, /no finite p95/);
});

// ---- theme-switch leak bounds ----------------------------------------------

test("checkLeakGrowth: same-theme revisit within bounds passes", () => {
  const first = { objects: 1200, meshes: 900, geometries: 40, textures: 12 };
  const last = { objects: 1204, meshes: 902, geometries: 40, textures: 12 };
  const r = checkLeakGrowth(first, last, { objects: 24, meshes: 24, geometries: 8, textures: 4 }, "cycle");
  assert.equal(r.ok, true);
  assert.equal(r.growth.objects, 4);
});

test("checkLeakGrowth: retained pool (growth beyond bound) fails loudly", () => {
  const first = { objects: 1200, geometries: 40 };
  // A retained decor pool: +350 objects on revisit — the perturbation shape.
  const last = { objects: 1550, geometries: 40 };
  const r = checkLeakGrowth(first, last, { objects: 24, geometries: 8 }, "cycle");
  assert.equal(r.ok, false);
  assert.equal(r.growth.objects, 350);
  assert.match(r.violations.join("; "), /objects grew 350/);
});

test("checkLeakGrowth: shrinkage beyond bound also fails", () => {
  const r = checkLeakGrowth({ objects: 1200 }, { objects: 1100 }, { objects: 24 }, "cycle");
  assert.equal(r.ok, false);
  assert.match(r.violations.join("; "), /objects grew -100/);
});

test("checkLeakGrowth: unavailable required keys fail, never pass as zero", () => {
  const r = checkLeakGrowth({ objects: 10 }, {}, { objects: 4, textures: 2 }, "cycle");
  assert.equal(r.growth.textures, null);
  assert.equal(r.ok, false);
  assert.match(r.violations.join("; "), /objects.*unavailable/);
  assert.match(r.violations.join("; "), /textures.*unavailable/);
});

test("checkLeakGrowth: null probes and non-finite counters fail closed", () => {
  for (const value of [undefined, null, NaN, Infinity, -Infinity]) {
    const r = checkLeakGrowth({ objects: 10 }, { objects: value }, { objects: 4 }, "cycle");
    assert.equal(r.ok, false, `must reject ${value}`);
  }
  assert.equal(checkLeakGrowth(null, null, { objects: 4 }, "cycle").ok, false);
});

// ---- chunk-stream bounds -----------------------------------------------------

test("checkChunkBounds: bounded window with churn passes", () => {
  const r = checkChunkBounds({ loaded: 121, generated: 340, evicted: 219 }, { maxLoaded: 130 });
  assert.equal(r.ok, true);
});

test("checkChunkBounds: unbounded loaded fails", () => {
  const r = checkChunkBounds({ loaded: 500, evicted: 0 }, { maxLoaded: 130 });
  assert.equal(r.ok, false);
  assert.match(r.violations.join("; "), /loaded 500 > bound 130/);
});

test("checkChunkBounds: roam without eviction fails the churn contract", () => {
  const r = checkChunkBounds({ loaded: 81, evicted: 0 }, { maxLoaded: 130 });
  assert.equal(r.ok, false);
  assert.match(r.violations.join("; "), /never crossed a chunk boundary/);
});

test("checkChunkBounds: missing stats are violations", () => {
  const r = checkChunkBounds(null, {});
  assert.equal(r.ok, false);
  assert.match(r.violations.join("; "), /unavailable/);
});

// ---- fixed-step determinism ---------------------------------------------------

test("checkTrialEquality: identical counters across trials pass", () => {
  const r = checkTrialEquality([{ generated: 340, evicted: 219 }, { generated: 340, evicted: 219 }, { generated: 340, evicted: 219 }], "roam");
  assert.equal(r.ok, true);
});

test("checkTrialEquality: one differing trial fails with both values", () => {
  const r = checkTrialEquality([{ generated: 340, evicted: 219 }, { generated: 341, evicted: 219 }, { generated: 340, evicted: 219 }], "roam");
  assert.equal(r.ok, false);
  assert.match(r.violations.join("; "), /trial 1 differs from trial 0/);
});

test("checkTrialEquality: single trial trivially passes", () => {
  assert.equal(checkTrialEquality([5], "x").ok, true);
});

// ---- loop parity / recorder overhead ------------------------------------------

test("checkLoopParity: stable rate passes, decaying rate fails", () => {
  assert.equal(checkLoopParity(25, 26, 0.2, "parity").ok, true);
  const bad = checkLoopParity(25, 15, 0.2, "parity");
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /rate drift 40.0% > 20%/);
});

test("checkLoopParity: zero/non-finite first rate is a violation", () => {
  assert.equal(checkLoopParity(0, 10, 0.2, "x").ok, false);
  assert.equal(checkLoopParity(NaN, 10, 0.2, "x").ok, false);
});

test("checkCountParity: recorder vs control within diff passes", () => {
  assert.equal(checkCountParity(298, 300, 0.2, "parity").ok, true);
  const bad = checkCountParity(200, 300, 0.2, "parity");
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /count diff 33.3% > 20%/);
});

// ---- aggregation + markdown summary --------------------------------------------

test("aggregateScenario: bands, per-trial detail and warnings", () => {
  const trials = [
    { frameMsSummary: summarizeFrameMs([10, 20, 30]) },          // median 20
    { frameMsSummary: summarizeFrameMs([10, 20, 30]) },          // median 20
    { frameMsSummary: summarizeFrameMs([10, 20, 90]) },          // median 20, p95 76
  ];
  const agg = aggregateScenario("fixed-arena-cyber", trials);
  assert.equal(agg.trials, 3);
  assert.equal(agg.frameMs.medianOfMedians, 20);
  // p95s: [10,20,30]→29, [10,20,30]→29, [10,20,90]→83 → worst 83
  assert.ok(Math.abs(agg.frameMs.p95OfP95s - 83) < 1e-9, `p95OfP95s ${agg.frameMs.p95OfP95s}`);
  assert.equal(agg.band.center, 20);
  assert.deepEqual(agg.warnings, []); // all medians equal → no warnings
});

test("aggregateScenario: an unstable trial median raises a warning", () => {
  const trials = [
    { frameMsSummary: summarizeFrameMs([10, 20, 30]) },  // median 20
    { frameMsSummary: summarizeFrameMs([10, 20, 30]) },  // median 20
    { frameMsSummary: summarizeFrameMs([40, 80, 120]) }, // median 80 ≫ band 25
  ];
  const agg = aggregateScenario("unstable", trials);
  assert.equal(agg.warnings.length, 1);
  assert.match(agg.warnings[0], /trial 2 median 80 ms above band/);
});

test("formatSummaryMd: renders rows, warnings and failures", () => {
  const summary = {
    generatedAt: "2026-12-12T00:00:00.000Z",
    gitCommit: "abcdef1234567890",
    runner: "bosgame/swiftshader",
    gpu: "SwiftShader (software)",
    trials: 3,
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    scenarios: [
      { name: "fixed-arena-cyber", trials: 3, frameMs: { medianOfMedians: 20.5, p95OfP95s: 40.25 }, band: { warnAbove: 25.6 }, warnings: [] },
      { name: "roam-fixed", trials: 3, frameMs: { medianOfMedians: null, p95OfP95s: null }, band: { warnAbove: null }, warnings: ["x"] },
    ],
    warnings: ["w1"],
    failures: ["f1"],
  };
  const md = formatSummaryMd(summary);
  assert.match(md, /fixed-arena-cyber \| 3 \| 20.5 \| 40.25 \| 25.6 \| 0/);
  assert.match(md, /n\/a/); // null medians render honestly
  assert.match(md, /## Warnings/);
  assert.match(md, /## Contract failures/);
  assert.match(md, /abcdef1/);
});