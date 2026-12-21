// DUSK Arena Follow Worm camera contract (worm#342) — DOM-free state machine.
//
// DUSK Arena defaults to the wide cliff-top diorama (renderer DUSK_CAMERA).
// The opt-in toggle eases the framing between that diorama and a playable
// head-follow view: distance and fog haze ride one eased `mix`; the follow
// target itself is chosen by the renderer's FOLLOW branch. Pure: injected dt
// only — no DOM, no clock reads (same discipline as camera-owner.js).

/**
 * @typedef {Object} DuskFollowConfig
 * @property {number} followDist playable follow distance (renderer DEFAULT_DIST)
 * @property {number} wideDist diorama distance (renderer DUSK_CAMERA.dist)
 * @property {number} fogScale crisp haze band for the close follow view (diorama ~0.67)
 * @property {number} minDist wheel-zoom floor (renderer camera band)
 * @property {number} maxDist DUSK free-camera ceiling (cameraDistanceLimit)
 * @property {number} easeRate exponential ease rate per second
 * @property {number} settleEpsilon |goal - mix| below this snaps the transition closed
 */

/** Production framing constants; the renderer may override via config.
 * @type {Readonly<DuskFollowConfig>} */
export const DUSK_FOLLOW_DEFAULTS = Object.freeze({
  followDist: 23,   // playable follow distance (renderer DEFAULT_DIST)
  wideDist: 82,     // diorama distance (renderer DUSK_CAMERA.dist)
  fogScale: 0.45,   // crisp haze band for the close follow view (diorama ~0.67)
  minDist: 9,       // wheel-zoom floor (renderer camera band)
  maxDist: 160,     // DUSK free-camera ceiling (cameraDistanceLimit)
  easeRate: 2.6,    // exponential ease rate per second
  settleEpsilon: 0.002, // |goal - mix| below this snaps the transition closed
});

/**
 * The follow framing only exists for DUSK Arena. Sandbox keeps its own
 * head-follow contract and every other theme is never affected (worm#342
 * non-goals); the gate is a pure table the renderer reads per frame.
 * @param {string} theme
 * @param {boolean} sandbox
 * @param {boolean} enabled the user's opt-in toggle
 * @returns {boolean}
 */
export function duskFollowActive(theme, sandbox, enabled) {
  return theme === "DUSK" && !sandbox && !!enabled;
}

/**
 * Clamp a worm-head position to the arena board, matching the renderer's
 * feed-focus/follow clamp (COLS/2-5, ROWS/2-3.5) exactly.
 * @param {number} x
 * @param {number} z
 * @param {number} cols board columns
 * @param {number} rows board rows
 * @returns {{ x: number, z: number }}
 */
export function clampArenaTarget(x, z, cols, rows) {
  const clampX = cols / 2 - 5, clampZ = rows / 2 - 3.5;
  return {
    x: Math.max(-clampX, Math.min(clampX, x)),
    z: Math.max(-clampZ, Math.min(clampZ, z)),
  };
}

/**
 * @typedef {Object} DuskFollowSnapshot
 * @property {boolean} enabled the user's opt-in toggle
 * @property {number} mix eased follow-ness (0 = diorama, 1 = full follow)
 * @property {boolean} animating true while a framing transition is running
 */

/**
 * @typedef {Object} DuskFollow
 * @property {boolean} enabled
 * @property {number} mix
 * @property {boolean} animating
 * @property {number} followDist
 * @property {number} wideDist
 * @property {number} fogScale
 * @property {(on: boolean, currentDist: number) => boolean} setEnabled
 * @property {(dt: number) => boolean} frame
 * @property {() => number|null} dist
 * @property {() => number} fogAmount
 * @property {() => void} cancel
 * @property {() => void} finish
 * @property {() => void} reset
 * @property {() => DuskFollowSnapshot} snapshot
 */

/**
 * Create the DUSK Arena Follow Worm framing state.
 *
 * `mix` eases toward the toggle's endpoint with an exponential rate; while a
 * transition runs, `dist()` interpolates between the distance captured at
 * toggle time and the destination framing — so a user-zoomed pose never
 * snaps. When settled, `dist()` returns null and cam.dist belongs to the
 * user (wheel/pinch) again. `cancel()` ends a transition without moving the
 * pose (another owner or user zoom took over); `finish()` snaps it to the
 * intent endpoint (dblclick home reset).
 *
 * @param {Partial<DuskFollowConfig>} [config]
 * @returns {DuskFollow}
 */
export function createDuskFollow(config = {}) {
  /** @type {DuskFollowConfig} */
  const cfg = { ...DUSK_FOLLOW_DEFAULTS, ...config };
  /** @type {boolean} */ let enabled = false;
  /** @type {number} */ let mix = 0;
  /**
   * Active transition endpoints; null when settled. `mixFrom`/`goal` drive
   * the interpolation parameter so a mid-flight retarget starts smoothly.
   * @type {{ dist: number, mixFrom: number, goal: number }|null}
   */
  let anim = null;

  return {
    get enabled() { return enabled; },
    get mix() { return mix; },
    get animating() { return anim !== null; },
    get followDist() { return cfg.followDist; },
    get wideDist() { return cfg.wideDist; },
    get fogScale() { return cfg.fogScale; },

    /**
     * Toggle the opt-in. A same-value toggle is a no-op; a change captures
     * the current distance so the ease starts exactly where the camera is.
     * @param {boolean} on
     * @param {number} currentDist cam.dist at toggle time
     * @returns {boolean} the resulting enabled state
     */
    setEnabled(on, currentDist) {
      const next = !!on;
      if (next === enabled) return enabled;
      enabled = next;
      anim = {
        dist: Number.isFinite(currentDist) ? currentDist : cfg.wideDist,
        mixFrom: mix,
        goal: next ? 1 : 0,
      };
      return enabled;
    },

    /**
     * Advance the ease by one frame. Call only while the DUSK Arena FOLLOW
     * owner holds the frame (the renderer gates this).
     * @param {number} dt frame delta seconds
     * @returns {boolean} true while the transition is still running
     */
    frame(dt) {
      if (!anim || !(dt > 0)) return anim !== null;
      const goal = anim.goal;
      mix += (goal - mix) * (1 - Math.exp(-dt * cfg.easeRate));
      if (Math.abs(goal - mix) < cfg.settleEpsilon) {
        mix = goal;
        anim = null;
        return false;
      }
      return true;
    },

    /**
     * The animated distance, clamped to the DUSK free-camera band; null when
     * settled (cam.dist belongs to the user then).
     * @returns {number|null}
     */
    dist() {
      if (!anim) return null;
      const to = anim.goal === 1 ? cfg.followDist : cfg.wideDist;
      const span = Math.abs(anim.goal - anim.mixFrom);
      const p = span < 1e-6 ? 1 : Math.min(1, Math.abs(mix - anim.mixFrom) / span);
      const d = anim.dist + (to - anim.dist) * p;
      return Math.max(cfg.minDist, Math.min(cfg.maxDist, d));
    },

    /**
     * Fog blend weight: 0 = the distance-driven duskWideFogScale curve,
     * 1 = the crisp follow-view band. The renderer blends with this.
     * @returns {number}
     */
    fogAmount() { return mix; },

    /** End a running transition without moving the pose (user/owner took over). */
    cancel() { anim = null; },

    /** Settle a running transition at the intent endpoint (dblclick home). */
    finish() {
      if (!anim) return;
      mix = anim.goal;
      anim = null;
    },

    /** Back to the diorama default — theme hop / sandbox toggle re-arm it. */
    reset() {
      enabled = false;
      mix = 0;
      anim = null;
    },

    /** Frozen read-only snapshot for probes. */
    snapshot() {
      return Object.freeze({ enabled, mix, animating: anim !== null });
    },
  };
}