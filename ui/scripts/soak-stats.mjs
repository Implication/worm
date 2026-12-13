// worm#156 (A7) — pure contract + statistics logic for the continuous Observe
// soak harness (scripts/observe-soak.mjs).
//
// Same conventions as perf-stats.mjs (B2): deliberately dependency-free (no
// DOM, no browser, no fs) so every limit decision is unit-testable under
// `node --test` (ui/test/observe-soak.test.mjs). Frame-time statistics are
// delegated to perf-stats.mjs — one percentile implementation for the whole
// harness family. Nothing here may reach into the product or the browser.
//
// A7-specific vocabulary:
// - A soak SEGMENT is one continuous Observe watch of one theme (fresh seeded
//   planner per segment — the shot sequence restarts at shot-0001, which is
//   what makes first-visit vs last-visit segments "equivalent shots").
// - DRIFT compares the first and last visit of each theme (and segment 0 vs
//   the final segment — the issue's "first and last five minutes").
// - Pixel samples are classified IN CONTEXT: quiet holds are intentional, so
//   a stationary frame during a hold/fallback phase is a measurement, while
//   one during arc/follow (or an exact-zero freeze anywhere) is a defect.

import { percentile, mean, summarizeFrameMs, checkLeakGrowth } from "./perf-stats.mjs";

export { summarizeFrameMs };

// ---- Segment schedule -------------------------------------------------------

/**
 * Build the soak segment schedule. Cycle-major: every theme appears once per
 * cycle, so with cycles >= 2 the first and last segments share a theme —
 * the issue's "first and last five minutes under equivalent shots" pair
 * (same theme, mode, weather and world seed; a fresh planner per segment
 * replays the identical seeded shot sequence).
 *
 * @param {object} opts
 * @param {number} opts.durationMs total soak wall-clock budget
 * @param {number} [opts.cycles=2] visits per theme
 * @param {string[]} [opts.themes] flagship worlds in visit order per cycle
 * @param {Record<string, string>} [opts.modes] theme → "arena" | "sandbox"
 * @param {Record<string, string>} [opts.weathers] theme → signature weather
 * @returns {{ segments: Array<object>, totalMs: number, cycles: number }}
 */
export function buildSegmentSchedule(opts) {
  const cycles = Math.max(1, Math.floor(opts.cycles ?? 2));
  const themes = opts.themes && opts.themes.length ? opts.themes : ["CYBER", "GARDEN", "VOLCANO"];
  const modes = opts.modes || {};
  const weathers = opts.weathers || {};
  const perCycle = themes.length;
  const count = cycles * perCycle;
  // Whole-ms PER SEGMENT (floor of the budget split), so segments never
  // overshoot the budget and the split is even.
  const perSegmentMs = Math.floor(opts.durationMs / count);
  const segments = [];
  for (let c = 0; c < cycles; c++) {
    for (let i = 0; i < perCycle; i++) {
      const theme = themes[i];
      const mode = modes[theme] || "sandbox";
      segments.push({
        index: c * perCycle + i,
        cycle: c,
        theme,
        mode,
        weather: weathers[theme] || "CLEAR",
        durationMs: perSegmentMs,
        isDeathLane: mode === "arena", // arena lethal bounds make the death/reset cycle drivable
      });
    }
  }
  return { segments, totalMs: perSegmentMs * count, cycles };
}

// ---- Pixel classification (black / stationary, in context) ---------------------

export const PIXEL_DEFAULTS = Object.freeze({
  // B1's proven blank-canvas contract: a real rendered scene carries far more
  // than 8 unique colors; a black/blank canvas collapses to one.
  blankMinUniqueColors: 8,
  // A near-uniform canvas (one color covering >99.5% of pixels) is a blank
  // render even if antialiasing sprinkles a few stray colors.
  uniformTopColorFraction: 0.995,
  // A pixel-change fraction below this between two samples 5 s apart reads as
  // "no motion" — the living scene always drifts (ambient particles, weather,
  // rigs), so this floor only catches frozen output.
  stationaryPct: 0.02,
  // Consecutive suspicious samples required before a run is reported (one
  // sample can straddle a theme rebuild or a resize).
  runLength: 3,
});

const MOVING_PHASES = new Set(["arc", "follow"]);

/**
 * Classify ONE pixel sample. `differingPct` is the pixel-change fraction
 * versus the previous sample of the same canvas size (null for the first
 * sample or after a size change — there is nothing to diff against).
 * Phase context decides what "stationary" means: hold/fallback are intentional
 * quiet; arc/follow must move.
 *
 * @param {{uniqueColors?: number, topColorFraction?: number, differingPct?: number|null, phase?: string|null, hidden?: boolean}} sample
 * @param {object} [opts] overrides for PIXEL_DEFAULTS
 */
export function classifyPixelSample(sample, opts = {}) {
  const d = { ...PIXEL_DEFAULTS, ...opts };
  const reasons = [];
  const s = sample || {};
  const black = typeof s.uniqueColors === "number" && s.uniqueColors < d.blankMinUniqueColors;
  if (black) reasons.push(`blank/black canvas: ${s.uniqueColors} unique colors < ${d.blankMinUniqueColors}`);
  const uniform = typeof s.topColorFraction === "number" && s.topColorFraction > d.uniformTopColorFraction;
  if (uniform) reasons.push(`near-uniform canvas: top color covers ${(s.topColorFraction * 100).toFixed(2)}% of pixels`);
  const diffable = typeof s.differingPct === "number";
  // Frozen-exact: zero pixel change anywhere. During a quiet hold this is
  // suspicious-but-possible (a genuinely static frame); during motion it is
  // a stalled render. Run detection below decides persistence.
  const frozenExact = diffable && s.differingPct === 0;
  const stationary = diffable && !frozenExact && s.differingPct < d.stationaryPct
    && MOVING_PHASES.has(String(s.phase || ""));
  return { black, uniform, frozenExact, stationary, ok: !black && !uniform, reasons };
}

/**
 * Detect suspicious stationary RUNS across an ordered sample list.
 * A run is `runLength` consecutive non-hidden samples that are either:
 *   - exact-zero frozen (any phase — even a quiet hold should keep ambient
 *     particle drift, so an exact freeze is reported as suspicious), or
 *   - below the stationary floor during a MOVING phase (arc/follow).
 * Hold/fallback near-zero (non-exact) samples are intentional quiet holds:
 * reported as `quietHolds` measurements, never as defects.
 *
 * @param {Array<{t?: number, phase?: string|null, hidden?: boolean, differingPct?: number|null}>} samples
 * @param {object} [opts]
 */
export function detectSuspiciousRuns(samples, opts = {}) {
  const d = { ...PIXEL_DEFAULTS, ...opts };
  const frozenRuns = [];
  const motionStuckRuns = [];
  let quietHoldSamples = 0;
  let frozenRun = null;
  let motionRun = null;
  const closeRun = (run, endT) => {
    if (run && run.length >= d.runLength) {
      // The run's class comes from its entries' motion flag (exact-zero
      // entries are motion:false → frozenRuns; near-zero motion-phase
      // entries are motion:true → motionStuckRuns).
      const motion = !!run[0].motion;
      (motion ? motionStuckRuns : frozenRuns).push({
        length: run.length,
        startT: run[0].t,
        endT,
        phases: [...new Set(run.map((s) => s.phase))],
        motion,
      });
    }
  };
  for (const s of samples || []) {
    if (s.hidden) {
      // Emulated-background freeze: identical frames are the emulation, not
      // a stalled render. Break runs; never classify across a hidden window.
      closeRun(frozenRun, s.t); frozenRun = null;
      closeRun(motionRun, s.t); motionRun = null;
      continue;
    }
    const phase = String(s.phase || "");
    const pct = typeof s.differingPct === "number" ? s.differingPct : null;
    if (pct === null) {
      closeRun(frozenRun, s.t); frozenRun = null;
      closeRun(motionRun, s.t); motionRun = null;
      continue;
    }
    if (pct === 0) {
      closeRun(motionRun, s.t); motionRun = null;
      if (!frozenRun) frozenRun = [];
      frozenRun.push({ t: s.t, phase, motion: false });
    } else {
      closeRun(frozenRun, s.t); frozenRun = null;
      if (pct < d.stationaryPct && MOVING_PHASES.has(phase)) {
        if (!motionRun) motionRun = [];
        motionRun.push({ t: s.t, phase, motion: true });
      } else {
        closeRun(motionRun, s.t); motionRun = null;
        if (pct < d.stationaryPct && !MOVING_PHASES.has(phase)) quietHoldSamples++;
      }
    }
  }
  const endT = (samples && samples.length ? samples[samples.length - 1].t : null);
  closeRun(frozenRun, endT);
  closeRun(motionRun, endT);
  return {
    frozenRuns,          // exact-zero freezes (suspicious in any phase)
    motionStuckRuns,     // near-zero during arc/follow (stalled render)
    quietHoldSamples,    // intentional quiet — measurement, not defect
    ok: frozenRuns.length === 0 && motionStuckRuns.length === 0,
  };
}

// ---- Camera velocity (sampled owner-pose telemetry) ---------------------------

/**
 * Camera world position from the orbit pose the probes expose
 * (azimuth/elevation/distance around the look-at target). The sign convention
 * is irrelevant for velocity — only deltas matter — but it is fixed here so
 * drift comparisons stay consistent.
 * @param {{az?: number, el?: number, dist?: number, target?: {x?: number, y?: number, z?: number}}} pose
 */
export function cameraPosition(pose) {
  const p = pose || {};
  const t = p.target || {};
  const az = Number(p.az), el = Number(p.el), dist = Number(p.dist);
  if (![az, el, dist].every(Number.isFinite)) return null;
  const cosEl = Math.cos(el);
  return {
    x: (Number.isFinite(t.x) ? t.x : 0) + dist * cosEl * Math.sin(az),
    y: (Number.isFinite(t.y) ? t.y : 0) + dist * Math.sin(el),
    z: (Number.isFinite(t.z) ? t.z : 0) + dist * cosEl * Math.cos(az),
  };
}

/**
 * Speed series (world units per second) from telemetry samples carrying
 * { t, pose }. Consecutive finite positions are differenced over their time
 * delta; non-finite gaps break the series (never bridged — a missing sample
 * is reported, not interpolated).
 * @param {Array<{t: number, pose?: object}>} telemetry
 */
export function velocitySeries(telemetry) {
  const out = [];
  let prev = null;
  for (const s of telemetry || []) {
    if (!s || !Number.isFinite(s.t)) continue;
    const pos = cameraPosition(s.pose);
    if (!pos) { prev = null; continue; }
    if (prev) {
      const dt = (s.t - prev.t) / 1000;
      if (dt > 0) {
        const dx = pos.x - prev.pos.x, dy = pos.y - prev.pos.y, dz = pos.z - prev.pos.z;
        out.push({ t: s.t, speed: Math.sqrt(dx * dx + dy * dy + dz * dz) / dt });
      }
    }
    prev = { t: s.t, pos };
  }
  return out;
}

/** Summary of a speed series: { n, mean, p50, p95, max }. Empty → nulls. */
export function summarizeSpeed(series) {
  const speeds = (series || []).map((s) => s.speed).filter((v) => Number.isFinite(v));
  if (!speeds.length) return { n: 0, mean: null, p50: null, p95: null, max: null };
  return {
    n: speeds.length,
    mean: mean(speeds),
    p50: percentile(speeds, 50),
    p95: percentile(speeds, 95),
    max: Math.max(...speeds),
  };
}

/**
 * Hard speed-ceiling check: the p95 cruise speed must stay at or under the
 * ceiling (the planner's bounded-speed contract, expressed in world units/s).
 * A missing series is a violation, never a pass.
 */
export function checkSpeedCeiling(series, ceiling, label) {
  const sum = summarizeSpeed(series);
  if (sum.n === 0) return { ok: false, label, reason: "no finite speed samples", ...sum };
  if (!(sum.p95 <= ceiling)) {
    return { ok: false, label, p95: sum.p95, ceiling, reason: `speed p95 ${round3(sum.p95)} u/s > ceiling ${ceiling} u/s`, ...sum };
  }
  return { ok: true, label, ...sum, reason: null };
}

/**
 * Sustained-runaway detector — the HARD camera contract for an unattended
 * watch. A bounded Observe camera never HOLDS a runaway speed across
 * consecutive samples. Legitimate transients are 1-2 intervals and must NOT
 * trip this:
 *   - the viewport-resize display-widen (logical dist × the aspect factor,
 *     clamped) moves the eye ~30 u/s for the up/down transition, non-consecutive;
 *   - a signature-shot dist reframe and the takeover/resume jump are single
 *     intervals (the snap-back contract covers those).
 * So the gate is a RUN of `runLength` consecutive samples over `ceiling`
 * (set above any legitimate transient). A genuinely lost / runaway camera holds
 * the ceiling for the whole run and fails; a bounded transient does not.
 * @param {Array<{t: number, speed: number}>} series
 * @param {{ceiling?: number, runLength?: number}} [opts]
 */
export function checkRunawaySpeed(series, opts = {}) {
  const ceiling = opts.ceiling != null ? opts.ceiling : 45;
  const runLength = opts.runLength != null ? opts.runLength : 3;
  const s = (series || []).filter((x) => x && Number.isFinite(x.speed));
  let run = 0;
  let worst = null;
  for (let i = 0; i < s.length; i++) {
    if (s[i].speed > ceiling) {
      run++;
      if (run >= runLength && !worst) {
        const slice = s.slice(i - run + 1, i + 1);
        worst = {
          startT: slice[0].t, endT: slice[slice.length - 1].t, length: run,
          peak: Math.max(...slice.map((x) => x.speed)),
        };
      }
    } else {
      run = 0;
    }
  }
  if (worst) {
    return {
      ok: false, ceiling, runLength, ...worst,
      reason: `sustained runaway: ${worst.length} consecutive samples > ${ceiling} u/s (peak ${round3(worst.peak)} u/s) t=${round3(worst.startT)}→${round3(worst.endT)}`,
    };
  }
  return { ok: true, ceiling, runLength, reason: null };
}

/**
 * Snap-back (teleport) detector for the manual-override lane: after a drag
 * takeover the planner adopts the deviating pose and resumes from it — any
 * single-interval speed above the ceiling is a cut/snap-back, never motion.
 */
export function checkNoSnapback(series, ceiling, label) {
  const sum = summarizeSpeed(series);
  if (sum.n === 0) return { ok: false, label, reason: "no finite speed samples", ...sum };
  if (!(sum.max <= ceiling)) {
    return { ok: false, label, max: sum.max, ceiling, reason: `max speed ${round3(sum.max)} u/s > snap-back ceiling ${ceiling} u/s`, ...sum };
  }
  return { ok: true, label, ...sum, reason: null };
}

// ---- Freeze (emulated background) recovery ------------------------------------

/**
 * Recovery contract for the emulated-background freeze:
 *  - frames must RESUME after un-hide within resumeCeilingMs (first recorded
 *    frame timestamp at/after the shown moment minus the shown moment),
 *  - the frame count must actually grow after un-hide,
 *  - zero page errors across the window.
 * @param {{framesBefore: number, framesAtShown: number, framesAfter: number,
 *          firstFrameAfterShownMs: number|null, shownMs: number, errors: number}} rec
 */
export function checkFreezeRecovery(rec, opts = {}) {
  const ceiling = opts.resumeCeilingMs != null ? opts.resumeCeilingMs : 5000;
  const violations = [];
  const r = rec || {};
  if (!(r.framesBefore > 0)) violations.push("no frames recorded before the freeze — window invalid");
  if (r.errors > 0) violations.push(`${r.errors} page error(s) across the freeze window`);
  if (!(r.framesAfter > r.framesAtShown)) {
    violations.push(`frames did not resume after un-hide (before=${r.framesAtShown} after=${r.framesAfter})`);
  }
  const resumeMs = r.firstFrameAfterShownMs != null && Number.isFinite(r.shownMs)
    ? r.firstFrameAfterShownMs - r.shownMs : null;
  if (resumeMs == null) violations.push("no frame recorded after un-hide within the check window");
  else if (resumeMs > ceiling) violations.push(`resume took ${round3(resumeMs)} ms > ceiling ${ceiling} ms`);
  return { ok: violations.length === 0, resumeMs, violations };
}

// ---- Ownership sanity ----------------------------------------------------------

/**
 * Owner-trace contract for an unattended watch:
 *  - every sampled owner must be one of the allowed values,
 *  - "free" may never appear while the harness takes no Free Cam action
 *    (a phantom free-cam is a lost manual override),
 *  - the Observe session must stay active for the whole watch (it ends only
 *    at the harness-driven exit),
 *  - camera poses must stay finite (a NaN pose is a broken camera, not data).
 * @param {Array<{t: number, owner?: string, observeActive?: boolean, pose?: object}>} telemetry
 * @param {{allowedOwners?: string[], expectActive?: boolean}} [opts]
 */
export function checkOwnerTrace(telemetry, opts = {}) {
  const allowed = new Set(opts.allowedOwners || ["observe", "focus", "follow"]);
  const expectActive = opts.expectActive !== false;
  const violations = [];
  let freeCount = 0;
  let inactiveCount = 0;
  let nanPose = 0;
  let n = 0;
  for (const s of telemetry || []) {
    n++;
    if (!allowed.has(String(s.owner))) violations.push(`sample @${s.t}: owner "${s.owner}" not in allowed set`);
    if (s.owner === "free") freeCount++;
    if (expectActive && s.observeActive === false) inactiveCount++;
    const p = s.pose;
    if (p && ![p.az, p.el, p.dist].every((v) => Number.isFinite(v))) nanPose++;
  }
  if (freeCount > 0) violations.push(`owner "free" sampled ${freeCount}× during an unattended watch (phantom free-cam / lost override)`);
  if (expectActive && inactiveCount > 0) violations.push(`observe session inactive in ${inactiveCount}/${n} samples during the watch`);
  if (nanPose > 0) violations.push(`non-finite camera pose in ${nanPose}/${n} samples`);
  return { ok: violations.length === 0, n, freeCount, inactiveCount, nanPose, violations };
}

// ---- Death / reset cycle --------------------------------------------------------

/**
 * Death-cycle contract (arena segments): exactly the expected number of death
 * events must be observed (a second death means the driver raced the removal
 * — reported, never hidden), and the observe session must re-acquire its
 * target within the ceiling after the death (bounded reframe, not a cut and
 * not a stuck camera).
 * @param {{deathEvents: number, expectedDeaths: number, reacquiredMs: number|null,
 *          reacquireCeilingMs?: number, sessionStayedActive: boolean, errors: number}} rec
 */
export function checkDeathCycle(rec, opts = {}) {
  const ceiling = rec.reacquireCeilingMs != null ? rec.reacquireCeilingMs
    : (opts.reacquireCeilingMs != null ? opts.reacquireCeilingMs : 15000);
  const expected = rec.expectedDeaths != null ? rec.expectedDeaths : (opts.expectedDeaths != null ? opts.expectedDeaths : 1);
  const violations = [];
  if (rec.deathEvents !== expected) {
    violations.push(`observed ${rec.deathEvents} death event(s), expected ${expected} (a race in the death driver is a harness defect, reported not hidden)`);
  }
  if (!rec.sessionStayedActive) violations.push("observe session did not stay active across the death cycle");
  if (rec.reacquiredMs == null) violations.push(`target never re-acquired within ${ceiling} ms after death`);
  else if (rec.reacquiredMs > ceiling) violations.push(`re-acquisition took ${round3(rec.reacquiredMs)} ms > ceiling ${ceiling} ms`);
  if (rec.errors > 0) violations.push(`${rec.errors} page error(s) across the death window`);
  return { ok: violations.length === 0, reacquiredMs: rec.reacquiredMs, violations };
}

// ---- Death-lane failure attribution (worm#206) -------------------------------
//
// The always-straight override can fail to drive a death for exactly three
// distinct reasons, and each needs a different fix — so the lane reports WHICH
// one it hit instead of failing with a bare "no score reset". This is the
// issue's "clearly report why it cannot" requirement, kept pure (no page
// access) so the attribution itself is unit-tested.
//
//  - the seam never took hold (override not installed) — a harness/seam bug;
//  - the arena has no lethal bounds to drive into: walls WRAP teleport the
//    head at the edges, so "straight into the bounds" silently laps the
//    torus while the worm keeps eating (the worm#206 setup bug);
//  - the stuck guard's escape steering owns the heading instead of the
//    override — its wedge clocks mature only because the drive never reaches
//    bounds, so the hijack and the WRAP setup are the same defect seen twice.
//
// `wallsLethal` is `walls !== "WRAP"`: WRAP wraps at the edges (never
// lethal); SOLID/other clamp the raw step so the bounds check kills.

export function attributeDeathLaneFailure({ died, overrideInstalled, wallsLethal, guardEscapeCount }) {
  if (died) return null;
  if (!overrideInstalled) {
    return "pilot override never took hold (the seam did not install the always-straight policy)";
  }
  if (!wallsLethal) {
    return "override held straight but the arena walls are WRAP (non-lethal) — the straight drive cannot reach lethal bounds; pin walls=SOLID";
  }
  if ((guardEscapeCount || 0) > 0) {
    return `override installed on lethal bounds but the stuck guard forced ${guardEscapeCount} escape steer(s) during the drive — the guard owns the heading, not the override`;
  }
  return "override installed on lethal bounds with no guard escapes, yet no death — the straight drive did not reach the bounds (unexpected)";
}

// Count stuck-guard escape episodes (false→true edges) across a sampled
// timeline. The 250 ms sampler can miss a single-tick escape that starts and
// ends between samples; that is acceptable — the count is attribution
// evidence, not the pass/fail signal (the score reset is).
export function countEscapeTransitions(timeline) {
  if (!Array.isArray(timeline)) return 0;
  let n = 0;
  let prev = false;
  for (const s of timeline) {
    const esc = !!(s && s.escaping);
    if (esc && !prev) n++;
    prev = esc;
  }
  return n;
}

// ---- Drift (first visit vs last visit, equivalent shots) --------------------------

/**
 * Drift comparison between two equivalent windows of the same theme (first
 * vs last visit — same theme, mode, weather, seed, and a fresh seeded planner
 * per segment, so the shot sequences match).
 *
 * HARD: structural growth (census objects/meshes/instanced/points/lines/
 *       sprites/geometries/textures) must stay within the leak bounds — the
 *       same bounds B2 established for theme revisits.
 * WARNINGS (reported, explained in the PR, never fatal on their own): the
 *       DIRECTIONAL relative band flags GROWTH beyond maxRelGrow in pacing
 *       p95, work p95, cruise-speed p95 and chunksGenerated — the "explain any
 *       growth" numbers. Benign decreases (a calmer shot phase, a warm chunk
 *       cache) are recorded as evidence but never warned: the breakage a real
 *       decrease could signal is caught HARD by the owner-trace, S3
 *       pixel-stationary and median-pacing stuck contracts.
 *
 * @param {object} first  window A stats
 * @param {object} last   window B stats
 * @param {object} opts { bounds, maxRelGrow }
 */
export function checkDriftWindows(first, last, opts = {}) {
  const bounds = opts.bounds || {};
  const maxRelGrow = opts.maxRelGrow != null ? opts.maxRelGrow : 0.25;
  const violations = [];
  const warnings = [];
  const growth = {};

  const fa = first && first.census ? first.census : null;
  const la = last && last.census ? last.census : null;
  const leak = checkLeakGrowth(fa, la, bounds, "drift-census");
  Object.assign(growth, leak.growth);
  if (!leak.ok) violations.push(...leak.violations.map((v) => `drift: ${v}`));

  const relGrow = (aKey, bKey, label) => {
    const a = aKey, b = bKey;
    // Unavailable on BOTH sides (arena has no chunk stream) → not comparable
    // by nature, silently skipped; one-sided data is a measurement gap → warn.
    if ((a == null || !Number.isFinite(a)) && (b == null || !Number.isFinite(b))) return;
    if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0) {
      warnings.push(`drift: ${label} not comparable (first=${a} last=${b})`);
      return;
    }
    const g = (b - a) / a;
    growth[label] = g;
    // DIRECTIONAL band: only GROWTH beyond maxRelGrow is a drift warning. The
    // issue asks to "explain any growth" — a benign DECREASE (a calmer shot
    // phase, a warm chunk cache) is not drift, and the breakage modes a decrease
    // could signal (camera stuck → chunks/speed → 0, frames stalled) are already
    // caught HARD by the owner-trace, S3 pixel-stationary and median-pacing
    // stuck contracts. The growth value is still recorded for every metric
    // (evidence in the manifest); only the warning is directional.
    if (g > maxRelGrow) {
      warnings.push(`drift: ${label} grew ${(g * 100).toFixed(1)}% (first ${round3(a)} → last ${round3(b)}, band +${(maxRelGrow * 100).toFixed(0)}%)`);
    }
  };
  relGrow(first && first.pacingP95, last && last.pacingP95, "pacingP95");
  relGrow(first && first.workP95, last && last.workP95, "workP95");
  relGrow(first && first.speedP95, last && last.speedP95, "speedP95");
  relGrow(first && first.chunksGenerated, last && last.chunksGenerated, "chunksGenerated");

  return { ok: violations.length === 0, growth, violations, warnings, maxRelGrow };
}

// ---- First-failure record (defect filing support) ---------------------------------

/**
 * The first failing seed/time + artifacts for a run (issue: "file focused
 * defects with the first failing seed/time and artifacts"). Failures arrive
 * in run order; the first one is the record.
 * @param {Array<{at: string, seed?: number, theme?: string, mode?: string, contract: string, message: string, artifacts?: string[]}>} failures
 */
export function firstFailureRecord(failures) {
  const list = (failures || []).filter(Boolean);
  if (!list.length) return null;
  const f = list[0];
  return {
    at: f.at, seed: f.seed != null ? f.seed : null, theme: f.theme || null,
    mode: f.mode || null, contract: f.contract || null, message: f.message,
    artifacts: f.artifacts || [],
  };
}

// ---- Markdown summary ------------------------------------------------------------

/**
 * Human-readable run summary (the "raw summary" deliverable). Pure string
 * building — no fs.
 */
export function formatSoakSummaryMd(summary) {
  const lines = [];
  lines.push(`# worm#156 Observe soak — ${summary.gitCommit ? summary.gitCommit.slice(0, 7) : "unknown commit"}`);
  lines.push("");
  lines.push(`- generated: ${summary.generatedAt}`);
  lines.push(`- mode: ${summary.mode}${summary.mode === "smoke" ? " (fast smoke)" : " (scheduled/manual soak)"}`);
  lines.push(`- runner: ${summary.runner}`);
  lines.push(`- gpu: ${summary.gpu}`);
  lines.push(`- duration: ${summary.durationMs != null ? (summary.durationMs / 60000).toFixed(1) : "?"} min budget · ${summary.segments ? summary.segments.length : "?"} segments (${summary.cycles} cycles)`);
  lines.push(`- viewport: ${summary.viewport ? `${summary.viewport.width}×${summary.viewport.height}@${summary.deviceScaleFactor}` : "?"} · world seed ${summary.worldSeed} · RNG seed 0x${(summary.randomSeed || 0).toString(16)}`);
  lines.push(`- emulated vs hardware: ${summary.emulationNote}`);
  lines.push("");
  lines.push("| segment | theme | mode | cycle | frames | pacing p50/p95 ms | work p95 ms | speed p95 u/s | deaths | black | stuck | errors |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const s of summary.segmentRows || []) {
    lines.push(`| ${s.name} | ${s.theme} | ${s.mode} | ${s.cycle} | ${s.frames} | ${fmt(s.pacingP50)}/${fmt(s.pacingP95)} | ${fmt(s.workP95)} | ${fmt(s.speedP95)} | ${s.deaths} | ${s.black} | ${s.stuck} | ${s.errors} |`);
  }
  lines.push("");
  if (summary.drift && summary.drift.length) {
    lines.push("## Drift — first visit vs last visit (equivalent shots)");
    lines.push("");
    lines.push("| theme | pacing p95 first→last | speed p95 first→last | census growth | verdict |");
    lines.push("|---|---|---|---|---|");
    for (const d of summary.drift) {
      lines.push(`| ${d.theme} | ${fmt(d.firstPacingP95)}→${fmt(d.lastPacingP95)} ms | ${fmt(d.firstSpeedP95)}→${fmt(d.lastSpeedP95)} u/s | ${d.censusGrowth} | ${d.ok ? "within bounds" : "VIOLATION"} |`);
    }
    lines.push("");
  }
  if (summary.webglLoss) {
    const w = summary.webglLoss;
    lines.push(`## WebGL loss — ${w.supported ? w.result : `NOT EXERCISED (${w.reason})`} [${w.method}]`);
    lines.push("");
  }
  if (summary.warnings && summary.warnings.length) {
    lines.push("## Warnings (limit-establishing, reported not blocking)");
    for (const w of summary.warnings) lines.push(`- ${w}`);
    lines.push("");
  }
  if (summary.failures && summary.failures.length) {
    lines.push("## Contract failures (hard)");
    for (const f of summary.failures) lines.push(`- ${f}`);
    lines.push("");
    if (summary.firstFailure) {
      lines.push(`First failure: ${summary.firstFailure.at} · seed ${summary.firstFailure.seed} · ${summary.firstFailure.contract}: ${summary.firstFailure.message}`);
      lines.push("");
    }
  }
  return lines.join("\n");
}

function round3(v) { return Math.round(v * 1000) / 1000; }
function fmt(v) { return typeof v === "number" && Number.isFinite(v) ? String(round3(v)) : "n/a"; }