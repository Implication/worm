// Pure 3D grid/cube arena geometry, movement, 3D flood-fill, and anti-spin pilot.
// CUBE3D spans the entire 22x16 arena footprint (x: 0..21, y: 0..15) with 10
// vertical layers (z: 0..9) so the whole arena is the 3D box.

import { COLS, ROWS } from "./data.js";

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

// Deterministic 3D flood-fill + anti-spin pilot for CUBE3D (until dedicated
// 3D MLP weights are trained in a follow-up issue).
export function chooseCube3DDir(state, config, isLethalFn) {
  if (!state.worm || !state.worm.length) return state.dirIdx || 0;
  const head = state.worm[0];
  const curDir = state.dirIdx || 0;
  const wrap = config.walls === "WRAP";
  const wx = CUBE3D_BOUNDS.xMax - CUBE3D_BOUNDS.xMin + 1;
  const wy = CUBE3D_BOUNDS.yMax - CUBE3D_BOUNDS.yMin + 1;
  const wz = CUBE3D_BOUNDS.zMax - CUBE3D_BOUNDS.zMin + 1;

  // Pick nearest reachable fruit strictly inside CUBE3D_BOUNDS.
  let target = null;
  let bestFoodDist = Infinity;
  for (const f of state.foods || []) {
    if (isCube3DOutOfBounds(f)) continue;
    const dx = wrap ? Math.abs(wrapDelta(f.x - head.x, wx)) : Math.abs(f.x - head.x);
    const dy = wrap ? Math.abs(wrapDelta(f.y - head.y, wy)) : Math.abs(f.y - head.y);
    const dz = wrap ? Math.abs(wrapDelta((f.z || 0) - (head.z || 0), wz)) : Math.abs((f.z || 0) - (head.z || 0));
    const d = dx + dy + dz;
    if (d < bestFoodDist) { bestFoodDist = d; target = f; }
  }

  // Track recent head cells since last score change to break any 3D loops.
  const arena = state.arena;
  let recent = null;
  if (arena) {
    if (!arena._cubeRecent) arena._cubeRecent = [];
    if (arena._cubeScore !== state.score) {
      arena._cubeScore = state.score;
      arena._cubeRecent.length = 0;
    }
    const hKey = `${head.x},${head.y},${head.z || 0}`;
    arena._cubeRecent.push(hKey);
    if (arena._cubeRecent.length > 18) arena._cubeRecent.shift();
    recent = arena._cubeRecent;
  }

  let bestDir = curDir;
  let bestScore = -Infinity;

  for (let d = 0; d < 6; d++) {
    if (isOppositeDir3D(curDir, d)) continue;
    const np = stepCube3DPos(head, d, wrap);
    if (isLethalFn(state, config, np)) continue;

    const area = openArea3D(state, config, head, d, isLethalFn);
    let score = (area / CUBE3D_FLOOD_CAP) * 18.0;
    if (area < 6) score -= 20.0;

    if (target) {
      const dx = wrap ? Math.abs(wrapDelta(target.x - np.x, wx)) : Math.abs(target.x - np.x);
      const dy = wrap ? Math.abs(wrapDelta(target.y - np.y, wy)) : Math.abs(target.y - np.y);
      const dz = wrap ? Math.abs(wrapDelta((target.z || 0) - np.z, wz)) : Math.abs((target.z || 0) - np.z);
      score -= (dx + dy + dz) * 1.6;
    }

    if (recent && recent.includes(`${np.x},${np.y},${np.z}`)) {
      score -= 6.5;
    }
    if (d === curDir) score += 0.25;

    if (score > bestScore) {
      bestScore = score;
      bestDir = d;
    }
  }
  return bestDir;
}
