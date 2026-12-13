// worm#203: per-theme Observe framing profiles — pure data + lookup, no DOM,
// no THREE, no clock. The Observe shot planner (ui/src/shot-planner.js) frames
// every theme with the same bounds (the renderer's user orbit band plus the
// planner's shared defaults). CYBER is the exception: its districts are dense
// vertical cityscapes — sandbox structures reach 8.2 (tier), 11.5 (needle) and
// 14.0 (data-spire) at 42% slot density (ui/src/architecture.js), and the
// arena skyline reaches 12 (decor/cyber.js tower ring) plus the ~13.6 L1
// megatower — so the shared floor (el 0.32 rad) lets wide and arc framing sink
// into the street-canyon band where tower faces occlude the subject, and the
// old crossing shot (el 0.38 / dist 26) sat level with the spire band.
//
// The profile is DATA ONLY: it overrides planner bounds the renderer already
// passes (elevation band) and the planner's own shared defaults (defaultEl,
// wideDist). Every value stays inside the planner's reachable range and the
// renderer's user orbit band, so motion stays bounded and smooth, takeover
// feedback stays exact (the planner clamps adopted poses into its own bounds,
// the same way it already caps out-of-range distances) and reduced motion
// keeps its static-framing contract. Themes without a profile get null — the
// session then runs the shared framing byte-identically (pinned by
// ui/test/observe-framing.test.mjs).
//
// Resolution point: ui/src/observe.js resolves opts at each enter(), so a
// watch is framed by the theme it started in; a mid-session theme hop keeps
// the watch-time profile (the planner is built once per watch and
// re-parameterising mid-flight would cut the schedule).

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
 * @type {Readonly<{ elMin: number, defaultEl: number, wideDist: number }>}
 */
export const CYBER_OBSERVE_FRAME = Object.freeze({
  elMin: 0.45,
  defaultEl: (48 * Math.PI) / 180,
  wideDist: 38,
});

/**
 * The Observe framing profile for a theme, or null when the theme keeps the
 * shared framing (every theme but CYBER today). Pure lookup — callers spread
 * the result over their shared bounds; `{ ...null }` is `{}`, so a null
 * profile leaves the session byte-identical to the pre-#203 planner.
 * @param {string | null | undefined} theme game.env.theme value
 * @returns {Readonly<{ elMin: number, defaultEl: number, wideDist: number }> | null}
 */
export function observeFrameOpts(theme) {
  return theme === "CYBER" ? CYBER_OBSERVE_FRAME : null;
}