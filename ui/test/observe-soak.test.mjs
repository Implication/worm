// worm#156 (A7) — contract tests for the pure soak logic (scripts/soak-stats.mjs).
//
// Same pattern as perf-stats.test.mjs (B2): every contract is exercised in
// BOTH directions — a clean input passes and the matching failure input is
// actually caught (a contract that cannot fail is not a contract). No browser,
// no fs: pure functions only.

import test from "node:test";
import assert from "node:assert/strict";

import {
  buildSegmentSchedule,
  classifyPixelSample,
  detectSuspiciousRuns,
  cameraPosition,
  velocitySeries,
  summarizeSpeed,
  checkSpeedCeiling,
  checkRunawaySpeed,
  checkNoSnapback,
  checkFreezeRecovery,
  checkOwnerTrace,
  checkDeathCycle,
  checkDriftWindows,
  firstFailureRecord,
  formatSoakSummaryMd,
  PIXEL_DEFAULTS,
} from "../scripts/soak-stats.mjs";

// ---- Segment schedule ---------------------------------------------------------

test("schedule: cycles × themes segments, cycle-major, first/last share a theme", () => {
  const s = buildSegmentSchedule({ durationMs: 30 * 60_000, cycles: 2 });
  assert.equal(s.segments.length, 6);
  assert.equal(s.segments[0].theme, "CYBER");
  assert.equal(s.segments[0].cycle, 0);
  assert.equal(s.segments[3].theme, "CYBER"); // cycle 1 starts with the same theme
  assert.equal(s.segments[5].theme, "VOLCANO");
  // Equivalent-shots pair: first vs last segment share theme+mode+weather.
  assert.equal(s.segments[0].theme, s.segments[3].theme);
  assert.equal(s.segments[0].mode, s.segments[3].mode);
  assert.equal(s.segments[0].weather, s.segments[3].weather);
  // Whole-ms segments summing to the budget.
  const sum = s.segments.reduce((a, x) => a + x.durationMs, 0);
  assert.ok(sum <= 30 * 60_000);
  assert.equal(s.totalMs, s.segments.length * s.segments[0].durationMs);
});

test("schedule: arena themes are the death lanes; single cycle still valid", () => {
  const s = buildSegmentSchedule({
    durationMs: 10 * 60_000, cycles: 1,
    modes: { CYBER: "arena", GARDEN: "sandbox", VOLCANO: "sandbox" },
  });
  assert.equal(s.segments.length, 3);
  assert.equal(s.segments.find((x) => x.theme === "CYBER").isDeathLane, true);
  assert.equal(s.segments.find((x) => x.theme === "GARDEN").isDeathLane, false);
});

// ---- Pixel classification -------------------------------------------------------

test("classify: a black/blank canvas is caught (B1's <8 unique colors)", () => {
  const r = classifyPixelSample({ uniqueColors: 3, topColorFraction: 0.99, differingPct: 0.5, phase: "follow" });
  assert.equal(r.black, true);
  assert.equal(r.ok, false);
});

test("classify: a near-uniform canvas is caught even with stray AA colors", () => {
  const r = classifyPixelSample({ uniqueColors: 40, topColorFraction: 0.999, differingPct: 0.5, phase: "arc" });
  assert.equal(r.uniform, true);
  assert.equal(r.ok, false);
});

test("classify: a living scene passes", () => {
  const r = classifyPixelSample({ uniqueColors: 2500, topColorFraction: 0.31, differingPct: 2.4, phase: "follow" });
  assert.equal(r.ok, true);
  assert.equal(r.black, false);
  assert.equal(r.stationary, false);
});

test("classify: stationary during a MOVING phase is flagged; during a hold it is intentional", () => {
  const moving = classifyPixelSample({ uniqueColors: 900, topColorFraction: 0.4, differingPct: 0.005, phase: "follow" });
  assert.equal(moving.stationary, true);
  const holding = classifyPixelSample({ uniqueColors: 900, topColorFraction: 0.4, differingPct: 0.005, phase: "hold" });
  assert.equal(holding.stationary, false); // quiet holds are intentional
});

test("classify: missing diff (first sample / size change) is never a stationary verdict", () => {
  const r = classifyPixelSample({ uniqueColors: 900, topColorFraction: 0.4, differingPct: null, phase: "follow" });
  assert.equal(r.stationary, false);
  assert.equal(r.frozenExact, false);
  assert.equal(r.ok, true);
});

// ---- Suspicious-run detection ----------------------------------------------------

const mk = (phase, pct, hidden = false, t = 0) => ({ phase, differingPct: pct, hidden, t });

test("runs: exact-zero freeze during a MOVING phase is a motion-stuck run", () => {
  const runs = detectSuspiciousRuns([
    mk("follow", 1.2, false, 0),
    mk("follow", 0, false, 5000), mk("follow", 0, false, 10000), mk("follow", 0, false, 15000),
  ]);
  assert.equal(runs.ok, false);
  assert.equal(runs.frozenRuns.length, 1);
  assert.equal(runs.frozenRuns[0].length, 3);
  assert.equal(runs.frozenRuns[0].motion, false); // exact-zero is its own run class
});

test("runs: near-zero during arc across 3+ samples is a motion-stuck run", () => {
  const runs = detectSuspiciousRuns([
    mk("arc", 1.0, false, 0),
    mk("arc", 0.01, false, 5000), mk("arc", 0.01, false, 10000), mk("arc", 0.01, false, 15000),
  ]);
  assert.equal(runs.ok, false);
  assert.equal(runs.motionStuckRuns.length, 1);
  assert.equal(runs.motionStuckRuns[0].motion, true);
});

test("runs: quiet holds are measurements, never defects", () => {
  const runs = detectSuspiciousRuns([
    mk("hold", 0.004, false, 0), mk("hold", 0.004, false, 5000),
    mk("hold", 0.004, false, 10000), mk("hold", 0.004, false, 15000),
    mk("fallback", 0.0, false, 20000), mk("fallback", 0.0, false, 25000), // exact but short (2 < runLength)
  ]);
  assert.equal(runs.ok, true);
  assert.equal(runs.quietHoldSamples, 4);
});

test("runs: a hidden (emulated-background) window never classifies as stuck", () => {
  const runs = detectSuspiciousRuns([
    mk("follow", 1.0, false, 0),
    mk("follow", 0, true, 5000), mk("follow", 0, true, 10000), mk("follow", 0, true, 15000),
    mk("follow", 1.1, false, 20000),
  ]);
  assert.equal(runs.ok, true);
  assert.equal(runs.frozenRuns.length, 0);
  assert.equal(runs.motionStuckRuns.length, 0);
});

test("runs: a single straddling sample does not trip a run (runLength gate)", () => {
  const runs = detectSuspiciousRuns([
    mk("follow", 0, false, 0), mk("follow", 1.5, false, 5000), mk("follow", 1.4, false, 10000),
  ]);
  assert.equal(runs.ok, true);
});

// ---- Camera velocity ---------------------------------------------------------------

test("velocity: a pure lateral orbit yields the expected tangential speed", () => {
  // el=0, dist=10, az sweeping 0 → π/2 over 1 s: quarter circle of r=10 in 1 s.
  const series = velocitySeries([
    { t: 0, pose: { az: 0, el: 0, dist: 10, target: { x: 0, y: 0, z: 0 } } },
    { t: 1000, pose: { az: Math.PI / 2, el: 0, dist: 10, target: { x: 0, y: 0, z: 0 } } },
  ]);
  assert.equal(series.length, 1);
  const expected = (Math.PI / 2 * 10) / 1; // arc length / time (chord ≈ arc at this coarse step: |Δp|/Δt)
  const chord = Math.sqrt(2) * 10; // Δ from (0,0,10) to (10,0,0)
  assert.ok(Math.abs(series[0].speed - chord) < 1e-9, `speed ${series[0].speed} vs chord ${chord}`);
  assert.ok(expected > 0);
});

test("velocity: non-finite poses break the series, never bridge", () => {
  const series = velocitySeries([
    { t: 0, pose: { az: 0, el: 0, dist: 10, target: { x: 0, y: 0, z: 0 } } },
    { t: 1000, pose: { az: NaN, el: 0, dist: 10, target: { x: 0, y: 0, z: 0 } } },
    { t: 2000, pose: { az: 1, el: 0, dist: 10, target: { x: 0, y: 0, z: 0 } } },
  ]);
  assert.equal(series.length, 0); // the NaN sample drops both neighbors' deltas
});

test("velocity: empty input summarizes to nulls, not zeros", () => {
  const s = summarizeSpeed([]);
  assert.equal(s.n, 0);
  assert.equal(s.p95, null);
});

test("speed ceiling: a cruise above the ceiling fails; missing data fails closed", () => {
  const clean = velocitySeries([
    { t: 0, pose: { az: 0, el: 0, dist: 10, target: { x: 0, y: 0, z: 0 } } },
    { t: 1000, pose: { az: 0.01, el: 0, dist: 10, target: { x: 0, y: 0, z: 0 } } },
  ]);
  assert.equal(checkSpeedCeiling(clean, 5, "cruise").ok, true);
  const fast = velocitySeries([
    { t: 0, pose: { az: 0, el: 0, dist: 10, target: { x: 0, y: 0, z: 0 } } },
    { t: 1000, pose: { az: 2, el: 0, dist: 10, target: { x: 0, y: 0, z: 0 } } },
  ]);
  const r = checkSpeedCeiling(fast, 5, "cruise");
  assert.equal(r.ok, false);
  assert.match(r.reason, /ceiling/);
  assert.equal(checkSpeedCeiling([], 5, "cruise").ok, false); // no samples ≠ pass
});

test("snap-back: a single teleport spike above the ceiling is caught", () => {
  const snap = [
    { t: 0, speed: 1 }, { t: 100, speed: 1.1 },
    { t: 200, speed: 800 }, // the cut/snap-back
    { t: 300, speed: 1 },
  ];
  const r = checkNoSnapback(snap, 25, "takeover");
  assert.equal(r.ok, false);
  assert.match(r.reason, /snap-back/);
  const smooth = [
    { t: 0, speed: 1 }, { t: 100, speed: 1.2 }, { t: 200, speed: 0.9 },
  ];
  assert.equal(checkNoSnapback(smooth, 25, "takeover").ok, true);
});

// ---- Sustained runaway (the HARD camera contract) --------------------------------------

test("runaway: clean cruise and bounded transients (resize widen, reframe) pass", () => {
  // Steady cruise well under the ceiling.
  const cruise = Array.from({ length: 40 }, (_, i) => ({ t: i * 1000, speed: 8 + (i % 5) }));
  assert.equal(checkRunawaySpeed(cruise, { ceiling: 45, runLength: 3 }).ok, true);

  // The viewport-resize display-widen signature: two NON-consecutive ~34 u/s
  // transition intervals with a calm sample between — bounded, not a runaway.
  const resizeWiden = [
    { t: 0, speed: 10 }, { t: 1000, speed: 34 }, { t: 2000, speed: 6 },
    { t: 3000, speed: 32 }, { t: 4000, speed: 9 },
  ];
  assert.equal(checkRunawaySpeed(resizeWiden, { ceiling: 45, runLength: 3 }).ok, true);

  // A single over-ceiling spike (run of 1) and a run of 2 are both below the
  // runLength threshold — transient, never a hard failure.
  const single = [{ t: 0, speed: 50 }, { t: 1000, speed: 5 }, { t: 2000, speed: 5 }];
  assert.equal(checkRunawaySpeed(single, { ceiling: 45, runLength: 3 }).ok, true);
  const pair = [{ t: 0, speed: 60 }, { t: 1000, speed: 60 }, { t: 2000, speed: 5 }];
  assert.equal(checkRunawaySpeed(pair, { ceiling: 45, runLength: 3 }).ok, true);

  // Empty / all-non-finite series: no run can form, so no false positive.
  assert.equal(checkRunawaySpeed([], { ceiling: 45, runLength: 3 }).ok, true);
  assert.equal(checkRunawaySpeed([{ t: 0, speed: NaN }, { t: 1, speed: Infinity }], { ceiling: 45, runLength: 3 }).ok, true);
});

test("runaway: a sustained over-ceiling run is caught (a contract that cannot fail is not a contract)", () => {
  // A genuinely lost camera holding > 45 u/s for 3+ consecutive samples.
  const runaway = [
    { t: 0, speed: 10 }, { t: 1000, speed: 12 },
    { t: 2000, speed: 50 }, { t: 3000, speed: 55 }, { t: 4000, speed: 48 },
    { t: 5000, speed: 11 },
  ];
  const r = checkRunawaySpeed(runaway, { ceiling: 45, runLength: 3 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /sustained runaway/);
  assert.equal(r.length, 3);
  assert.equal(r.startT, 2000);
  assert.equal(r.endT, 4000);
  assert.equal(r.peak, 55);

  // The FIRST violating run is reported even when a later run is worse.
  const twoRuns = [
    { t: 0, speed: 50 }, { t: 1000, speed: 50 }, { t: 2000, speed: 50 },
    { t: 3000, speed: 5 },
    { t: 4000, speed: 90 }, { t: 5000, speed: 90 }, { t: 6000, speed: 90 },
  ];
  const r2 = checkRunawaySpeed(twoRuns, { ceiling: 45, runLength: 3 });
  assert.equal(r2.ok, false);
  assert.equal(r2.startT, 0); // first run wins, not the worst
});

// ---- Freeze recovery ------------------------------------------------------------------

test("freeze recovery: frames resume inside the ceiling → ok", () => {
  const r = checkFreezeRecovery({
    framesBefore: 600, framesAtShown: 600, framesAfter: 640,
    firstFrameAfterShownMs: 10_500, shownMs: 10_000, errors: 0,
  }, { resumeCeilingMs: 5000 });
  assert.equal(r.ok, true);
  assert.equal(r.resumeMs, 500);
});

test("freeze recovery: a stalled resume, missing frames or errors all fail", () => {
  const slow = checkFreezeRecovery({
    framesBefore: 600, framesAtShown: 600, framesAfter: 601,
    firstFrameAfterShownMs: 30_000, shownMs: 10_000, errors: 0,
  }, { resumeCeilingMs: 5000 });
  assert.equal(slow.ok, false);
  assert.match(slow.violations.join(" "), /resume took/);

  const stalled = checkFreezeRecovery({
    framesBefore: 600, framesAtShown: 600, framesAfter: 600,
    firstFrameAfterShownMs: null, shownMs: 10_000, errors: 0,
  }, { resumeCeilingMs: 5000 });
  assert.equal(stalled.ok, false);

  const errored = checkFreezeRecovery({
    framesBefore: 600, framesAtShown: 600, framesAfter: 640,
    firstFrameAfterShownMs: 10_500, shownMs: 10_000, errors: 2,
  }, { resumeCeilingMs: 5000 });
  assert.equal(errored.ok, false);

  const noBefore = checkFreezeRecovery({
    framesBefore: 0, framesAtShown: 0, framesAfter: 40,
    firstFrameAfterShownMs: 10_500, shownMs: 10_000, errors: 0,
  }, { resumeCeilingMs: 5000 });
  assert.equal(noBefore.ok, false); // invalid window fails, never passes
});

// ---- Owner trace -----------------------------------------------------------------------

test("owner trace: an unattended watch stays observe/focus; phantom free fails", () => {
  const clean = checkOwnerTrace([
    { t: 0, owner: "observe", observeActive: true, pose: { az: 0, el: 0.4, dist: 30 } },
    { t: 1000, owner: "focus", observeActive: true, pose: { az: 0.1, el: 0.4, dist: 30 } },
    { t: 2000, owner: "observe", observeActive: true, pose: { az: 0.2, el: 0.4, dist: 30 } },
  ]);
  assert.equal(clean.ok, true);

  const phantom = checkOwnerTrace([
    { t: 0, owner: "observe", observeActive: true, pose: { az: 0, el: 0.4, dist: 30 } },
    { t: 1000, owner: "free", observeActive: true, pose: { az: 0.1, el: 0.4, dist: 30 } },
  ]);
  assert.equal(phantom.ok, false);
  assert.match(phantom.violations.join(" "), /free/);
});

test("owner trace: an ended session mid-watch, NaN poses and unknown owners all fail", () => {
  const r = checkOwnerTrace([
    { t: 0, owner: "observe", observeActive: false, pose: { az: 0, el: 0.4, dist: 30 } },
    { t: 1000, owner: "spectator", observeActive: true, pose: { az: NaN, el: 0.4, dist: 30 } },
  ]);
  assert.equal(r.ok, false);
  const joined = r.violations.join(" ");
  assert.match(joined, /inactive/);
  assert.match(joined, /spectator/);
  assert.match(joined, /non-finite/);
});

// ---- Death cycle -------------------------------------------------------------------------

test("death cycle: one death + bounded re-acquisition passes", () => {
  const r = checkDeathCycle({
    deathEvents: 1, expectedDeaths: 1, reacquiredMs: 4200,
    sessionStayedActive: true, errors: 0,
  }, { reacquireCeilingMs: 15000 });
  assert.equal(r.ok, true);
});

test("death cycle: a raced double death, a stuck camera or errors all fail", () => {
  const raced = checkDeathCycle({
    deathEvents: 2, expectedDeaths: 1, reacquiredMs: 1000,
    sessionStayedActive: true, errors: 0,
  });
  assert.equal(raced.ok, false);
  assert.match(raced.violations.join(" "), /expected 1/);

  const stuck = checkDeathCycle({
    deathEvents: 1, expectedDeaths: 1, reacquiredMs: null,
    sessionStayedActive: true, errors: 0,
  }, { reacquireCeilingMs: 15000 });
  assert.equal(stuck.ok, false);
  assert.match(stuck.violations.join(" "), /never re-acquired/);

  const slow = checkDeathCycle({
    deathEvents: 1, expectedDeaths: 1, reacquiredMs: 20000,
    sessionStayedActive: true, errors: 0,
  }, { reacquireCeilingMs: 15000 });
  assert.equal(slow.ok, false);

  const dead = checkDeathCycle({
    deathEvents: 1, expectedDeaths: 1, reacquiredMs: 1000,
    sessionStayedActive: false, errors: 0,
  });
  assert.equal(dead.ok, false);
});

// ---- Drift ---------------------------------------------------------------------------------

const cleanWindow = (over = {}) => ({
  pacingP95: 40, workP95: 18, speedP95: 9, chunksGenerated: 500,
  census: { objects: 2100, meshes: 900, instanced: 12, points: 4, lines: 4, sprites: 2, geometries: 260, textures: 90 },
  ...over,
});

test("drift: equivalent windows within bounds pass", () => {
  const r = checkDriftWindows(cleanWindow(), cleanWindow({ pacingP95: 44, speedP95: 9.5 }), {
    bounds: { objects: 32, geometries: 12, textures: 6 }, maxRelGrow: 0.25,
  });
  assert.equal(r.ok, true);
  assert.equal(r.warnings.length, 0);
});

test("drift: structural growth beyond the leak bounds is a hard violation", () => {
  const leaky = cleanWindow({
    census: { objects: 2400, meshes: 900, instanced: 12, points: 4, lines: 4, sprites: 2, geometries: 400, textures: 90 },
  });
  const r = checkDriftWindows(cleanWindow(), leaky, {
    bounds: { objects: 32, geometries: 12, textures: 6 }, maxRelGrow: 0.25,
  });
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => /objects grew/.test(v)));
  assert.ok(r.violations.some((v) => /geometries grew/.test(v)));
});

test("drift: pacing/speed growth beyond the relative band is a reported warning", () => {
  const slower = cleanWindow({ pacingP95: 80, speedP95: 20 });
  const r = checkDriftWindows(cleanWindow(), slower, {
    bounds: { objects: 32, geometries: 12, textures: 6 }, maxRelGrow: 0.25,
  });
  assert.equal(r.ok, true); // warnings never hard-fail on their own
  assert.ok(r.warnings.some((w) => /pacingP95 grew/.test(w)));
  assert.ok(r.warnings.some((w) => /speedP95 grew/.test(w)));
});

test("drift: benign DECREASES are not drift (directional band — only growth warns)", () => {
  // A calmer shot phase / warm chunk cache: every metric drops well past the
  // band. These are not regressions — the breakage modes a real decrease could
  // signal are caught HARD elsewhere (owner-trace, S3 stationary, median stuck)
  // — so the directional band must stay silent and record the growth as evidence.
  const calmer = cleanWindow({ pacingP95: 18, workP95: 8, speedP95: 3.5, chunksGenerated: 140 });
  const r = checkDriftWindows(cleanWindow(), calmer, {
    bounds: { objects: 32, geometries: 12, textures: 6 }, maxRelGrow: 0.25,
  });
  assert.equal(r.ok, true);
  assert.equal(r.warnings.length, 0, `benign decreases must not warn: ${JSON.stringify(r.warnings)}`);
  // The growth values are still recorded (negative = decrease) as manifest evidence.
  assert.ok(r.growth.pacingP95 < 0);
  assert.ok(r.growth.chunksGenerated < -0.5);
});

test("drift: missing counters fail closed (unavailable, never guessed)", () => {
  const r = checkDriftWindows(cleanWindow(), { pacingP95: null, census: null }, {
    bounds: { objects: 32 }, maxRelGrow: 0.25,
  });
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => /unavailable/.test(v)));
});

// ---- First-failure record -------------------------------------------------------------------

test("first failure: the earliest failure carries seed/time/artifacts", () => {
  const rec = firstFailureRecord([
    { at: "2026-12-13T01:02:03Z", seed: 1337, theme: "GARDEN", mode: "sandbox", contract: "S3", message: "black canvas", artifacts: ["pixels/a.png"] },
    { at: "2026-12-13T01:05:00Z", contract: "S4", message: "later" },
  ]);
  assert.equal(rec.at, "2026-12-13T01:02:03Z");
  assert.equal(rec.seed, 1337);
  assert.deepEqual(rec.artifacts, ["pixels/a.png"]);
  assert.equal(firstFailureRecord([]), null);
});

// ---- Summary ---------------------------------------------------------------------------------

test("summary markdown renders segments, drift and failures without throwing", () => {
  const md = formatSoakSummaryMd({
    gitCommit: "abcdef1234", generatedAt: "now", mode: "smoke", runner: "r", gpu: "g",
    durationMs: 240_000, segments: [1], cycles: 1, viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1, worldSeed: 1337, randomSeed: 0x5eed128,
    emulationNote: "note",
    segmentRows: [{ name: "seg0", theme: "CYBER", mode: "arena", cycle: 0, frames: 100, pacingP50: 16, pacingP95: 30, workP95: 12, speedP95: 8, deaths: 1, black: 0, stuck: 0, errors: 0 }],
    drift: [{ theme: "CYBER", firstPacingP95: 30, lastPacingP95: 33, firstSpeedP95: 8, lastSpeedP95: 8.4, censusGrowth: "objects +0", ok: true }],
    webglLoss: { supported: true, result: "clean 2D fallback", method: "WEBGL_lose_context (emulated)" },
    warnings: ["w"], failures: ["f"],
    firstFailure: { at: "t", seed: 1337, contract: "S2", message: "f" },
  });
  assert.match(md, /worm#156 Observe soak — abcdef1/);
  assert.match(md, /seg0/);
  assert.match(md, /CYBER/);
  assert.match(md, /Contract failures/);
});

test("defaults are frozen and sane", () => {
  assert.equal(PIXEL_DEFAULTS.blankMinUniqueColors, 8); // B1's proven blank contract
  assert.ok(PIXEL_DEFAULTS.runLength >= 2);
});