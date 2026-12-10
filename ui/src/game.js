// Live worm game engine: state, ticks, spawning, wrap logic.
//
// World chronicle (worm#68): the world transition itself lives in sim.js — the
// deterministic, seeded single source of truth that BOTH this live loop and the
// Timeline Scrubber's replay drive. game.js keeps everything around the step:
// the WASI pilot, the stuck guard, LLM chaos, HUD/DOM, particles and audio.
// Each tick the chosen heading is appended to game.chronicle, so the run can be
// rewound to any Tick N and reproduced exactly (ui/src/chronicle.js + sim.js).
import { COLS, ROWS, DIRS, THEME_PALETTES, THEME_REGISTRY, SPEED_MS, SANDBOX_THEMES } from './data.js';
import { cellSolid, propAt } from './sandbox.js';
import { runPilotStep } from './pilot.js';
import { createStuckGuard } from './stuck-guard.js';
import { sfx } from './audio.js';
import { rendererMode, voxel3D } from './renderer.js';
import * as sim from './sim.js';
import { createChronicle } from './chronicle.js';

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
  // World chronicle (worm#68): append-only heading/event log. sim.js steps the
  // world; the chronicle records what happened so any tick can be replayed.
  chronicle: createChronicle(),
  tick: 0,          // mirrors sim world tick (steps taken this run)
  rng: /** @type {import('./rng.js').Rng | null} */ (null), // seeded splitmix64 (sim-owned)
  // Last sim-config key stamped into the chronicle; a change starts a fresh run
  // so the Timeline Scrubber's replay (sim.replayTo) stays exact.
  _chronicleCfg: "",
  // The sim config the current chronicle run was opened with (config0). The
  // Timeline Scrubber replays against this so a scrubbed Tick N matches the
  // world that ran. Set in resetGame(); null before the first run.
  _runConfig: /** @type {any} */ (null),
  // LLM drive (set by llm-source.js when the LLM toggle is on): frozen = no
  // inference work in flight, speedMul divides the step interval, chaos =
  // per-step probability of an erratic 90° turn.
  llmDrive: /** @type {{ frozen: boolean, speedMul: number, chaos: number } | null} */ (null),
  // Stuck guard (worm#45): anti-wedge detector/escape for AI-driven runs.
  // Recreated per run in resetGame(); owns the stuck-episode training corpus.
  stuck: /** @type {ReturnType<typeof createStuckGuard> | null} */ (null),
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

// ---- World simulation bridge (worm#68) ------------------------------------
// The deterministic world transition (movement, collision, food, rocks,
// death/respawn) lives in sim.js — the single source of truth shared by the
// live loop and the chronicle replay. These helpers build the sim config from
// the live env; the world-transition functions stay thin wrappers so the
// historical game.js API (main.js calls spawnRocks/syncFoodCount on setting
// changes) keeps working through the deterministic sim. Food/fruit placement
// draws from the seeded splitmix64 stream (rng.js), never Math.random(), so the
// same seed + headings reproduce Tick N byte-for-byte.
function simConfig() {
  return {
    seed: game.seed,
    sandbox: game.sandbox,
    walls: game.env.walls,
    obstacles: game.env.obstacles,
    food: game.env.food,
    aiMode: game.aiMode,
    fruits: (THEME_REGISTRY[game.env.theme] || THEME_REGISTRY.CYBER).fruits || ["apple"],
  };
}
// Identity of the sim-affecting axes. A change starts a fresh chronicle run so
// the replay stays exact. Theme/weather/speed are presentation-only and
// deliberately excluded — the spectator can hop them live without resetting.
function simConfigKey(c) {
  return [c.seed, c.sandbox, c.walls, c.obstacles, c.food, c.aiMode].join("|");
}

function spawnRocks() { sim.spawnRocks(game, simConfig()); }
function syncFoodCount() { sim.syncFoodCount(game, simConfig()); }

function resetGame() {
  // Stuck guard (worm#45): fold any open stuck episode into the corpus, then
  // start the new run with a fresh detector. World tag marks the lane —
  // infinite sandbox world vs bounded arena — and the sandbox seed rides
  // along so corpus episodes stay reproducible.
  if (game.stuck) game.stuck.onReset(game.worm[0] || null);
  game.stuck = createStuckGuard({ world: game.sandbox ? "sandbox" : "arena", seed: game.sandbox ? game.seed : null });
  // Fresh deterministic world from the seed — sim.js is the single source of
  // truth, so the live world and any chronicle replay start from identical
  // state (same spawn, same seeded food/rocks/rng stream).
  Object.assign(game, sim.createWorld(simConfig()));
  game.pendingDir = null;
  game.particles = [];
  // Chronicle (worm#68): open a fresh run log stamped with the sim config that
  // governs it, so the Timeline Scrubber can replay from Tick 0 exactly.
  const config = simConfig();
  game._chronicleCfg = simConfigKey(config);
  game._runConfig = config;
  game.chronicle.beginRun({
    seed: config.seed, sandbox: config.sandbox, walls: config.walls,
    obstacles: config.obstacles, food: config.food, aiMode: config.aiMode,
    theme: game.env.theme, config,
  });
  document.getElementById("score-val").textContent = "0";
  document.getElementById("gameover-overlay").classList.add("hidden");
  if (voxel3D) voxel3D.snapSegments();
  if (rendererMode === "2d") drawGame();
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
  if (seed !== undefined && seed !== null && Number.isFinite(+seed)) game.seed = (+seed) | 0;
  const changed = game.sandbox !== want;
  game.sandbox = want;
  resetGame();
  return { on: game.sandbox, seed: game.seed, changed };
}

// ---- World query primitives (worm#68) ------------------------------------
// Collision/wrap/sensor/escape primitives live in sim.js — the single source of
// truth shared by the live step and the chronicle replay. game.js keeps thin
// wrappers with the historical signatures (and the stuck-guard's BlockedFn/
// AreaFn shapes) so the AI sees exactly what the step will apply. The
// LETHAL/PHASEABLE split from worm#58 is preserved: movement + the escape probe
// read isLethal (phaseable terrain is move-through), sensors keep isDanger.
function blockedAhead(head, dIdx, steps) {
  return sim.blockedAhead(game, simConfig(), head, dIdx, steps);
}
function openArea(head, dIdx) {
  return sim.openArea(game, simConfig(), head, dIdx);
}
function nearestFood(head) {
  return sim.nearestFood(game, head);
}

function computeSensors() {
  const config = simConfig();
  const head = game.worm[0];
  const dS = game.dirIdx;
  const dL = (game.dirIdx + 3) % 4;
  const dR = (game.dirIdx + 1) % 4;

  const dangerS = sim.isDanger(game, config, sim.nextPos(game, config, head, dS)) ? 1 : 0;
  const dangerL = sim.isDanger(game, config, sim.nextPos(game, config, head, dL)) ? 1 : 0;
  const dangerR = sim.isDanger(game, config, sim.nextPos(game, config, head, dR)) ? 1 : 0;

  // Nearest food
  const target = sim.nearestFood(game, head) || { x: 10, y: 8 };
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

// Death handling (death sfx / voxel burst / stuck-guard onDeath / AI auto-
// respawn / game-over overlay) now lives in sim.stepWorld + stepGame's side
// effects, so the chronicle records the exact life/death history and replays
// reproduce it. AI auto-respawn resets the FIELD with a CONTINUING rng stream
// (sim.resetField) instead of a full resetGame, so the chronicle history and
// the scrubber survive across generations.

function stepGame() {
  if (game.paused || game.gameOver) return;
  // LLM mode: no inference work in flight → the worm stops (Dusk's spec).
  if (game.llmDrive && game.llmDrive.frozen) return;

  // World chronicle (worm#68): the chronicle is a record of ONE world's history
  // under ONE rule set. A change to any sim-affecting rule (seed, world mode,
  // walls, obstacles, food, AI/manual) starts a fresh run so the Timeline
  // Scrubber's replay (sim.replayTo) stays exact — no mid-run rule drift to
  // reconcile. Theme/weather/speed are presentation-only and never reset the
  // run (the spectator can hop them live without interrupting the sim).
  const config = simConfig();
  if (simConfigKey(config) !== game._chronicleCfg) { resetGame(); return; }

  let sensors = null; // kept for the stuck-guard corpus (worm#45)
  if (game.aiMode) {
    sensors = computeSensors();
    const { action, probs } = runPilotStep(sensors);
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
  // The RESULTING heading is what the chronicle records, so a replay reproduces
  // chaos exactly without re-rolling it.
  if (game.llmDrive && game.llmDrive.chaos > 0 && Math.random() < game.llmDrive.chaos) {
    game.dirIdx = (game.dirIdx + (Math.random() < 0.5 ? 1 : 3)) % 4;
  }

  // Stuck guard (worm#45), AI runs only: the pilot is stateless over the
  // 8-sensor contract and cannot see "I am going in circles" — with sandbox
  // phase-through terrain its danger-avoidance fights reality and the worm
  // wedges into oscillation. Detect no-fruit / no-displacement / state-
  // recurrence wedges here (after the driver and chaos have chosen, before
  // movement), force an escape heading and hold it until progress resumes.
  // Since worm#58 the guard also steers: `blocked` reports LETHAL matter only
  // (phaseable terrain reads open — escapes punch through it), `target` is the
  // nearest fruit (held escapes re-steer at it every tick) and `area` is the
  // bounded self-body flood-fill score (coils rank low). Every episode is
  // captured into the training corpus.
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

  // ---- World chronicle (worm#68) ----------------------------------------
  // Record the heading chosen for this tick BEFORE stepping: the chronicle is
  // the replay input, so Tick N is reproduced exactly from these headings.
  game.chronicle.recordTick(game.dirIdx);

  // World transition — sim.js is the single source of truth (deterministic,
  // seeded). It also handles sandbox food re-homing, death, and AI auto-respawn
  // (field reset with a CONTINUING rng stream, so chronicle history and the
  // scrubber both survive across generations).
  const outcome = sim.stepWorld(game, config, game.dirIdx);

  // ---- Side effects (audio / particles / HUD / corpus / chronicle) -------
  if (outcome.ate) {
    const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
    spawnBurst(outcome.atePos.x, outcome.atePos.y, pal.food);
    if (rendererMode === "3d" && voxel3D) voxel3D.chew();
    if (game.stuck) game.stuck.onFruit(outcome.atePos);
    if (game.score > game.best) game.best = game.score;
    document.getElementById("score-val").textContent = String(game.score);
    document.getElementById("best-val").textContent = String(game.best);
    sfx.play("eat", { step: Math.floor(game.score / 10) });
    game.chronicle.recordEvent("eat", { score: game.score });
  }
  if (outcome.died) {
    sfx.play("death");
    if (rendererMode === "3d" && voxel3D) voxel3D.death(outcome.deathPos);
    if (game.stuck) game.stuck.onDeath(outcome.deathPos);
    game.chronicle.recordEvent("death", { score: game.score });
    if (outcome.respawned) {
      // sim.js already reset the field (rng stream + chronicle tick continue);
      // refresh the per-generation side effects here.
      game.stuck = createStuckGuard({ world: game.sandbox ? "sandbox" : "arena", seed: game.sandbox ? game.seed : null });
      document.getElementById("score-val").textContent = "0";
      if (voxel3D) voxel3D.snapSegments();
      if (rendererMode === "2d") drawGame();
      game.chronicle.recordEvent("respawn", {});
    } else {
      document.getElementById("gameover-score").textContent = "Score: " + game.score;
      document.getElementById("gameover-overlay").classList.remove("hidden");
    }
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

export { game, gameLoop, resetGame, resizeCanvas, spawnRocks, syncFoodCount, stepGame, setSandbox };
