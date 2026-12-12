// Camera ownership transitions (worm#120) — DOM-free state machine.
//
// Every frame exactly one owner writes the camera pose:
//
//   follow — automatic framing on the worm head (the default).
//   focus  — a timed Living World Feed focus owns the target until its TTL
//            expires or user input cancels it; automatic framing is suspended.
//   free   — Free Cam / spectator: the user owns the pose; no automatic writes.
//
// User drag/zoom/reset wins immediately over a live focus. A theme hop drops
// any live focus so a stale target is never restored after the hop. Every
// transition records { owner, prevOwner, reason, t } so probes (and the #121
// shot planner) can see who handed off to whom and why.
//
// Pure module: no DOM, no timers, no clock reads — callers inject `now` (the
// renderer passes its high-resolution frame timestamp; tests pass synthetic
// time), which keeps replay deterministic.

/** The three camera owners; exactly one owns any frame. */
export const CAMERA_OWNER = Object.freeze({
  FOLLOW: "follow",
  FOCUS: "focus",
  FREE: "free",
});

/**
 * Transition reasons. The cancel-shaped values say why a focus lost
 * ownership; FEED_FOCUS says why focus took it.
 */
export const CAMERA_REASON = Object.freeze({
  FEED_FOCUS: "feed-focus",   // timed feed focus took ownership
  USER_POINTER: "user-pointer", // drag / orbit / pinch grab
  USER_ZOOM: "user-zoom",       // wheel zoom
  RESET: "reset",               // dblclick view reset
  FREE_CAM: "free-cam",         // Free Cam toggled on/off
  THEME_HOP: "theme-hop",       // world hop dropped a stale focus
  EXPIRED: "expired",           // feed-focus TTL reached
});

/**
 * @typedef {Object} CameraFocus
 * @property {number} x focused world-cell x
 * @property {number} z focused world-cell z
 * @property {number} until injected-clock time the focus stops owning
 */

/**
 * @typedef {Object} CameraTransitionEvent
 * @property {string} owner the new owner (CAMERA_OWNER value)
 * @property {string|null} prevOwner previous owner (null before first transition)
 * @property {string|null} reason why the transition happened (CAMERA_REASON value)
 * @property {number} t injected-clock timestamp of the transition
 */

/**
 * Create the camera-ownership transition machine.
 *
 * Every method is a pure function of (state, intent, injected time): no DOM,
 * no timers, no clock reads. Callers validate their own inputs (the renderer
 * rejects non-finite focus coordinates before calling focusCell).
 *
 * @returns {{
 *   owner: string,
 *   prevOwner: string|null,
 *   free: boolean,
 *   focus: CameraFocus|null,
 *   lastEvent: CameraTransitionEvent|null,
 *   version: number,
 *   focusActive: (now: number) => boolean,
 *   userInput: (reason: string, now: number) => boolean,
 *   focusCell: (x: number, z: number, ms: number, now: number) => boolean,
 *   setFree: (on: boolean, now: number) => string,
 *   themeHop: (now: number) => boolean,
 *   frame: (now: number) => string,
 *   snapshot: () => Object,
 * }}
 */
export function createCameraOwner() {
  /** @type {string} */ let owner = CAMERA_OWNER.FOLLOW;
  /** @type {string|null} */ let prevOwner = null;
  /** @type {boolean} */ let free = false;
  /** @type {CameraFocus|null} */ let focus = null;
  /** @type {CameraTransitionEvent|null} */ let lastEvent = null;
  /** @type {number} */ let version = 0;

  /**
   * Record one ownership transition.
   * @param {string} next
   * @param {string|null} reason
   * @param {number} t
   */
  function record(next, reason, t) {
    prevOwner = owner;
    owner = next;
    version += 1;
    lastEvent = Object.freeze({ owner, prevOwner, reason, t });
  }

  /**
   * Drop the focus slot and recompute the owner from the free-cam flag.
   * @param {string} reason
   * @param {number} now
   * @returns {boolean} true when a focus slot was dropped
   */
  function dropFocus(reason, now) {
    if (!focus) return false;
    focus = null;
    record(free ? CAMERA_OWNER.FREE : CAMERA_OWNER.FOLLOW, reason, now);
    return true;
  }

  /**
   * Expire a dead focus slot (TTL reached) before an intent reads or cancels
   * ownership. A focus that lapsed between frames (throttled rAF, paused loop,
   * zero-ms TTL) is recorded as EXPIRED here, so a later user input or theme
   * hop is never misattributed as the cause. Pure: uses the injected clock.
   * @param {number} now
   */
  function expireIfDead(now) {
    if (focus && now >= focus.until) {
      focus = null;
      record(free ? CAMERA_OWNER.FREE : CAMERA_OWNER.FOLLOW, CAMERA_REASON.EXPIRED, now);
    }
  }

  return {
    get owner() { return owner; },
    get prevOwner() { return prevOwner; },
    get free() { return free; },
    /** Read-only copy of the focus slot (null when none is set). */
    get focus() { return focus ? Object.freeze({ x: focus.x, z: focus.z, until: focus.until }) : null; },
    /** Most recent transition (null before the first one). */
    get lastEvent() { return lastEvent; },
    /** Monotonic transition counter — probes use it to spot phantom events. */
    get version() { return version; },

    /** True while the focus slot is set and not yet expired. Pure predicate. */
    focusActive(now) { return !!(focus && now < focus.until); },

    /**
     * User drag/zoom/reset: wins immediately over a live focus. Silent no-op
     * when no focus slot is set.
     * @param {string} reason a CAMERA_REASON cancel value
     * @param {number} now
     * @returns {boolean} true when a focus slot was dropped
     */
    userInput(reason, now) { expireIfDead(now); return dropFocus(reason, now); },

    /**
     * Timed feed focus: suspends automatic framing until `ms` elapses unless
     * cancelled. Replaces any previous focus (single slot). Callers must pass
     * finite coordinates.
     * @param {number} x
     * @param {number} z
     * @param {number} ms focus duration (clamped at zero; non-finite collapses
     * to zero so a focus can never become immortal)
     * @param {number} now
     * @returns {boolean} always true — the slot was taken
     */
    focusCell(x, z, ms, now) {
      const dur = Number.isFinite(ms) ? Math.max(0, ms) : 0;
      focus = { x, z, until: now + dur };
      record(CAMERA_OWNER.FOCUS, CAMERA_REASON.FEED_FOCUS, now);
      return true;
    },

    /**
     * Free Cam toggle. Entering cancels any focus (free cam owns the pose);
     * leaving reattaches head-follow. A same-value toggle is a no-op unless a
     * live feed focus is set — then it re-asserts this ownership and cancels
     * the focus, so re-toggling Free Cam always wins over a transient focus.
     * @param {boolean} on
     * @param {number} now
     * @returns {string} the resulting owner
     */
    setFree(on, now) {
      const next = !!on;
      if (next === free && !focus) return owner;
      free = next;
      focus = null;
      record(next ? CAMERA_OWNER.FREE : CAMERA_OWNER.FOLLOW, CAMERA_REASON.FREE_CAM, now);
      return owner;
    },

    /**
     * Theme hop: drop a live focus so a stale target is never restored after
     * the hop. Silent no-op when no focus is set.
     * @param {number} now
     * @returns {boolean} true when a focus slot was dropped
     */
    themeHop(now) { expireIfDead(now); return dropFocus(CAMERA_REASON.THEME_HOP, now); },

    /**
     * Per-frame owner resolution: expires a dead focus first, then reports
     * who owns this frame. The renderer's single pose application reads the
     * result; no other module writes camera state.
     * @param {number} now
     * @returns {string} a CAMERA_OWNER value
     */
    frame(now) {
      expireIfDead(now);
      return owner;
    },

    /** Frozen read-only snapshot for probes. */
    snapshot() {
      return Object.freeze({
        owner,
        prevOwner,
        free,
        focus: focus ? Object.freeze({ x: focus.x, z: focus.z, until: focus.until }) : null,
        lastEvent,
        version,
      });
    },
  };
}