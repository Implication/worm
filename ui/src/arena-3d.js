// Pure 3D grid/cube arena geometry, movement, 3D flood-fill, and anti-spin pilot.
// CUBE3D spans the entire 22x16 arena footprint (x: 0..21, y: 0..15) with 10
// vertical layers (z: 0..9) so the whole arena is the 3D box.

import { COLS, ROWS } from "./data.js";
import { runCube3DPilotStep } from "./cube3d-pilot.js";

export const CUBE3D_BOUNDS = Object.freeze({
  xMin: 0, xMax: COLS - 1,
  yMin: 0, yMax: ROWS - 1,
  zMin: 0, zMax: 9,
});

export const CUBE3D_FLOOD_CAP = 48;

// 0..3 match data.js DIRS (+X, +Y, -X, -Y); 4 = +Z (up), 5 = -Z (down).
export const DIRS_3D = Object.freeze([
  { x: 1, y: 0, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: -1, y: 0, z: 0 },
  { x: 0, y: -1, z: 0 },
  { x: 0, y: 0, z: 1 },
  { x: 0, y: 0, z: -1 },
]);

export function isCube3D(config) {
  return !!(config && !config.sandbox && config.obstacles === "CUBE3D");
}

export function sameCell(a, b) {
  return a.x === b.x && a.y === b.y && (a.z || 0) === (b.z || 0);
}

export function isOppositeDir3D(a, b) {
  return (a === 0 && b === 2) || (a === 2 && b === 0)
    || (a === 1 && b === 3) || (a === 3 && b === 1)
    || (a === 4 && b === 5) || (a === 5 && b === 4);
}

export function isCube3DOutOfBounds(pos) {
  const z = pos.z || 0;
  return pos.x < CUBE3D_BOUNDS.xMin || pos.x > CUBE3D_BOUNDS.xMax
    || pos.y < CUBE3D_BOUNDS.yMin || pos.y > CUBE3D_BOUNDS.yMax
    || z < CUBE3D_BOUNDS.zMin || z > CUBE3D_BOUNDS.zMax;
}

export function stepCube3DPos(pos, dIdx, wrap) {
  const d = DIRS_3D[dIdx] || DIRS_3D[0];
  let nx = pos.x + d.x;
  let ny = pos.y + d.y;
  let nz = (pos.z || 0) + d.z;
  if (wrap) {
    const wx = CUBE3D_BOUNDS.xMax - CUBE3D_BOUNDS.xMin + 1;
    const wy = CUBE3D_BOUNDS.yMax - CUBE3D_BOUNDS.yMin + 1;
    const wz = CUBE3D_BOUNDS.zMax - CUBE3D_BOUNDS.zMin + 1;
    nx = CUBE3D_BOUNDS.xMin + ((nx - CUBE3D_BOUNDS.xMin + wx) % wx);
    ny = CUBE3D_BOUNDS.yMin + ((ny - CUBE3D_BOUNDS.yMin + wy) % wy);
    nz = CUBE3D_BOUNDS.zMin + ((nz - CUBE3D_BOUNDS.zMin + wz) % wz);
  }
  return { x: nx, y: ny, z: nz };
}

export function cube3DInitialWorm() {
  return [
    { x: 10, y: 8, z: 2 },
    { x: 9, y: 8, z: 2 },
    { x: 8, y: 8, z: 2 },
    { x: 7, y: 8, z: 2 },
  ];
}

// Sculpted 3D obstacles distributed across the full 22x16x10 arena volume,
// keeping the spawn corridor (x=7..11, y=8, z=2) open.
export function cube3DRocks() {
  const rocks = [];
  const corners = [
    [4, 3], [17, 3], [4, 12], [17, 12],
  ];
  for (const [x, y] of corners) {
    rocks.push({ x, y, z: 2 }, { x, y, z: 6 });
  }
  rocks.push(
    { x: 10, y: 3, z: 5 }, { x: 11, y: 3, z: 5 },
    { x: 10, y: 12, z: 5 }, { x: 11, y: 12, z: 5 },
    { x: 5, y: 7, z: 4 }, { x: 16, y: 8, z: 4 },
    { x: 10, y: 6, z: 7 }, { x: 11, y: 9, z: 7 },
  );
  return rocks;
}

export function randomCube3DSpot(rng) {
  const next = typeof rng === "function" ? rng : () => rng.next();
  const x = CUBE3D_BOUNDS.xMin + Math.floor(next() * (CUBE3D_BOUNDS.xMax - CUBE3D_BOUNDS.xMin + 1));
  const y = CUBE3D_BOUNDS.yMin + Math.floor(next() * (CUBE3D_BOUNDS.yMax - CUBE3D_BOUNDS.yMin + 1));
  const z = CUBE3D_BOUNDS.zMin + Math.floor(next() * (CUBE3D_BOUNDS.zMax - CUBE3D_BOUNDS.zMin + 1));
  return { x, y, z };
}

// Bounded 3D BFS flood-fill from the neighbor in direction dIdx so the AI
// avoids diving into 3D dead-end cavities.
export function openArea3D(state, config, head, dIdx, isLethalFn) {
  const wrap = config.walls === "WRAP";
  const start = stepCube3DPos(head, dIdx, wrap);
  if (isLethalFn(state, config, start)) return 0;
  const seen = new Set([`${start.x},${start.y},${start.z}`]);
  const queue = [start];
  let qi = 0;
  while (qi < queue.length && seen.size < CUBE3D_FLOOD_CAP) {
    const p = queue[qi++];
    for (let d = 0; d < 6; d++) {
      const np = stepCube3DPos(p, d, wrap);
      const k = `${np.x},${np.y},${np.z}`;
      if (seen.has(k) || isLethalFn(state, config, np)) continue;
      seen.add(k);
      queue.push(np);
    }
  }
  return seen.size;
}

function wrapDelta(delta, span) {
  let d = delta;
  if (d > span / 2) d -= span;
  else if (d < -span / 2) d += span;
  return d;
}

function cube3DSpans() {
  return [
    CUBE3D_BOUNDS.xMax - CUBE3D_BOUNDS.xMin + 1,
    CUBE3D_BOUNDS.yMax - CUBE3D_BOUNDS.yMin + 1,
    CUBE3D_BOUNDS.zMax - CUBE3D_BOUNDS.zMin + 1,
  ];
}

function nearestCube3DFood(state, config, head) {
  const wrap = config.walls === "WRAP";
  const spans = cube3DSpans();
  let target = null;
  let bestDist = Infinity;
  for (const food of state.foods || []) {
    if (isCube3DOutOfBounds(food)) continue;
    const delta = [food.x - head.x, food.y - head.y, (food.z || 0) - (head.z || 0)];
    if (wrap) {
      for (let axis = 0; axis < 3; axis++) delta[axis] = wrapDelta(delta[axis], spans[axis]);
    }
    const distance = Math.abs(delta[0]) + Math.abs(delta[1]) + Math.abs(delta[2]);
    if (distance < bestDist) {
      bestDist = distance;
      target = { food, delta, distance };
    }
  }
  return target;
}

/**
 * Absolute-direction sensor contract shared with train/build_cube3d_brain.py.
 * Indexes 0..5 are danger, 6..11 normalized flood-fill open area, and
 * 12..17 the signed L1-normalized wrap-aware fruit direction projection.
 */
export function computeCube3DSensors(state, config, isLethalFn) {
  if (!state.worm || !state.worm.length) return new Array(18).fill(0);
  const head = state.worm[0];
  const wrap = config.walls === "WRAP";
  const sensors = new Array(18).fill(0);
  for (let d = 0; d < 6; d++) {
    const next = stepCube3DPos(head, d, wrap);
    sensors[d] = isLethalFn(state, config, next) ? 1 : 0;
    sensors[6 + d] = Math.fround(Math.min(1, openArea3D(state, config, head, d, isLethalFn) / CUBE3D_FLOOD_CAP));
  }
  const target = nearestCube3DFood(state, config, head);
  if (target && target.distance > 0) {
    for (let d = 0; d < 6; d++) {
      const direction = DIRS_3D[d];
      const delta = [direction.x, direction.y, direction.z];
      const projection = (delta[0] * target.delta[0] + delta[1] * target.delta[1]
        + delta[2] * target.delta[2]) / target.distance;
      sensors[12 + d] = Math.fround(projection);
    }
  }
  return sensors;
}

function recentCube3DCells(state, head) {
  const arena = state.arena;
  if (!arena) return null;
  if (!arena._cubeRecent) arena._cubeRecent = [];
  if (arena._cubeScore !== state.score) {
    arena._cubeScore = state.score;
    arena._cubeRecent.length = 0;
  }
  const key = `${head.x},${head.y},${head.z || 0}`;
  arena._cubeRecent.push(key);
  if (arena._cubeRecent.length > 18) arena._cubeRecent.shift();
  return arena._cubeRecent;
}

// Lightweight safety and loop-breaker fallback. It is deliberately smaller
// than the old heuristic and is used only when the MLP choice is unsafe or
// would re-enter a recently visited cell.
function cube3DFallbackDir(state, config, isLethalFn, recent, target) {
  const head = state.worm[0];
  const curDir = state.dirIdx || 0;
  const wrap = config.walls === "WRAP";
  const spans = cube3DSpans();
  let bestDir = curDir;
  let bestKey = null;
  for (let d = 0; d < 6; d++) {
    if (isOppositeDir3D(curDir, d)) continue;
    const next = stepCube3DPos(head, d, wrap);
    if (isLethalFn(state, config, next)) continue;
    const area = openArea3D(state, config, head, d, isLethalFn) / CUBE3D_FLOOD_CAP;
    let distance = 0;
    if (target) {
      const delta = [target.food.x - next.x, target.food.y - next.y, (target.food.z || 0) - (next.z || 0)];
      if (wrap) {
        for (let axis = 0; axis < 3; axis++) delta[axis] = wrapDelta(delta[axis], spans[axis]);
      }
      distance = Math.abs(delta[0]) + Math.abs(delta[1]) + Math.abs(delta[2]);
    }
    const key = `${next.x},${next.y},${next.z || 0}`;
    const candidate = [!recent?.includes(key), area * 5 - distance * 1.8, area, -d];
    if (!bestKey || candidate[0] > bestKey[0]
      || (candidate[0] === bestKey[0] && candidate[1] > bestKey[1])
      || (candidate[0] === bestKey[0] && candidate[1] === bestKey[1] && candidate[2] > bestKey[2])
      || (candidate[0] === bestKey[0] && candidate[1] === bestKey[1]
        && candidate[2] === bestKey[2] && candidate[3] > bestKey[3])) {
      bestKey = candidate;
      bestDir = d;
    }
  }
  return bestDir;
}

// Deterministic 3D MLP pilot with a bounded loop-breaker fallback.
export function chooseCube3DDir(state, config, isLethalFn) {
  if (!state.worm || !state.worm.length) return state.dirIdx || 0;
  const head = state.worm[0];
  const curDir = state.dirIdx || 0;
  const recent = recentCube3DCells(state, head);
  const target = nearestCube3DFood(state, config, head);
  const sensors = computeCube3DSensors(state, config, isLethalFn);
  const action = runCube3DPilotStep(sensors).action;
  const next = stepCube3DPos(head, action, config.walls === "WRAP");
  const key = `${next.x},${next.y},${next.z || 0}`;
  if (!isOppositeDir3D(curDir, action) && !isLethalFn(state, config, next)
      && !recent?.includes(key)) return action;
  return cube3DFallbackDir(state, config, isLethalFn, recent, target);
}
