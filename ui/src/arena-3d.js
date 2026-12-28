// Pure 3D grid/cube arena geometry, movement, and deterministic 3D AI pilot.
// Coordinates reuse the existing (x, y) horizontal board plane and add z (0..7)
// as the vertical elevation layer so 2D/3D renderers and replays stay unified.

export const CUBE3D_BOUNDS = Object.freeze({
  xMin: 5, xMax: 16,
  yMin: 2, yMax: 13,
  zMin: 0, zMax: 7,
});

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
    { x: 10, y: 7, z: 1 },
    { x: 9, y: 7, z: 1 },
    { x: 8, y: 7, z: 1 },
    { x: 7, y: 7, z: 1 },
  ];
}

// Sculpted floating 3D corner trusses and mid-air blocks inside the cube.
// Leaves the center spawn corridor open and readable.
export function cube3DRocks() {
  const rocks = [];
  const corners = [
    [7, 4], [14, 4], [7, 11], [14, 11],
  ];
  for (const [x, y] of corners) {
    rocks.push({ x, y, z: 2 }, { x, y, z: 5 });
  }
  // Floating central crown nodes at high altitude (z = 4) and low pedestals (z = 1)
  rocks.push(
    { x: 10, y: 4, z: 4 }, { x: 11, y: 4, z: 4 },
    { x: 10, y: 11, z: 4 }, { x: 11, y: 11, z: 4 },
    { x: 7, y: 7, z: 4 }, { x: 14, y: 8, z: 4 },
  );
  return rocks;
}

export function randomCube3DSpot(rng) {
  const x = CUBE3D_BOUNDS.xMin + Math.floor(rng.next() * (CUBE3D_BOUNDS.xMax - CUBE3D_BOUNDS.xMin + 1));
  const y = CUBE3D_BOUNDS.yMin + Math.floor(rng.next() * (CUBE3D_BOUNDS.yMax - CUBE3D_BOUNDS.yMin + 1));
  const z = CUBE3D_BOUNDS.zMin + Math.floor(rng.next() * (CUBE3D_BOUNDS.zMax - CUBE3D_BOUNDS.zMin + 1));
  return { x, y, z };
}

// Deterministic 3D AI pilot for CUBE3D: evaluates all 5 non-reversing directions,
// rejects lethal cells, favors open 3D space (avoiding dead-ends), and steers
// smoothly in X/Y/Z toward the nearest 3D fruit.
export function chooseCube3DDir(state, config, isLethalFn) {
  if (!state.worm || !state.worm.length) return state.dirIdx || 0;
  const head = state.worm[0];
  const curDir = state.dirIdx || 0;
  const wrap = config.walls === "WRAP";

  let target = null;
  let bestFoodDist = Infinity;
  for (const f of state.foods || []) {
    const d = Math.abs(f.x - head.x) + Math.abs(f.y - head.y) + Math.abs((f.z || 0) - (head.z || 0));
    if (d < bestFoodDist) { bestFoodDist = d; target = f; }
  }

  let bestDir = curDir;
  let bestScore = -Infinity;

  for (let d = 0; d < 6; d++) {
    if (isOppositeDir3D(curDir, d)) continue;
    const np = stepCube3DPos(head, d, wrap);
    if (isLethalFn(state, config, np)) continue;

    // Count free 1-step exits from np so we don't dive into a 3D corner trap.
    let exits = 0;
    for (let nd = 0; nd < 6; nd++) {
      if (isOppositeDir3D(d, nd)) continue;
      const n2 = stepCube3DPos(np, nd, wrap);
      if (!isLethalFn(state, config, n2)) exits++;
    }

    let score = exits * 3.5;
    if (target) {
      const dist = Math.abs(target.x - np.x) + Math.abs(target.y - np.y) + Math.abs((target.z || 0) - (np.z || 0));
      score -= dist * 1.4;
    }
    // Slight preference to keep momentum when scores tie so movement looks fluid.
    if (d === curDir) score += 0.35;
    // Slight center bias when no food is present.
    if (!target) {
      const cx = (CUBE3D_BOUNDS.xMin + CUBE3D_BOUNDS.xMax) * 0.5;
      const cy = (CUBE3D_BOUNDS.yMin + CUBE3D_BOUNDS.yMax) * 0.5;
      const cz = (CUBE3D_BOUNDS.zMin + CUBE3D_BOUNDS.zMax) * 0.5;
      score -= (Math.abs(np.x - cx) + Math.abs(np.y - cy) + Math.abs((np.z || 0) - cz)) * 0.15;
    }

    if (score > bestScore) {
      bestScore = score;
      bestDir = d;
    }
  }
  return bestDir;
}
