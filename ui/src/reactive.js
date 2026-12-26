// Theme-native reactive subscriber (worm#348): maps bus events onto per-theme
// scene reactions. Every theme in THEME_REACTIONS defines info/warn/critical
// presets whose weather is guaranteed to sit inside that theme's
// weatherSupport roster, with theme-harmonized fog tints, severity flashes,
// damped camera recoil on warn/critical, and a theme-tinted ground pulse.
import { createEventBus, installDebugHooks } from './eventbus.js';
import { game } from './game.js';
import { showToast } from './toast.js';
import { resolveThemeWeather } from './data.js';
import { syncWeatherHud } from './weather-hud.js';
// Live binding: pickRenderer() assigns voxel3D asynchronously, so reading it
// at reaction time (not at init) is what makes the wiring capture-proof.
import { voxel3D } from './renderer.js';
import { THEME_RIG_PROFILES } from './reactive-palettes.js';

/**
 * @typedef {"head" | "mid" | "tail"} BurstPart
 * @typedef {{ part: BurstPart, n: number, power: number, color: string }} ReactionBurst
 * @typedef {{
 *   weather: string, fog: string, flash: string, mood: string, holdMs: number,
 *   shake?: number, pulse: number, toast: string, bursts: ReactionBurst[],
 *   rig?: { kind: string, power: number, durationMs: number },
 * }} ThemeReaction
 */

// Per-theme reaction table. Invested themes use bespoke moods, native weather,
// cadence and rig profiles; DESERT retains its shipped fallback presets. Bursts
// scale with severity: info = head, warn = head+mid, critical = head+mid+tail.
/** @type {Record<string, { info: ThemeReaction, warn: ThemeReaction, critical: ThemeReaction }>} */
export const THEME_REACTIONS = {
  CYBER: {
    info: {
      weather: "AURORA", fog: "#07101f", flash: "#22d3ee", mood: "CYBER_SIGNAL", holdMs: 4200,
      pulse: 0.45, toast: "INFO event — data aurora", rig: THEME_RIG_PROFILES.CYBER.info,
      bursts: [{ part: "head", n: 6, power: 0.8, color: "#22d3ee" }],
    },
    warn: {
      weather: "METEORS", fog: "#171032", flash: "#a78bfa", mood: "CYBER_SCAN", holdMs: 6800,
      shake: 0.045, pulse: 0.75, toast: "WARN event — neon meteor scan", rig: THEME_RIG_PROFILES.CYBER.warn,
      bursts: [
        { part: "head", n: 12, power: 1.1, color: "#a78bfa" },
        { part: "mid", n: 8, power: 1.0, color: "#22d3ee" },
      ],
    },
    critical: {
      weather: "STORM", fog: "#25082d", flash: "#f43f5e", mood: "CYBER_BLACKOUT", holdMs: 9500,
      shake: 0.08, pulse: 1.15, toast: "CRITICAL event — grid blackout storm", rig: THEME_RIG_PROFILES.CYBER.critical,
      bursts: [
        { part: "head", n: 20, power: 1.4, color: "#f43f5e" },
        { part: "mid", n: 16, power: 1.3, color: "#22d3ee" },
        { part: "tail", n: 16, power: 1.3, color: "#a78bfa" },
      ],
    },
  },
  GARDEN: {
    info: {
      weather: "PETALS", fog: "#241d22", flash: "#f9a8d4", mood: "GARDEN_BLOOM", holdMs: 6200,
      pulse: 0.5, toast: "INFO event — blossom bloom", rig: THEME_RIG_PROFILES.GARDEN.info,
      bursts: [
        { part: "head", n: 7, power: 0.8, color: "#f9a8d4" },
        { part: "mid", n: 5, power: 0.7, color: "#fbbf24" },
      ],
    },
    warn: {
      weather: "RAIN", fog: "#14201c", flash: "#86efac", mood: "GARDEN_RAIN", holdMs: 9200,
      shake: 0.04, pulse: 0.75, toast: "WARN event — garden rain", rig: THEME_RIG_PROFILES.GARDEN.warn,
      bursts: [
        { part: "head", n: 11, power: 1.0, color: "#56a082" },
        { part: "mid", n: 8, power: 0.9, color: "#34d399" },
      ],
    },
    critical: {
      weather: "METEORS", fog: "#0e1718", flash: "#fbbf24", mood: "GARDEN_STORM", holdMs: 13000,
      shake: 0.075, pulse: 1.1, toast: "CRITICAL event — jade meteor over the lanterns", rig: THEME_RIG_PROFILES.GARDEN.critical,
      bursts: [
        { part: "head", n: 18, power: 1.3, color: "#6ee7b7" },
        { part: "mid", n: 14, power: 1.2, color: "#f9a8d4" },
        { part: "tail", n: 14, power: 1.2, color: "#fbbf24" },
      ],
    },
  },
  VOLCANO: {
    info: {
      weather: "EMBERFALL", fog: "#442936", flash: "#fbbf59", mood: "VOLCANO_EMBER", holdMs: 5200,
      pulse: 0.5, toast: "INFO event — hearth embers", rig: THEME_RIG_PROFILES.VOLCANO.info,
      bursts: [
        { part: "head", n: 8, power: 0.9, color: "#fbbf59" },
        { part: "mid", n: 6, power: 0.8, color: "#f97316" },
      ],
    },
    warn: {
      weather: "ASHFALL", fog: "#514859", flash: "#c9cf8e", mood: "VOLCANO_ASH", holdMs: 8400,
      shake: 0.05, pulse: 0.8, toast: "WARN event — sulfur ashfall", rig: THEME_RIG_PROFILES.VOLCANO.warn,
      bursts: [
        { part: "head", n: 13, power: 1.1, color: "#b9b2c8" },
        { part: "mid", n: 10, power: 1.0, color: "#d6c26a" },
      ],
    },
    critical: {
      weather: "LAVARAIN", fog: "#542a2c", flash: "#ff5a1f", mood: "VOLCANO_ERUPTION", holdMs: 12000,
      shake: 0.11, pulse: 1.25, toast: "CRITICAL event — eruption surge", rig: THEME_RIG_PROFILES.VOLCANO.critical,
      bursts: [
        { part: "head", n: 22, power: 1.5, color: "#ff5a1f" },
        { part: "mid", n: 18, power: 1.4, color: "#fde047" },
        { part: "tail", n: 18, power: 1.4, color: "#f97316" },
      ],
    },
  },
  ARCTIC: {
    info: {
      weather: "AURORA", fog: "#0d1b2a", flash: "#67e8f9", mood: "ARCTIC_AURORA", holdMs: 5800,
      pulse: 0.45, toast: "INFO event — polar aurora ribbon", rig: THEME_RIG_PROFILES.ARCTIC.info,
      bursts: [
        { part: "head", n: 7, power: 0.8, color: "#a7f3d0" },
        { part: "mid", n: 6, power: 0.8, color: "#c4b5fd" },
      ],
    },
    warn: {
      weather: "SNOW", fog: "#d6eafa", flash: "#e0f2fe", mood: "ARCTIC_WHITEOUT", holdMs: 8800,
      shake: 0.045, pulse: 0.75, toast: "WARN event — ice spindrift", rig: THEME_RIG_PROFILES.ARCTIC.warn,
      bursts: [
        { part: "head", n: 12, power: 1.1, color: "#e0f2fe" },
        { part: "mid", n: 9, power: 1.0, color: "#bae6fd" },
      ],
    },
    critical: {
      weather: "SNOWSTORM", fog: "#dceaf5", flash: "#38bdf8", mood: "ARCTIC_BLIZZARD", holdMs: 11800,
      shake: 0.09, pulse: 1.15, toast: "CRITICAL event — blue ice blizzard", rig: THEME_RIG_PROFILES.ARCTIC.critical,
      bursts: [
        { part: "head", n: 20, power: 1.4, color: "#0ea5e9" },
        { part: "mid", n: 16, power: 1.3, color: "#38bdf8" },
        { part: "tail", n: 16, power: 1.3, color: "#7dd3fc" },
      ],
    },
  },
  DESERT: {
    info: {
      weather: "EMBERFALL", fog: "#381207", flash: "#fbbf24", mood: "THINKING", holdMs: 7000,
      pulse: 0.6, toast: "INFO event — golden shimmer",
      bursts: [
        { part: "head", n: 9, power: 1.0, color: "#fbbf24" },
        { part: "mid", n: 7, power: 0.9, color: "#fb923c" },
      ],
    },
    warn: {
      weather: "ASHFALL", fog: "#6b5a3e", flash: "#d6a35c", mood: "STRAINED", holdMs: 11000,
      shake: 0.06, pulse: 0.9, toast: "WARN event — dusty ochre squall",
      bursts: [
        { part: "head", n: 13, power: 1.2, color: "#b45309" },
        { part: "mid", n: 10, power: 1.1, color: "#d6a35c" },
      ],
    },
    critical: {
      weather: "LAVARAIN", fog: "#3d0f0a", flash: "#dc2626", mood: "INFERNO", holdMs: 15000,
      shake: 0.11, pulse: 1.3, toast: "CRITICAL event — crimson heat surge",
      bursts: [
        { part: "head", n: 24, power: 1.5, color: "#dc2626" },
        { part: "mid", n: 20, power: 1.4, color: "#ff6a2a" },
        { part: "tail", n: 20, power: 1.4, color: "#fbbf24" },
      ],
    },
  },
  DUSK: {
    info: {
      weather: "FIREFLIES", fog: "#271d3a", flash: "#fbbf24", mood: "DUSK_FIREFLIES", holdMs: 7400,
      pulse: 0.5, toast: "INFO event — firefly bloom", rig: THEME_RIG_PROFILES.DUSK.info,
      bursts: [
        { part: "head", n: 8, power: 0.8, color: "#fbbf24" },
        { part: "mid", n: 6, power: 0.8, color: "#fde68a" },
      ],
    },
    warn: {
      weather: "WETFOG", fog: "#464059", flash: "#c4b5fd", mood: "DUSK_MIST", holdMs: 10600,
      shake: 0.05, pulse: 0.8, toast: "WARN event — luminous mist", rig: THEME_RIG_PROFILES.DUSK.warn,
      bursts: [
        { part: "head", n: 12, power: 1.1, color: "#c4b5fd" },
        { part: "mid", n: 9, power: 1.0, color: "#fda4af" },
      ],
    },
    critical: {
      weather: "EERIE", fog: "#201e33", flash: "#a855f7", mood: "DUSK_BELL", holdMs: 14200,
      shake: 0.10, pulse: 1.2, toast: "CRITICAL event — belltower bell", rig: THEME_RIG_PROFILES.DUSK.critical,
      bursts: [
        { part: "head", n: 20, power: 1.4, color: "#8b5cf6" },
        { part: "mid", n: 16, power: 1.3, color: "#c89098" },
        { part: "tail", n: 16, power: 1.3, color: "#fbbf24" },
      ],
    },
  },
  CHRISTMAS: {
    info: {
      weather: "AURORA", fog: "#0b1a1c", flash: "#6ee7b7", mood: "CHRISTMAS_AURORA", holdMs: 6600,
      pulse: 0.5, toast: "INFO event — festive aurora", rig: THEME_RIG_PROFILES.CHRISTMAS.info,
      bursts: [
        { part: "head", n: 8, power: 0.8, color: "#fbbf24" },
        { part: "mid", n: 6, power: 0.8, color: "#34d399" },
      ],
    },
    warn: {
      weather: "NIGHT", fog: "#071022", flash: "#fbbf24", mood: "CHRISTMAS_HEARTH", holdMs: 9800,
      shake: 0.045, pulse: 0.8, toast: "WARN event — hearth glow through the village night", rig: THEME_RIG_PROFILES.CHRISTMAS.warn,
      bursts: [
        { part: "head", n: 12, power: 1.1, color: "#f8fafc" },
        { part: "mid", n: 9, power: 1.0, color: "#fbbf24" },
      ],
    },
    critical: {
      weather: "SNOWSTORM", fog: "#1b2836", flash: "#dc2626", mood: "CHRISTMAS_GALE", holdMs: 13600,
      shake: 0.10, pulse: 1.2, toast: "CRITICAL event — alpine gale", rig: THEME_RIG_PROFILES.CHRISTMAS.critical,
      bursts: [
        { part: "head", n: 20, power: 1.4, color: "#dc2626" },
        { part: "mid", n: 16, power: 1.3, color: "#fbbf24" },
        { part: "tail", n: 16, power: 1.3, color: "#f8fafc" },
      ],
    },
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

// Keep the HUD honest: the weather pill, its menu selection and the per-theme
// gating follow scene state through the worm#201 single sync, plus the pop-glow.
function syncWeatherPill(weather, theme) {
  syncWeatherHud(weather, theme);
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
  let baseline = null;   // { theme, weather, fog } captured on enable, restored on disable
  let lastEvent = null;
  let reactions = 0;
  let moodTimer = 0;     // holds the severity mood, then fades back to theme
  let heldMood = null;   // the mood THIS reaction set (self-clear guard)

  function captureBaseline() {
    const v = vox();
    baseline = {
      // The theme is part of the baseline: weather/fog are theme-scoped, so a
      // restore must never cross a theme switch (worm#348).
      theme: g.env.theme,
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
      // Theme switched while reactions were held: the captured weather/fog
      // belong to the OLD theme — restoring them would leave stale, possibly
      // unsupported weather on the new world (applyWorld's own hop guard
      // would resolve it anyway). The held mood is still ours to clear.
      if (baseline.theme === g.env.theme) {
        g.env.weather = baseline.weather;
        syncWeatherPill(baseline.weather, g.env.theme);
        if (v && v.scene && v.scene.fog && baseline.fog) v.scene.fog.color.set(baseline.fog);
      }
      clearTimeout(moodTimer);
      // Only clear a mood THIS reaction set — a dream sweep (or a newer
      // reaction) may own the blend now.
      if (v && v.setMood && heldMood && v.mood && v.mood.id === heldMood) v.setMood(null);
      heldMood = null;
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
    if (evt.source === "dream" || g.dream) return;
    // Theme moved since the baseline capture: the old theme's weather/fog are
    // not this world's state — drop the stale baseline so the next capture (and
    // any later restore) is scoped to the active theme (worm#348).
    if (baseline && baseline.theme !== g.env.theme) baseline = null;
    // Unknown themes fall back to the CYBER presets; their weathers are
    // roster-free-safe (themes without weatherSupport accept everything).
    const table = THEME_REACTIONS[g.env.theme] || THEME_REACTIONS.CYBER;
    const r = table[evt.severity] || table.info;
    const v = vox();
    if (!v || !v.scene) return;            // 2D fallback — nothing to drive
    if (!baseline) captureBaseline();
    // Never trigger a weather outside the theme's roster (worm#348
    // non-goal): resolve to the theme's own front if a table entry ever drifts.
    const weather = resolveThemeWeather(g.env.theme, r.weather);
    if (weather && g.env.weather !== weather) {
      g.env.weather = weather;
      syncWeatherPill(weather, g.env.theme);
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
    if (r.rig && v.reactRig) v.reactRig(g.env.theme, r.rig);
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
    // Theme-tinted arena ground pulse (worm#348): a subtle wave around the
    // head, scaled by severity. The sandbox floor carries its reactive wash
    // through the mood blend instead (updateSandMoodTint), so skip it there.
    if (r.pulse && !g.sandbox && g.worm && g.worm.length && v.pulseGround) {
      const h = g.worm[0];
      v.pulseGround(h.x, h.y, r.pulse);
    }
    // Damped camera recoil on warn/critical (worm#348).
    if (r.shake && v.kick) v.kick(r.shake);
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
