// App shell: chrome, world controls, environment prompt, boot, debug hook.
import { WASM_BYTES } from './wasm-binary.js';
import { THEME_REGISTRY, WEATHER_REGISTRY, WORLD_CUES, ALL_THEMES } from './data.js';
import { initWasm, runWasiDirector } from './pilot.js';
import { sfx, toggleSfx } from './audio.js';
import { showToast } from './toast.js';
import { game, resetGame, resizeCanvas, gameLoop, spawnRocks, syncFoodCount, stepGame } from './game.js';
import { corpusJSONL, clearCorpus } from './stuck-guard.js';
import { rendererMode, voxel3D, pickRenderer } from './renderer.js';
import { initReactive } from './reactive.js';
import { setLlmEnabled, setLlmEngine, llmState } from './llm-source.js';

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
  document.querySelectorAll(".wc-row").forEach((/** @type {HTMLElement} */ row) => {
    const attr = row.dataset.attr;
    row.querySelectorAll(".wc-btn").forEach((/** @type {HTMLElement} */ b) => {
      b.classList.toggle("wc-on", b.dataset.val === game.env[attr]);
    });
  });
}

// Theme and weather buttons are generated from the registries, so a new
// entry in THEME_REGISTRY / WEATHER_REGISTRY automatically gets a control.
function buildWorldControls() {
  const sources = { theme: ALL_THEMES, weather: Object.keys(WEATHER_REGISTRY) };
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
  try { localStorage.setItem("worm-collapsed-" + key, collapsed ? "1" : "0"); } catch (e) {}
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
    try { stored = localStorage.getItem("worm-collapsed-" + key); } catch (e) {}
    collapseState[key](stored === "1");
  });
}

// Side-panel sections: same w-min-btn toggle + persistence as panels, but the
// header row stays and only the body shrinks. Opt in with the attribute on a
// <section> + a button with id collapse-sec-<name> and a body with id
// sec-<name>-body.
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
    try { stored = localStorage.getItem("worm-collapsed-" + key); } catch (e) {}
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
  const prevObs = game.env.obstacles;
  const prevTheme = game.env.theme, prevWeather = game.env.weather;
  if (patch.weather) weatherTouched = true;
  // Themes may carry their own weather (e.g. ARCTIC -> SNOW) unless the
  // user has explicitly picked one.
  if (patch.theme && !patch.weather && !weatherTouched) {
    const hint = (THEME_REGISTRY[patch.theme] || {}).weatherHint;
    if (hint) patch = { ...patch, weather: hint };
  }
  game.env = { ...game.env, ...patch };
  if (prevObs !== game.env.obstacles) spawnRocks();
  syncFoodCount();
  syncWorldUI();
  if (showFeedback) {
    const pills = document.getElementById("world-pills");
    pills.classList.remove("pop-glow");
    void pills.offsetWidth;
    pills.classList.add("pop-glow");
    sfx.play(prevTheme !== game.env.theme ? "theme" : prevWeather !== game.env.weather ? "weather" : "ui");
    showToast(`World → ${game.env.theme} · ${game.env.speed} · ${game.env.food} · ${game.env.weather}`);
  }
}

async function applyEnvironmentPrompt(showFeedback = true) {
  const text = /** @type {HTMLTextAreaElement} */ (document.getElementById("env-editor")).value.trim();
  if (!text) return;

  const res = await runWasiDirector(text, game.allowIo);
  game.envRuns++;
  document.getElementById("env-run-count").textContent = "#" + game.envRuns;
  document.getElementById("env-latency").textContent = (res.elapsedNs / 1000).toFixed(1) + " µs in WASI";
  document.getElementById("wasi-stdout").textContent = res.stdoutText || "(blocked — WASI I/O disabled, returned EACCES)";
  document.getElementById("wasi-syscalls").innerHTML = res.syscalls.map(s => {
    const cls = s.ok ? "color:#059669" : "color:#e11d48";
    return `<span class="w-chip" style="${cls}">${s.fn}:${s.ok ? "OK" : "EACCES"}</span>`;
  }).join("");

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
  btn.textContent = game.aiMode ? "Mode: WASI AI Pilot" : "Mode: Manual Play";
  btn.className = game.aiMode ? "w-btn w-btn-primary" : "w-btn w-btn-warn";
  document.getElementById("manual-controls").classList.toggle("hidden", game.aiMode);
  if (game.gameOver) resetGame();
});

document.getElementById("btn-pause").addEventListener("click", () => {
  sfx.play("ui");
  game.paused = !game.paused;
  document.getElementById("btn-pause").textContent = game.paused ? "Resume" : "Pause";
});

document.getElementById("btn-reset").addEventListener("click", () => { sfx.play("reset"); resetGame(); });
document.getElementById("btn-restart-overlay").addEventListener("click", () => { sfx.play("reset"); resetGame(); });

document.getElementById("btn-sound").addEventListener("click", () => {
  const sfxOn = toggleSfx();
  document.getElementById("btn-sound").textContent = sfxOn ? "SFX: On" : "SFX: Off";
  if (sfxOn) sfx.play("ui");
});

// Reactive world: bus-driven scene reactions (CYBER-first), default OFF.
// Pulse fires demo events so the lane is visible before the cluster source lands.
const PULSE_CYCLE = ["critical", "warn", "info"];
let pulseIdx = 0;
document.getElementById("btn-reactive").addEventListener("click", () => {
  const on = !window.__reactiveState().enabled;
  window.__reactiveToggle(on);
  const btn = document.getElementById("btn-reactive");
  btn.textContent = on ? "Reactive: On" : "Reactive: Off";
  btn.classList.toggle("w-btn-primary", on);
  if (on) sfx.play("ui");
});
document.getElementById("btn-pulse").addEventListener("click", () => {
  const severity = PULSE_CYCLE[pulseIdx % PULSE_CYCLE.length];
  pulseIdx += 1;
  window.__fireEvent({ source: "demo", severity, payload: { note: "test pulse" } });
  if (!window.__reactiveState().enabled) {
    showToast("Reactive is off — enable it and pulse again");
  } else {
    sfx.play("ui");
  }
});

// Engine source selector: which local model drives the worm. "All" sums
// both engines' in-flight workers (the default).
const ENGINE_IDS = ["halogen", "vllm", "all"];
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
      ? "LLM drive on — the worm moves with halogen load"
      : "LLM drive on — enable Reactive to see load storms too");
  }
});

function syncFreeCamBtn() {
  const b = document.getElementById("btn-freecam");
  const on = !!(voxel3D && voxel3D.freeCam);
  b.textContent = on ? "Free Cam: On" : "Free Cam: Off";
  b.className = on ? "w-btn w-btn-primary" : "w-btn";
}
document.getElementById("btn-freecam").addEventListener("click", () => {
  sfx.play("ui");
  if (voxel3D) voxel3D.toggleFreeCam();
  syncFreeCamBtn();
});

// Cloud-bank toggle (CYBER-only rig; the renderer gates the theme regardless).
// Persisted under the same key the renderer reads at init.
function cloudsPref() {
  try { return localStorage.getItem("worm-clouds") !== "0"; } catch (e) { return true; }
}
function syncCloudsBtn() {
  const b = document.getElementById("btn-clouds");
  const on = cloudsPref();
  b.textContent = on ? "Clouds: On" : "Clouds: Off";
  b.className = on ? "w-btn w-btn-primary" : "w-btn";
}
document.getElementById("btn-clouds").addEventListener("click", () => {
  sfx.play("ui");
  const on = !cloudsPref();
  try { localStorage.setItem("worm-clouds", on ? "1" : "0"); } catch (e) { /* private mode */ }
  if (voxel3D) voxel3D.setClouds(on);
  syncCloudsBtn();
});
syncCloudsBtn();

document.getElementById("cap-wasi-io").addEventListener("change", (e) => {
  game.allowIo = /** @type {HTMLInputElement} */ (e.target).checked;
  applyEnvironmentPrompt(true);
});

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
  if ((e.key === "c" || e.key === "C") && !e.metaKey && !e.ctrlKey && !e.altKey) {
    if (voxel3D) { voxel3D.toggleFreeCam(); syncFreeCamBtn(); }
    return;
  }
  const map = { ArrowRight: 0, d: 0, D: 0, ArrowDown: 1, s: 1, S: 1, ArrowLeft: 2, a: 2, A: 2, ArrowUp: 3, w: 3, W: 3 };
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




window.__voxelDebug = () => ({
  mode: rendererMode,
  ready: !!(voxel3D && voxel3D.ready),
  drawCalls: voxel3D ? voxel3D.renderer.info.render.calls : 0,
  triangles: voxel3D ? voxel3D.renderer.info.render.triangles : 0,
  fps: voxel3D ? Math.round(voxel3D.fps) : 0,
  shake: voxel3D ? voxel3D.shake : 0,
  freeCam: voxel3D ? voxel3D.freeCam : null,
  camDist: voxel3D ? +voxel3D.camDist.toFixed(2) : null,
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
  sheen: voxel3D ? voxel3D.sheenParams() : null,
  mood: voxel3D ? voxel3D.mood : null,
  wormLen: game.worm.length,
  foods: game.foods.length,
  score: game.score,
});

// Synchronous frame pump for headless probes: rAF never fires under
// --dump-dom virtual time, so drivers call this to advance the renderer
// deterministically between assertions (render only — no game stepping).
window.__voxelStep = (n = 1, dt = 1 / 60) => {
  const t0 = performance.now();
  for (let i = 0; i < n; i++) {
    if (rendererMode === "3d" && voxel3D) voxel3D.render(t0 + i * 16.7, dt);
  }
};

// Weather-physics step pump: the same synchronous render advance (rAF never
// fires under --virtual-time-budget probes), named for weather drivers.
window.__stepWeather = (n = 1, dt = 1 / 60) => { window.__voxelStep(n, dt); };

// Stuck-guard hooks (worm#45): headless wedge repro + training-corpus export.
// __stuckState() reports live detector state (ticksSinceFruit, window
// displacement, escaping/cooldown); __stuckCorpus() returns JSONL — one stuck
// episode per line (schema + training-pair conversion: train/stuck-corpus.md).
window.__stuckState = () => (game.stuck ? game.stuck.state() : null);
window.__stuckCorpus = () => corpusJSONL();
window.__stuckCorpusClear = () => { clearCorpus(); };

// Boot
window.onload = async () => {
  await initWasm();
  /** @type {HTMLTextAreaElement} */ (document.getElementById("env-editor")).value = "cyberpunk neon turbo with a feast of apples and wrap walls";
  buildWorldControls();
  initCollapsibles();
  initSectionCollapsibles();
  sfx.init();
  initReactive();
  // Debug/test hooks for the LLM drive lane.
  window.__llmToggle = () => document.getElementById("btn-llm").click();
  window.__llmEngine = (id) => {
    const b = document.querySelector(`#llm-engine [data-engine="${id}"]`);
    if (b instanceof HTMLElement) b.click();
  };
  window.__llmState = llmState;
  window.__wormHead = () => ({ ...game.worm[0] });
  // Deterministic step pump: headless virtual time starves rAF, so probes
  // drive stepGame() synchronously instead of waiting on frames.
  window.__stepWorm = (n = 1) => { for (let i = 0; i < n; i++) stepGame(); };
  await pickRenderer();
  resizeCanvas();
  syncWorldUI();
  resetGame();
  await applyEnvironmentPrompt(false);
  if (game.rafId) cancelAnimationFrame(game.rafId);
  game.rafId = requestAnimationFrame(gameLoop);
};
