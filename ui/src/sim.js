// Deterministic world simulation (worm#68).

import { COLS, ROWS, DIRS, FOOD_COUNT, ENDLESS_MAX_LENGTH } from "./data.js";
import { cellSolid, cellBlocked } from "./sandbox.js";
import { createRng } from "./rng.js";
import { layoutRocks, createArenaState, applyFruitEffect, scoreMultiplier, advanceArena } from "./arena.js";
import { isCube3D, sameCell, isCube3DOutOfBounds, stepCube3DPos, cube3DInitialWorm, randomCube3DSpot } from "./arena-3d.js";
export { speedMultiplier, scoreMultiplier, applyFruitEffect, advanceArena } from "./arena.js";

// Arena layouts live in arena.js; MAZE retains the original pillar coordinates.

const SANDBOX_REHOME_DIST = 22;   // manhattan distance past which sandbox food re-homes
const SANDBOX_RING_MIN = 3;       // food ring inner radius
const SANDBOX_RING_SPAN = 9;      // food ring radius span
const MAX_SPOT_TRIES = 200;       // spawn attempts before giving up (matches game.js)
const SANDBOX_SPOT_TRIES = 60;    // ring-spot attempts per food (matches game.js)
export const FLOOD_CAP = 48;      // worm#58: bounded flood-fill cap for openArea escape scoring (worm#64: exported so game.js's coil channel + harvest harness share ONE cap)

function isOccupied(state, x, y, z = 0) {
  const probe = { x, y, z };
  return state.worm.some(s => sameCell(s, probe))
    || state.rocks.some(r => sameCell(r, probe))
    || state.foods.some(f => sameCell(f, probe));
}

// Sandbox food spot: a ring around the head on non-blocked, unoccupied ground.
// Seeded draws only (angle, radius) so the spot is reproducible.
function sandboxFoodSpot(state, config, head) {
  const rng = state.rng;
  for (let t = 0; t < SANDBOX_SPOT_TRIES; t++) {
    const ang = rng.next() * Math.PI * 2;
    const r = SANDBOX_RING_MIN + rng.next() * SANDBOX_RING_SPAN;
    const x = head.x + Math.round(Math.cos(ang) * r);
    const y = head.y + Math.round(Math.sin(ang) * r);
    // Full world read (worm#61/#66/#83/#106): never under a block/pylon/slab —
    if (cellBlocked(config.seed, x, y, config.chron, config.obstacles, config.arch, config.ledger)) continue;
    if (isOccupied(state, x, y)) continue;
    return { x, y };
  }
  return null;
}

function pickFruitShape(rng, config) {
  const pool = config.fruits && config.fruits.length ? config.fruits : ["apple"];
  return pool[rng.nextInt(0, pool.length - 1)];
}

function makeFood(state, config, x, y, z = 0) {
  const f = { x, y, phase: state.rng.next() * Math.PI * 2, shape: pickFruitShape(state.rng, config) };
  if (isCube3D(config)) f.z = z;
  return f;
}

// Top the food pool up to the mode's target (drops the excess first). Sandbox
// uses the reachable ring; arena scatters uniformly. Mirrors game.js
// syncFoodCount but with seeded draws.
export function syncFoodCount(state, config) {
  const target = FOOD_COUNT[config.food] || 1;
  while (state.foods.length > target) state.foods.pop();
  if (config.sandbox) {
    const head = state.worm[0] || { x: 0, y: 0 };
    let tries = 0;
    while (state.foods.length < target && tries < MAX_SPOT_TRIES) {
      tries++;
      const spot = sandboxFoodSpot(state, config, head);
      if (spot) state.foods.push(makeFood(state, config, spot.x, spot.y));
    }
    return;
  }
  let tries = 0;
  const cube = isCube3D(config);
  while (state.foods.length < target && tries < MAX_SPOT_TRIES) {
    tries++;
    if (cube) {
      const spot = randomCube3DSpot(state.rng);
      if (!isOccupied(state, spot.x, spot.y, spot.z)) state.foods.push(makeFood(state, config, spot.x, spot.y, spot.z));
    } else {
      const x = Math.floor(state.rng.next() * COLS);
      const y = Math.floor(state.rng.next() * ROWS);
      if (!isOccupied(state, x, y)) state.foods.push(makeFood(state, config, x, y));
    }
  }
}

export function spawnRocks(state, config) {
  state.rocks = [];
  if (config.sandbox) return;          // infinite world: terrain blocks are the field
  state.rocks = layoutRocks(config.obstacles, state.worm);
}

// Next cell in direction dIdx. Sandbox is infinite (no wrap/bounds); arena
// WRAP wraps, SOLID/other clamp to the raw step (bounds are caught by
// isDanger). Mirrors game.js nextPos + renderer/src/game.rs next_pos.
export function nextPos(state, config, head, dIdx) {
  if (isCube3D(config)) {
    return stepCube3DPos(head, dIdx, config.walls === "WRAP");
  }
  const d = DIRS[dIdx] || DIRS[0];
  let nx = head.x + d.x;
  let ny = head.y + d.y;
  if (config.sandbox) return { x: nx, y: ny };
  if (config.walls === "WRAP") {
    nx = (nx + COLS) % COLS;
    ny = (ny + ROWS) % ROWS;
  }
  return { x: nx, y: ny };
}

// Self-collision: the tail tip is ignored (it moves away unless growing).
export function hitsBody(state, x, y, z = 0) {
  const probe = { x, y, z };
  for (let i = 0; i < state.worm.length - 1; i++) {
    if (sameCell(state.worm[i], probe)) return true;
  }
  return false;
}

// Lethal cell? Sandbox: terrain solidity (phase-through solids still kill on
// entry in the arena sense is NOT applied — sandbox only dies on self-collision,
// see stepWorld). Arena: out of bounds, rocks (ALWAYS solid), or body.
export function isDanger(state, config, pos) {
  if (config.sandbox) {
    // Chronicle-aware (World Scribe / worm#66): sensors see chronicle-decorated
    if (cellSolid(config.seed, pos.x, pos.y, config.chron, config.obstacles, config.arch, config.ledger)) return true;
  } else {
    if (isCube3D(config)) {
      if (isCube3DOutOfBounds(pos)) return true;
    } else if (pos.x < 0 || pos.x >= COLS || pos.y < 0 || pos.y >= ROWS) {
      return true;
    }
    if (state.rocks.some(r => sameCell(r, pos))) return true;
  }
  return hitsBody(state, pos.x, pos.y, pos.z || 0);
}

// ---- Collision / escape domains (worm#58, wired through worm#68) -----------
export function isLethal(state, config, pos) {
  if (!config.sandbox) {
    if (isCube3D(config)) {
      if (isCube3DOutOfBounds(pos)) return true;
    } else if (pos.x < 0 || pos.x >= COLS || pos.y < 0 || pos.y >= ROWS) {
      return true;
    }
    if (state.rocks.some(r => sameCell(r, pos))) return true;
  }
  return hitsBody(state, pos.x, pos.y, pos.z || 0);
}

// Nearest fruit to `head` (Manhattan), or null when the field is empty. Feeds
// the stuck guard's phase-aware escape steering (worm#58) and the sensors.
export function nearestFood(state, head) {
  let best = null;
  let bestDist = 1e9;
  for (const f of state.foods) {
    const d = Math.abs(f.x - head.x) + Math.abs(f.y - head.y) + Math.abs((f.z || 0) - (head.z || 0));
    if (d < bestDist) { bestDist = d; best = { x: f.x, y: f.y, z: f.z || 0 }; }
  }
  return best;
}

// Lethal-only probe for the stuck guard (worm#45, phase-aware since worm#58):
export function blockedAhead(state, config, head, dIdx, steps) {
  let p = head;
  for (let i = 0; i < steps; i++) p = nextPos(state, config, p, dIdx);
  return isLethal(state, config, p);
}

// Bounded self-body flood-fill (worm#58): how much NON-LETHAL space is reachable
export function openArea(state, config, head, dIdx) {
  const start = nextPos(state, config, head, dIdx);
  if (isLethal(state, config, start)) return 0;
  const cube = isCube3D(config);
  const dirs = cube ? 6 : 4;
  const keyOf = (p) => cube ? `${p.x},${p.y},${p.z || 0}` : `${p.x},${p.y}`;
  const seen = new Set([keyOf(start)]);
  const queue = [start];
  let reached = 0;
  while (queue.length > 0 && reached < FLOOD_CAP) {
    const p = queue.shift();
    reached++;
    for (let d = 0; d < dirs; d++) {
      const np = nextPos(state, config, p, d);
      const k = keyOf(np);
      if (seen.has(k) || isLethal(state, config, np)) continue;
      seen.add(k);
      queue.push(np);
    }
  }
  return reached;
}

function initialWorm(config) {
  if (config.sandbox) return [{ x: 0, y: 0 }, { x: -1, y: 0 }, { x: -2, y: 0 }, { x: -3, y: 0 }];
  if (isCube3D(config)) return cube3DInitialWorm();
  return [{ x: 10, y: 8 }, { x: 9, y: 8 }, { x: 8, y: 8 }, { x: 7, y: 8 }];
}

// Reset the worm + field to a fresh run WITHOUT re-seeding the rng (used for
// both the opening world and AI auto-respawn, so the stream stays continuous
// and reproducible). Mirrors game.js resetGame's world portion.
function resetField(state, config) {
  state.worm = initialWorm(config);
  state.dirIdx = 0;
  state.score = 0;
  state.foods = [];
  state.arena = createArenaState();
  spawnRocks(state, config);
  syncFoodCount(state, config);
}

/**
 * Create a fresh world from a config. The rng is seeded from `config.seed`, so
 * the same config always yields the same opening world.
 * @param {{seed:number, sandbox?:boolean, walls?:string, obstacles?:string, food?:string, fruits?:string[], aiMode?:boolean, endless?:boolean, arenaEffects?:boolean, theme?:string, chron?:any, arch?:any, ledger?:any}} config
 */
export function createWorld(config) {
  const state = {
    worm: [],
    dirIdx: 0,
    foods: [],
    rocks: [],
    score: 0,
    gameOver: false,
    tick: 0,
    arena: createArenaState(),
    rng: createRng(config.seed | 0 || 1),
  };
  resetField(state, config);
  return state;
}

/**
 * Advance the world one tick by applying `dir` to the head. Mutates `state`
 * in place (the live game passes its own state object) and returns the outcome
 * so callers can fire side effects (sfx, particles, chronicle events).
 *
 * Death handling: in `aiMode` the field auto-respawns (score resets, the rng
 * stream continues) so the page never dies; otherwise `gameOver` latches. This
 * mirrors game.js killWorm so a replay reproduces the exact life/death history.
 *
 * @param state @param config @param {number} dir
 * @returns {{moved:boolean, ate:boolean, died:boolean, respawned:boolean, atePos?:{x:number,y:number,z?:number}, deathPos?:{x:number,y:number}, effect?:{kind:string,label:string,duration?:number}}}
 */
export function stepWorld(state, config, dir) {
  if (state.gameOver) return { moved: false, ate: false, died: false, respawned: false };
  state.tick += 1;

  if (!config.sandbox && config.arenaEffects) advanceArena(state, config);

  // Sandbox: food left far behind the roaming head is re-homed onto a fresh
  // ring spot so there is always something reachable to chase (game.js parity).
  if (config.sandbox && state.worm.length) {
    const head = state.worm[0];
    for (const f of state.foods) {
      if (Math.abs(f.x - head.x) + Math.abs(f.y - head.y) > SANDBOX_REHOME_DIST) {
        const spot = sandboxFoodSpot(state, config, head);
        if (spot) { f.x = spot.x; f.y = spot.y; }
      }
    }
  }

  const next = nextPos(state, config, state.worm[0], dir);
  // Movement collision is the LETHAL domain (worm#58): sandbox terrain is
  const died = isLethal(state, config, next);

  if (died) {
    const deathPos = { x: state.worm[0].x, y: state.worm[0].y };
    if (config.aiMode) {
      resetField(state, config);
      return { moved: false, ate: false, died: true, respawned: true, deathPos };
    }
    state.gameOver = true;
    return { moved: false, ate: false, died: true, respawned: false, deathPos };
  }

  state.worm.unshift(next);
  const fIdx = state.foods.findIndex(f => sameCell(f, next));
  if (fIdx !== -1) {
    const food = state.foods[fIdx];
    state.foods.splice(fIdx, 1);
    state.score += 10 * scoreMultiplier(state);
    const effect = applyFruitEffect(state, config, food.shape);
    syncFoodCount(state, config);
    // Length cap (worm#99): endless runs (any mode) hold growth at
    if (config.endless && state.worm.length > ENDLESS_MAX_LENGTH) state.worm.pop();
    return { moved: true, ate: true, atePos: { x: next.x, y: next.y, z: next.z || 0 }, died: false, respawned: false, effect };
  }
  if (state.arena && state.arena.growthBonus > 0) state.arena.growthBonus -= 1;
  else state.worm.pop();
  return { moved: true, ate: false, died: false, respawned: false };
}

/**
 * Replay a chronicle's recorded headings from Tick 0 and return the world state
 * at `targetTick`. This is the scrubber's engine: deterministic by
 * construction (seeded createWorld + pure stepWorld + recorded headings).
 * @param config @param {number[]} dirs @param {number} targetTick
 */
export function replayTo(config, dirs, targetTick) {
  const state = createWorld(config);
  const n = Math.min(targetTick, dirs.length);
  for (let t = 0; t < n; t++) stepWorld(state, config, dirs[t]);
  return state;
}
