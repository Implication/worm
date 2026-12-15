// Arctic day/night cycle (issue #254 follow-up). Shared by the renderer (sky +
// directional light grading) and the arctic life rig (sun/moon discs + stars)
// so both read the exact same clock. A full polar day takes 3 minutes.

export const ARCTIC_DAY_CYCLE = 180000;
let origin = null;
let phaseOverride = null;

function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
function smoothstep(a, b, x) {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/** Pure palette/run-light derivation for a normalized 0..1 cycle phase. */
export function arcticDayLook(phase, out) {
  const p = ((phase % 1) + 1) % 1;
  const sunEl = Math.sin(p * Math.PI * 2); // 0 sunrise, .25 noon, .5 sunset, .75 midnight
  const day = smoothstep(-0.10, 0.40, sunEl);
  const night = 1 - day;
  // Warm band hugging the horizon at low sun angles.
  const twilight = clamp01(1 - Math.abs(sunEl) / 0.55);
  const dawn = p < 0.5; // sunrise side vs sunset side
  const o = out || {};
  o.phase = p;
  o.sunEl = sunEl;
  o.day = day;
  o.night = night;
  o.twilight = twilight;
  // Colours are hex strings so the renderer can feed them straight into
  // THREE.Color and the HUD/debug surface without allocating look-up tables.
  o.sunColor = sunEl < 0.28 ? (dawn ? "#ffd2a1" : "#ffb37a") : day > 0.88 ? "#fff7e8" : "#ffe6c0";
  o.ambColor = sunEl < 0.28 ? (dawn ? "#9a9fca" : "#7c8fc4") : day > 0.7 ? "#bcd8ec" : "#a7b8dc";
  o.fillColor = sunEl < 0.28 ? (dawn ? "#7dd3fc" : "#6d7fd8") : "#38bdf8";
  o.nightBg = "#07162a";
  o.duskBg = dawn ? "#f6c39a" : "#f09a6c";
  o.sunGlow = sunEl < 0.28 ? (dawn ? "#ffb066" : "#ff9d5c") : "#fff3c4";
  o.moonGlow = "#dbeafe";
  o.dayMul = 0.18 + 0.82 * day;
  o.sunMul = 0.14 + 0.86 * day;
  o.fillMul = 0.26 + 0.74 * day;
  o.starAlpha = clamp01((night - 0.35) / 0.65);
  return o;
}

/** Current cycle state; first call anchors the clock at a sunlit morning. */
export function arcticDayNow(ts, out) {
  if (origin === null) origin = ts - 0.20 * ARCTIC_DAY_CYCLE;
  const phase = phaseOverride != null
    ? phaseOverride
    : (((ts - origin) / ARCTIC_DAY_CYCLE) % 1 + 1) % 1;
  return arcticDayLook(phase, out);
}

/** Re-anchor the clock (theme re-entry) so each visit opens in daylight. */
export function resetArcticDay(ts) {
  origin = ts - 0.20 * ARCTIC_DAY_CYCLE;
}

/** Debug/screenshot hook: hold a phase, or clear the hold with null. */
export function setArcticDayPhase(phase) {
  phaseOverride = phase == null ? null : ((phase % 1) + 1) % 1;
}
