// Spectator free-roam + cross-world hopping (worm#68).
//
// The issue's second work item: "Freely hop between evolving worlds (CYBER,
// GARDEN, VOLCANO, HALLOWEEN) in spectator Free Cam without interrupting the
// living simulation." The living simulation keeps ticking the whole time — a
// hop only swaps the world's presentation (theme), which applyWorld already
// applies live, so the worm never pauses to change worlds.
//
// Free Cam itself already exists in the renderer (voxel3D.toggleFreeCam); this
// module adds the spectator affordance: a toggle that detaches the camera and a
// world-hopper across the four named worlds, plus cycle-to-next for keyboard /
// gamepad roaming.
//
// The controller (createSpectator) is pure — no DOM — so ui/test/spectator.test.
// mjs exercises it against a fake game. mountSpectatorUI is the DOM layer.

/** The four evolving worlds the spectator can hop between (issue-named). */
export const SPECTATOR_WORLDS = ["CYBER", "GARDEN", "VOLCANO", "HALLOWEEN"];

/**
 * @param {any} game live game object (reads game.env.theme for the current world)
 * @param {{
 *   onHop?: (theme: string) => void,
 *   onToggle?: (active: boolean) => void,
 *   enableFreeCam?: () => void,
 * }} [hooks]
 */
export function createSpectator(game, hooks = {}) {
  let active = false;

  return {
    get active() { return active; },
    worlds: () => SPECTATOR_WORLDS.slice(),
    current: () => game.env.theme,

    /** Toggle spectator mode; entering it detaches the camera (Free Cam on). */
    toggle() {
      active = !active;
      if (active && hooks.enableFreeCam) hooks.enableFreeCam();
      if (hooks.onToggle) hooks.onToggle(active);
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
 * from the roster and keeps their active state in sync with the live theme.
 * Returns { refresh, dispose }.
 * @param {ReturnType<typeof createSpectator>} spectator
 * @param {any} game
 * @param {Document} [root]
 */
export function mountSpectatorUI(spectator, game, root = document) {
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
    if (toggleBtn) {
      toggleBtn.textContent = spectator.active ? "Spectate: On" : "Spectate: Off";
      toggleBtn.className = spectator.active ? "w-btn w-btn-primary" : "w-btn";
    }
  }

  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      spectator.toggle();
      refresh();
    });
  }

  // Theme can also change from the world controls / voice — keep the hopper lit.
  const timer = setInterval(refresh, 400);
  refresh();

  return {
    refresh,
    dispose() { clearInterval(timer); },
  };
}