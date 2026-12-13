// Timeline Scrubber (worm#68): rewind a world's replay log to any Tick N.
//
// The premise from the issue: terrain (`seed`) + the ChronicleEvent log + a
// deterministic tick step are pure functions, so a world is rewoundable. The
// per-run replay log (ui/src/replay.js) records the heading chosen every tick;
// sim.js replays those headings from Tick 0 through the deterministic step, so
// the world you scrub to is — by construction — the world that actually ran.
//
// Non-destructive by design. Entering review freezes the living simulation and
// stashes its exact world state; scrubbing replays into a scratch world and
// copies it into `game` (the renderer reads `game`); leaving review restores the
// live world and resumes. A rewind never loses the run you were watching.
//
// The replay config (`game._runConfig`, captured when the run started) carries
// the world seed + rules AND a live reference to World Scribe's chronicle, so a
// scrubbed sandbox world renders the same decorated cells the live world did.
//
// The controller (createScrubber) is pure — no DOM, no three.js — so
// ui/test/scrubber.test.mjs exercises it against a fake game. mountScrubberUI is
// the thin DOM layer main.js wires up.

import * as sim from "./sim.js";

/**
 * Deep-copy the renderable world fields of a state object. The rng stream is
 * deliberately NOT copied: review never advances the live rng (the sim is
 * frozen), and the replay runs on its own seeded stream.
 * @param {any} src
 */
function snapshotWorld(src) {
  return {
    worm: (src.worm || []).map((s) => ({ x: s.x, y: s.y })),
    foods: (src.foods || []).map((f) => ({ ...f })),
    rocks: (src.rocks || []).map((r) => ({ x: r.x, y: r.y })),
    score: src.score,
    dirIdx: src.dirIdx,
    tick: src.tick,
    gameOver: src.gameOver,
  };
}

/** Copy a world snapshot into a destination state object (in place). */
function copyWorld(dst, snap) {
  dst.worm = snap.worm.map((s) => ({ x: s.x, y: s.y }));
  dst.foods = snap.foods.map((f) => ({ ...f }));
  dst.rocks = snap.rocks.map((r) => ({ x: r.x, y: r.y }));
  dst.score = snap.score;
  dst.dirIdx = snap.dirIdx;
  dst.tick = snap.tick;
  dst.gameOver = snap.gameOver;
}

/**
 * @param {any} game live game object (world fields + replay + _runConfig)
 * @param {{ onRender?: () => void, onSeek?: (tick: number) => void }} [hooks]
 *   onRender: the world was copied into `game` (renderer resyncs).
 *   onSeek: a replay seek happened — every scrub step and the return to live.
 *   worm#125 (A6) uses it to clear event-motivated camera stories: a rewind
 *   must never carry stories from the run it left into the reviewed world.
 */
export function createScrubber(game, hooks = {}) {
  let reviewing = false;
  let reviewTick = 0;
  /** @type {ReturnType<typeof snapshotWorld> | null} */
  let savedLive = null;
  let wasPaused = false;

  const maxTick = () => game.replay.lastTick();

  return {
    get reviewing() { return reviewing; },
    get tick() { return reviewTick; },
    maxTick,

    /** Enter review at `tick` (default: the live head), freezing + stashing it. */
    enterReview(tick = maxTick()) {
      if (!reviewing) {
        savedLive = snapshotWorld(game);
        wasPaused = !!game.paused;
        game.paused = true; // freeze the living sim while we rewind
        reviewing = true;
      }
      return this.scrubTo(tick);
    },

    /** Replay to `tick` and copy that world into `game` for the renderer. */
    scrubTo(tick) {
      if (!reviewing) return reviewTick;
      const t = Math.max(0, Math.min(Math.round(tick), maxTick()));
      reviewTick = t;
      const config = game._runConfig;
      if (config) {
        const world = sim.replayTo(config, game.replay.dirs(), t);
        copyWorld(game, snapshotWorld(world));
      }
      if (hooks.onSeek) hooks.onSeek(t);
      if (hooks.onRender) hooks.onRender();
      return reviewTick;
    },

    /** Leave review: restore the live world and resume the sim. */
    exitReview() {
      if (!reviewing) return false;
      if (savedLive) copyWorld(game, savedLive);
      savedLive = null;
      reviewing = false;
      game.paused = wasPaused; // restore the pre-review pause state
      if (hooks.onSeek) hooks.onSeek(maxTick()); // returning to live is a seek
      if (hooks.onRender) hooks.onRender();
      return true;
    },
  };
}

// ---- DOM layer -------------------------------------------------------------

const MARKER_COLOR = {
  eat: "#34d399",
  death: "#f43f5e",
  respawn: "#38bdf8",
  world: "#f59e0b",
  hop: "#a78bfa",
};

/**
 * Wire the scrubber controller to the HUD elements. Returns { refresh, dispose }.
 * @param {ReturnType<typeof createScrubber>} scrubber
 * @param {any} game
 * @param {Document} [root]
 */
export function mountScrubberUI(scrubber, game, root = document) {
  const slider = /** @type {HTMLInputElement | null} */ (root.getElementById("scrub-slider"));
  const liveBtn = /** @type {HTMLButtonElement | null} */ (root.getElementById("btn-scrub-live"));
  const tickLabel = root.getElementById("scrub-tick");
  const markerLayer = root.getElementById("scrub-markers");

  // Coalesce rapid slider input into one replay per animation frame.
  let pendingTick = null;
  let rafId = 0;
  function flush() {
    rafId = 0;
    if (pendingTick === null) return;
    const t = pendingTick;
    pendingTick = null;
    scrubber.scrubTo(t);
    refresh();
  }

  function refresh() {
    const max = scrubber.maxTick();
    if (slider) {
      slider.max = String(max);
      if (!scrubber.reviewing) slider.value = String(max); // live: pinned to head
    }
    const shown = scrubber.reviewing ? scrubber.tick : max;
    if (tickLabel) {
      tickLabel.textContent = scrubber.reviewing
        ? `Tick ${shown} / ${max} · review`
        : `LIVE · Tick ${max}`;
    }
    if (liveBtn) {
      liveBtn.disabled = !scrubber.reviewing;
      liveBtn.className = scrubber.reviewing ? "w-btn w-btn-primary" : "w-btn";
    }
    renderMarkers(max);
  }

  function renderMarkers(max) {
    if (!markerLayer) return;
    markerLayer.innerHTML = "";
    if (max <= 0) return;
    for (const ev of game.replay.markers()) {
      const dot = document.createElement("span");
      dot.className = "scrub-marker";
      dot.style.left = `${(ev.tick / max) * 100}%`;
      dot.style.background = MARKER_COLOR[ev.type] || "#94a3b8";
      dot.title = `${ev.type} @ tick ${ev.tick}`;
      markerLayer.appendChild(dot);
    }
  }

  if (slider) {
    slider.addEventListener("input", () => {
      const v = Number(slider.value);
      if (!scrubber.reviewing) scrubber.enterReview(v);
      pendingTick = v;
      if (!rafId) rafId = requestAnimationFrame(flush);
      // Immediate label/marker feedback; the replay itself is coalesced.
      refresh();
    });
  }
  if (liveBtn) {
    liveBtn.addEventListener("click", () => {
      scrubber.exitReview();
      refresh();
    });
  }

  // Keep the live head + markers current while the sim runs.
  const timer = setInterval(refresh, 250);
  refresh();

  return {
    refresh,
    dispose() {
      clearInterval(timer);
      if (rafId) cancelAnimationFrame(rafId);
    },
  };
}