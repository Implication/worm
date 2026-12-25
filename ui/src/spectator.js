// Spectator free-roam + cross-world hopping (worm#68) + Observe (worm#122).

/** The evolving worlds the spectator can hop between (issue-named). */
export const SPECTATOR_WORLDS = ["CYBER", "GARDEN", "VOLCANO", "DUSK", "CHRISTMAS", "ARCTIC"];
export const OBSERVE_ROTATION_MS = 30_000;

/**
 * @param {any} game live game object (reads game.env.theme for the current world)
 * @param {{
 *   onHop?: (theme: string) => void,
 *   onToggle?: (active: boolean) => void,
 * }} [hooks]
 * @param {{ rotationMs?: number, locked?: boolean }} [opts] automatic Observe
 * rotation cadence in milliseconds; zero disables it, locked pins the current world
 */
export function createSpectator(game, hooks = {}, opts = {}) {
  let active = false;
  let rotationMs = Number.isFinite(opts.rotationMs) && opts.rotationMs >= 0
    ? opts.rotationMs : OBSERVE_ROTATION_MS;
  let rotationLocked = opts.locked === true;
  let lastRotationAt = null;
  let rotationTheme = game.env.theme;

  function resetRotation(now) {
    lastRotationAt = Number.isFinite(now) ? now : null;
    rotationTheme = game.env.theme;
  }

  return {
    get active() { return active; },
    get rotationMs() { return rotationMs; },
    get rotationLocked() { return rotationLocked; },
    worlds: () => SPECTATOR_WORLDS.slice(),
    current: () => game.env.theme,

    /**
     * Toggle spectator Observe. The camera action (entering/leaving the
     * cinematic session) is the app's onToggle hook — the controller never
     * touches the camera or the AI/pilot state directly.
     */
    toggle(now = undefined) {
      active = !active;
      resetRotation(now);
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
    setActive(next, now = undefined) {
      const nextActive = !!next;
      if (active !== nextActive) resetRotation(now);
      active = nextActive;
      return active;
    },

    /** Advance the automatic tour using an injected millisecond clock. */
    tick(now) {
      if (!Number.isFinite(now)) return null;
      if (rotationTheme !== game.env.theme) {
        rotationTheme = game.env.theme;
        lastRotationAt = now;
      }
      if (!active || rotationLocked || rotationMs <= 0) return null;
      if (lastRotationAt === null || now < lastRotationAt) {
        lastRotationAt = now;
        return null;
      }
      if (now - lastRotationAt < rotationMs) return null;
      return this.hopNext(1, now);
    },

    /** Change cadence or lock the current world without leaving Observe. */
    configure(patch = {}) {
      if (Number.isFinite(patch.rotationMs) && patch.rotationMs >= 0) rotationMs = patch.rotationMs;
      if (typeof patch.locked === "boolean") rotationLocked = patch.locked;
      resetRotation(null);
      return { rotationMs, locked: rotationLocked };
    },

    toggleRotationLock(now = undefined) {
      rotationLocked = !rotationLocked;
      resetRotation(now);
      return rotationLocked;
    },

    /** Hop to a named world. Returns false for a world outside the roster. */
    hop(theme, now = undefined) {
      if (!SPECTATOR_WORLDS.includes(theme)) return false;
      if (hooks.onHop) hooks.onHop(theme);
      resetRotation(now);
      return true;
    },

    /** Cycle to the next (dir=+1) / previous (dir=-1) world in the roster. */
    hopNext(dir = 1, now = undefined) {
      const list = SPECTATOR_WORLDS;
      const i = list.indexOf(game.env.theme);
      const next = list[((i === -1 ? 0 : i) + dir + list.length) % list.length];
      this.hop(next, now);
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
  const rotationBtn = root.getElementById("btn-observe-rotation");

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
        spectator.hop(world, performance.now());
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
    if (rotationBtn) {
      rotationBtn.textContent = spectator.rotationLocked ? "Rotate: Locked" : "Rotate: On";
      rotationBtn.classList.toggle("wc-on", !spectator.rotationLocked);
      rotationBtn.setAttribute("aria-pressed", String(!spectator.rotationLocked));
      rotationBtn.title = spectator.rotationLocked
        ? "Automatic theme rotation is locked to the current world"
        : `Tour worlds automatically every ${Math.round(spectator.rotationMs / 1000)}s while Observe is active`;
    }
  }

  if (rotationBtn) {
    rotationBtn.addEventListener("click", () => {
      spectator.toggleRotationLock(performance.now());
      refresh();
    });
  }

  if (toggleBtn) {
    // Clicks always reach the controller; the app's onToggle hook owns the
    // 2D rejection (revert + toast) so the feedback lives in one place.
    toggleBtn.addEventListener("click", () => {
      spectator.toggle(performance.now());
      refresh();
    });
  }

  // Theme can also change from the world controls / voice — keep the hopper
  // lit, and keep the Observe flag reconciled with the renderer.
  const timer = setInterval(() => {
    refresh();
    spectator.tick(performance.now());
  }, 400);
  refresh();

  return {
    refresh,
    dispose() { clearInterval(timer); },
  };
}