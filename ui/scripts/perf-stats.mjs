// worm#129 (B2) — pure statistics + contract-check logic for the perf
// baseline harness (scripts/perf-baseline.mjs).
//
// Deliberately dependency-free (no DOM, no browser, no fs) so every limit
// decision is unit-testable under `node --test` (ui/test/perf-stats.test.mjs)
// exactly like the B1 PNG codec (visual-png.mjs). The harness imports these
// functions; nothing here may reach into the product or the browser.
//
// Conventions:
// - All frame-time values are milliseconds; all rates are frames/second.
// - "p95" uses linear interpolation between closest ranks (the standard
//   per-document percentile definition), never a nearest-rank guess.
// - Empty inputs are NOT silently zeroed: median/percentile/mean return null
//   and callers must handle the "no samples" case honestly (the harness
//   records it as a contract failure, never as 0 ms).

/** Sorted copy of numeric input (non-finite values are dropped, counted). */
function sanitize(values) {
  const out = [];
  let dropped = 0;
  for (const v of values || []) {
    if (typeof v === "number" && Number.isFinite(v)) out.push(v);
    else dropped++;
  }
  out.sort((a, b) => a - b);
  return { sorted: out, dropped };
}

/** Median of numeric values (even n → mean of the two middle). null if empty. */
export function median(values) {
  const { sorted } = sanitize(values);
  const n = sorted.length;
  if (!n) return null;
  const mid = n >> 1;
  return n % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Mean of numeric values. null if empty. */
export function mean(values) {
  const { sorted } = sanitize(values);
  if (!sorted.length) return null;
  let s = 0;
  for (const v of sorted) s += v;
  return s / sorted.length;
}

/**
 * Percentile with linear interpolation (p in [0, 100]).
 * p95 of [1..100] is 95.05; of a single value it is that value. null if empty.
 */
export function percentile(values, p) {
  const { sorted } = sanitize(values);
  const n = sorted.length;
  if (!n) return null;
  if (p <= 0) return sorted[0];
  if (p >= 100) return sorted[n - 1];
  const rank = ((p / 100) * (n - 1));
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
}

/** Min/max/spread of numeric values (spread = max − min). null-safe on empty. */
export function rangeStats(values) {
  const { sorted } = sanitize(values);
  if (!sorted.length) return { min: null, max: null, spread: null };
  return { min: sorted[0], max: sorted[sorted.length - 1], spread: sorted[sorted.length - 1] - sorted[0] };
}

/**
 * Summarize a per-frame millisecond series into the harness's standard shape:
 * { n, dropped, min, max, mean, median, p95, spread }.
 * `dropped` counts non-finite samples so silent data loss is visible.
 */
export function summarizeFrameMs(values) {
  const { sorted, dropped } = sanitize(values);
  const n = sorted.length;
  if (!n) {
    return { n: 0, dropped, min: null, max: null, mean: null, median: null, p95: null, spread: null };
  }
  const r = rangeStats(sorted);
  return {
    n, dropped,
    min: r.min, max: r.max, spread: r.spread,
    mean: mean(sorted),
    median: median(sorted),
    p95: percentile(sorted, 95),
  };
}

/**
 * Relative warning band from cross-trial variance (issue #129 scope 3).
 *
 * center = median of the per-trial medians (robust to one noisy trial)
 * mad    = median of |trial median − center| (robust dispersion — a single
 *          outlier cannot widen the band the way max−min would, so an
 *          unstable trial is actually catchable with only three trials)
 * factor = max(floorFactor, 1 + k * mad/center)
 * warnAbove = center * factor
 *
 * A trial median above warnAbove is UNSTABLE relative to its own variance —
 * that is a warning (the band establishes the limit), not a hard failure.
 * mad is 0 when the trials agree (or a single trial ran): the floor factor
 * then applies, so the band is always defined and still tight.
 */
export function deriveWarningBand(trialMedians, opts = {}) {
  const floorFactor = opts.floorFactor != null ? opts.floorFactor : 1.25;
  const k = opts.k != null ? opts.k : 2;
  const medians = (trialMedians || []).filter((v) => typeof v === "number" && Number.isFinite(v));
  if (!medians.length) return { center: null, mad: null, relMad: null, factor: null, warnAbove: null, trials: 0 };
  const center = median(medians);
  const deviations = medians.map((m) => Math.abs(m - center));
  const mad = median(deviations);
  const relMad = center > 0 ? mad / center : 0;
  const factor = Math.max(floorFactor, 1 + k * relMad);
  return { center, mad, relMad, factor, warnAbove: center * factor, trials: medians.length };
}

/**
 * Hard frame-budget check: p95 must stay at or under the absolute ceiling.
 * The ceilings are runner-pinned SwiftShader sanity limits documented in
 * perf-baseline.mjs (derived from the measured baseline × a safety factor —
 * they catch regressions/perturbations, they are not portable GPU truth).
 * A missing p95 (no samples) is a violation, never a pass.
 */
export function checkFrameBudget(p95, ceiling, label) {
  if (typeof p95 !== "number" || !Number.isFinite(p95)) {
    return { ok: false, label, p95: null, ceiling, reason: "no finite p95 samples" };
  }
  return { ok: p95 <= ceiling, label, p95, ceiling, reason: p95 > ceiling ? `p95 ${round3(p95)} ms > ceiling ${ceiling} ms` : null };
}

/**
 * Theme-switch leak check: structural growth between same-theme samples.
 * `first`/`last` are census/info snapshots ({objects, meshes, geometries,
 * textures, ...}); `bounds` maps required key → max allowed |growth|. Missing
 * or non-finite counters fail closed (reported unavailable, never guessed). Growth
 * beyond bound in EITHER direction fails — a same-theme revisit that loses
 * objects is as anomalous as one that retains them.
 */
export function checkLeakGrowth(first, last, bounds, label) {
  const violations = [];
  const growth = {};
  for (const [key, bound] of Object.entries(bounds || {})) {
    const a = first ? first[key] : null;
    const b = last ? last[key] : null;
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
      growth[key] = null;
      violations.push(`${key} unavailable or non-finite across same-theme revisit`);
      continue;
    }
    const g = b - a;
    growth[key] = g;
    if (Math.abs(g) > bound) {
      violations.push(`${key} grew ${g} across same-theme revisit (bound ±${bound})`);
    }
  }
  return { ok: violations.length === 0, label, growth, violations };
}

/**
 * Chunk-stream bound check (roam scenarios): the LRU window must stay
 * bounded no matter how far the worm roams, and a long enough roam must
 * actually churn (evicted > 0 proves the eviction path ran).
 */
export function checkChunkBounds(chunkStats, opts = {}) {
  const maxLoaded = opts.maxLoaded != null ? opts.maxLoaded : 130;
  const requireEviction = opts.requireEviction !== false;
  const violations = [];
  const loaded = chunkStats ? chunkStats.loaded : null;
  const evicted = chunkStats ? chunkStats.evicted : null;
  if (typeof loaded !== "number") violations.push("chunk loaded count unavailable");
  else if (loaded > maxLoaded) violations.push(`loaded ${loaded} > bound ${maxLoaded} — eviction not bounding the window`);
  if (requireEviction) {
    if (typeof evicted !== "number") violations.push("chunk evicted count unavailable");
    else if (evicted <= 0) violations.push(`evicted ${evicted} — roam never crossed a chunk boundary (churn contract)`);
  }
  return { ok: violations.length === 0, loaded, evicted, maxLoaded, violations };
}

/**
 * Fixed-step determinism contract: the same pinned scenario pumped three
 * times must produce identical integer counters (generated/evicted chunks,
 * sim ticks). This is what separates fixed-step CORRECTNESS from real-rAF
 * timing variance — any difference means the "deterministic" lane leaked
 * wall-clock or unseeded randomness into the pump.
 */
export function checkTrialEquality(valuesPerTrial, label) {
  const vals = valuesPerTrial || [];
  if (vals.length < 2) return { ok: true, label, values: vals, violations: [] };
  const first = JSON.stringify(vals[0]);
  const violations = [];
  for (let i = 1; i < vals.length; i++) {
    const v = JSON.stringify(vals[i]);
    if (v !== first) violations.push(`trial ${i} differs from trial 0: ${v} vs ${first}`);
  }
  return { ok: violations.length === 0, label, values: vals, violations };
}

/**
 * Loop-parity rate drift: |last − first| / first must stay within maxRelDrift.
 * Catches accumulating profiler overhead (rate decaying as the session runs).
 * Non-finite or zero denominators are violations, not passes.
 */
export function checkLoopParity(rateFirst, rateLast, maxRelDrift, label) {
  if (typeof rateFirst !== "number" || typeof rateLast !== "number"
      || !Number.isFinite(rateFirst) || !Number.isFinite(rateLast) || rateFirst <= 0) {
    return { ok: false, label, rateFirst, rateLast, drift: null, reason: "non-finite or non-positive rate" };
  }
  const drift = Math.abs(rateLast - rateFirst) / rateFirst;
  return { ok: drift <= maxRelDrift, label, rateFirst, rateLast, drift, reason: drift > maxRelDrift ? `rate drift ${(drift * 100).toFixed(1)}% > ${(maxRelDrift * 100).toFixed(0)}%` : null };
}

/**
 * Recorder-vs-control count parity: two frame counts over the same pinned
 * window (full recorder vs counter-only wrapper) must agree within
 * maxRelDiff — otherwise the recorder itself is costing frames.
 */
export function checkCountParity(countA, countB, maxRelDiff, label) {
  if (typeof countA !== "number" || typeof countB !== "number"
      || !Number.isFinite(countA) || !Number.isFinite(countB) || countB <= 0) {
    return { ok: false, label, countA, countB, relDiff: null, reason: "non-finite or non-positive count" };
  }
  const relDiff = Math.abs(countA - countB) / countB;
  return { ok: relDiff <= maxRelDiff, label, countA, countB, relDiff, reason: relDiff > maxRelDiff ? `count diff ${(relDiff * 100).toFixed(1)}% > ${(maxRelDiff * 100).toFixed(0)}%` : null };
}

function round3(v) { return Math.round(v * 1000) / 1000; }

/**
 * Aggregate per-trial scenario results into the summary row:
 *   - frameMs bands: median-of-medians + p95-of-p95s + per-trial detail
 *   - warning band from deriveWarningBand on the trial medians
 *   - any trial median above the band → warnings[] entry
 * Returns a plain JSON-serializable object.
 */
export function aggregateScenario(name, trials, opts = {}) {
  // trials: [{ frameMsSummary, chunkStats, ... }] — one entry per trial run.
  const medians = trials.map((t) => (t.frameMsSummary ? t.frameMsSummary.median : null)).filter((v) => typeof v === "number");
  const p95s = trials.map((t) => (t.frameMsSummary ? t.frameMsSummary.p95 : null)).filter((v) => typeof v === "number");
  const band = deriveWarningBand(medians, opts.band);
  const warnings = [];
  trials.forEach((t, i) => {
    const m = t.frameMsSummary ? t.frameMsSummary.median : null;
    if (typeof m === "number" && typeof band.warnAbove === "number" && m > band.warnAbove) {
      warnings.push(`trial ${i} median ${round3(m)} ms above band warnAbove ${round3(band.warnAbove)} ms`);
    }
  });
  return {
    name,
    trials: trials.length,
    frameMs: {
      medianOfMedians: median(medians),
      p95OfP95s: p95s.length ? Math.max(...p95s) : null,
      perTrialMedians: medians,
      perTrialP95s: p95s,
    },
    band,
    warnings,
  };
}

/**
 * Build the human-readable markdown summary (the "per-scenario summary"
 * deliverable). Pure string building — no fs.
 */
export function formatSummaryMd(summary) {
  const lines = [];
  lines.push(`# worm#129 perf baseline — ${summary.gitCommit ? summary.gitCommit.slice(0, 7) : "unknown commit"}`);
  lines.push("");
  lines.push(`- generated: ${summary.generatedAt}`);
  lines.push(`- runner: ${summary.runner}`);
  lines.push(`- gpu: ${summary.gpu}`);
  lines.push(`- trials: ${summary.trials} (same runner, same resolution ${summary.viewport.width}×${summary.viewport.height}@${summary.deviceScaleFactor})`);
  lines.push("");
  lines.push("| scenario | trials | median ms (med-of-med) | p95 ms (worst) | band warnAbove | warnings |");
  lines.push("|---|---|---|---|---|---|");
  for (const s of summary.scenarios) {
    const f = s.frameMs || {};
    lines.push(`| ${s.name} | ${s.trials} | ${fmtMs(f.medianOfMedians)} | ${fmtMs(f.p95OfP95s)} | ${fmtMs(s.band ? s.band.warnAbove : null)} | ${s.warnings && s.warnings.length ? s.warnings.length : 0} |`);
  }
  lines.push("");
  if (summary.warnings && summary.warnings.length) {
    lines.push("## Warnings (non-blocking — relative bands and worm#369 host-drift classifications)");
    for (const w of summary.warnings) lines.push(`- ${w}`);
    lines.push("");
  }
  if (summary.failures && summary.failures.length) {
    lines.push("## Contract failures (hard)");
    for (const w of summary.failures) lines.push(`- ${w}`);
    lines.push("");
  }
  return lines.join("\n");
}

function fmtMs(v) {
  return typeof v === "number" && Number.isFinite(v) ? `${round3(v)}` : "n/a";
}