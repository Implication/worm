import { P, DUSK_APPROACH_ANGLE as APPROACH_ANGLE } from "./dusk-tables.js";
import { ISLAND, duskGroundRise } from "./dusk-composition.js";

function part(x, y, z, sx, sy, sz, c, extra = {}) {
  return { x, y, z, sx, sy, sz, c, glow: false, rx: 0, ry: 0, rz: 0, ...extra };
}

function hash(seed, salt) {
  return ((seed >>> 0) ^ ((salt + 1) * 0x9e3779b9)) >>> 0;
}

/** Original DUSK scenery: low overlapping ridges with moss, never snow peaks. */
export function hillTemplate(seed, band = 0, heightScale = 1, verticalScale = 1) {
  const h = hash(seed, band + 17);
  const height = [3.8, 6.0, 8.2][band] * verticalScale * heightScale * (0.85 + (h % 7) * 0.04);
  const width = 16.5 + (h % 5) * 0.65;
  const depth = 11.2 + ((h >>> 4) % 5) * 0.55;
  const rock = band === 2 ? "#62576a" : P.ROCK;
  const rockDark = band === 2 ? "#4b4654" : P.ROCK_D;
  const tiers = 8;
  const parts = [];
  let cursor = 0;
  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1);
    const taper = 1 - t * 0.62;
    const tierHeight = height / tiers * 1.42;
    const widthPulse = 0.90 + ((h >>> (i + 3)) % 3) * 0.10;
    const depthPulse = 0.88 + ((h >>> (i + 8)) % 3) * 0.12;
    const driftX = Math.sin(i * 1.7 + (h % 11)) * width * 0.28 * (0.35 + 0.65 * t)
      + (((h >>> (i + 5)) % 3) - 1) * width * 0.08;
    const driftZ = Math.cos(i * 1.3 + (h % 7)) * depth * 0.30 * (0.35 + 0.65 * t);
    const color = i < 2 ? "#353c48"
      : i < 4 ? [rockDark, "#463d52", P.MOSS_D][i % 3]
        : [P.MOSS_D, P.MOSS, "#3d4d44"][i % 3];
    parts.push(part(driftX, cursor, driftZ, width * taper * widthPulse, tierHeight, depth * taper * depthPulse, color,
      { shape: "hill", ry: (i % 2 ? 0.14 : -0.14) + (((h >>> i) % 5) - 2) * 0.09 }));
    cursor += tierHeight * 0.64;
  }
  return parts;
}

export function createDuskHillGeometry(THREE) {
  const geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 10, 6);
  const position = geometry.attributes.position;
  for (let i = 0; i < position.count; i++) {
    const px = position.getX(i);
    const py = position.getY(i);
    const pz = position.getZ(i);
    const t = Math.max(0, Math.min(1, py + 0.5));
    const theta = Math.atan2(pz, px);
    // Asymmetric multi-ridge shoulders break up smooth gumdrop domes into craggy gothic silhouettes.
    const dome = 0.10 + 0.90 * Math.sqrt(Math.max(0, 1 - t * t));
    const shoulder = 1
      + Math.sin(theta * 3 - 0.8) * 0.11 * Math.sin(t * Math.PI)
      + Math.cos(theta * 5 + 1.1) * 0.065 * (1 - t * 0.4)
      + Math.sin(t * 9 + px * 13 + pz * 17) * 0.045;
    const ridgePull = t > 0.25 ? Math.cos(theta * 2 + 0.5) * 0.08 * Math.min(1, (t - 0.25) * 1.4) : 0;
    const profile = dome * shoulder * (1 + ridgePull);
    position.setX(i, px * profile);
    position.setZ(i, pz * profile);
  }
  position.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
}

/** Keep the authored courses for placement tests, but render one solid mound. */
export function collapseHillTemplate(parts) {
  const courses = parts.filter((part) => part.shape === "hill");
  if (!courses.length) return [];
  const base = courses[0];
  let bottom = Infinity;
  let top = -Infinity;
  for (const course of courses) {
    bottom = Math.min(bottom, course.y);
    top = Math.max(top, course.y + course.sy);
  }
  const moss = courses.find((course) => course.c === P.MOSS)
    || courses[courses.length - 2] || base;
  return [{
    ...base,
    y: bottom,
    sy: Math.max(0.5, top - bottom),
    c: moss.c,
    shape: "hill",
  }];
}

const approachGround = (radius) => {
  const x = Math.cos(APPROACH_ANGLE) * radius;
  const z = Math.sin(APPROACH_ANGLE) * radius;
  return ISLAND.valleyY + duskGroundRise(x, z);
};
const approachPoint = (radius, side = 0) => {
  const tangent = side;
  return {
    x: Math.cos(APPROACH_ANGLE) * radius - Math.sin(APPROACH_ANGLE) * tangent,
    z: Math.sin(APPROACH_ANGLE) * radius + Math.cos(APPROACH_ANGLE) * tangent,
  };
};

function approachLantern(radius, side, y = approachGround(radius)) {
  const { x, z } = approachPoint(radius, side);
  return [
    part(x, y, z, 0.14, 1.65, 0.14, P.IRON, { kind: "lantern" }),
    part(x, y + 1.65, z, 0.40, 0.10, 0.40, P.IRON_L, { kind: "lantern" }),
    part(x, y + 1.75, z, 0.28, 0.28, 0.28, P.AMBER, { kind: "lantern", glow: true }),
    part(x, y + 2.03, z, 0.40, 0.10, 0.40, P.IRON, { kind: "lantern" }),
  ];
}

/** A static valley route: paving leads to a descent from the island edge. */
export function fogApproachParts() {
  const parts = [];
  const start = 35.4;
  const stairEnd = 58;
  const stairY = (radius) => ISLAND.valleyY * Math.max(0, Math.min(1,
    (radius - start) / (stairEnd - start)));
  const tile = (radius, length, width, kind = "path") => {
    const { x, z } = approachPoint(radius);
    parts.push(part(x, approachGround(radius) + 0.04, z, length, 0.14, width,
      kind === "path" ? (Math.round(radius) % 2 ? P.STONE : P.STONE_L) : P.STONE_D,
      { kind, ry: -APPROACH_ANGLE }));
  };
  const stepRise = -ISLAND.valleyY / 19;
  for (let i = 0; i < 20; i++) {
    const radius = start + i * (stairEnd - start) / 19;
    const { x, z } = approachPoint(radius);
    const y = stairY(radius);
    // Solid buttressed risers keep steps visually rooted into the cliff face.
    const riserH = Math.min(3.2, stepRise + 1.8);
    const riserBase = Math.max(ISLAND.valleyY - 0.1, y - riserH);
    parts.push(part(x, riserBase, z, 1.24, y - riserBase + 0.08, 3.85,
      i % 2 ? P.STONE_D : P.ROCK, { kind: "stair", ry: -APPROACH_ANGLE }));
    parts.push(part(x, y + 0.02, z, 1.18, 0.10, 3.65, P.STONE_L,
      { kind: "stairTread", ry: -APPROACH_ANGLE }));
    for (const side of [-2.05, 2.05]) {
      const curb = approachPoint(radius, side);
      const curbBase = Math.max(ISLAND.valleyY - 0.1, y - riserH);
      parts.push(part(curb.x, curbBase, curb.z, 1.24, y - curbBase + 0.34, 0.36,
        P.STONE_D, { kind: "curb", ry: -APPROACH_ANGLE }));
    }
    if (i % 2 === 0 || i === 19) {
      for (const side of [-2.05, 2.05]) {
        const post = approachPoint(radius, side);
        parts.push(part(post.x, y + 0.28, post.z, 0.14, 1.05, 0.14, P.IRON,
          { kind: "rail" }));
      }
    }
    if (i < 19) {
      for (const side of [-2.05, 2.05]) {
        const rail = approachPoint(radius + 0.60, side);
        parts.push(part(rail.x, stairY(radius + 0.60) + 1.30, rail.z, 1.28, 0.10, 0.12, P.IRON_L,
          { kind: "rail", ry: -APPROACH_ANGLE }));
      }
    }
  }
  for (let i = 0; i < 14; i++) tile(stairEnd + (i + 0.5) * (34 / 14), 34 / 14 + 0.28, 3.2);
  parts.push(...approachLantern(start, -2.4, 0), ...approachLantern(start, 2.4, 0));
  parts.push(...approachLantern(stairEnd, -2.4), ...approachLantern(stairEnd, 2.4));
  parts.push(...approachLantern(80, -2.4), ...approachLantern(80, 2.4));
  return parts;
}

/** Low translucent slabs form layered fog without moving or simulating weather. */
export function fogBankParts() {
  const banks = [];
  const add = (x, z, y, sx, sz, ry, c, sy = 0.10) => {
    banks.push(part(x, y, z, sx, sy, sz, c, { kind: "fogBank", ry }));
  };
  const bands = [[52, 8], [68, 10], [86, 12], [108, 14], [132, 16]];
  bands.forEach(([radius, count], band) => {
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + band * 0.19;
      const r = radius + ((i * 17 + band * 13) % 7) * 0.45;
      const x = Math.cos(angle) * r, z = Math.sin(angle) * r;
      const ground = ISLAND.valleyY + duskGroundRise(x, z);
      add(x, z, ground + 0.35 + (i % 3) * 0.28,
        8 + (i % 4) * 1.2, 3.2 + (i % 3) * 0.5, -angle,
        ["#b58a9d", "#8a7188", "#c09aa4"][(i + band) % 3]);
    }
  });
  const valleyLayers = [
    [-11.2, 50, 20, 12, 5.5, 0.10],
    [-8.4, 76, 24, 16, 6.5, 0.12],
    [-5.6, 108, 28, 20, 7.5, 0.14],
  ];
  valleyLayers.forEach(([y, radius, count, sx, sz, sy], layer) => {
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + layer * 0.31;
      const r = radius + ((i * 11 + layer * 7) % 9) * 0.55;
      add(Math.cos(angle) * r, Math.sin(angle) * r, y + (i % 3) * 0.18,
        sx + (i % 4) * 1.2, sz, -angle,
        ["#b58a9d", "#8a7188", "#c09aa4"][(i + layer) % 3], sy);
    }
  });
  for (let i = 0; i < 8; i++) {
    const radius = 54 + i * 5;
    const { x, z } = approachPoint(radius, i % 2 ? 2.2 : -2.2);
    const ground = ISLAND.valleyY + duskGroundRise(x, z);
    add(x, z, ground + 0.55 + (i % 2) * 0.25, 4.8, 2.8, -APPROACH_ANGLE, "#c09aa4");
  }
  return banks;
}
