// Ambient HUD (worm#123) — Observe-only idle chrome hiding + touch wake.
//
// Issue work items:
//  1. "Hide nonessential chrome after a short configurable idle period only
//     in Observe. Save actual dock/tab visibility and restore it on exit."
//     The nonessential chrome is the top bar and the side dock; hiding them
//     lets the canvas reclaim the full viewport so Observe reads as a
//     display. The controller is pure (no DOM, no timers, no clock reads —
//     callers inject time, same contract as observe.js / shot-planner.js):
//     it owns the off → visible → hidden state machine, the idle deadline,
//     the block deferral (focused dialogs / errors keep the chrome up) and
//     the wake transition. The DOM layer owns the single poll timer, the
//     capture-phase wake listeners and the click swallow.
//  2. "First tap reveals controls without steering ... Keyboard focus and
//     Escape work without a mouse. Drag still cancels camera automation."
//     Pointer/key/wheel activity wakes the chrome and restarts the idle
//     window — except hover moves while hidden, which are dropped so the
//     reveal stays tap-driven (a mouse click's leading move must not wake the
//     chrome and leave the follow-on pointerdown landing on a button). The
//     wake tap's pointerdown is deliberately NOT stopped: the
//     canvas still sees it, so a stationary tap produces no camera motion
//     (steering comes from pointermove deltas) and a drag continuing from
//     the same gesture still orbits — the A2/A3 takeover contract is
//     untouched. What IS consumed is the synthesized click: the first click
//     within a short window after the wake tap is swallowed so it can never
//     "follow a background button" (the chrome it just revealed must not
//     receive the tap that revealed it). Keyboard events pass through
//     untouched — Tab wakes and then focuses visible chrome; Escape keeps
//     its existing Observe-exit route through the spectator controller.
//  3. "Respect prefers-reduced-motion ... No forced fullscreen, audio
//     autoplay, wake lock or global idle timer outside Observe."
//     The hide/show toggle is instant (display:none — there is no CSS
//     transition to respect), the camera-side reduced-motion contract
//     already reads the media query live per frame (renderer.js), and the
//     only timer this module owns is armed while Observe is active and
//     cleared on exit — one handle, never duplicated across sessions.
//
// The controller never touches the dock/tab state itself: the app captures
// { dockCollapsed, selectedTab } each time the chrome hides (captureChrome —
// the ACTUAL state the viewer left it in) and restores it on exit
// (restoreChrome), so the ambient cycle is state-neutral for everything the
// viewer configured before entering.

/** Ambient chrome states. */
export const AMBIENT_STATE = Object.freeze({
  OFF: "off",       // not observing — no ambient behavior at all
  VISIBLE: "visible", // observing, chrome up, idle countdown running
  HIDDEN: "hidden",        // observing, chrome hidden (ambient display)
});

/** Default idle window before the chrome hides (ms). "Short" for a display. */
export const AMBIENT_DEFAULT_IDLE_MS = 4000;
/** Clamp band for a configured idle window (ms). */
export const AMBIENT_IDLE_MIN_MS = 500;
export const AMBIENT_IDLE_MAX_MS = 60000;
/** DOM poll cadence while Observe is active (ms) — one timer, armed/disarmed. */
export const AMBIENT_POLL_MS = 500;
/** Wake-tap click swallow: window after the wake pointerdown (ms). */
export const AMBIENT_SWALLOW_DOWN_MS = 1200;
/** ...and after the wake pointerup (covers slow long-press → click). */
export const AMBIENT_SWALLOW_UP_MS = 400;

/** @param {unknown} v */
function validIdleMs(v) {
  return typeof v === "number" && Number.isFinite(v);
}

/** Clamp a candidate idle window into the configured band. */
export function clampIdleMs(v) {
  return Math.max(AMBIENT_IDLE_MIN_MS, Math.min(AMBIENT_IDLE_MAX_MS, v));
}

/**
 * Resolve a configured idle window: positive finite numbers clamp into the
 * band (a too-short window means "as short as allowed"); non-positive or
 * invalid values fall back (a negative idle period is a config error, not a
 * request for the minimum).
 * @param {unknown} v
 * @param {number} fallback
 */
function resolveIdleOr(v, fallback) {
  return validIdleMs(v) && /** @type {number} */ (v) > 0 ? clampIdleMs(/** @type {number} */ (v)) : fallback;
}

/**
 * Create the ambient HUD state machine. Pure: no DOM, no timers, no clock
 * reads — `now` is injected per call (ms). The DOM layer drives it from one
 * poll timer and the activity listeners; node tests drive it on synthetic
 * time.
 *
 * @param {{
 *   idleMs?: number,
 *   isBlocked?: () => boolean,
 *   onHide?: (now: number) => void,
 *   onShow?: (now: number) => void,
 * }} [opts] idleMs: idle window (clamped; invalid → default). isBlocked:
 *   true defers the hide (focused dialogs / errors / focus inside the
 *   chrome). onHide/onShow fire exactly on the visible↔hidden transitions.
 * @returns {{
 *   enter: (now: number) => boolean,
 *   exit: (now: number) => boolean,
 *   activity: (now: number) => boolean,
 *   update: (now: number) => string,
 *   configure: (idleMs: unknown) => number,
 *   snapshot: () => Object,
 * }}
 */
export function createAmbientHud(opts = {}) {
  let idleMs = resolveIdleOr(opts.idleMs, AMBIENT_DEFAULT_IDLE_MS);
  /** @type {() => boolean} */
  const isBlocked = typeof opts.isBlocked === "function" ? opts.isBlocked : () => false;
  const onHide = typeof opts.onHide === "function" ? opts.onHide : () => {};
  const onShow = typeof opts.onShow === "function" ? opts.onShow : () => {};

  /** @type {string} */
  let state = AMBIENT_STATE.OFF;
  let lastActivity = 0;
  let enterCount = 0, exitCount = 0, hideCount = 0, wakeCount = 0;

  return {
    /**
     * Start an ambient watch (Observe entered). Idempotent: one session at
     * a time — re-entering while active neither rearms nor double-counts.
     * @param {number} now injected clock (ms)
     * @returns {boolean} true when a session was started
     */
    enter(now) {
      if (state !== AMBIENT_STATE.OFF) return false;
      state = AMBIENT_STATE.VISIBLE;
      lastActivity = Number.isFinite(now) ? now : 0;
      enterCount += 1;
      return true;
    },

    /**
     * End the watch (Observe exited). The DOM layer restores the saved
     * chrome; the controller only reports the clean off state.
     * @param {number} now injected clock (ms)
     * @returns {boolean} true when a session was ended
     */
    exit(now) {
      if (state === AMBIENT_STATE.OFF) return false;
      state = AMBIENT_STATE.OFF;
      exitCount += 1;
      return true;
    },

    /**
     * Viewer activity: rearms the countdown while visible, wakes the chrome
     * from hidden (exactly one onShow) and restarts the window. Dropped
     * while off — there is no ambient behavior outside Observe.
     * @param {number} now injected clock (ms)
     * @returns {boolean} true when the event was consumed
     */
    activity(now) {
      if (state === AMBIENT_STATE.OFF) return false;
      const t = Number.isFinite(now) ? now : lastActivity;
      if (state === AMBIENT_STATE.HIDDEN) {
        state = AMBIENT_STATE.VISIBLE;
        wakeCount += 1;
        lastActivity = t;
        onShow(t);
        return true;
      }
      lastActivity = t;
      return true;
    },

    /**
     * Evaluate the idle deadline (called by the DOM layer's poll). Returns
     * the resulting state: "off" | "visible" (not yet due) | "blocked"
     * (deferred — a dialog/error/focus holds the chrome) | "hidden".
     * @param {number} now injected clock (ms)
     * @returns {string} decision
     */
    update(now) {
      if (state === AMBIENT_STATE.OFF) return AMBIENT_STATE.OFF;
      if (state === AMBIENT_STATE.HIDDEN) return AMBIENT_STATE.HIDDEN;
      if (!Number.isFinite(now)) return state;
      if (now - lastActivity < idleMs) return AMBIENT_STATE.VISIBLE;
      if (isBlocked()) return "blocked";
      state = AMBIENT_STATE.HIDDEN;
      hideCount += 1;
      onHide(now);
      return AMBIENT_STATE.HIDDEN;
    },

    /**
     * Change the idle window (debug hook / harness). Invalid values keep
     * the previous window. @returns {number} the effective idle window.
     */
    configure(v) {
      if (validIdleMs(v) && /** @type {number} */ (v) > 0) idleMs = clampIdleMs(/** @type {number} */ (v));
      return idleMs;
    },

    /** Frozen read-only probe snapshot (state + per-session counters). */
    snapshot() {
      return Object.freeze({
        state,
        active: state !== AMBIENT_STATE.OFF,
        idleMs,
        lastActivity,
        enterCount,
        exitCount,
        hideCount,
        wakeCount,
      });
    },
  };
}

// ---- DOM layer -------------------------------------------------------------

/**
 * Wire the ambient HUD to the document. Mounts ONCE (main.js boot): the
 * capture-phase listeners are permanent but inert while Observe is off, and
 * the single poll timer is armed only while a session runs — never a global
 * idle timer outside Observe, never duplicated across enter/exit cycles.
 *
 * @param {{
 *   readObserve: () => boolean,
 *   isBlocked?: () => boolean,
 *   captureChrome?: () => Record<string, any> | null,
 *   restoreChrome?: (saved: Record<string, any>) => void,
 *   idleMs?: number,
 * }} opts readObserve: the renderer's authoritative Observe state (same
 *   source mountSpectatorUI reconciles against). captureChrome/restoreChrome:
 *   the app's dock/tab snapshot (main.js) — saved on enter, restored on
 *   exit, so the ambient cycle never clobbers the viewer's layout.
 * @returns {{
 *   syncObserve: (next: boolean) => void,
 *   configure: (idleMs: unknown) => number,
 *   snapshot: () => Object,
 *   dispose: () => void,
 * }}
 */
export function mountAmbientHud(opts) {
  const readObserve = opts.readObserve;

  /** @type {HTMLElement[]} */
  const chrome = [];
  const header = document.querySelector("header.w-header");
  if (header) chrome.push(/** @type {HTMLElement} */ (header));
  const dock = document.getElementById("side-dock");
  if (dock) chrome.push(/** @type {HTMLElement} */ (dock));

  /** Default block predicate: focused dialogs and errors keep the chrome up. */
  function defaultBlocked() {
    const toast = document.getElementById("toast");
    if (toast && !toast.classList.contains("hidden")) return true;
    const pop = document.getElementById("quick-settings");
    if (pop) {
      try { if (pop.matches(":popover-open")) return true; } catch { /* popover pseudo-class unsupported */ }
    }
    const over = document.getElementById("gameover-overlay");
    if (over && !over.classList.contains("hidden")) return true;
    const ae = document.activeElement;
    if (ae && chrome.some((el) => el.contains(ae))) return true;
    return false;
  }

  const ctl = createAmbientHud({
    idleMs: resolveIdleMs(opts.idleMs),
    isBlocked: opts.isBlocked || defaultBlocked,
    // Capture the ACTUAL dock/tab state at the moment the chrome hides —
    // that is what the viewer left it in (a wake-and-tab-switch mid-observe
    // is preserved; with no interaction it equals the entry state). Exit
    // restores the latest capture, so the ambient cycle is state-neutral.
    onHide: () => {
      captured = opts.captureChrome ? opts.captureChrome() : null;
      applyHidden(true);
    },
    onShow: () => applyHidden(false),
  });

  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null;
  /** @type {Record<string, any> | null} */
  let captured = null;
  /** @type {{ until: number, pid: number } | null} */
  let swallow = null;

  function applyHidden(hidden) {
    document.body.classList.toggle("ambient-hidden", hidden);
    for (const el of chrome) {
      el.inert = hidden;
      if (hidden) el.setAttribute("aria-hidden", "true");
      else el.removeAttribute("aria-hidden");
    }
  }

  function blurChromeFocus() {
    const ae = /** @type {HTMLElement | null} */ (document.activeElement);
    if (ae && ae !== document.body && typeof ae.blur === "function" && chrome.some((el) => el.contains(ae))) {
      ae.blur(); // a stale button click must not pin the chrome forever
    }
  }

  function tick() {
    const now = performance.now();
    const observing = readObserve();
    if (ctl.snapshot().state !== AMBIENT_STATE.OFF && !observing) {
      // External exit (render-loop reconciliation, Free Cam takeover paths
      // that bypassed the button): restore and disarm from the poll.
      syncObserve(false);
      return;
    }
    if (ctl.snapshot().state === AMBIENT_STATE.OFF && observing) {
      // External entry with no wired hook: arm from the poll (idempotent —
      // the wired paths already armed, so this is a no-op then).
      syncObserve(true);
      return;
    }
    ctl.update(now); // fires onHide (capture + hide) when the deadline passes unblocked
  }

  function arm() {
    if (timer === null) timer = setInterval(tick, AMBIENT_POLL_MS);
  }
  function disarm() {
    if (timer !== null) { clearInterval(timer); timer = null; }
  }

  /**
   * Reconcile the ambient session with the authoritative Observe state.
   * Idempotent: repeated syncs with the same state are no-ops, so the
   * button path, the Escape path and reconcileSpectator can all call it.
   * @param {boolean} next
   */
  function syncObserve(next) {
    const now = performance.now();
    if (next) {
      if (ctl.snapshot().state !== AMBIENT_STATE.OFF) return;
      blurChromeFocus();
      ctl.enter(now);
      arm();
    } else {
      if (ctl.snapshot().state === AMBIENT_STATE.OFF) return;
      ctl.exit(now);
      applyHidden(false);
      if (opts.restoreChrome && captured) opts.restoreChrome(captured);
      captured = null;
      swallow = null;
      disarm();
    }
  }

  // ---- activity + wake-tap click swallow -----------------------------------

  function onActivity(e) {
    const st = ctl.snapshot().state;
    if (st === AMBIENT_STATE.OFF) return; // outside Observe: zero effect
    if (!readObserve()) { syncObserve(false); return; }
    const now = performance.now();
    if (st === AMBIENT_STATE.HIDDEN) {
      // Reveal is tap-driven ("first tap reveals controls"). A hover move
      // must NOT reveal: a mouse click's leading move would wake the chrome
      // and the follow-on pointerdown would land on the now-visible button
      // — following a background button. While hidden the countdown is
      // irrelevant anyway (update() short-circuits), so hover moves are
      // dropped; only deliberate gestures reveal (pointerdown / wheel / key).
      if (e.type === "pointermove") return;
      if (e.type === "pointerdown") {
        // First tap reveals the chrome. The pointerdown itself is NOT stopped
        // (drag-continuation keeps orbiting — camera takeover unchanged); only
        // the synthesized click is swallowed below, so the reveal tap can never
        // follow a background button.
        swallow = { until: now + AMBIENT_SWALLOW_DOWN_MS, pid: /** @type {PointerEvent} */ (e).pointerId };
      }
    } else if (e.type === "pointerdown" && swallow) {
      // A subsequent pointerdown means the wake gesture is finished (e.g. a
      // drag-wake that never synthesized a click); never swallow the new tap.
      swallow = null;
    }
    ctl.activity(now); // wakes from hidden (onShow) or rearms the countdown
  }

  function onPointerEndCapture(e) {
    if (!swallow) return;
    if (e.type === "pointercancel") {
      if (/** @type {PointerEvent} */ (e).pointerId === swallow.pid) swallow = null; // no click follows
      return;
    }
    // Extend the window to just after pointerup: a slow long-press may
    // deliver its click well past the pointerdown window.
    swallow.until = Math.max(swallow.until, performance.now() + AMBIENT_SWALLOW_UP_MS);
  }

  function onClickCapture(e) {
    if (!swallow) return;
    const now = performance.now();
    if (now < swallow.until) {
      // The wake tap's synthesized click: consume it (no theme change, no
      // background button, no focus steal) and drop the pending swallow so
      // the NEXT tap activates normally.
      e.preventDefault();
      e.stopPropagation();
    }
    swallow = null;
  }

  document.addEventListener("pointerdown", onActivity, true);
  document.addEventListener("pointermove", onActivity, true);
  document.addEventListener("wheel", onActivity, true);
  document.addEventListener("keydown", onActivity, true);
  document.addEventListener("pointerup", onPointerEndCapture, true);
  document.addEventListener("pointercancel", onPointerEndCapture, true);
  document.addEventListener("click", onClickCapture, true);

  // Initial reconciliation (boot: Observe is never active yet — no-op, but
  // it keeps mount idempotent against any future early-entry path).
  syncObserve(!!readObserve());

  return {
    syncObserve,
    /** Debug hook / harness seam: reconfigure the idle window mid-session. */
    configure: (v) => ctl.configure(v),
    snapshot() {
      return Object.freeze({
        ...ctl.snapshot(),
        timerArmed: timer !== null,
        chromeHidden: document.body.classList.contains("ambient-hidden"),
        swallowPending: swallow !== null,
        chromeCount: chrome.length,
      });
    },
    dispose() {
      disarm();
      swallow = null;
      document.removeEventListener("pointerdown", onActivity, true);
      document.removeEventListener("pointermove", onActivity, true);
      document.removeEventListener("wheel", onActivity, true);
      document.removeEventListener("keydown", onActivity, true);
      document.removeEventListener("pointerup", onPointerEndCapture, true);
      document.removeEventListener("pointercancel", onPointerEndCapture, true);
      document.removeEventListener("click", onClickCapture, true);
      applyHidden(false);
    },
  };
}

/** Idle window resolution: explicit option > ?ambientIdle= URL param > default. */
function resolveIdleMs(explicit) {
  if (validIdleMs(explicit) && /** @type {number} */ (explicit) > 0) return clampIdleMs(/** @type {number} */ (explicit));
  try {
    const raw = new URLSearchParams(location.search).get("ambientIdle");
    if (raw != null && raw.trim() !== "") {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) return clampIdleMs(n);
    }
  } catch { /* no location (node) — default */ }
  return undefined; // controller applies the default for undefined
}