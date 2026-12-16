// Weather-reactive ambient noise beds. Pure data + target shaping so the
// browser rig and node tests share one source of truth.
export const AMBIENT_BEDS = {
  // GARDEN: soft lofi rain/wind bed (pink noise -> warm low-pass -> gentle gain)
  GARDEN: {
    noise: "pink",
    filter: { type: "lowpass", frequency: 620, rolloff: -12 },
    base: { gain: 0.018, cutoff: 420 },
    weather: {
      RAIN: { gain: 0.048, cutoff: 620 },
      STORM: { gain: 0.048, cutoff: 820 },
      WETFOG: { gain: 0.048, cutoff: 620 },
    },
  },
  // ARCTIC: airy high-altitude breeze — deeper in a SNOWSTORM, crisp and
  // quiet in CLEAR/AURORA.
  ARCTIC: {
    noise: "pink",
    filter: { type: "lowpass", frequency: 1180, rolloff: -12 },
    base: { gain: 0.018, cutoff: 1180 },
    weather: {
      CLEAR: { gain: 0.012, cutoff: 1450 },
      AURORA: { gain: 0.012, cutoff: 1450 },
      SNOW: { gain: 0.024, cutoff: 1020 },
      SNOWSTORM: { gain: 0.036, cutoff: 780 },
      FOG: { gain: 0.022, cutoff: 880 },
      METEORS: { gain: 0.018, cutoff: 1250 },
    },
  },
};

/**
 * @param {string} themeKey
 * @returns {{ noise: string, filter: Record<string, any>, base: { gain: number, cutoff: number }, weather: Record<string, { gain: number, cutoff: number }> } | null}
 */
export function ambientBedConfig(themeKey) {
  return AMBIENT_BEDS[themeKey] || null;
}

/**
 * Resolve the target gain and low-pass cutoff for one theme/weather frame.
 * Inactive rigs (sfx off, dream override, master at 0) ramp to silence.
 * @param {string} themeKey
 * @param {string} weather
 * @param {boolean} active
 * @param {number} masterVol
 * @returns {{ gain: number, cutoff: number } | null}
 */
export function ambientTarget(themeKey, weather, active, masterVol) {
  const bed = AMBIENT_BEDS[themeKey];
  if (!bed) return null;
  const shape = bed.weather[weather] || bed.base;
  const vol = Math.max(0, Math.min(1, Number(masterVol) || 0));
  return { gain: active ? shape.gain * vol : 0, cutoff: shape.cutoff };
}
