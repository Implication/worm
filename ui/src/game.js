// Live worm game engine: state, ticks, spawning, wrap logic.
import { COLS, ROWS, DIRS, THEME_PALETTES, THEME_REGISTRY, SPEED_MS, FOOD_COUNT } from './data.js';
import { runPilotStep } from './pilot.js';
import { createStuckGuard } from './stuck-guard.js';
import { sfx } from './audio.js';
import { rendererMode, voxel3D } from './renderer.js';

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

function spawnRocks() {
  game.rocks = [];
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
  const target = FOOD_COUNT[game.env.food] || 1;
  while (game.foods.length > target) game.foods.pop();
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
  // start the new run with a fresh detector. world is "arena" on this lane;
  // the sandbox branch (#43) reports "sandbox" from its own resetGame.
  if (game.stuck) game.stuck.onReset(game.worm[0] || null);
  game.stuck = createStuckGuard({ world: "arena" });
  game.worm = [
    { x: 10, y: 8 },
    { x: 9, y: 8 },
    { x: 8, y: 8 },
    { x: 7, y: 8 },
  ];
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

function nextPos(head, dIdx) {
  let nx = head.x + DIRS[dIdx].x;
  let ny = head.y + DIRS[dIdx].y;
  if (game.env.walls === "WRAP") {
    nx = (nx + COLS) % COLS;
    ny = (ny + ROWS) % ROWS;
  }
  return { x: nx, y: ny };
}

function isDanger(pos) {
  if (pos.x < 0 || pos.x >= COLS || pos.y < 0 || pos.y >= ROWS) return true;
  if (game.rocks.some(r => r.x === pos.x && r.y === pos.y)) return true;
  // Ignore tail tip since it moves away unless growing
  for (let i = 0; i < game.worm.length - 1; i++) {
    if (game.worm[i].x === pos.x && game.worm[i].y === pos.y) return true;
  }
  return false;
}

// Open-space probe for the stuck guard (worm#45): is the cell `steps` ahead of
// `head` in direction `dIdx` blocked (bounds/rocks/body)? Reuses nextPos so
// WRAP/SOLID coordinate rules stay defined in exactly one place.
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

function spawnBurst(gx, gy, color) {
  if (rendererMode === "3d" && voxel3D) { voxel3D.burst(gx, gy, color, 14, 1.0); return; }
  const cx = (gx + 0.5) * cellSize, cy = (gy + 0.5) * cellSize;
  for (let i = 0; i < 10; i++) {
    const ang = (Math.PI * 2 * i) / 10 + Math.random() * 0.3;
    const sp = 1.5 + Math.random() * 2.5;
    game.particles.push({ x: cx, y: cy, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, life: 1.0, color });
  }
}

function stepGame() {
  if (game.paused || game.gameOver) return;
  // LLM mode: no inference work in flight → the worm stops (Dusk's spec).
  if (game.llmDrive && game.llmDrive.frozen) return;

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
  if (game.llmDrive && game.llmDrive.chaos > 0 && Math.random() < game.llmDrive.chaos) {
    game.dirIdx = (game.dirIdx + (Math.random() < 0.5 ? 1 : 3)) % 4;
  }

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

  const next = nextPos(game.worm[0], game.dirIdx);
  if (isDanger(next)) {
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
    return;
  }

  game.worm.unshift(next);
  const fIdx = game.foods.findIndex(f => f.x === next.x && f.y === next.y);
  if (fIdx !== -1) {
    const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
    spawnBurst(next.x, next.y, pal.food);
    if (rendererMode === "3d" && voxel3D) voxel3D.chew();
    game.foods.splice(fIdx, 1);
    if (game.stuck) game.stuck.onFruit(next);
    game.score += 10;
    if (game.score > game.best) game.best = game.score;
    document.getElementById("score-val").textContent = String(game.score);
    document.getElementById("best-val").textContent = String(game.best);
    sfx.play("eat", { step: Math.floor(game.score / 10) });
    syncFoodCount();
  } else {
    game.worm.pop();
  }
}

function drawGame(ts = 0) {
  const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle grid
  ctx.strokeStyle = pal.grid;
  ctx.lineWidth = 1;
  for (let x = 1; x < COLS; x++) {
    ctx.beginPath(); ctx.moveTo(x * cellSize, 0); ctx.lineTo(x * cellSize, canvas.height); ctx.stroke();
  }
  for (let y = 1; y < ROWS; y++) {
    ctx.beginPath(); ctx.moveTo(0, y * cellSize); ctx.lineTo(canvas.width, y * cellSize); ctx.stroke();
  }

  // Obstacles
  ctx.fillStyle = pal.rock;
  for (const r of game.rocks) {
    const pad = 2;
    ctx.beginPath();
    ctx.roundRect(r.x * cellSize + pad, r.y * cellSize + pad, cellSize - pad * 2, cellSize - pad * 2, 5);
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
    ctx.arc((f.x + 0.5) * cellSize, (f.y + 0.5) * cellSize, rad, 0, Math.PI * 2);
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
    ctx.roundRect(seg.x * cellSize + pad, seg.y * cellSize + pad, cellSize - pad * 2, cellSize - pad * 2, isHead ? 7 : 5);
    ctx.fill();
    ctx.restore();

    // Eyes on head
    if (isHead) {
      ctx.fillStyle = "#0f172a";
      const cx = (seg.x + 0.5) * cellSize, cy = (seg.y + 0.5) * cellSize;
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

export { game, gameLoop, resetGame, resizeCanvas, spawnRocks, syncFoodCount, stepGame };
