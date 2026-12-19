// worm#203: per-theme Observe framing profiles — pure data + lookup, no DOM,

/**
 * CYBER Observe framing profile (worm#203). All values are planner-space:
 * angles in radians, distances in world units.
 *
 * - `elMin: 0.45` (~25.8°) — sightline floor. At the planner's distMin (9)
 *   the camera sits at least sin(0.45)·9 ≈ 3.9 units above its target: above
 *   the sandbox low-rise band (≤2.6) and the slab mid-band, so commanded
 *   framing never sinks into the street-canyon gap between tower faces.
 *   Strictly above the renderer's shared orbit floor (CAM_EL_MIN = 0.32) and
 *   below its ceiling (CAM_EL_MAX = 1.25) — the user band is unchanged.
 * - `defaultEl: 48°` — the fallback / reduced-motion / opening wide (no
 *   feedback pose) looks DOWN over the mid-rise band instead of through it.
 * - `wideDist: 38` — the establishing wide pulls back past the near tower
 *   ring (district slot 4, structures to 14): at 48° the camera sits
 *   sin(0.8378)·38 ≈ 28 units above the target, reading the skyline as depth.
 *   Still under the planner's finalDistMax (60); portrait widening caps at
 *   60 exactly as before.
 * @type {Readonly<{ elMin: number, defaultEl: number, wideDist: number, finalDistMax?: number }>}
 */
export const CYBER_OBSERVE_FRAME = Object.freeze({
  elMin: 0.45,
  defaultEl: (48 * Math.PI) / 180,
  wideDist: 38,
});

/** DUSK's full-canvas arena needs the same wide framing at a longer reach. */
export const DUSK_OBSERVE_FRAME = Object.freeze({
  defaultEl: 0.62,
  wideDist: 46,
  finalDistMax: 160,
});

/**
 * The Observe framing profile for a theme, or null when the theme keeps the
 * shared framing. Pure lookup — callers spread the result over their shared
 * bounds; `{ ...null }` is `{}`, so a null profile leaves the session
 * byte-identical to the pre-#203 planner.
 * @param {string | null | undefined} theme game.env.theme value
 * @returns {Readonly<{ elMin?: number, defaultEl: number, wideDist: number, finalDistMax?: number }> | null}
 */
export function observeFrameOpts(theme) {
  if (theme === "CYBER") return CYBER_OBSERVE_FRAME;
  if (theme === "DUSK") return DUSK_OBSERVE_FRAME;
  return null;
}