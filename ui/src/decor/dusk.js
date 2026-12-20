import {
  P, CHAPEL, GATE, TERRACES, GRAVES, TREES, VILLAGE, VALLEY, VALLEY_GRAVEYARDS, VALLEY_PATHS, LANTERNS, RANGE_BANDS, DUSK_HERO_RANGES,
  DUSK_BACKDROP_ANGLE, DUSK_APPROACH_ANGLE,
} from "./dusk-tables.js";
import { hillTemplate, collapseHillTemplate, fogApproachParts, fogBankParts } from "./dusk-hills.js";
import { surfaceDetailParts, roostParts } from "./dusk-detail.js";
import {
  crookedGateTemplate, courtyardPerimeterParts, upperTerraceFenceParts,
  lanternPostParts, valleyTownLifeParts,
} from "./dusk-gates.js";
import {
  DEFAULT_VALLEY_GRAVEYARDS, cliffDressingParts,
  valleySatelliteGraveyardParts, valleyHamletClusterParts, valleyPathParts,
} from "./dusk-valley.js";
import { writeDuskAnchors } from "./dusk-anchors.js";
import {
  ISLAND, DUSK_WORLD_REACH, duskGroundRise, islandSlabs, cliffRecords, cliffTalusRecords, valleyRecords, valleySlabs, farGroundSlabs, valleyFloorSlabs, outerForestRecords, terrainRecords, terraceCourseRecords, innerDetailRecords,
} from "./dusk-composition.js";

export { cliffRecords, valleyRecords, valleySlabs, farGroundSlabs, valleyFloorSlabs, outerForestRecords, terrainRecords };

const BOARD_X = 10.5;
const BOARD_Z = 7.5;
const WORLD_REACH = DUSK_WORLD_REACH;

export const DUSK_ART = Object.freeze({
  ground: 0,
  board: Object.freeze({ x: BOARD_X, z: BOARD_Z }),
  worldReach: WORLD_REACH,
});

export const duskDiorama = {
  meshes: [], batches: [], instances: 0, built: false, features: {}, glowRanges: {}, refs: {},
};

export function disposeDuskDiorama() {
  const disposedMaterials = new Set();
  for (const mesh of duskDiorama.meshes) {
    mesh.dispose();
    if (mesh.material && !disposedMaterials.has(mesh.material)) {
      disposedMaterials.add(mesh.material);
      if (mesh.material.dispose) mesh.material.dispose();
    }
  }
  duskDiorama.meshes.length = 0;
  duskDiorama.batches.length = 0;
  duskDiorama.instances = 0;
  duskDiorama.built = false;
  duskDiorama.features = {};
  duskDiorama.glowRanges = {};
  duskDiorama.refs = {};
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
      const angle = (i / band.n) * Math.PI * 2 + (((h % 17) / 17) - 0.5) * 0.20;
      const northness = Math.max(0, -Math.sin(angle));
      const radius = band.r + Math.sin(angle * 3 + bandIndex * 1.7) * band.jit * 0.65
        + ((h % 23) / 23 - 0.5) * band.jit;
      let scale = band.sMin + ((h >>> 8) % 1000) / 1000 * (band.sMax - band.sMin) + northness * band.northBoost;
      const northDelta = Math.atan2(Math.sin(angle - DUSK_BACKDROP_ANGLE), Math.cos(angle - DUSK_BACKDROP_ANGLE));
      const approachDelta = Math.abs(Math.atan2(Math.sin(angle - DUSK_APPROACH_ANGLE), Math.cos(angle - DUSK_APPROACH_ANGLE)));
      const approach = approachDelta < 0.60 ? 1 - approachDelta / 0.60 : 0;
      const pass = Math.max(0, Math.min(1, (1.15 - Math.abs(northDelta)) / 0.45));
      if (bandIndex === 2 && pass < 0.05 && northness > 0.8) scale += 1.20;
      scale *= band.scaleMul ?? 1;
      scale = Math.min(scale, 1.85);
      scale *= 1 - approach * (bandIndex === 2 ? 0.08 : 0.16);
      const heightScale = (bandIndex === 2 ? 1 - pass * 0.60 : bandIndex === 1 ? 1 - pass * 0.50 : 1 - pass * 0.25) * (1 - approach * 0.28);
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      out.push({
        x, y: ISLAND.valleyY,
        baseY: ISLAND.valleyY + duskGroundRise(x, z),
        z,
        s: scale,
        northness,
        ry: ((h >>> 13) % 360) * Math.PI / 180,
        seed: h,
        band: bandIndex,
        heightScale,
        verticalScale: [0.90, 1.15, 1.35][bandIndex],
        pass,
      });
    }
  });
  for (const hero of DUSK_HERO_RANGES) {
    const angle = DUSK_BACKDROP_ANGLE + hero.delta;
    const x = Math.cos(angle) * hero.radius;
    const z = Math.sin(angle) * hero.radius;
    out.push({
      x, y: ISLAND.valleyY, baseY: ISLAND.valleyY + duskGroundRise(x, z), z,
      s: hero.s, northness: Math.max(0, -Math.sin(angle)),
      ry: (hero.seed % 360) * Math.PI / 180, seed: hero.seed, band: 2,
      heightScale: hero.heightScale, verticalScale: hero.verticalScale,
      pass: 0, hero: true,
    });
  }
  return out;
}

function lanternParts(x, y, z, s = 1, tag = "lanterns") {
  return lanternPostParts(x, y, z, s, { tag, height: 1.55 });
}

/** Places a shingle course or moss patch flush along a pitched A-frame roof slope normal. */
function roofSurfacePart(cx, cyBase, sy, rz, alongX, z, sx, thick, sz, c, lift = 0.025) {
  const cy = cyBase + sy / 2;
  const offsetN = sy / 2 + thick / 2 + lift;
  const tx = cx + alongX * Math.cos(rz) - offsetN * Math.sin(rz);
  const ty = cy + alongX * Math.sin(rz) + offsetN * Math.cos(rz);
  return b(tx, ty - thick / 2, z, sx, thick, sz, c, { rz });
}

function chapelTemplate() {
  const t = [];
  t.push(b(0, 0, 0, 5.8, 0.38, 4.6, P.STONE_D));
  t.push(b(0, 0.38, 0, 5.2, 2.52, 3.8, P.STONE));
  t.push(b(0, 0.38, 1.92, 4.8, 2.15, 0.18, P.STONE_L));
  // Subtle mossy courses on weathered chapel stonework.
  t.push(b(-1.95, 0.38, 2.02, 1.0, 0.42, 0.12, P.MOSS_D));
  t.push(b(2.05, 0.38, 2.02, 0.85, 0.36, 0.12, P.MOSS));
  for (const x of [-2.8, 2.8]) {
    for (const z of [-1.2, 1.2]) t.push(b(x, 0.38, z, 0.48, 2.18, 0.58, P.STONE_D));
  }
  // Recessed timber chapel door + stone arch surround + short stone porch steps.
  t.push(b(0, 0.38, 2.04, 1.26, 1.65, 0.14, P.TIMBER));
  t.push(b(0, 1.98, 2.12, 1.58, 0.24, 0.18, P.STONE_L));
  t.push(b(-0.74, 0.38, 2.08, 0.20, 1.64, 0.18, P.STONE_D));
  t.push(b(0.74, 0.38, 2.08, 0.20, 1.64, 0.18, P.STONE_D));
  for (let i = 0; i < 3; i++) t.push(b(0, 0, 2.22 + (2 - i) * 0.22, 2.0, (i + 1) * 0.18, 0.42, P.STONE_L));
  // Proper A-frame pitched roof (left +rz slopes down left, right -rz slopes down right).
  t.push(b(-1.38, 3.22, 0, 3.35, 0.26, 4.55, P.ROOF, { rz: 0.52 }));
  t.push(b(1.38, 3.22, 0, 3.35, 0.26, 4.55, P.ROOF, { rz: -0.52 }));
  // Weathered slate shingle courses & mossy patches seated flush on the roof normal.
  const shingleTones = [P.ROOF_L, "#4a3f57", "#534860"];
  for (const side of [-1, 1]) {
    const cx = side * 1.38;
    const rz = side === -1 ? 0.52 : -0.52;
    [-0.95, 0.0, 0.92].forEach((along, idx) => {
      const zOff = idx === 1 ? -0.35 : idx === 0 ? 0.45 : 0.15;
      t.push(roofSurfacePart(cx, 3.22, 0.26, rz, along * side * -1, zOff, 0.86, 0.06, 2.65, shingleTones[idx], 0.005));
    });
    // Mossy weathered stone patches along the eaves & mid-slope.
    t.push(roofSurfacePart(cx, 3.22, 0.26, rz, side * 0.85, side < 0 ? 1.15 : -0.95, 0.72, 0.075, 1.05, P.MOSS_D, 0.01));
    t.push(roofSurfacePart(cx, 3.22, 0.26, rz, side * 0.15, side < 0 ? -1.30 : 1.05, 0.58, 0.07, 0.88, P.MOSS, 0.01));
  }
  // Segmented weathered ridge tiles capping the roof crest.
  for (let i = 0; i < 6; i++) {
    const z = -1.95 + i * 0.78;
    t.push(b(0, 4.02, z, 0.34, 0.28 + (i % 2 ? 0.04 : 0), 0.72, i === 2 ? P.MOSS_D : i % 2 ? P.ROOF_L : P.STONE_D));
  }
  // Front & back gable masonry triangles tucked cleanly beneath the pitched roof edges.
  for (const gz of [1.94, -1.94]) {
    for (let i = 0; i < 5; i++) {
      t.push(b(0, 2.86 + i * 0.22, gz, 4.2 - i * 0.88, 0.24, 0.20, P.STONE));
    }
  }
  // Glowing warm amber rose window on the front gable above the door.
  t.push(b(0, 3.16, 2.08, 0.82, 0.82, 0.12, P.PLUM_D));
  t.push(b(0, 3.26, 2.14, 0.56, 0.56, 0.08, P.AMBER, { glow: true, group: "stainedGlass" }));
  t.push(b(0, 3.26, 2.20, 0.10, 0.56, 0.06, P.PLUM_D));
  t.push(b(0, 3.50, 2.20, 0.56, 0.10, 0.06, P.PLUM_D));

  // Belltower with recessed dark belfry arch openings, mossy steeple & gothic cross finial.
  t.push(b(-3.3, 0, 0.4, 1.98, 5.15, 1.98, P.STONE));
  t.push(b(-3.3, 0, 0.4, 2.20, 0.40, 2.20, P.STONE_D));
  t.push(b(-3.3, 5.15, 0.4, 2.24, 0.26, 2.24, P.STONE_L));
  // Cleanly framed arched belfry opening: warm amber glow backplane + centered bell silhouette.
  t.push(b(-3.3, 3.76, 1.40, 0.96, 1.18, 0.12, P.STONE_D));
  t.push(b(-3.3, 3.84, 1.44, 0.72, 1.00, 0.08, P.PLUM_D));
  t.push(b(-3.3, 3.90, 1.47, 0.56, 0.76, 0.05, P.AMBER, { glow: true, group: "stainedGlass" }));
  t.push(b(-3.3, 4.66, 1.47, 0.36, 0.16, 0.05, P.GOLD, { glow: true, group: "stainedGlass" }));
  // Centered gothic bell yoke, crown, skirt, and clapper flush against the amber cavity.
  t.push(b(-3.3, 4.64, 1.50, 0.56, 0.07, 0.05, P.IRON));
  t.push(b(-3.3, 4.46, 1.50, 0.14, 0.18, 0.05, P.IRON));
  t.push(b(-3.3, 4.24, 1.50, 0.24, 0.24, 0.05, P.IRON));
  t.push(b(-3.3, 4.18, 1.50, 0.30, 0.08, 0.05, P.IRON));
  t.push(b(-3.3, 4.10, 1.50, 0.07, 0.09, 0.05, P.IRON));
  t.push(b(-3.3, 5.41, 0.4, 1.66, 1.05, 1.66, P.STONE));
  t.push(b(-3.3, 5.52, 1.24, 0.62, 0.74, 0.10, P.PLUM_D));
  t.push(b(-3.3, 5.58, -0.44, 0.62, 0.74, 0.10, P.PLUM_D));
  t.push(b(-2.45, 5.58, 0.4, 0.10, 0.74, 0.62, P.PLUM_D));
  t.push(b(-4.15, 5.58, 0.4, 0.10, 0.74, 0.62, P.PLUM_D));
  t.push(b(-3.3, 6.46, 0.4, 2.18, 0.26, 2.18, P.ROOF));
  t.push(b(-3.3, 6.72, 0.4, 1.52, 0.55, 1.52, P.ROOF_L));
  t.push(b(-3.3, 7.27, 0.4, 0.88, 0.48, 0.88, P.ROOF));
  t.push(b(-3.3, 7.75, 0.4, 0.16, 1.05, 0.16, P.IRON_L));
  t.push(b(-3.3, 8.26, 0.4, 0.86, 0.15, 0.15, P.IRON_L));

  // Warm amber gothic lancet stained-glass windows with stone tracery mullions.
  for (const x of [-1.52, 1.52]) {
    t.push(b(x, 0.98, 2.04, 0.68, 1.18, 0.12, P.STONE_D));
    t.push(b(x, 1.10, 2.11, 0.44, 0.88, 0.08, x < 0 ? P.GOLD : P.AMBER, { glow: true, group: "stainedGlass" }));
    t.push(b(x, 1.10, 2.17, 0.07, 0.88, 0.05, P.IRON));
    t.push(b(x, 1.54, 2.17, 0.44, 0.07, 0.05, P.IRON));
  }
  for (const z of [-1.05, 0.0, 1.05]) {
    t.push(b(2.62, 0.98, z, 0.12, 1.14, 0.64, P.STONE_D));
    t.push(b(2.69, 1.10, z, 0.08, 0.84, 0.40, z === 0 ? P.GOLD : P.AMBER, { glow: true, group: "stainedGlass" }));
    t.push(b(2.74, 1.10, z, 0.05, 0.84, 0.07, P.IRON));
  }
  t.push(...lanternParts(2.2, 0.38, 2.42, 0.72, "stairLanterns"));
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
    for (let i = 0; i < 7; i++) {
      const width = 1.55 - i * 0.16;
      t.push(b((i % 2 ? -0.08 : 0.08), 0.35 + i * 0.48, (i % 3 - 1) * 0.06,
        width, 0.72, width * 0.88,
        [P.CYPRESS, P.CYPRESS_L, P.CYPRESS][i % 3], { ry: (i % 3 - 1) * 0.045 }));
    }
    t.push(b(0, 3.75, 0, 0.34, 0.68, 0.34, P.CYPRESS_L, { ry: 0.08 }));
  } else if (kind === "willow") {
    t.push(b(0, 0, 0, 0.55, 3.0, 0.55, P.TIMBER));
    for (const side of [-1, 1]) {
      t.push(b(side * 0.55, 1.35, 0, 1.35, 0.22, 0.28, P.TIMBER, { rz: side * 0.42 }));
      t.push(b(side * 1.0, 2.0, 0, 0.20, 1.25, 0.20, P.TIMBER, { rz: side * 0.65 }));
    }
    const clusters = [
      [-1.25, 2.15, 0.10, 1.55, 0.90, 1.30], [1.20, 2.20, -0.10, 1.60, 0.95, 1.35],
      [-0.45, 2.65, -0.25, 1.75, 1.00, 1.45], [0.65, 2.70, 0.20, 1.70, 0.95, 1.40],
      [0, 2.35, 0.85, 1.45, 0.85, 1.10], [-0.15, 2.30, -0.85, 1.50, 0.85, 1.15],
    ];
    clusters.forEach(([x, y, z, sx, sy, sz], i) => {
      t.push(b(x, y, z, sx, sy, sz,
        [P.WILLOW, P.CYPRESS_L, P.MOSS][i % 3], { ry: (i - 2) * 0.04 }));
    });
    for (const [x, z] of [[-1.45, 0.65], [-0.85, 0.90], [-0.20, 1.00], [0.55, 0.90], [1.35, 0.60], [-1.15, -0.65], [1.10, -0.65]]) {
      for (let level = 0; level < 3; level++) {
        t.push(b(x + level * 0.04, 1.75 - level * 0.48, z,
          0.28 - level * 0.04, 0.64, 0.28 - level * 0.04,
          level === 1 ? P.CYPRESS_L : P.WILLOW, { rz: x * 0.025 }));
      }
    }
  } else {
    t.push(b(0, 0, 0, 0.46, 3.4, 0.46, P.TIMBER));
    for (const side of [-1, 1]) {
      t.push(b(side * 0.42, 0, 0, 0.95, 0.18, 0.24, P.TIMBER, { rz: side * 0.18 }));
      t.push(b(side * 0.78, 1.85, 0, 1.75, 0.20, 0.20, P.TIMBER, { rz: side * 0.58 }));
      t.push(b(side * 0.95, 2.55, 0, 0.16, 1.05, 0.16, P.TIMBER, { rz: side * 0.82 }));
      t.push(b(side * 0.38, 3.05, 0, 1.25, 0.16, 0.16, P.TIMBER, { rz: side * 0.92 }));
      t.push(b(side * 1.25, 2.85, 0.08, 0.12, 0.72, 0.12, P.IRON_L, { rz: side * 0.72 }));
      t.push(b(side * 0.92, 3.55, -0.08, 0.12, 0.62, 0.12, P.TIMBER, { rz: side * 0.38 }));
    }
    t.push(b(0, 3.15, 0, 0.20, 1.45, 0.20, P.TIMBER, { rz: 0.18 }));
    t.push(b(-0.72, 2.72, 0, 0.14, 0.72, 0.14, P.IRON_L, { rz: -0.72 }));
    t.push(b(0.72, 3.12, 0, 0.14, 0.72, 0.14, P.IRON_L, { rz: 0.72 }));
    t.push(b(0, 4.35, 0, 0.12, 0.62, 0.12, P.TIMBER, { rz: -0.22 }));
    t.push(b(-0.18, 0.05, 0.30, 0.85, 0.14, 0.20, P.TIMBER, { ry: 0.35 }));
    t.push(b(0.20, 0.05, -0.28, 0.75, 0.14, 0.20, P.TIMBER, { ry: -0.35 }));
  }
  return t;
}

function cottageTemplate(variant) {
  const walls = [P.PLASTER, P.STONE_L, P.MOSS_D];
  const t = [];
  // Deep bedrock foundation skirt eliminates visual floating on slopes or cliff shoulders.
  t.push(b(0, -2.4, 0, 4.1, 2.68, 3.5, P.STONE_D));
  t.push(b(0, 0.25, 0, 3.6, 2.1, 3.0, walls[variant % walls.length]));
  for (const x of [-1.65, 1.65]) {
    for (const z of [-1.35, 1.35]) t.push(b(x, 0.25, z, 0.18, 2.1, 0.18, P.TIMBER));
  }
  t.push(b(0, 0.25, 1.53, 0.85, 1.45, 0.12, P.TIMBER));
  t.push(b(0, 1.65, 1.6, 1.05, 0.18, 0.14, P.STONE_L));
  // Warm amber cottage windows on front, side, and gable with dark cross mullions.
  for (const x of [-1.05, 1.05]) {
    t.push(b(x, 0.8, 1.54, 0.62, 0.72, 0.1, P.PLUM_D));
    t.push(b(x, 0.9, 1.61, 0.44, 0.52, 0.08, variant % 2 ? P.GOLD : P.AMBER, { glow: true, group: "cottageWindows" }));
    t.push(b(x, 0.9, 1.66, 0.06, 0.52, 0.05, P.IRON));
    t.push(b(x, 1.13, 1.66, 0.44, 0.06, 0.05, P.IRON));
  }
  for (const side of [-1, 1]) {
    t.push(b(side * 1.84, 0.9, 0, 0.10, 0.72, 0.62, P.PLUM_D));
    t.push(b(side * 1.90, 0.98, 0, 0.08, 0.54, 0.42, P.GOLD, { glow: true, group: "cottageWindows" }));
  }
  // Proper A-frame pitched roof (left +rz slopes down left, right -rz slopes down right).
  t.push(b(-1.10, 2.62, 0, 2.48, 0.24, 3.65, P.ROOF, { rz: 0.48 }));
  t.push(b(1.10, 2.62, 0, 2.48, 0.24, 3.65, P.ROOF, { rz: -0.48 }));
  // Subtle slate shingle course & moss tuft flush on cottage roof slopes.
  for (const side of [-1, 1]) {
    const cx = side * 1.10;
    const rz = side === -1 ? 0.48 : -0.48;
    t.push(roofSurfacePart(cx, 2.62, 0.24, rz, 0.0, side < 0 ? 0.45 : -0.45, 0.76, 0.055, 2.1, P.ROOF_L, 0.005));
    t.push(roofSurfacePart(cx, 2.62, 0.24, rz, side * 0.48, side < 0 ? -0.95 : 0.90, 0.62, 0.065, 0.85, variant % 2 ? P.MOSS_D : P.MOSS, 0.008));
  }
  t.push(b(0, 3.22, 0, 0.26, 0.24, 3.76, P.ROOF_L));
  // Front & back gable masonry filling beneath the pitched roof.
  for (const gz of [1.46, -1.46]) {
    t.push(b(0, 2.35, gz, 3.2, 0.36, 0.18, walls[variant % walls.length]));
    t.push(b(0, 2.71, gz, 2.0, 0.32, 0.18, walls[variant % walls.length]));
    t.push(b(0, 3.03, gz, 0.9, 0.24, 0.18, walls[variant % walls.length]));
  }
  t.push(b(1.05, 2.45, -0.65, 0.56, 1.65, 0.56, P.STONE_D));
  t.push(b(1.05, 4.10, -0.65, 0.72, 0.16, 0.72, P.STONE_L));
  t.push(b(0, 2.42, 1.56, 0.52, 0.50, 0.1, P.PLUM_D));
  t.push(b(0, 2.50, 1.63, 0.30, 0.32, 0.08, P.AMBER, { glow: true, group: "cottageWindows" }));
  return t;
}

export function mountainTemplate(seed, band = 0, heightScale = 1, verticalScale = 1) {
  return hillTemplate(seed, band, heightScale, verticalScale);
}

export function terrainTemplate(record) {
  if (record.kind === "cap") return [];
  const h = hash2(Math.round(record.x * 10), Math.round(record.z * 10));
  if (record.kind === "outcrop") {
    const parts = [];
    const rock = [
      [0, 0, 0, 0.62, 0.75, 0.58, record.c],
      [-0.16, 0.42, 0.10, 0.42, 0.48, 0.46, P.ROCK],
      [0.18, 0.78, -0.08, 0.28, 0.40, 0.34, P.STONE_D],
    ];
    rock.forEach(([ox, oy, oz, wx, hy, dz, color], i) => {
      parts.push(b(record.x + record.sx * ox, record.y + record.sy * oy,
        record.z + record.sz * oz, record.sx * wx, record.sy * hy, record.sz * dz, color,
        { ry: record.ry + (i - 1) * 0.18 }));
    });
    parts.push(b(record.x, record.y + record.sy * 1.08, record.z,
      record.sx * 0.20, 0.16, record.sz * 0.16, h % 4 === 0 ? P.MOSS : P.MOSS_D,
      { ry: record.ry, shape: "hill" }));
    return parts;
  }
  const parts = [];
  const tiers = 7;
  let cursor = record.y;
  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1);
    const taper = 1 - t * 0.62;
    const sy = record.sy / tiers * 1.42;
    const widthPulse = 0.96 + ((h >>> (i + 3)) % 3) * 0.02;
    const depthPulse = 0.90 + ((h >>> (i + 8)) % 3) * 0.10;
    const offset = i === 0 ? 0 : Math.sin(i * 1.9 + (h % 11)) * record.sx * 0.18 * (0.30 + 0.70 * t)
      + (((h >>> (i % 6 + 4)) % 5) - 2) * record.sx * 0.10 * (0.25 + 0.75 * t);
    const depthOffset = i === 0 ? 0 : Math.cos(i * 1.4 + (h % 7)) * record.sz * 0.16 * (0.30 + 0.70 * t);
    const color = i < 2 ? "#3f4650" : i < 4 ? P.MOSS_D : i % 2 ? P.MOSS : P.MOSS_L;
    parts.push(b(record.x + offset, cursor, record.z + depthOffset,
      record.sx * taper * widthPulse, sy, record.sz * taper * depthPulse, color,
      { shape: "hill", ry: record.ry + (i === 0 ? 0 : ((h % 7) - 3) * 0.12 + (i % 2 ? 0.12 : -0.12)) }));
    cursor += sy * 0.64;
  }
  parts.push(b(record.x, cursor - 0.08, record.z,
    record.sx * 0.20, 0.08, record.sz * 0.16, h % 4 === 0 ? P.MOSS : P.MOSS_D, { ry: record.ry }));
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
  const isChapel = t.x === CHAPEL.x && t.z === CHAPEL.z;
  const front = t.z + t.d / 2 + 0.03;
  for (let i = 0; i < Math.floor(t.w / 2); i++) {
    const x = t.x - t.w / 2 + 1 + i * 2;
    // Leave clean opening in chapel terrace facade where the gate-to-chapel stair lands.
    if (isChapel && x > -0.7 && x < 2.7) continue;
    standard.push(b(x, 0.25, front, 1.75, Math.max(0.3, t.y - 0.5), 0.18,
      i % 3 ? P.STONE : P.STONE_L));
  }
  let dir = "south";
  if (t.z < -BOARD_Z) dir = "south";
  else if (t.z > BOARD_Z) dir = "north";
  else if (t.x < -BOARD_X) dir = "east";
  else if (t.x > BOARD_X) dir = "west";
  const offset = isChapel ? -5 : 0;
  // Chapel stair descends cleanly onto gate terrace (y=2.2) with no buried bottom steps.
  const baseY = isChapel ? GATE.y - 0.2 : 0;
  const steps = isChapel ? 4 : 5;
  const span = t.y - baseY;
  for (let i = 0; i < steps; i++) {
    const y = t.y - (i + 1) * (span / steps);
    const h = span / steps + 0.04;
    if (dir === "south" || dir === "north") {
      const sign = dir === "south" ? 1 : -1;
      standard.push(b(t.x + offset, y, t.z + sign * (t.d / 2 + 0.35 + i * 0.55),
        2.4, h, 0.62, i % 2 ? P.STONE : P.STONE_L));
    } else {
      const sign = dir === "east" ? 1 : -1;
      const sx = t.x + sign * (t.w / 2 + 0.35 + i * 0.55);
      // Keep east/west stairs strictly outside the playable 22×16 arena.
      if (Math.abs(sx) - 0.32 < BOARD_X) continue;
      standard.push(b(sx, y, t.z, 0.62, h, 2.4, i % 2 ? P.STONE : P.STONE_L));
    }
  }
}

export function build(ctx) {
  const { THREE, box, hillGeometry = box, dummy, decorGroup, decorMats, tmpColor } = ctx;
  disposeDuskDiorama();

  const standard = [], glow = [], fog = [];
  const mark = (name, n = 1) => { duskDiorama.features[name] = (duskDiorama.features[name] || 0) + n; };
  const addLantern = (x, y, z, s = 1) => {
    for (const part of lanternParts(x, y, z, s)) (part.glow ? glow : standard).push(part);
    mark("lanterns");
  };

  const nearColors = ["#4a6354", "#556158", "#46534b", "#5e665f", "#3d354b"];
  const pathColors = ["#6e716d", "#787974", "#66686a", "#7f7b75"];
  const farColors = ["#2e4236", "#35473c", "#3e4e41", "#2c3d34"];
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
    standard.push(b(slab.x, ISLAND.valleyY - 3.12, slab.z,
      slab.size, 3.12, slab.size, "#3f4650"));
  }

  for (const terrain of terrainRecords()) {
    const template = terrainTemplate(terrain);
    const parts = terrain.kind === "hill" ? collapseHillTemplate(template) : template;
    standard.push(...parts);
    if (parts.length) {
      mark("terrain");
      mark("terrainParts", parts.length);
    }
  }

  const cliffs = cliffRecords();
  for (const part of cliffs) {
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
    if (part.moss) {
      const ledgeOutward = outward;
      standard.push(b(part.x + dx * ledgeOutward, part.y + part.sy - 0.06,
        part.z + dz * ledgeOutward, part.sx * 0.72, 0.10, part.sz * 0.72,
        hash2(part.x, part.z) % 2 ? P.MOSS : P.MOSS_D));
    }
    if (part.level === 0) {
      standard.push(b(part.x + dx * outward, -0.12, part.z + dz * outward,
        part.sx + 0.42, 0.28, part.sz + 0.42, P.MOSS));
    }
  }
  const cliffDress = cliffDressingParts(cliffs);
  standard.push(...cliffDress);
  mark("cliffDressing", cliffDress.length);
  const talus = cliffTalusRecords();
  for (const t of talus) {
    standard.push(b(t.x, t.y, t.z, t.sx, t.sy, t.sz, t.c, { ry: t.ry || 0 }));
  }
  mark("cliffTalus", talus.length);

  for (const terrace of TERRACES) emitTerrace(terrace, standard);
  emitTemplate(chapelTemplate(), CHAPEL, standard, glow);
  mark("chapel");
  emitTemplate(crookedGateTemplate(), GATE, standard, glow);
  mark("gate");
  const perimeter = courtyardPerimeterParts();
  for (const part of perimeter) (part.glow ? glow : standard).push(part);
  mark("perimeterFences");
  const upperFences = upperTerraceFenceParts();
  for (const part of upperFences) (part.glow ? glow : standard).push(part);
  mark("fences", 4);
  for (const [x, z, y, ry, s, kind] of GRAVES) {
    // Keep the swinging wrought-iron gate leaves & archway passage clear of headstones.
    if (Math.abs(x - GATE.x) < 3.5 && Math.abs(z - GATE.z) < 2.0) continue;
    emitTemplate(graveTemplate(kind), { x, y, z, ry, s }, standard, glow);
    mark("graveyard");
  }
  for (const [x, z, y, s, kind] of TREES) {
    emitTemplate(treeTemplate(kind), { x, y, z, ry: (hash2(x, z) % 17) / 17 * Math.PI * 2, s }, standard, glow);
    mark("trees");
    if (kind === "bare") mark("bareTrees");
  }
  for (const detail of innerDetailRecords()) {
    // Keep auto-scattered crypts/trees clear of stepped terrace aprons so none clip out of walls.
    if (TERRACES.some((t) => Math.abs(detail.x - t.x) <= t.w / 2 + 2.8
      && Math.abs(detail.z - t.z) <= t.d / 2 + 2.8)) continue;
    const template = detail.type === "tree" ? treeTemplate(detail.kind) : graveTemplate(detail.kind);
    emitTemplate(template, detail, standard, glow);
    mark(detail.type === "tree" ? "trees" : "graveyard");
    if (detail.type === "tree" && detail.kind === "bare") mark("bareTrees");
  }
  const outerForest = outerForestRecords();
  for (const tree of outerForest) {
    emitTemplate(treeTemplate(tree.kind), tree, standard, glow);
    if (tree.kind === "bare") mark("bareTrees");
  }
  mark("outerForest", outerForest.length);
  for (const [x, z, y, ry, s, variant] of VILLAGE) {
    emitTemplate(cottageTemplate(variant), { x, y, z, ry, s }, standard, glow);
    mark("village");
  }
  const valleyItems = valleyRecords();
  for (const cottage of valleyItems) {
    emitTemplate(cottageTemplate(cottage.variant), cottage, standard, glow);
    mark("valley");
  }
  const valleyLife = valleyTownLifeParts(valleyItems);
  for (const part of valleyLife) (part.glow ? glow : standard).push(part);
  mark("valleyLife", valleyLife.length);
  const valleyHamlet = valleyHamletClusterParts(valleyItems);
  for (const part of valleyHamlet) (part.glow ? glow : standard).push(part);
  mark("valleyHamlet", valleyHamlet.length);
  const satPlots = ctx.duskValleyGraveyards || VALLEY_GRAVEYARDS || DEFAULT_VALLEY_GRAVEYARDS;
  const valleyGround = (x, z) => ISLAND.valleyY + duskGroundRise(x, z);
  const satGraves = valleySatelliteGraveyardParts(satPlots, valleyGround, graveTemplate);
  for (const part of satGraves) (part.glow ? glow : standard).push(part);
  mark("valleyGraveyards", satPlots.length);
  const laneParts = valleyPathParts(VALLEY_PATHS, valleyGround);
  for (const part of laneParts) (part.glow ? glow : standard).push(part);
  mark("valleyPaths", VALLEY_PATHS.length);
  const mountains = rangeRecords();
  for (const mountain of mountains) {
    const template = collapseHillTemplate(
      mountainTemplate(mountain.seed, mountain.band, mountain.heightScale, mountain.verticalScale),
    );
    emitTemplate(template, { ...mountain, y: mountain.baseY ?? mountain.y }, standard, glow);
    mark("mountains");
  }
  const approach = fogApproachParts();
  for (const part of approach) (part.glow ? glow : standard).push(part);
  mark("fogApproach");
  mark("fogPath", approach.filter((part) => part.kind === "path").length);
  mark("stairs", approach.filter((part) => part.kind === "stair").length);
  const details = surfaceDetailParts();
  standard.push(...details);
  mark("vegetation", details.filter((part) => ["grass", "shrub", "flower", "bramble"].includes(part.kind)).length);
  mark("paving", details.filter((part) => part.kind === "paving").length);
  mark("cairns", details.filter((part) => part.kind === "cairn").length);
  const roosts = roostParts();
  standard.push(...roosts);
  mark("ravens", roosts.filter((part) => part.kind === "raven").length);
  mark("roosts", roosts.filter((part) => part.kind === "roost").length);
  fog.push(...fogBankParts());
  mark("fogBanks", fog.length);
  const placedLanterns = [];
  for (const [lx, lz, ly] of LANTERNS) {
    // Skip duplicates crowding the gate piers/bracket lanterns.
    if (Math.hypot(lx - (GATE.x + 2.75), lz - GATE.z) < 2.2
      || Math.hypot(lx - (GATE.x - 2.75), lz - GATE.z) < 2.2) continue;
    const hitsGrave = GRAVES.some(([gx, gz]) => Math.hypot(lx - gx, lz - gz) < 1.3);
    const nx = hitsGrave ? lx + 1.45 : lx;
    const nz = lz;
    if (placedLanterns.some(([px, pz]) => Math.hypot(nx - px, nz - pz) < 1.4)) continue;
    placedLanterns.push([nx, nz]);
    addLantern(nx, ly, nz);
  }

  // Group glow parts deterministically so @rig can pulse stained glass, lanterns & windows.
  const groupedGlow = [];
  const glowRanges = {};
  const glowGroups = ["stainedGlass", "gateLanterns", "stairLanterns", "cottageWindows", "valleyLamps", "lanterns", "other"];
  for (const g of glowGroups) {
    const items = glow.filter((part) => (part.group || "other") === g);
    if (!items.length) continue;
    glowRanges[g] = { start: groupedGlow.length, count: items.length };
    groupedGlow.push(...items);
  }

  const addBatch = (list, name, material, geometry = box, registerMaterial = true) => {
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(geometry, material, list.length);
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
    if (registerMaterial) decorMats.push(material);
    duskDiorama.meshes.push(mesh);
    duskDiorama.batches.push(name);
    return mesh;
  };
  const structureMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.86, metalness: 0.03, flatShading: true,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  const structureMesh = addBatch(standard.filter((part) => part.shape !== "hill"), "dusk-structure", structureMaterial);
  if (structureMesh) { structureMesh.castShadow = true; structureMesh.receiveShadow = true; }
  const hillsMesh = addBatch(standard.filter((part) => part.shape === "hill"), "dusk-hills", structureMaterial, hillGeometry, false);
  if (hillsMesh) { hillsMesh.castShadow = false; hillsMesh.receiveShadow = true; }
  const glowMesh = addBatch(groupedGlow, "dusk-glow",
    new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }));
  const fogBatch = addBatch(fog, "dusk-fog",
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.06, depthWrite: false, toneMapped: false }));
  if (fogBatch) fogBatch.renderOrder = 2;

  duskDiorama.glowRanges = glowRanges;
  duskDiorama.refs = { structureMesh, hillsMesh, glowMesh, fogMesh: fogBatch };
  duskDiorama.instances = standard.length + groupedGlow.length + fog.length;
  if (ctx.duskAnchors) writeDuskAnchors(ctx.duskAnchors);
  duskDiorama.built = true;
}
