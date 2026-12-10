// CYBER-first reactive subscriber: maps bus events onto scene reactions
// through state the renderer already owns. Default OFF — while off, events
// still log but the world stays put until window.__reactiveToggle(true).
//
// Reactions are deliberately loud: the headline is a whole-world palette
// morph (renderer mood blend — violet/ember/red per severity), stacked with
// unmistakable weather (glowing lava rain, white snowfall, rising aurora), a
// colored screen-flash overlay, a toast, a HUD pill pop, and dust bursts
// (power >= 0.9 kicks the floor ripple). A subtle reaction is invisible
// against the RAIN baseline — that was the first iteration's flaw.
//
// Future source adapter (not built yet): a cluster webhook poller would
// normalize alerts to {source:'cluster', severity, payload} and call
// bus.emit() — subscribers and the bounded log need no changes.
import { createEventBus, installDebugHooks } from './eventbus.js';
import { game } from './game.js';
import { showToast } from './toast.js';
// Live binding: pickRenderer() assigns voxel3D asynchronously, so reading it
// at reaction time (not at init) is what makes the wiring capture-proof.
import { voxel3D } from './renderer.js';

// Reaction presets. `weather` keys must exist in WEATHER_REGISTRY (the
// renderer re-applies weather per frame, so particles/fog-density/lightning
// follow automatically). `mood` keys must exist in MOODS — the renderer then
// morphs the whole world's palette toward the severity color (violet/ember/
// red) for `holdMs` before fading back to the theme. `fog` tints scene.fog.color
// on top of the theme's own fog. `bursts` fire dust shockwaves at worm body
// parts (power >= 0.9 also triggers the floor ripple). `flash` colors the
// screen-edge overlay.
const REACTIONS = {
  critical: {
    weather: "LAVARAIN", fog: "#4a0e1c", flash: "#ff2a3c", mood: "INFERNO", holdMs: 15000,
    toast: "CRITICAL event — lava rain inbound",
    bursts: [
      { part: "head", n: 24, power: 1.5, color: "#ff4d5e" },
      { part: "mid", n: 20, power: 1.4, color: "#ff8a3c" },
      { part: "tail", n: 20, power: 1.4, color: "#ff4d5e" },
    ],
  },
  warn: {
    weather: "SNOW", fog: "#2a1245", flash: "#a78bfa", mood: "STRAINED", holdMs: 11000,
    toast: "WARN event — snowfall front",
    bursts: [{ part: "head", n: 14, power: 1.2, color: "#a78bfa" }],
  },
  info: {
    weather: "AURORA", fog: "#0e2a33", flash: "#22d3ee", mood: "THINKING", holdMs: 7000,
    toast: "INFO event — aurora drift",
    bursts: [{ part: "head", n: 8, power: 1.0, color: "#22d3ee" }],
  },
};

// Screen-edge flash: transparent center, severity color at the rim, so the
// scene stays readable while the flash is unmistakable. Created lazily.
function flashOverlay(color) {
  let el = document.getElementById("reactive-flash");
  if (!el) {
    el = document.createElement("div");
    el.id = "reactive-flash";
    el.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:40;opacity:0;";
    document.body.appendChild(el);
  }
  el.style.background = `radial-gradient(ellipse at center, transparent 30%, ${color} 100%)`;
  if (el.animate) el.animate([{ opacity: 0.55 }, { opacity: 0 }], { duration: 900, easing: "ease-out" });
}

// Keep the HUD honest: the weather pill and its pop-glow follow scene state.
function syncWeatherPill(weather) {
  const pill = document.getElementById("pill-weather");
  if (pill) pill.textContent = weather;
  const pills = document.getElementById("world-pills");
  if (pills) {
    pills.classList.remove("pop-glow");
    void pills.offsetWidth;
    pills.classList.add("pop-glow");
  }
}

/**
 * @param {{ game?: any, voxel3D?: any, bus?: any }} [opts]
 */
export function initReactive(opts = {}) {
  const g = opts.game || game;
  const bus = opts.bus || createEventBus();
  const injected = opts.voxel3D || null;
  const vox = () => injected || voxel3D;

  let enabled = false;
  let baseline = null;   // { weather, fog } captured on enable, restored on disable
  let lastEvent = null;
  let reactions = 0;
  let moodTimer = 0;     // holds the severity mood, then fades back to theme
  let heldMood = null;   // the mood THIS reaction set (self-clear guard)

  function captureBaseline() {
    const v = vox();
    baseline = {
      weather: g.env.weather,
      fog: v && v.scene && v.scene.fog ? "#" + v.scene.fog.color.getHexString() : null,
    };
  }

  function restoreBaseline() {
    if (!baseline) return;
    const v = vox();
    // A dream sweep (worm#67) owns the morph while it holds — its resolve
    // restores the true baseline. A reactive capture taken mid-sweep would
    // stomp the sweep's weather; skip the restore and let the sweep land.
    if (!g.dream) {
      g.env.weather = baseline.weather;
      syncWeatherPill(baseline.weather);
      if (v && v.scene && v.scene.fog && baseline.fog) v.scene.fog.color.set(baseline.fog);
      clearTimeout(moodTimer);
      if (v && v.setMood) v.setMood(null);
    }
    baseline = null;
    syncFrame();
  }

  // The renderer applies weather looks (rain count, fog density) inside its
  // rAF-driven render(); headless/probe environments may not tick rAF, so
  // push one frame here to make the reaction observable immediately.
  function syncFrame() {
    const v = vox();
    if (v && v.render) v.render(performance.now(), 1 / 60);
  }

  function react(evt) {
    lastEvent = evt;
    if (!enabled) return;                  // OFF: the bus logged it; the world ignores it
    // Dream events (worm#67) own the morph: the bus still logs them, but
    // reactive reactions never touch a dream-sourced event — not mid-sweep
    // (g.dream holds) and not on resolve (the dream's own baseline swap
    // lands cleanly instead of being re-stacked with AURORA/THINKING).
    if (evt.source === "dream" || g.dream) return;
    if (g.env.theme !== "CYBER") return;   // CYBER-first; other themes subscribe later
    const r = REACTIONS[evt.severity] || REACTIONS.info;
    const v = vox();
    if (!v || !v.scene) return;            // 2D fallback — nothing to drive
    if (!baseline) captureBaseline();
    if (r.weather && g.env.weather !== r.weather) {
      g.env.weather = r.weather;
      syncWeatherPill(r.weather);
    }
    if (r.fog) v.scene.fog.color.set(r.fog);
    // World-color morph: the headline reaction — the whole palette slides
    // toward the severity mood and holds, then fades back to the theme.
    if (r.mood && v.setMood) {
      v.setMood(r.mood);
      heldMood = r.mood;
      clearTimeout(moodTimer);
      moodTimer = setTimeout(() => {
        const vx = vox();
        // Only clear the mood if it is still ours — a dream sweep (or a newer
        // reaction) may own the blend now; clobbering it would cut a sweep
        // short mid-hold.
        if (vx && vx.setMood && vx.mood && vx.mood.id === heldMood) vx.setMood(null);
        heldMood = null;
      }, r.holdMs);
    }
    if (g.worm && g.worm.length && r.bursts) {
      const parts = {
        head: g.worm[0],
        mid: g.worm[Math.floor(g.worm.length / 2)],
        tail: g.worm[g.worm.length - 1],
      };
      for (const b of r.bursts) {
        const p = parts[b.part] || parts.head;
        v.burst(p.x, p.y, b.color, b.n, b.power);
      }
    }
    flashOverlay(r.flash);
    showToast(r.toast);
    syncFrame();
    reactions++;
  }

  bus.subscribe(null, react); // all sources; severity picks the reaction
  installDebugHooks(bus);

  window.__reactiveToggle = (on) => {
    const next = !!on;
    if (next !== enabled) {
      enabled = next;
      if (enabled) captureBaseline(); else restoreBaseline();
    }
    return window.__reactiveState();
  };
  window.__reactiveState = () => {
    const v = vox();
    return {
      enabled,
      theme: g.env.theme,
      weather: g.env.weather,
      mood: v && v.mood ? v.mood : null,
      lastEvent,
      reactions,
    };
  };
  return { bus, toggle: window.__reactiveToggle, state: window.__reactiveState };
}