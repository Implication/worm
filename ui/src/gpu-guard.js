// GPU guardrails: frame pacing, DPR/shadow-map budgets, and hidden-tab gating.
//
// Keeps high-refresh (120–240 Hz) and high-DPI (2×/4K) laptops from burning
// the iGPU on a grid-stepped voxel diorama while preserving full visual fidelity
// and query-param escape hatches for benchmarking or tuning:
//   ?fps=60       — render cap (default 60; 0 or "uncapped" disables cap; 15..240)
//   ?dpr=1.5      — devicePixelRatio cap (default 1.5; clamped 0.5..2)
//   ?shadows=1024 — shadow map resolution (default 1024; 0 disables; 512..2048)
//   ?gpu=low      — WebGL powerPreference: "low" (default), "default", or "high"
//   ?bg=1         — keep rendering when document.hidden is true (default skips)

export const DEFAULT_FPS_CAP = 60;
export const DEFAULT_DPR_CAP = 1.5;
export const DEFAULT_SHADOW_MAP_SIZE = 1024;
const JITTER_SLACK_MS = 0.5;

/**
 * @typedef {"low-power" | "default" | "high-performance"} PowerPref
 * @typedef {{
 *   fpsCap: number,
 *   dprCap: number,
 *   pixelRatio: number,
 *   shadowMapSize: number,
 *   powerPreference: PowerPref,
 *   pauseWhenHidden: boolean,
 * }} GpuBudget
 */

/**
 * Parse a query string and devicePixelRatio into bounded GPU guardrails.
 * Pure and DOM-free so unit tests can exercise every override directly.
 *
 * @param {string} [search]
 * @param {number} [rawDpr]
 * @returns {GpuBudget}
 */
export function resolveGpuBudget(search, rawDpr) {
  const qs = search !== undefined
    ? search
    : (typeof location !== "undefined" ? location.search : "");
  const q = new URLSearchParams(qs);

  // Frame-rate cap: default 60; 0 or "uncapped" disables; otherwise 15..240.
  let fpsCap = DEFAULT_FPS_CAP;
  const fpsRaw = (q.get("fps") || "").trim().toLowerCase();
  if (fpsRaw === "0" || fpsRaw === "uncapped" || fpsRaw === "off") {
    fpsCap = 0;
  } else if (fpsRaw !== "") {
    const n = Number(fpsRaw);
    if (Number.isFinite(n) && n > 0) {
      fpsCap = Math.max(15, Math.min(240, Math.round(n)));
    }
  }

  // DPR cap: default 1.5 (cuts fill rate ~44% on 2× Retina/4K panels).
  let dprCap = DEFAULT_DPR_CAP;
  const dprRaw = (q.get("dpr") || "").trim();
  if (dprRaw !== "") {
    const n = Number(dprRaw);
    if (Number.isFinite(n) && n > 0) {
      dprCap = Math.max(0.5, Math.min(2, n));
    }
  }
  const baseDpr = typeof rawDpr === "number" && Number.isFinite(rawDpr) && rawDpr > 0
    ? rawDpr
    : (typeof window !== "undefined" && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1);
  const pixelRatio = Math.min(baseDpr, dprCap);

  // Shadow map resolution: default 1024 (75% fewer texels than 2048); 0 disables.
  let shadowMapSize = DEFAULT_SHADOW_MAP_SIZE;
  const shRaw = (q.get("shadows") || "").trim().toLowerCase();
  if (shRaw === "0" || shRaw === "off" || shRaw === "false") {
    shadowMapSize = 0;
  } else if (shRaw !== "") {
    const n = Number(shRaw);
    if (Number.isFinite(n) && n > 0) {
      const clamped = Math.max(512, Math.min(2048, n));
      // Snap to nearest power of two (512, 1024, 2048).
      const pow = Math.round(Math.log2(clamped));
      shadowMapSize = Math.max(512, Math.min(2048, 1 << pow));
    }
  }

  // WebGL powerPreference: default "low-power" so hybrid laptops stay quiet.
  /** @type {PowerPref} */
  let powerPreference = "low-power";
  const gpuRaw = (q.get("gpu") || "").trim().toLowerCase();
  if (gpuRaw === "high" || gpuRaw === "high-performance") {
    powerPreference = "high-performance";
  } else if (gpuRaw === "default") {
    powerPreference = "default";
  }

  const bgRaw = (q.get("bg") || "").trim().toLowerCase();
  const pauseWhenHidden = !(bgRaw === "1" || bgRaw === "true");

  return {
    fpsCap,
    dprCap,
    pixelRatio,
    shadowMapSize,
    powerPreference,
    pauseWhenHidden,
  };
}

/**
 * Pure frame pacer for requestAnimationFrame loops.
 * Skips redundant renders on 120–240 Hz displays and while the tab is hidden,
 * while tolerating sub-millisecond rAF jitter so 60 Hz panels never drop to 30.
 *
 * @param {{ fpsCap?: number, pauseWhenHidden?: boolean }} [opts]
 */
export function createFramePacer(opts) {
  const fpsCap = opts && typeof opts.fpsCap === "number" ? opts.fpsCap : DEFAULT_FPS_CAP;
  const pauseWhenHidden = opts && opts.pauseWhenHidden !== undefined ? !!opts.pauseWhenHidden : true;
  const minIntervalMs = fpsCap > 0 ? 1000 / fpsCap : 0;

  /** @type {number | null} */
  let lastRenderTs = null;
  let rendered = 0;
  let skipped = 0;
  let hiddenSkipped = 0;

  /**
   * Decide whether this rAF tick should submit a GPU frame.
   * Returns `{ render: boolean, dt: number }` where `dt` is seconds since the
   * previous rendered frame (clamped to 0.1 s).
   *
   * @param {number} ts DOMHighResTimeStamp in ms
   * @param {boolean} [hidden] document.hidden
   */
  function tick(ts, hidden) {
    if (pauseWhenHidden && hidden) {
      hiddenSkipped++;
      return { render: false, dt: 0 };
    }
    if (lastRenderTs === null || ts < lastRenderTs) {
      lastRenderTs = ts;
      rendered++;
      return { render: true, dt: 1 / 60 };
    }
    const elapsed = ts - lastRenderTs;
    if (minIntervalMs > 0 && elapsed < minIntervalMs - JITTER_SLACK_MS) {
      skipped++;
      return { render: false, dt: 0 };
    }
    const dt = Math.min(0.1, elapsed / 1000);
    lastRenderTs = ts;
    rendered++;
    return { render: true, dt };
  }

  function reset() {
    lastRenderTs = null;
  }

  function debug() {
    return { fpsCap, pauseWhenHidden, rendered, skipped, hiddenSkipped };
  }

  return { tick, reset, debug };
}
