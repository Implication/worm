// CYBER-first reactive subscriber: maps bus events onto scene reactions
// through state the renderer already owns. Default OFF — while off, events
// still log but the world stays put until window.__reactiveToggle(true).
//
// Future source adapter (not built yet): a cluster webhook poller would
// normalize alerts to {source:'cluster', severity, payload} and call
// bus.emit() — subscribers and the bounded log need no changes.
import { createEventBus, installDebugHooks } from './eventbus.js';
import { game } from './game.js';
// Live binding: pickRenderer() assigns voxel3D asynchronously, so reading it
// at reaction time (not at init) is what makes the wiring capture-proof.
import { voxel3D } from './renderer.js';

// Reaction presets. `fog` tints scene.fog.color on top of the theme's own
// fog; `weather` keys must exist in WEATHER_REGISTRY (the renderer re-applies
// weather per frame, so rainAlive/fog density/lightning follow automatically).
// `burst` fires a dust shockwave at the worm head (visible via dustAlive).
const REACTIONS = {
  critical: { weather: "STORM", fog: "#2b0a16", burst: 22, burstColor: "#f43f5e" },
  warn: { weather: "RAIN", fog: "#141031", burst: 8, burstColor: "#a78bfa" },
  info: { weather: null, fog: null, burst: 5, burstColor: "#22d3ee" },
};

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

  function captureBaseline() {
    const v = vox();
    baseline = {
      weather: g.env.weather,
      fog: v && v.scene && v.scene.fog ? "#" + v.scene.fog.color.getHexString() : null,
    };
  }

  function restoreBaseline() {
    if (!baseline) return;
    g.env.weather = baseline.weather;
    const v = vox();
    if (v && v.scene && v.scene.fog && baseline.fog) v.scene.fog.color.set(baseline.fog);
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
    if (g.env.theme !== "CYBER") return;   // CYBER-first; other themes subscribe later
    const r = REACTIONS[evt.severity] || REACTIONS.info;
    const v = vox();
    if (!v || !v.scene) return;            // 2D fallback — nothing to drive
    if (!baseline) captureBaseline();
    if (r.weather && g.env.weather !== r.weather) g.env.weather = r.weather;
    if (r.fog) v.scene.fog.color.set(r.fog);
    if (r.burst && g.worm.length) {
      const head = g.worm[0];
      v.burst(head.x, head.y, r.burstColor, r.burst, 1.2);
    }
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
  window.__reactiveState = () => ({
    enabled,
    theme: g.env.theme,
    weather: g.env.weather,
    lastEvent,
    reactions,
  });
  return { bus, toggle: window.__reactiveToggle, state: window.__reactiveState };
}