// Live worm game engine: state, ticks, spawning, wrap logic.
import { COLS, ROWS, DIRS, THEME_PALETTES, THEME_REGISTRY, SPEED_MS, FOOD_COUNT, SANDBOX_THEMES, WEATHER_REGISTRY } from './data.js';
import { cellSolid, cellBlocked, propAt } from './sandbox.js';
import { runPilotStep } from './pilot.js';
import { createStuckGuard } from './stuck-guard.js';
import { sfx } from './audio.js';
import { rendererMode, voxel3D } from './renderer.js';
// Ecosystem & dream events (worm#67): species warps, the seeded dream
// timeline, and the sandbox NPC population.
import { SPECIES_BY_ID, residentSpeciesFor, warpSensors, shapeAction } from './species.js';
import { createDreamScheduler } from './dreams.js';
import { createEcosystem, stepEcosystem } from './ecosystem.js';
import { showToast } from './toast.js';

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
  // per-step probability of an erratic 90° turn.
  llmDrive: /** @type {{ frozen: boolean, speedMul: number, chaos: number } | null} */ (null),
  // Stuck guard (worm#45): anti-wedge detector/escape for AI-driven runs.
  // Recreated per run in resetGame(); owns the stuck-episode training corpus.
  stuck: /** @type {ReturnType<typeof createStuckGuard> | null} */ (null),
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
    if (cellBlocked(game.seed, x, y)) continue; // never spawn food under a block/pylon/slab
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

function resetGame() {
  // Stuck guard (worm#45): fold any open stuck episode into the corpus, then
  // start the new run with a fresh detector. World tag marks the lane —
  // infinite sandbox world vs bounded arena — and the sandbox seed rides
  // along so corpus episodes stay reproducible.
  if (game.stuck) game.stuck.onReset(game.worm[0] || null);
  game.stuck = createStuckGuard({ world: game.sandbox ? "sandbox" : "arena", seed: game.sandbox ? game.seed : null });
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
  game.species = residentSpeciesFor(game.sandbox, game.seed);
  game.eco = game.sandbox
    ? createEcosystem({ seed: game.seed, focus: game.worm[0] || { x: 0, y: 0 } })
    : null;
  // Arena worlds have no seed of their own — a fixed seed keeps the default
  // mode's timeline reproducible for probes.
  game.dreamScheduler = createDreamScheduler({ seed: game.sandbox ? game.seed : 0 });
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
function applyDream(def, nowMs) {
  if (!def || game.dream) return;
  game.dream = {
    id: def.id,
    def,
    startedAt: nowMs,
    endsAt: nowMs + def.durationMs,
    weather: game.env.weather, // baseline captured here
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
  sfx.play("weather"); // the sweep's own weather sound — registry key just swapped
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
  if (r.ok) applyDream(r.fired, performance.now());
  return r;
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

function isDanger(pos) {
  if (game.sandbox) {
    // Infinite world: no bounds, no wrap, no arena rocks. Terrain solidity
    // comes from the pure world function, so sensor reads are correct even
    // for cells whose chunk was never streamed in (or was evicted).
    if (cellSolid(game.seed, pos.x, pos.y)) return true;
  } else {
    if (pos.x < 0 || pos.x >= COLS || pos.y < 0 || pos.y >= ROWS) return true;
    if (game.rocks.some(r => r.x === pos.x && r.y === pos.y)) return true;
  }
  return hitsBody(pos.x, pos.y);
}

// Open-space probe for the stuck guard (worm#45): is the cell `steps` ahead of
// `head` in direction `dIdx` blocked (bounds/rocks/body)? Reuses nextPos so
// WRAP/SOLID coordinate rules stay defined in exactly one place. In sandbox
// isDanger reads the pure terrain function, so the probe matches AI sensor
// truth — phase-through solids count as blocked for escape-heading choice.
function blockedAhead(head, dIdx, steps) {
  let p = head;
  for (let i = 0; i < steps; i++) p = nextPos(p, dIdx);
  return isDanger(p);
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
  let target = game.foods[0] || { x: 10, y: 8 };
  let bestDist = 1e9;
  for (const f of game.foods) {
    const d = Math.abs(f.x - head.x) + Math.abs(f.y - head.y);
    if (d < bestDist) { bestDist = d; target = f; }
  }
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

function killWorm() {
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
  // pilot's (or manual) direction. Never a reversal, so it can't insta-kill.
  if (game.llmDrive && game.llmDrive.chaos > 0 && Math.random() < game.llmDrive.chaos) {
    game.dirIdx = (game.dirIdx + (Math.random() < 0.5 ? 1 : 3)) % 4;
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
  // wedges into oscillation. Detect no-fruit / no-displacement wedges here
  // (after the driver and chaos have chosen, before movement), force the
  // most-open heading and hold it until progress resumes. Every episode is
  // captured into the training corpus.
  if (game.aiMode && game.stuck) {
    const verdict = game.stuck.tick({
      head: game.worm[0],
      dirIdx: game.dirIdx,
      sensors,
      blocked: blockedAhead,
    });
    if (verdict.dir !== null) game.dirIdx = verdict.dir;
  }

  // Movement. Sandbox: terrain is phase-THROUGH — the worm glides straight
  // over solid cells and the renderer sells it with a themed glitch-hologram
  // phase effect (SANDBOX_SKINS.phase); only self-collision kills,
  // classic-snake style. Sensors (isDanger/computeSensors) still read
  // cellSolid unchanged — the AI sees solids, it just phases through them.
  const next = nextPos(game.worm[0], game.dirIdx);
  if (game.sandbox) {
    if (hitsBody(next.x, next.y)) { killWorm(); return; }
  } else if (isDanger(next)) { killWorm(); return; }

  game.worm.unshift(next);
  const fIdx = game.foods.findIndex(f => f.x === next.x && f.y === next.y);
  if (fIdx !== -1) {
    const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
    spawnBurst(next.x, next.y, pal.food);
    if (rendererMode === "3d" && voxel3D) voxel3D.chew();
    game.foods.splice(fIdx, 1);
    if (game.stuck) game.stuck.onFruit(next);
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
  if (game.sandbox) {
    ctx.fillStyle = pal.rock;
    for (let y = vy; y < vy + ROWS; y++) {
      for (let x = vx; x < vx + COLS; x++) {
        if (!cellSolid(game.seed, x, y)) continue;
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
        if (cellSolid(game.seed, x, y)) continue;
        const p = propAt(game.seed, x, y);
        if (p.kind !== 1 && p.kind !== 3) continue;
        const s = p.kind === 1 ? cellSize * 0.3 : cellSize * 0.62;
        ctx.fillStyle = p.kind === 1 ? pal.border : pal.rock;
        ctx.fillRect((x - vx + 0.5) * cellSize - s / 2, (y - vy + 0.5) * cellSize - s / 2, s, s);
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

let lastFrameTs = 0;
function gameLoop(ts) {
  let interval = SPEED_MS[game.env.speed] || 95;
  // LLM mode: inference load drives step rate (more workers = faster worm).
  if (game.llmDrive && game.llmDrive.speedMul > 1) {
    interval = Math.max(28, interval / game.llmDrive.speedMul);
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

export { game, gameLoop, resetGame, resizeCanvas, spawnRocks, syncFoodCount, stepGame, setSandbox, forceDream };
