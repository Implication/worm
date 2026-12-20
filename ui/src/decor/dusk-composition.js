import { P, VALLEY, TERRACES, GRAVES, TREES, DUSK_BACKDROP_ANGLE, DUSK_APPROACH_ANGLE } from "./dusk-tables.js";

export const ISLAND = Object.freeze({
  half: 35,
  step: 3,
  size: 3.4,
  underlaySize: 40,
  reach: 38,
  valleyY: -14,
});

/** A barely visible swell; the hill records supply the larger rolling forms. */
export function duskGroundRise(x, z) {
  const radius = Math.hypot(x, z);
  if (radius <= 58) return 0;
  return Math.min(0.18, (radius - 58) / 80 * 0.18);
}

export const DUSK_WORLD_REACH = 170;
const FAR_PLAIN = Object.freeze({ step: 16, size: 16.4 });

/** Retain valley haze as the free camera pulls back. */
export function duskWideFogScale(distance) {
  const wide = Math.max(0, Math.min(1, (distance - 60) / 85));
  return 0.08 + 0.92 * Math.pow(1 - wide, 1.5);
}

const BOARD_X = 10.5;
const BOARD_Z = 7.5;
const DIRECTIONS = Object.freeze({
  N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0],
});

function hash2(x, z) {
  return ((x * 73856093) ^ (z * 19349663)) >>> 0;
}

export function insideIsland(x, z) {
  const angle = Math.atan2(z, x);
  const radius = 32.5 + 4.2 * Math.sin(angle * 2 + 0.4)
    + 2.0 * Math.cos(angle * 5 - 0.7) + Math.sin(angle * 7 + 1.1);
  const edge = Math.max(29, Math.min(36, radius));
  return Math.hypot(x, z) <= edge;
}

function overlapsBoard(x, z, half) {
  return Math.abs(x) - half <= BOARD_X && Math.abs(z) - half <= BOARD_Z;
}

function islandCells() {
  const cells = [];
  for (let x = -ISLAND.half; x <= ISLAND.half; x += ISLAND.step) {
    for (let z = -ISLAND.half; z <= ISLAND.half; z += ISLAND.step) {
      if (!insideIsland(x, z)) continue;
      // The grid makes a voxel edge; the radial curve avoids a square ring.
      const edge = Object.values(DIRECTIONS).some(([dx, dz]) =>
        !insideIsland(x + dx * ISLAND.step, z + dz * ISLAND.step));
      if (edge && x !== 0 && z !== 0 && hash2(x, z) % 11 === 0) continue;
      cells.push([x, z]);
    }
  }
  return cells;
}

export function islandSlabs() {
  const out = [];
  for (const [x, z] of islandCells()) {
    if (overlapsBoard(x, z, ISLAND.size / 2)) continue;
    out.push({ x, z, size: ISLAND.size, far: false });
  }
  out.push({ x: 0, z: 0, size: ISLAND.underlaySize, far: true,
    underlay: true, y: -1.51, height: 1 });
  return out;
}

export function innerDetailRecords() {
  const out = [];
  for (const slab of islandSlabs()) {
    if (slab.underlay) continue;
    const h = hash2(slab.x + 31, slab.z - 17);
    if (h % 17 !== 0 && h % 11 !== 0) continue;
    const x = slab.x + ((h >>> 4) % 5 - 2) * 0.18;
    const z = slab.z + ((h >>> 9) % 5 - 2) * 0.18;
    if (!insideIsland(x, z)) continue;
    if (TERRACES.some((t) => Math.abs(x - t.x) <= t.w / 2 + 0.8
      && Math.abs(z - t.z) <= t.d / 2 + 0.8)) continue;
    if (GRAVES.some(([gx, gz]) => Math.hypot(x - gx, z - gz) < 2.0)) continue;
    if (TREES.some(([tx, tz]) => Math.hypot(x - tx, z - tz) < 2.8)) continue;
    const tree = h % 17 === 0;
    out.push({
      type: tree ? "tree" : "grave", x, y: 0, z,
      ry: ((h >>> 13) % 360) * Math.PI / 180,
      s: 0.85 + ((h >>> 18) % 40) / 100,
      kind: tree ? ["cypress", "willow", "bare"][h % 3]
        : ["headstone", "cross", "crypt"][h % 3],
    });
  }
  return out;
}

export function terraceCourseRecords(t) {
  const courses = 4;
  const expansion = 2.25;
  const clearance = 0.5;
  const h = t.y / courses;
  const left = t.x - t.w / 2, right = t.x + t.w / 2;
  const north = t.z - t.d / 2, south = t.z + t.d / 2;
  const fit = (gap) => Math.max(0, Math.min(expansion, gap - clearance));
  const westReach = left >= BOARD_X ? fit(left - BOARD_X) : expansion;
  const eastReach = right <= -BOARD_X ? fit(-BOARD_X - right) : expansion;
  const northReach = north >= BOARD_Z ? fit(north - BOARD_Z) : expansion;
  const southReach = south <= -BOARD_Z ? fit(-BOARD_Z - south) : expansion;
  return Array.from({ length: courses }, (_, level) => {
    const taper = 1 - level / (courses - 1);
    const west = left - westReach * taper;
    const east = right + eastReach * taper;
    const courseNorth = north - northReach * taper;
    const courseSouth = south + southReach * taper;
    return {
      x: (west + east) / 2, y: level * h, z: (courseNorth + courseSouth) / 2,
      sx: east - west, sy: h + 0.06, sz: courseSouth - courseNorth,
      c: [P.STONE_D, P.STONE, P.STONE, P.STONE_L][level],
    };
  });
}

export function cliffRecords() {
  const cells = islandCells();
  const occupied = new Set(cells.map(([x, z]) => `${x},${z}`));
  const strataColors = [P.ROCK, P.STONE_D, P.ROCK_D, "#474054", "#5c5267"];
  const out = [];
  for (const [x, z] of cells) {
    for (const [side, [dx, dz]] of Object.entries(DIRECTIONS)) {
      if (occupied.has(`${x + dx * ISLAND.step},${z + dz * ISLAND.step}`)) continue;
      const vertical = side === "N" || side === "S";
      for (let level = 0; level < 5; level++) {
        const h = hash2(x + level * 13, z - level * 17);
        const buttress = ((h >>> 5) % 3) * 0.24 * (0.4 + level * 0.18);
        const outward = 2.25 + level * 1.55 + buttress * 0.45;
        const sy = 3.0 + ((h >>> 2) % 3) * 0.36;
        const flare = vertical ? 0.6 + ((h >>> 9) % 3) * 0.22 : 0.6 + ((h >>> 9) % 3) * 0.22;
        out.push({
          x: x + dx * outward,
          y: -3 - level * 2.8,
          z: z + dz * outward,
          sx: (vertical ? ISLAND.size + flare : 3.4 + buttress),
          sy,
          sz: (vertical ? 3.4 + buttress : ISLAND.size + flare),
          c: strataColors[(level + h) % strataColors.length],
          side,
          level,
          baseX: x,
          baseZ: z,
          buttress,
          relief: (((h >>> 11) % 7) - 3) * 0.24,
          ledge: level > 0 && level < 4 && h % 3 === 0,
          overhang: level === 0,
          moss: level < 4 && h % 3 === 0,
        });
      }
    }
  }
  return out;
}

/** Stepped rocky talus boulders & spurs anchoring the lower cliff skirt into valley fog. */
export function cliffTalusRecords() {
  const out = [];
  const count = 48;
  for (let i = 0; i < count; i++) {
    const h = hash2(i * 53 + 17, i * 29 - 41);
    const angle = (i / count) * Math.PI * 2 + (((h % 13) - 6) * 0.014);
    const edgeR = Math.max(29, Math.min(36,
      32.5 + 4.2 * Math.sin(angle * 2 + 0.4)
      + 2.0 * Math.cos(angle * 5 - 0.7) + Math.sin(angle * 7 + 1.1)));
    const radius = edgeR + 3.2 + ((h >>> 4) % 7) * 0.65;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    if (Math.hypot(x, z) > 44) continue;
    const approachDelta = Math.abs(Math.atan2(
      Math.sin(angle - DUSK_APPROACH_ANGLE), Math.cos(angle - DUSK_APPROACH_ANGLE),
    ));
    if (approachDelta < 0.14) continue;
    const sy = 2.6 + ((h >>> 8) % 5) * 1.1;
    out.push({
      x,
      y: ISLAND.valleyY - 0.15,
      z,
      sx: 2.8 + ((h >>> 12) % 4) * 0.7,
      sy,
      sz: 2.4 + ((h >>> 15) % 4) * 0.6,
      ry: angle + (((h >>> 3) % 7) - 3) * 0.12,
      c: [P.ROCK_D, P.ROCK, P.STONE_D, "#474054"][h % 4],
      moss: h % 3 === 0,
    });
  }
  return out;
}

export function valleySlabs() {
  const bands = [
    [50, 64, 24], [64, 82, 28], [82, 102, 32], [102, 124, 36], [124, 146, 40],
  ];
  const colors = ["#3f4650", "#424851", "#454a54", "#3e454f", "#484b57"];
  const out = [];
  bands.forEach(([inner, outer, count], bandIndex) => {
    for (let i = 0; i < count; i++) {
      const h = hash2(i + bandIndex * 101, bandIndex * 37 + 11);
      const angle = (i / count) * Math.PI * 2 + bandIndex * 0.013 + ((h % 9) - 4) * 0.002;
      const radius = (inner + outer) / 2 + ((h >>> 8) % 9 - 4) * 0.25;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      const arc = (2 * Math.PI * radius) / count;
      out.push({
        x,
        y: ISLAND.valleyY - 3.18,
        baseY: ISLAND.valleyY - 3.18,
        height: 3.0,
        z,
        sx: outer - inner + 1.4,
        sy: 3,
        sz: arc + 1.4,
        ry: -angle,
        c: colors[(h + bandIndex) % colors.length],
        moss: h % 4 === 0,
      });
    }
  });
  return out;
}

export function farGroundSlabs() {
  const out = [];
  const half = FAR_PLAIN.size / 2;
  const limit = Math.ceil(DUSK_WORLD_REACH / FAR_PLAIN.step) * FAR_PLAIN.step;
  for (let x = -limit; x <= limit; x += FAR_PLAIN.step) {
    for (let z = -limit; z <= limit; z += FAR_PLAIN.step) {
      const nearest = Math.hypot(
        Math.max(Math.abs(x) - half, 0),
        Math.max(Math.abs(z) - half, 0),
      );
      if (nearest < 48 || nearest > DUSK_WORLD_REACH) continue;
      out.push({ x, z, size: FAR_PLAIN.size, y: ISLAND.valleyY - 3.30,
        baseY: ISLAND.valleyY - 3.30, height: 3.12 });
    }
  }
  return out;
}

export function valleyFloorSlabs() {
  return [{ x: 0, z: 0, size: DUSK_WORLD_REACH * 12 + 512, floor: true }];
}

export function outerForestRecords() {
  const out = [];
  const bands = [[48, 60, 42], [70, 88, 58], [108, 132, 72]];
  bands.forEach(([inner, outer, count], bandIndex) => {
    for (let i = 0; i < count; i++) {
      const h = hash2(i + bandIndex * 173, 900 + bandIndex);
      const angle = (i / count) * Math.PI * 2 + bandIndex * 0.09 + ((h % 13) - 6) * 0.006;
      const radius = (inner + outer) / 2 + ((h >>> 8) % 11 - 5) * 0.45;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      if (insideIsland(x, z)) continue;
      const approachDelta = Math.abs(Math.atan2(Math.sin(angle - DUSK_APPROACH_ANGLE), Math.cos(angle - DUSK_APPROACH_ANGLE)));
      if (approachDelta < 0.28 && radius < 104) continue;
      out.push({
        x, y: ISLAND.valleyY + duskGroundRise(x, z), z,
        ry: angle + ((h % 9) - 4) * 0.04,
        s: 0.65 + ((h >>> 12) % 100) / 100 * 0.65,
        kind: h % 7 === 0 ? "willow" : h % 3 === 0 ? "bare" : "cypress",
      });
    }
  });
  return out;
}

export function terrainRecords() {
  const out = [];
  const bands = [
    { r: 50, n: 34, hMin: 0.25, hMax: 0.65, wMin: 4, wMax: 7, kind: "outcrop", spread: 5 },
    { r: 72, n: 38, hMin: 1.8, hMax: 4.5, wMin: 7, wMax: 11, kind: "hill", spread: 9 },
    { r: 102, n: 42, hMin: 3.5, hMax: 8.0, wMin: 10, wMax: 15, kind: "hill", spread: 14 },
    { r: 132, n: 42, hMin: 5.0, hMax: 12.0, wMin: 12, wMax: 18, kind: "hill", spread: 20 },
  ];
  const homes = VALLEY;
  const forest = outerForestRecords();
  bands.forEach((band, bandIndex) => {
    for (let i = 0; i < band.n; i++) {
      const h = hash2(i + bandIndex * 211, 1700 + bandIndex);
      const angle = (i / band.n) * Math.PI * 2 + bandIndex * 0.17 + ((h % 15) - 7) * 0.018;
      const radius = band.r + Math.sin(angle * 3 + bandIndex * 1.3) * band.spread
        + ((h >>> 8) % 13 - 6) * band.spread * 0.45;
      const approachDelta = Math.abs(Math.atan2(Math.sin(angle - DUSK_APPROACH_ANGLE), Math.cos(angle - DUSK_APPROACH_ANGLE)));
      const approach = approachDelta < 0.55 ? 1 - approachDelta / 0.55 : 0;
      if (band.kind === "outcrop" && approachDelta < 0.52) continue;
      const width = (band.wMin + ((h >>> 4) % 100) / 100 * (band.wMax - band.wMin))
        * (band.kind === "outcrop" ? 0.62 : 1.15) * (1 - approach * 0.12);
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      if (Math.hypot(x, z) < 44 + width * 0.5) continue;
      if (homes.some(([hx, hz]) => Math.hypot(x - hx, z - hz) < 5)) continue;
      if (forest.some((tree) => Math.hypot(x - tree.x, z - tree.z) < 2.5)) continue;
      const height = (band.hMin + ((h >>> 12) % 100) / 100 * (band.hMax - band.hMin)) * (1 - approach * 0.50);
      const ry = angle + ((h % 9) - 4) * 0.08;
      const y = ISLAND.valleyY - 0.12 + duskGroundRise(x, z);
      const color = band.kind === "outcrop"
        ? [P.ROCK_D, P.ROCK, P.STONE_D][h % 3]
        : ["#34443a", "#3d4b3f", "#46513f"][h % 3];
      out.push({ x, y, z, sx: width, sy: height, sz: width * (0.58 + (h % 5) * 0.06), ry, c: color, kind: band.kind });
      if ((band.kind === "hill" && h % 2 === 0) || (band.kind === "outcrop" && h % 3 === 0)) {
        out.push({ x, y: y + height - 0.05, z, sx: width * 0.82, sy: 0.08, sz: width * 0.48, ry, c: h % 4 === 0 ? P.MOSS : P.MOSS_D, kind: "cap" });
      }
    }
  });
  return out;
}

export function valleyRecords() {
  return VALLEY.map(([x, z, y, ry, s, variant]) => ({ x, z, y: y + duskGroundRise(x, z), ry, s, variant }));
}
