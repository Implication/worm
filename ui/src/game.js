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
// Ecosystem & dream events (worm#67): species warps, the seeded dream
// timeline, and the sandbox NPC population.
import { SPECIES_BY_ID, SPECIES_IDS, residentSpeciesFor, warpSensors, shapeAction } from './species.js';
import { createDreamScheduler } from './dreams.js';
import { createEcosystem, stepEcosystem } from './ecosystem.js';
import { createResidents, stepResidents, residentArrivals } from './residents.js';
import { showToast } from './toast.js';
// worm#68: the deterministic world sim + the per-run replay log.
import * as sim from './sim.js';
import { createReplayLog } from './replay.js';

// Persisted pref keys — declared before the game object because the load*()
const ECO_PREF_KEY = "worm-ecosystem";
const DREAMS_PREF_KEY = "worm-dreams";
const SPECIES_PREF_KEY = "worm-species";
// Named NPC Residents (worm#198): own persisted toggle, DEFAULT OFF — the
// cast reads as incomplete floating voxel boxes until its visuals/behavior
// are reworked, so it never clutters the default world or Observe mode.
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
  // Sandbox mode: infinite chunked world (see sandbox.js). Default OFF —
  // the arena (COLS×ROWS grid + border walls) remains the default mode.
  sandbox: false,
  // Endless mode (worm#99): a feature flag INDEPENDENT of aiMode/llmDrive —
  endless: false,
  // World seed (worm#365): the deterministic library default for headless
  // probes and the harvest harness. The browser boot re-rolls via
  // reseedWorld(); theme hops and sandbox flips re-roll too unless an
  // explicit seed is applied. Death/respawn keeps the seed.
  seed: 1337,
  // Living World Feed camera focus (worm#109), 2D fallback only: { x, y,
  // until } centers the sandbox viewport on a world cell until the TTL
  // expires (main.js sets it when a spatial feed entry is clicked).
  focusView: /** @type {{ x: number, y: number, until: number } | null} */ (null),
  // Per-world architecture (worm#83): the resolved spec the chunk generator
  // consumes. Theme default overridable per world (archOverride: a spec id or
  // partial spec); refreshArch() re-resolves on theme/override change.
  archOverride: null,
  arch: resolveArchitecture("CYBER", null),
  renderArch: null, // visual-only spec; DUSK never enters cellAt/cellBlocked
  allowIo: true,
  lastTick: 0,
  rafId: null,
  // LLM drive (set by llm-source.js when the LLM toggle is on): frozen = no
  llmDrive: /** @type {{ frozen: boolean, speedMul: number, chaos: number, hunger: number } | null} */ (null),
  // LLM drive telemetry (worm#72), per run: chaosTurns = safety-gated erratic
  llmDriveStats: { chaosTurns: 0, chaosRefused: 0, seekTurns: 0, phases: 0, holds: 0 },
  // Stuck guard (worm#45): anti-wedge detector/escape for AI-driven runs.
  // Recreated per run in resetGame(); owns the stuck-episode training corpus.
  stuck: /** @type {ReturnType<typeof createStuckGuard> | null} */ (null),
  // Benchmark seam (worm#64): the headless harvest harness swaps in a
  pilotOverride: /** @type {{ sensors: () => number[], act: (s: number[]) => { action: number, probs: number[] } } | null} */ (null),
  // The World Scribe (worm#66): persistent ChronicleEvent log — play history
  chron: createChronicle({ seedEvents: GITOPS_CHRONICLE }),
  // World Mutation Ledger (worm#106): slot-based world mutations replacing the
  ledger: createWorldLedger(),
  // Weather lane driver (worm#107): sustained weather writes bounded COAT
  weatherCoats: /** @type {any} */ (null),
  // Worm contact lane (worm#204): while the main worm's head moves through a
  wormScrapes: /** @type {any} */ (null),
  // High-score boulevard trail: head samples every TRAIL_SAMPLE_STRIDE steps
  // (bounded), baked into the HIGH_SCORE event when a new best run ends.
  trail: /** @type {{x:number, y:number}[]} */ ([]),
  trailStep: 0,
  // Best score when the current run started — a run only inscribes a
  // boulevard when it beats it (new personal best, not mere participation).
  bestAtRunStart: 0,

  // Species, sandbox NPC ecosystem, and dream events (decoupled):
  species: "FORAGER",
  eco: /** @type {ReturnType<typeof createEcosystem> | null} */ (null),
  // Named NPC Residents (worm#110): a small cast of persistent, NAMED central
  residents: /** @type {ReturnType<typeof createResidents> | null} */ (null),
  dreamScheduler: /** @type {ReturnType<typeof createDreamScheduler> | null} */ (null),
  dream: /** @type {{ id: string, def: Record<string, any>, startedAt: number, endsAt: number, weather: string, fruit: Record<string, any> } | null} */ (null),
  speciesEaten: 0, // player meals under the active species — #9 A/B telemetry
  // Independent persisted preferences (eco defaults ON; dreams default OFF;
  // residents default OFF — worm#198).
  ecoEnabled: loadEcoPref(),
  dreamsEnabled: loadDreamsPref(),
  residentsEnabled: loadResidentsPref(),
  // Sandbox building phase-through toggle (worm#204): default ON so dense
  phaseThrough: loadPhasePref(),
  speciesOverride: loadSpeciesPref(),
  // World Director (worm#108): the autonomous world-evolution clock — built
  director: /** @type {ReturnType<typeof createWorldDirector> | null} */ (null),
  directorEnabled: true,
  directorSpeed: 1,
  // ---- worm#68: rewindable world chronicle ------------------------------
  // Per-run replay log (headings + beats). Distinct from game.chron above:
  // this is the tick-indexed input record the Timeline Scrubber rewinds.
  replay: createReplayLog(),
  // Mirrors the sim world tick (sim.js owns the authoritative counter; it is
  // copied in by resetGame and advanced in place by sim.stepWorld).
  tick: 0,
  // Governing sim config the current replay run started with. It carries a
  _replayCfg: "",
  _runConfig: /** @type {any} */ (null),
};

// Weather lane driver (worm#107): built once against the persistent ledger —
game.weatherCoats = createWeatherCoatDriver({ ledger: game.ledger });

// Worm contact lane (worm#204): built once against the persistent ledger —
game.wormScrapes = createWormScrapeDriver({ ledger: game.ledger });

// World Director (worm#108): the autonomous evolution clock — constructs,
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

// ---- sim.js bridge (worm#68) ---------------------------------------------
function simConfig() {
  return {
    seed: game.seed,
    sandbox: game.sandbox,
    walls: game.env.walls,
    obstacles: game.env.obstacles,
    food: game.env.food,
    fruits: (THEME_REGISTRY[game.env.theme] || THEME_REGISTRY.CYBER).fruits || ["apple"],
    aiMode: game.aiMode,
    // Endless mode (worm#99): the length cap rides the sim config so the
    // scrubber's replay path (sim.stepWorld via game._runConfig) stays capped
    // too. SIM-AFFECTING: part of simConfigKey — toggling starts a fresh run.
    endless: game.endless,
    chron: game.chron,
    // Architecture spec (worm#83): sensors/food reads see the live world
    arch: game.arch,
    // World Mutation Ledger (worm#106): live reference, same treatment as
    // chron — sensors and food placement see the ledger-built terrain the
    // renderer streams. NOT part of simConfigKey (same phase-through reasoning).
    ledger: game.ledger,
  };
}

// The sim-affecting subset of the config. theme / weather / speed / fruit
function simConfigKey(c) {
  return [c.seed, c.sandbox, c.walls, c.obstacles, c.food, c.aiMode, c.endless].join("|");
}

function isOccupied(x, y) {
  return game.worm.some(s => s.x === x && s.y === y)
    || game.rocks.some(r => r.x === x && r.y === y)
    || game.foods.some(f => f.x === x && f.y === y);
}

// Phaseable matter: the sandbox cellBlocked zone (solid district blocks plus
function isPhaseable(pos) {
  return game.sandbox && cellBlocked(game.seed, pos.x, pos.y, game.chron, game.env.obstacles, game.arch, game.ledger);
}

// Sandbox food spot: a ring around the head on non-phaseable, unoccupied
// ground. Math.random draws — the seeded replay path uses sim.syncFoodCount.
function sandboxFoodSpot(head) {
  // worm#55: fruit never sinks into a koi pond — water-band cells are
  // rejected. Strata profiles only exist on themes that ship groundY (GARDEN);
  // flat themes read null and skip the check entirely.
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

// Arena-mode fruit spot for dream morphs (drift/glitch re-homing): a random
// free cell, same contract as the sandbox ring spot.
function arenaFoodSpot() {
  for (let t = 0; t < 60; t++) {
    const x = Math.floor(Math.random() * COLS);
    const y = Math.floor(Math.random() * ROWS);
    if (!isOccupied(x, y)) return { x, y };
  }
  return null;
}

function spawnRocks() {
  game.rocks = [];
  if (game.sandbox) return; // infinite world: terrain blocks are the obstacle field
  if (game.env.obstacles !== "MAZE") return;
  // Clean symmetrical pillars that never trap the center spawn
  const candidates = [
    {x:5,y:4},{x:5,y:5},{x:5,y:10},{x:5,y:11},
    {x:16,y:4},{x:16,y:5},{x:16,y:10},{x:16,y:11},
    {x:10,y:3},{x:11,y:3},{x:10,y:12},{x:11,y:12}
  ];
  for (const c of candidates) {
    if (!game.worm.some(s => s.x === c.x && s.y === c.y)) {
      game.rocks.push(c);
    }
  }
}

function fruitPool() {
  return (THEME_REGISTRY[game.env.theme] || THEME_REGISTRY.CYBER).fruits || ["apple"];
}

function pickFruitShape(pool = fruitPool()) {
  return pool[Math.floor(Math.random() * pool.length)];
}

function syncFoodCount() {
  const pool = fruitPool();
  // Theme hops keep the fruit positions but must reskin pickups too — a food
  // carried over from CYBER would otherwise stay a datacore in ARCTIC.
  for (const f of game.foods) {
    if (!pool.includes(f.shape)) f.shape = pickFruitShape(pool);
  }
  // Dream fruit morph (worm#67): the sweep's spawnMul scales the target field
  // (Solar Flare doubles it, Neon Blackout halves it); back to 1 on resolve.
  const spawnMul = (game.dream && game.dream.fruit && game.dream.fruit.spawnMul) || 1;
  const target = Math.max(1, Math.round((FOOD_COUNT[game.env.food] || 1) * spawnMul));
  while (game.foods.length > target) game.foods.pop();
  if (game.sandbox) {
    // Infinite world: keep food in a reachable ring around the head so the
    // worm always has something to chase, on solid-cell-free ground.
    const head = game.worm[0] || { x: 0, y: 0 };
    let tries = 0;
    while (game.foods.length < target && tries < 200) {
      tries++;
      const spot = sandboxFoodSpot(head);
      if (spot) game.foods.push({ x: spot.x, y: spot.y, phase: Math.random() * Math.PI * 2, shape: pickFruitShape() });
    }
    return;
  }
  let tries = 0;
  while (game.foods.length < target && tries < 200) {
    tries++;
    const x = Math.floor(Math.random() * COLS);
    const y = Math.floor(Math.random() * ROWS);
    if (!isOccupied(x, y)) game.foods.push({ x, y, phase: Math.random() * Math.PI * 2, shape: pickFruitShape() });
  }
}

// ---- The World Scribe (worm#66): milestone emitters -----------------------

// STUCK_ESCAPE: fired by the stuck guard when an episode closes (after the
function recordStuckEscape(ep) {
  if (!ep || !ep.endHead) return;
  const broke = ep.resolution === "escaped" || (ep.resolution === "ate" && ep.escaped);
  if (!broke) return;
  game.chron.append(makeEvent("STUCK_ESCAPE", ep.endHead.x, ep.endHead.y,
    { ticks: ep.ticks, trigger: ep.trigger, resolution: ep.resolution },
    { seed: ep.seed === undefined ? null : ep.seed }));
}

// End-of-run milestones: the crash site (every run ends somewhere; "epic"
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
    // entries ⇒ only slots that still resolve to a structure are candidates:
    // repeated deaths never re-damage COLLAPSED ground.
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
  // Stuck guard (worm#45): fold any open stuck episode into the corpus, then
  if (game.stuck) game.stuck.onReset(game.worm[0] || null);
  game.stuck = createStuckGuard({
    world: game.sandbox ? "sandbox" : "arena",
    seed: game.sandbox ? game.seed : null,
    onEpisodeClose: recordStuckEscape,
  });
  // worm#68: a fresh deterministic world from the seed. sim.js owns the world
  // transition, so the live world and any replay start from identical state
  // (spawnRocks + food placement happen inside createWorld's field reset).
  const config = simConfig();
  Object.assign(game, sim.createWorld(config));
  game.pendingDir = null;
  game.particles = [];
  // LLM drive telemetry (worm#72): fresh run, fresh counters.
  game.llmDriveStats.chaosTurns = 0;
  game.llmDriveStats.chaosRefused = 0;
  game.llmDriveStats.seekTurns = 0;
  game.llmDriveStats.phases = 0;
  game.llmDriveStats.holds = 0;
  // World Scribe (worm#66): fresh run — the boulevard trail restarts empty and
  // the high-score bar for this run is the best standing at run start.
  game.bestAtRunStart = game.best;
  game.trail = [];
  game.trailStep = 0;
  // Replay log (worm#68): open a fresh run stamped with the governing config.
  game._replayCfg = simConfigKey(config);
  game._runConfig = config;
  game.replay.beginRun({
    seed: config.seed, sandbox: config.sandbox, walls: config.walls,
    obstacles: config.obstacles, food: config.food, aiMode: config.aiMode,
    theme: game.env.theme,
  });
  document.getElementById("score-val").textContent = "0";
  document.getElementById("gameover-overlay").classList.add("hidden");
  if (voxel3D) voxel3D.snapSegments();
  if (rendererMode === "2d") drawGame();
}

// ---- Ecosystem & dream events (worm#67) ------------------------------------

// (Re)create the sandbox NPC lane: the generic eco worms AND the named
function spawnSandboxNpcs() {
  const focus = game.worm[0] || { x: 0, y: 0 };
  game.eco = game.sandbox && game.ecoEnabled
    ? createEcosystem({ seed: game.seed, focus })
    : null;
  // The named cast is sandbox-only (worm#330): the fixed arena board was never
  // designed to host pedestrian NPCs, so the lane does not exist there at all
  // regardless of the stored pref. The pref keeps the user's intent so
  // switching back into the sandbox restores the cast.
  game.residents = game.sandbox && game.residentsEnabled
    ? createResidents({ seed: game.seed, themeId: game.env.theme, focus, ledger: game.ledger })
    : null;
  return game.residents ? residentArrivals(game.residents) : [];
}

/** Append resident milestones to the chronicle (RESIDENT_MILESTONE: log/lore
 *  only — never map geometry, worm#106/#109/#110 philosophy). The x,y anchor
 *  makes the feed row a clickable camera focus (#109). */
function appendResidentMilestones(milestones) {
  for (const m of milestones || []) {
    game.chron.append(makeEvent("RESIDENT_MILESTONE", m.x, m.y, {
      resident: m.name,
      archetype: m.archetype,
      milestone: m.milestone,
      detail: m.detail,
    }, { seed: game.sandbox ? game.seed : null }));
    // Resident-worm camera follow is intentionally disabled (worm#125):
    // Observe mode stays calm on weather fronts, quiet wides, and the main worm
    // rather than chasing floating resident voxel boxes.
  }
}

function newWorldSchedule() {
  applySpecies();
  appendResidentMilestones(spawnSandboxNpcs());
  // Arena worlds have no seed of their own — a fixed seed keeps the default
  // mode's timeline reproducible for probes.
  game.dreamScheduler = game.dreamsEnabled
    ? createDreamScheduler({ seed: game.sandbox ? game.seed : 0 })
    : null;
  game.dream = null;
  game.speciesEaten = 0;
}

function dreamFruit() {
  // #200 no-leak contract: the persisted toggle is the single source of
  // truth — with dreams off the fruit field never reads a morph descriptor,
  // even if a stale sweep object somehow outlived the toggle.
  if (!game.dreamsEnabled) return null;
  return (game.dream && game.dream.fruit) || null;
}

function emitDream(type, def) {
  // Bus ownership stays with main.js/reactive.js (this module never imports
  if (typeof window !== "undefined" && typeof window.__fireEvent === "function") {
    // Bus normalize() keeps {source, severity, payload, ts} — everything
    // else rides inside payload.
    window.__fireEvent({
      source: "dream",
      severity: "info",
      payload: { type, message: `${type}: ${def.label}`, dreamId: def.id },
    });
  }
}

// Apply a sweep: capture the baseline, then morph weather, palette (mood
// blend), the audio rig and the fruit field. The captured baseline is what
// resolveDream restores — "fires and resolves cleanly".
function applyDream(def, nowMs, forced = false) {
  if (!def || game.dream) return;
  // #200 no-leak contract: a sweep can never apply while the toggle is off,
  // no matter which lane (timeline, force, probe) reached here.
  if (!game.dreamsEnabled) return;
  const prevWeather = game.env.weather;
  game.dream = {
    id: def.id,
    def,
    startedAt: nowMs,
    endsAt: nowMs + def.durationMs,
    weather: prevWeather, // baseline captured here
    fruit: def.fruit || {},
  };
  // Weather morph. Fog stays weather-owned (renderer mood contract): the
  // dream's weather key carries its own fogMul, so nothing here touches fog.
  if (def.weather && WEATHER_REGISTRY[def.weather]) {
    game.env.weather = def.weather;
    syncWeatherHud(game.env.weather, game.env.theme); // worm#201: pill + menu
  }
  // Palette morph rides the renderer's mood blend (DREAM_MOODS view).
  if (rendererMode === "3d" && voxel3D) voxel3D.setMood(def.id);
  // Audio: the dream rig overrides the theme rig; setTheme queues while a
  // sweep holds and resolveDream rebuilds from the current theme.
  sfx.setDreamAudio(def.audio, def.id);
  // Weather sting = deliberate-transition feedback: only a FORCED sweep sounds
  // it; automatic timeline sweeps stay silent (their cadence read as a loop).
  if (forced) sfx.play("weather");
  showToast(`DREAM — ${def.label}: the world shifts for ${Math.round(def.durationMs / 1000)}s`);
  emitDream("dream_started", def);
  syncFoodCount(); // fruit field follows the sweep's spawnMul
}

function resolveDream() {
  const d = game.dream;
  if (!d) return;
  game.dream = null;
  // Restore the captured baseline exactly: weather, mood blend, audio rig.
  game.env.weather = d.weather;
  syncWeatherHud(game.env.weather, game.env.theme); // worm#201: pill + menu
  if (rendererMode === "3d" && voxel3D) voxel3D.setMood(null);
  sfx.setDreamAudio(null); // rebuilds the theme rig from the CURRENT theme
  showToast(`${d.def.label} fades — the world settles back.`);
  emitDream("dream_resolved", d.def);
  syncFoodCount(); // fruit target returns to baseline (spawnMul back to 1)
}

// World-time dream clock: frozen with the world (the paused / game-over /
function tickDreams() {
  // #200 no-leak contract: the persisted toggle is the single source of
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
  // Reactive lane (#67): each new score band nudges the next sweep closer
  // (#200: nudged, floored — never a race toward constant).
  sched.notifyScore(game.score, now);
}

// Probe/demo lane (main.js __dreamForce): fire a named sweep now.
function forceDream(id) {
  if (!game.dreamsEnabled) return { ok: false, reason: "dreams are off" };
  const sched = game.dreamScheduler;
  if (!sched) return { ok: false, reason: "no dream scheduler" };
  const r = sched.force(performance.now(), id);
  if (r.ok) applyDream(r.fired, performance.now(), true);
  return r;
}

// ---- World Director proposal & weather seam (worm#108) ---------------------

// worm#125 (A6): push a live event to the camera's event-motivated follow
function storyOffer(evt) {
  if (rendererMode === "3d" && voxel3D && voxel3D.storyEvent) voxel3D.storyEvent(evt);
}

function applyDirectorProposal(p) {
  if (!p) return;
  if (p.lane === "WEATHER_FRONT") {
    game.env.weather = p.weather;
    // worm#201: sync the whole weather HUD — pill AND the menu selection —
    // so the weather menu never shows a stale pick after a director front.
    syncWeatherHud(game.env.weather, game.env.theme);
    showToast(`World Director — ${String(p.weather).toLowerCase()} front rolls in`);
    // worm#125 (A6): the front is live news — offer it (with its focus
    // anchor) to the camera's story queue. The renderer decides whether the
    // front is filmable (active + inside the streamed window) when it grants.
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
  // worm#217: a resync-flagged resolution is the INCOMING ledger's own
  if (!r.resync && game.env.weather !== r.weather) return; // superseded — never clobber
  game.env.weather = r.baseline;
  syncWeatherHud(game.env.weather, game.env.theme); // worm#201: pill + menu
  showToast(`World Director — ${String(r.weather).toLowerCase()} front passes`);
}

// worm#217: returning to a ledger that still has its own live front
function applyDirectorFrontRestored(r) {
  if (!r || r.lane !== "WEATHER_FRONT") return;
  const weather = resolveThemeWeather(game.env.theme, r.weather);
  game.env.weather = weather;
  syncWeatherHud(weather, game.env.theme); // worm#201: pill + menu
  showToast(`World Director — ${String(r.weather).toLowerCase()} front returns with this world`);
}

// Probe/demo lane (main.js __directorForce + Living tab Force button): queue
// one director proposal and step the clock once synchronously.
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
  // Same boundary-first ordering as the live tick (worm#217).
  if (out.resolved) resolveDirectorFront(out.resolved);
  if (out.restored) applyDirectorFrontRestored(out.restored);
  if (out.fired) applyDirectorProposal(out.fired);
  return { ok: true, queued: true, lane: r.lane, fired: out.fired, restored: out.restored, resolved: out.resolved, skipped: out.skipped };
}

// Debug lane (main.js __directorReset): a fresh clock for the same world.
// An active front on the old clock would strand its weather — restore the
// baseline through the same match guard the clock uses.
function resetDirector() {
  const old = game.director;
  game.director = createWorldDirector({ ledger: game.ledger, chron: game.chron });
  const f = old ? old.snapshot().activeFront : null;
  if (f) resolveDirectorFront({ lane: "WEATHER_FRONT", weather: f.weather, baseline: f.baseline });
  return game.director.snapshot();
}

// Toggle lane (main.js __directorToggle): session-level on/off for the
// autonomous clock (the step gate above; no persisted preference — the
// default is ON; eco, residents, and dreams default OFF).
function setDirectorEnabled(on) {
  game.directorEnabled = !!on;
  return { enabled: game.directorEnabled };
}

// ---- Independent controls: species, dreams, sandbox NPC ecosystem ----------
// Pref pattern mirrors the chronicle/clouds toggles: persisted, opt-in
// (default OFF for eco/residents/dreams), feature-detected + quota-guarded.

// Ecosystem extra species worms default OFF (worm#198): only an explicit
// stored "1" enables them — missing/corrupt pref keeps the world single-worm.
function loadEcoPref() {
  try { return localStorage.getItem(storageKey(ECO_PREF_KEY)) === "1"; } catch { return false; }
}
function saveEcoPref(on) {
  try { localStorage.setItem(storageKey(ECO_PREF_KEY), on ? "1" : "0"); } catch { /* private mode / quota */ }
}
function loadDreamsPref() {
  try { return localStorage.getItem(storageKey(DREAMS_PREF_KEY)) === "1"; } catch { return false; }
}
function saveDreamsPref(on) {
  try { localStorage.setItem(storageKey(DREAMS_PREF_KEY), on ? "1" : "0"); } catch { /* private mode / quota */ }
}
// Residents default OFF (worm#198): only an explicit stored "1" enables the
// named cast — a missing or corrupt pref keeps the default world resident-free.
function loadResidentsPref() {
  try { return localStorage.getItem(storageKey(RESIDENTS_PREF_KEY)) === "1"; } catch { return false; }
}
function saveResidentsPref(on) {
  try { localStorage.setItem(storageKey(RESIDENTS_PREF_KEY), on ? "1" : "0"); } catch { /* private mode / quota */ }
}
// Building phase-through defaults ON (worm#204): only an explicit stored "0"
// switches to solid steer-around / punch-through mode.
function loadPhasePref() {
  try { return localStorage.getItem(storageKey(PHASE_PREF_KEY)) !== "0"; } catch { return true; }
}
function savePhasePref(on) {
  try { localStorage.setItem(storageKey(PHASE_PREF_KEY), on ? "1" : "0"); } catch { /* private mode / quota */ }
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
  } catch { /* private mode / quota */ }
}

/** The main worm's active species/brain: user pick wins, otherwise world
 *  default (seeded in sandbox, neutral Forager in arena). Always independent
 *  of ecoEnabled and dreamsEnabled. */
function applySpecies() {
  game.species = game.speciesOverride || residentSpeciesFor(game.sandbox, game.seed);
}

/** Toggle the sandbox NPC worm population (persisted). Since worm#198 this
 *  is the ECO lane only — the named Resident cast rides its own toggle
 *  (setResidentsEnabled) and is never spawned or re-cast from here.
 *  Leaves the main worm's species/brain and the dream timeline untouched. */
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

/** Toggle the named NPC Resident cast (worm#198; persisted, DEFAULT OFF).
 *  Off: the cast is dropped entirely — nothing spawns, steps, renders or
 *  emits milestone/feed events (the step loop and the renderer both read
 *  game.residents, and server-hydrated RESIDENT_MILESTONE rows are skipped
 *  while off — see server-world.js). On: a fresh deterministic cast for
 *  the current world with one arrival milestone per resident. Independent
 *  of the eco toggle: flipping either lane leaves the other untouched.
 *
 *  Sandbox-only (worm#330): the arena board was never designed for pedestrian
 *  NPCs, so `on` records the intent but the cast materialises only in the
 *  sandbox. `active` reports whether the lane is live right now, so callers
 *  never claim a cast that isn't there. */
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

/** Toggle sandbox building phase-through (worm#204; persisted, DEFAULT ON).
 *  On: worm phases through structures and occasionally scrapes/damages them.
 *  Off: worm steers around solid buildings and only punches through (with a
 *  forced scrape) if boxed in — middle ground that never gets stuck. */
function setPhaseThrough(on) {
  const next = !!on;
  if (game.phaseThrough === next) return { on: next };
  game.phaseThrough = next;
  savePhasePref(next);
  return { on: next };
}

// Issue #200 no-leak contract: idempotent hard release of dream-owned
function releaseDreamMorphs() {
  if (rendererMode === "3d" && voxel3D && voxel3D.mood && DREAM_MOODS[voxel3D.mood.id]) {
    voxel3D.setMood(null);
  }
  // sfx._dreamKey is the audio rig's dream-override marker (audio.js owns
  // the field; setDreamAudio(null) rebuilds the theme rig only when one is
  // held, so the guarded call never churns a clean rig).
  if (sfx._dreamKey) sfx.setDreamAudio(null);
}

/** Toggle world dream sweeps (persisted). Off resolves any active dream back
 *  to its captured baseline, hard-releases any orphaned dream morph state,
 *  and stops the scheduler; On creates a fresh seeded scheduler. Leaves the
 *  main worm's species/brain and NPC ecosystem untouched. */
function setDreamsEnabled(on) {
  const next = !!on;
  if (game.dreamsEnabled === next) return { on: next };
  game.dreamsEnabled = next;
  saveDreamsPref(next);
  if (next) {
    game.dreamScheduler = createDreamScheduler({ seed: game.sandbox ? game.seed : 0 });
  } else {
    resolveDream(); // restore weather/mood/audio baseline if a sweep is active
    game.dreamScheduler = null;
    game.dream = null;
    releaseDreamMorphs(); // #200: clear anything a previous path orphaned
  }
  return { on: next };
}

/** Directly select the main worm's species/brain (or pass null to clear the
 *  user pick and fall back to the world's seeded resident). Applies from the
 *  next pilot tick with no respawn needed; persists across reloads. */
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

/** Cycle the main worm's species/brain. Always available regardless of
 *  ecosystem or dream toggles. */
function cycleSpecies(dir = 1) {
  const ids = SPECIES_IDS;
  const cur = game.speciesOverride || game.species;
  const i = Math.max(0, ids.indexOf(cur));
  const next = ids[(i + (dir < 0 ? -1 : 1) + ids.length) % ids.length];
  return setSpecies(next);
}

/** Reset sandbox NPC ecosystem + Resident cast state: respawn NPCs, re-cast
 *  the residents (fresh arrival milestones) and zero the player meal counter.
 *  Leaves the user's species pick and any active dream untouched. */
function resetEco() {
  appendResidentMilestones(spawnSandboxNpcs());
  game.speciesEaten = 0;
  return { on: game.ecoEnabled, species: game.species, npcs: game.eco ? game.eco.worms.length : 0 };
}

/** Reset dream timeline: resolve any active dream and restart the seeded
 *  scheduler (when enabled). Leaves species and NPC ecosystem untouched. */
function resetDreams() {
  resolveDream();
  game.dreamScheduler = game.dreamsEnabled
    ? createDreamScheduler({ seed: game.sandbox ? game.seed : 0 })
    : null;
  return { on: game.dreamsEnabled };
}

/** End an active dream now — early resolve, captured baseline restored. */
function clearDream() {
  if (!game.dream) return { ok: false, reason: "no active dream" };
  resolveDream();
  // Release the scheduler too — otherwise the next force is refused
  // ("already active") until the natural endsAt passes inside tick().
  if (game.dreamScheduler) game.dreamScheduler.resolve(performance.now());
  return { ok: true };
}

// Dream fruit morph, per tick: migration drift re-homes one fruit with
// probability `drift` (a gentle wave, not a synchronous jump); the eclipse
// glitch teleports one fruit through static with probability `glitch`.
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

// Per-world architecture (worm#83): re-resolve the generator's spec from the
// active theme + override. Called on theme change / override set; the renderer
// notices the new spec object by identity and rebuilds the streamed window.
function refreshArch() {
  const resolved = resolveArchitecture(game.env.theme, game.archOverride);
  game.renderArch = resolved;
  const duskRender = game.env.theme === "DUSK" && resolved.dusk?.style === "valley-graveyard";
  if (!duskRender) {
    game.arch = resolved;
  } else if (game.archOverride == null || game.archOverride === "DUSK") {
    game.arch = defaultArchitecture();
  } else {
    // Before DUSK had a registry, object/string overrides were merged over the
    // default simulation spec. Preserve that behavior while DUSK renders separately.
    game.arch = resolveArchitecture(null, game.archOverride);
  }
  return resolved;
}

// Sandbox mode switch (HUD toggle / debug hook). Toggling resets the run.
// worm#365: a mode flip WITHOUT an explicit seed rolls a fresh world seed —
// the seed input (+ Rebuild) is the only explicit-seed path.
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
    // New world: land any active sweep cleanly (its captured baseline belongs
    // to the old world), then rebuild the ecosystem + dream timeline.
    resolveDream();
    newWorldSchedule();
  }
  resetGame();
  syncSeedInput();
  return { on: game.sandbox, seed: game.seed, changed };
}

// worm#365 world-identity roll: theme hops and boot funnel here — a fresh
// random seed + the full new-world lane (dreams, schedule, run reset). The
// seed input mirrors the new seed. Death/respawn deliberately never calls
// this: a respawn stays in the world it died in.
function reseedWorld() {
  game.seed = randomSeed();
  resolveDream();
  newWorldSchedule();
  resetGame();
  syncSeedInput();
  return game.seed;
}

// Mirror the live world seed into the #sandbox-seed input (display + the
// explicit Rebuild path reads it). Guarded: headless probes import this
// module without a DOM.
function syncSeedInput() {
  if (typeof document === "undefined") return;
  const el = /** @type {HTMLInputElement | null} */ (document.getElementById("sandbox-seed"));
  if (el) el.value = String(game.seed);
}

// ---- Collision / sensor helpers delegate to sim.js (worm#68) --------------
function nextPos(head, dIdx) { return sim.nextPos(game, simConfig(), head, dIdx); }
// v1 sensor semantics (lethal + phaseable) — kept for the harvest harness's
// legacy benchmark policy replay (train/harvest_corpus.mjs); the live v2 pilot
// reads isLethal + isPhaseable instead (worm#64).
function isDanger(pos) { return sim.isDanger(game, simConfig(), pos); }
function blockedAhead(head, dIdx, steps) { return sim.blockedAhead(game, simConfig(), head, dIdx, steps); }
function openArea(head, dIdx) { return sim.openArea(game, simConfig(), head, dIdx); }
function nearestFood(head) { return sim.nearestFood(game, head); }
// worm#72 graceful-degradation movement predicates: the same LETHAL domain
// sim.js uses inside stepWorld, so the LLM-drive phase/slide/hold path and
// the replayed sim path agree exactly on what is fatal.
function isLethal(pos) { return sim.isLethal(game, simConfig(), pos); }
function hitsBody(x, y) { return sim.hitsBody(game, x, y); }

// Coil-channel normalization cap (worm#64): sim.js's bounded flood-fill cap
// (worm#58), aliased at game.js level so computeSensors and the harvest
// harness share ONE cap — the value lives in exactly one place (sim.js).
const FLOOD_CAP = sim.FLOOD_CAP;

// ---- Sensor contract v2 (worm#64): 12 dims, clean semantics --------------
function computeSensors() {
  const head = game.worm[0];
  const dS = game.dirIdx;
  const dL = (game.dirIdx + 3) % 4;
  const dR = (game.dirIdx + 1) % 4;

  // Lethal-only danger (v2): phaseable terrain gets its own channel below.
  const dangerS = isLethal(nextPos(head, dS)) ? 1 : 0;
  const dangerL = isLethal(nextPos(head, dL)) ? 1 : 0;
  const dangerR = isLethal(nextPos(head, dR)) ? 1 : 0;

  // Phaseable terrain S/L/R (sandbox only; the arena has no phase terrain).
  const phaseS = isPhaseable(nextPos(head, dS)) ? 1 : 0;
  const phaseL = isPhaseable(nextPos(head, dL)) ? 1 : 0;
  const phaseR = isPhaseable(nextPos(head, dR)) ? 1 : 0;

  // Nearest food projected onto the local heading frame (as v1).
  const target = nearestFood(head) || { x: 10, y: 8 };
  const dx = target.x - head.x;
  const dy = target.y - head.y;
  const fwd = dx * DIRS[dS].x + dy * DIRS[dS].y;
  const right = dx * DIRS[dR].x + dy * DIRS[dR].y;

  // Drought pressure: how long since the last fruit, on the guard's clock.
  const st = game.stuck ? game.stuck.state() : null;
  const drought = st ? Math.min(1, st.ticksSinceFruit / st.fruitTicks) : 0;

  // Body-coil clearance: open area ahead / FLOOD_CAP (1 = wide open).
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

// Sandbox 2D fallback viewport: head-centered window over the infinite grid.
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
  // World Scribe (worm#66): the run's crash site (and high-score boulevard,
  // if this run beat the standing best) is appended BEFORE the respawn reset
  // clears score/worm state.
  recordRunEnd(deathPos);
  sfx.play("death");
  if (rendererMode === "3d" && voxel3D) voxel3D.death(game.worm[0]);
  if (game.stuck) game.stuck.onDeath(game.worm[0]);
  if (game.aiMode) {
    // Auto-respawn smoothly in AI mode so the page always stays alive!
    resetGame();
    return;
  }
  game.gameOver = true;
  document.getElementById("gameover-score").textContent = "Score: " + game.score;
  document.getElementById("gameover-overlay").classList.remove("hidden");
}

// Advance the head onto `cell` with full step semantics (eat/grow/trail) —
// shared by the normal step and the worm#72 LLM-drive degradation paths so
// every moved tick behaves identically no matter how the head got there.
function moveHead(cell) {
  game.worm.unshift(cell);
  const fIdx = game.foods.findIndex(f => f.x === cell.x && f.y === cell.y);
  if (fIdx !== -1) {
    const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
    spawnBurst(cell.x, cell.y, pal.food);
    if (rendererMode === "3d" && voxel3D) voxel3D.chew();
    game.foods.splice(fIdx, 1);
    if (game.stuck) game.stuck.onFruit(cell);
    game.score += 10;
    game.speciesEaten++; // resident-species meal count — #9 A/B telemetry lane
    if (game.score > game.best) game.best = game.score;
    document.getElementById("score-val").textContent = String(game.score);
    document.getElementById("best-val").textContent = String(game.best);
    sfx.play("eat", { step: Math.floor(game.score / 10) });
    // Length cap (worm#99): at ENDLESS_MAX_LENGTH the fruit still scores/
    if ((game.endless || game.llmDrive) && game.worm.length > ENDLESS_MAX_LENGTH) game.worm.pop();
    syncFoodCount();
  } else {
    game.worm.pop();
  }
  // World Scribe (worm#66): sample the run trail (bounded: stride + cap) for
  // the high-score boulevard; recordRunEnd bakes it into the event at death.
  game.trailStep++;
  appendTrailSample(game.trail, game.worm[0], game.trailStep);
}

// ---- worm#72 fix direction 5 (Dusk's option a) / worm#85 / worm#99 --------
function degradeLethalStep() {
  const next = nextPos(game.worm[0], game.dirIdx);
  if (!isLethal(next)) { moveHead(next); return true; }
  const head = game.worm[0];
  const onRock = game.rocks.some(r => r.x === next.x && r.y === next.y);
  // Bounds only exist in the arena — the sandbox is an infinite world where
  // coordinates beyond COLS/ROWS are ordinary cells (holding there froze
  // the worm against its own coil instead of phasing through it).
  const outOfBounds = !game.sandbox &&
    (next.x < 0 || next.x >= COLS || next.y < 0 || next.y >= ROWS);
  if (hitsBody(next.x, next.y) && !onRock && !outOfBounds) {
    if (game.llmDrive) game.llmDriveStats.phases += 1;
    moveHead(next);
    return true;
  } else {
    let slid = false;
    for (const d of [(game.dirIdx + 1) % 4, (game.dirIdx + 3) % 4, (game.dirIdx + 2) % 4]) {
      const alt = nextPos(head, d);
      if (!isLethal(alt)) { game.dirIdx = d; moveHead(alt); slid = true; break; }
    }
    if (slid) { return true; /* grazed rock/bounds: slid along, solidity preserved */ }
    else if (onRock && !outOfBounds) {
      // Fully boxed against stone: the boulder yields — the drive phases
      // through it rather than freeze.
      if (game.llmDrive) game.llmDriveStats.phases += 1;
      moveHead(next);
      return true;
    } else {
      if (game.llmDrive) game.llmDriveStats.holds += 1;
      return false; // boxed against a SOLID wall: hold — never a game-over
    }
  }
}
function stepGame() {
  if (game.paused || game.gameOver || game.scrubber?.reviewing) return;
  // LLM mode: no inference work in flight → the worm stops (Dusk's spec).
  if (game.llmDrive && game.llmDrive.frozen) return;
  // Dream clock (worm#67): world-time — frozen with the world above, so a
  // sweep never fires or resolves while the sim is stopped.
  tickDreams();

  // Replay determinism (worm#68): a change to any sim-affecting rule starts a
  // fresh run so the scrubber's replay stays exact. Presentation-only attrs
  // (theme/weather/speed) never reset the run.
  const config = simConfig();
  if (simConfigKey(config) !== game._replayCfg) { resetGame(); return; }

  // Weather-driven surface persistence (worm#107): sustained weather writes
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

  // World Director (worm#108): the autonomous evolution clock ticks with the
  if (game.sandbox && game.director && game.directorEnabled) {
    const dirRes = game.director.step({
      seed: game.seed,
      themeId: game.env.theme,
      weather: game.env.weather,
      arch: game.arch,
      focus: game.worm[0] || null,
      dtTicks: game.directorSpeed,
      // worm#217: real ms per director tick so a front's cross-ledger
      // persistence window matches its perceived in-world lifetime.
      tickMs: (SPEED_MS[game.env.speed] || 95) / Math.max(0.001, game.directorSpeed || 1),
      nowMs: Date.now(),
    });
    // Order matters (worm#217): the resync resolution belongs to the world
    // boundary and lands FIRST; the incoming ledger's restored front and any
    // proposal fired this tick then own the visible weather on top of it.
    if (dirRes.resolved) resolveDirectorFront(dirRes.resolved);
    if (dirRes.restored) applyDirectorFrontRestored(dirRes.restored);
    if (dirRes.fired) applyDirectorProposal(dirRes.fired);
  }

  let sensors = null; // kept for the stuck-guard corpus (worm#45)
  if (game.aiMode) {
    /** @type {number[]} */
    let probs;
    /** @type {number} */
    let action;
    if (game.pilotOverride) {
      // Benchmark seam (worm#64): full-replacement policy — the harvest
      sensors = game.pilotOverride.sensors();
      const out = game.pilotOverride.act(sensors);
      probs = out.probs;
      action = out.action;
    } else {
      sensors = computeSensors();
      // Resident species warp (worm#67, bridges #8/#9): the species' sensor
      const sp = SPECIES_BY_ID[game.species] || SPECIES_BY_ID.FORAGER;
      const warped = warpSensors(sp, sensors);
      probs = sp.pilotBrain === "autopilot-v2"
        ? runPilotStep(warped).probs
        : runClassicPilotStep(warped, game.env.speed === "TURBO").probs;
      action = shapeAction(sp, probs);
    }
    if (action === 1) game.dirIdx = (game.dirIdx + 3) % 4;      // LEFT
    else if (action === 2) game.dirIdx = (game.dirIdx + 1) % 4; // RIGHT

    // Update live brain pulse strip
    const labels = ["STRAIGHT", "TURN LEFT", "TURN RIGHT"];
    document.getElementById("pilot-action-pill").textContent = labels[action];
    const pL = Math.round(probs[1] * 100), pS = Math.round(probs[0] * 100), pR = Math.round(probs[2] * 100);
    document.getElementById("p-left").textContent = pL + "%";
    document.getElementById("p-straight").textContent = pS + "%";
    document.getElementById("p-right").textContent = pR + "%";
    document.getElementById("bar-left").style.width = pL + "%";
    document.getElementById("bar-straight").style.width = pS + "%";
    document.getElementById("bar-right").style.width = pR + "%";
  } else if (game.pendingDir !== null) {
    // Prevent 180-degree instant reversal
    if ((game.pendingDir + 2) % 4 !== game.dirIdx) {
      game.dirIdx = game.pendingDir;
    }
    game.pendingDir = null;
  }

  // LLM chaos: heavier inference load → more erratic 90° turns on top of the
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

  // Frantic fruit-seeking (worm#72): busy/overload drive carries a hunger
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

  // Sandbox: food left far behind the roaming head is re-homed onto a fresh
  if ((game.llmDrive || game.endless) && game.sandbox && game.worm.length) {
    const head = game.worm[0];
    for (const f of game.foods) {
      if (Math.abs(f.x - head.x) + Math.abs(f.y - head.y) > 22) {
        const spot = sandboxFoodSpot(head);
        if (spot) { f.x = spot.x; f.y = spot.y; }
      }
    }
  }

  // Dream fruit morph (worm#67): migration drift / eclipse glitch re-home
  // fruit through the sweep's descriptors — world-owned, no user input.
  const df = dreamFruit();
  if (df && (df.drift || df.glitch)) morphFruits(df);
  // Stuck guard (worm#45), AI runs only: the v2 pilot (worm#64) now sees
  if (game.aiMode && game.stuck) {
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

  // Replay log (worm#68): record the heading chosen for this tick BEFORE the
  game.replay.recordTick(game.dirIdx);

  // worm#204: did the head actually move this tick? Both movement paths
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
    // ---- worm#72 fix direction 5 (Dusk's option a) / worm#85 / worm#99 ----
    movedThisTick = degradeLethalStep();
  } else {
    // Capture pre-step stats for the World Scribe run-end emitters:
    // sim.stepWorld resets the field on AI auto-respawn, so record
    // score/length BEFORE stepping.
    const scoreBefore = game.score;
    const lenBefore = game.worm.length;

    // World transition — sim.js is the single source of truth (deterministic,
    // seeded, chronicle-aware sensors). It owns sandbox food re-homing,
    // movement collision (LETHAL domain), eating, growth and AI auto-respawn.
    const outcome = sim.stepWorld(game, config, game.dirIdx);
    movedThisTick = outcome.moved;

    if (outcome.ate) {
      const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
      spawnBurst(outcome.atePos.x, outcome.atePos.y, pal.food);
      if (rendererMode === "3d" && voxel3D) voxel3D.chew();
      if (game.stuck) game.stuck.onFruit(outcome.atePos);
      game.speciesEaten++; // resident-species meal count — #9 A/B telemetry lane
      if (game.score > game.best) game.best = game.score;
      document.getElementById("score-val").textContent = String(game.score);
      document.getElementById("best-val").textContent = String(game.best);
      sfx.play("eat", { step: Math.floor(game.score / 10) });
      game.replay.recordEvent("eat", { score: game.score });
    }
    if (outcome.died) {
      // World Scribe (worm#66): run-end milestones BEFORE any state clears —
      // the crash site (and high-score boulevard, if this run beat the best).
      recordRunEnd(outcome.deathPos, scoreBefore, lenBefore);
      sfx.play("death");
      if (rendererMode === "3d" && voxel3D) voxel3D.death(outcome.deathPos);
      if (game.stuck) game.stuck.onDeath(outcome.deathPos);
      game.replay.recordEvent("death", { score: scoreBefore });
      if (outcome.respawned) {
        // sim.js already reset the field (the rng stream + replay tick
        // continue, so the run never dies and the scrubber counts across
        // generations). Fold the open stuck episode, fresh guard next gen.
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
      // World Scribe (worm#66): sample the run trail (bounded: stride + cap)
      // for the high-score boulevard; recordRunEnd bakes it in at death.
      game.trailStep++;
      appendTrailSample(game.trail, game.worm[0], game.trailStep);
    }
  }

  // Worm-to-structure contact (worm#204): while the head travels through a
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
      // Record in the Chronicle / Living World Event Feed (worm#204) with
      // spatial coordinates so clicking focuses the camera on the building.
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

  // Ecosystem (worm#67, sandbox only): the NPC population shares the fruit
  if (game.sandbox && game.eco && game.worm.length) {
    stepEcosystem(game.eco, {
      foods: game.foods,
      focus: game.worm[0],
      // Live world read: districts + arch spec keep eco food out of streamed
      // terrain (worm#61×#83); chron stays null — the eco ring is milestone-agnostic.
      blocked: (x, y) => cellBlocked(game.seed, x, y, null, game.env.obstacles, game.arch, game.ledger),
      onEat: (worm, idx) => { game.foods.splice(idx, 1); syncFoodCount(); },
      nowMs: performance.now(),
    });
  }

  // Named NPC Residents (worm#110, both profiles): the named cast steps
  // whenever the lane is enabled.
  if (game.residents) {
    appendResidentMilestones(stepResidents(game.residents, {
      seed: game.seed,
      themeId: game.env.theme,
      weather: game.env.weather,
      nowMs: (typeof performance !== "undefined" ? performance.now() : Date.now()),
      arch: game.arch,
      ledger: game.ledger,
      // worm#330: occupancy inputs — the cast must never stand on solid
      // terrain, structures, props, active work cells or the worm's body.
      chron: game.chron,
      obstacles: game.env.obstacles,
      sandbox: game.sandbox,
      wormBody: game.sandbox ? null : game.worm,
      wormHit,
    }));
  }
}

function drawGame(ts = 0) {
  const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const { vx, vy } = viewOffset();

  // Subtle grid
  ctx.strokeStyle = pal.grid;
  ctx.lineWidth = 1;
  for (let x = 1; x < COLS; x++) {
    ctx.beginPath(); ctx.moveTo(x * cellSize, 0); ctx.lineTo(x * cellSize, canvas.height); ctx.stroke();
  }
  for (let y = 1; y < ROWS; y++) {
    ctx.beginPath(); ctx.moveTo(0, y * cellSize); ctx.lineTo(canvas.width, y * cellSize); ctx.stroke();
  }

  // Sandbox terrain: deterministic district blocks inside the head-centered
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
    // Cell-occupying props (pylons, slabs): the same cells the movement
    // layer rejects, so the fallback view matches collision.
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
    // World Scribe (worm#66): high-score boulevard markers — a compact 2D read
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

  // Obstacles
  ctx.fillStyle = pal.rock;
  for (const r of game.rocks) {
    const pad = 2;
    ctx.beginPath();
    ctx.roundRect((r.x - vx) * cellSize + pad, (r.y - vy) * cellSize + pad, cellSize - pad * 2, cellSize - pad * 2, 5);
    ctx.fill();
  }

  // Pulsing Foods
  for (const f of game.foods) {
    const pulse = 1 + Math.sin(ts * 0.008 + f.phase) * 0.14;
    const rad = (cellSize * 0.34) * pulse;
    ctx.save();
    ctx.shadowColor = pal.food;
    ctx.shadowBlur = 10;
    ctx.fillStyle = pal.food;
    ctx.beginPath();
    ctx.arc((f.x - vx + 0.5) * cellSize, (f.y - vy + 0.5) * cellSize, rad, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Worm
  for (let i = game.worm.length - 1; i >= 0; i--) {
    const seg = game.worm[i];
    const isHead = i === 0;
    const pad = isHead ? 1.5 : 2.5;
    ctx.save();
    if (isHead) {
      ctx.shadowColor = pal.head;
      ctx.shadowBlur = 12;
      ctx.fillStyle = pal.head;
    } else {
      ctx.globalAlpha = Math.max(0.45, 1 - (i / (game.worm.length + 6)));
      ctx.fillStyle = pal.body;
    }
    ctx.beginPath();
    ctx.roundRect((seg.x - vx) * cellSize + pad, (seg.y - vy) * cellSize + pad, cellSize - pad * 2, cellSize - pad * 2, isHead ? 7 : 5);
    ctx.fill();
    ctx.restore();

    // Eyes on head
    if (isHead) {
      ctx.fillStyle = "#0f172a";
      const cx = (seg.x - vx + 0.5) * cellSize, cy = (seg.y - vy + 0.5) * cellSize;
      const d = DIRS[game.dirIdx];
      const px = -d.y * (cellSize * 0.18), py = d.x * (cellSize * 0.18);
      const fx = d.x * (cellSize * 0.16), fy = d.y * (cellSize * 0.16);
      ctx.beginPath(); ctx.arc(cx + fx + px, cy + fy + py, 2.3, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(cx + fx - px, cy + fy - py, 2.3, 0, Math.PI * 2); ctx.fill();
    }
  }

  // Particles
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

// ---- LLM speed governor (worm#72) -----------------------------------------
const LLM_MIN_INTERVAL_MS = 40;
const LLM_SAFETY_SLOW = 1.5;
/**
 * @param {number} baseMs cadence for the current speed setting
 * @param {{ speedMul: number } | null} drive LLM drive (null = off)
 * @param {boolean} lethalAhead is the cell straight ahead lethal?
 */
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
  // LLM mode: inference load drives step rate (more workers = faster worm),
  // bounded by the worm#72 governor (floor + safety slow near lethal matter).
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

// Boot schedule: the arena's neutral Forager + a fixed-seed dream timeline.
// setSandbox rebuilds both when the player switches worlds or reseeds.
newWorldSchedule();

export {
  game, gameLoop, resetGame, resizeCanvas, spawnRocks, syncFoodCount, stepGame, setSandbox,
  reseedWorld,
  refreshArch, forceDream, clearDream, setDreamsEnabled, resetDreams, setSpecies, cycleSpecies, resetEco, setEcoEnabled, setResidentsEnabled, setPhaseThrough, llmStepInterval, gpuPacerDebug,
  // worm#108: World Director control seams (main.js debug hooks + headless
  // probes): force one proposal, reset the clock, toggle the lane.
  forceDirector, resetDirector, setDirectorEnabled,
  // worm#64: sim primitives + the v2 sensor vector, exported for the
  computeSensors, isLethal, isDanger, isPhaseable, nextPos, hitsBody, nearestFood, blockedAhead, openArea, FLOOD_CAP,
  newWorldSchedule,
};
