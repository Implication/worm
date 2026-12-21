// Timeline Scrubber (worm#68): rewind a world's replay log to any Tick N.
// worm#150 extends the same controller with a HISTORY source: a validated
// portable replay envelope reviewed in isolation — the live session is stashed
// on entry and restored exactly on exit (world fields AND the render context
// the terrain reads), so reviewing a past moment never rewinds the live world.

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
  /** @type {{seed:number, obstacles:string, chron:any, arch:any, ledger:any} | null} */
  let savedRender = null;
  let wasPaused = false;
  /**
   * worm#150: the loaded historical envelope source (validated plain data).
   * Lives only inside a review session — exitReview clears it so the live run
   * log is always the source again after the excursion.
   * @type {{dirs:number[], end:number, events:any[], simConfig:any,
   *   render:{seed:number, obstacles:string, chron:any, arch:any, ledger:any}} | null}
   */
  let history = null;

  // Active source: the loaded history envelope, else the live run log.
  function activeSource() {
    if (history) {
      return {
        dirs: history.dirs,
        config: history.simConfig,
        end: () => history.end,
        markers: () => history.events.filter((e) => e.type !== "run"),
      };
    }
    return {
      dirs: game.replay.dirs(),
      config: game._runConfig,
      end: () => game.replay.lastTick(),
      markers: () => game.replay.markers(),
    };
  }

  const maxTick = () => activeSource().end();

  // Render context: the fields the renderer + sensors read for terrain
  // (seed, district dial, chronicle/arch/ledger refs). Only the HISTORY
  // excursion swaps them — a same-run rewind keeps the live context by
  // definition, so the stash/restore exists solely for history reviews.
  function liveRender() {
    return {
      seed: game.seed,
      obstacles: game.env ? game.env.obstacles : undefined,
      chron: game.chron,
      arch: game.arch,
      ledger: game.ledger,
    };
  }
  function applyRender(ctx) {
    game.seed = ctx.seed;
    if (game.env) game.env.obstacles = ctx.obstacles;
    game.chron = ctx.chron;
    game.arch = ctx.arch;
    game.ledger = ctx.ledger;
  }

  const api = {
    get reviewing() { return reviewing; },
    get tick() { return reviewTick; },
    /** "history" while an envelope source is loaded, "run" for the live log. */
    get mode() { return history ? "history" : "run"; },
    get historyLoaded() { return !!history; },
    maxTick,
    markers: () => activeSource().markers(),

    /**
     * Load a validated historical envelope as the review source (worm#150).
     * Refuses while a review is running — swapping the source mid-review
     * would silently mix two worlds; exit first, then load.
     * @returns {boolean} true when the source was accepted
     */
    loadHistory(h) {
      if (reviewing) return false;
      if (!h || !Array.isArray(h.dirs) || !h.simConfig || !h.render) return false;
      history = {
        dirs: h.dirs,
        end: Math.max(0, Math.round(Number(h.end)) || 0),
        events: Array.isArray(h.events) ? h.events : [],
        simConfig: h.simConfig,
        render: h.render,
      };
      return true;
    },

    /** Enter review at `tick` (default: the active head), freezing + stashing it. */
    enterReview(tick = maxTick()) {
      if (!reviewing) {
        savedLive = snapshotWorld(game);
        wasPaused = !!game.paused;
        game.paused = true; // freeze the living sim while we rewind
        reviewing = true;
        if (history) {
          // Historical excursion: stash the live render context, swap in the
          // envelope's (the terrain the reviewed world was played on).
          savedRender = liveRender();
          applyRender(history.render);
        }
      }
      return this.scrubTo(tick);
    },

    /** Replay to `tick` and copy that world into `game` for the renderer. */
    scrubTo(tick) {
      if (!reviewing) return reviewTick;
      const src = activeSource();
      const t = Math.max(0, Math.min(Math.round(tick), src.end()));
      reviewTick = t;
      const config = src.config;
      if (config) {
        const world = sim.replayTo(config, src.dirs, t);
        copyWorld(game, snapshotWorld(world));
      }
      if (hooks.onSeek) hooks.onSeek(t);
      if (hooks.onRender) hooks.onRender();
      return reviewTick;
    },

    /** Leave review: restore the live world + render context and resume. */
    exitReview() {
      if (!reviewing) return false;
      if (savedLive) copyWorld(game, savedLive);
      if (savedRender) applyRender(savedRender);
      savedLive = null;
      savedRender = null;
      reviewing = false;
      history = null; // the excursion is over: the live run log is the source
      game.paused = wasPaused; // restore the pre-review pause state
      if (hooks.onSeek) hooks.onSeek(maxTick()); // returning to live is a seek
      if (hooks.onRender) hooks.onRender();
      return true;
    },
  };
  game.scrubber = api;
  return api;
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
      // worm#150: a history excursion reads "history", a same-run rewind "review".
      const mode = scrubber.mode === "history" ? "history" : "review";
      tickLabel.textContent = scrubber.reviewing
        ? `Tick ${shown} / ${max} · ${mode}`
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
    // Markers come from the ACTIVE source: the live log, or a loaded history
    // envelope's public beats (worm#150).
    for (const ev of scrubber.markers()) {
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