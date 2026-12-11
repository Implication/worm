// Deterministic world simulation (worm#68).
//
// This module is the SINGLE SOURCE OF TRUTH for how a worm world advances one
// tick. The live game (game.js) drives it, and the Timeline Scrubber replays it
// from the chronicle's recorded headings — so the world you scrub to is, by
// construction, the world that actually ran. There is no second copy of the
// movement/collision/food logic to drift out of sync.
//
// Why a separate pure module:
//   * Determinism: every random draw (food placement, fruit shape, sandbox
//     re-homing) comes from the seeded splitmix64 `rng.js` stream, never
//     Math.random(). Same seed + same headings => byte-identical Tick N.
//   * Testability: no DOM, no WASM, no three.js. `node --test` exercises the
//     exact step function the browser runs (ui/test/sim.test.mjs).
//   * Parity with the Rust client: the arena/sandbox collision + wrap rules
//     mirror renderer/src/game.rs step() (and the JS arena the Rust client
//     reimplements), so a chronicle replayed here matches the Rust tick log.
//
// The world state is a plain object shaped like the live `game` object's world
// fields (worm/foods/rocks/score/dirIdx/gameOver/tick/rng), so game.js can pass
// its own state straight in and keep reading the same fields it always has.
//
// Chronicle awareness (World Scribe / worm#66): the world config carries a live
// reference to the chronicle (`config.chron`). Sensors (isDanger) read it so the
// AI sees chronicle-decorated cells as solid, exactly like game.js. Food
// placement deliberately stays on BASE terrain, so a replay reproduces the run
// faithfully even as the persistent chronicle keeps growing underneath it.
// Ledger awareness (World Mutation Ledger / worm#106): the config also carries
// `config.ledger` — sensors, phasing and food placement see ledger-built
// structures as terrain, exactly like the renderer streams them.

import { COLS, ROWS, DIRS, FOOD_COUNT, ENDLESS_MAX_LENGTH } from "./data.js";
import { cellSolid, cellBlocked } from "./sandbox.js";
import { createRng } from "./rng.js";

// Arena MAZE pillars (game.js spawnRocks): clean symmetric columns that never
// trap the centre spawn. Copied verbatim so arena MAZE matches the old world.
const MAZE_ROCKS = [
  { x: 5, y: 4 }, { x: 5, y: 5 }, { x: 5, y: 10 }, { x: 5, y: 11 },
  { x: 16, y: 4 }, { x: 16, y: 5 }, { x: 16, y: 10 }, { x: 16, y: 11 },
  { x: 10, y: 3 }, { x: 11, y: 3 }, { x: 10, y: 12 }, { x: 11, y: 12 },
];

const SANDBOX_REHOME_DIST = 22;   // manhattan distance past which sandbox food re-homes
const SANDBOX_RING_MIN = 3;       // food ring inner radius
const SANDBOX_RING_SPAN = 9;      // food ring radius span
const MAX_SPOT_TRIES = 200;       // spawn attempts before giving up (matches game.js)
const SANDBOX_SPOT_TRIES = 60;    // ring-spot attempts per food (matches game.js)
export const FLOOD_CAP = 48;      // worm#58: bounded flood-fill cap for openArea escape scoring (worm#64: exported so game.js's coil channel + harvest harness share ONE cap)

function isOccupied(state, x, y) {
  return state.worm.some(s => s.x === x && s.y === y)
    || state.rocks.some(r => r.x === x && r.y === y)
    || state.foods.some(f => f.x === x && f.y === y);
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
    // district structures, ledger-built/mutated towers and generated spec
    // towers all count as terrain (same read the renderer draws and sensors
    // avoid). Chronicle overlays no longer stamp terrain (worm#106 retired the
    // destructive voxel piles); only boulevards remain, and they clear.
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

function makeFood(state, config, x, y) {
  return { x, y, phase: state.rng.next() * Math.PI * 2, shape: pickFruitShape(state.rng, config) };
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
  while (state.foods.length < target && tries < MAX_SPOT_TRIES) {
    tries++;
    const x = Math.floor(state.rng.next() * COLS);
    const y = Math.floor(state.rng.next() * ROWS);
    if (!isOccupied(state, x, y)) state.foods.push(makeFood(state, config, x, y));
  }
}

export function spawnRocks(state, config) {
  state.rocks = [];
  if (config.sandbox) return;          // infinite world: terrain blocks are the field
  if (config.obstacles !== "MAZE") return;
  for (const c of MAZE_ROCKS) {
    if (!state.worm.some(s => s.x === c.x && s.y === c.y)) state.rocks.push({ x: c.x, y: c.y });
  }
}

// Next cell in direction dIdx. Sandbox is infinite (no wrap/bounds); arena
// WRAP wraps, SOLID/other clamp to the raw step (bounds are caught by
// isDanger). Mirrors game.js nextPos + renderer/src/game.rs next_pos.
export function nextPos(state, config, head, dIdx) {
  let nx = head.x + DIRS[dIdx].x;
  let ny = head.y + DIRS[dIdx].y;
  if (config.sandbox) return { x: nx, y: ny };
  if (config.walls === "WRAP") {
    nx = (nx + COLS) % COLS;
    ny = (ny + ROWS) % ROWS;
  }
  return { x: nx, y: ny };
}

// Self-collision: the tail tip is ignored (it moves away unless growing).
export function hitsBody(state, x, y) {
  for (let i = 0; i < state.worm.length - 1; i++) {
    if (state.worm[i].x === x && state.worm[i].y === y) return true;
  }
  return false;
}

// Lethal cell? Sandbox: terrain solidity (phase-through solids still kill on
// entry in the arena sense is NOT applied — sandbox only dies on self-collision,
// see stepWorld). Arena: out of bounds, rocks, or body.
export function isDanger(state, config, pos) {
  if (config.sandbox) {
    // Chronicle-aware (World Scribe / worm#66): sensors see chronicle-decorated
    // cells as solid, matching game.js isDanger. Food placement stays on base
    // terrain, so a replay is unaffected by chronicle drift.
    // District-aware (worm#61): sensors read the same world the renderer
    // streams (Obstacles preset included) — no phantom walls over carved
    // avenues, no blind spots where district towers stand.
    // Architecture-aware (worm#83): generated spec structures are terrain
    // too — sensors see exactly what the renderer streams. Ledger-aware
    // (worm#106): ledger-built/mutated structures are terrain like any block.
    if (cellSolid(config.seed, pos.x, pos.y, config.chron, config.obstacles, config.arch, config.ledger)) return true;
  } else {
    if (pos.x < 0 || pos.x >= COLS || pos.y < 0 || pos.y >= ROWS) return true;
    if (state.rocks.some(r => r.x === pos.x && r.y === pos.y)) return true;
  }
  return hitsBody(state, pos.x, pos.y);
}

// ---- Collision / escape domains (worm#58, wired through worm#68) -----------
// LETHAL — kills on contact and is the ONLY thing movement + the stuck-guard
// escape probe report. Sandbox: self-body only (terrain is phase-through).
// Arena: bounds walls, rocks, self-body. This is the single source shared by
// stepWorld's movement check and the escape steering, so a replay's collision
// is exactly the collision the live run applied.
export function isLethal(state, config, pos) {
  if (!config.sandbox) {
    if (pos.x < 0 || pos.x >= COLS || pos.y < 0 || pos.y >= ROWS) return true;
    if (state.rocks.some(r => r.x === pos.x && r.y === pos.y)) return true;
  }
  return hitsBody(state, pos.x, pos.y);
}

// Nearest fruit to `head` (Manhattan), or null when the field is empty. Feeds
// the stuck guard's phase-aware escape steering (worm#58) and the sensors.
export function nearestFood(state, head) {
  let best = null;
  let bestDist = 1e9;
  for (const f of state.foods) {
    const d = Math.abs(f.x - head.x) + Math.abs(f.y - head.y);
    if (d < bestDist) { bestDist = d; best = { x: f.x, y: f.y }; }
  }
  return best;
}

// Lethal-only probe for the stuck guard (worm#45, phase-aware since worm#58):
// is the cell `steps` ahead of `head` in direction `dIdx` LETHAL (bounds/rocks/
// body)? Reuses nextPos so WRAP/SOLID coordinate rules stay in one place.
// Phaseable matter is deliberately NOT reported: movement phases through it, so
// escape headings stay free to punch straight through phase-zone blocks toward
// the fruit.
export function blockedAhead(state, config, head, dIdx, steps) {
  let p = head;
  for (let i = 0; i < steps; i++) p = nextPos(state, config, p, dIdx);
  return isLethal(state, config, p);
}

// Bounded self-body flood-fill (worm#58): how much NON-LETHAL space is reachable
// from the cell ahead of `head` in direction `dIdx`? BFS over lethal-free cells
// (phaseable terrain included — the worm moves through it), capped at FLOOD_CAP
// so the score stays cheap during escapes. A heading that coils into the worm's
// own body reaches far less area; the guard uses the score only to break
// fruit-alignment ties.
export function openArea(state, config, head, dIdx) {
  const start = nextPos(state, config, head, dIdx);
  if (isLethal(state, config, start)) return 0;
  const seen = new Set([`${start.x},${start.y}`]);
  const queue = [start];
  let reached = 0;
  while (queue.length > 0 && reached < FLOOD_CAP) {
    const p = queue.shift();
    reached++;
    for (let d = 0; d < 4; d++) {
      const np = nextPos(state, config, p, d);
      const k = `${np.x},${np.y}`;
      if (seen.has(k) || isLethal(state, config, np)) continue;
      seen.add(k);
      queue.push(np);
    }
  }
  return reached;
}

function initialWorm(config) {
  return config.sandbox
    ? [{ x: 0, y: 0 }, { x: -1, y: 0 }, { x: -2, y: 0 }, { x: -3, y: 0 }]
    : [{ x: 10, y: 8 }, { x: 9, y: 8 }, { x: 8, y: 8 }, { x: 7, y: 8 }];
}

// Reset the worm + field to a fresh run WITHOUT re-seeding the rng (used for
// both the opening world and AI auto-respawn, so the stream stays continuous
// and reproducible). Mirrors game.js resetGame's world portion.
function resetField(state, config) {
  state.worm = initialWorm(config);
  state.dirIdx = 0;
  state.score = 0;
  state.foods = [];
  spawnRocks(state, config);
  syncFoodCount(state, config);
}

/**
 * Create a fresh world from a config. The rng is seeded from `config.seed`, so
 * the same config always yields the same opening world.
 * @param {{seed:number, sandbox?:boolean, walls?:string, obstacles?:string, food?:string, fruits?:string[], aiMode?:boolean, endless?:boolean, chron?:any}} config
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
 * @returns {{moved:boolean, ate:boolean, died:boolean, respawned:boolean, atePos?:{x:number,y:number}, deathPos?:{x:number,y:number}}}
 */
export function stepWorld(state, config, dir) {
  if (state.gameOver) return { moved: false, ate: false, died: false, respawned: false };
  state.tick += 1;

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
  // phase-THROUGH (only self-collision kills); the arena adds bounds + rocks.
  // isLethal is the single source — the stuck guard's escape probe reads it too,
  // so a replay's collision is exactly the collision the live run applied.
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
  const fIdx = state.foods.findIndex(f => f.x === next.x && f.y === next.y);
  if (fIdx !== -1) {
    state.foods.splice(fIdx, 1);
    state.score += 10;
    syncFoodCount(state, config);
    // Length cap (worm#99): endless runs (any mode) hold growth at
    // ENDLESS_MAX_LENGTH — the fruit still scored above, but the tail pops
    // anyway (no growth). LLM-mode overgrowth is capped in game.js's moveHead
    // (the llmDrive path bypasses this function); this gate covers the endless
    // sim/replay path, so a scrubbed endless run stays capped too.
    if (config.endless && state.worm.length > ENDLESS_MAX_LENGTH) state.worm.pop();
    return { moved: true, ate: true, atePos: { x: next.x, y: next.y }, died: false, respawned: false };
  }
  state.worm.pop();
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
