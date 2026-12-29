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
import { SIGNAL_REACTIONS, SIGNAL_TAXONOMY } from './reaction-signals.js';

const SEVERITY_RANK = { info: 1, warn: 2, critical: 3 };
const HISTORY_CAP = 12;

function severityRank(sev) {
  return SEVERITY_RANK[sev] || 1;
}

function eventDetail(evt, reaction) {
  const p = evt.payload || {};
  if (typeof p.detail === "string" && p.detail.trim()) return p.detail.trim();
  if (typeof p.note === "string" && p.note.trim()) return p.note.trim();
  if (typeof p.tier === "string" && p.workers !== undefined) {
    return `${p.engine || evt.source || "llm"}: ${p.tier} (${p.workers} workers)`;
  }
  return reaction.toast;
}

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

/** Resolve a signal-specific reaction on top of the theme's native palette. */
function reactionFor(evt, table) {
  const preset = SIGNAL_REACTIONS[evt.payload?.signal];
  const base = table[preset?.baseSeverity || evt.severity] || table.info;
  if (!preset) return base;

  const { baseSeverity, burstParts, ...overrides } = preset;
  const bursts = burstParts.map((part, index) => {
    const source = base.bursts.find((burst) => burst.part === part)
      || base.bursts[index % base.bursts.length];
    return { ...source, part };
  });
  return { ...base, ...overrides, bursts };
}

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
  let expiryTimer = 0;   // single timer tracking the soonest active reaction expiry
  let heldMood = null;   // the mood THIS reaction set (self-clear guard)
  const activeEvents = new Map(); // key -> active reaction entry
  const history = [];             // recent events (newest first, capped)
  const listeners = new Set();

  function notify() {
    if (listeners.size === 0) return;
    const snap = window.__reactiveState();
    for (const fn of listeners) {
      try { fn(snap); } catch (_) { /* ignore UI subscriber errors */ }
    }
  }

  function pruneExpired(now = Date.now()) {
    let removed = false;
    for (const [k, entry] of activeEvents.entries()) {
      if (entry.expiresAt <= now) {
        activeEvents.delete(k);
        removed = true;
      }
    }
    return removed;
  }

  function sortedActive(now = Date.now()) {
    pruneExpired(now);
    return Array.from(activeEvents.values()).sort((a, b) =>
      (b.rank - a.rank) || (b.startedAt - a.startedAt)
    );
  }

  function scheduleExpiry(now = Date.now()) {
    clearTimeout(expiryTimer);
    expiryTimer = 0;
    if (activeEvents.size === 0) return;
    let soonest = Infinity;
    for (const entry of activeEvents.values()) {
      if (entry.expiresAt < soonest) soonest = entry.expiresAt;
    }
    const delay = Math.max(10, soonest - now);
    const targetTime = soonest;
    expiryTimer = setTimeout(() => {
      const nowTick = Math.max(Date.now(), targetTime);
      const prevTop = sortedActive(targetTime - 1)[0] || null;
      pruneExpired(nowTick);
      const nextList = sortedActive(nowTick);
      const nextTop = nextList[0] || null;
      if (nextTop && (!prevTop || nextTop.key !== prevTop.key)) {
        applySceneReaction(nextTop.evt, nextTop.reaction, false);
      } else if (!nextTop) {
        clearSceneReaction();
      }
      scheduleExpiry(nowTick);
      notify();
    }, delay);
  }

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
    clearTimeout(expiryTimer);
    expiryTimer = 0;
    activeEvents.clear();
    if (!baseline) { notify(); return; }
    const v = vox();
    // A dream sweep (worm#67) owns the morph while it holds — its resolve
    // restores the true baseline. A reactive capture taken mid-sweep would
    // stomp the sweep's weather; skip the restore and let the sweep land.
    if (!g.dream) {
      if (baseline.theme === g.env.theme) {
        g.env.weather = baseline.weather;
        syncWeatherPill(baseline.weather, g.env.theme);
        if (v && v.scene && v.scene.fog && baseline.fog) v.scene.fog.color.set(baseline.fog);
      }
      if (v && v.setMood && heldMood && v.mood && v.mood.id === heldMood) v.setMood(null);
      heldMood = null;
    }
    baseline = null;
    syncFrame();
    notify();
  }

  // The renderer applies weather looks (rain count, fog density) inside its
  // rAF-driven render(); headless/probe environments may not tick rAF, so
  // push one frame here to make the reaction observable immediately.
  function syncFrame() {
    const v = vox();
    if (v && v.render) v.render(performance.now(), 1 / 60);
  }

  function clearSceneReaction() {
    const v = vox();
    if (v && v.setMood && heldMood && v.mood && v.mood.id === heldMood) v.setMood(null);
    heldMood = null;
    if (baseline && !g.dream && baseline.theme === g.env.theme) {
      g.env.weather = baseline.weather;
      syncWeatherPill(baseline.weather, g.env.theme);
      if (v && v.scene && v.scene.fog && baseline.fog) v.scene.fog.color.set(baseline.fog);
      syncFrame();
    }
  }

  function applySceneReaction(evt, r, withImpact = true) {
    const v = vox();
    if (!v || !v.scene) return false;
    if (!baseline) captureBaseline();
    const weather = resolveThemeWeather(g.env.theme, r.weather);
    if (weather && g.env.weather !== weather) {
      g.env.weather = weather;
      syncWeatherPill(weather, g.env.theme);
    }
    if (r.fog) v.scene.fog.color.set(r.fog);
    if (r.mood && v.setMood) {
      v.setMood(r.mood);
      heldMood = r.mood;
    }
    if (r.rig && v.reactRig) v.reactRig(g.env.theme, r.rig);
    if (withImpact) {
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
      if (r.pulse && !g.sandbox && g.worm && g.worm.length && v.pulseGround) {
        const h = g.worm[0];
        v.pulseGround(h.x, h.y, r.pulse);
      }
      if (r.shake && v.kick) v.kick(r.shake);
      flashOverlay(r.flash);
      showToast(r.toast);
    }
    syncFrame();
    return true;
  }

  function react(evt) {
    lastEvent = evt;
    const now = Date.now();
    const table = THEME_REACTIONS[g.env.theme] || THEME_REACTIONS.CYBER;
    const r = reactionFor(evt, table);
    const signal = evt.payload?.signal || null;
    const tax = signal ? SIGNAL_TAXONOMY[signal] : null;
    const severity = evt.payload?.resolved ? "info" : (tax ? tax.severity : (evt.severity || "info"));
    const category = evt.payload?.category || (tax ? tax.category : (severity === "info" ? "workload" : "fault"));
    const detail = eventDetail(evt, r);

    history.unshift({
      time: now,
      severity,
      signal: signal || severity,
      category,
      source: evt.source || "unknown",
      detail,
      toast: r.toast,
    });
    if (history.length > HISTORY_CAP) history.length = HISTORY_CAP;

    if (!enabled) { notify(); return; }    // OFF: logged in history; world ignores it
    if (evt.payload?.resolved) {
      const source = evt.source || "bus";
      const faultKey = evt.payload.key;
      const resolvedKey = `${source}:${signal}${faultKey ? `:${faultKey}` : ""}`;
      const previousTop = sortedActive(now)[0] || null;
      let removed = false;
      for (const [key, entry] of activeEvents.entries()) {
        if (key === resolvedKey || (!faultKey && entry.source === source && entry.signal === signal)) {
          activeEvents.delete(key);
          removed = true;
        }
      }
      if (removed && !g.dream) {
        const nextTop = sortedActive(now)[0] || null;
        if (nextTop && nextTop.key !== previousTop?.key) {
          applySceneReaction(nextTop.evt, nextTop.reaction, false);
        } else if (!nextTop) {
          clearSceneReaction();
        }
        scheduleExpiry(now);
      }
      notify();
      return;
    }
    if (evt.source === "dream" || g.dream) { notify(); return; }
    if (baseline && baseline.theme !== g.env.theme) baseline = null;

    const v = vox();
    if (!v || !v.scene) { notify(); return; }

    pruneExpired(now);
    const key = `${evt.source || "bus"}:${signal || severity}${evt.payload?.key ? `:${evt.payload.key}` : ""}`;
    const entry = {
      key,
      signal: signal || severity,
      category,
      severity,
      rank: severityRank(severity),
      source: evt.source || "unknown",
      detail,
      toast: r.toast,
      weather: resolveThemeWeather(g.env.theme, r.weather),
      mood: r.mood,
      startedAt: now,
      expiresAt: now + r.holdMs,
      holdMs: r.holdMs,
      evt,
      reaction: r,
    };
    activeEvents.set(key, entry);

    // Multi-event priority arbitration: highest severity wins the scene;
    // lower-priority concurrent events stay queued & visible in the Signals menu.
    const top = sortedActive(now)[0];
    if (top && top.key === key) {
      applySceneReaction(evt, r, true);
      reactions++;
    }
    scheduleExpiry(now);
    notify();
  }

  bus.subscribe(null, react); // all sources; priority + severity pick the reaction
  installDebugHooks(bus);

  window.__reactiveToggle = (on) => {
    const next = !!on;
    if (next !== enabled) {
      enabled = next;
      if (enabled) captureBaseline(); else restoreBaseline();
      notify();
    }
    return window.__reactiveState();
  };
  window.__reactiveClear = () => {
    history.length = 0;
    lastEvent = null;
    if (enabled) {
      restoreBaseline();
      captureBaseline();
    } else {
      clearTimeout(expiryTimer);
      expiryTimer = 0;
      activeEvents.clear();
    }
    notify();
    return window.__reactiveState();
  };
  window.__reactiveState = () => {
    const v = vox();
    const now = Date.now();
    const active = sortedActive(now).map((e, i) => ({
      key: e.key,
      signal: e.signal,
      category: e.category,
      severity: e.severity,
      source: e.source,
      detail: e.detail,
      toast: e.toast,
      weather: e.weather,
      driving: i === 0,
      remainingMs: Math.max(0, e.expiresAt - now),
    }));
    return {
      enabled,
      theme: g.env.theme,
      weather: g.env.weather,
      mood: v && v.mood ? v.mood : null,
      lastEvent,
      reactions,
      driving: active[0] || null,
      active,
      history: history.slice(),
    };
  };
  return {
    bus,
    toggle: window.__reactiveToggle,
    clear: window.__reactiveClear,
    state: window.__reactiveState,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
