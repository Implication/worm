// Live worm game engine: state, ticks, spawning, wrap logic.
import { COLS, ROWS, DIRS, THEME_PALETTES, THEME_REGISTRY, SPEED_MS, FOOD_COUNT, SANDBOX_THEMES, WEATHER_REGISTRY } from './data.js';
import { cellSolid, cellBlocked, propAt, SAFE_RADIUS } from './sandbox.js';
import { createChronicle, makeEvent, appendTrailSample, interpolateTrail, crashIntensity, overlayOf, OV, TRAIL_PATH_CAP } from './chronicle.js';
import { GITOPS_CHRONICLE } from './chronicle-gitops.js';
import { runPilotStep } from './pilot.js';
import { createStuckGuard } from './stuck-guard.js';
import { sfx } from './audio.js';
import { rendererMode, voxel3D } from './renderer.js';
// Ecosystem & dream events (worm#67): species warps, the seeded dream
// timeline, and the sandbox NPC population.
import { SPECIES_BY_ID, SPECIES_IDS, residentSpeciesFor, warpSensors, shapeAction } from './species.js';
import { createDreamScheduler } from './dreams.js';
import { createEcosystem, stepEcosystem } from './ecosystem.js';
import { showToast } from './toast.js';

// Ecosystem pref keys (Dusk review on PR #75) — declared before the game
// object because loadEcoPref()/loadSpeciesPref() run during its init.
const ECO_PREF_KEY = "worm-ecosystem";
const SPECIES_PREF_KEY = "worm-species";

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
  seed: 1337,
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
  // The World Scribe (worm#66): persistent ChronicleEvent log — play history
  // (crash sites, high-score trails, stuck escapes, LLM surges) plus the
  // committed GitOps seed (merged-PR monuments baked at CI build time).
  // Terrain reads (sandbox.js) layer its deterministic overlays on the world.
  chron: createChronicle({ seedEvents: GITOPS_CHRONICLE }),
  // High-score boulevard trail: head samples every TRAIL_SAMPLE_STRIDE steps
  // (bounded), baked into the HIGH_SCORE event when a new best run ends.
  trail: /** @type {{x:number, y:number}[]} */ ([]),
  trailStep: 0,
  // Best score when the current run started — a run only inscribes a
  // boulevard when it beats it (new personal best, not mere participation).
  bestAtRunStart: 0,

  // Ecosystem & dream events (worm#67). species: the resident personality
  // warped onto the player's pilot (sandbox: seeded per world; arena: the
  // neutral Forager, so the default mode is unchanged). eco: the sandbox NPC
  // population. dreamScheduler: seeded world timeline. dream: the active
  // sweep's morph handle (captured baseline lives in .weather/.fruit).
  species: "FORAGER",
  eco: /** @type {ReturnType<typeof createEcosystem> | null} */ (null),
  dreamScheduler: /** @type {ReturnType<typeof createDreamScheduler> | null} */ (null),
  dream: /** @type {{ id: string, def: object, startedAt: number, endsAt: number, weather: string, fruit: object } | null} */ (null),
  speciesEaten: 0, // player meals under the resident species — #9 A/B telemetry
  // Master switch + user species pick (Dusk review): persisted prefs,
  // opt-out (default ON) — same pattern as the chronicle/clouds toggles.
  ecoEnabled: loadEcoPref(),
  speciesOverride: loadSpeciesPref(),
};

const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById("game-canvas"));
const ctx = canvas.getContext("2d");
let cellSize = 24;

function resizeCanvas() {
  if (rendererMode === "3d" && voxel3D) { voxel3D.resize(); return; }
  const wrap = document.getElementById("arena-wrap");
  const w = Math.max(280, wrap.clientWidth);
  cellSize = Math.floor(w / COLS);
  canvas.width = cellSize * COLS;
  canvas.height = cellSize * ROWS;
  drawGame();
}

function isOccupied(x, y) {
  return game.worm.some(s => s.x === x && s.y === y)
    || game.rocks.some(r => r.x === x && r.y === y)
    || game.foods.some(f => f.x === x && f.y === y);
}

// ---- Sandbox world helpers ------------------------------------------------
// The sandbox world is infinite and deterministic: terrain solidity is a pure
// function of (seed, x, y) (sandbox.js). The 8-sensor contract is unchanged —
// sensors call isDanger/nextPos like always, and those consult the pure world
// function, so chunk streaming (a renderer concern) is fully transparent here.

function sandboxFoodSpot(head) {
  for (let t = 0; t < 60; t++) {
    const ang = Math.random() * Math.PI * 2;
    const r = 3 + Math.random() * 9;
    const x = head.x + Math.round(Math.cos(ang) * r);
    const y = head.y + Math.round(Math.sin(ang) * r);
    // Never spawn food under phaseable matter — chronicle mutations count as
    // terrain (worm#66): ruins block food, boulevards open it up (isPhaseable
    // reads cellBlocked with the chronicle).
    if (isPhaseable({ x, y })) continue;
    if (isOccupied(x, y)) continue;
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
// boulevards open, obelisks monument). Emitters run inside the game loop and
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
// cell the worm died ON (sandbox phase-through kills on self-collision there).
function recordRunEnd(deathPos) {
  const head = deathPos || game.worm[0];
  if (!head) return;
  game.chron.append(makeEvent("CRASH_SITE", head.x, head.y,
    { intensity: crashIntensity(game.score, game.worm.length), score: game.score, length: game.worm.length },
    { seed: game.sandbox ? game.seed : null }));
  if (game.score > 0 && game.score > game.bestAtRunStart) {
    game.chron.append(makeEvent("HIGH_SCORE", head.x, head.y,
      { score: game.score, trail: interpolateTrail(game.trail, TRAIL_PATH_CAP) },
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
  if (game.sandbox) {
    // Infinite world: spawn at the origin (inside the deterministic safe
    // zone from sandbox.js) heading right.
    game.worm = [
      { x: 0, y: 0 },
      { x: -1, y: 0 },
      { x: -2, y: 0 },
      { x: -3, y: 0 },
    ];
  } else {
    game.worm = [
      { x: 10, y: 8 },
      { x: 9, y: 8 },
      { x: 8, y: 8 },
      { x: 7, y: 8 },
    ];
  }
  game.dirIdx = 0;
  game.pendingDir = null;
  game.score = 0;
  game.gameOver = false;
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
  document.getElementById("score-val").textContent = "0";
  document.getElementById("gameover-overlay").classList.add("hidden");
  spawnRocks();
  game.foods = [];
  syncFoodCount();
  if (voxel3D) voxel3D.snapSegments();
  if (rendererMode === "2d") drawGame();
}

// ---- Ecosystem & dream events (worm#67) ------------------------------------
// The world schedule — resident species, NPC population, dream timeline — is
// created per world: at module load and whenever setSandbox switches worlds
// or reseeds. Death respawns (resetGame) deliberately keep it: the ecosystem
// and the dream timeline outlive a single run, so a sweep in flight resolves
// cleanly instead of being orphaned by a respawn.

function newWorldSchedule() {
  applySpecies();
  game.eco = (game.sandbox && game.ecoEnabled)
    ? createEcosystem({ seed: game.seed, focus: game.worm[0] || { x: 0, y: 0 } })
    : null;
  // Arena worlds have no seed of their own — a fixed seed keeps the default
  // mode's timeline reproducible for probes.
  game.dreamScheduler = game.ecoEnabled
    ? createDreamScheduler({ seed: game.sandbox ? game.seed : 0 })
    : null;
  game.dream = null;
  game.speciesEaten = 0;
}

function dreamFruit() {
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
    const pill = document.getElementById("pill-weather");
    if (pill) pill.textContent = def.weather;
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
  const pill = document.getElementById("pill-weather");
  if (pill) pill.textContent = d.weather;
  if (rendererMode === "3d" && voxel3D) voxel3D.setMood(null);
  sfx.setDreamAudio(null); // rebuilds the theme rig from the CURRENT theme
  showToast(`${d.def.label} fades — the world settles back.`);
  emitDream("dream_resolved", d.def);
  syncFoodCount(); // fruit target returns to baseline (spawnMul back to 1)
}

// World-time dream clock: frozen with the world (the paused / game-over /
// LLM-frozen returns above), so a sweep never resolves while the sim is
// stopped. Resolve runs BEFORE fire in the same tick — the stall lane can do
// both, and applying the new sweep first would overwrite the baseline the
// old one restores.
function tickDreams() {
  const sched = game.dreamScheduler;
  if (!sched) return;
  const now = performance.now();
  const r = sched.tick(now);
  if (r.resolved) resolveDream();
  if (r.fired) applyDream(r.fired, now);
  // Reactive lane (#67): each new score band pulls the next sweep closer.
  sched.notifyScore(game.score, now);
}

// Probe/demo lane (main.js __dreamForce): fire a named sweep now.
function forceDream(id) {
  const sched = game.dreamScheduler;
  if (!sched) return { ok: false, reason: "no dream scheduler" };
  const r = sched.force(performance.now(), id);
  if (r.ok) applyDream(r.fired, performance.now(), true);
  return r;
}

// ---- Ecosystem controls (Dusk review on PR #75) --------------------------------
// Master toggle, species flip, reset. Pref pattern mirrors the chronicle/clouds
// toggles: persisted, opt-out (default ON), feature-detected + quota-guarded.

function loadEcoPref() {
  try { return localStorage.getItem(ECO_PREF_KEY) !== "0"; } catch { return true; }
}
function saveEcoPref(on) {
  try { localStorage.setItem(ECO_PREF_KEY, on ? "1" : "0"); } catch { /* private mode / quota */ }
}
function loadSpeciesPref() {
  try {
    const id = localStorage.getItem(SPECIES_PREF_KEY);
    return id && SPECIES_BY_ID[id] ? id : null;
  } catch { return null; }
}
function saveSpeciesPref(id) {
  try {
    if (id) localStorage.setItem(SPECIES_PREF_KEY, id);
    else localStorage.removeItem(SPECIES_PREF_KEY);
  } catch { /* private mode / quota */ }
}

/** The species this world runs as: user pick wins; eco off ⇒ identity Forager. */
function applySpecies() {
  game.species = game.ecoEnabled
    ? (game.speciesOverride || residentSpeciesFor(game.sandbox, game.seed))
    : "FORAGER";
}

/** Master switch (persisted). Off = vanilla pre-#67 world: identity Forager
 *  warp, no NPC population, no dream sweeps — an active dream resolves to its
 *  captured baseline first. On rebuilds the world schedule (seeded resident,
 *  NPC population, dream timeline). */
function setEcoEnabled(on) {
  const next = !!on;
  if (game.ecoEnabled === next) return { on: next };
  game.ecoEnabled = next;
  saveEcoPref(next);
  if (next) {
    newWorldSchedule();
  } else {
    resolveDream(); // restore weather/mood/audio baseline if a sweep is active
    game.species = "FORAGER";
    game.eco = null;
    game.dreamScheduler = null;
    game.dream = null;
  }
  return { on: next };
}

/** Flip the resident species ("flip between the different worms"). The warp
 *  pipeline reads game.species every pilot step, so the new personality
 *  applies from the next tick — no respawn needed. The pick persists. */
function cycleSpecies(dir = 1) {
  if (!game.ecoEnabled) return { ok: false, reason: "ecosystem is off" };
  const ids = SPECIES_IDS;
  const cur = game.speciesOverride || game.species;
  const i = Math.max(0, ids.indexOf(cur));
  const next = ids[(i + (dir < 0 ? -1 : 1) + ids.length) % ids.length];
  game.speciesOverride = next;
  saveSpeciesPref(next);
  applySpecies();
  const sp = SPECIES_BY_ID[next];
  return { ok: true, species: next, label: sp.label, blurb: sp.blurb };
}

/** Reset ecosystem state: resolve any active dream, respawn the NPC
 *  population, restart the dream timeline, zero the meal counters. The user's
 *  species pick survives (a preference, not stuck state). */
function resetEco() {
  resolveDream();
  newWorldSchedule(); // respects speciesOverride; eco off stays vanilla
  return { on: game.ecoEnabled, species: game.species, npcs: game.eco ? game.eco.worms.length : 0 };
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

// Sandbox mode switch (HUD toggle / debug hook). Toggling resets the run:
// arena and sandbox are different worlds. The event bus stays the
// integration point — main.js emits on it; this module never imports it.
function setSandbox(on, seed) {
  const want = !!on;
  if (want && !SANDBOX_THEMES.includes(game.env.theme)) {
    // CYBER-only gate (phase 1): the infinite world breaks other themes'
    // origin-locked decor/rigs. Refuse to enable; the arena stays untouched.
    return { on: false, seed: game.seed, changed: false, blocked: true };
  }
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

function nextPos(head, dIdx) {
  let nx = head.x + DIRS[dIdx].x;
  let ny = head.y + DIRS[dIdx].y;
  if (game.sandbox) return { x: nx, y: ny }; // infinite world: no wrap, no bounds
  if (game.env.walls === "WRAP") {
    nx = (nx + COLS) % COLS;
    ny = (ny + ROWS) % ROWS;
  }
  return { x: nx, y: ny };
}

function hitsBody(x, y) {
  // Ignore tail tip since it moves away unless growing
  for (let i = 0; i < game.worm.length - 1; i++) {
    if (game.worm[i].x === x && game.worm[i].y === y) return true;
  }
  return false;
}

// ---- LETHAL vs PHASEABLE matter (worm#58) --------------------------------
// Two domains, deliberately separate (issue #58's sensor/phase split-brain):
//
// LETHAL — kills on contact, and is the ONLY thing the escape probe reports:
//   sandbox: self-body only (terrain is phase-through);
//   arena:   bounds walls, rocks, self-body.
// PHASEABLE — the sandbox cellBlocked zone (district blocks, neon pylons,
//   low slabs). Movement phases straight through it and sensors keep reading
//   it as danger on purpose (the pilot's avoidance reflexes are intentional —
//   issue #58 red herring: do NOT add hard terrain collision), but escapes
//   must be free to steer THROUGH it toward fruit.
//
// isDanger is the SENSOR domain (lethal + phaseable); isLethal is the
// COLLISION/ESCAPE domain (lethal only). Movement and the stuck guard use
// isLethal; computeSensors keeps isDanger unchanged.
function isLethal(pos) {
  if (!game.sandbox) {
    if (pos.x < 0 || pos.x >= COLS || pos.y < 0 || pos.y >= ROWS) return true;
    if (game.rocks.some(r => r.x === pos.x && r.y === pos.y)) return true;
  }
  return hitsBody(pos.x, pos.y);
}

// Phaseable matter: the sandbox cellBlocked zone (solid district blocks plus
// cell-occupying pylons/slabs). Always false in the arena (no phase terrain).
// Chronicle-aware (worm#66): overlay mutations are terrain — ruins join the
// phaseable/blocking set, boulevards and reclaim patches leave it.
function isPhaseable(pos) {
  return game.sandbox && cellBlocked(game.seed, pos.x, pos.y, game.chron);
}

function isDanger(pos) {
  if (game.sandbox) {
    // Infinite world: no bounds, no wrap, no arena rocks. Terrain solidity
    // comes from the pure world function (chronicle mutations included,
    // worm#66), so sensor reads are correct even for cells whose chunk was
    // never streamed in (or was evicted).
    // SENSOR domain (worm#58): phaseable terrain reads as danger HERE on
    // purpose — the pilot's avoidance reflexes fight phase-through reality
    // and that friction is exactly what the stuck guard exists to catch.
    // Movement and escape headings use isLethal, never this.
    if (cellSolid(game.seed, pos.x, pos.y, game.chron)) return true;
  } else {
    if (pos.x < 0 || pos.x >= COLS || pos.y < 0 || pos.y >= ROWS) return true;
    if (game.rocks.some(r => r.x === pos.x && r.y === pos.y)) return true;
  }
  return hitsBody(pos.x, pos.y);
}

// Lethal-only probe for the stuck guard (worm#45, phase-aware since worm#58):
// is the cell `steps` ahead of `head` in direction `dIdx` LETHAL (bounds/
// rocks/body)? Reuses nextPos so WRAP/SOLID coordinate rules stay defined in
// exactly one place. Phaseable matter is deliberately NOT reported: movement
// phases through it, so escape headings stay free to punch straight through
// phase-zone blocks toward the fruit — the old isDanger-reading probe treated
// them as hard walls and made the guard circle terrain it could move through.
function blockedAhead(head, dIdx, steps) {
  let p = head;
  for (let i = 0; i < steps; i++) p = nextPos(p, dIdx);
  return isLethal(p);
}

// Bounded self-body flood-fill (worm#58): how much NON-LETHAL space is
// reachable from the cell ahead of `head` in direction `dIdx`? BFS over
// lethal-free cells (phaseable terrain included — the worm moves through it),
// capped at FLOOD_CAP cells so the score stays cheap during escapes. A
// heading that coils into the worm's own body (or a pocket) reaches far less
// area; the guard uses the score only to break fruit-alignment ties (its
// FRUIT_WEIGHT dominates any capped area value).
const FLOOD_CAP = 48;
function openArea(head, dIdx) {
  const start = nextPos(head, dIdx);
  if (isLethal(start)) return 0;
  const seen = new Set([`${start.x},${start.y}`]);
  const queue = [start];
  let reached = 0;
  while (queue.length > 0 && reached < FLOOD_CAP) {
    const p = queue.shift();
    reached++;
    for (let d = 0; d < 4; d++) {
      const np = nextPos(p, d);
      const k = `${np.x},${np.y}`;
      if (seen.has(k) || isLethal(np)) continue;
      seen.add(k);
      queue.push(np);
    }
  }
  return reached;
}

// Nearest fruit to `head` (Manhattan), or null when the field is empty. Feeds
// the stuck guard's phase-aware escape steering (worm#58) and the sensors.
function nearestFood(head) {
  let best = null;
  let bestDist = 1e9;
  for (const f of game.foods) {
    const d = Math.abs(f.x - head.x) + Math.abs(f.y - head.y);
    if (d < bestDist) { bestDist = d; best = { x: f.x, y: f.y }; }
  }
  return best;
}

function computeSensors() {
  const head = game.worm[0];
  const dS = game.dirIdx;
  const dL = (game.dirIdx + 3) % 4;
  const dR = (game.dirIdx + 1) % 4;

  const dangerS = isDanger(nextPos(head, dS)) ? 1 : 0;
  const dangerL = isDanger(nextPos(head, dL)) ? 1 : 0;
  const dangerR = isDanger(nextPos(head, dR)) ? 1 : 0;

  // Nearest food
  const target = nearestFood(head) || { x: 10, y: 8 };
  const dx = target.x - head.x;
  const dy = target.y - head.y;
  // Project onto local heading frame (forward dot, right dot)
  const fwd = dx * DIRS[dS].x + dy * DIRS[dS].y;
  const right = dx * DIRS[dR].x + dy * DIRS[dR].y;

  return [
    dangerS, dangerL, dangerR,
    fwd > 0 ? 1 : 0,
    right < 0 ? 1 : 0,
    right > 0 ? 1 : 0,
    (fwd < 0 && right === 0) ? 1 : 0,
    game.env.speed === "TURBO" ? 1.0 : 0.0
  ];
}

// Sandbox 2D fallback viewport: head-centered window over the infinite grid.
// Arena mode returns (0,0) so every draw keeps absolute coordinates.
function viewOffset() {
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
    syncFoodCount();
  } else {
    game.worm.pop();
  }
  // World Scribe (worm#66): sample the run trail (bounded: stride + cap) for
  // the high-score boulevard; recordRunEnd bakes it into the event at death.
  game.trailStep++;
  appendTrailSample(game.trail, game.worm[0], game.trailStep);
}

function stepGame() {
  if (game.paused || game.gameOver) return;
  // LLM mode: no inference work in flight → the worm stops (Dusk's spec).
  if (game.llmDrive && game.llmDrive.frozen) return;
  // Dream clock (worm#67): world-time — frozen with the world above, so a
  // sweep never fires or resolves while the sim is stopped.
  tickDreams();

  let sensors = null; // kept for the stuck-guard corpus (worm#45)
  if (game.aiMode) {
    sensors = computeSensors();
    // Resident species warp (worm#67, bridges #8/#9): the species' sensor
    // gains reshape what the pilot sees, bounded action shaping picks the
    // move. The stuck guard still receives the RAW sensors (corpus stays
    // species-independent). Arena residents are the neutral Forager — its
    // zero warp/bias keeps the default mode byte-identical to the old path.
    const sp = SPECIES_BY_ID[game.species] || SPECIES_BY_ID.FORAGER;
    const { probs } = runPilotStep(warpSensors(sp, sensors));
    const action = shapeAction(sp, probs);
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
  // ring spot so there is always something reachable to chase.
  if (game.sandbox && game.worm.length) {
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

  // Stuck guard (worm#45), AI runs only: the pilot is stateless over the
  // 8-sensor contract and cannot see "I am going in circles" — with sandbox
  // phase-through terrain its danger-avoidance fights reality and the worm
  // wedges into oscillation. Detect no-fruit / no-displacement / state-
  // recurrence wedges here (after the driver and chaos have chosen, before
  // movement), force an escape heading and hold it until progress resumes.
  // Since worm#58 the guard also steers: `blocked` reports LETHAL matter
  // only (phaseable terrain reads open — escapes punch through it), `target`
  // is the nearest fruit (held escapes re-steer at it every tick) and `area`
  // is the bounded self-body flood-fill score (coils rank low). Every episode
  // is captured into the training corpus.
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

  // Movement. Sandbox: terrain is phase-THROUGH — the worm glides straight
  // over solid cells and the renderer sells it with a themed glitch-hologram
  // phase effect (SANDBOX_SKINS.phase); only LETHAL matter kills (sandbox:
  // self-body; arena: bounds/rocks/body — see isLethal), classic-snake style.
  // Sensors (isDanger/computeSensors) read the chronicle-mutated world
  // (worm#66) — the AI sees solids, it just phases through them.
  const next = nextPos(game.worm[0], game.dirIdx);
  if (isLethal(next)) {
    if (!game.llmDrive) { killWorm(next); return; }
    // ---- worm#72 fix direction 5 (Dusk's option a): under LLM drive the
    // worm cannot fail — a lethal collision degrades gracefully instead of
    // a game-over. Measured residual (headless probe): the stateless pilot
    // cannot out-steer its own growing coil at LLM tick rates — body
    // self-traps dominate the deaths that survive chaos gating — so the
    // drive is BOUNDED instead:
    //  - own body  -> phase through the coil (transient overlap; the tail
    //    keeps popping — the worm slides across its own tail);
    //  - rock / SOLID bounds -> slide along: perpendicular first, then
    //    retreat, when one is free; else hold this tick (no head-on into
    //    stone, no wall-clip).
    // Manual play (LLM off) keeps the full death semantics untouched.
    const head = game.worm[0];
    const onRock = game.rocks.some(r => r.x === next.x && r.y === next.y);
    // Bounds only exist in the arena — the sandbox is an infinite world where
    // coordinates beyond COLS/ROWS are ordinary cells (holding there froze
    // the worm against its own coil instead of phasing through it).
    const outOfBounds = !game.sandbox &&
      (next.x < 0 || next.x >= COLS || next.y < 0 || next.y >= ROWS);
    if (hitsBody(next.x, next.y) && !onRock && !outOfBounds) {
      game.llmDriveStats.phases += 1;
      moveHead(next);
    } else {
      let slid = false;
      for (const d of [(game.dirIdx + 1) % 4, (game.dirIdx + 3) % 4, (game.dirIdx + 2) % 4]) {
        const alt = nextPos(head, d);
        if (!isLethal(alt)) { game.dirIdx = d; moveHead(alt); slid = true; break; }
      }
      if (slid) { /* grazed rock/bounds: slid along, solidity preserved */ }
      else if (onRock && !outOfBounds) {
        // Fully boxed against stone: the boulder yields — the LLM drive
        // phases through it rather than freeze (a held tick never pops the
        // tail, so a hold would seal the coil tighter every tick).
        game.llmDriveStats.phases += 1;
        moveHead(next);
      } else {
        game.llmDriveStats.holds += 1;
        return; // boxed against a SOLID wall: hold — never a game-over
      }
    }
  } else {
    moveHead(next);
  }

  // Ecosystem (worm#67, sandbox only): the NPC population shares the fruit
  // field — their meals are competition and telemetry, not score. onEat
  // replaces the fruit so syncFoodCount keeps the field at its (dream-scaled)
  // target. Silent: background life never fires SFX.
  if (game.sandbox && game.eco && game.worm.length) {
    stepEcosystem(game.eco, {
      foods: game.foods,
      focus: game.worm[0],
      blocked: (x, y) => cellBlocked(game.seed, x, y),
      onEat: (worm, idx) => { game.foods.splice(idx, 1); syncFoodCount(); },
      nowMs: performance.now(),
    });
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
  // Chronicle mutations are part of the world function (worm#66), so the
  // fallback view matches the sensor/renderer truth: ruins read solid,
  // boulevards read open.
  if (game.sandbox) {
    ctx.fillStyle = pal.rock;
    for (let y = vy; y < vy + ROWS; y++) {
      for (let x = vx; x < vx + COLS; x++) {
        if (!cellSolid(game.seed, x, y, game.chron)) continue;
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
        if (cellSolid(game.seed, x, y, game.chron)) continue;
        const p = propAt(game.seed, x, y, game.chron);
        if (p.kind !== 1 && p.kind !== 3) continue;
        const s = p.kind === 1 ? cellSize * 0.3 : cellSize * 0.62;
        ctx.fillStyle = p.kind === 1 ? pal.border : pal.rock;
        ctx.fillRect((x - vx + 0.5) * cellSize - s / 2, (y - vy + 0.5) * cellSize - s / 2, s, s);
      }
    }
    // World Scribe (worm#66): chronicle overlay markers — compact 2D reads of
    // the same deterministic footprints the 3D renderer instances.
    for (let y = vy; y < vy + ROWS; y++) {
      for (let x = vx; x < vx + COLS; x++) {
        const ov = overlayOf(game.chron, x, y, SAFE_RADIUS);
        if (!ov) continue;
        const cx = (x - vx + 0.5) * cellSize, cy = (y - vy + 0.5) * cellSize;
        ctx.save();
        if (ov.code === OV.RUIN) {
          if (ov.flags & 1) { // spark: overgrown ruin still crackles
            ctx.fillStyle = pal.border;
            ctx.fillRect(cx - cellSize * 0.09, cy - cellSize * 0.09, cellSize * 0.18, cellSize * 0.18);
          }
        } else if (ov.code === OV.BOULEVARD) {
          ctx.globalAlpha = 0.4;
          ctx.fillStyle = pal.border; // neon boulevard strip
          ctx.fillRect(cx - cellSize * 0.4, cy - cellSize * 0.12, cellSize * 0.8, cellSize * 0.24);
        } else if (ov.code === OV.OBELISK) {
          ctx.fillStyle = pal.head; // merged-PR monument
          ctx.fillRect(cx - cellSize * 0.14, cy - cellSize * 0.46, cellSize * 0.28, cellSize * 0.92);
          ctx.fillStyle = pal.food;
          ctx.fillRect(cx + cellSize * 0.16, cy - cellSize * 0.1, cellSize * 0.16, cellSize * 0.2);
        } else if (ov.code === OV.BILLBOARD) {
          ctx.fillStyle = pal.food; // lore panel
          ctx.fillRect(cx - cellSize * 0.24, cy - cellSize * 0.3, cellSize * 0.48, cellSize * 0.34);
        } else if (ov.code === OV.RECLAIM) {
          ctx.globalAlpha = 0.2;
          ctx.fillStyle = pal.head; // stuck-escape reclaim patch
          ctx.fillRect(cx - cellSize * 0.35, cy - cellSize * 0.35, cellSize * 0.7, cellSize * 0.7);
        } else if (ov.code === OV.BEACON) {
          ctx.fillStyle = pal.food; // LLM-surge beacon
          ctx.beginPath();
          ctx.arc(cx, cy, cellSize * 0.16, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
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

export { game, gameLoop, resetGame, resizeCanvas, spawnRocks, syncFoodCount, stepGame, setSandbox, forceDream, clearDream, cycleSpecies, resetEco, setEcoEnabled, llmStepInterval };
