// Camera ownership transitions (worm#120) — DOM-free state machine.
//
// Every frame exactly one owner writes the camera pose:
//
//   follow — automatic framing on the worm head (the default).
//   focus  — a timed Living World Feed focus owns the target until its TTL
//            expires or user input cancels it; automatic framing is suspended.
//   free   — Free Cam / spectator: the user owns the pose; no automatic writes.
//   observe — the worm#122 cinematic Observe session: a seeded shot planner
//            commands the pose through the renderer's single pose application
//            (the session itself is DOM-free and lives in observe.js). User
//            drag/wheel/touch still yield immediately — the planner adopts a
//            deviating input pose verbatim (takeover), so Observe never
//            fights the player.
//
// User drag/zoom/reset wins immediately over a live focus. A theme hop drops
// any live focus so a stale target is never restored after the hop. Free Cam
// and Observe are mutually exclusive camera states: turning one on retires
// the other, while a live feed focus outranks both until it expires or is
// cancelled — afterwards the retired-by-focus owner resumes. Every transition
// records { owner, prevOwner, reason, t } so probes (and the #121 shot
// planner) can see who handed off to whom and why.
//
// Pure module: no DOM, no timers, no clock reads — callers inject `now` (the
// renderer passes its high-resolution frame timestamp; tests pass synthetic
// time), which keeps replay deterministic.

/** The four camera owners; exactly one owns any frame. */
export const CAMERA_OWNER = Object.freeze({
  FOLLOW: "follow",
  FOCUS: "focus",
  FREE: "free",
  OBSERVE: "observe",
});

/**
 * Transition reasons. The cancel-shaped values say why a focus lost
 * ownership; FEED_FOCUS says why focus took it. OBSERVE covers both
 * directions of the Observe toggle (like FREE_CAM for Free Cam).
 */
export const CAMERA_REASON = Object.freeze({
  FEED_FOCUS: "feed-focus",   // timed feed focus took ownership
  USER_POINTER: "user-pointer", // drag / orbit / pinch grab
  USER_ZOOM: "user-zoom",       // wheel zoom
  RESET: "reset",               // dblclick view reset
  FREE_CAM: "free-cam",         // Free Cam toggled on/off
  OBSERVE: "observe",           // Observe session entered/exited (worm#122)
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
 *   observe: boolean,
 *   focus: CameraFocus|null,
 *   lastEvent: CameraTransitionEvent|null,
 *   version: number,
 *   focusActive: (now: number) => boolean,
 *   userInput: (reason: string, now: number) => boolean,
 *   focusCell: (x: number, z: number, ms: number, now: number) => boolean,
 *   setFree: (on: boolean, now: number) => string,
 *   setObserve: (on: boolean, now: number) => string,
 *   themeHop: (now: number) => boolean,
 *   frame: (now: number) => string,
 *   snapshot: () => Object,
 * }}
 */
export function createCameraOwner() {
  /** @type {string} */ let owner = CAMERA_OWNER.FOLLOW;
  /** @type {string|null} */ let prevOwner = null;
  /** @type {boolean} */ let free = false;
  /** @type {boolean} */ let observe = false; // worm#122: cinematic session owns the pose
  /** @type {CameraFocus|null} */ let focus = null;
  /** @type {CameraTransitionEvent|null} */ let lastEvent = null;
  /** @type {number} */ let version = 0;

  /**
   * Owner implied by the mode flags once a focus slot is gone: Observe and
   * Free Cam are mutually exclusive (the setters retire the other flag), so
   * observe wins the check and free falls back to head-follow.
   * @returns {string}
   */
  function modeOwner() {
    return observe ? CAMERA_OWNER.OBSERVE : free ? CAMERA_OWNER.FREE : CAMERA_OWNER.FOLLOW;
  }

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
   * Drop the focus slot and recompute the owner from the mode flags.
   * @param {string} reason
   * @param {number} now
   * @returns {boolean} true when a focus slot was dropped
   */
  function dropFocus(reason, now) {
    if (!focus) return false;
    focus = null;
    record(modeOwner(), reason, now);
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
      record(modeOwner(), CAMERA_REASON.EXPIRED, now);
    }
  }

  return {
    get owner() { return owner; },
    get prevOwner() { return prevOwner; },
    get free() { return free; },
    get observe() { return observe; },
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
     * finite coordinates. A live focus outranks both Free Cam and Observe;
     * when it expires or is cancelled the mode flags decide who resumes.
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
     * Free Cam toggle. Entering cancels any focus (free cam owns the pose)
     * and retires a live Observe session — the user asked for manual control
     * (worm#122 mutual exclusion). Leaving reattaches head-follow. A
     * same-value toggle is a no-op unless a live feed focus is set — then it
     * re-asserts this ownership and cancels the focus, so re-toggling Free
     * Cam always wins over a transient focus.
     * @param {boolean} on
     * @param {number} now
     * @returns {string} the resulting owner
     */
    setFree(on, now) {
      const next = !!on;
      if (next === free && !focus && !(next && observe)) return owner;
      if (next) observe = false; // Free Cam wins over Observe; the session follows via the renderer
      free = next;
      focus = null;
      record(next ? CAMERA_OWNER.FREE : CAMERA_OWNER.FOLLOW, CAMERA_REASON.FREE_CAM, now);
      return owner;
    },

    /**
     * Observe toggle (worm#122). Entering clears Free Cam and any transient
     * feed focus and hands the pose to the cinematic session; leaving
     * reattaches head-follow. Turning Observe off while it is already off is
     * a silent no-op — it never touches a live feed focus. Re-asserting a
     * live Observe over a transient focus reclaims ownership, mirroring the
     * Free Cam rule.
     * @param {boolean} on
     * @param {number} now
     * @returns {string} the resulting owner
     */
    setObserve(on, now) {
      const next = !!on;
      if (!next && !observe) return owner;
      if (next && observe && !focus) return owner;
      observe = next;
      if (next) free = false; // one camera state at a time
      focus = null;
      record(next ? CAMERA_OWNER.OBSERVE : CAMERA_OWNER.FOLLOW, CAMERA_REASON.OBSERVE, now);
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
        observe,
        focus: focus ? Object.freeze({ x: focus.x, z: focus.z, until: focus.until }) : null,
        lastEvent,
        version,
      });
    },
  };
}