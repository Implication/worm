// App shell: chrome, world controls, environment prompt, boot, debug hook.
import { WASM_BYTES } from './wasm-binary.js';
import { THEME_REGISTRY, WEATHER_REGISTRY, WORLD_CUES, ALL_THEMES, DREAM_REGISTRY, ENDLESS_MAX_LENGTH, OBSTACLES, isWeatherSupported, resolveThemeWeather, defaultCutawayOf, meteorStyle } from './data.js';
import { resolveThemeHopWeather } from './world-director.js';
import { syncWeatherHud } from './weather-hud.js';
import { initWasm, runWasiDirector } from './pilot.js';
import { sfx, sfxButtonGesture } from './audio.js';
import { showToast } from './toast.js';
import { buildSceneLinkUrl, parseSceneLink, SCENE_LINK_PARAM } from './share-link.js';
import {
  capturePostcardPng, copyImageToClipboard, copyTextToClipboard,
  downloadDataUrl, postcardFilename, POSTCARD_ERRORS,
} from './postcard.js';
import { game, resetGame, resizeCanvas, gameLoop, spawnRocks, syncFoodCount, stepGame, setSandbox, setFruitEffects, reseedWorld, refreshArch, forceDream, clearDream, setDreamsEnabled, resetDreams, setSpecies, cycleSpecies, resetEco, setEcoEnabled, setResidentsEnabled, setPhaseThrough, forceDirector, resetDirector, setDirectorEnabled, gpuPacerDebug } from './game.js';
import { cellSolid, cellAt, SAFE_RADIUS } from './sandbox.js';
import { makeEvent, loreFor, overlayOf, CHRONICLE_PREF_KEY } from './chronicle.js';
import { makeMutation } from './world-ledger.js';
import { buildFeedEntries } from './world-feed.js';
import { GITOPS_BRANCH } from './chronicle-gitops.js';
import { corpusJSONL, clearCorpus } from './stuck-guard.js';
import { storageKey } from './preview-base.js';
import { ecosystemSummary, ecosystemTelemetry } from './ecosystem.js';
import { residentSummary } from './residents.js';
import { createOccupancy } from './resident-occupancy.js';
import { createServerWorldSync } from './server-world.js';
import { SPECIES_BY_ID, SPECIES_IDS } from './species.js';
import { rendererMode, voxel3D, pickRenderer } from './renderer.js';
import { initTuner } from './tuner.js';
import { initReactive } from './reactive.js';
import { mountReactiveMenu } from './reactive-menu.js';
import { setLlmEnabled, setLlmEngine, llmState } from './llm-source.js';
import { setClusterEnabled, onClusterSnapshot, clusterState } from './cluster-source.js';
import { createScrubber, mountScrubberUI } from './chronicle-scrubber.js';
import {
  buildEnvelope, parseEnvelope, parseReplayText, resolveHistoryContext,
  simConfigFor, replayEnvelope, stateDigest, MAX_ENVELOPE_BYTES,
} from './replay-envelope.js';
import { createSpectator, mountSpectatorUI } from './spectator.js';
import { mountAmbientHud } from './ambient-hud.js';

// Server World bridge (worm#111 + worm#175): one sync driver for the page
let scrubberRef = null;
const serverWorldSync = createServerWorldSync({
  game,
  isReplaying: () => !!(scrubberRef && scrubberRef.reviewing === true),
  onSync: () => {
    updateJournalCard();
    updateChroniclePanel();
  },
});
// worm#175: read-only landmark view surface. Rigs consume it through the
game.landmarkView = {
  pose: () => serverWorldSync.state.landmark,
  install: () => serverWorldSync.landmarkInstall(),
  meta: () => serverWorldSync.state.landmarkMeta,
};

// Writes the active theme's chrome palette to :root — this is what makes a
// theme take over the whole page, not just the 3D world.
function applyChrome(themeId) {
  const entry = THEME_REGISTRY[themeId] || THEME_REGISTRY.CYBER;
  const c = entry.chrome, root = document.documentElement.style;
  root.setProperty("--w-bg", c.bg);
  root.setProperty("--w-panel", c.panel);
  root.setProperty("--w-inset", c.inset);
  root.setProperty("--w-border", c.border);
  root.setProperty("--w-text", c.text);
  root.setProperty("--w-dim", c.dim);
  root.setProperty("--w-strong", c.strong);
  root.setProperty("--w-accent", c.accent);
  root.setProperty("--w-accent-2", c.accent2);
  root.setProperty("--w-on-accent", c.onAccent);
  root.setProperty("--w-overlay", c.overlay);
}

// Voxel fruit blueprints. Each part: [sx, sy, sz, offX, offY, offZ, role].

// =========================================================================
// 4. Environment Editor <-> WASI Wiring
// =========================================================================

function heardCues(text) {
  const patch = {}, hits = [];
  for (const [re, attr, val] of WORLD_CUES) {
    if (re.test(text) && !(attr in patch)) { patch[attr] = val; hits.push(val.toLowerCase()); }
  }
  return { patch, hits };
}
function syncWorldUI() {
  document.getElementById("pill-speed").textContent = game.env.speed;
  document.getElementById("pill-theme").textContent = game.env.theme;
  document.getElementById("pill-walls").textContent = game.env.walls;
  document.getElementById("pill-obstacles").textContent = game.env.obstacles;
  document.getElementById("pill-food").textContent = game.env.food;
  document.getElementById("pill-weather").textContent = game.env.weather;
  applyChrome(game.env.theme);
  sfx.setTheme(game.env.theme);
  sfx.syncAmbient();
  document.querySelectorAll(".wc-row").forEach((/** @type {HTMLElement} */ row) => {
    const attr = row.dataset.attr;
    // worm#201: the weather row is owned by syncWeatherHud (selection +
    // per-theme gating) — the same seam the director/dream weather morphs
    // use, so the menu never drifts from game.env.weather.
    if (attr === "weather") return;
    row.querySelectorAll(".wc-btn").forEach((/** @type {HTMLElement} */ b) => {
      b.classList.toggle("wc-on", b.dataset.val === game.env[attr]);
    });
  });
  syncWeatherHud(game.env.weather, game.env.theme);
  syncSandboxBtn(); // theme gate: the sandbox toggle follows the active theme
  syncCutawayBtn(); // per-theme default (OFF in GARDEN, ON in CYBER) unless overridden
  syncFreeCamBtn();
  syncFruitEffectsBtn();
}

// Theme, weather and layout buttons are generated from their registries.
function buildWorldControls() {
  const sources = { theme: ALL_THEMES, weather: Object.keys(WEATHER_REGISTRY), obstacles: OBSTACLES };
  for (const [attr, values] of Object.entries(sources)) {
    const row = document.querySelector(`.wc-row[data-attr="${attr}"]`);
    if (!row) continue;
    for (const val of values) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "wc-btn";
      b.dataset.val = val;
      b.textContent = val;
      row.appendChild(b);
    }
  }
}

// Generic HUD collapse: any [data-collapsible] element gets a floating
// restore chip; state persists per panel. New panels opt in by adding the
// attribute + a button with id collapse-<key>.
const collapseState = {};
function setCollapsed(key, collapsed) {
  const apply = collapseState[key];
  if (!apply) return;
  apply(collapsed);
  try { localStorage.setItem(storageKey("worm-collapsed-" + key), collapsed ? "1" : "0"); } catch (e) {}
  sfx.play("ui");
}
function initCollapsibles() {
  document.querySelectorAll("[data-collapsible]").forEach((/** @type {HTMLElement} */ el) => {
    const key = el.dataset.collapsible;
    const label = el.dataset.collapsibleLabel || key;
    const btn = document.getElementById("collapse-" + key);
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "w-restore-chip w-chip";
    chip.dataset.for = key;
    chip.textContent = "▸ " + label;
    chip.hidden = true;
    document.getElementById("arena-shell").appendChild(chip);
    collapseState[key] = (c) => { el.classList.toggle("w-collapsed", c); chip.hidden = !c; };
    if (btn) btn.addEventListener("click", () => setCollapsed(key, true));
    chip.addEventListener("click", () => setCollapsed(key, false));
    let stored = null;
    try { stored = localStorage.getItem(storageKey("worm-collapsed-" + key)); } catch (e) {}
    collapseState[key](stored === "1");
  });
}

// Side-panel sections: same w-min-btn toggle + persistence as panels, but the
let dockTabsApi = null;
function initDockTabs() {
  const dock = document.getElementById("side-dock");
  const toggleBtn = document.getElementById("btn-dock-toggle");
  const closeBtn = document.getElementById("btn-dock-close");
  const tabs = /** @type {HTMLButtonElement[]} */ (Array.from(document.querySelectorAll("[data-dock-tab]")));
  if (!dock || !tabs.length) return;

  const setDockCollapsed = (collapsed, silent = false) => {
    dock.classList.toggle("dock-collapsed", collapsed);
    if (toggleBtn) {
      toggleBtn.setAttribute("aria-expanded", String(!collapsed));
      toggleBtn.textContent = collapsed ? "Menu ◂" : "Menu ▸";
      toggleBtn.title = collapsed ? "Open side menu" : "Hide side menu for full-screen view";
    }
    try { localStorage.setItem(storageKey("worm-dock-collapsed"), collapsed ? "1" : "0"); } catch (e) {}
    if (!silent) sfx.play("ui");
    requestAnimationFrame(() => resizeCanvas());
  };

  const selectTab = (tabId, focusTab = false, silent = false) => {
    for (const tab of tabs) {
      const on = tab.dataset.dockTab === tabId;
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
      const panel = document.getElementById("panel-" + tab.dataset.dockTab);
      if (panel) panel.hidden = !on;
      if (on) {
        tab.scrollIntoView({ block: "nearest", inline: "nearest" });
        if (focusTab) tab.focus();
      }
    }
    try { localStorage.setItem(storageKey("worm-dock-tab"), tabId); } catch (e) {}
    if (dock.classList.contains("dock-collapsed")) setDockCollapsed(false, true);
    if (!silent) sfx.play("ui");
  };

  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i];
    tab.addEventListener("click", () => selectTab(tab.dataset.dockTab, false));
    tab.addEventListener("keydown", (e) => {
      let next = -1;
      if (e.key === "ArrowRight") next = (i + 1) % tabs.length;
      else if (e.key === "ArrowLeft") next = (i - 1 + tabs.length) % tabs.length;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = tabs.length - 1;
      if (next >= 0) {
        e.preventDefault();
        selectTab(tabs[next].dataset.dockTab, true);
      }
    });
  }

  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => setDockCollapsed(!dock.classList.contains("dock-collapsed")));
  }
  if (closeBtn) {
    closeBtn.addEventListener("click", () => setDockCollapsed(true));
  }

  // Fallback for browsers without native Popover API
  if (!Object.hasOwn(HTMLElement.prototype, "popover")) {
    const btnSettings = document.getElementById("btn-settings");
    const pop = document.getElementById("quick-settings");
    if (btnSettings && pop) {
      btnSettings.addEventListener("click", (e) => {
        e.stopPropagation();
        pop.classList.toggle(":popover-open");
      });
      document.addEventListener("click", (e) => {
        if (!pop.contains(/** @type {Node} */ (e.target))) pop.classList.remove(":popover-open");
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") pop.classList.remove(":popover-open");
      });
    }
  }

  let savedTab = "world";
  // worm#123: silent read/restore API for the ambient HUD (see dockTabsApi).
  dockTabsApi = {
    selectedTab: () => {
      const on = tabs.find((t) => t.getAttribute("aria-selected") === "true");
      return on ? on.dataset.dockTab : null;
    },
    selectTabSilent: (tabId) => selectTab(tabId, false, true),
    dockCollapsed: () => dock.classList.contains("dock-collapsed"),
    setDockCollapsedSilent: (collapsed) => setDockCollapsed(collapsed, true),
  };
  // Default collapsed on narrow mobile viewports so the worm fills the screen on first load
  let savedCollapsed = window.innerWidth < 960;
  try {
    const t = localStorage.getItem(storageKey("worm-dock-tab"));
    if (t && tabs.some((x) => x.dataset.dockTab === t)) savedTab = t;
    const c = localStorage.getItem(storageKey("worm-dock-collapsed"));
    if (c === "1") savedCollapsed = true;
    else if (c === "0") savedCollapsed = false;
  } catch (e) {}
  selectTab(savedTab, false, true);
  setDockCollapsed(savedCollapsed, true);
}

function initSectionCollapsibles() {
  document.querySelectorAll("[data-collapsible-section]").forEach((/** @type {HTMLElement} */ el) => {
    const key = "sec-" + el.dataset.collapsibleSection;
    const label = el.dataset.collapsibleSectionLabel || key;
    const btn = document.getElementById("collapse-" + key);
    const body = document.getElementById(key + "-body");
    collapseState[key] = (c) => {
      el.classList.toggle("w-sec-collapsed", c);
      if (body) body.inert = c;
      if (btn) {
        btn.setAttribute("aria-expanded", String(!c));
        btn.textContent = c ? "▸" : "▾";
        btn.title = (c ? "Expand " : "Collapse ") + label;
      }
    };
    if (btn) btn.addEventListener("click", () => setCollapsed(key, !el.classList.contains("w-sec-collapsed")));
    let stored = null;
    try { stored = localStorage.getItem(storageKey("worm-collapsed-" + key)); } catch (e) {}
    collapseState[key](stored === "1");
  });
}
function renderHeard(hits, muted) {
  const el = document.getElementById("heard-chips");
  if (!hits.length) {
    el.innerHTML = muted
      ? '<span class="w-chip" style="color:#e11d48">no cues matched — neural pilot only</span>'
      : "";
    return;
  }
  el.innerHTML = hits.map(h =>
    `<span class="w-chip" style="color:#059669">heard: ${h}</span>`
  ).join("");
}
let weatherTouched = false;
function applyWorld(patch, showFeedback = true) {
  // The legacy WASI director mirror can still propose MATRIX (retired from
  // the catalog); anything outside THEME_REGISTRY rides the CYBER default.
  // The notice rides the final toast so it can't be clobbered by it.
  let retiredNotice = null;
  if (patch.theme && !THEME_REGISTRY[patch.theme]) {
    retiredNotice = patch.theme;
    patch = { ...patch, theme: "CYBER" };
  }
  const prevObs = game.env.obstacles;
  const prevTheme = game.env.theme, prevWeather = game.env.weather;
  const nextTheme = patch.theme || game.env.theme;
  if (patch.weather) {
    if (!isWeatherSupported(nextTheme, patch.weather)) {
      const resolved = resolveThemeWeather(nextTheme, patch.weather);
      if (showFeedback) showToast(`${patch.weather} is disabled for ${nextTheme} — using ${resolved}`);
      patch = { ...patch, weather: resolved };
    } else {
      weatherTouched = true;
    }
  }
  // Themes may carry their own primary weather (e.g. GARDEN -> RAIN, ARCTIC -> SNOW)
  if (patch.theme && !patch.weather) {
    const activeFront = game.director ? game.director.snapshot().activeFront : null;
    const resolved = resolveThemeHopWeather(patch.theme, game.env.weather, activeFront, weatherTouched);
    if (resolved !== game.env.weather) patch = { ...patch, weather: resolved };
  }
  game.env = { ...game.env, ...patch };
  // Issue #63: the sandbox is theme-agnostic — a mid-run theme switch keeps
  // the sandbox mode; worm#365 re-rolls the world identity (fresh seed) below.
  if (patch.theme && prevTheme !== game.env.theme) {
    refreshArch();
    // worm#365: a theme hop is a new world — roll a fresh seed and rebuild
    // (the same new-world lane a sandbox flip takes). Death keeps its seed;
    // this branch never fires for a respawn.
    reseedWorld();
    // worm#175: one-shot re-sync on EVERY theme hop (not just sandbox): the
    serverWorldSync.syncNow();
    // worm#120: drop a live feed focus synchronously on the hop; the
    // renderer's render() check stays as a same-frame fallback.
    if (voxel3D && voxel3D.onThemeHop) voxel3D.onThemeHop();
  }
  if (prevObs !== game.env.obstacles) {
    resetGame();
    if (showFeedback && !game.sandbox && game.env.obstacles === "CUBE3D") {
      showToast("3D Grid Cube — WASD/Arrows + Q/E to climb or dive");
    }
  }
  syncFoodCount();
  syncWorldUI();
  if (showFeedback) {
    const pills = document.getElementById("world-pills");
    pills.classList.remove("pop-glow");
    void pills.offsetWidth;
    pills.classList.add("pop-glow");
    sfx.play(prevTheme !== game.env.theme ? "theme" : prevWeather !== game.env.weather ? "weather" : "ui");
    showToast(retiredNotice
      ? `${retiredNotice} is retired — using ${game.env.theme}`
      : `World → ${game.env.theme} · ${game.env.speed} · ${game.env.food} · ${game.env.weather}`);
  }
}

// worm#149: scene links reopen ONE starting composition — whitelisted
// seed/theme/weather/pose only (a seed link is not a world backup). Invalid
// fields drop with a visible note; old routes keep working; the world keeps
// evolving after the reopen.
/**
 * Snapshot the live scene into the share whitelist (pose included when the
 * 3D renderer is up; the 2D fallback simply shares world context).
 * @returns {Record<string, unknown>}
 */
function sceneStateFromLive() {
  const pose = voxel3D && voxel3D.cameraPose ? voxel3D.cameraPose : null;
  return {
    seed: game.seed,
    theme: game.env.theme,
    weather: game.env.weather,
    az: pose ? pose.az : undefined,
    el: pose ? pose.el : undefined,
    dist: pose ? pose.dist : undefined,
    tx: pose ? pose.target.x : undefined,
    ty: pose ? pose.target.y : undefined,
    tz: pose ? pose.target.z : undefined,
  };
}

/**
 * The absolute URL the Copy button hands to the clipboard.
 * @returns {string}
 */
function currentSceneLinkUrl() {
  // buildSceneLinkUrl already emits the "?scene=<payload>" suffix — keep its
  // param name (a second prefix would double it: ?scene=scene=…).
  const rel = buildSceneLinkUrl(sceneStateFromLive());
  const q = rel.slice(rel.indexOf("?"));
  return `${location.origin}${location.pathname}${q}`;
}

/**
 * Apply a parsed scene: world context through the quiet applyWorld seam, the
 * seed through the explicit Rebuild lane, the pose through free cam (the same
 * ownership path the Free Cam button and bookmark freeze use). Everything is
 * validated BEFORE anything is applied; a throw leaves the previous world
 * lane intact and the boot continues — the UI is never left half-changed.
 * @param {import('./share-link.js').SceneLink} scene
 * @param {boolean} atBoot boot-time reopen (explains the dynamic difference)
 * @returns {{ok: boolean, applied: string[], dropped: string[], notes: string[], message?: string}}
 */
function applyScene(scene, atBoot) {
  /** @type {string[]} */ const applied = [];
  /** @type {string[]} */ const dropped = [];
  /** @type {string[]} */ const notes = [];
  // Registry validation first: an unknown theme/weather rides the default
  // (the same retirement semantics applyWorld uses), reported, never fatal.
  let theme = scene.theme;
  let weather = scene.weather;
  if (theme && !THEME_REGISTRY[theme]) { dropped.push(`theme ${theme}`); theme = null; }
  if (weather) {
    if (!WEATHER_REGISTRY[weather]) {
      dropped.push(`weather ${weather}`);
      weather = null;
    } else {
      const against = theme || game.env.theme;
      if (!isWeatherSupported(against, weather)) {
        const resolved = resolveThemeWeather(against, weather);
        notes.push(`${weather} unsupported for ${against} — using ${resolved}`);
        weather = resolved;
      }
    }
  }
  try {
    const patch = {};
    if (theme && theme !== game.env.theme) patch.theme = theme;
    if (weather && weather !== game.env.weather) patch.weather = weather;
    // Quiet apply: a theme hop reseeds internally — the pin below wins.
    if (Object.keys(patch).length > 0) {
      applyWorld(patch, false);
      applied.push(`world → ${game.env.theme} · ${game.env.weather}`);
    }
    if (scene.seed !== null && scene.seed !== game.seed) {
      setSandbox(game.sandbox, scene.seed); // explicit-seed lane: pins + resets
      applied.push(`seed ${scene.seed}`);
    }
    if (scene.pose && voxel3D && voxel3D.setFreeCam) {
      voxel3D.setFreeCam(true); // free cam owns the saved composition
      const p = voxel3D.bookmarkApplyPose(scene.pose); // renderer clamps to live limits
      syncFreeCamBtn();
      reconcileSpectator();
      applied.push(`pose az ${p.az.toFixed(2)} el ${p.el.toFixed(2)} dist ${p.dist.toFixed(1)}`);
    }
    syncWorldUI();
    const tail = atBoot
      ? " — the world keeps evolving from here; a link is not a world backup"
      : "";
    const ignored = dropped.length ? ` (ignored ${dropped.join(", ")})` : "";
    const noteTxt = notes.length ? ` ${notes.join("; ")}` : "";
    showToast(`Scene — seed ${game.seed} · ${game.env.theme} · ${game.env.weather}${ignored}${noteTxt}${tail}`);
    return { ok: true, applied, dropped, notes };
  } catch (err) {
    // Restore-on-failure: the world stays on its previous lane and boot
    // continues; the error is visible, never silent.
    const message = err instanceof Error ? err.message : String(err);
    showToast(`Scene link failed — ${message}`);
    return { ok: false, applied, dropped, notes, message };
  }
}

/**
 * Boot entry: parse ?scene= and apply when present. Absent → normal boot;
 * invalid → a visible ignore note and an untouched boot (old routes preserved).
 */
function bootSceneLink() {
  let parsed;
  try {
    parsed = parseSceneLink(location.search);
  } catch {
    return; // a parse can only throw on a hostile location shim — never break boot
  }
  if (!parsed) return;
  if (parsed.ok === false) {
    showToast(`Scene link ignored — ${parsed.error.message}`);
    return;
  }
  applyScene(parsed.scene, true);
}

async function applyEnvironmentPrompt(showFeedback = true) {
  const text = /** @type {HTMLTextAreaElement} */ (document.getElementById("env-editor")).value.trim();
  if (!text) return;

  const res = await runWasiDirector(text, game.allowIo);
  game.envRuns++;
  document.getElementById("env-run-count").textContent = "#" + game.envRuns;

  const cues = heardCues(text);
  renderHeard(cues.hits, !res.parsed && cues.hits.length === 0);
  if (res.parsed || cues.hits.length) {
    applyWorld({ ...(res.parsed || {}), ...cues.patch }, showFeedback);
  } else if (showFeedback) {
    showToast("Blocked by WASI sandbox (EACCES)");
  }
}

// Event Listeners
document.getElementById("btn-apply-env").addEventListener("click", () => applyEnvironmentPrompt(true));

let debounceTimer = null;
document.getElementById("env-editor").addEventListener("input", () => {
  if (!/** @type {HTMLInputElement} */ (document.getElementById("auto-apply")).checked) return;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => applyEnvironmentPrompt(false), 320);
});

document.querySelectorAll(".vibe-btn").forEach((/** @type {HTMLElement} */ btn) => {
  btn.addEventListener("click", () => {
    /** @type {HTMLTextAreaElement} */ (document.getElementById("env-editor")).value = btn.dataset.prompt;
    applyEnvironmentPrompt(true);
  });
});

// Delegated: world-control buttons are partly registry-generated at boot.
document.addEventListener("click", (e) => {
  const target = /** @type {HTMLElement} */ (e.target);
  const btn = /** @type {HTMLElement} */ (target.closest(".wc-btn"));
  if (!btn) return;
  const row = /** @type {HTMLElement} */ (btn.closest(".wc-row"));
  if (row) applyWorld({ [row.dataset.attr]: btn.dataset.val }, true);
});

document.getElementById("btn-mode").addEventListener("click", () => {
  sfx.play("ui");
  game.aiMode = !game.aiMode;
  const btn = document.getElementById("btn-mode");
  btn.textContent = game.aiMode ? "Mode: AI Pilot" : "Mode: Manual Play";
  btn.className = game.aiMode ? "w-btn w-btn-primary" : "w-btn w-btn-warn";
  document.getElementById("manual-controls").classList.toggle("hidden", game.aiMode);
  if (game.gameOver) resetGame();
});

// Endless mode (worm#99): deathless play in ALL modes — lethal moves degrade
function syncFruitEffectsBtn() {
  const b = /** @type {HTMLButtonElement | null} */ (document.getElementById("btn-fruit-effects"));
  if (!b) return;
  b.disabled = !!game.sandbox;
  b.textContent = game.sandbox
    ? "Fruit FX: Arena Only"
    : (game.fruitEffects ? "Fruit FX: On" : "Fruit FX: Off");
  b.classList.toggle("wc-on", !game.sandbox && !!game.fruitEffects);
}
document.getElementById("btn-fruit-effects")?.addEventListener("click", () => {
  if (game.sandbox) return;
  const r = setFruitEffects(!game.fruitEffects);
  syncFruitEffectsBtn();
  sfx.play("ui");
  showToast(r.on
    ? "Fruit Power-Ups ON — distinct glowing power-up fruits active"
    : "Fruit Power-Ups OFF — classic arena fruits");
});

function syncEndlessBtn() {
  const b = /** @type {HTMLButtonElement} */ (document.getElementById("btn-endless"));
  b.textContent = game.endless ? "Endless: On" : "Endless: Off";
  b.classList.toggle("w-btn-primary", game.endless);
}
document.getElementById("btn-endless").addEventListener("click", () => {
  sfx.play("ui");
  game.endless = !game.endless;
  syncEndlessBtn();
  showToast(game.endless
    ? "Endless on — deathless play, length capped at " + ENDLESS_MAX_LENGTH
    : "Endless off — full death semantics restored");
  if (game.gameOver) resetGame(); // latched game-over can't tick into a fresh run
});

document.getElementById("btn-pause").addEventListener("click", () => {
  if (game.scrubber?.reviewing) return;
  sfx.play("ui");
  game.paused = !game.paused;
  document.getElementById("btn-pause").textContent = game.paused ? "Resume" : "Pause";
});

document.getElementById("btn-reset").addEventListener("click", () => { sfx.play("reset"); resetGame(); });
document.getElementById("btn-restart-overlay").addEventListener("click", () => { sfx.play("reset"); resetGame(); });

// worm#345: honest SFX button state. Browsers suspend the audio context
// until the first user gesture; while that lock is active the button shows a
// click-to-enable state instead of falsely claiming "SFX: On". The first
// gesture anywhere (or a click on this button) unlocks audio, fades the
// ambient bed in smoothly, and flips the button to "SFX: On".
const btnSound = /** @type {HTMLButtonElement} */ (document.getElementById("btn-sound"));
const SFX_DEFAULT_TITLE = "Toggle synthesized sound";
const SFX_PENDING_TITLE = "Browser paused audio until first click — click anywhere to enable sound";
// Suspended-state sampled when a button gesture STARTS: audio.js's
// document-level capture listener fires unlock() before this, but resume()
// is async, so the state still reads suspended here. That sample is what
// makes the first button click an unlock instead of a mute.
let sfxGestureSuspended = false;

function syncSfxButton() {
  const pending = sfx.isSuspended();
  const enabled = sfx.isEnabled();
  btnSound.textContent = !enabled ? "SFX: Off" : pending ? "SFX: Click to enable" : "SFX: On";
  btnSound.classList.toggle("w-btn-sfx-pending", pending);
  btnSound.title = pending ? SFX_PENDING_TITLE : SFX_DEFAULT_TITLE;
}

const markSfxGesture = () => { sfxGestureSuspended = sfx.isSuspended(); };
btnSound.addEventListener("pointerdown", markSfxGesture, true);
btnSound.addEventListener("keydown", markSfxGesture, true);

btnSound.addEventListener("click", () => {
  const gestureWasSuspended = sfxGestureSuspended;
  sfxGestureSuspended = false;
  // null = consumed as an unlock (sound stays enabled, context resumes);
  // otherwise the gesture was an explicit mute/unmute toggle.
  sfxButtonGesture(gestureWasSuspended);
  syncSfxButton();
});

sfx.onUnlock(syncSfxButton);

// Master volume (accessibility): compact HUD slider. The persisted trim is
// restored at module boot (sfx.loadMix), so the slider opens at the saved
// level. Per-source trims live in the ?tune=1 tuner's Audio folder.
const masterVolEl = /** @type {HTMLInputElement | null} */ (document.getElementById("master-vol"));
if (masterVolEl) {
  masterVolEl.value = String(sfx.getMasterVolume());
  masterVolEl.addEventListener("input", () => {
    sfx.setMasterVolume(parseFloat(masterVolEl.value));
  });
}

// Reactive world: bus-driven theme-native scene reactions (worm#348 — every
// active theme has its own reaction table), default OFF.
// Pulse fires demo events for manual reactive-lane checks.
const PULSE_CYCLE = [
  { severity: "critical", signal: "alertmanager", category: "fault", detail: "Alertmanager: HighMemoryPressure firing" },
  { severity: "warn", signal: "engine_down", category: "fault", detail: "Strix inference engine unreachable" },
  { severity: "info", signal: "throughput", category: "workload", detail: "strix: 4 workers active" },
];
let pulseIdx = 0;
document.getElementById("btn-reactive").addEventListener("click", () => {
  const on = !window.__reactiveState().enabled;
  window.__reactiveToggle(on);
  setClusterEnabled(on);
  const btn = document.getElementById("btn-reactive");
  btn.textContent = on ? "Reactive: On" : "Reactive: Off";
  btn.classList.toggle("w-btn-primary", on);
  if (on) sfx.play("ui");
});
document.getElementById("btn-pulse").addEventListener("click", () => {
  const sample = PULSE_CYCLE[pulseIdx % PULSE_CYCLE.length];
  pulseIdx += 1;
  window.__fireEvent({
    source: "demo",
    severity: sample.severity,
    payload: { signal: sample.signal, category: sample.category, detail: sample.detail },
  });
  if (!window.__reactiveState().enabled) {
    showToast("Reactive is off — enable it and pulse again");
  } else {
    sfx.play("ui");
  }
});

// Dream cycle order for the Force button (worm#67): each press demos the next
// registry sweep. The click handler lives with the other ecosystem controls.
const DREAM_CYCLE = Object.keys(DREAM_REGISTRY);
let dreamIdx = 0;

// Engine source selector: which local model drives the worm. "All" sums
// both engines' in-flight workers (the default).
const ENGINE_IDS = ["strix", "vllm", "all"];
function markEngine(id) {
  for (const e of ENGINE_IDS) {
    const b = document.querySelector(`#llm-engine [data-engine="${e}"]`);
    if (b) b.classList.toggle("w-btn-primary", e === id);
  }
}
document.getElementById("llm-engine").addEventListener("click", (ev) => {
  const target = ev.target;
  const btn = target instanceof Element ? target.closest("[data-engine]") : null;
  if (!(btn instanceof HTMLElement)) return;
  setLlmEngine(btn.dataset.engine);
  markEngine(btn.dataset.engine);
  sfx.play("ui");
});
markEngine("all");

// LLM drive: the worm moves with local inference load — frozen when idle,
// faster and more chaotic as workers pile up. Separate from the reactive
// toggle: this drives MOVEMENT, Reactive drives the visual storm.
let llmOn = false;
document.getElementById("btn-llm").addEventListener("click", () => {
  llmOn = !llmOn;
  setLlmEnabled(llmOn);
  const btn = document.getElementById("btn-llm");
  btn.textContent = llmOn ? "LLM: On" : "LLM: Off";
  btn.classList.toggle("w-btn-primary", llmOn);
  if (llmOn) {
    sfx.play("ui");
    const rs = window.__reactiveState ? window.__reactiveState() : null;
    showToast(rs && rs.enabled
      ? "LLM drive on — the worm moves with Strix/vLLM load"
      : "LLM drive on — enable Reactive to see load storms too");
  }
});

function syncFreeCamBtn() {
  const b = document.getElementById("btn-freecam");
  const on = !!(voxel3D && voxel3D.freeCam);
  b.textContent = on ? "Free Cam: On" : "Free Cam: Off";
  b.className = on ? "w-btn w-btn-primary" : "w-btn";
}
// worm#122: Free Cam entering ends an active Observe session outside the
function reconcileSpectator() {
  if (spectatorCtl && voxel3D) {
    spectatorCtl.setActive(!!voxel3D.observe);
    if (spectatorUI) spectatorUI.refresh();
  }
  // worm#123: external Observe changes (Free Cam button / "c") must also end
  // an ambient HUD session — same reconciliation point as the spectator flag.
  if (ambientHud) ambientHud.syncObserve(!!(voxel3D && voxel3D.observe));
}
document.getElementById("btn-freecam").addEventListener("click", () => {
  sfx.play("ui");
  if (voxel3D) voxel3D.toggleFreeCam();
  syncFreeCamBtn();
  reconcileSpectator();
});

// worm#149: Share lane — local download and explicit copy actions only.
// Nothing here uploads: the postcard is a canvas read + anchor download /
// clipboard write, the scene link is a whitelisted URL on the clipboard.
/**
 * Capture the rendered frame (no HUD — the HUD is DOM chrome, a canvas read
 * never contains it). 3D renders ONE frame in the same task as the read (the
 * WebGL buffer is only valid until the next composite); 2D keeps its store.
 * @param {{ts?: number, dt?: number}} [opts] ts pins the render clock (headless determinism)
 * @returns {ReturnType<typeof capturePostcardPng>}
 */
function capturePostcard(opts = {}) {
  const is3d = rendererMode === "3d" && voxel3D;
  const ts = Number.isFinite(opts.ts) ? /** @type {number} */ (opts.ts) : performance.now();
  const dt = Number.isFinite(opts.dt) ? /** @type {number} */ (opts.dt) : 1 / 60;
  return capturePostcardPng({
    onRender: is3d ? () => { if (voxel3D) voxel3D.render(ts, dt); } : undefined,
  });
}

document.getElementById("btn-share-link").addEventListener("click", async () => {
  const btn = /** @type {HTMLButtonElement} */ (document.getElementById("btn-share-link"));
  btn.disabled = true; // restore UI on failure: the finally below always re-enables
  try {
    const res = await copyTextToClipboard(currentSceneLinkUrl());
    if (res.ok === false) {
      showToast(`Clipboard unavailable — scene link not copied${res.message ? ` (${res.message})` : ""}`);
      return;
    }
    showToast(`Scene link copied — seed ${game.seed} · ${game.env.theme} · ${game.env.weather}`);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btn-share-postcard").addEventListener("click", () => {
  const btn = /** @type {HTMLButtonElement} */ (document.getElementById("btn-share-postcard"));
  btn.disabled = true;
  try {
    const res = capturePostcard();
    if (res.ok === false) {
      showToast(res.error === POSTCARD_ERRORS.TAINTED
        ? "Postcard failed — canvas could not be read (tainted)"
        : `Postcard failed — ${res.error === POSTCARD_ERRORS.NO_CANVAS ? "renderer not ready" : "canvas unavailable"}`);
      return;
    }
    const name = postcardFilename({ seed: game.seed, theme: game.env.theme });
    const dl = downloadDataUrl(res.dataUrl, name);
    showToast(dl.ok
      ? `Postcard saved — ${name} (${res.width}×${res.height})`
      : "Download unavailable — postcard not saved");
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btn-share-postcard-copy").addEventListener("click", async () => {
  const btn = /** @type {HTMLButtonElement} */ (document.getElementById("btn-share-postcard-copy"));
  btn.disabled = true;
  try {
    const res = capturePostcard();
    if (res.ok === false) {
      showToast(res.error === POSTCARD_ERRORS.TAINTED
        ? "Postcard copy failed — canvas could not be read (tainted)"
        : "Postcard copy failed — renderer not ready");
      return;
    }
    const cp = await copyImageToClipboard(res.dataUrl);
    if (cp.ok === false) {
      showToast(`Clipboard unavailable — postcard not copied${cp.message ? ` (${cp.message})` : ""}`);
      return;
    }
    showToast(`Postcard copied — ${res.width}×${res.height} PNG`);
  } finally {
    btn.disabled = false;
  }
});

// Cloud-bank toggle (CYBER-only rig; the renderer gates the theme regardless).
// Persisted under the same key the renderer reads at init.
function cloudsPref() {
  try { return localStorage.getItem(storageKey("worm-clouds")) !== "0"; } catch (e) { return true; }
}
function syncCloudsBtn() {
  const b = document.getElementById("btn-clouds");
  const on = cloudsPref();
  b.textContent = on ? "Clouds: On" : "Clouds: Off";
  b.className = on ? "w-btn w-btn-primary" : "w-btn";
}
// Building see-through cutaway toggle: defaults per theme (false for GARDEN,
// true for CYBER) unless the user explicitly toggles it for that theme.
const cutawayOverride = {};
function cutawayPref(themeId = game.env.theme) {
  if (themeId in cutawayOverride) return cutawayOverride[themeId];
  return defaultCutawayOf(themeId);
}
function syncCutawayBtn() {
  const on = cutawayPref(game.env.theme);
  if (voxel3D && voxel3D.setCutawayEnabled) voxel3D.setCutawayEnabled(on);
  const b = document.getElementById("btn-cutaway");
  if (!b) return;
  b.textContent = on ? "See-Through: On" : "See-Through: Off";
  b.className = on ? "w-btn w-btn-primary" : "w-btn";
}
const btnCutaway = document.getElementById("btn-cutaway");
if (btnCutaway) {
  btnCutaway.addEventListener("click", () => {
    sfx.play("ui");
    cutawayOverride[game.env.theme] = !cutawayPref(game.env.theme);
    syncCutawayBtn();
  });
}
document.getElementById("btn-clouds").addEventListener("click", () => {
  sfx.play("ui");
  const on = !cloudsPref();
  try { localStorage.setItem(storageKey("worm-clouds"), on ? "1" : "0"); } catch (e) { /* private mode */ }
  if (voxel3D) voxel3D.setClouds(on);
  syncCloudsBtn();
});
syncCloudsBtn();

// World Scribe master toggle + history reset (worm#66). The chronicle gates
// appends and overlay reads internally; flipping bumps its rev so chunk
// caches and the renderer rebuild. Persistence mirrors the worm-clouds key.
function syncChronicleBtn() {
  const b = document.getElementById("btn-chronicle");
  if (!b || !game.chron) return;
  const on = game.chron.isEnabled();
  b.textContent = on ? "Chronicle: On" : "Chronicle: Off";
  b.className = on ? "w-btn w-btn-primary" : "w-btn";
}
document.getElementById("btn-chronicle").addEventListener("click", () => {
  if (game.scrubber?.reviewing) return;
  sfx.play("ui");
  const on = !game.chron.isEnabled();
  game.chron.setEnabled(on);
  try { localStorage.setItem(storageKey(CHRONICLE_PREF_KEY), on ? "1" : "0"); } catch (e) { /* private mode */ }
  syncChronicleBtn();
  updateChroniclePanel();
  showToast(on ? "World Scribe on — history layers back in" : "World Scribe off — base world");
});
document.getElementById("btn-chronicle-reset").addEventListener("click", () => {
  if (game.scrubber?.reviewing) return;
  sfx.play("ui");
  const n = game.chron.clear();
  const m = game.ledger ? game.ledger.clear() : 0;
  updateChroniclePanel();
  showToast((n || m)
    ? `History reset — ${n} chronicle event${n === 1 ? "" : "s"} & ${m} world mutation${m === 1 ? "" : "s"} cleared (GitOps feed kept)`
    : "History already clear (GitOps feed kept)");
});
syncChronicleBtn();

// ---- Sandbox mode: infinite chunked world (per-theme SANDBOX_SKINS skins).
function sandboxAllowed() { return true; }
// Phase-through: sandbox movement never blocks on terrain — solid cells are
// phased (renderer glitch-hologram effect). Probes verify phase state via
// sandboxDebug().phasing / .phaseCells (renderer-side, pooled).
function sandboxSeedValue() {
  const v = parseInt(/** @type {HTMLInputElement} */ (document.getElementById("sandbox-seed")).value, 10);
  return Number.isFinite(v) ? v : game.seed;
}
function syncSandboxBtn() {
  const b = /** @type {HTMLButtonElement} */ (document.getElementById("btn-sandbox"));
  b.textContent = game.sandbox ? "Sandbox: On" : "Sandbox: Off";
  b.className = game.sandbox ? "w-btn w-btn-primary w-full" : "w-btn w-full";
}
function updateSandboxStats() {
  const el = document.getElementById("sandbox-stats");
  if (!el) return;
  if (!game.sandbox) { el.textContent = "arena mode — fixed walled board"; return; }
  const d = voxel3D && voxel3D.sandboxDebug ? voxel3D.sandboxDebug() : null;
  if (!d) { el.textContent = `seed ${game.seed} — 2D fallback viewport`; return; }
  const ch = d.chunks || { loaded: 0, generated: 0, evicted: 0 };
  const st = d.structures || { towers: 0, landmarks: 0 };
  el.textContent = `seed ${d.seed} · arch ${d.arch || "DEFAULT"} · towers ${st.towers} · landmarks ${st.landmarks} · head ${d.head ? d.head.x + "," + d.head.y : "?"} · chunks ${ch.loaded} (+${ch.generated}/-${ch.evicted}) · blocks ${d.blocks} · props ${d.props}`;
}
// World Chronicle panel → Living World Feed (worm#66 → worm#109): milestone
let feedRenderedRev = -1;
/** @type {Record<string, any>[]} */
let feedEntries = [];
function updateJournalCard(writing = false) {
  const authorEl = document.getElementById("journal-author");
  const textEl = document.getElementById("journal-text");
  const srcEl = document.getElementById("journal-source");
  if (!authorEl || !textEl || !srcEl) return;
  if (writing) {
    srcEl.textContent = "writing…";
    return;
  }
  const jEntries = serverWorldSync.state.living?.journal?.entries;
  let latest = Array.isArray(jEntries) && jEntries.length ? jEntries[jEntries.length - 1] : null;
  if (!latest && game.chron) {
    const evs = game.chron.events();
    for (let i = evs.length - 1; i >= 0; i--) {
      if (evs[i] && evs[i].kind === "WORLD_JOURNAL") {
        const d = /** @type {Record<string, any>} */ (evs[i].data || {});
        latest = { author: d.resident || "Resident", archetype: d.archetype || "", text: d.text || "", source: d.source || "" };
        break;
      }
    }
  }
  if (!latest) {
    authorEl.textContent = "No entry yet";
    textEl.textContent = serverWorldSync.state.error
      ? `Server sync unavailable (${serverWorldSync.state.error}).`
      : game.sandbox
        ? "Waiting for world material — or click Write Entry now."
        : "Enter Sandbox or click Write Entry to summon today's resident devlog.";
    srcEl.textContent = serverWorldSync.state.ok ? "ready" : "—";
    return;
  }
  const arch = latest.archetype ? ` · ${latest.archetype}` : "";
  authorEl.textContent = `📖 ${latest.author || "Resident"}${arch}`;
  textEl.textContent = latest.text || "";
  const badge = latest.source === "llm" ? "LLM" : latest.source === "template" ? "TEMPLATE" : "CACHED";
  srcEl.textContent = latest.day ? `${badge} · day ${latest.day}` : badge;
}

const btnJournalWrite = document.getElementById("btn-journal-write");
if (btnJournalWrite) {
  btnJournalWrite.addEventListener("click", async () => {
    sfx.play("ui");
    /** @type {HTMLButtonElement} */ (btnJournalWrite).disabled = true;
    updateJournalCard(true);
    try {
      const st = await serverWorldSync.requestJournal();
      updateJournalCard(false);
      if (st.ok && st.living?.journal?.entries?.length) {
        const last = st.living.journal.entries[st.living.journal.entries.length - 1];
        showToast(`World Journal (${last.source || "ok"}) — ${last.author}`);
      } else {
        showToast(st.error ? `Journal sync failed: ${st.error}` : "No journal entry returned");
      }
    } finally {
      /** @type {HTMLButtonElement} */ (btnJournalWrite).disabled = false;
    }
  });
}

const btnJournalSync = document.getElementById("btn-journal-sync");
if (btnJournalSync) {
  btnJournalSync.addEventListener("click", async () => {
    sfx.play("ui");
    if (!game.sandbox) {
      showToast("Sync Now runs in Sandbox — use Write Entry for an instant journal");
      return;
    }
    const st = await serverWorldSync.syncNow();
    updateJournalCard(false);
    showToast(st.ok ? `Synced ${st.theme} (ledger +${st.appliedLedger}, feed +${st.appliedFeed})` : `Sync failed: ${st.error || "offline"}`);
  });
}

function updateChroniclePanel() {
  const el = document.getElementById("chronicle-stats");
  const feedEl = document.getElementById("world-feed");
  if (!el || !feedEl || !game.chron) return;
  const s = game.chron.stats();
  el.textContent = `chronicle ${s.total} · pr ${s.byKind.MERGED_PR} · commit ${s.byKind.GITOPS_COMMIT} · crash ${s.byKind.CRASH_SITE} · best ${s.byKind.HIGH_SCORE} · escape ${s.byKind.STUCK_ESCAPE} · surge ${s.byKind.LLM_SURGE}`;
  const rev = game.chron.rev();
  if (rev === feedRenderedRev) return; // no world mutation since last render
  feedRenderedRev = rev;
  feedEntries = buildFeedEntries(game.chron.events());
  renderWorldFeed(feedEl);
  updateJournalCard(false);
}
function renderWorldFeed(feedEl) {
  feedEl.textContent = "";
  if (!feedEntries.length) {
    const empty = document.createElement("div");
    empty.className = "w-feed-empty";
    empty.textContent = "no world history yet — play a run or merge a PR";
    feedEl.appendChild(empty);
    return;
  }
  for (const entry of feedEntries) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "w-feed-row";
    row.dataset.tone = entry.tone;
    row.dataset.id = entry.id;
    if (!entry.spatial) row.setAttribute("aria-disabled", "true");
    row.title = entry.spatial
      ? "Focus the camera on this event"
      : "Read-only feed entry — history never touches the map";
    const head = document.createElement("div");
    head.className = "w-feed-head";
    const glyph = document.createElement("span");
    glyph.className = "w-feed-glyph";
    glyph.textContent = entry.glyph;
    const label = document.createElement("span");
    label.className = "w-feed-label";
    label.textContent = entry.label;
    head.appendChild(glyph);
    head.appendChild(label);
    if (entry.readOnly) {
      const badge = document.createElement("span");
      badge.className = "w-feed-badge";
      badge.textContent = "read-only";
      head.appendChild(badge);
    }
    const meta = document.createElement("span");
    meta.className = "w-feed-meta";
    meta.textContent = `day ${entry.day} · ${entry.date}${entry.x !== null ? ` · ${entry.x},${entry.y}` : ""}`;
    head.appendChild(meta);
    const text = document.createElement("div");
    text.className = "w-feed-text";
    text.textContent = entry.text || entry.kind;
    row.appendChild(head);
    row.appendChild(text);
    feedEl.appendChild(row);
  }
}
// Click-to-focus (worm#109): a spatial entry pans the camera to the event
// cell; read-only GitOps entries never focus (no map presence to jump to).
function focusWorldEntry(id) {
  const entry = feedEntries.find((e) => e.id === id);
  if (!entry) return;
  if (entry.readOnly || !entry.spatial) {
    showToast("Read-only feed entry — history never touches the map");
    return;
  }
  if (voxel3D && voxel3D.focusCell) {
    voxel3D.focusCell(entry.x, entry.y);
    showToast(`Camera focused — ${entry.label} @ ${entry.x},${entry.y}`);
  } else {
    // 2D fallback: own the sandbox viewport until the TTL expires.
    game.focusView = { x: entry.x, y: entry.y, until: performance.now() + 6000 };
    showToast(`View focused — ${entry.label} @ ${entry.x},${entry.y}`);
  }
}
document.getElementById("world-feed").addEventListener("click", (e) => {
  const row = e.target instanceof HTMLElement ? e.target.closest(".w-feed-row") : null;
  if (row instanceof HTMLElement && row.dataset.id) { sfx.play("ui"); focusWorldEntry(row.dataset.id); }
});
// Branch scope label (worm#109): the HEAD branch the chronicle seed baked.
const feedBranchEl = document.getElementById("world-feed-branch");
if (feedBranchEl && GITOPS_BRANCH) feedBranchEl.textContent = `branch: ${GITOPS_BRANCH}`;

// Species, sandbox NPC ecosystem, and dream status lines (decoupled):
// same 600 ms cadence as the sandbox stats.
function updateSpeciesStats() {
  const el = document.getElementById("species-stats");
  if (!el) return;
  const sp = SPECIES_BY_ID[game.species];
  const brain = sp ? sp.pilotBrain : "classic-v1";
  el.textContent = `brain: ${brain} · player meals ${game.speciesEaten}`;
}
function updateEcoStats() {
  const el = document.getElementById("eco-stats");
  if (!el) return;
  if (!game.ecoEnabled) {
    el.textContent = "ecosystem: off — no sandbox NPCs";
  } else if (game.sandbox && game.eco) {
    const alive = game.eco.worms.filter((w) => w.alive).length;
    const eaten = game.eco.worms.reduce((s, w) => s + w.eaten, 0);
    const residents = game.residents ? game.residents.residents.length : 0;
    el.textContent = `ecosystem: ${alive}/${game.eco.worms.length} NPCs · NPC meals ${eaten}`
      + (residents ? ` · ${residents} named residents` : "");
  } else {
    el.textContent = "ecosystem: on (sandbox-only — enable Sandbox for NPCs)";
  }
}
function updateDreamStatus() {
  const el = document.getElementById("dream-status");
  if (!el) return;
  if (!game.dreamsEnabled) {
    el.textContent = "dreams: off";
  } else if (game.dream) {
    const left = Math.max(0, Math.round((game.dream.endsAt - performance.now()) / 1000));
    el.textContent = `dream: ${game.dream.def.label} — ${left}s left`;
  } else {
    const st = game.dreamScheduler ? game.dreamScheduler.state(performance.now()) : null;
    el.textContent = `dreams: next sweep ~${st ? Math.round(st.nextInMs / 1000) : "?"}s · fired ${st ? st.count : 0}`;
  }
}
function applySandbox(on, seed) {
  const res = setSandbox(on, seed);
  syncSandboxBtn();
  updateSandboxStats();
  sfx.play("ui");
  showToast(res.on ? `Sandbox on — infinite world, seed ${res.seed}` : "Sandbox off — arena restored");
  if (window.__fireEvent) window.__fireEvent({ source: "sandbox", severity: "info", payload: { mode: res.on ? "on" : "off", seed: res.seed } });
  // Server World bridge (worm#111 + worm#175): hydrate the Living World from
  serverWorldSync.syncNow();
  return res;
}
// worm#365: the mode toggle rolls a fresh world seed (it no longer reads the
// seed input — the input + Rebuild below is the only explicit-seed path).
document.getElementById("btn-sandbox").addEventListener("click", () => applySandbox(!game.sandbox));
document.getElementById("btn-sandbox-seed").addEventListener("click", () => applySandbox(game.sandbox, sandboxSeedValue()));

// Generate direct species/brain picker buttons from SPECIES_IDS so adding new
// species/brains to species.js automatically exposes them in the UI.
const speciesPickerEl = document.getElementById("species-picker");
if (speciesPickerEl) {
  for (const id of SPECIES_IDS) {
    const sp = SPECIES_BY_ID[id];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "wc-btn";
    btn.dataset.species = id;
    btn.title = `${sp.label} (${sp.pilotBrain}) — ${sp.blurb}`;
    btn.textContent = sp.label;
    speciesPickerEl.appendChild(btn);
  }
  speciesPickerEl.addEventListener("click", (ev) => {
    const target = ev.target;
    const btn = target instanceof Element ? target.closest("[data-species]") : null;
    if (!(btn instanceof HTMLElement)) return;
    const r = setSpecies(btn.dataset.species);
    if (r.ok) showToast(`${r.label} (${r.pilotBrain}) — ${r.blurb}`);
    sfx.play("ui");
    syncEcoControls();
  });
}

// Decoupled controls: species/brain (always active), dreams (independent
// toggle + force/clear + reset), and sandbox NPC ecosystem (independent toggle
// + reset). The 600 ms interval re-syncs so async sweeps never leave stale UI.
function syncSpeciesControls() {
  const spBtn = /** @type {HTMLButtonElement} */ (document.getElementById("btn-species"));
  const blurb = document.getElementById("species-blurb");
  const sp = SPECIES_BY_ID[game.species];
  if (spBtn) {
    spBtn.textContent = sp ? `Next: ${sp.label} ▸` : "Species: ▸";
  }
  if (speciesPickerEl) {
    speciesPickerEl.querySelectorAll("[data-species]").forEach((/** @type {HTMLElement} */ b) => {
      b.classList.toggle("wc-on", b.dataset.species === game.species);
    });
  }
  if (blurb && sp) {
    const picked = game.speciesOverride === game.species ? " · picked" : " · world default";
    blurb.textContent = `${sp.label} — ${sp.blurb}${picked}`;
  }
  updateSpeciesStats();
}
function syncDreamControls() {
  const toggleBtn = document.getElementById("btn-dreams-toggle");
  const dreamBtn = /** @type {HTMLButtonElement} */ (document.getElementById("btn-dream"));
  if (toggleBtn) toggleBtn.textContent = `Dreams: ${game.dreamsEnabled ? "On" : "Off"}`;
  if (dreamBtn) {
    if (game.dream) {
      dreamBtn.textContent = "Dream: Clear";
    } else {
      const nextDef = DREAM_REGISTRY[DREAM_CYCLE[dreamIdx % DREAM_CYCLE.length]];
      dreamBtn.textContent = `Dream: Force ▸ ${nextDef ? nextDef.label : "next"}`;
    }
    dreamBtn.disabled = !game.dreamsEnabled;
  }
  updateDreamStatus();
}
function syncNpcControls() {
  const ecoBtn = document.getElementById("btn-eco");
  if (ecoBtn) ecoBtn.textContent = `Ecosystem: ${game.ecoEnabled ? "On" : "Off"}`;
  // Named NPC Residents (worm#198): own toggle, default off until the cast's
  // visuals are reworked. Independent of the Ecosystem toggle.
  const residentsBtn = document.getElementById("btn-residents");
  if (residentsBtn) {
    // Sandbox-only (worm#330): the arena board can't host the cast, so the
    // control says so instead of toggling a lane that will never appear.
    if (!game.sandbox) {
      residentsBtn.textContent = "Residents: sandbox only";
      /** @type {HTMLButtonElement} */ (residentsBtn).disabled = true;
    } else {
      residentsBtn.textContent = `Residents: ${game.residentsEnabled ? "On" : "Off"}`;
      /** @type {HTMLButtonElement} */ (residentsBtn).disabled = false;
    }
  }
  const phaseBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("btn-phase"));
  if (phaseBtn) {
    phaseBtn.disabled = !game.sandbox;
    phaseBtn.textContent = game.sandbox
      ? `Building Phase: ${game.phaseThrough ? "On" : "Off"}`
      : "Building Phase: Sandbox Only";
  }
  updateEcoStats();
}
function syncDirectorControls() {
  const toggleBtn = document.getElementById("btn-director-toggle");
  const forceBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("btn-director-force"));
  const statusEl = document.getElementById("director-status");
  const speedGroup = document.getElementById("director-speed");
  if (toggleBtn) toggleBtn.textContent = `Director: ${game.directorEnabled ? "On" : "Off"}`;
  if (forceBtn) forceBtn.disabled = !game.sandbox;
  if (speedGroup) {
    speedGroup.querySelectorAll("[data-dir-speed]").forEach((/** @type {HTMLElement} */ b) => {
      b.classList.toggle("wc-on", Number(b.dataset.dirSpeed) === game.directorSpeed);
    });
  }
  if (!statusEl) return;
  if (!game.sandbox) {
    statusEl.textContent = "director: sandbox-only — enable Sandbox to run";
  } else if (!game.directorEnabled) {
    statusEl.textContent = "director: off";
  } else if (game.director) {
    const snap = game.director.snapshot();
    const tickMs = game.env.speed === "TURBO" ? 55 : game.env.speed === "SLOW" ? 150 : 95;
    const effSpeed = Math.max(0.1, game.directorSpeed || 1);
    const nextSec = Math.max(0, Math.round((snap.nextInTicks / effSpeed) * tickMs / 1000));
    const frontTxt = snap.activeFront ? ` · front: ${snap.activeFront.weather}` : "";
    statusEl.textContent = `director: next ~${nextSec}s (${game.directorSpeed}x) · ${snap.count} fired${frontTxt}`;
  }
}
function syncEcoControls() {
  syncDirectorControls();
  syncSpeciesControls();
  syncDreamControls();
  syncNpcControls();
}
document.getElementById("btn-director-toggle")?.addEventListener("click", () => {
  const r = setDirectorEnabled(!game.directorEnabled);
  showToast(r.enabled ? "World Director on — autonomous world evolution active" : "World Director paused");
  sfx.play("ui");
  syncDirectorControls();
});
document.getElementById("btn-director-force")?.addEventListener("click", () => {
  if (!game.sandbox) {
    showToast("Enable Sandbox mode for World Director events");
    return;
  }
  const r = forceDirector();
  if (!r.ok && "reason" in r && r.reason) showToast(`World Director — ${r.reason}`);
  else if ("skipped" in r && r.skipped) showToast(`World Director — skipped (${r.skipped})`);
  sfx.play("ui");
  updateChroniclePanel();
  syncDirectorControls();
});
document.getElementById("director-speed")?.addEventListener("click", (ev) => {
  const target = ev.target;
  const btn = target instanceof Element ? target.closest("[data-dir-speed]") : null;
  if (!(btn instanceof HTMLElement)) return;
  const n = Number(btn.dataset.dirSpeed);
  if (Number.isFinite(n) && n > 0) {
    game.directorSpeed = n;
    showToast(`World Director speed: ${n}x`);
    sfx.play("ui");
    syncDirectorControls();
  }
});
document.getElementById("btn-species").addEventListener("click", () => {
  const r = cycleSpecies(1);
  if (r.ok) showToast(`${r.label} (${r.pilotBrain}) — ${r.blurb}`);
  sfx.play("ui");
  syncEcoControls();
});
document.getElementById("btn-dreams-toggle").addEventListener("click", () => {
  const r = setDreamsEnabled(!game.dreamsEnabled);
  showToast(r.on
    ? "Dreams on — scheduled and manual dream sweeps enabled"
    : "Dreams off — world stays steady (species and NPCs unchanged)");
  sfx.play("ui");
  syncEcoControls();
});
// Held sweep → clear; idle → force the next dream in the cycle.
document.getElementById("btn-dream").addEventListener("click", () => {
  let r;
  if (game.dream) {
    r = clearDream();
  } else {
    const id = DREAM_CYCLE[dreamIdx % DREAM_CYCLE.length];
    r = forceDream(id);
    if (r.ok) dreamIdx += 1; // a refused force keeps its cycle slot
  }
  if (!r.ok && r.reason) showToast(`Dream — ${r.reason}`);
  sfx.play("ui");
  syncEcoControls();
});
document.getElementById("btn-dreams-reset").addEventListener("click", () => {
  const r = resetDreams();
  showToast(r.on
    ? "Dreams reset — active dream cleared and timeline restarted"
    : "Dreams reset (dreams still off)");
  sfx.play("ui");
  syncEcoControls();
});
document.getElementById("btn-eco").addEventListener("click", () => {
  const r = setEcoEnabled(!game.ecoEnabled);
  showToast(r.on
    ? "Ecosystem on — sandbox NPC population active"
    : "Ecosystem off — sandbox NPCs cleared (species and dreams unchanged)");
  sfx.play("ui");
  syncEcoControls();
});
// Named NPC Residents (worm#198): own toggle, default off. Off drops the
// cast — no spawn, render or resident feed events; on re-casts the world's
// deterministic cast with fresh arrivals.
document.getElementById("btn-residents")?.addEventListener("click", () => {
  const r = setResidentsEnabled(!game.residentsEnabled);
  showToast(r.on
    ? "Residents on — the named cast moves in (sandbox only)"
    : "Residents off — the named cast has left the world");
  sfx.play("ui");
  syncEcoControls();
});
document.getElementById("btn-phase")?.addEventListener("click", () => {
  const r = setPhaseThrough(!game.phaseThrough);
  showToast(r.on
    ? "Building Phase on — worm phases through and occasionally scrapes structures"
    : "Building Phase off — worm steers around buildings (punches through if boxed in)");
  sfx.play("ui");
  syncEcoControls();
});
document.getElementById("btn-eco-reset").addEventListener("click", () => {
  const r = resetEco();
  showToast(r.on
    ? `Ecosystem reset — ${r.npcs ? r.npcs + " NPCs respawned · " : ""}meal counters zeroed`
    : "Ecosystem reset — meal counters zeroed (ecosystem still off)");
  sfx.play("ui");
  syncEcoControls();
});
setInterval(() => { updateSandboxStats(); updateChroniclePanel(); syncEcoControls(); }, 600);
syncSandboxBtn();
updateChroniclePanel();
syncEcoControls();

document.querySelectorAll(".dpad-btn").forEach((/** @type {HTMLElement} */ btn) => {
  btn.addEventListener("click", () => {
    const map = { RIGHT: 0, DOWN: 1, LEFT: 2, UP: 3 };
    game.pendingDir = map[btn.dataset.dir];
  });
});

window.addEventListener("keydown", (e) => {
  if (document.activeElement && document.activeElement.tagName === "TEXTAREA") {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      applyEnvironmentPrompt(true);
    }
    return;
  }
  // worm#122: Escape deliberately exits Observe (the viewer asked to stop
  if (e.key === "Escape" && spectatorCtl && spectatorCtl.active) {
    spectatorCtl.toggle();
    return;
  }
  if ((e.key === "c" || e.key === "C") && !e.metaKey && !e.ctrlKey && !e.altKey) {
    if (voxel3D) { voxel3D.toggleFreeCam(); syncFreeCamBtn(); reconcileSpectator(); }
    return;
  }
  const map = { ArrowRight: 0, d: 0, D: 0, ArrowDown: 1, s: 1, S: 1, ArrowLeft: 2, a: 2, A: 2, ArrowUp: 3, w: 3, W: 3 };
  if (!game.sandbox && game.env.obstacles === "CUBE3D") {
    map.q = 4; map.Q = 4; map.PageUp = 4;
    map.e = 5; map.E = 5; map.PageDown = 5;
  }
  if (e.key in map && !game.aiMode) {
    e.preventDefault();
    game.pendingDir = map[e.key];
  }
});

document.getElementById("btn-download").addEventListener("click", () => {
  const blob = new Blob([WASM_BYTES], { type: "application/wasm" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "wasi_worm_brain.wasm";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast("Downloaded wasi_worm_brain.wasm (11.9 KB)");
});

window.addEventListener("resize", resizeCanvas);




window.__voxelScene = () => voxel3D && voxel3D.scene;

window.__voxelDebug = () => ({
  mode: rendererMode,
  ready: !!(voxel3D && voxel3D.ready),
  drawCalls: voxel3D ? voxel3D.renderer.info.render.calls : 0,
  triangles: voxel3D ? voxel3D.renderer.info.render.triangles : 0,
  fps: voxel3D ? Math.round(voxel3D.fps) : 0,
  shake: voxel3D ? voxel3D.shake : 0,
  freeCam: voxel3D ? voxel3D.freeCam : null,
  camDist: voxel3D ? +voxel3D.camDist.toFixed(2) : null,
  // worm#198: live NPC pool instance count (eco worms + named residents) —
  // 0 proves a gated lane renders nothing.
  npcPool: voxel3D ? voxel3D.npcPoolCount : 0,
  // worm#120: read-only camera ownership + pose probes (frozen snapshots);
  // cameraOwnerState carries prevOwner / lastEvent.reason / focus / version.
  cameraOwner: voxel3D ? voxel3D.cameraOwner : null,
  cameraPose: voxel3D ? voxel3D.cameraPose : null,
  cameraOwnerState: voxel3D ? voxel3D.cameraOwnerState : null,
  // worm#122: read-only Observe probe — active/owner/lastEvent/events trace +
  // planner state (shotId/phase/targetId/motion/internalT) + live pose.
  observe: voxel3D && voxel3D.observeDebug ? voxel3D.observeDebug() : null,
  // worm#124: read-only signature-shot probe — last collected bounded
  // candidates (id/generation/kind/coords/radius/expiry/frame) + anchor
  // generation. Null-safe when the renderer is not ready.
  signature: voxel3D && voxel3D.signatureDebug ? voxel3D.signatureDebug() : null,
  // issue #252: read-only christmas streamed-anchor pool probe (live counts
  // vs fixed capacity per pool) — proves the village populates while roaming.
  xmas: voxel3D && voxel3D.xmasDebug ? voxel3D.xmasDebug() : null,
  // issue #256: streamed arctic anchor pool probe (live counts vs capacity).
  arctic: voxel3D && voxel3D.arcticDebug ? voxel3D.arcticDebug() : null,
  dusk: voxel3D && voxel3D.duskDebug ? voxel3D.duskDebug() : null,
  // worm#192 (H7): read-only loaded-site watch probe — stable site identity,
  // generation, live-change counters and the last published bounded candidate.
  // Null-safe when the renderer is not ready. (Distinct from `site` below,
  // which is the worm#182 streamed-site rig census.)
  siteWatch: voxel3D && voxel3D.siteDebug ? voxel3D.siteDebug() : null,
  cloudsOn: voxel3D ? voxel3D.cloudsOn : null,
  headPos: voxel3D ? voxel3D.headPos : null,
  theme: game.env.theme,
  walls: game.env.walls,
  weather: game.env.weather,
  rainAlive: voxel3D ? voxel3D.rainAlive : 0,
  rainColor: voxel3D ? "#" + voxel3D.rainColorHex : null,
  headGlow: voxel3D ? voxel3D.headGlow : null,
  headColor: voxel3D ? "#" + voxel3D.headColorHex : null,
  foodGlow: voxel3D ? voxel3D.foodGlow : null,
  fruitCarried: voxel3D ? voxel3D.fruitCarried : null,
  headLight: voxel3D ? voxel3D.headLightI : null,
  fog: voxel3D ? "#" + voxel3D.scene.fog.color.getHexString() : null,
  clearColor: voxel3D ? voxel3D.clearColorHex : null,
  wallsVisible: voxel3D ? voxel3D.wallsVisible : null,
  dustAlive: voxel3D ? voxel3D.dustAlive : 0,
  cyberVisible: voxel3D ? voxel3D.cyberVisible : null,
  cyberHeadVisible: voxel3D ? voxel3D.cyberHeadVisible : null,
  spineCount: voxel3D ? voxel3D.spineCount : 0,
  reticleCount: voxel3D ? voxel3D.reticleCount : 0,
  portalsVisible: voxel3D ? voxel3D.portalsVisible : null,
  trailAlive: voxel3D ? voxel3D.trailAlive : 0,
  weatherFx: voxel3D ? voxel3D.weatherFxDebug() : null,
  // worm#218: voxel debris physics probe — pool census, active weather
  // profile, damage-lane writes + the deterministic state digest.
  debris: voxel3D && voxel3D.debrisDebug ? voxel3D.debrisDebug() : null,
  // worm#175: read-only landmark lane probe — frozen confirmed pose +
  // provenance meta + eased install state + lane counters (applied /
  // rejected / stale / staleDrops). Null-safe before the first hydration.
  landmark: serverWorldSync.landmarkDebug(),
  // worm#179: CYBER worksite sequence probe — what the animated hoist is
  // rendering from the confirmed pose (active/staticHidden/seq digest).
  works: voxel3D && voxel3D.cyberWorksDebug ? voxel3D.cyberWorksDebug() : null,
  // worm#182: CYBER Sandbox landmark-site probe — anchor binding, cutaway and
  // lifecycle digest for the streamed-window site rig (null off-theme / before
  // the first confirmed pose). Same observability seam as `works` above.
  site: voxel3D && voxel3D.cyberSiteDebug ? voxel3D.cyberSiteDebug() : null,
  // worm#193 (J6): GARDEN Sandbox cedar-site probe — anchor binding + lifetime
  // census for the streamed-window cedar site rig (null off-theme / before the
  // first confirmed pose). Same observability seam as `site` above.
  gardenSite: voxel3D && voxel3D.gardenSiteDebug ? voxel3D.gardenSiteDebug() : null,
  // worm#264 (P1 massing study): arcology rig census + honest screen-bounds
  // metrics projected through the ACTUAL camera (evidence harness).
  arcology: voxel3D && voxel3D.arcologyDebug ? voxel3D.arcologyDebug() : null,
  arcologyScreen: voxel3D && voxel3D.arcologyScreen ? voxel3D.arcologyScreen() : null,
  arcologyAnchor: voxel3D && voxel3D.arcologyAnchor ? voxel3D.arcologyAnchor() : null,
  // worm#194 (K5): the streamed-island VOLCANO headland rig census (null
  // off-theme / before the first window-gated frame) + its deterministic
  // anchor. Same observability seam as `gardenSite` / `arcology` above.
  headland: voxel3D && voxel3D.headlandDebug ? voxel3D.headlandDebug() : null,
  volcanoHeadlandAnchor: voxel3D && voxel3D.volcanoHeadlandAnchor ? voxel3D.volcanoHeadlandAnchor() : null,
  postfx: voxel3D && voxel3D.postfxDebug ? voxel3D.postfxDebug() : null,
  gpuGuard: {
    ...(voxel3D && voxel3D.gpuGuardDebug ? voxel3D.gpuGuardDebug() : {}),
    pacer: gpuPacerDebug(),
  },
  tune: voxel3D && voxel3D.getTune ? voxel3D.getTune() : null,
  cityFx: voxel3D ? voxel3D.cityFxDebug() : null,
  volcano: voxel3D?.volcanoDebug?.() ?? null,
  garden: voxel3D && voxel3D.gardenDebug ? voxel3D.gardenDebug() : null,
  // worm#188 (J4): GARDEN lantern-walk sequence probe — bough growth + keeper
  // procession rendered from the confirmed pose (null off-theme / before the
  // first confirmed pose). Same observability seam as `works` / `garden`.
  gardenWorks: voxel3D && voxel3D.gardenWorksDebug ? voxel3D.gardenWorksDebug() : null,
  sheen: voxel3D ? voxel3D.sheenParams() : null,
  mood: voxel3D ? voxel3D.mood : null,
  sandbox: voxel3D && voxel3D.sandboxDebug ? voxel3D.sandboxDebug() : null,
  wormLen: game.worm.length,
  foods: game.foods.length,
  score: game.score,
});

// worm#129 (B2): dev-only perf probes for the headless perf baseline harness
window.__perfStats = () => {
  const r = voxel3D && voxel3D.renderer;
  if (!r) return null;
  const info = r.info;
  return {
    calls: info.render.calls,
    triangles: info.render.triangles,
    points: info.render.points,
    lines: info.render.lines,
    geometries: info.memory.geometries,
    textures: info.memory.textures,
    programs: info.programs ? info.programs.length : -1,
  };
};
window.__sceneCensus = () => {
  if (!(voxel3D && voxel3D.scene)) return null;
  const c = { objects: 0, meshes: 0, instanced: 0, points: 0, lines: 0, sprites: 0, visible: 0, instances: 0 };
  voxel3D.scene.traverse((o) => {
    c.objects++;
    let vis = true;
    for (let p = o; p; p = p.parent) { if (!p.visible) { vis = false; break; } }
    if (vis) c.visible++;
    if (o.isInstancedMesh) { c.instanced++; c.instances += o.count; }
    else if (o.isMesh) c.meshes++;
    else if (o.isPoints) c.points++;
    else if (o.isLine || o.isLineSegments) c.lines++;
    else if (o.isSprite) c.sprites++;
  });
  return c;
};
// Read-only census of named instanced decor batches (per-theme kits), e.g.
// xmas-fairy / xmas-glow — proves a batch rendered without pixel diffing.
window.__duskBackdropDebug = () => {
  if (!(voxel3D && voxel3D.scene)) return null;
  const bg = voxel3D.scene.background;
  const horizon = voxel3D.scene.children.find((o) => o.geometry?.parameters?.width === 600);
  return {
    background: bg ? { texture: !!bg.isTexture, width: bg.image?.width || 0, height: bg.image?.height || 0, color: bg.color ? bg.color.getHexString() : null } : null,
    fog: { density: voxel3D.scene.fog?.density, color: voxel3D.scene.fog?.color.getHexString() },
    horizon: horizon ? { y: horizon.position.y, visible: horizon.visible, color: horizon.material.color.getHexString(), emissive: horizon.material.emissive?.getHexString(), intensity: horizon.material.emissiveIntensity } : null,
    surfaces: (() => {
      const out = [];
      voxel3D.scene.traverse((o) => {
        if (!o.isMesh || !o.visible) return;
        out.push({ name: o.name, instanced: !!o.isInstancedMesh, geometry: o.geometry?.type,
          color: o.material?.color?.getHexString?.() || null, position: o.position.toArray?.() || null });
      });
      return out;
    })(),
  };
};
window.__decorBatches = () => {
  if (!(voxel3D && voxel3D.scene)) return null;
  const out = [];
  voxel3D.scene.traverse((o) => {
    if (o.isInstancedMesh && o.name) {
      // worm#367: effective visibility (parent chain, as in __sceneCensus) so
      // cleanup contracts can tell parked pools (hidden, count 0) from leaks.
      let vis = true;
      for (let p = o; p; p = p.parent) { if (!p.visible) { vis = false; break; } }
      out.push({ name: o.name, count: o.count, visible: vis });
    }
  });
  return out;
};
// The fixed-step perf lanes pin the sim to the seeded core; the dream
window.__perfQuiesceDreams = () => {
  // #200: land any active sweep FIRST — nulling the scheduler underneath an
  // in-flight morph would orphan it (weather/mood/audio with no resolver).
  if (game.dream) clearDream();
  if (!game.dreamScheduler) return { quiesced: false, had: false };
  game.dreamScheduler = null;
  return { quiesced: true, had: true };
};

// Synchronous frame pump for headless probes: rAF never fires under
window.__voxelStep = (n = 1, dt = 1 / 60, t0Base = null) => {
  const t0 = t0Base == null ? performance.now() : t0Base;
  for (let i = 0; i < n; i++) {
    if (rendererMode === "3d" && voxel3D) voxel3D.render(t0 + i * 16.7, dt);
  }
};

// Weather-physics step pump: the same synchronous render advance (rAF never
// fires under --virtual-time-budget probes), named for weather drivers.
window.__stepWeather = (n = 1, dt = 1 / 60) => { window.__voxelStep(n, dt); };

// worm#149 (share): scene-link + postcard seams for the headless e2e. The
// link builder is side-effect free; the apply seam rides the SAME boot path
// function; the capture hook mirrors the Download button minus the anchor.
window.__shareSceneLink = () => currentSceneLinkUrl();
window.__shareApplySceneLink = (ref) => {
  // Accept a full URL, a ?search string, or a bare payload.
  let search = String(ref == null ? "" : ref);
  if (search.includes("://") || search.startsWith("/")) {
    try {
      search = new URL(search, location.origin).search;
    } catch {
      return { ok: false, error: { code: "bad-ref", message: "not a URL" } };
    }
  } else if (!search.startsWith("?") && !search.includes("=")) {
    search = `?${SCENE_LINK_PARAM}=${search}`;
  }
  const parsed = parseSceneLink(search);
  if (!parsed) return { ok: false, error: { code: "absent", message: "no scene param" } };
  if (parsed.ok === false) return parsed;
  const res = applyScene(parsed.scene, false);
  return { ...res, scene: parsed.scene };
};
window.__postcardCapture = (opts = {}) => capturePostcard(opts);

// Stuck-guard hooks (worm#45): headless wedge repro + training-corpus export.
window.__stuckState = () => (game.stuck ? game.stuck.state() : null);
window.__arcticAnchorsDebug = () => (voxel3D && voxel3D.arcticDebug ? voxel3D.arcticDebug() : null);
window.__stuckCorpus = () => corpusJSONL();
window.__stuckCorpusClear = () => { clearCorpus(); };

// World Scribe hooks (worm#66): chronicle observability + deterministic world
window.__chronicle = () => {
  const s = game.chron.stats();
  return {
    ...s,
    recent: game.chron.events().slice(-8).map((e) => ({ kind: e.kind, x: e.x, y: e.y, lore: loreFor(e) })),
  };
};
window.__chronicleClear = () => game.chron.clear();
window.__chronicleAdd = (kind, x, y, data) => {
  const ev = makeEvent(kind, x, y, data || {});
  if (!ev) return { appended: false, reason: "invalid event" };
  const stored = game.chron.append(ev);
  return stored ? { appended: true, id: stored.id, seq: stored.seq } : { appended: false, reason: "duplicate id" };
};
window.__chronicleWorld = (x, y) => ({
  base: cellAt(game.seed, x, y, null, game.env.obstacles, game.arch),
  mutated: cellAt(game.seed, x, y, game.chron, game.env.obstacles, game.arch, game.ledger),
  overlay: overlayOf(game.chron, x, y, SAFE_RADIUS),
  ledger: game.ledger.slotState(game.seed, game.arch, Math.floor(x / game.arch.slot), Math.floor(y / game.arch.slot)),
});
// Living World Feed probe (worm#109): feed shape + counts for headless
// drivers — spatial (camera-focusable) vs read-only GitOps entries.
window.__worldFeed = () => {
  const entries = buildFeedEntries(game.chron.events());
  return {
    count: entries.length,
    branch: GITOPS_BRANCH || "",
    spatial: entries.filter((e) => e.spatial).length,
    readOnly: entries.filter((e) => e.readOnly).length,
    latest: entries.slice(0, 5).map((e) => ({
      kind: e.kind, day: e.day, date: e.date, text: e.text,
      spatial: e.spatial, readOnly: e.readOnly,
    })),
  };
};

// World Mutation Ledger hooks (worm#106): slot-based world evolution replacing
window.__ledger = () => {
  const s = game.ledger.stats();
  return {
    ...s,
    recent: game.ledger.list().slice(-8),
  };
};
window.__ledgerClear = () => game.ledger.clear();
window.__ledgerAdd = (kind, sx, sy, data) => {
  const m = makeMutation(kind, sx, sy, data || {});
  if (!m) return { appended: false, reason: "invalid mutation" };
  const stored = game.ledger.append(m);
  return stored ? { appended: true, id: stored.id, rev: game.ledger.rev() } : { appended: false, reason: "rejected" };
};

// Ecosystem & dream hooks (worm#67): headless verification + demo lane.
window.__ecosystem = () => (game.eco ? {
  resident: game.species,
  playerMeals: game.speciesEaten,
  telemetry: ecosystemTelemetry(game.eco),
  summary: ecosystemSummary(game.eco),
} : null);
window.__dreamState = () => ({
  enabled: game.dreamsEnabled,
  active: game.dream
    ? { id: game.dream.id, label: game.dream.def.label, endsInMs: Math.max(0, Math.round(game.dream.endsAt - performance.now())) }
    : null,
  schedule: game.dreamScheduler ? game.dreamScheduler.state(performance.now()) : null,
});
window.__dreamForce = (id) => { const r = forceDream(id); syncEcoControls(); return r; };
window.__dreamClear = () => { const r = clearDream(); syncEcoControls(); return r; };
window.__dreamsToggle = (on) => { const r = setDreamsEnabled(on); syncEcoControls(); return r; };
window.__dreamsReset = () => { const r = resetDreams(); syncEcoControls(); return r; };

// World Director hooks (worm#108): inspect + drive the autonomous evolution
window.__director = () => (game.director
  ? { enabled: game.directorEnabled, speed: game.directorSpeed, ...game.director.snapshot() }
  : null);
window.__directorForce = (lane) => forceDirector(lane);
window.__directorToggle = (on) => setDirectorEnabled(on === undefined ? !game.directorEnabled : on);
window.__directorSpeed = (mult) => {
  const n = Number(mult);
  game.directorSpeed = Number.isFinite(n) ? Math.min(16, Math.max(0, n)) : 1;
  return { speed: game.directorSpeed };
};
window.__directorReset = () => resetDirector();

// Worm contact lane hook (worm#204): read-only scrape-lane snapshot — lane
// tick, cumulative chips, tracked cooldown slots, tuning bounds.
window.__wormScrapes = () => (game.wormScrapes ? { ...game.wormScrapes.snapshot(), phaseThrough: game.phaseThrough } : null);
window.__phaseThroughToggle = (on) => {
  const r = setPhaseThrough(on === undefined ? !game.phaseThrough : !!on);
  syncEcoControls();
  return r;
};

// worm#217: weather-lane readback for e2e evidence — the live env pair plus
// the director's active front (what a theme hop / ledger switch resolves
// against) and the HUD read-backs (pill + menu selection). Read-only.
window.__weatherState = () => {
  const row = document.querySelector('.wc-row[data-attr="weather"]');
  const on = row ? /** @type {HTMLElement} */ (row.querySelector(".wc-btn.wc-on")) : null;
  const pill = document.getElementById("pill-weather");
  return {
    weather: game.env.weather,
    theme: game.env.theme,
    activeFront: game.director ? game.director.snapshot().activeFront : null,
    pill: pill ? pill.textContent : null,
    menuSelection: on ? on.dataset.val : null,
  };
};

// worm#220: read-only readback of the theme-native meteor palette for e2e
// evidence — which style the live theme resolves to, with the key colors as
// hex strings. Read-only; never mutates game state.
window.__meteorStyle = () => {
  const s = meteorStyle(game.env.theme);
  const hex = (n) => "#" + ((n >>> 0) & 0xffffff).toString(16).padStart(6, "0");
  return {
    theme: game.env.theme,
    id: s.id,
    flash: s.flash,
    sparkA: s.sparkA,
    sparkB: s.sparkB,
    sheet: s.sheet,
    rock: hex(s.rock),
    holoA: hex(s.holoA),
    holoB: hex(s.holoB),
    trailCore: hex(s.trailCore),
    trailA: hex(s.trailA),
    trailB: hex(s.trailB),
    loomL: hex(s.loomL),
    loomR: hex(s.loomR),
  };
};

// Species / brain hooks (decoupled from dreams and NPC ecosystem).
window.__speciesSet = (id) => { const r = setSpecies(id); syncEcoControls(); return r; };
window.__speciesCycle = (dir) => { const r = cycleSpecies(dir == null ? 1 : dir); syncEcoControls(); return r; };
window.__speciesState = () => {
  const sp = SPECIES_BY_ID[game.species];
  return {
    species: game.species,
    override: game.speciesOverride,
    label: sp ? sp.label : null,
    blurb: sp ? sp.blurb : null,
    pilotBrain: sp ? sp.pilotBrain : null,
    brainVariant: sp ? sp.brainVariant : null,
    playerMeals: game.speciesEaten,
  };
};

// Sandbox NPC ecosystem hooks.
window.__ecoToggle = (on) => { const r = setEcoEnabled(on); syncEcoControls(); return r; };
window.__ecoReset = () => { const r = resetEco(); syncEcoControls(); return r; };
// Named NPC Residents (worm#198): toggle the named cast lane (persisted,
// default off). Independent of __ecoToggle.
window.__residentsToggle = (on) => { const r = setResidentsEnabled(on); syncEcoControls(); return r; };
window.__ecoState = () => ({
  enabled: game.ecoEnabled,
  dreamsEnabled: game.dreamsEnabled,
  residentsEnabled: game.residentsEnabled,
  // The lane only exists in the sandbox (worm#330); `residentsActive` is what
  // the world actually contains right now, as opposed to the stored intent.
  residentsActive: !!game.residents,
  sandbox: !!game.sandbox,
  species: game.species,
  override: game.speciesOverride,
  npcs: game.eco ? game.eco.worms.filter((w) => w.alive).length : 0,
  // Named NPC Residents (worm#110): cast size + per-resident routine state.
  residents: game.residents ? game.residents.residents.length : 0,
  dreamActive: game.dream ? game.dream.id : null,
  scheduler: !!game.dreamScheduler,
  playerMeals: game.speciesEaten,
});
// Named NPC Residents (worm#110): the full cast snapshot — names, archetypes,
// species/brains, home slots, routine states, moods, milestone counters.
window.__residents = () => residentSummary(game.residents);
// worm#330 QA: per-resident occupancy audit — proves a pedestrian is never
// found on solid terrain, a prop, a structure or an active work cell, in
// either its logical cell or its continuous render position.
window.__residentAudit = () => {
  const occ = createOccupancy({
    seed: game.seed, chron: game.chron, obstacles: game.env.obstacles,
    arch: game.arch, ledger: game.ledger, sandbox: game.sandbox,
    wormBody: game.sandbox ? null : game.worm,
  });
  const list = (game.residents ? game.residents.residents : []).map((r) => ({
    id: r.id, name: r.name,
    cell: [r.pos.x, r.pos.y],
    cont: [Number.isFinite(r.fx) ? +r.fx.toFixed(2) : r.pos.x,
           Number.isFinite(r.fy) ? +r.fy.toFixed(2) : r.pos.y],
    cellBlocked: occ.blocked(r.pos.x, r.pos.y),
    contBlocked: occ.blocked(r.fx, r.fy),
    moving: !!r.moving,
    evacuating: !!r.evacuating,
  }));
  return {
    hasWorld: occ.hasWorld,
    count: list.length,
    // QA probe so a harness can prove the predicate is seeing a dense world
    // rather than an empty one (otherwise "zero violations" proves nothing).
    probe: (x, y) => occ.blocked(x, y),
    // Resting on blocked ground is the violation; walking off it is not.
    violations: list.filter((e) => (e.cellBlocked || e.contBlocked) && !e.evacuating),
    list,
  };
};

// Event-motivated camera follow (worm#125, A6): inject a live story event
window.__storyOffer = (evt) => (voxel3D && voxel3D.storyEvent ? voxel3D.storyEvent(evt) : false);
window.__storyDebug = () => (voxel3D && voxel3D.storyDebug ? voxel3D.storyDebug() : null);
window.__storyClear = (reason) => (voxel3D && voxel3D.storyClear ? voxel3D.storyClear(reason) : false);
// Loaded-site watch probe (worm#192, H7): frozen snapshot of the bounded
// candidate state for the headless evidence harness.
window.__siteWatchDebug = () => (voxel3D && voxel3D.siteDebug ? voxel3D.siteDebug() : null);

// ---- Timeline Scrubber + Observe spectator (worm#68 / worm#122) -----------
let scrubberUI = null;
let spectatorUI = null;
// worm#122: set by mountTimelineUI; the Escape handler exits Observe through
// the controller's own toggle (the only path that reports to the viewer).
let spectatorCtl = null;
// worm#123: set by mountTimelineUI — the Observe-only ambient HUD (idle chrome
// hide + touch wake). Reconciled from onToggle + reconcileSpectator.
let ambientHud = null;
function mountTimelineUI() {
  const scrubber = createScrubber(game, {
    // Snap the 3D camera/segments so a scrub jump doesn't lerp across worlds.
    onRender: () => { if (rendererMode === "3d" && voxel3D && voxel3D.snapSegments) voxel3D.snapSegments(); },
    // worm#125 (A6): a replay seek rewinds the world — event-motivated camera
    // stories from the run being reviewed must not motivate shots in it. Clear
    // on every seek (scrub steps + the return to live).
    onSeek: () => { if (rendererMode === "3d" && voxel3D && voxel3D.storyClear) voxel3D.storyClear("replay-seek"); },
  });
  scrubberUI = mountScrubberUI(scrubber, game);

  // ---- Portable replay envelopes (worm#150) --------------------------------
  // A history replay is an excursion on THIS SAME scrubber: the live session
  // (world + render context) is stashed on entry and restored exactly on
  // exit, and the worm#175 gate (isReplaying → reviewing) suppresses live
  // landmark reads while reviewing — so a past moment is revisited without
  // rewinding the authoritative world and without any server catch-up.
  /** @type {{ envelope: any, ctx: any } | null} */
  let historyRef = null;

  /** Validate + load a captured envelope as the history review source.
   * @param {any} envelope
   * @returns {{ ok: true, end: number } | { ok: false, error: { code: string, message: string } }} */
  function loadHistoryReplay(envelope) {
    if (scrubber.reviewing) {
      return { ok: false, error: { code: "busy", message: "exit the current review first (Live)" } };
    }
    const ctx = resolveHistoryContext(envelope);
    // The anchor check rides the import: a tick-0 replay proves the log matches
    // this build's seeded world before anything historical is shown.
    const verify = replayEnvelope(envelope, ctx, 0);
    if (verify.ok === false) return verify;
    const loaded = scrubber.loadHistory({
      dirs: envelope.dirs,
      end: envelope.tickBounds.end,
      events: envelope.events,
      simConfig: simConfigFor(envelope, ctx),
      render: {
        seed: envelope.seed,
        obstacles: envelope.config.obstacles,
        chron: ctx.chron,
        arch: ctx.arch,
        ledger: ctx.ledger,
      },
    });
    if (!loaded) {
      return { ok: false, error: { code: "busy", message: "the scrubber refused the history source" } };
    }
    scrubber.enterReview(envelope.tickBounds.end);
    historyRef = { envelope, ctx };
    if (scrubberUI) scrubberUI.refresh(); // label/markers reflect history at once
    return { ok: true, end: envelope.tickBounds.end };
  }

  const replayExportBtn = document.getElementById("btn-replay-export");
  const replayImportBtn = document.getElementById("btn-replay-import");
  const replayImportFile = /** @type {HTMLInputElement | null} */ (document.getElementById("replay-import-file"));

  if (replayExportBtn) {
    replayExportBtn.addEventListener("click", () => {
      const res = buildEnvelope(game);
      if (res.ok === false) { showToast(`Replay export failed — ${res.error.message}`); return; }
      // Local-only export: a Blob download, never an upload.
      const blob = new Blob([JSON.stringify(res.envelope, null, 1)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `worm-replay-${res.envelope.seed}-t${res.envelope.tickBounds.end}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showToast("Replay exported — portable local envelope (nothing uploaded)");
    });
  }
  if (replayImportBtn && replayImportFile) {
    replayImportBtn.addEventListener("click", () => replayImportFile.click());
    replayImportFile.addEventListener("change", async () => {
      const file = replayImportFile.files && replayImportFile.files[0];
      replayImportFile.value = ""; // re-selecting the same file must fire change
      if (!file) return;
      if (file.size > MAX_ENVELOPE_BYTES) {
        showToast(`Replay rejected — file is over the ${MAX_ENVELOPE_BYTES / 1024} KB bound`);
        return;
      }
      let text = "";
      try { text = await file.text(); } catch (e) {
        showToast("Replay rejected — the file could not be read");
        return;
      }
      const parsed = parseReplayText(text);
      if (parsed.ok === false) { showToast(`Replay rejected — ${parsed.error.code}: ${parsed.error.message}`); return; }
      const load = loadHistoryReplay(parsed.envelope);
      if (load.ok === false) { showToast(`Replay rejected — ${load.error.code}: ${load.error.message}`); return; }
      showToast(`Historical replay loaded — Tick 0..${load.end} in isolation; Live returns to the running session`);
      if (scrubberUI) scrubberUI.refresh();
    });
  }

  // Headless evidence + harness hooks (same pattern as __scrubber/__spectator).
  window.__replayExport = () => buildEnvelope(game);
  window.__replayImport = (raw) => {
    const parsed = typeof raw === "string" ? parseReplayText(raw) : parseEnvelope(raw);
    if (!parsed.ok) return parsed;
    return loadHistoryReplay(parsed.envelope);
  };
  window.__replayExit = () => {
    const r = scrubber.exitReview();
    if (!scrubber.historyLoaded) historyRef = null;
    return r;
  };
  // Isolated digest at a tick for the loaded envelope (acceptance evidence:
  // start/middle/end parity across reload without touching the live world).
  window.__replayDigest = (tick) => {
    if (!historyRef || !scrubber.historyLoaded) return null;
    const r = replayEnvelope(historyRef.envelope, historyRef.ctx, Math.round(Number(tick)));
    return r.ok ? r.digest : null;
  };
  window.__replayLiveDigest = () => stateDigest(game);
  window.__replayState = () => ({
    reviewing: scrubber.reviewing,
    mode: scrubber.mode,
    tick: scrubber.tick,
    maxTick: scrubber.maxTick(),
    historyLoaded: scrubber.historyLoaded,
  });
  const spectator = createSpectator(game, {
    // applyWorld swaps theme/chrome; theme is NOT a sim-affecting attr (see
    // simConfigKey in game.js), so the run keeps stepping and replay
    // determinism is untouched — the spectator never interrupts the sim.
    onHop: (theme) => { applyWorld({ theme }); if (spectatorUI) spectatorUI.refresh(); },
    // worm#122: the spectator's camera mode is Observe — one entry/exit in
    onToggle: (active) => {
      sfx.play("ui");
      if (active && !(rendererMode === "3d" && voxel3D)) {
        // 2D fallback has no cinematic camera: revert and explain (the button
        // is dimmed for the same reason).
        spectator.setActive(false);
        if (spectatorUI) spectatorUI.refresh();
        showToast("Observe needs the 3D voxel renderer — unavailable in 2D");
        return;
      }
      const before = voxel3D ? voxel3D.observe : false;
      if (voxel3D) voxel3D.setObserve(active);
      const after = voxel3D ? voxel3D.observe : false;
      syncFreeCamBtn(); // Observe entry clears Free Cam — keep both buttons honest
      // The Escape path reaches onToggle without the button's own click
      if (spectatorUI) spectatorUI.refresh();
      // worm#123: the ambient HUD follows the same authoritative state —
      // entering arms the idle hide + wake listeners, leaving restores the
      // saved dock/tab chrome and disarms the single poll timer.
      if (ambientHud) ambientHud.syncObserve(!!(voxel3D && voxel3D.observe));
      // Report real transitions only: a click consumed by a session state
      // that already changed (external exit reconciled a tick late) must not
      // toast — the viewer hears about what actually happened to the camera.
      if (after !== before) {
        showToast(active
          ? "Observe on — seeded wide/arc/follow shots; drag or scroll to take over, Esc to exit"
          : "Observe off — camera reattached to the worm");
      }
    },
  });
  spectatorCtl = spectator;
  spectatorUI = mountSpectatorUI(spectator, game, document, {
    // Reconcile the button with the renderer's authoritative Observe state:
    // Escape, Free Cam taking over and the 2D fallback all end Observe
    // outside the button path.
    readObserve: () => !!(rendererMode === "3d" && voxel3D && voxel3D.observe),
    observeSupported: () => rendererMode === "3d" && !!voxel3D,
  });
  // worm#123: ambient HUD — Observe-only idle chrome hide + touch wake.
  ambientHud = mountAmbientHud({
    readObserve: () => !!(rendererMode === "3d" && voxel3D && voxel3D.observe),
    captureChrome: () => dockTabsApi
      ? { dockCollapsed: dockTabsApi.dockCollapsed(), selectedTab: dockTabsApi.selectedTab() }
      : null,
    restoreChrome: (saved) => {
      if (!dockTabsApi || !saved) return;
      // Tab first, dock visibility second: selectTab auto-expands a collapsed
      // dock, so the saved collapsed state must be the last write.
      if (saved.selectedTab) dockTabsApi.selectTabSilent(saved.selectedTab);
      if (saved.dockCollapsed !== dockTabsApi.dockCollapsed()) {
        dockTabsApi.setDockCollapsedSilent(saved.dockCollapsed);
      }
    },
  });
  // Expose for the headless e2e harness + debug hooks.
  window.__scrubber = scrubber;
  // worm#175: the server-world landmark lane's replay gate — live landmark
  // reads are suppressed while this scrubber reports `reviewing`.
  scrubberRef = scrubber;
  window.__spectator = spectator;
  // worm#123: snapshot probe (state, idleMs, timerArmed, chromeHidden,
  // counters); patch { idleMs } reconfigures the idle window so a harness can
  // exercise hides on a short cadence.
  window.__ambientHud = (patch) => {
    if (patch && typeof patch === "object" && patch.idleMs !== undefined && ambientHud) {
      ambientHud.configure(patch.idleMs);
    }
    return ambientHud ? ambientHud.snapshot() : null;
  };
}

// Boot
window.onload = async () => {
  await initWasm();
  /** @type {HTMLTextAreaElement} */ (document.getElementById("env-editor")).value = "cyberpunk neon turbo with a feast of apples and wrap walls";
  buildWorldControls();
  initCollapsibles();
  initSectionCollapsibles();
  initDockTabs();
  const arenaWrap = document.getElementById("arena-wrap");
  if (arenaWrap && typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => resizeCanvas()).observe(arenaWrap);
  }
  // worm#345: once Tone.js has loaded and the boot unlock attempt settles,
  // reflect the honest autoplay state on the SFX button (click-to-enable
  // while the browser still holds the context suspended).
  sfx.init().then(() => syncSfxButton()).catch(() => {});
  mountReactiveMenu(initReactive());
  // Debug/test hooks for the LLM drive lane.
  window.__llmToggle = () => document.getElementById("btn-llm").click();
  window.__llmEngine = (id) => {
    const b = document.querySelector(`#llm-engine [data-engine="${id}"]`);
    if (b instanceof HTMLElement) b.click();
  };
  window.__llmState = llmState;
  window.__clusterSnapshot = onClusterSnapshot;
  window.__clusterState = clusterState;
  window.__wormHead = () => ({ ...game.worm[0] });
  // worm#156 (A7 soak): expose the worm#64 benchmark seam so a headless
  window.__pilotOverride = (policy) => {
    game.pilotOverride = policy === undefined ? null : policy;
    return game.pilotOverride === null;
  };
  // worm#264 (P1 massing study) headless-evidence seams. All null-by-default
  window.__setCamPose = (pose) => (voxel3D && voxel3D.setCamPose ? voxel3D.setCamPose(pose) : null);
  window.__setWormCell = (x, y) => {
    const hx = Math.floor(Number(x)), hy = Math.floor(Number(y));
    if (!Number.isFinite(hx) || !Number.isFinite(hy) || !game.worm.length) return null;
    const old = game.worm[0];
    const dx = hx - old.x, dy = hy - old.y;
    // Straight trail along the dominant axis from the old head to the new one.
    const horiz = Math.abs(dx) >= Math.abs(dy);
    const ax = horiz ? (Math.sign(dx) || 1) : 0;
    const ay = horiz ? 0 : (Math.sign(dy) || 1);
    for (let i = 0; i < game.worm.length; i++) {
      game.worm[i].x = hx - ax * i;
      game.worm[i].y = hy - ay * i;
    }
    return { x: hx, y: hy, len: game.worm.length };
  };
  // Deterministic step pump: headless virtual time starves rAF, so probes
  // drive stepGame() synchronously instead of waiting on frames.
  window.__stepWorm = (n = 1) => { for (let i = 0; i < n; i++) stepGame(); };
  // Sandbox probes: toggle + state JSON + synchronous step/render pump.
  // rAF never fires under --virtual-time-budget, so headless drivers pump
  // stepGame() + voxel3D.render() directly through __stepSandbox(n).
  window.__sandboxToggle = (on) => {
    // worm#365: mirrors the HUD button — a flip rolls a fresh seed unless the
    // caller pins one through the seed input + Rebuild path.
    applySandbox(on === undefined ? !game.sandbox : !!on);
    return window.__sandboxState();
  };
  window.__sandboxState = () => ({
    on: game.sandbox,
    seed: game.seed,
    theme: game.env.theme,
    allowed: sandboxAllowed(),
    head: game.worm[0] ? { x: game.worm[0].x, y: game.worm[0].y } : null,
    score: game.score,
    foods: game.foods.length,
    mode: rendererMode,
    sandbox: voxel3D && voxel3D.sandboxDebug ? voxel3D.sandboxDebug() : null,
  });
  // Per-world architecture (worm#83): override the generator's spec — the
  window.__sandboxArch = (patch) => {
    if (patch !== null && patch !== undefined && typeof patch !== "string" && typeof patch !== "object") {
      return { ok: false, reason: "patch must be null, a spec id string, or a spec object" };
    }
    game.archOverride = patch === undefined ? null : patch;
    const a = refreshArch();
    return {
      ok: true,
      arch: a.id,
      override: game.archOverride,
      slot: a.slot,
      structures: a.structures.length,
      landmarks: a.landmarks.length,
      densities: { landmarkPct: a.landmarkPct, structurePct: a.structurePct, basePct: a.basePct },
    };
  };
  window.__stepSandbox = (n = 1) => {
    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      stepGame();
      if (rendererMode === "3d" && voxel3D) voxel3D.render(t0 + i * 16.7, 1 / 60);
    }
    return window.__sandboxState();
  };
  // Sandbox ambient-cue probe (issue #62): fire a cue by name and read the
  // fired-cue counters back — proves the district trigger and its rate limit
  // headlessly (sound production depends on autoplay state).
  window.__sfxCue = (name) => { sfx.play(name); return sfx.cueState(); };
  // Per-source volume mixer probe: read the live trims, or set them (headless
  // verification of the audio mixer + its localStorage persistence).
  window.__audioMix = () => sfx.getSourceVolumes();
  window.__audioAmbient = () => sfx.ambientDebug();
  window.__setAudioMix = (m) => {
    if (!m || typeof m !== "object") return sfx.getSourceVolumes();
    if (typeof m.master === "number") sfx.setMasterVolume(m.master);
    for (const k of ["eat", "death", "theme", "weather", "district", "reset", "ui"]) {
      if (typeof m[k] === "number") sfx.setSourceVolume(k, m[k]);
    }
    return sfx.getSourceVolumes();
  };
  // Reactive-floor observability (issue #62): renderer-side sandboxDebug() —
  // trail/ripple/residue stats, cue counters, district-ring state.
  window.__sandboxDebug = () => (voxel3D && voxel3D.sandboxDebug ? voxel3D.sandboxDebug() : null);
  // Directed phase-through proof (review verification): drive the head
  window.__sandboxDriveThroughSolid = (maxSteps = 96) => {
    if (!game.sandbox) return { error: "sandbox is off" };
    const head0 = { ...game.worm[0] };
    let target = null;
    for (let r = SAFE_RADIUS + 1; r <= 30 && !target; r++) {
      for (let dx = -r; dx <= r && !target; dx++) {
        for (let dy = -r; dy <= r && !target; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          if (cellSolid(game.seed, head0.x + dx, head0.y + dy, game.chron, game.env.obstacles, game.arch)) { target = { x: head0.x + dx, y: head0.y + dy }; }
        }
      }
    }
    if (!target) return { error: "no solid cell found near head" };
    const wasAi = game.aiMode;
    game.aiMode = false;
    const dbg = () => (voxel3D && voxel3D.sandboxDebug ? voxel3D.sandboxDebug() : null);
    const targetPhasing = (d) => !!(d && d.phaseCells && d.phaseCells.some((c) => c.x === target.x && c.y === target.y));
    let entered = false, passedThrough = false, maxStall = 0, stallRun = 0;
    let phaseWhileInside = 0, phaseAfterExit = 0, gameOver = false, cutWhileInside = 0;
    let prev = { ...head0 }, steps = 0;
    for (; steps < maxSteps; steps++) {
      const h = game.worm[0];
      const dx = target.x - h.x, dy = target.y - h.y;
      // Greedy Manhattan steering that never reverses into the neck: the
      if (!passedThrough) {
        let best = 0, bestScore = -1e9;
        for (let d = 0; d < 4; d++) {
          if (d === (game.dirIdx + 2) % 4) continue; // reverse excluded
          const vx = d === 0 ? 1 : d === 2 ? -1 : 0;
          const vy = d === 1 ? 1 : d === 3 ? -1 : 0;
          const score = -Math.abs(dx - vx) - Math.abs(dy - vy);
          if (score > bestScore) { bestScore = score; best = d; }
        }
        game.pendingDir = best;
      }
      stepGame();
      if (game.gameOver) { gameOver = true; break; }
      // Render per step (issue #62): keeps the renderer's phase state in sync
      // so the probe samples real phasing cells every step, and trail deposits
      // track the driven head exactly like __stepSandbox.
      if (rendererMode === "3d" && voxel3D) voxel3D.render(performance.now(), 1 / 60);
      const nh = game.worm[0];
      const onTarget = nh.x === target.x && nh.y === target.y;
      if (onTarget) entered = true;
      if (entered && !onTarget) passedThrough = true;
      const moved = !(nh.x === prev.x && nh.y === prev.y);
      stallRun = moved ? 0 : stallRun + 1;
      if (stallRun > maxStall) maxStall = stallRun;
      // renderer phase state sampled every step (sandboxDebug is pure)
      const d = dbg();
      const inside = game.worm.some((s) => s.x === target.x && s.y === target.y);
      if (inside && targetPhasing(d)) phaseWhileInside++;
      // Holographic cutaway parity (worm#83): while segments sit inside a
      // tall generated structure, the renderer must ghost it (cut > 0).
      if (inside && d && d.structures && d.structures.cut > 0) cutWhileInside++;
      if (passedThrough && !inside && targetPhasing(d)) phaseAfterExit++; // must stay 0
      prev = { ...nh };
      if (passedThrough && !inside) break; // glided through and clear of the cell
    }
    game.aiMode = wasAi;
    return {
      target, headStart: head0, headEnd: { ...game.worm[0] }, steps,
      enteredSolidCell: entered, passedThrough, maxStall, gameOver,
      phaseStepsWhileInside: phaseWhileInside, phaseAfterExit, cutWhileInside,
    };
  };
  // Per-world architecture (worm#83): ?arch=<specId|json> seeds a spec
  // override before the first frame — headless A/B screenshots and probes can
  // swap the world's generated content without touching the UI.
  const archParam = new URLSearchParams(location.search).get("arch");
  if (archParam) {
    let patch = /** @type {string|object} */ (archParam);
    if (archParam.startsWith("{")) { try { patch = JSON.parse(archParam); } catch { /* keep the raw string */ } }
    window.__sandboxArch(patch);
  }
  // Endless mode (worm#99): ?endless=1 seeds the flag BEFORE the first run —
  // headless probes and bookmarked links get deathless play from tick 0.
  if (new URLSearchParams(location.search).get("endless") === "1") {
    game.endless = true;
    syncEndlessBtn();
  }
  if (new URLSearchParams(location.search).get("fruitEffects") === "1") {
    game.fruitEffects = true;
    syncFruitEffectsBtn();
  }
  await pickRenderer();
  // Live tuner (worm#60): ?tune=1 / Shift+G — dev-only, fire-and-forget. The
  // Audio folder drives the sfx per-source volume mixer (passed as opts.audio);
  // worm#148 bookmarks apply world context through the same applyWorld seam.
  initTuner(() => voxel3D, { audio: sfx, applyWorld });
  resizeCanvas();
  // worm#365: boot rolls a fresh world seed (the 1337 library default never
  // reaches a screen) — reseedWorld = random seed + new-world lane + input sync.
  reseedWorld();
  syncWorldUI();
  mountTimelineUI();
  await applyEnvironmentPrompt(false);
  // worm#149: the scene link applies LAST — after the boot reseed AND after
  // the environment prompt — so the link's explicit composition (seed, theme,
  // weather, pose) wins over the boot demo prompt's environment patch. The
  // link never encodes fruits/walls, so those keep the boot defaults.
  bootSceneLink();
  if (game.rafId) cancelAnimationFrame(game.rafId);
  game.rafId = requestAnimationFrame(gameLoop);
  // Server World bridge (worm#111): start the Living World sync poll (one
  // GET/min while the sandbox is on; immediate hydrate on open) + probes.
  serverWorldSync.start();
  window.__serverWorld = () => ({ ...serverWorldSync.state, appliedIds: serverWorldSync.appliedIds.size });
  window.__serverWorldSync = () => serverWorldSync.syncNow();
  // worm#274 force seam: debug hooks that trigger a server-owned world action
  window.__forceWorldFront = (weather) => serverWorldSync.forceFront(weather);
  window.__forceLandmarkEvent = () => serverWorldSync.forceNextEvent();
};
