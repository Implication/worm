// Pure arena layout rules, top-down ROCKFALL spawning, and creative fruit effects.
// Coordinates stay on the 22x16 board (with optional z altitude in CUBE3D) so
// renderers and replay snapshots stay deterministic and unified.
import { COLS, ROWS, DIRS, FRUIT_EFFECTS, THEME_ARENA, ALL_THEMES, ENDLESS_MAX_LENGTH } from "./data.js";
import { cube3DRocks, isCube3D, CUBE3D_BOUNDS, sameCell } from "./arena-3d.js";

const MAZE_ROCKS = [
  { x: 5, y: 4 }, { x: 5, y: 5 }, { x: 5, y: 10 }, { x: 5, y: 11 },
  { x: 16, y: 4 }, { x: 16, y: 5 }, { x: 16, y: 10 }, { x: 16, y: 11 },
  { x: 10, y: 3 }, { x: 11, y: 3 }, { x: 10, y: 12 }, { x: 11, y: 12 },
];

const ROCKFALL_STARTER = [
  { x: 5, y: 4 }, { x: 16, y: 4 }, { x: 5, y: 11 }, { x: 16, y: 11 },
];

export const ROCKFALL_CADENCE = 7;
export const ROCKFALL_WARN_TICKS = 5;
export const ROCKFALL_MAX = 16;

function ringRocks() {
  const rocks = [];
  for (let x = 4; x <= 17; x++) {
    for (const y of [3, 12]) {
      if (x === 10 || x === 11) continue;
      rocks.push({ x, y });
    }
  }
  for (let y = 4; y <= 11; y++) {
    for (const x of [4, 17]) {
      if (y === 7 || y === 8) continue;
      rocks.push({ x, y });
    }
  }
  return rocks;
}

function crossRocks() {
  const rocks = [];
  for (let y = 2; y <= 13; y++) {
    if (y === 7 || y === 8) continue;
    rocks.push({ x: 10, y }, { x: 11, y });
  }
  for (let x = 2; x <= 19; x++) {
    if (x === 10 || x === 11) continue;
    rocks.push({ x, y: 7 }, { x, y: 8 });
  }
  return rocks;
}

export function layoutRocks(obstacles, worm = []) {
  let rocks = [];
  if (obstacles === "MAZE") rocks = MAZE_ROCKS.map((r) => ({ ...r }));
  if (obstacles === "RINGS") rocks = ringRocks();
  if (obstacles === "CROSS") rocks = crossRocks();
  if (obstacles === "ROCKFALL") rocks = ROCKFALL_STARTER.map((r) => ({ ...r }));
  if (obstacles === "CUBE3D") rocks = cube3DRocks();
  return rocks.filter((r) => r.x >= 0 && r.x < COLS && r.y >= 0 && r.y < ROWS
    && !worm.some((s) => sameCell(s, r)));
}

export function createArenaState() {
  return {
    speedUntil: 0, speedMultiplier: 1,
    magnetUntil: 0, magnetRadius: 0,
    scoreUntil: 0, scoreMultiplier: 1,
    growthBonus: 0,
    pendingDrops: [],
    wormFx: null,
  };
}

function arenaState(state) {
  if (!state.arena) state.arena = createArenaState();
  if (!Array.isArray(state.arena.pendingDrops)) state.arena.pendingDrops = [];
  return state.arena;
}

export function speedMultiplier(state) {
  const arena = state.arena;
  return arena && state.tick < arena.speedUntil ? arena.speedMultiplier : 1;
}

export function scoreMultiplier(state) {
  const arena = state.arena;
  return arena && state.tick < arena.scoreUntil ? arena.scoreMultiplier : 1;
}

// Deterministic hash for rockfall cell selection (pure, replay-safe).
function rockfallHash(seed, tick, attempt) {
  let h = ((seed | 0) * 374761393 + (tick | 0) * 668265263 + (attempt | 0) * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

// Advance top-down ROCKFALL: telegraph incoming blocks on free cells, then
// drop them into state.rocks with a spawnTick so renderers animate the fall.
export function advanceRockfall(state, config) {
  const arena = arenaState(state);
  const head = state.worm && state.worm.length ? state.worm[0] : null;
  const dir = DIRS[(state.dirIdx || 0) % 4] || DIRS[0];

  // 1. Tick down active warnings and land blocks that hit 0.
  const remaining = [];
  for (const drop of arena.pendingDrops) {
    const nextWarn = drop.warnTicks - 1;
    if (nextWarn <= 0) {
      const blocked = state.worm.some((s) => s.x === drop.x && s.y === drop.y)
        || state.foods.some((f) => f.x === drop.x && f.y === drop.y)
        || state.rocks.some((r) => r.x === drop.x && r.y === drop.y);
      if (!blocked) {
        state.rocks.push({ x: drop.x, y: drop.y, spawnTick: state.tick });
        while (state.rocks.length > ROCKFALL_MAX) state.rocks.shift();
      }
    } else {
      remaining.push({ ...drop, warnTicks: nextWarn });
    }
  }
  arena.pendingDrops = remaining;

  // 2. Schedule a new top-down drop on the deterministic cadence.
  if (state.tick > 0 && state.tick % ROCKFALL_CADENCE === 0 && arena.pendingDrops.length < 3) {
    const seed = config && Number.isFinite(config.seed) ? config.seed : 1337;
    for (let attempt = 0; attempt < 24; attempt++) {
      const h = rockfallHash(seed, state.tick, attempt);
      const x = 1 + (h % (COLS - 2));
      const y = 1 + ((h >>> 8) % (ROWS - 2));
      // Keep the 2 cells directly ahead of the worm's head clear for fairness.
      if (head) {
        const ahead1 = x === head.x + dir.x && y === head.y + dir.y;
        const ahead2 = x === head.x + dir.x * 2 && y === head.y + dir.y * 2;
        if (ahead1 || ahead2) continue;
      }
      const busy = state.worm.some((s) => s.x === x && s.y === y)
        || state.foods.some((f) => f.x === x && f.y === y)
        || state.rocks.some((r) => r.x === x && r.y === y)
        || arena.pendingDrops.some((d) => d.x === x && d.y === y);
      if (busy) continue;
      arena.pendingDrops.push({
        x, y,
        warnTicks: ROCKFALL_WARN_TICKS,
        totalWarn: ROCKFALL_WARN_TICKS,
      });
      break;
    }
  }
}

export function magnetStep(state, config) {
  const arena = state.arena;
  if (config.sandbox || !config.arenaEffects || !arena || state.tick >= arena.magnetUntil
      || !state.worm.length || !state.foods.length) return false;
  const head = state.worm[0];
  const cube = isCube3D(config);
  let moved = false;
  for (const food of state.foods) {
    const dx = head.x - food.x;
    const dy = head.y - food.y;
    const dz = cube ? (head.z || 0) - (food.z || 0) : 0;
    const distance = Math.abs(dx) + Math.abs(dy) + Math.abs(dz);
    if (distance === 0 || distance > arena.magnetRadius) continue;
    const candidate = { x: food.x, y: food.y, z: food.z || 0 };
    if (Math.abs(dx) >= Math.abs(dy) && Math.abs(dx) >= Math.abs(dz) && dx !== 0) candidate.x += Math.sign(dx);
    else if (Math.abs(dy) >= Math.abs(dz) && dy !== 0) candidate.y += Math.sign(dy);
    else if (dz !== 0) candidate.z += Math.sign(dz);
    if (sameCell(candidate, head)) continue;
    const out = cube
      ? (candidate.x < CUBE3D_BOUNDS.xMin || candidate.x > CUBE3D_BOUNDS.xMax
        || candidate.y < CUBE3D_BOUNDS.yMin || candidate.y > CUBE3D_BOUNDS.yMax
        || candidate.z < CUBE3D_BOUNDS.zMin || candidate.z > CUBE3D_BOUNDS.zMax)
      : (candidate.x < 0 || candidate.x >= COLS || candidate.y < 0 || candidate.y >= ROWS);
    if (out) continue;
    const occupied = state.worm.concat(state.rocks, state.foods.filter((f) => f !== food));
    if (occupied.some((p) => sameCell(p, candidate))) continue;
    food.x = candidate.x;
    food.y = candidate.y;
    if (cube) food.z = candidate.z;
    moved = true;
  }
  return moved;
}

export function advanceArena(state, config) {
  if (config.sandbox) return;
  if (config.obstacles === "ROCKFALL") {
    advanceRockfall(state, config);
  }
  if (config.arenaEffects) {
    magnetStep(state, config);
  }
}

function pickShiftTheme(currentTheme, tick, seed) {
  const pool = ALL_THEMES.filter((t) => t !== currentTheme);
  if (!pool.length) return currentTheme || "CYBER";
  const idx = rockfallHash(seed || 1337, tick || 0, 99) % pool.length;
  return pool[idx];
}

export function applyFruitEffect(state, config, shape) {
  if (!config.arenaEffects) return null;
  const base = FRUIT_EFFECTS[shape];
  if (!base) return null;
  const twist = THEME_ARENA[config.theme] || {};
  const arena = arenaState(state);
  const effect = { ...base };
  const duration = (base.duration || 14) + (twist.durationBonus || 0);
  effect.duration = duration;
  let paletteTheme = null;

  if (base.kind === "speed") {
    arena.speedMultiplier = base.multiplier + (twist.speedBonus || 0);
    arena.speedUntil = state.tick + duration;
  } else if (base.kind === "slow") {
    arena.speedMultiplier = base.multiplier;
    arena.speedUntil = state.tick + duration;
    arena.scoreMultiplier = (base.scoreMultiplier || 2) + (twist.scoreBonus || 0);
    arena.scoreUntil = state.tick + duration;
  } else if (base.kind === "overclock") {
    arena.speedMultiplier = base.multiplier + (twist.speedBonus || 0);
    arena.speedUntil = state.tick + duration;
    arena.scoreMultiplier = (base.scoreMultiplier || 2) + (twist.scoreBonus || 0);
    arena.scoreUntil = state.tick + duration;
  } else if (base.kind === "magnet") {
    arena.magnetRadius = base.radius + (twist.magnetBonus || 0);
    arena.magnetUntil = state.tick + duration;
  } else if (base.kind === "score") {
    arena.scoreMultiplier = base.multiplier + (twist.scoreBonus || 0);
    arena.scoreUntil = state.tick + duration;
  } else if (base.kind === "palette") {
    paletteTheme = pickShiftTheme(config.theme, state.tick, config.seed);
    arena.scoreMultiplier = (base.multiplier || 2) + (twist.scoreBonus || 0);
    arena.scoreUntil = state.tick + duration;
  } else if (base.kind === "grow") {
    arena.growthBonus += base.amount + (twist.growthBonus || 0);
  } else if (base.kind === "shrink" && Array.isArray(state.worm) && state.worm.length < ENDLESS_MAX_LENGTH) {
    const amount = Math.min(base.amount + (twist.shrinkBonus || 0), Math.max(0, state.worm.length - 4));
    state.worm.splice(state.worm.length - amount, amount);
    paletteTheme = pickShiftTheme(config.theme, state.tick, config.seed);
  } else if (base.kind === "mystery") {
    const roll = rockfallHash(config.seed || 1337, state.tick, 7) % 3;
    arena.growthBonus += (base.amount || 2) + (twist.growthBonus || 0);
    if (roll === 0) {
      arena.speedMultiplier = 1.3;
      arena.speedUntil = state.tick + duration;
    } else if (roll === 1) {
      arena.magnetRadius = 6;
      arena.magnetUntil = state.tick + duration;
    } else {
      arena.scoreMultiplier = 3;
      arena.scoreUntil = state.tick + duration;
    }
  }

  const labelSuffix = paletteTheme ? `→ ${paletteTheme}` : (twist.label || "");
  effect.label = labelSuffix ? `${base.label} · ${labelSuffix}` : base.label;
  effect.paletteTheme = paletteTheme;

  if (base.wormFx) {
    arena.wormFx = {
      kind: base.wormFx,
      until: state.tick + duration,
      duration,
      label: effect.label,
      paletteTheme,
      sparkColor: base.sparkColor || null,
      auraColor: base.auraColor || null,
    };
  }
  return effect;
}
