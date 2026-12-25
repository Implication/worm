// Pure arena layout rules. Coordinates stay on the existing 22x16 board so
// renderers and replay snapshots can consume them without a new world format.
import { COLS, ROWS, FRUIT_EFFECTS, THEME_ARENA, ENDLESS_MAX_LENGTH } from "./data.js";

const MAZE_ROCKS = [
  { x: 5, y: 4 }, { x: 5, y: 5 }, { x: 5, y: 10 }, { x: 5, y: 11 },
  { x: 16, y: 4 }, { x: 16, y: 5 }, { x: 16, y: 10 }, { x: 16, y: 11 },
  { x: 10, y: 3 }, { x: 11, y: 3 }, { x: 10, y: 12 }, { x: 11, y: 12 },
];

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
  if (obstacles === "SHIFTING") rocks = MAZE_ROCKS.map((r) => ({ ...r }));
  return rocks.filter((r) => r.x >= 0 && r.x < COLS && r.y >= 0 && r.y < ROWS
    && !worm.some((s) => s.x === r.x && s.y === r.y));
}

export function shiftLayoutRocks(rocks, tick, occupied = []) {
  const step = Math.floor(tick / 8);
  if (step === 0) return rocks.map((r) => ({ ...r }));
  const shifted = [];
  for (let i = 0; i < rocks.length; i++) {
    const rock = rocks[i];
    const dx = ((step + i) % 3) - 1;
    const dy = ((step * 2 + i) % 3) - 1;
    const candidate = { x: rock.x + dx, y: rock.y + dy };
    const blocked = candidate.x < 0 || candidate.x >= COLS || candidate.y < 0 || candidate.y >= ROWS
      || occupied.some((p) => p.x === candidate.x && p.y === candidate.y)
      || shifted.some((p) => p.x === candidate.x && p.y === candidate.y);
    shifted.push(blocked ? { ...rock } : candidate);
  }
  return shifted;
}

export function createArenaState() {
  return {
    speedUntil: 0, speedMultiplier: 1,
    phaseUntil: 0,
    magnetUntil: 0, magnetRadius: 0,
    scoreUntil: 0, scoreMultiplier: 1,
    growthBonus: 0,
  };
}

function arenaState(state) {
  if (!state.arena) state.arena = createArenaState();
  return state.arena;
}

export function speedMultiplier(state) {
  const arena = state.arena;
  return arena && state.tick < arena.speedUntil ? arena.speedMultiplier : 1;
}

export function phaseActive(state) {
  return !!(state.arena && state.tick < state.arena.phaseUntil);
}

export function scoreMultiplier(state) {
  const arena = state.arena;
  return arena && state.tick < arena.scoreUntil ? arena.scoreMultiplier : 1;
}

export function magnetStep(state, config) {
  const arena = state.arena;
  if (config.sandbox || !config.arenaEffects || !arena || state.tick >= arena.magnetUntil
      || !state.worm.length || !state.foods.length) return false;
  const head = state.worm[0];
  let moved = false;
  for (const food of state.foods) {
    const dx = head.x - food.x;
    const dy = head.y - food.y;
    const distance = Math.abs(dx) + Math.abs(dy);
    if (distance === 0 || distance > arena.magnetRadius) continue;
    const candidate = { x: food.x, y: food.y };
    if (Math.abs(dx) >= Math.abs(dy) && dx !== 0) candidate.x += Math.sign(dx);
    else if (dy !== 0) candidate.y += Math.sign(dy);
    if (candidate.x === head.x && candidate.y === head.y) continue;
    const occupied = state.worm.concat(state.rocks, state.foods.filter((f) => f !== food));
    if (candidate.x < 0 || candidate.x >= COLS || candidate.y < 0 || candidate.y >= ROWS
        || occupied.some((p) => p.x === candidate.x && p.y === candidate.y)) continue;
    food.x = candidate.x;
    food.y = candidate.y;
    moved = true;
  }
  return moved;
}

export function advanceArena(state, config) {
  if (config.sandbox || !config.arenaEffects) return;
  if (config.obstacles === "SHIFTING") {
    state.rocks = shiftLayoutRocks(state.rocks, state.tick, state.worm.concat(state.foods));
  }
  magnetStep(state, config);
}

export function applyFruitEffect(state, config, shape) {
  if (!config.arenaEffects) return null;
  const base = FRUIT_EFFECTS[shape];
  if (!base) return null;
  const twist = THEME_ARENA[config.theme] || {};
  const arena = arenaState(state);
  const effect = { ...base };
  const duration = (base.duration || 0) + (twist.durationBonus || 0);
  effect.duration = duration;
  effect.label = twist.label ? `${base.label} · ${twist.label}` : base.label;

  if (base.kind === "speed") {
    arena.speedMultiplier = base.multiplier + (twist.speedBonus || 0);
    arena.speedUntil = state.tick + duration;
  } else if (base.kind === "phase") {
    arena.phaseUntil = state.tick + duration + (twist.phaseBonus || 0);
  } else if (base.kind === "magnet") {
    arena.magnetRadius = base.radius + (twist.magnetBonus || 0);
    arena.magnetUntil = state.tick + duration;
  } else if (base.kind === "score") {
    arena.scoreMultiplier = base.multiplier + (twist.scoreBonus || 0);
    arena.scoreUntil = state.tick + duration;
  } else if (base.kind === "grow") {
    arena.growthBonus += base.amount + (twist.growthBonus || 0);
  } else if (base.kind === "shrink" && Array.isArray(state.worm) && state.worm.length < ENDLESS_MAX_LENGTH) {
    // Keep the established cap behavior when a fruit grows into the cap.
    const amount = Math.min(base.amount + (twist.shrinkBonus || 0), Math.max(0, state.worm.length - 4));
    state.worm.splice(state.worm.length - amount, amount);
  }
  return effect;
}
