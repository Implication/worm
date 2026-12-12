// Spectator free-roam + cross-world hopping (worm#68) + Observe (worm#122).
//
// The issue's second work item: "Freely hop between evolving worlds (CYBER,
// GARDEN, VOLCANO, HALLOWEEN) in spectator Free Cam without interrupting the
// living simulation." The living simulation keeps ticking the whole time — a
// hop only swaps the world's presentation (theme), which applyWorld already
// applies live, so the worm never pauses to change worlds.
//
// Since worm#122 the spectator's camera mode is Observe: one entry/exit in
// this control group runs the seeded cinematic shot sequence (wide hold →
// lateral arc → follow) through the renderer's camera-ownership machine —
// not a second Free Cam. The camera action itself is wired by the app
// (onToggle → voxel3D.setObserve), so this module stays pure: the controller
// only owns the active flag, the world roster and the hops. External state
// changes (Escape, Free Cam taking over, 2D fallback) reconcile through
// setActive(), which never fires hooks — the viewer's own toggle stays the
// only path that reports.
//
// The controller (createSpectator) is pure — no DOM — so ui/test/spectator.
// test.mjs exercises it against a fake game. mountSpectatorUI is the DOM
// layer: it builds the world-hopper buttons from the roster, keeps their
// active state in sync with the live theme, reconciles the Observe flag with
// the renderer, and gates the toggle with clear feedback where Observe is
// unsupported (2D fallback).

/** The four evolving worlds the spectator can hop between (issue-named). */
export const SPECTATOR_WORLDS = ["CYBER", "GARDEN", "VOLCANO", "HALLOWEEN"];

/**
 * @param {any} game live game object (reads game.env.theme for the current world)
 * @param {{
 *   onHop?: (theme: string) => void,
 *   onToggle?: (active: boolean) => void,
 * }} [hooks]
 */
export function createSpectator(game, hooks = {}) {
  let active = false;

  return {
    get active() { return active; },
    worlds: () => SPECTATOR_WORLDS.slice(),
    current: () => game.env.theme,

    /**
     * Toggle spectator Observe. The camera action (entering/leaving the
     * cinematic session) is the app's onToggle hook — the controller never
     * touches the camera or the AI/pilot state directly.
     */
    toggle() {
      active = !active;
      if (hooks.onToggle) hooks.onToggle(active);
      return active;
    },

    /**
     * Reconcile the flag with an external source of truth (the renderer's
     * Observe state) without firing hooks: Escape exits, Free Cam taking
     * over, and the 2D fallback all end Observe outside the button path.
     * @param {boolean} next
     * @returns {boolean} the resulting active state
     */
    setActive(next) {
      active = !!next;
      return active;
    },

    /** Hop to a named world. Returns false for a world outside the roster. */
    hop(theme) {
      if (!SPECTATOR_WORLDS.includes(theme)) return false;
      if (hooks.onHop) hooks.onHop(theme);
      return true;
    },

    /** Cycle to the next (dir=+1) / previous (dir=-1) world in the roster. */
    hopNext(dir = 1) {
      const list = SPECTATOR_WORLDS;
      const i = list.indexOf(game.env.theme);
      const next = list[((i === -1 ? 0 : i) + dir + list.length) % list.length];
      this.hop(next);
      return next;
    },
  };
}

// ---- DOM layer -------------------------------------------------------------

/**
 * Wire the spectator controller to the HUD. Builds the world-hopper buttons
 * from the roster, keeps their active state in sync with the live theme, and
 * reconciles the Observe toggle with the renderer's state.
 * Returns { refresh, dispose }.
 * @param {ReturnType<typeof createSpectator>} spectator
 * @param {any} game
 * @param {Document} [root]
 * @param {{
 *   readObserve?: () => boolean,
 *   observeSupported?: () => boolean,
 * }} [opts] readObserve: the renderer's authoritative Observe state (the
 * toggle reconciles to it every refresh); observeSupported: false marks the
 * toggle unsupported (2D fallback) — dimmed, aria-disabled, and the app's
 * onToggle hook reports why.
 */
export function mountSpectatorUI(spectator, game, root = document, opts = {}) {
  const host = root.getElementById("spectator-worlds");
  const toggleBtn = root.getElementById("btn-spectator");

  // Build the world-hopper buttons once from the roster.
  const buttons = [];
  if (host) {
    host.innerHTML = "";
    for (const world of spectator.worlds()) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "wc-btn spec-world";
      b.dataset.world = world;
      b.textContent = world;
      b.addEventListener("click", () => {
        spectator.hop(world);
        refresh();
      });
      host.appendChild(b);
      buttons.push(b);
    }
  }

  function refresh() {
    const cur = game.env.theme;
    for (const b of buttons) {
      const on = b.dataset.world === cur;
      b.classList.toggle("wc-on", on);
    }
    // Reconcile with the renderer before painting: Escape, Free Cam taking
    // over and the 2D fallback all end Observe outside the button path.
    if (opts.readObserve) spectator.setActive(opts.readObserve());
    const supported = opts.observeSupported ? !!opts.observeSupported() : true;
    if (toggleBtn) {
      toggleBtn.textContent = spectator.active ? "Observe: On" : "Observe: Off";
      toggleBtn.className = spectator.active ? "w-btn w-btn-primary" : "w-btn";
      toggleBtn.setAttribute("aria-disabled", supported ? "false" : "true");
      toggleBtn.title = supported
        ? "Cinematic Observe — seeded wide/arc/follow shots; drag or scroll to take over, Esc to exit"
        : "Observe needs the 3D voxel renderer — unavailable in 2D";
      toggleBtn.classList.toggle("opacity-50", !supported);
      toggleBtn.classList.toggle("cursor-not-allowed", !supported);
    }
  }

  if (toggleBtn) {
    // Clicks always reach the controller; the app's onToggle hook owns the
    // 2D rejection (revert + toast) so the feedback lives in one place.
    toggleBtn.addEventListener("click", () => {
      spectator.toggle();
      refresh();
    });
  }

  // Theme can also change from the world controls / voice — keep the hopper
  // lit, and keep the Observe flag reconciled with the renderer.
  const timer = setInterval(refresh, 400);
  refresh();

  return {
    refresh,
    dispose() { clearInterval(timer); },
  };
}