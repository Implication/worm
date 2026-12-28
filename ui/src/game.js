// Live worm game engine: state, ticks, spawning, wrap logic.
import { COLS, ROWS, DIRS, THEME_PALETTES, THEME_REGISTRY, SPEED_MS, FOOD_COUNT, WEATHER_REGISTRY, ENDLESS_MAX_LENGTH, sandboxSkin, DREAM_MOODS, resolveThemeWeather } from './data.js';
import { storageKey } from './preview-base.js';
import { cellSolid, cellBlocked, propAt, SAFE_RADIUS, bandAt, BAND } from './sandbox.js';
import { resolveArchitecture, defaultArchitecture } from './architecture.js';
import { createChronicle, makeEvent, appendTrailSample, interpolateTrail, crashIntensity, crashRadius, TRAIL_PATH_CAP } from './chronicle.js';
import { createWorldLedger, makeMutation, nearestStructureSlot } from './world-ledger.js';
import { createWeatherCoatDriver } from './weather-coats.js';
import { createWormScrapeDriver } from './worm-scrapes.js';
import { createWorldDirector } from './world-director.js';
import { syncWeatherHud } from './weather-hud.js';
import { GITOPS_CHRONICLE } from './chronicle-gitops.js';
import { runPilotStep, runClassicPilotStep } from './pilot.js';
import { randomSeed } from './rng.js';
import { createStuckGuard } from './stuck-guard.js';
import { sfx } from './audio.js';
import { rendererMode, voxel3D } from './renderer.js';
import { resolveGpuBudget, createFramePacer } from './gpu-guard.js';
import { SPECIES_BY_ID, SPECIES_IDS, residentSpeciesFor, warpSensors, shapeBehaviorAction, speciesStepInterval } from './species.js';
import { createDreamScheduler } from './dreams.js';
import { createEcosystem, stepEcosystem } from './ecosystem.js';
import { createResidents, stepResidents, residentArrivals } from './residents.js';
import { showToast } from './toast.js';
import * as sim from './sim.js';
import { isCube3D, sameCell, isOppositeDir3D, isCube3DOutOfBounds, chooseCube3DDir, CUBE3D_BOUNDS, randomCube3DSpot } from './arena-3d.js';
import { activeWormFx, wormFxSegmentStyle, powerupFruitVisual, POWERUP_FRUIT_POOL } from './arena-fx.js';
import { createReplayLog } from './replay.js';

const ECO_PREF_KEY = "worm-ecosystem";
const DREAMS_PREF_KEY = "worm-dreams";
const SPECIES_PREF_KEY = "worm-species";
const RESIDENTS_PREF_KEY = "worm-residents";
const PHASE_PREF_KEY = "worm-phase-through";

const game = {
  worm: [],
  dirIdx: 0,
  pendingDir: null,
  foods: [],
  rocks: [],
  particles: [],
  score: 0,
  best: 0,
  aiMode: true,
  paused: false,
  gameOver: false,
  env: { speed: "TURBO", theme: "CYBER", walls: "WRAP", obstacles: "CLEAR", food: "FEAST", weather: "CLEAR" },
  envRuns: 0,
  sandbox: false,
  endless: false,
  fruitEffects: false,
  seed: 1337,
  focusView: /** @type {{ x: number, y: number, until: number } | null} */ (null),
  archOverride: null,
  arch: resolveArchitecture("CYBER", null),
  renderArch: null, // visual-only spec; DUSK never enters cellAt/cellBlocked
  allowIo: true,
  lastTick: 0,
  rafId: null,
  llmDrive: /** @type {{ frozen: boolean, speedMul: number, chaos: number, hunger: number } | null} */ (null),
  llmDriveStats: { chaosTurns: 0, chaosRefused: 0, seekTurns: 0, phases: 0, holds: 0 },
  stuck: /** @type {ReturnType<typeof createStuckGuard> | null} */ (null),
  pilotOverride: /** @type {{ sensors: () => number[], act: (s: number[]) => { action: number, probs: number[] } } | null} */ (null),
  chron: createChronicle({ seedEvents: GITOPS_CHRONICLE }),
  ledger: createWorldLedger(),
  weatherCoats: /** @type {any} */ (null),
  wormScrapes: /** @type {any} */ (null),
  trail: /** @type {{x:number, y:number}[]} */ ([]),
  trailStep: 0,
  bestAtRunStart: 0,

  species: "FORAGER",
  eco: /** @type {ReturnType<typeof createEcosystem> | null} */ (null),
  residents: /** @type {ReturnType<typeof createResidents> | null} */ (null),
  dreamScheduler: /** @type {ReturnType<typeof createDreamScheduler> | null} */ (null),
  dream: /** @type {{ id: string, def: Record<string, any>, startedAt: number, endsAt: number, weather: string, fruit: Record<string, any> } | null} */ (null),
  speciesEaten: 0,
  ecoEnabled: loadEcoPref(),
  dreamsEnabled: loadDreamsPref(),
  residentsEnabled: loadResidentsPref(),
  phaseThrough: loadPhasePref(),
  speciesOverride: loadSpeciesPref(),
  director: /** @type {ReturnType<typeof createWorldDirector> | null} */ (null),
  directorEnabled: true,
  directorSpeed: 1,
  replay: createReplayLog(),
  tick: 0,
  speciesTick: 0,
  _replayCfg: "",
  _runConfig: /** @type {any} */ (null),
};

game.weatherCoats = createWeatherCoatDriver({ ledger: game.ledger });
game.wormScrapes = createWormScrapeDriver({ ledger: game.ledger });
game.director = createWorldDirector({ ledger: game.ledger, chron: game.chron });

const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById("game-canvas"));
const ctx = canvas.getContext("2d");
let cellSize = 24;

function resizeCanvas() {
  if (rendererMode === "3d" && voxel3D) { voxel3D.resize(); return; }
  const wrap = document.getElementById("arena-wrap");
  const w = Math.max(280, wrap.clientWidth);
  const h = Math.max(220, wrap.clientHeight || Math.round(w * ROWS / COLS));
  cellSize = Math.max(8, Math.floor(Math.min(w / COLS, h / ROWS)));
  canvas.width = cellSize * COLS;
  canvas.height = cellSize * ROWS;
  drawGame();
}

function simConfig() {
  return {
    seed: game.seed,
    sandbox: game.sandbox,
    walls: game.env.walls,
    obstacles: game.env.obstacles,
    food: game.env.food,
    fruits: (!game.sandbox && game.fruitEffects)
      ? [...POWERUP_FRUIT_POOL]
      : ((THEME_REGISTRY[game.env.theme] || THEME_REGISTRY.CYBER).fruits || ["apple"]),
    aiMode: game.aiMode,
    endless: game.endless,
    arenaEffects: !game.sandbox && !!game.fruitEffects,
    theme: game.env.theme,
    chron: game.chron,
    arch: game.arch,
    ledger: game.ledger,
  };
}

function simConfigKey(c) {
  return [c.seed, c.sandbox, c.walls, c.obstacles, c.food, c.aiMode, c.endless, c.arenaEffects, c.theme].join("|");
}

function isOccupied(x, y, z = 0) {
  const probe = { x, y, z };
  return game.worm.some(s => sameCell(s, probe))
    || game.rocks.some(r => sameCell(r, probe))
    || game.foods.some(f => sameCell(f, probe));
}

function isPhaseable(pos) {
  return game.sandbox && cellBlocked(game.seed, pos.x, pos.y, game.chron, game.env.obstacles, game.arch, game.ledger);
}

function sandboxFoodSpot(head) {
  const gStrata = sandboxSkin(game.env.theme).groundY;
  for (let t = 0; t < 60; t++) {
    const ang = Math.random() * Math.PI * 2;
    const r = 3 + Math.random() * 9;
    const x = head.x + Math.round(Math.cos(ang) * r);
    const y = head.y + Math.round(Math.sin(ang) * r);
    if (isPhaseable({ x, y })) continue;
    if (isOccupied(x, y)) continue;
    if (gStrata && bandAt(game.seed, x, y, gStrata) === BAND.WATER) continue;
    return { x, y };
  }
  return null;
}

function arenaFoodSpot() {
  for (let t = 0; t < 60; t++) {
    const x = Math.floor(Math.random() * COLS);
    const y = Math.floor(Math.random() * ROWS);
    if (!isOccupied(x, y)) return { x, y };
  }
  return null;
}

function spawnRocks() {
  sim.spawnRocks(game, simConfig());
}

function fruitPool() {
  if (!game.sandbox && game.fruitEffects) return [...POWERUP_FRUIT_POOL];
  return (THEME_REGISTRY[game.env.theme] || THEME_REGISTRY.CYBER).fruits || ["apple"];
}

function setFruitEffects(on) {
  const next = !!on;
  if (game.fruitEffects === next) return { on: next };
  game.fruitEffects = next;
  if (!game.sandbox) resetGame();
  return { on: next };
}

function pickFruitShape(pool = fruitPool()) {
  return pool[Math.floor(Math.random() * pool.length)];
}

function syncFoodCount() {
  const pool = fruitPool();
  for (const f of game.foods) {
    if (!pool.includes(f.shape)) f.shape = pickFruitShape(pool);
  }
  const spawnMul = (game.dream && game.dream.fruit && game.dream.fruit.spawnMul) || 1;
  const target = Math.max(1, Math.round((FOOD_COUNT[game.env.food] || 1) * spawnMul));
  while (game.foods.length > target) game.foods.pop();
  if (game.sandbox) {
    const head = game.worm[0] || { x: 0, y: 0 };
    let tries = 0;
    while (game.foods.length < target && tries < 200) {
      tries++;
      const spot = sandboxFoodSpot(head);
      if (spot) game.foods.push({ x: spot.x, y: spot.y, phase: Math.random() * Math.PI * 2, shape: pickFruitShape() });
    }
    return;
  }
  const cube = isCube3D({ sandbox: game.sandbox, obstacles: game.env.obstacles });
  if (cube) {
    // Ensure every fruit in CUBE3D lives inside the 3D box with a valid z layer.
    for (let i = game.foods.length - 1; i >= 0; i--) {
      const f = game.foods[i];
      if (typeof f.z !== "number" || isCube3DOutOfBounds(f)) game.foods.splice(i, 1);
    }
  }
  let tries = 0;
  while (game.foods.length < target && tries < 200) {
    tries++;
    if (cube) {
      const spot = randomCube3DSpot(Math.random);
      if (!isOccupied(spot.x, spot.y, spot.z)) {
        game.foods.push({ x: spot.x, y: spot.y, z: spot.z, phase: Math.random() * Math.PI * 2, shape: pickFruitShape() });
      }
    } else {
      const x = Math.floor(Math.random() * COLS);
      const y = Math.floor(Math.random() * ROWS);
      if (!isOccupied(x, y)) game.foods.push({ x, y, phase: Math.random() * Math.PI * 2, shape: pickFruitShape() });
    }
  }
}

function recordStuckEscape(ep) {
  if (!ep || !ep.endHead) return;
  const broke = ep.resolution === "escaped" || (ep.resolution === "ate" && ep.escaped);
  if (!broke) return;
  game.chron.append(makeEvent("STUCK_ESCAPE", ep.endHead.x, ep.endHead.y,
    { ticks: ep.ticks, trigger: ep.trigger, resolution: ep.resolution },
    { seed: ep.seed === undefined ? null : ep.seed }));
}

function recordRunEnd(deathPos, score, length) {
  const head = deathPos || game.worm[0];
  if (!head) return;
  const intensity = crashIntensity(score, length);
  const crashEv = makeEvent("CRASH_SITE", head.x, head.y,
    { intensity, score, length },
    { seed: game.sandbox ? game.seed : null });
  game.chron.append(crashEv);
  if (game.sandbox && game.ledger && crashEv) {
    const r = crashRadius(crashEv);
    const target = nearestStructureSlot(game.seed, game.arch, head.x, head.y, r, game.ledger.list());
    if (target) {
      const state = game.ledger.slotState(game.seed, game.arch, target.sx, target.sy);
      const kind = state.damaged || intensity >= 0.75 ? "COLLAPSE" : "DAMAGE";
      game.ledger.append(makeMutation(kind, target.sx, target.sy,
        kind === "DAMAGE" ? { amount: 1 } : {}, { seed: game.seed }));
    }
  }
  if (score > 0 && score > game.bestAtRunStart) {
    game.chron.append(makeEvent("HIGH_SCORE", head.x, head.y,
      { score, trail: interpolateTrail(game.trail, TRAIL_PATH_CAP) },
      { seed: game.sandbox ? game.seed : null }));
  }
}

function resetGame() {
  if (game.scrubber?.reviewing) return;
  if (game.stuck) game.stuck.onReset(game.worm[0] || null);
  game.stuck = createStuckGuard({
    world: game.sandbox ? "sandbox" : "arena",
    seed: game.sandbox ? game.seed : null,
    onEpisodeClose: recordStuckEscape,
  });
  const config = simConfig();
  Object.assign(game, sim.createWorld(config));
  game.speciesTick = 0;
  game.pendingDir = null;
  game.particles = [];
  game.llmDriveStats.chaosTurns = 0;
  game.llmDriveStats.chaosRefused = 0;
  game.llmDriveStats.seekTurns = 0;
  game.llmDriveStats.phases = 0;
  game.llmDriveStats.holds = 0;
  game.bestAtRunStart = game.best;
  game.trail = [];
  game.trailStep = 0;
  game._replayCfg = simConfigKey(config);
  game._runConfig = config;
  game.replay.beginRun({
    seed: config.seed, sandbox: config.sandbox, walls: config.walls,
    obstacles: config.obstacles, food: config.food, aiMode: config.aiMode,
    theme: game.env.theme, arenaEffects: config.arenaEffects,
  });
  document.getElementById("score-val").textContent = "0";
  document.getElementById("gameover-overlay").classList.add("hidden");
  if (voxel3D) voxel3D.snapSegments();
  if (rendererMode === "2d") drawGame();
}

function spawnSandboxNpcs() {
  const focus = game.worm[0] || { x: 0, y: 0 };
  game.eco = game.sandbox && game.ecoEnabled
    ? createEcosystem({ seed: game.seed, focus })
    : null;
  // Residents are sandbox-only; pref is preserved so re-entering sandbox restores them.
  game.residents = game.sandbox && game.residentsEnabled
    ? createResidents({ seed: game.seed, themeId: game.env.theme, focus, ledger: game.ledger })
    : null;
  return game.residents ? residentArrivals(game.residents) : [];
}

function appendResidentMilestones(milestones) {
  for (const m of milestones || []) {
    game.chron.append(makeEvent("RESIDENT_MILESTONE", m.x, m.y, {
      resident: m.name,
      archetype: m.archetype,
      milestone: m.milestone,
      detail: m.detail,
    }, { seed: game.sandbox ? game.seed : null }));
  }
}

function newWorldSchedule() {
  applySpecies();
  appendResidentMilestones(spawnSandboxNpcs());
  game.dreamScheduler = game.dreamsEnabled
    ? createDreamScheduler({ seed: game.sandbox ? game.seed : 0 })
    : null;
  game.dream = null;
  game.speciesEaten = 0;
}

function dreamFruit() {
  if (!game.dreamsEnabled) return null;
  return (game.dream && game.dream.fruit) || null;
}

function emitDream(type, def) {
  if (typeof window !== "undefined" && typeof window.__fireEvent === "function") {
    window.__fireEvent({
      source: "dream",
      severity: "info",
      payload: { type, message: `${type}: ${def.label}`, dreamId: def.id },
    });
  }
}

function applyDream(def, nowMs, forced = false) {
  if (!def || game.dream) return;
  if (!game.dreamsEnabled) return;
  const prevWeather = game.env.weather;
  game.dream = {
    id: def.id,
    def,
    startedAt: nowMs,
    endsAt: nowMs + def.durationMs,
    weather: prevWeather,
    fruit: def.fruit || {},
  };
  if (def.weather && WEATHER_REGISTRY[def.weather]) {
    game.env.weather = def.weather;
    syncWeatherHud(game.env.weather, game.env.theme);
  }
  if (rendererMode === "3d" && voxel3D) voxel3D.setMood(def.id);
  sfx.setDreamAudio(def.audio, def.id);
  if (forced) sfx.play("weather");
  showToast(`DREAM — ${def.label}: the world shifts for ${Math.round(def.durationMs / 1000)}s`);
  emitDream("dream_started", def);
  syncFoodCount();
}

function resolveDream() {
  const d = game.dream;
  if (!d) return;
  game.dream = null;
  game.env.weather = d.weather;
  syncWeatherHud(game.env.weather, game.env.theme);
  if (rendererMode === "3d" && voxel3D) voxel3D.setMood(null);
  sfx.setDreamAudio(null);
  showToast(`${d.def.label} fades — the world settles back.`);
  emitDream("dream_resolved", d.def);
  syncFoodCount();
}

function tickDreams() {
  if (!game.dreamsEnabled) {
    if (game.dream) resolveDream();
    if (game.dreamScheduler) game.dreamScheduler = null;
    return;
  }
  const sched = game.dreamScheduler;
  if (!sched) return;
  const now = performance.now();
  const r = sched.tick(now);
  if (r.resolved) resolveDream();
  if (r.fired) applyDream(r.fired, now);
  sched.notifyScore(game.score, now);
}

function forceDream(id) {
  if (!game.dreamsEnabled) return { ok: false, reason: "dreams are off" };
  const sched = game.dreamScheduler;
  if (!sched) return { ok: false, reason: "no dream scheduler" };
  const r = sched.force(performance.now(), id);
  if (r.ok) applyDream(r.fired, performance.now(), true);
  return r;
}

function storyOffer(evt) {
  if (rendererMode === "3d" && voxel3D && voxel3D.storyEvent) voxel3D.storyEvent(evt);
}

function applyDirectorProposal(p) {
  if (!p) return;
  if (p.lane === "WEATHER_FRONT") {
    game.env.weather = p.weather;
    syncWeatherHud(game.env.weather, game.env.theme);
    showToast(`World Director — ${String(p.weather).toLowerCase()} front rolls in`);
    storyOffer({
      kind: "weather",
      weather: p.weather,
      peak: p.peak === true,
      x: p.x,
      y: p.y,
    });
    return;
  }
  const S = (game.arch && game.arch.slot) || 4;
  const cx = Number.isFinite(p.sx) ? p.sx * S + (S >> 1) : 0;
  const cy = Number.isFinite(p.sy) ? p.sy * S + (S >> 1) : 0;
  if (p.lane === "CONSTRUCT" || p.lane === "MATURATION") {
    const label = p.bp || "structure";
    showToast(p.lane === "MATURATION"
      ? `World Director — district matured (${label} @ ${cx},${cy})`
      : `World Director — built ${label} @ ${cx},${cy}`);
    if (rendererMode === "3d" && voxel3D && voxel3D.burst) {
      voxel3D.burst(cx, cy, "#22d3ee", 22, 1.45);
    }
  } else if (p.lane === "REPAIR") {
    showToast(`World Director — repaired structure @ ${cx},${cy}`);
    if (rendererMode === "3d" && voxel3D && voxel3D.burst) {
      voxel3D.burst(cx, cy, "#4ade80", 18, 1.25);
    }
  }
}
function resolveDirectorFront(r) {
  if (!r || r.lane !== "WEATHER_FRONT") return;
  if (!r.resync && game.env.weather !== r.weather) return;
  game.env.weather = r.baseline;
  syncWeatherHud(game.env.weather, game.env.theme);
  showToast(`World Director — ${String(r.weather).toLowerCase()} front passes`);
}

function applyDirectorFrontRestored(r) {
  if (!r || r.lane !== "WEATHER_FRONT") return;
  const weather = resolveThemeWeather(game.env.theme, r.weather);
  game.env.weather = weather;
  syncWeatherHud(weather, game.env.theme);
  showToast(`World Director — ${String(r.weather).toLowerCase()} front returns with this world`);
}

function forceDirector(lane) {
  const dir = game.director;
  if (!dir) return { ok: false, reason: "no world director" };
  const r = dir.force(lane);
  if (!r.ok) return r;
  const out = dir.step({
    seed: game.seed,
    themeId: game.env.theme,
    weather: game.env.weather,
    arch: game.arch,
    focus: game.worm[0] || null,
    dtTicks: 0,
    tickMs: (SPEED_MS[game.env.speed] || 95) / Math.max(0.001, game.directorSpeed || 1),
    nowMs: Date.now(),
  });
  if (out.resolved) resolveDirectorFront(out.resolved);
  if (out.restored) applyDirectorFrontRestored(out.restored);
  if (out.fired) applyDirectorProposal(out.fired);
  return { ok: true, queued: true, lane: r.lane, fired: out.fired, restored: out.restored, resolved: out.resolved, skipped: out.skipped };
}

function resetDirector() {
  const old = game.director;
  game.director = createWorldDirector({ ledger: game.ledger, chron: game.chron });
  const f = old ? old.snapshot().activeFront : null;
  if (f) resolveDirectorFront({ lane: "WEATHER_FRONT", weather: f.weather, baseline: f.baseline });
  return game.director.snapshot();
}

function setDirectorEnabled(on) {
  game.directorEnabled = !!on;
  return { enabled: game.directorEnabled };
}

function loadEcoPref() {
  try { return localStorage.getItem(storageKey(ECO_PREF_KEY)) === "1"; } catch { return false; }
}
function saveEcoPref(on) {
  try { localStorage.setItem(storageKey(ECO_PREF_KEY), on ? "1" : "0"); } catch { /* ignore */ }
}
function loadDreamsPref() {
  try { return localStorage.getItem(storageKey(DREAMS_PREF_KEY)) === "1"; } catch { return false; }
}
function saveDreamsPref(on) {
  try { localStorage.setItem(storageKey(DREAMS_PREF_KEY), on ? "1" : "0"); } catch { /* ignore */ }
}
function loadResidentsPref() {
  try { return localStorage.getItem(storageKey(RESIDENTS_PREF_KEY)) === "1"; } catch { return false; }
}
function saveResidentsPref(on) {
  try { localStorage.setItem(storageKey(RESIDENTS_PREF_KEY), on ? "1" : "0"); } catch { /* ignore */ }
}
function loadPhasePref() {
  try { return localStorage.getItem(storageKey(PHASE_PREF_KEY)) !== "0"; } catch { return true; }
}
function savePhasePref(on) {
  try { localStorage.setItem(storageKey(PHASE_PREF_KEY), on ? "1" : "0"); } catch { /* ignore */ }
}
function loadSpeciesPref() {
  try {
    const id = localStorage.getItem(storageKey(SPECIES_PREF_KEY));
    return id && SPECIES_BY_ID[id] ? id : null;
  } catch { return null; }
}
function saveSpeciesPref(id) {
  try {
    if (id) localStorage.setItem(storageKey(SPECIES_PREF_KEY), id);
    else localStorage.removeItem(storageKey(SPECIES_PREF_KEY));
  } catch { /* ignore */ }
}

function applySpecies() {
  game.species = game.speciesOverride || residentSpeciesFor(game.sandbox, game.seed);
}

function setEcoEnabled(on) {
  const next = !!on;
  if (game.ecoEnabled === next) return { on: next };
  game.ecoEnabled = next;
  saveEcoPref(next);
  const focus = game.worm[0] || { x: 0, y: 0 };
  game.eco = game.sandbox && next
    ? createEcosystem({ seed: game.seed, focus })
    : null;
  return { on: next };
}

function setResidentsEnabled(on) {
  const next = !!on;
  const active = next && !!game.sandbox;
  if (game.residentsEnabled === next) return { on: next, active: !!game.residents };
  game.residentsEnabled = next;
  saveResidentsPref(next);
  if (active) {
    const focus = game.worm[0] || { x: 0, y: 0 };
    game.residents = createResidents({
      seed: game.seed, themeId: game.env.theme, focus, ledger: game.ledger,
    });
    appendResidentMilestones(residentArrivals(game.residents));
  } else {
    game.residents = null;
  }
  return { on: next, active };
}

function setPhaseThrough(on) {
  const next = !!on;
  if (game.phaseThrough === next) return { on: next };
  game.phaseThrough = next;
  savePhasePref(next);
  return { on: next };
}

function releaseDreamMorphs() {
  if (rendererMode === "3d" && voxel3D && voxel3D.mood && DREAM_MOODS[voxel3D.mood.id]) {
    voxel3D.setMood(null);
  }
  if (sfx._dreamKey) sfx.setDreamAudio(null);
}

function setDreamsEnabled(on) {
  const next = !!on;
  if (game.dreamsEnabled === next) return { on: next };
  game.dreamsEnabled = next;
  saveDreamsPref(next);
  if (next) {
    game.dreamScheduler = createDreamScheduler({ seed: game.sandbox ? game.seed : 0 });
  } else {
    resolveDream();
    game.dreamScheduler = null;
    game.dream = null;
    releaseDreamMorphs();
  }
  return { on: next };
}

function setSpecies(id) {
  if (id == null) {
    game.speciesOverride = null;
    saveSpeciesPref(null);
    applySpecies();
    const sp = SPECIES_BY_ID[game.species];
    return { ok: true, species: game.species, override: null, label: sp.label, blurb: sp.blurb, pilotBrain: sp.pilotBrain };
  }
  const sp = SPECIES_BY_ID[id];
  if (!sp) return { ok: false, reason: "unknown species id: " + id };
  game.speciesOverride = id;
  saveSpeciesPref(id);
  applySpecies();
  return { ok: true, species: id, override: id, label: sp.label, blurb: sp.blurb, pilotBrain: sp.pilotBrain };
}

function cycleSpecies(dir = 1) {
  const ids = SPECIES_IDS;
  const cur = game.speciesOverride || game.species;
  const i = Math.max(0, ids.indexOf(cur));
  const next = ids[(i + (dir < 0 ? -1 : 1) + ids.length) % ids.length];
  return setSpecies(next);
}

function resetEco() {
  appendResidentMilestones(spawnSandboxNpcs());
  game.speciesEaten = 0;
  return { on: game.ecoEnabled, species: game.species, npcs: game.eco ? game.eco.worms.length : 0 };
}

function resetDreams() {
  resolveDream();
  game.dreamScheduler = game.dreamsEnabled
    ? createDreamScheduler({ seed: game.sandbox ? game.seed : 0 })
    : null;
  return { on: game.dreamsEnabled };
}

function clearDream() {
  if (!game.dream) return { ok: false, reason: "no active dream" };
  resolveDream();
  // Also release the scheduler so an immediate forceDream() isn't rejected as active.
  if (game.dreamScheduler) game.dreamScheduler.resolve(performance.now());
  return { ok: true };
}

function morphFruits(df) {
  if (!game.foods.length) return;
  const head = game.worm[0] || { x: 0, y: 0 };
  const spot = () => (game.sandbox ? sandboxFoodSpot(head) : arenaFoodSpot());
  if (df.drift && Math.random() < df.drift) {
    const f = game.foods[(Math.random() * game.foods.length) | 0];
    const s = spot();
    if (s) { f.x = s.x; f.y = s.y; }
  }
  if (df.glitch && Math.random() < df.glitch) {
    const f = game.foods[(Math.random() * game.foods.length) | 0];
    const s = spot();
    if (s) { f.x = s.x; f.y = s.y; }
  }
}

function refreshArch() {
  const resolved = resolveArchitecture(game.env.theme, game.archOverride);
  game.renderArch = resolved;
  const duskRender = game.env.theme === "DUSK" && resolved.dusk?.style === "valley-graveyard";
  if (!duskRender) {
    game.arch = resolved;
  } else if (game.archOverride == null || game.archOverride === "DUSK") {
    game.arch = defaultArchitecture();
  } else {
    // Keep DUSK visual-only while preserving explicit archOverride over default sim spec.
    game.arch = resolveArchitecture(null, game.archOverride);
  }
  return resolved;
}

function setSandbox(on, seed) {
  const want = !!on;
  let seedChanged = false;
  if (seed !== undefined && seed !== null && Number.isFinite(+seed)) {
    const next = (+seed) | 0;
    seedChanged = next !== game.seed;
    if (seedChanged) game.seed = next;
  } else if (game.sandbox !== want) {
    game.seed = randomSeed();
    seedChanged = true;
  }
  const changed = game.sandbox !== want;
  game.sandbox = want;
  if (changed || seedChanged) {
    resolveDream();
    newWorldSchedule();
  }
  resetGame();
  syncSeedInput();
  return { on: game.sandbox, seed: game.seed, changed };
}

// Called on boot and theme hops (never on death/respawn, which keeps the current world seed).
function reseedWorld() {
  game.seed = randomSeed();
  resolveDream();
  newWorldSchedule();
  resetGame();
  syncSeedInput();
  return game.seed;
}

function syncSeedInput() {
  if (typeof document === "undefined") return;
  const el = /** @type {HTMLInputElement | null} */ (document.getElementById("sandbox-seed"));
  if (el) el.value = String(game.seed);
}

function nextPos(head, dIdx) { return sim.nextPos(game, simConfig(), head, dIdx); }
function isDanger(pos) { return sim.isDanger(game, simConfig(), pos); }
function blockedAhead(head, dIdx, steps) { return sim.blockedAhead(game, simConfig(), head, dIdx, steps); }
function openArea(head, dIdx) { return sim.openArea(game, simConfig(), head, dIdx); }
function nearestFood(head) { return sim.nearestFood(game, head); }
function isLethal(pos) { return sim.isLethal(game, simConfig(), pos); }
function hitsBody(x, y, z = 0) { return sim.hitsBody(game, x, y, z); }

const FLOOD_CAP = sim.FLOOD_CAP;

function computeSensors() {
  const head = game.worm[0];
  const dS = game.dirIdx;
  const dL = (game.dirIdx + 3) % 4;
  const dR = (game.dirIdx + 1) % 4;

  const dangerS = isLethal(nextPos(head, dS)) ? 1 : 0;
  const dangerL = isLethal(nextPos(head, dL)) ? 1 : 0;
  const dangerR = isLethal(nextPos(head, dR)) ? 1 : 0;

  const phaseS = isPhaseable(nextPos(head, dS)) ? 1 : 0;
  const phaseL = isPhaseable(nextPos(head, dL)) ? 1 : 0;
  const phaseR = isPhaseable(nextPos(head, dR)) ? 1 : 0;

  const target = nearestFood(head) || { x: 10, y: 8 };
  const dx = target.x - head.x;
  const dy = target.y - head.y;
  const fwd = dx * DIRS[dS].x + dy * DIRS[dS].y;
  const right = dx * DIRS[dR].x + dy * DIRS[dR].y;

  const st = game.stuck ? game.stuck.state() : null;
  const drought = st ? Math.min(1, st.ticksSinceFruit / st.fruitTicks) : 0;
  const coil = openArea(head, dS) / FLOOD_CAP;

  return [
    dangerS, dangerL, dangerR,
    phaseS, phaseL, phaseR,
    fwd > 0 ? 1 : 0,
    right < 0 ? 1 : 0,
    right > 0 ? 1 : 0,
    (fwd < 0 && right === 0) ? 1 : 0,
    drought,
    coil
  ];
}

function viewOffset() {
  if (game.sandbox && game.focusView && performance.now() < game.focusView.until) {
    return { vx: game.focusView.x - Math.floor(COLS / 2), vy: game.focusView.y - Math.floor(ROWS / 2) };
  }
  if (!game.sandbox || !game.worm.length) return { vx: 0, vy: 0 };
  return { vx: game.worm[0].x - Math.floor(COLS / 2), vy: game.worm[0].y - Math.floor(ROWS / 2) };
}

function spawnBurst(gx, gy, color) {
  if (rendererMode === "3d" && voxel3D) { voxel3D.burst(gx, gy, color, 14, 1.0); return; }
  const { vx, vy } = viewOffset();
  const cx = (gx - vx + 0.5) * cellSize, cy = (gy - vy + 0.5) * cellSize;
  for (let i = 0; i < 10; i++) {
    const ang = (Math.PI * 2 * i) / 10 + Math.random() * 0.3;
    const sp = 1.5 + Math.random() * 2.5;
    game.particles.push({ x: cx, y: cy, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, life: 1.0, color });
  }
}

function killWorm(deathPos) {
  recordRunEnd(deathPos);
  sfx.play("death");
  if (rendererMode === "3d" && voxel3D) voxel3D.death(game.worm[0]);
  if (game.stuck) game.stuck.onDeath(game.worm[0]);
  if (game.aiMode) {
    resetGame();
    return;
  }
  game.gameOver = true;
  document.getElementById("gameover-score").textContent = "Score: " + game.score;
  document.getElementById("gameover-overlay").classList.remove("hidden");
}

function moveHead(cell) {
  game.worm.unshift(cell);
  const fIdx = game.foods.findIndex(f => sameCell(f, cell));
  if (fIdx !== -1) {
    const food = game.foods[fIdx];
    const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
    spawnBurst(cell.x, cell.y, pal.food);
    if (rendererMode === "3d" && voxel3D) voxel3D.chew();
    game.foods.splice(fIdx, 1);
    if (game.stuck) game.stuck.onFruit(food);
    game.score += 10 * sim.scoreMultiplier(game);
    const effect = sim.applyFruitEffect(game, simConfig(), food.shape);
    if (effect) showToast(`FRUIT — ${effect.label}`);
    game.speciesEaten++;
    if (game.score > game.best) game.best = game.score;
    document.getElementById("score-val").textContent = String(game.score);
    document.getElementById("best-val").textContent = String(game.best);
    sfx.play("eat", { step: Math.floor(game.score / 10) });
    if ((game.endless || game.llmDrive) && game.worm.length > ENDLESS_MAX_LENGTH) game.worm.pop();
    syncFoodCount();
  } else if (game.arena && game.arena.growthBonus > 0) {
    game.arena.growthBonus -= 1;
  } else {
    game.worm.pop();
  }
  game.trailStep++;
  appendTrailSample(game.trail, game.worm[0], game.trailStep);
}

// Endless / LLM-drive fallback: slide around obstacles, hold on solid walls or
// arena rocks (never phase through rocks in non-sandbox mode).
function degradeLethalStep() {
  const next = nextPos(game.worm[0], game.dirIdx);
  if (!isLethal(next)) { moveHead(next); return true; }
  const head = game.worm[0];
  const cube = isCube3D(simConfig());
  const onRock = game.rocks.some(r => sameCell(r, next));
  const outOfBounds = !game.sandbox && (cube
    ? isCube3DOutOfBounds(next)
    : (next.x < 0 || next.x >= COLS || next.y < 0 || next.y >= ROWS));
  if (hitsBody(next.x, next.y, next.z || 0) && !onRock && !outOfBounds) {
    if (game.llmDrive) game.llmDriveStats.phases += 1;
    moveHead(next);
    return true;
  }
  const alts = cube
    ? [0, 1, 2, 3, 4, 5].filter((d) => d !== game.dirIdx && !isOppositeDir3D(game.dirIdx, d))
    : [(game.dirIdx + 1) % 4, (game.dirIdx + 3) % 4, (game.dirIdx + 2) % 4];
  for (const d of alts) {
    const alt = nextPos(head, d);
    if (!isLethal(alt)) { game.dirIdx = d; moveHead(alt); return true; }
  }
  // Never phase through solid rocks or walls in non-sandbox mode; hold cleanly.
  if (game.llmDrive) game.llmDriveStats.holds += 1;
  return false;
}
function stepGame() {
  if (game.paused || game.gameOver || game.scrubber?.reviewing) return;
  if (game.llmDrive && game.llmDrive.frozen) return;
  tickDreams();

  const config = simConfig();
  if (simConfigKey(config) !== game._replayCfg) { resetGame(); return; }

  if (game.sandbox && game.weatherCoats) {
    game.weatherCoats.step({
      seed: game.seed,
      themeId: game.env.theme,
      weather: game.env.weather,
      arch: game.arch,
      focus: game.worm[0] || null,
      strata: sandboxSkin(game.env.theme).groundY || null,
    });
  }

  if (game.sandbox && game.director && game.directorEnabled) {
    const dirRes = game.director.step({
      seed: game.seed,
      themeId: game.env.theme,
      weather: game.env.weather,
      arch: game.arch,
      focus: game.worm[0] || null,
      dtTicks: game.directorSpeed,
      tickMs: (SPEED_MS[game.env.speed] || 95) / Math.max(0.001, game.directorSpeed || 1),
      nowMs: Date.now(),
    });
    // Apply resolved first so restored/fired fronts win the displayed weather.
    if (dirRes.resolved) resolveDirectorFront(dirRes.resolved);
    if (dirRes.restored) applyDirectorFrontRestored(dirRes.restored);
    if (dirRes.fired) applyDirectorProposal(dirRes.fired);
  }

  const cube = isCube3D(config);
  let sensors = null;
  if (game.aiMode) {
    if (cube && !game.pilotOverride) {
      game.dirIdx = chooseCube3DDir(game, config, sim.isLethal);
      const pill = document.getElementById("pilot-action-pill");
      if (pill) pill.textContent = game.dirIdx === 4 ? "CLIMB UP" : (game.dirIdx === 5 ? "DIVE DOWN" : "3D STEER");
    } else {
      let probs;
      let action;
      if (game.pilotOverride) {
        sensors = game.pilotOverride.sensors();
        const out = game.pilotOverride.act(sensors);
        probs = out.probs;
        action = out.action;
      } else {
        sensors = computeSensors();
        const sp = SPECIES_BY_ID[game.species] || SPECIES_BY_ID.FORAGER;
        const warped = warpSensors(sp, sensors);
        probs = sp.pilotBrain === "autopilot-v2"
          ? runPilotStep(warped).probs
          : runClassicPilotStep(warped, game.env.speed === "TURBO").probs;
        const target = nearestFood(game.worm[0]);
        action = shapeBehaviorAction(sp, probs, {
          tick: game.speciesTick,
          danger: sensors.slice(0, 3),
          foodNear: !!target && Math.abs(target.x - game.worm[0].x) + Math.abs(target.y - game.worm[0].y) <= 6,
        });
      }
      if (action === 1) game.dirIdx = (game.dirIdx + 3) % 4;
      else if (action === 2) game.dirIdx = (game.dirIdx + 1) % 4;

      const labels = ["STRAIGHT", "TURN LEFT", "TURN RIGHT"];
      document.getElementById("pilot-action-pill").textContent = labels[action];
      const pL = Math.round(probs[1] * 100), pS = Math.round(probs[0] * 100), pR = Math.round(probs[2] * 100);
      document.getElementById("p-left").textContent = pL + "%";
      document.getElementById("p-straight").textContent = pS + "%";
      document.getElementById("p-right").textContent = pR + "%";
      document.getElementById("bar-left").style.width = pL + "%";
      document.getElementById("bar-straight").style.width = pS + "%";
      document.getElementById("bar-right").style.width = pR + "%";
    }
  } else if (game.pendingDir !== null) {
    const canTurn = cube
      ? !isOppositeDir3D(game.dirIdx, game.pendingDir)
      : (game.pendingDir + 2) % 4 !== game.dirIdx;
    if (canTurn) game.dirIdx = game.pendingDir;
    game.pendingDir = null;
  }

  if (game.llmDrive && game.llmDrive.chaos > 0 && Math.random() < game.llmDrive.chaos) {
    const head = game.worm[0];
    const side = Math.random() < 0.5 ? 1 : 3;
    let d = (game.dirIdx + side) % 4;
    if (isLethal(nextPos(head, d))) {
      game.llmDriveStats.chaosRefused += 1;
      const alt = (game.dirIdx + (side === 1 ? 3 : 1)) % 4;
      d = isLethal(nextPos(head, alt)) ? game.dirIdx : alt;
    }
    if (d !== game.dirIdx) {
      game.dirIdx = d;
      game.llmDriveStats.chaosTurns += 1;
    }
  }

  if (game.aiMode && game.llmDrive && game.llmDrive.hunger > 0 &&
      game.foods.length > 0 && Math.random() < game.llmDrive.hunger) {
    const head = game.worm[0];
    const target = nearestFood(head);
    if (target) {
      const curDist = Math.abs(target.x - head.x) + Math.abs(target.y - head.y);
      let best = -1;
      let bestDist = curDist;
      for (const d of [(game.dirIdx + 1) % 4, (game.dirIdx + 3) % 4]) {
        const np = nextPos(head, d);
        if (isLethal(np)) continue;
        const dist = Math.abs(target.x - np.x) + Math.abs(target.y - np.y);
        if (dist < bestDist) { bestDist = dist; best = d; }
      }
      if (best >= 0) {
        game.dirIdx = best;
        game.llmDriveStats.seekTurns += 1;
      }
    }
  }

  if ((game.llmDrive || game.endless) && game.sandbox && game.worm.length) {
    const head = game.worm[0];
    for (const f of game.foods) {
      if (Math.abs(f.x - head.x) + Math.abs(f.y - head.y) > 22) {
        const spot = sandboxFoodSpot(head);
        if (spot) { f.x = spot.x; f.y = spot.y; }
      }
    }
  }

  const df = dreamFruit();
  if (df && (df.drift || df.glitch)) morphFruits(df);
  if (game.aiMode && game.stuck && !cube) {
    const verdict = game.stuck.tick({
      head: game.worm[0],
      dirIdx: game.dirIdx,
      sensors,
      blocked: blockedAhead,
      target: nearestFood(game.worm[0]),
      area: openArea,
    });
    if (verdict.dir !== null) game.dirIdx = verdict.dir;
  }

  game.replay.recordTick(game.dirIdx);
  if (!game.sandbox && (game.llmDrive || game.endless)) {
    game.tick += 1;
    sim.advanceArena(game, config);
  }

  let forcedPunchThrough = false;
  if (game.sandbox && !game.phaseThrough && game.worm.length) {
    const head = game.worm[0];
    const ahead = sim.nextPos(game, config, head, game.dirIdx);
    if (isPhaseable(ahead)) {
      const left = (game.dirIdx + 3) & 3;
      const right = (game.dirIdx + 1) & 3;
      const food = sim.nearestFood(game, head);
      let bestDir = -1, bestScore = Infinity;
      for (const cand of [left, right]) {
        const p = sim.nextPos(game, config, head, cand);
        if (sim.isLethal(game, config, p) || isPhaseable(p)) continue;
        const dist = food ? Math.abs(p.x - food.x) + Math.abs(p.y - food.y) : 0;
        if (dist < bestScore) { bestScore = dist; bestDir = cand; }
      }
      if (bestDir !== -1) {
        game.dirIdx = bestDir;
      } else {
        forcedPunchThrough = true;
      }
    }
  }

  let movedThisTick = false;

  if (game.llmDrive || game.endless) {
    movedThisTick = degradeLethalStep();
  } else {
    // Capture before sim.stepWorld because AI auto-respawn resets score/worm.
    const scoreBefore = game.score;
    const lenBefore = game.worm.length;

    const outcome = sim.stepWorld(game, config, game.dirIdx);
    movedThisTick = outcome.moved;

    if (outcome.ate) {
      const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
      spawnBurst(outcome.atePos.x, outcome.atePos.y, pal.food);
      if (rendererMode === "3d" && voxel3D) voxel3D.chew();
      if (game.stuck) game.stuck.onFruit(outcome.atePos);
      game.speciesEaten++;
      if (game.score > game.best) game.best = game.score;
      document.getElementById("score-val").textContent = String(game.score);
      document.getElementById("best-val").textContent = String(game.best);
      sfx.play("eat", { step: Math.floor(game.score / 10) });
      if (outcome.effect) showToast(`FRUIT — ${outcome.effect.label}`);
      game.replay.recordEvent("eat", { score: game.score });
    }
    if (outcome.died) {
      recordRunEnd(outcome.deathPos, scoreBefore, lenBefore);
      sfx.play("death");
      if (rendererMode === "3d" && voxel3D) voxel3D.death(outcome.deathPos);
      if (game.stuck) game.stuck.onDeath(outcome.deathPos);
      game.replay.recordEvent("death", { score: scoreBefore });
      if (outcome.respawned) {
        if (game.stuck) game.stuck.onReset(outcome.deathPos);
        game.stuck = createStuckGuard({
          world: game.sandbox ? "sandbox" : "arena",
          seed: game.sandbox ? game.seed : null,
          onEpisodeClose: recordStuckEscape,
        });
        game.bestAtRunStart = game.best;
        game.trail = [];
        game.trailStep = 0;
        document.getElementById("score-val").textContent = "0";
        if (voxel3D) voxel3D.snapSegments();
        if (rendererMode === "2d") drawGame();
        game.replay.recordEvent("respawn", {});
      } else {
        document.getElementById("gameover-score").textContent = "Score: " + scoreBefore;
        document.getElementById("gameover-overlay").classList.remove("hidden");
      }
    } else if (outcome.moved) {
      game.trailStep++;
      appendTrailSample(game.trail, game.worm[0], game.trailStep);
    }
  }

  let wormHit = null;
  if (game.sandbox && game.wormScrapes && movedThisTick && game.worm.length) {
    const scrapeRes = game.wormScrapes.step({
      seed: game.seed,
      arch: game.arch,
      head: game.worm[0],
      moved: true,
      force: forcedPunchThrough,
    });
    if (scrapeRes && scrapeRes.hit) {
      wormHit = scrapeRes.hit;
      if (rendererMode === "3d" && voxel3D && typeof voxel3D.wormImpact === "function") {
        voxel3D.wormImpact(wormHit.x, wormHit.height, wormHit.y, wormHit.large);
      }
      if (game.chron) {
        game.chron.append(makeEvent("WORM_DAMAGE", wormHit.x, wormHit.y, {
          sx: wormHit.sx,
          sy: wormHit.sy,
          amount: wormHit.amount,
          large: wormHit.large,
          authored: wormHit.authored,
        }, { seed: game.seed }));
      }
    }
  }

  if (game.sandbox && game.eco && game.worm.length) {
    stepEcosystem(game.eco, {
      foods: game.foods,
      focus: game.worm[0],
      blocked: (x, y) => cellBlocked(game.seed, x, y, null, game.env.obstacles, game.arch, game.ledger),
      onEat: (worm, idx) => { game.foods.splice(idx, 1); syncFoodCount(); },
      nowMs: performance.now(),
    });
  }

  if (game.residents) {
    appendResidentMilestones(stepResidents(game.residents, {
      seed: game.seed,
      themeId: game.env.theme,
      weather: game.env.weather,
      nowMs: (typeof performance !== "undefined" ? performance.now() : Date.now()),
      arch: game.arch,
      ledger: game.ledger,
      chron: game.chron,
      obstacles: game.env.obstacles,
      sandbox: game.sandbox,
      wormBody: game.sandbox ? null : game.worm,
      wormHit,
    }));
  }
  game.speciesTick = (game.speciesTick + 1) | 0;
}

function drawGame(ts = 0) {
  const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const { vx, vy } = viewOffset();

  ctx.strokeStyle = pal.grid;
  ctx.lineWidth = 1;
  for (let x = 1; x < COLS; x++) {
    ctx.beginPath(); ctx.moveTo(x * cellSize, 0); ctx.lineTo(x * cellSize, canvas.height); ctx.stroke();
  }
  for (let y = 1; y < ROWS; y++) {
    ctx.beginPath(); ctx.moveTo(0, y * cellSize); ctx.lineTo(canvas.width, y * cellSize); ctx.stroke();
  }

  if (game.sandbox) {
    ctx.fillStyle = pal.rock;
    for (let y = vy; y < vy + ROWS; y++) {
      for (let x = vx; x < vx + COLS; x++) {
        if (!cellSolid(game.seed, x, y, game.chron, game.env.obstacles, game.arch, game.ledger)) continue;
        const pad = 2;
        ctx.beginPath();
        ctx.roundRect((x - vx) * cellSize + pad, (y - vy) * cellSize + pad, cellSize - pad * 2, cellSize - pad * 2, 5);
        ctx.fill();
      }
    }
    for (let y = vy; y < vy + ROWS; y++) {
      for (let x = vx; x < vx + COLS; x++) {
        if (cellSolid(game.seed, x, y, game.chron, game.env.obstacles, game.arch, game.ledger)) continue;
        const p = propAt(game.seed, x, y, game.chron, game.env.obstacles, game.arch, game.ledger);
        if (p.kind !== 1 && p.kind !== 3) continue;
        const s = p.kind === 1 ? cellSize * 0.3 : cellSize * 0.62;
        ctx.fillStyle = p.kind === 1 ? pal.border : pal.rock;
        ctx.fillRect((x - vx + 0.5) * cellSize - s / 2, (y - vy + 0.5) * cellSize - s / 2, s, s);
      }
    }
    for (const ev of game.chron.events()) {
      if (ev.kind !== "HIGH_SCORE" || !ev.data.trail || ev.data.trail.length < 2) continue;
      ctx.save();
      ctx.strokeStyle = "#ffd166";
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ev.data.trail.forEach((p, i) => {
        const px = (p.x - vx + 0.5) * cellSize;
        const py = (p.y - vy + 0.5) * cellSize;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();
    }
  }

  const cube2d = isCube3D({ sandbox: game.sandbox, obstacles: game.env.obstacles });
  if (cube2d) {
    ctx.save();
    ctx.strokeStyle = pal.head;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(
      (CUBE3D_BOUNDS.xMin - vx) * cellSize,
      (CUBE3D_BOUNDS.yMin - vy) * cellSize,
      (CUBE3D_BOUNDS.xMax - CUBE3D_BOUNDS.xMin + 1) * cellSize,
      (CUBE3D_BOUNDS.yMax - CUBE3D_BOUNDS.yMin + 1) * cellSize,
    );
    ctx.restore();
  }

  if (!game.sandbox && game.arena && Array.isArray(game.arena.pendingDrops)) {
    for (const d of game.arena.pendingDrops) {
      const urgency = 1 - (d.warnTicks / Math.max(1, d.totalWarn || 5));
      ctx.save();
      ctx.strokeStyle = urgency > 0.6 ? "#ef4444" : "#f97316";
      ctx.lineWidth = 2;
      ctx.setLineDash([3, 3]);
      ctx.strokeRect((d.x - vx) * cellSize + 3, (d.y - vy) * cellSize + 3, cellSize - 6, cellSize - 6);
      ctx.restore();
    }
  }

  ctx.fillStyle = pal.rock;
  for (const r of game.rocks) {
    const pad = 2;
    ctx.save();
    if (cube2d) ctx.globalAlpha = 0.45 + 0.07 * (r.z || 0);
    ctx.beginPath();
    ctx.roundRect((r.x - vx) * cellSize + pad, (r.y - vy) * cellSize + pad, cellSize - pad * 2, cellSize - pad * 2, 5);
    ctx.fill();
    ctx.restore();
  }

  const showPowerups2d = !game.sandbox && !!game.fruitEffects;
  for (const f of game.foods) {
    const pulse = 1 + Math.sin(ts * 0.008 + f.phase) * 0.14;
    const rad = (cellSize * 0.34) * pulse;
    const pu = showPowerups2d ? powerupFruitVisual(f.shape, ts + (f.phase || 0) * 400) : null;
    const fx2 = (f.x - vx + 0.5) * cellSize;
    const fy2 = (f.y - vy + 0.5) * cellSize;
    ctx.save();
    if (pu) {
      ctx.strokeStyle = pu.accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(fx2, fy2, rad * 1.45, 0, Math.PI * 2);
      ctx.stroke();
      ctx.shadowColor = pu.color;
      ctx.shadowBlur = 14;
      ctx.fillStyle = pu.color;
      ctx.beginPath();
      ctx.arc(fx2, fy2, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = "#0f172a";
      ctx.font = "bold 10px monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(pu.glyph, fx2, fy2 + 0.5);
    } else {
      ctx.shadowColor = pal.food;
      ctx.shadowBlur = 10;
      ctx.fillStyle = pal.food;
      ctx.beginPath();
      ctx.arc(fx2, fy2, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    if (cube2d) {
      ctx.shadowBlur = 0;
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 9px monospace";
      ctx.fillText(`L${f.z || 0}`, (f.x - vx + 0.15) * cellSize, (f.y - vy + 0.9) * cellSize);
    }
    ctx.restore();
  }

  const fx2d = (!game.sandbox && game.fruitEffects) ? activeWormFx(game.arena, game.tick) : null;
  for (let i = game.worm.length - 1; i >= 0; i--) {
    const seg = game.worm[i];
    const isHead = i === 0;
    const pad = isHead ? 1.5 : 2.5;
    const fxStyle = fx2d ? wormFxSegmentStyle(fx2d, i, game.worm.length, ts, pal.head, pal.body) : null;
    ctx.save();
    if (isHead) {
      const col = fxStyle ? fxStyle.color : pal.head;
      ctx.shadowColor = col;
      ctx.shadowBlur = fxStyle ? 16 : 12;
      ctx.fillStyle = col;
    } else {
      ctx.globalAlpha = Math.max(0.45, 1 - (i / (game.worm.length + 6)));
      ctx.fillStyle = fxStyle ? fxStyle.color : pal.body;
    }
    ctx.beginPath();
    ctx.roundRect((seg.x - vx) * cellSize + pad, (seg.y - vy) * cellSize + pad, cellSize - pad * 2, cellSize - pad * 2, isHead ? 7 : 5);
    ctx.fill();
    ctx.restore();

    if (isHead) {
      ctx.fillStyle = "#0f172a";
      const cx = (seg.x - vx + 0.5) * cellSize, cy = (seg.y - vy + 0.5) * cellSize;
      const d = DIRS[game.dirIdx] || DIRS[0];
      const px = -d.y * (cellSize * 0.18), py = d.x * (cellSize * 0.18);
      const fx = d.x * (cellSize * 0.16), fy = d.y * (cellSize * 0.16);
      ctx.beginPath(); ctx.arc(cx + fx + px, cy + fy + py, 2.3, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(cx + fx - px, cy + fy - py, 2.3, 0, Math.PI * 2); ctx.fill();
      if (cube2d) {
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 9px monospace";
        ctx.fillText(`L${seg.z || 0}`, (seg.x - vx + 0.1) * cellSize, (seg.y - vy + 0.92) * cellSize);
      }
    }
  }

  for (let i = game.particles.length - 1; i >= 0; i--) {
    const p = game.particles[i];
    p.x += p.vx; p.y += p.vy; p.life -= 0.06;
    if (p.life <= 0) { game.particles.splice(i, 1); continue; }
    ctx.save();
    ctx.globalAlpha = p.life;
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
}

const LLM_MIN_INTERVAL_MS = 40;
const LLM_SAFETY_SLOW = 1.5;
function llmStepInterval(baseMs, drive, lethalAhead) {
  if (!drive || !(drive.speedMul > 1)) return baseMs;
  let interval = Math.max(LLM_MIN_INTERVAL_MS, baseMs / drive.speedMul);
  if (lethalAhead) interval *= LLM_SAFETY_SLOW;
  return interval;
}

const gpuBudget = resolveGpuBudget();
const framePacer = createFramePacer({
  fpsCap: gpuBudget.fpsCap,
  pauseWhenHidden: gpuBudget.pauseWhenHidden,
});
if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) framePacer.reset();
  });
}

function gpuPacerDebug() {
  return framePacer.debug();
}

function gameLoop(ts) {
  let interval = SPEED_MS[game.env.speed] || 95;
  if (game.aiMode && !game.llmDrive) {
    const sp = SPECIES_BY_ID[game.species] || SPECIES_BY_ID.FORAGER;
    interval = speciesStepInterval(interval, sp, game.speciesTick || 0);
  }
  if (!game.sandbox) interval /= sim.speedMultiplier(game);
  if (game.llmDrive) {
    const lethalAhead = game.worm.length > 0 &&
      isLethal(nextPos(game.worm[0], game.dirIdx));
    interval = llmStepInterval(interval, game.llmDrive, lethalAhead);
  }
  if (ts - game.lastTick >= interval) {
    game.lastTick = ts;
    stepGame();
  }
  const hidden = typeof document !== "undefined" && !!document.hidden;
  const pace = framePacer.tick(ts, hidden);
  if (pace.render) {
    if (rendererMode === "3d" && voxel3D) voxel3D.render(ts, pace.dt);
    else drawGame(ts);
  }
  game.rafId = requestAnimationFrame(gameLoop);
}

newWorldSchedule();

export {
  game, gameLoop, resetGame, resizeCanvas, spawnRocks, syncFoodCount, stepGame, setSandbox, setFruitEffects,
  reseedWorld,
  refreshArch, forceDream, clearDream, setDreamsEnabled, resetDreams, setSpecies, cycleSpecies, resetEco, setEcoEnabled, setResidentsEnabled, setPhaseThrough, llmStepInterval, gpuPacerDebug,
  forceDirector, resetDirector, setDirectorEnabled,
  computeSensors, isLethal, isDanger, isPhaseable, nextPos, hitsBody, nearestFood, blockedAhead, openArea, FLOOD_CAP,
  newWorldSchedule,
};
