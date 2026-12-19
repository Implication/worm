import xmasData from "./blueprints/christmas.json" with { type: "json" };
import {
  P, MOON, CHAPEL, GATE, TERRACES, GRAVES, TREES, VILLAGE, LANTERNS, RANGE_BANDS,
} from "./dusk-tables.js";
import { writeDuskAnchors } from "./dusk-anchors.js";
import {
  ISLAND, DUSK_WORLD_REACH, islandSlabs, cliffRecords, valleyRecords, valleySlabs, farGroundSlabs, valleyFloorSlabs, outerForestRecords, terrainRecords, terraceCourseRecords, innerDetailRecords,
} from "./dusk-composition.js";

export { cliffRecords, valleyRecords, valleySlabs, farGroundSlabs, valleyFloorSlabs, outerForestRecords, terrainRecords };

const BOARD_X = 10.5;
const BOARD_Z = 7.5;
const DUSK_BACKDROP_ANGLE = -Math.PI / 2 - 0.66;
const RANGE_BASE_Y = Object.freeze([ISLAND.valleyY, ISLAND.valleyY / 2, 0]);
const WORLD_REACH = DUSK_WORLD_REACH;
const XMAS_MOUNTAIN = /** @type {ReadonlyArray<readonly [number, number, number, number, number, number, string]>} */ (/** @type {unknown} */ (xmasData.props.mountain));

export const DUSK_ART = Object.freeze({
  ground: 0,
  board: Object.freeze({ x: BOARD_X, z: BOARD_Z }),
  worldReach: WORLD_REACH,
});

export const duskDiorama = {
  meshes: [], batches: [], instances: 0, built: false, features: {},
};

export function disposeDuskDiorama() {
  for (const mesh of duskDiorama.meshes) {
    mesh.dispose();
    if (mesh.material && mesh.material.dispose) mesh.material.dispose();
  }
  duskDiorama.meshes.length = 0;
  duskDiorama.batches.length = 0;
  duskDiorama.instances = 0;
  duskDiorama.built = false;
  duskDiorama.features = {};
}

function hash2(x, z) {
  return ((x * 73856093) ^ (z * 19349663)) >>> 0;
}

function b(x, y, z, sx, sy, sz, c, extra = {}) {
  return { x, y, z, sx, sy, sz, c, glow: false, rx: 0, ry: 0, rz: 0, ...extra };
}

export function groundSlabs() {
  return islandSlabs();
}

export function rangeRecords() {
  const out = [];
  RANGE_BANDS.forEach((band, bandIndex) => {
    for (let i = 0; i < band.n; i++) {
      const h = hash2(i + bandIndex * 101, band.r);
      const angle = (i / band.n) * Math.PI * 2 + (((h % 17) / 17) - 0.5) * 0.07;
      const northness = Math.max(0, -Math.sin(angle));
      const radius = band.r + ((h % 23) / 23 - 0.5) * band.jit;
      let scale = band.sMin + ((h >>> 8) % 1000) / 1000 * (band.sMax - band.sMin) + northness * band.northBoost;
      const northDelta = Math.atan2(Math.sin(angle - DUSK_BACKDROP_ANGLE), Math.cos(angle - DUSK_BACKDROP_ANGLE));
      const pass = Math.max(0, Math.min(1, (1.15 - Math.abs(northDelta)) / 0.45));
      if (bandIndex === 2 && pass < 0.05 && northness > 0.8) scale += 1.20;
      scale *= band.scaleMul ?? 1;
      const heightScale = bandIndex === 2 ? 1 - pass * 0.60 : bandIndex === 1 ? 1 - pass * 0.50 : 1 - pass * 0.25;
      out.push({
        x: Math.cos(angle) * radius,
        y: ISLAND.valleyY,
        baseY: RANGE_BASE_Y[bandIndex],
        z: Math.sin(angle) * radius,
        s: scale,
        northness,
        ry: ((h >>> 13) % 360) * Math.PI / 180,
        seed: h,
        band: bandIndex,
        heightScale,
        verticalScale: [0.82, 0.80, 0.55][bandIndex],
        pass,
      });
    }
  });
  return out;
}

function lanternParts(x, y, z, s = 1) {
  return [
    b(x, y, z, 0.14 * s, 1.6 * s, 0.14 * s, P.IRON),
    b(x, y + 1.6 * s, z, 0.42 * s, 0.12 * s, 0.42 * s, P.IRON_L),
    b(x, y + 1.72 * s, z, 0.28 * s, 0.28 * s, 0.28 * s, P.AMBER, { glow: true }),
    b(x, y + 2.0 * s, z, 0.42 * s, 0.1 * s, 0.42 * s, P.IRON),
  ];
}

function chapelTemplate() {
  const t = [];
  t.push(b(0, 0, 0, 5.6, 0.35, 4.4, P.STONE_D));
  t.push(b(0, 0.35, 0, 5.2, 2.5, 3.8, P.STONE));
  t.push(b(0, 0.35, 1.92, 4.8, 2.1, 0.18, P.STONE_L));
  for (const x of [-2.8, 2.8]) {
    for (const z of [-1.2, 1.2]) t.push(b(x, 0.35, z, 0.45, 2.1, 0.55, P.STONE_D));
  }
  t.push(b(0, 0.35, 2.04, 1.25, 1.65, 0.12, P.TIMBER));
  t.push(b(0, 1.95, 2.12, 1.55, 0.25, 0.16, P.STONE_L));
  for (let i = 0; i < 3; i++) t.push(b(0, i * 0.18, 2.5 + i * 0.35, 2.0, 0.18, 0.7, P.STONE_L));
  t.push(b(-1.35, 2.85, 0, 3.3, 0.28, 4.5, P.ROOF, { rz: -0.52 }));
  t.push(b(1.35, 2.85, 0, 3.3, 0.28, 4.5, P.ROOF, { rz: 0.52 }));
  t.push(b(0, 3.55, 0, 0.25, 0.25, 4.65, P.ROOF_L));
  for (let i = 0; i < 4; i++) t.push(b(0, 2.85 + i * 0.28, 1.98, 3.8 - i * 0.75, 0.28, 0.18, P.STONE));

  t.push(b(-3.3, 0, 0.4, 1.9, 5.2, 1.9, P.STONE));
  t.push(b(-3.3, 5.2, 0.4, 2.15, 0.25, 2.15, P.STONE_L));
  t.push(b(-3.3, 3.9, 1.38, 1.0, 1.1, 0.12, P.PLUM_D));
  t.push(b(-3.3, 3.9, 1.45, 0.55, 0.8, 0.08, P.AMBER, { glow: true }));
  t.push(b(-3.3, 5.45, 0.4, 1.65, 1.1, 1.65, P.STONE));
  t.push(b(-3.3, 6.55, 0.4, 2.1, 0.25, 2.1, P.ROOF));
  t.push(b(-3.3, 6.8, 0.4, 1.4, 0.55, 1.4, P.ROOF_L));
  t.push(b(-3.3, 7.35, 0.4, 0.8, 0.45, 0.8, P.ROOF));
  t.push(b(-3.3, 7.8, 0.4, 0.16, 1.0, 0.16, P.IRON));
  t.push(b(-3.3, 8.25, 0.4, 0.85, 0.14, 0.14, P.IRON));

  for (const x of [-1.5, 1.5]) {
    t.push(b(x, 1.0, 2.04, 0.65, 1.1, 0.1, P.PLUM_D));
    t.push(b(x, 1.12, 2.11, 0.42, 0.78, 0.08, x < 0 ? P.ROSE : P.AMBER, { glow: true }));
    t.push(b(x, 1.12, 2.17, 0.08, 0.78, 0.06, P.CREAM, { glow: true }));
  }
  for (const z of [-1.0, 0.8]) {
    t.push(b(2.62, 1.0, z, 0.1, 1.0, 0.62, P.PLUM_D));
    t.push(b(2.69, 1.12, z, 0.08, 0.72, 0.4, P.VIOLET, { glow: true }));
  }
  t.push(...lanternParts(2.2, 0.35, 2.35, 0.7));
  return t;
}

function fenceTemplate(length = 8) {
  const t = [];
  for (let x = -length / 2; x <= length / 2 + 0.01; x += 1) {
    t.push(b(x, 0, 0, 0.12, 1.45, 0.12, P.IRON));
    t.push(b(x, 1.45, 0, 0.2, 0.16, 0.2, P.IRON_L));
  }
  t.push(b(0, 0.42, 0, length, 0.12, 0.12, P.IRON));
  t.push(b(0, 1.08, 0, length, 0.12, 0.12, P.IRON));
  return t;
}

function gateTemplate() {
  const t = [];
  for (const x of [-2.4, 2.4]) {
    t.push(b(x, 0, 0, 0.8, 3.2, 0.8, P.STONE));
    t.push(b(x, 3.2, 0, 1.0, 0.25, 1.0, P.STONE_L));
    t.push(b(x, 3.45, 0, 0.62, 0.35, 0.62, P.STONE_D));
    t.push(...lanternParts(x, 3.8, 0, 0.62));
  }
  for (let i = 0; i < 9; i++) {
    const x = -1.8 + i * 0.45;
    const arch = 2.7 + 1.1 * (1 - (x / 2.1) ** 2);
    t.push(b(x, 0, 0, 0.12, arch, 0.12, P.IRON));
    t.push(b(x, arch, 0, 0.18, 0.18, 0.18, P.IRON_L));
  }
  for (let i = 0; i < 8; i++) {
    const x = -1.575 + i * 0.45;
    const y = 2.7 + 1.1 * (1 - (x / 2.1) ** 2);
    const nextX = x + 0.45;
    const nextY = 2.7 + 1.1 * (1 - (nextX / 2.1) ** 2);
    t.push(b(x + 0.225, (y + nextY) / 2, 0, 0.52, 0.16, 0.16, P.IRON, {
      rz: Math.atan2(nextY - y, 0.45),
    }));
  }
  for (const y of [0.7, 1.55]) t.push(b(0, y, 0, 3.9, 0.14, 0.14, P.IRON));
  return t;
}

function graveTemplate(kind) {
  const t = [];
  if (kind === "crypt") {
    t.push(b(0, 0, 0, 2.5, 0.3, 1.9, P.STONE_D));
    t.push(b(0, 0.3, 0, 2.2, 1.5, 1.6, P.STONE));
    t.push(b(0, 1.8, 0, 2.6, 0.25, 2.0, P.STONE_L));
    t.push(b(0, 2.05, 0, 2.0, 0.25, 1.5, P.ROOF));
    t.push(b(0, 0.35, 0.82, 0.85, 1.15, 0.12, P.PLUM_D));
    t.push(b(0, 0.5, 0.9, 0.18, 0.18, 0.08, P.AMBER, { glow: true }));
    for (const x of [-1.0, 1.0]) t.push(b(x, 0.3, 0.75, 0.25, 1.5, 0.25, P.STONE_L));
  } else if (kind === "cross") {
    t.push(b(0, 0, 0, 1.25, 0.25, 0.85, P.STONE_D));
    t.push(b(0, 0.25, 0, 0.32, 1.8, 0.28, P.STONE_L, { rz: 0.06 }));
    t.push(b(0, 1.25, 0, 1.15, 0.28, 0.28, P.STONE_L, { rz: 0.06 }));
    t.push(b(0, 0.25, 0, 0.7, 0.12, 0.7, P.MOSS));
  } else {
    t.push(b(0, 0, 0, 1.35, 0.25, 0.9, P.STONE_D));
    t.push(b(0, 0.25, 0, 1.0, 1.35, 0.28, P.STONE, { rz: 0.10 }));
    t.push(b(0, 1.55, 0, 0.72, 0.18, 0.3, P.STONE_L, { rz: 0.10 }));
    t.push(b(0, 0.65, 0.16, 0.55, 0.08, 0.06, P.STONE_D));
    t.push(b(0, 0.25, 0, 0.85, 0.12, 0.65, P.MOSS));
  }
  return t;
}

function treeTemplate(kind) {
  const t = [];
  if (kind === "cypress") {
    t.push(b(0, 0, 0, 0.35, 2.4, 0.35, P.TIMBER));
    t.push(b(0, 0.45, 0, 1.5, 1.5, 1.5, P.CYPRESS));
    t.push(b(0, 1.45, 0, 1.2, 1.5, 1.2, P.CYPRESS_L));
    t.push(b(0, 2.45, 0, 0.85, 1.35, 0.85, P.CYPRESS));
    t.push(b(0, 3.35, 0, 0.48, 1.1, 0.48, P.CYPRESS_L));
  } else if (kind === "willow") {
    t.push(b(0, 0, 0, 0.5, 2.6, 0.5, P.TIMBER));
    t.push(b(0, 1.8, 0, 3.4, 1.1, 2.8, P.WILLOW));
    t.push(b(0, 2.6, 0, 2.5, 1.0, 2.1, P.CYPRESS_L));
    for (const x of [-1.45, -0.75, 0.75, 1.45]) {
      t.push(b(x, 0.7, 0.9, 0.18, 2.0, 0.18, P.WILLOW, { rz: x * 0.08 }));
    }
  } else {
    t.push(b(0, 0, 0, 0.42, 3.2, 0.42, P.TIMBER));
    t.push(b(-0.65, 2.0, 0, 1.5, 0.22, 0.22, P.TIMBER, { rz: -0.45 }));
    t.push(b(0.65, 2.45, 0, 1.5, 0.22, 0.22, P.TIMBER, { rz: 0.45 }));
    t.push(b(0, 3.0, 0, 0.22, 1.2, 0.22, P.TIMBER, { rz: 0.18 }));
  }
  return t;
}

function cottageTemplate(variant) {
  const walls = [P.PLASTER, P.STONE_L, P.MOSS_D];
  const t = [];
  t.push(b(0, 0, 0, 4.0, 0.25, 3.4, P.STONE_D));
  t.push(b(0, 0.25, 0, 3.6, 2.1, 3.0, walls[variant % walls.length]));
  for (const x of [-1.65, 1.65]) {
    for (const z of [-1.35, 1.35]) t.push(b(x, 0.25, z, 0.18, 2.1, 0.18, P.TIMBER));
  }
  t.push(b(0, 0.25, 1.53, 0.85, 1.45, 0.12, P.TIMBER));
  t.push(b(0, 1.65, 1.6, 1.05, 0.18, 0.14, P.STONE_L));
  for (const x of [-1.05, 1.05]) {
    t.push(b(x, 0.8, 1.54, 0.62, 0.72, 0.1, P.PLUM_D));
    t.push(b(x, 0.9, 1.61, 0.4, 0.5, 0.08, variant % 2 ? P.WINDOW_ROSE : P.WINDOW, { glow: true }));
  }
  t.push(b(-1.15, 2.35, 0, 2.1, 0.25, 3.6, P.ROOF, { rz: -0.48 }));
  t.push(b(1.15, 2.35, 0, 2.1, 0.25, 3.6, P.ROOF, { rz: 0.48 }));
  t.push(b(0, 2.9, 0, 0.22, 0.22, 3.7, P.ROOF_L));
  t.push(b(1.1, 2.6, -0.6, 0.55, 1.4, 0.55, P.STONE_D));
  t.push(b(0, 2.3, 1.54, 0.55, 0.55, 0.1, P.PLUM_D));
  t.push(b(0, 2.4, 1.61, 0.28, 0.3, 0.08, P.AMBER, { glow: true }));
  return t;
}

function moonTemplate() {
  const points = [
    [-1.1, -1.4], [-1.35, -0.7], [-1.35, 0], [-1.1, 0.7],
    [-0.7, 1.35], [-0.2, 1.8], [0.35, 2.0],
  ];
  return points.map(([x, y], i) =>
    b(x, y, 0, 0.7, 0.7, 0.25, i % 3 ? P.CREAM : P.ROSE, { glow: true }));
}

export function mountainTemplate(seed, band = 0, heightScale = 1, verticalScale = 1) {
  const vertical = [0.55, 0.92, 1.12][band] * verticalScale * (0.78 + (seed % 11) * 0.04);
  const horizontal = 1.15 + (seed % 5) * 0.10;
  const snowD = band === 2 ? P.SNOW : P.ROCK_L;
  const snowL = band === 2 ? P.SNOW_L : P.ROCK_L;
  return XMAS_MOUNTAIN.map(([x, y, z, sx, sy, sz, key], index) => {
    const c = key === "ROCK_D" ? P.ROCK_D
      : key === "ROCK" ? P.ROCK
        : key === "SNOW_D" ? snowD : snowL;
    const drift = index === 0 ? 0 : (((seed >>> (index + 3)) % 5) - 2) * 0.12;
    const yaw = index === 0 ? 0 : (((seed >>> (index + 5)) % 5) - 2) * 0.025;
    return b(x * horizontal + drift, y * vertical * heightScale, z * horizontal - drift * 0.6,
      sx * horizontal, sy * vertical * heightScale, sz * horizontal, c, { ry: yaw });
  });
}

export function terrainTemplate(record) {
  if (record.kind === "cap") return [];
  const h = hash2(Math.round(record.x * 10), Math.round(record.z * 10));
  const shares = record.kind === "outcrop" ? [0.65, 0.35] : [0.45, 0.35, 0.20];
  const tapers = record.kind === "outcrop" ? [1, 0.72] : [1, 0.78, 0.56];
  const parts = [];
  let cursor = record.y;
  for (let i = 0; i < shares.length; i++) {
    const sy = record.sy * shares[i];
    const taper = tapers[i];
    const offset = i === 0 ? 0 : (((h >>> (i + 4)) % 5) - 2) * record.sx * 0.035;
    const color = i === 0 ? record.c
      : record.kind === "outcrop" ? P.ROCK : i === 1 ? P.MOSS_D : P.MOSS;
    parts.push(b(record.x + offset, cursor, record.z - offset * 0.5,
      record.sx * taper, sy, record.sz * taper, color,
      { ry: record.ry + (i === 0 ? 0 : ((h % 7) - 3) * 0.025) }));
    cursor += sy * 0.90;
  }
  const last = shares.length - 1;
  const capY = cursor + record.sy * shares[last] * 0.10 - 0.08;
  parts.push(b(record.x, capY, record.z,
    record.sx * tapers[last] * 0.90, 0.14, record.sz * tapers[last] * 0.62,
    h % 4 === 0 ? P.MOSS : P.MOSS_D, { ry: record.ry }));
  return parts;
}

function emitTemplate(template, placement, standard, glow) {
  const { x, y, z, ry = 0, s = 1 } = placement;
  const cos = Math.cos(ry), sin = Math.sin(ry);
  for (const part of template) {
    const lx = part.x * s, lz = part.z * s;
    (part.glow ? glow : standard).push({
      ...part,
      x: x + lx * cos + lz * sin,
      y: y + part.y * s,
      z: z - lx * sin + lz * cos,
      sx: part.sx * s,
      sy: part.sy * s,
      sz: part.sz * s,
      ry: ry + (part.ry || 0),
    });
  }
}

function emitTerrace(t, standard) {
  for (const part of terraceCourseRecords(t)) {
    standard.push(b(part.x, part.y, part.z, part.sx, part.sy, part.sz, part.c));
  }
  standard.push(b(t.x, t.y, t.z, t.w + 0.35, 0.18, t.d + 0.35, P.STONE_L));
  standard.push(b(t.x, t.y + 0.18, t.z - t.d / 2 + 0.28, t.w, 0.06, 0.48, P.MOSS_D));
  const front = t.z + t.d / 2 + 0.03;
  for (let i = 0; i < Math.floor(t.w / 2); i++) {
    const x = t.x - t.w / 2 + 1 + i * 2;
    standard.push(b(x, 0.25, front, 1.75, Math.max(0.3, t.y - 0.5), 0.18,
      i % 3 ? P.STONE : P.STONE_L));
  }
  let dir = "south";
  if (t.z < -BOARD_Z) dir = "south";
  else if (t.z > BOARD_Z) dir = "north";
  else if (t.x < -BOARD_X) dir = "east";
  else if (t.x > BOARD_X) dir = "west";
  const offset = t.x === CHAPEL.x ? -5 : 0;
  for (let i = 0; i < 5; i++) {
    const y = t.y - (i + 1) * t.y / 5;
    const h = t.y / 5;
    if (dir === "south" || dir === "north") {
      const sign = dir === "south" ? 1 : -1;
      standard.push(b(t.x + offset, y, t.z + sign * (t.d / 2 + 0.35 + i * 0.55),
        2.4, h, 0.6, P.STONE_L));
    } else {
      const sign = dir === "east" ? 1 : -1;
      standard.push(b(t.x + sign * (t.w / 2 + 0.35 + i * 0.55), y, t.z,
        0.6, h, 2.4, P.STONE_L));
    }
  }
}

export function build(ctx) {
  const { THREE, box, dummy, decorGroup, decorMats, tmpColor } = ctx;
  disposeDuskDiorama();

  const standard = [], glow = [];
  const mark = (name, n = 1) => { duskDiorama.features[name] = (duskDiorama.features[name] || 0) + n; };
  const addLantern = (x, y, z, s = 1) => {
    for (const part of lanternParts(x, y, z, s)) (part.glow ? glow : standard).push(part);
    mark("lanterns");
  };

  const nearColors = ["#59605f", "#626865", "#515856", "#686d68"];
  const pathColors = ["#737873", "#7d817b", "#878a83", "#6d726d"];
  const farColors = ["#29372f", "#2d3d33", "#34443a", "#29372f"];
  for (const slab of groundSlabs()) {
    if (slab.underlay) {
      standard.push(b(slab.x, slab.y, slab.z, slab.size, slab.height, slab.size, farColors[1]));
      continue;
    }
    const h = hash2(slab.x, slab.z);
    const region = (Math.floor((slab.x + 35) / 15) + Math.floor((slab.z + 35) / 15)) % nearColors.length;
    const colors = slab.far ? farColors : nearColors;
    standard.push(b(slab.x, slab.far ? -1.15 : -1.2, slab.z,
      slab.size + 0.08, slab.far ? 1.0 : 1.2, slab.size + 0.08, colors[region % colors.length]));
    const northSouth = Math.abs(slab.x) <= 3 && Math.abs(slab.z) > BOARD_Z;
    const eastWest = Math.abs(slab.z) <= 3 && Math.abs(slab.x) > BOARD_X;
    if (northSouth || eastWest) {
      const length = slab.size - 0.8;
      standard.push(b(slab.x, 0.01, slab.z,
        eastWest ? length : 1.8, 0.08, eastWest ? 1.8 : length,
        pathColors[h % pathColors.length]));
    }
    if (h % 9 === 0) {
      standard.push(b(slab.x + ((h % 7) - 3) * 0.18, -0.04, slab.z + ((h % 11) - 5) * 0.14,
        slab.size * 0.32, 0.08, slab.size * 0.28, P.MOSS_D));
    }
  }

  for (const slab of valleyFloorSlabs()) {
    standard.push(b(slab.x, ISLAND.valleyY - 3.2, slab.z,
      slab.size, 3, slab.size, "#34403e"));
  }
  const plainColors = ["#3f4650", "#4a4b52", "#50505a", "#3a414b"];
  for (const slab of farGroundSlabs()) {
    const h = hash2(slab.x, slab.z);
    standard.push(b(slab.x, slab.y, slab.z,
      slab.size, 3, slab.size, plainColors[h % plainColors.length]));
    if (h % 9 === 0) {
      standard.push(b(slab.x, slab.y + 3 - 0.12, slab.z,
        slab.size * 0.72, 0.08, slab.size * 0.64, P.MOSS_D));
    }
  }

  for (const terrain of terrainRecords()) {
    const parts = terrainTemplate(terrain);
    standard.push(...parts);
    if (parts.length) {
      mark("terrain");
      mark("terrainParts", parts.length);
    }
  }

  for (const slab of valleySlabs()) {
    standard.push(b(slab.x, slab.y, slab.z, slab.sx, slab.sy, slab.sz, slab.c, { ry: slab.ry }));
    if (slab.moss) {
      standard.push(b(slab.x, slab.y + slab.sy - 0.04, slab.z, slab.sx * 0.42, 0.08, slab.sz * 0.34,
        P.MOSS_D, { ry: slab.ry }));
    }
  }

  for (const part of cliffRecords()) {
    const horizontal = part.side === "N" || part.side === "S";
    const dx = part.side === "E" ? 1 : part.side === "W" ? -1 : 0;
    const dz = part.side === "S" ? 1 : part.side === "N" ? -1 : 0;
    const outward = (hash2(part.x + part.level * 19, part.z - part.level * 23) % 4) * 0.22;
    for (let piece = 0; piece < 3; piece++) {
      const offset = (piece - 1) * (horizontal ? part.sx : part.sz) / 3;
      const relief = (((hash2(part.x + piece * 7, part.z + part.level * 11) % 7) - 3) * 0.20);
      standard.push(b(
        part.x + dx * outward + (horizontal ? offset : relief),
        part.y,
        part.z + dz * outward + (horizontal ? relief : offset),
        horizontal ? part.sx / 3 + 0.18 : part.sz,
        part.sy + 0.08,
        horizontal ? part.sz : part.sz / 3 + 0.18,
        [part.c, P.ROCK_L, P.STONE_L][(piece + part.level) % 3],
      ));
    }
    if (part.level === 0) {
      standard.push(b(part.x + dx * outward, -0.12, part.z + dz * outward,
        part.sx + 0.42, 0.28, part.sz + 0.42, P.MOSS));
      if (hash2(part.x + 41, part.z - 17) % 4 === 0) {
        standard.push(b(part.x + dx * (outward + 0.3), part.y - 2.0,
          part.z + dz * (outward + 0.3), 0.20, 4.4, 0.20, P.MOSS_D));
      }
    }
  }

  for (const terrace of TERRACES) emitTerrace(terrace, standard);
  emitTemplate(chapelTemplate(), CHAPEL, standard, glow);
  mark("chapel");
  emitTemplate(gateTemplate(), GATE, standard, glow);
  mark("gate");
  emitTemplate(fenceTemplate(16), { x: 6, y: 3.6, z: -25, ry: 0, s: 1 }, standard, glow);
  emitTemplate(fenceTemplate(8), { x: -3, y: 3.6, z: -20, ry: Math.PI / 2, s: 1 }, standard, glow);
  emitTemplate(fenceTemplate(8), { x: 15, y: 3.6, z: -20, ry: Math.PI / 2, s: 1 }, standard, glow);
  emitTemplate(fenceTemplate(10), { x: -4, y: 2.2, z: -15.5, ry: 0, s: 1 }, standard, glow);
  mark("fences", 4);
  for (const [x, z, y, ry, s, kind] of GRAVES) {
    emitTemplate(graveTemplate(kind), { x, y, z, ry, s }, standard, glow);
    mark("graveyard");
  }
  for (const [x, z, y, s, kind] of TREES) {
    emitTemplate(treeTemplate(kind), { x, y, z, ry: (hash2(x, z) % 17) / 17 * Math.PI * 2, s }, standard, glow);
    mark("trees");
  }
  for (const detail of innerDetailRecords()) {
    const template = detail.type === "tree" ? treeTemplate(detail.kind) : graveTemplate(detail.kind);
    emitTemplate(template, detail, standard, glow);
    mark(detail.type === "tree" ? "trees" : "graveyard");
  }
  const outerForest = outerForestRecords();
  for (const tree of outerForest) {
    emitTemplate(treeTemplate(tree.kind), tree, standard, glow);
  }
  mark("outerForest", outerForest.length);
  for (const [x, z, y, ry, s, variant] of VILLAGE) {
    emitTemplate(cottageTemplate(variant), { x, y, z, ry, s }, standard, glow);
    mark("village");
  }
  for (const cottage of valleyRecords()) {
    emitTemplate(cottageTemplate(cottage.variant), cottage, standard, glow);
    mark("valley");
  }
  const mountains = rangeRecords();
  for (const mountain of mountains) {
    const template = mountainTemplate(mountain.seed, mountain.band, mountain.heightScale, mountain.verticalScale);
    emitTemplate(template, { ...mountain, y: mountain.baseY ?? mountain.y }, standard, glow);
    mark("mountains");
  }
  emitTemplate(moonTemplate(), MOON, standard, glow);
  mark("moon");
  for (const [x, z, y] of LANTERNS) addLantern(x, y, z);

  const addBatch = (list, name, material) => {
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(box, material, list.length);
    mesh.frustumCulled = false;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      dummy.position.set(m.x, m.y + m.sy / 2, m.z);
      dummy.rotation.set(m.rx || 0, m.ry || 0, m.rz || 0);
      dummy.scale.set(m.sx, m.sy, m.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, tmpColor.set(m.c));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.name = name;
    decorGroup.add(mesh);
    decorMats.push(material);
    duskDiorama.meshes.push(mesh);
    duskDiorama.batches.push(name);
  };
  addBatch(standard, "dusk-structure",
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.86, metalness: 0.03 }));
  addBatch(glow, "dusk-glow",
    new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }));

  duskDiorama.instances = standard.length + glow.length;
  if (ctx.duskAnchors) writeDuskAnchors(ctx.duskAnchors);
  duskDiorama.built = true;
}
