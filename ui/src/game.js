// Live worm game engine: state, ticks, spawning, wrap logic.
//
// worm#68 (rewindable world chronicle): the world transition lives in sim.js —
// a pure, deterministic, SEEDED module that is the single source of truth for
// how one tick advances. This module keeps orchestration only: the AI pilot,
// the stuck guard, the World Scribe emitters, LLM chaos, DOM and the renderer.
// Every tick records its chosen heading into a per-run replay log (replay.js),
// so the Timeline Scrubber can rewind to any Tick N and reproduce it exactly.
//
// The two logs are deliberately separate:
//   * game.chron — World Scribe (worm#66): a PERSISTENT, wall-clock-stamped
//     architectural memory (crash ruins, high-score boulevards, surges) that
//     survives across runs and decorates sandbox terrain. GitOps history
//     (worm#109) rides the same log but renders read-only in the Living World
//     Feed — never map geometry.
//   * game.replay — worm#68: a PER-RUN, tick-indexed input record (headings +
//     beats) that exists purely so sim.replayTo can reproduce a run.
import { COLS, ROWS, DIRS, THEME_PALETTES, THEME_REGISTRY, SPEED_MS, FOOD_COUNT, WEATHER_REGISTRY, ENDLESS_MAX_LENGTH, sandboxSkin, DREAM_MOODS, resolveThemeWeather } from './data.js';
import { storageKey } from './preview-base.js';
import { cellSolid, cellBlocked, propAt, SAFE_RADIUS, bandAt, BAND } from './sandbox.js';
import { resolveArchitecture } from './architecture.js';
import { createChronicle, makeEvent, appendTrailSample, interpolateTrail, crashIntensity, crashRadius, TRAIL_PATH_CAP } from './chronicle.js';
import { createWorldLedger, makeMutation, nearestStructureSlot } from './world-ledger.js';
import { createWeatherCoatDriver } from './weather-coats.js';
import { createWormScrapeDriver } from './worm-scrapes.js';
import { createWorldDirector } from './world-director.js';
import { syncWeatherHud } from './weather-hud.js';
import { GITOPS_CHRONICLE } from './chronicle-gitops.js';
import { runPilotStep, runClassicPilotStep } from './pilot.js';
import { createStuckGuard } from './stuck-guard.js';
import { sfx } from './audio.js';
import { rendererMode, voxel3D } from './renderer.js';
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
// helpers run during its init. Species, dreams, and sandbox NPC ecosystem are
// independent toggles/picks so the main worm can run any species/brain
// regardless of whether dreams or NPCs are enabled.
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
  // usable in manual, AI-pilot and LLM-driven play alike. Lethal moves degrade
  // via the shared helper (phase own coil / slide / hold) instead of killing,
  // and growth is capped at ENDLESS_MAX_LENGTH (the LLM-mode overgrowth fix
  // caps there unconditionally, endless flag or not). Exposed as game config
  // + HUD toggle + ?endless=1. Toggling mid-run starts a fresh run: `endless`
  // is part of simConfigKey (worm#68 replay-exactness).
  endless: false,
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
  allowIo: true,
  lastTick: 0,
  rafId: null,
  // LLM drive (set by llm-source.js when the LLM toggle is on): frozen = no
  // inference work in flight, speedMul divides the step interval, chaos =
  // per-step probability of an erratic 90° turn (safety-gated since worm#72:
  // applied only when its target cell is non-lethal), hunger = per-step
  // probability of a fruit-seeking bias turn (busy/overload tiers — panic
  // reads as hunger, never as suicide).
  llmDrive: /** @type {{ frozen: boolean, speedMul: number, chaos: number, hunger: number } | null} */ (null),
  // LLM drive telemetry (worm#72), per run: chaosTurns = safety-gated erratic
  // turns applied; chaosRefused = rolled chaos turns whose target cell was
  // LETHAL — the gate caught them and never applied them (the #72 probe
  // counter: chaos turns into lethal cells = 0 by construction); seekTurns =
  // hunger-biased fruit-seeking turns applied; phases/holds = fix-direction-5
  // collision degradations (phased through own coil / held a boxed tick —
  // both are the LLM drive refusing to game-over). Reset by resetGame().
  llmDriveStats: { chaosTurns: 0, chaosRefused: 0, seekTurns: 0, phases: 0, holds: 0 },
  // Stuck guard (worm#45): anti-wedge detector/escape for AI-driven runs.
  // Recreated per run in resetGame(); owns the stuck-episode training corpus.
  stuck: /** @type {ReturnType<typeof createStuckGuard> | null} */ (null),
  // Benchmark seam (worm#64): the headless harvest harness swaps in a
  // full-replacement policy ({ sensors: () => number[], act: (s) => {action,
  // probs} }) to measure the pre-#64 v1 baseline against the retrained
  // autopilot on the same seeded worlds. Null in production — the built-in
  // computeSensors → species warp → runPilotStep → shapeAction path is the
  // only driver. The override bypasses species warp/action shaping so the
  // baseline replays the pre-#64/pre-#67 stack verbatim.
  pilotOverride: /** @type {{ sensors: () => number[], act: (s: number[]) => { action: number, probs: number[] } } | null} */ (null),
  // The World Scribe (worm#66): persistent ChronicleEvent log — play history
  // (crash sites, high-score trails, stuck escapes, LLM surges) plus the
  // committed GitOps seed (HEAD-branch PR + commit feed entries baked at CI
  // build time; worm#109 renders them read-only, never as map geometry).
  // Terrain reads (sandbox.js) layer its deterministic overlays on the world.
  chron: createChronicle({ seedEvents: GITOPS_CHRONICLE }),
  // World Mutation Ledger (worm#106): slot-based world mutations replacing the
  // retired destructive voxel overlays. Bounded, localStorage-persisted,
  // deterministic: world state = f(seed, themeSpec, ledger). Sandbox terrain
  // reads (sandbox.js) + the renderer resolve it per cell.
  ledger: createWorldLedger(),
  // Weather lane driver (worm#107): sustained weather writes bounded COAT
  // marks (and rare storm DAMAGE) into the ledger above; CLEAR weather decays
  // them back to clean ground. Initialized right after the object (it needs
  // the ledger reference); see the init line below.
  weatherCoats: /** @type {any} */ (null),
  // Worm contact lane (worm#204): while the main worm's head moves through a
  // structure's footprint, a seeded, bounded, cooldown-gated draw chips the
  // slot with a ledger DAMAGE — the worm occasionally physically interacts
  // with the buildings it phases through. Initialized right after the object
  // (it needs the ledger reference); see the init line below.
  wormScrapes: /** @type {any} */ (null),
  // High-score boulevard trail: head samples every TRAIL_SAMPLE_STRIDE steps
  // (bounded), baked into the HIGH_SCORE event when a new best run ends.
  trail: /** @type {{x:number, y:number}[]} */ ([]),
  trailStep: 0,
  // Best score when the current run started — a run only inscribes a
  // boulevard when it beats it (new personal best, not mere participation).
  bestAtRunStart: 0,

  // Species, sandbox NPC ecosystem, and dream events (decoupled):
  // - species: the main worm's active personality/brain (independent of
  //   ecoEnabled and dreamsEnabled so any brain can be tested in any mode).
  // - eco / ecoEnabled: sandbox NPC worm population.
  // - dreamScheduler / dream / dreamsEnabled: world-level dream sweeps.
  species: "FORAGER",
  eco: /** @type {ReturnType<typeof createEcosystem> | null} */ (null),
  // Named NPC Residents (worm#110): a small cast of persistent, NAMED central
  // NPCs (HERO / VILLAIN / KEEPER + the universal ANOMALY easter-egg class)
  // that coexist with the eco worms and live out visible routines. Gated by
  // its OWN toggle residentsEnabled (worm#198, default OFF — the cast reads
  // as incomplete floating voxel boxes until reworked): the lane is live only
  // when sandbox && residentsEnabled. Cast is deterministic per (seed,
  // theme), created by spawnSandboxNpcs(), stepped beside stepEcosystem in
  // stepGame. Milestones ride the chronicle as RESIDENT_MILESTONE events →
  // the Living World Feed (#109).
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
  // worlds stay fluid while occasionally scraping/damaging structures; OFF
  // makes the worm steer around solid buildings and only punch through if
  // boxed in (never gets permanently stuck or instant-dies).
  phaseThrough: loadPhasePref(),
  speciesOverride: loadSpeciesPref(),
  // World Director (worm#108): the autonomous world-evolution clock — built
  // below against the persistent ledger + chronicle (same pattern as
  // weatherCoats). directorEnabled is the toggle; directorSpeed is the
  // fast-forward multiplier on the director's tick clock (dtTicks per step).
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
  // LIVE reference to game.chron, so a scrubbed sandbox world renders the same
  // decorated cells the live world did. _replayCfg is its sim-affecting key:
  // when the key changes, a fresh run starts so replay stays exact.
  _replayCfg: "",
  _runConfig: /** @type {any} */ (null),
};

// Weather lane driver (worm#107): built once against the persistent ledger —
// it owns only derived state (slot tracker + damage cooldowns); every mark is
// a normal ledger mutation. Sandbox-only in practice: the ledger targets
// streamed architecture slots (same gate as the death mutations below).
game.weatherCoats = createWeatherCoatDriver({ ledger: game.ledger });

// Worm contact lane (worm#204): built once against the persistent ledger —
// it owns only derived state (per-slot scrape cooldowns); every mark is a
// normal ledger DAMAGE mutation. Sandbox-only in practice: the ledger targets
// streamed architecture slots (same gate as the weather coats above). DAMAGE
// never changes terrain solidity, so sensors/collision/replay are untouched;
// the World Director's REPAIR lane heals what the worm chips.
game.wormScrapes = createWormScrapeDriver({ ledger: game.ledger });

// World Director (worm#108): the autonomous evolution clock — constructs,
// repairs, weather fronts, district maturation, with no player-death trigger.
// Same lane discipline as the coats: every world change is a ledger mutation
// or a weather front, never raw voxels. The module resyncs on world reseed;
// game.js owns the weather seam (applyDirectorFront / resolveDirectorFront).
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
// sim.js is the single source of truth for the world transition. These helpers
// build the governing config from live game state and expose the few sim entry
// points the orchestration (and main.js) still call by their historical names.
//
// `chron` rides along so SIM SENSORS are chronicle-aware (the AI sees World
// Scribe ruins as solid, worm#66). Food placement deliberately stays
// on BASE terrain inside sim.js, which is what makes a replay reproduce Tick N
// exactly even as the persistent chronicle keeps growing underneath the run.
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
    // content. NOT part of simConfigKey — the sandbox is 100% phase-through
    // (solidity feeds sensors only, never collision), so a mid-run spec swap
    // can't trap the worm and a spectator theme-hop keeps its simulation.
    arch: game.arch,
    // World Mutation Ledger (worm#106): live reference, same treatment as
    // chron — sensors and food placement see the ledger-built terrain the
    // renderer streams. NOT part of simConfigKey (same phase-through reasoning).
    ledger: game.ledger,
  };
}

// The sim-affecting subset of the config. theme / weather / speed / fruit
// shapes are presentation: changing them must NOT reset the run, otherwise a
// spectator world-hop would interrupt the living simulation (worm#68) and wipe
// the replay log. A change to any key here starts a fresh run in stepGame.
function simConfigKey(c) {
  return [c.seed, c.sandbox, c.walls, c.obstacles, c.food, c.aiMode, c.endless].join("|");
}

function isOccupied(x, y) {
  return game.worm.some(s => s.x === x && s.y === y)
    || game.rocks.some(r => r.x === x && r.y === y)
    || game.foods.some(f => f.x === x && f.y === y);
}

// Phaseable matter: the sandbox cellBlocked zone (solid district blocks plus
// cell-occupying pylons/slabs). Always false in the arena (no phase terrain).
// Chronicle-aware (worm#66): overlay mutations are terrain — boulevards leave
// the phaseable/blocking set (worm#106: the destructive overlays are retired).
// District-aware (worm#61): the Obstacles preset is part of the world read,
// so phasing sees exactly the structures the renderer draws.
// Architecture-aware (worm#83): generated spec structures are terrain too —
// food placement phases exactly what the renderer streams.
// Ledger-aware (worm#106): ledger-built structures are terrain like any block.
// Sensor contract v2 (worm#64): computeSensors reads this for its phase S/L/R
// channel; movement phases straight through, so it is never lethal.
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

function pickFruitShape() {
  const pool = (THEME_REGISTRY[game.env.theme] || THEME_REGISTRY.CYBER).fruits || ["apple"];
  return pool[Math.floor(Math.random() * pool.length)];
}

function syncFoodCount() {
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
// Every milestone appends a typed ChronicleEvent; sandbox.js terrain reads
// layer the events' deterministic overlays on the world (crash ruins solid,
// boulevards open). Emitters run inside the game loop and
// must never throw — makeEvent/append return null on anything invalid.

// STUCK_ESCAPE: fired by the stuck guard when an episode closes (after the
// guard's state is fully reset). Only successful breakouts become architecture
// — wedges that ended in death/reset are memorialized by the CRASH_SITE at
// the death cell instead.
function recordStuckEscape(ep) {
  if (!ep || !ep.endHead) return;
  const broke = ep.resolution === "escaped" || (ep.resolution === "ate" && ep.escaped);
  if (!broke) return;
  game.chron.append(makeEvent("STUCK_ESCAPE", ep.endHead.x, ep.endHead.y,
    { ticks: ep.ticks, trigger: ep.trigger, resolution: ep.resolution },
    { seed: ep.seed === undefined ? null : ep.seed }));
}

// End-of-run milestones: the crash site (every run ends somewhere; "epic"
// scales with score + body length) and — when the run beat the previous best
// — the high-score boulevard inscribing the sampled trail. `deathPos` is the
// cell the worm died ON. Score/length are passed in (not read off `game`)
// because sim.stepWorld resets the field on AI auto-respawn before returning;
// stepGame captures them immediately before the step.
//
// World Mutation Ledger (worm#106): death no longer stamps a voxel ruin pile
// onto the landscape. Instead the nearest LIVE architecture slot takes a typed
// mutation: an intact structure takes DAMAGE, an already-damaged one (or an
// epic crash, intensity ≥ 0.75) takes COLLAPSE. No structure in range ⇒ no
// mutation — the landscape stays clean. Sandbox only (the ledger targets
// architecture slots); makeMutation/append/nearestStructureSlot are fail-soft
// by contract, so this emitter can never throw into the game loop.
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
  // Stuck guard (worm#45): fold any open stuck episode into the corpus, then
  // start the new run with a fresh detector. World tag marks the lane —
  // infinite sandbox world vs bounded arena — and the sandbox seed rides
  // along so corpus episodes stay reproducible. onEpisodeClose (worm#66)
  // records successful breakouts as STUCK_ESCAPE chronicle milestones.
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
// The world schedule — resident species, NPC population, dream timeline — is
// created per world: at module load and whenever setSandbox switches worlds
// or reseeds. Death respawns (resetGame) deliberately keep it: the ecosystem
// and the dream timeline outlive a single run, so a sweep in flight resolves
// cleanly instead of being orphaned by a respawn.

// (Re)create the sandbox NPC lane: the generic eco worms AND the named
// Resident cast (worm#110). The two lanes have INDEPENDENT gates since
// worm#198: eco rides ecoEnabled (default OFF), residents ride
// residentsEnabled (default OFF) — residents coexist alongside the
// ecosystem worms, never replace them, and no longer ride the eco lane.
// Returns the arrival milestones of the fresh Resident cast (empty when the
// lane is off); the caller appends them ONCE per world creation, so theme
// re-skins (which re-cast inside stepResidents) never spam the feed.
function spawnSandboxNpcs() {
  const focus = game.worm[0] || { x: 0, y: 0 };
  game.eco = game.sandbox && game.ecoEnabled
    ? createEcosystem({ seed: game.seed, focus })
    : null;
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
  // it) — emit through the debug-hook channel when present. Observability
  // only: reactive.react() skips dream-sourced events entirely, so the bus
  // log grows without the reaction layer fighting the sweep's morph.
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
// LLM-frozen returns above), so a sweep never resolves while the sim is
// stopped. Resolve runs BEFORE fire in the same tick — the timeline can do
// both, and applying the new sweep first would overwrite the baseline the
// old one restores.
function tickDreams() {
  // #200 no-leak contract: the persisted toggle is the single source of
  // truth. Anything that outlived the toggle — an orphaned sweep object, a
  // scheduler dropped behind the flag's back — is cleaned here, so the off
  // state can never activate, hold, or re-fire a sweep.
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
// A WEATHER_FRONT morphs env.weather — the renderer re-applies weather per
// frame, so particles/fog/lighting follow automatically; the HUD pill, the
// weather-menu selection and the toast are synced here (worm#201: every
// weather writer funnels through syncWeatherHud so the menu never drifts
// from the active state). Spatial proposals (CONSTRUCT/REPAIR/MATURATION)
// announce themselves with a toast and a 3D particle/ripple burst right at the
// affected slot so the player actually sees the world evolve.

// worm#125 (A6): push a live event to the camera's event-motivated follow
// queue (renderer-owned; push-only — no polling, no new sim timers). The
// renderer stamps world identity and validates the event; outside 3D mode or
// before renderer init this is a no-op. Never the reverse: nothing here
// creates or moves a resident or a storm to get footage.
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
  // expired-while-away transition — it owns the world boundary, so the
  // baseline is restored unconditionally (whatever the away ledger was
  // showing must not stick). Every other resolution — natural expiry, or a
  // leaving ledger's front dropped off a memoryless world — keeps the match
  // guard so a manual player pick is never clobbered.
  if (!r.resync && game.env.weather !== r.weather) return; // superseded — never clobber
  game.env.weather = r.baseline;
  syncWeatherHud(game.env.weather, game.env.theme); // worm#201: pill + menu
  showToast(`World Director — ${String(r.weather).toLowerCase()} front passes`);
}

// worm#217: returning to a ledger that still has its own live front
// re-applies that ledger's weather. Resolved through the current theme's
// gating first: a theme that doesn't support the remembered front shows its
// fallback WITHOUT cancelling the front — the same contract a theme hop
// applies (resolveThemeHopWeather).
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
 *  of the eco toggle: flipping either lane leaves the other untouched. */
function setResidentsEnabled(on) {
  const next = !!on;
  if (game.residentsEnabled === next) return { on: next };
  game.residentsEnabled = next;
  saveResidentsPref(next);
  if (next && game.sandbox) {
    const focus = game.worm[0] || { x: 0, y: 0 };
    game.residents = createResidents({
      seed: game.seed, themeId: game.env.theme, focus, ledger: game.ledger,
    });
    appendResidentMilestones(residentArrivals(game.residents));
  } else {
    game.residents = null;
  }
  return { on: next };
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
// presentation state. resolveDream() restores the captured baseline when a
// sweep is active; this ALSO clears a mood blend or audio rig left holding a
// dream id with no sweep to restore it (a morph orphaned by an external
// scheduler drop), so the off state is truly zero-presentation no matter how
// the timeline was stopped. Reads the renderer/audio seams defensively: null
// outside 3D mode, and both calls are no-ops when nothing dream-owned holds.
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
  game.arch = resolveArchitecture(game.env.theme, game.archOverride);
  return game.arch;
}

// Sandbox mode switch (HUD toggle / debug hook). Toggling resets the run:
// arena and sandbox are different worlds. The event bus stays the
// integration point — main.js emits on it; this module never imports it.
// Issue #63: every theme runs the sandbox with its own SANDBOX_SKINS skin —
// the old CYBER-only gate is gone, so setSandbox never refuses a theme.
function setSandbox(on, seed) {
  const want = !!on;
  let seedChanged = false;
  if (seed !== undefined && seed !== null && Number.isFinite(+seed)) {
    const next = (+seed) | 0;
    seedChanged = next !== game.seed;
    if (seedChanged) game.seed = next;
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
  return { on: game.sandbox, seed: game.seed, changed };
}

// ---- Collision / sensor helpers delegate to sim.js (worm#68) --------------
// The authoritative movement, collision (LETHAL vs PHASEABLE, worm#58), food
// and escape-scoring logic lives in sim.js so the live tick and any replay
// share ONE implementation. These thin wrappers keep the historical game.js
// call signatures the stuck guard and computeSensors use, building the config
// (chronicle-aware sensors) from live state on each call.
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
// The v1 8-dim vector conflated phaseable terrain with lethal danger (the
// pilot feared blocks it could phase through -> avoidance limit cycles) and
// spent a slot on the near-constant turbo flag. The trained autopilot
// (train/build_autopilot_brain.py; mirrored bit-identically by
// src/brains.rs::step behind /api/step and ui/src/pilot.js on the client)
// consumes:
//
//   [0..2]  dangerS/L/R   LETHAL only — isLethal: sandbox self-body, arena
//                         bounds+rocks+body. The only kill bits.
//   [3..5]  phaseS/L/R    phaseable terrain (sandbox cellBlocked zone:
//                         district blocks + pylons/slabs). Move-through —
//                         its own channel, never in danger. Arena: always 0.
//   [6..9]  fruit frame   fwd / left / right / behind (nearest fruit
//                         projected onto the local heading frame, as v1).
//   [10]    drought       min(1, ticksSinceFruit / fruitTicks) — loop /
//                         starvation pressure (the stuck guard's clock).
//   [11]    coil          openArea(head, heading) / FLOOD_CAP — body-coil
//                         clearance; 1 = wide open, low = coiling/pocket.
//
// The resident-species warp (ui/src/species.js, worm#67) reshapes the v2
// vector for non-neutral species BEFORE the net sees it; the stuck guard and
// the training corpus record the RAW v2 vector (species-independent).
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
// Arena mode returns (0,0) so every draw keeps absolute coordinates.
// Living World Feed (worm#109): a clicked spatial event briefly owns the
// viewport — game.focusView centers the sandbox window on the event cell
// until its TTL expires, then head-follow resumes.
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
    // bursts/sfx (all above), but the tail pops anyway — no growth. Applies
    // to endless play (any mode) and UNCONDITIONALLY under LLM drive — the
    // overgrowth fix for undying LLM worms. moveHead only runs on the
    // degrade path (llmDrive || endless), so the gate is belt-and-braces.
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
// Shared lethal-collision degradation. Under LLM drive — and under the endless
// flag in ANY mode (worm#99: manual endless play reuses this helper instead of
// killWorm) — a lethal collision degrades gracefully instead of a game-over.
// Measured residual (headless probe): the stateless pilot cannot out-steer its
// own growing coil at LLM tick rates — body self-traps dominate the deaths
// that survive chaos gating — so the drive is BOUNDED instead:
//  - own body  -> phase through the coil (transient overlap; the tail keeps
//    popping — the worm slides across its own tail);
//  - rock / SOLID bounds -> slide along: perpendicular first, then retreat,
//    when one is free; else hold this tick (no head-on into stone, no
//    wall-clip);
//  - fully boxed against stone -> the boulder yields (phase): a held tick
//    never pops the tail, so a hold would seal the coil tighter every tick.
// Movement/sandbox semantics: terrain is phase-THROUGH — only LETHAL matter
// (sandbox: self-body; arena: bounds/rocks/body — see isLethal) reaches here.
// Non-endless manual play keeps the full death semantics via sim.stepWorld.
// Telemetry (phases/holds) stays LLM-only: endless manual runs never touch
// llmDriveStats, so the worm#72 counters keep their meaning.
// Returns true when the head actually moved this tick (the worm#204 contact
// lane keys off it: a held/boxed worm never grinds a building).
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
  if (game.paused || game.gameOver) return;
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
  // bounded COAT marks (puddles, snow, petals, ash, scorch) — and rare peak
  // storm DAMAGE — to the World Mutation Ledger around the live focus; CLEAR
  // weather decays coatings back to clean ground. Theme-weather resolution
  // happens inside the driver (weatherSupport / weatherHint). Sandbox-only,
  // like the death mutations: the ledger targets streamed architecture slots.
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
  // world — constructs, repairs, weather fronts, district maturation — with
  // no death trigger and no player input. Sandbox-only, like the lanes above.
  // The module owns determinism (seeded stream + tick clock, dtTicks scaled
  // by directorSpeed); game.js owns the weather seam: a fired front morphs
  // env.weather (the renderer re-applies weather per frame), an expired one
  // restores its baseline through the match guard below.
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
      // harness's legacy v1 replay or a test double. Bypasses the species
      // warp + action shaping so the baseline replays the pre-#64 stack
      // verbatim (game.pilotOverride docs on the game object).
      sensors = game.pilotOverride.sensors();
      const out = game.pilotOverride.act(sensors);
      probs = out.probs;
      action = out.action;
    } else {
      sensors = computeSensors();
      // Resident species warp (worm#67, bridges #8/#9): the species' sensor
      // gains reshape what the pilot sees, bounded action shaping picks the
      // move. The stuck guard still receives the RAW sensors (corpus stays
      // species-independent). Arena residents are the neutral Forager — its
      // zero warp/bias keeps the default mode byte-identical to the old path.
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
  // pilot's (or manual) direction. SAFETY-GATED (worm#72): the old comment
  // claimed "never a reversal, so it can't insta-kill" — but a 90° turn into
  // a wall, rock or body cell IS lethal, and at overload (chaos 0.35) ~1 in
  // 3 ticks turned at random until the worm random-walked into death. A
  // chaos turn is now applied only when its target cell is non-lethal
  // (isLethal is the exact movement predicate): rolled side lethal → try the
  // other side; both lethal → hold heading. Frantic ≠ suicidal.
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
  // bias — urgency reads as hunger, not panic ("Panic shouldn't mean the
  // worm can't get any fruits, it just just be more frantic to grab them").
  // AI runs only: manual steering stays the player's. With probability
  // `hunger`, take one 90° step toward the nearest fruit when it is
  // non-lethal and strictly cuts the Manhattan distance (greedy
  // target-steering, the PR #71 M2 pattern). Never a reversal, never into
  // lethal matter.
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
  // ring spot so there is always something reachable to chase. On the sim
  // path sim.stepWorld re-homes deterministically (seeded); this game.js
  // re-home serves the graceful-degradation paths (LLM drive / endless,
  // worm#99), which bypass sim.stepWorld entirely.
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
  // drought + coil-clearance channels and can break loops on its own, but
  // the guard remains the safety net for stateless wedges. Detect no-fruit /
  // no-displacement / state-recurrence wedges here (after the driver and
  // chaos have chosen, before movement), force an escape heading and hold it
  // until progress resumes. Since worm#58 the guard also steers: `blocked`
  // reports LETHAL matter only (phaseable terrain reads open — escapes punch
  // through it), `target` is the nearest fruit (held escapes re-steer at it
  // every tick) and `area` is the bounded self-body flood-fill score (coils
  // rank low). Every episode is captured into the training corpus — the v2
  // 12-dim vector computeSensors produces, species-independent (raw).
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
  // step. Tick N is reproduced by replaying these recorded headings through
  // the deterministic sim — no AI re-run, no re-rolled randomness. LLM-drive
  // runs are approximate under replay by nature (the drive is non-deterministic
  // and degrades collisions); the record still feeds the scrubber's chronicle.
  // Movement itself is owned by sim.stepWorld below (LETHAL-domain collision,
  // AI auto-respawn) — worm#64's sensors read the same isLethal predicate.
  game.replay.recordTick(game.dirIdx);

  // worm#204: did the head actually move this tick? Both movement paths
  // report it — the contact lane below keys off it (fail-closed).
  // Sandbox solid-building deflection (worm#204): when phaseThrough is OFF,
  // try steering around a solid building cell into a non-lethal, open
  // perpendicular cell (preferring the one closer to food). If boxed in on
  // both sides, fall back to punching through with a forced scrape so the
  // worm never gets permanently stuck in dense CYBER canyons.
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
    // Under LLM drive — and under the endless flag in ANY mode — the worm
    // cannot fail: a lethal collision degrades gracefully via the shared
    // helper (degradeLethalStep above: phase own coil / slide / hold) instead
    // of a game-over. killWorm is never reached, so endless runs emit no World
    // Scribe run-end events (acceptable: there are no runs to record).
    // Manual play (no LLM, no endless) keeps the full death semantics via
    // sim.stepWorld below, unchanged.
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
  // structure's footprint, the contact lane draws a seeded, bounded,
  // cooldown-gated chip — a ledger DAMAGE on the slot the worm is grazing,
  // the same mutation vocabulary as the death (#106) and weather (#107/#202)
  // lanes, so the renderer's damaged-state dimming and the Director's REPAIR
  // lane come for free. Sandbox-only, like the lanes above. DAMAGE never
  // changes terrain solidity (world-ledger.js floors at 1 tier / 60% height),
  // so sensors, collision and food placement — and therefore replay
  // determinism — read exactly the same world with or without chips.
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
  // field — their meals are competition and telemetry, not score. onEat
  // replaces the fruit so syncFoodCount keeps the field at its (dream-scaled)
  // target. Silent: background life never fires SFX.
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

  // Named NPC Residents (worm#110, sandbox only): the named cast lives out
  // its routines beside the eco worms — sheltering from storms, investigating
  // new construction, pilgrimage to landmarks. Not fruit-gated: residents are
  // home-anchored witnesses, not competitors. Milestones land in the chronicle
  // as RESIDENT_MILESTONE events → the Living World Feed (#109) renders them
  // with click-to-focus; log/lore only, residents never reshape terrain.
  if (game.sandbox && game.residents) {
    appendResidentMilestones(stepResidents(game.residents, {
      seed: game.seed,
      themeId: game.env.theme,
      weather: game.env.weather,
      arch: game.arch,
      ledger: game.ledger,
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
  // window (pure world function — no chunk cache needed for the 2D fallback).
  // The ledger is part of the world function (worm#106), so the fallback view
  // matches the sensor/renderer truth: ledger-built structures read solid,
  // boulevards read open. Chronicle voxel overlays are retired (worm#106).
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
    // of the same deterministic trail the 3D renderer instances. worm#106: the
    // destructive voxel overlay markers (ruins/obelisks/billboards/beacons/
    // reclaim patches) are retired; only the boulevard remains.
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
// The stateless 8-input pilot stays competent only down to a bounded tick
// rate. The old 28 ms floor let busy (52/2.2≈23.6) AND overload (52/3.2≈16.3)
// both clamp to ~36 ticks/s at TURBO — faster than the policy could decide
// under 18–35% chaos jitter ("the speed is to fast for the current algorithm
// to make decisions"). LLM_MIN_INTERVAL_MS holds the floor where the pilot
// still steers; LLM_SAFETY_SLOW eases the step when the cell ahead is
// lethal, so panic near a wall reads as caution, not a head-on. Pure +
// exported: unit-tested without the rAF loop (test/llm-drive.test.mjs).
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

let lastFrameTs = 0;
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
  const dt = Math.min(0.1, lastFrameTs ? (ts - lastFrameTs) / 1000 : 1 / 60);
  lastFrameTs = ts;
  if (rendererMode === "3d" && voxel3D) voxel3D.render(ts, dt);
  else drawGame(ts);
  game.rafId = requestAnimationFrame(gameLoop);
}

// Boot schedule: the arena's neutral Forager + a fixed-seed dream timeline.
// setSandbox rebuilds both when the player switches worlds or reseeds.
newWorldSchedule();

export {
  game, gameLoop, resetGame, resizeCanvas, spawnRocks, syncFoodCount, stepGame, setSandbox,
  refreshArch, forceDream, clearDream, setDreamsEnabled, resetDreams, setSpecies, cycleSpecies, resetEco, setEcoEnabled, setResidentsEnabled, setPhaseThrough, llmStepInterval,
  // worm#108: World Director control seams (main.js debug hooks + headless
  // probes): force one proposal, reset the clock, toggle the lane.
  forceDirector, resetDirector, setDirectorEnabled,
  // worm#64: sim primitives + the v2 sensor vector, exported for the
  // headless harvest/benchmark harness (train/harvest_corpus.mjs) and the
  // parity tests (ui/test/autopilot.test.mjs). Pure state reads — no side
  // effects beyond the game object they already close over.
  computeSensors, isLethal, isDanger, isPhaseable, nextPos, hitsBody, nearestFood, blockedAhead, openArea, FLOOD_CAP,
  newWorldSchedule,
};
