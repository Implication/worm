// Pure contract and statistics helpers for the Observe soak harness (observe-soak.mjs).
// Kept dependency-free so every gate is unit-testable under `node --test`.

import { percentile, mean, summarizeFrameMs, checkLeakGrowth } from "./perf-stats.mjs";

export { summarizeFrameMs };

export function buildSegmentSchedule(opts) {
  const cycles = Math.max(1, Math.floor(opts.cycles ?? 2));
  const themes = opts.themes && opts.themes.length ? opts.themes : ["CYBER", "GARDEN", "VOLCANO"];
  const modes = opts.modes || {};
  const weathers = opts.weathers || {};
  const perCycle = themes.length;
  const count = cycles * perCycle;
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
        isDeathLane: mode === "arena",
      });
    }
  }
  return { segments, totalMs: perSegmentMs * count, cycles };
}

export const PIXEL_DEFAULTS = Object.freeze({
  blankMinUniqueColors: 8,
  uniformTopColorFraction: 0.995,
  stationaryPct: 0.02,
  runLength: 3,
});

const MOVING_PHASES = new Set(["arc", "follow"]);

export function classifyPixelSample(sample, opts = {}) {
  const d = { ...PIXEL_DEFAULTS, ...opts };
  const reasons = [];
  const s = sample || {};
  const black = typeof s.uniqueColors === "number" && s.uniqueColors < d.blankMinUniqueColors;
  if (black) reasons.push(`blank/black canvas: ${s.uniqueColors} unique colors < ${d.blankMinUniqueColors}`);
  const uniform = typeof s.topColorFraction === "number" && s.topColorFraction > d.uniformTopColorFraction;
  if (uniform) reasons.push(`near-uniform canvas: top color covers ${(s.topColorFraction * 100).toFixed(2)}% of pixels`);
  const diffable = typeof s.differingPct === "number";
  const frozenExact = diffable && s.differingPct === 0;
  const stationary = diffable && !frozenExact && s.differingPct < d.stationaryPct
    && MOVING_PHASES.has(String(s.phase || ""));
  return { black, uniform, frozenExact, stationary, ok: !black && !uniform, reasons };
}

// Detect runs of exact-zero freezes (any phase) or near-zero change during arc/follow.
// Near-zero hold/fallback samples are intentional quiet holds, not defects.
export function detectSuspiciousRuns(samples, opts = {}) {
  const d = { ...PIXEL_DEFAULTS, ...opts };
  const frozenRuns = [];
  const motionStuckRuns = [];
  let quietHoldSamples = 0;
  let frozenRun = null;
  let motionRun = null;
  const closeRun = (run, endT) => {
    if (run && run.length >= d.runLength) {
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
      // Break runs across emulated-background hidden windows.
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
    frozenRuns,
    motionStuckRuns,
    quietHoldSamples,
    ok: frozenRuns.length === 0 && motionStuckRuns.length === 0,
  };
}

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

export function checkSpeedCeiling(series, ceiling, label) {
  const sum = summarizeSpeed(series);
  if (sum.n === 0) return { ok: false, label, reason: "no finite speed samples", ...sum };
  if (!(sum.p95 <= ceiling)) {
    return { ok: false, label, p95: sum.p95, ceiling, reason: `speed p95 ${round3(sum.p95)} u/s > ceiling ${ceiling} u/s`, ...sum };
  }
  return { ok: true, label, ...sum, reason: null };
}

// Requires `runLength` consecutive samples over `ceiling` so single-interval
// resize/reframe transients don't trip the runaway gate.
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

export function checkNoSnapback(series, ceiling, label) {
  const sum = summarizeSpeed(series);
  if (sum.n === 0) return { ok: false, label, reason: "no finite speed samples", ...sum };
  if (!(sum.max <= ceiling)) {
    return { ok: false, label, max: sum.max, ceiling, reason: `max speed ${round3(sum.max)} u/s > snap-back ceiling ${ceiling} u/s`, ...sum };
  }
  return { ok: true, label, ...sum, reason: null };
}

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

// Attribute why an always-straight death-lane drive failed to die.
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

// Compare first vs last visit of a theme: hard leak bounds on census, directional
// growth warnings on pacing/work/speed/chunks (decreases are recorded, not warned).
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
    if ((a == null || !Number.isFinite(a)) && (b == null || !Number.isFinite(b))) return;
    if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0) {
      warnings.push(`drift: ${label} not comparable (first=${a} last=${b})`);
      return;
    }
    const g = (b - a) / a;
    growth[label] = g;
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