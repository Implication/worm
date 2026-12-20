import {
  P, TERRACES, GRAVES, TREES, ROOSTS, CHAPEL, GATE,
} from "./dusk-tables.js";
import { islandSlabs } from "./dusk-composition.js";

const BOARD_X = 10.5;
const BOARD_Z = 7.5;

function part(x, y, z, sx, sy, sz, c, extra = {}) {
  return { x, y, z, sx, sy, sz, c, glow: false, rx: 0, ry: 0, rz: 0, ...extra };
}

function hash2(x, z) {
  return ((x * 73856093) ^ (z * 19349663)) >>> 0;
}

function clearOfBoard(p) {
  return Math.abs(p.x) - p.sx / 2 >= BOARD_X || Math.abs(p.z) - p.sz / 2 >= BOARD_Z;
}

function onTerrace(x, z, margin = 0) {
  return TERRACES.some((t) => Math.abs(x - t.x) <= t.w / 2 + margin
    && Math.abs(z - t.z) <= t.d / 2 + margin);
}

function clearOfLandmarks(x, z, terrace) {
  if (terrace.x === CHAPEL.x && terrace.z === CHAPEL.z
    && Math.abs(x - CHAPEL.x) < 5.6 && Math.abs(z - CHAPEL.z) < 4.6) return false;
  if (terrace.x === CHAPEL.x && terrace.z === CHAPEL.z
    && x > -0.8 && x < 2.8 && z > -15.6) return false;
  if (terrace.x === GATE.x && terrace.z === GATE.z
    && Math.abs(x - GATE.x) < 3.8 && Math.abs(z - GATE.z) < 2.8) return false;
  return !GRAVES.some(([gx, gz, gy]) => Math.abs(gy - terrace.y) < 0.6
    && Math.abs(x - gx) < 1.45 && Math.abs(z - gz) < 1.25);
}

function addGrass(parts, x, y, z, h, scale = 1) {
  const p = part(x, y, z, 0.10 * scale, (0.35 + (h % 5) * 0.09) * scale,
    0.10 * scale, [P.MOSS_L, P.MOSS, P.CYPRESS_L][h % 3], { kind: "grass", ry: (h % 9) * 0.2 });
  if (clearOfBoard(p)) parts.push(p);
}

function addShrub(parts, x, y, z, h, scale = 1) {
  for (let i = 0; i < 3; i++) {
    const p = part(x + ((h >>> (i + 2)) % 5 - 2) * 0.22 * scale, y,
      z + ((h >>> (i + 7)) % 5 - 2) * 0.20 * scale,
      (0.55 + (h % 3) * 0.12) * scale, (0.48 + (h % 4) * 0.10) * scale,
      (0.55 + ((h >>> 3) % 3) * 0.12) * scale,
      [P.CYPRESS, P.WILLOW, P.MOSS_D][(h + i) % 3], { kind: "shrub", ry: (h % 11) * 0.15 });
    if (clearOfBoard(p)) parts.push(p);
  }
}

function addBramble(parts, x, y, z, h, scale = 1) {
  for (let i = 0; i < 5; i++) {
    const p = part(x + ((h >>> i) % 5 - 2) * 0.18 * scale, y + 0.08 * scale,
      z + ((h >>> (i + 3)) % 5 - 2) * 0.18 * scale,
      0.07 * scale, (0.45 + (h % 4) * 0.12) * scale, 0.07 * scale,
      i % 2 ? P.TIMBER : P.IRON_L, { kind: "bramble", rz: ((h >>> i) % 5 - 2) * 0.18 });
    if (clearOfBoard(p)) parts.push(p);
  }
  for (let i = 0; i < 3; i++) {
    const p = part(x + (i - 1) * 0.24 * scale, y + 0.28 * scale,
      z + (i % 2 ? 0.16 : -0.12) * scale, 0.28 * scale, 0.16 * scale, 0.24 * scale,
      P.MOSS_D, { kind: "bramble" });
    if (clearOfBoard(p)) parts.push(p);
  }
}

export function surfaceDetailParts() {
  const parts = [];
  const paving = (x, y, z, sx, sz, h) => {
    const p = part(x, y, z, sx, 0.035, sz,
      ["#787473", "#6b686a", "#5f6260", "#7f7b78"][Math.abs(h) % 4], { kind: "paving" });
    if (clearOfBoard(p)) parts.push(p);
  };

  for (let x = -10.5; x <= 10.5; x += 1.5) {
    for (const z of [-8.05, 8.05]) paving(x, 0, z, 1.35, 0.55, Math.round(x * 10 + z));
  }
  for (let z = -7.5; z <= 7.5; z += 1.5) {
    for (const x of [-11.05, 11.05]) paving(x, 0, z, 0.55, 1.35, Math.round(x * 10 + z));
  }

  for (const slab of islandSlabs()) {
    if (slab.underlay || slab.far) continue;
    const h = hash2(slab.x, slab.z);
    const northSouth = Math.abs(slab.x) <= 3 && Math.abs(slab.z) > BOARD_Z;
    const eastWest = Math.abs(slab.z) <= 3 && Math.abs(slab.x) > BOARD_X;
    if (northSouth || eastWest) {
      for (const side of [-0.42, 0.42]) {
        paving(slab.x + (eastWest ? 0 : side), 0.10, slab.z + (eastWest ? side : 0),
          eastWest ? 1.4 : 1.25, eastWest ? 1.25 : 1.4, h);
      }
    }
    if (onTerrace(slab.x, slab.z, 0.4)) continue;
    if (h % 3 === 0) {
      for (let i = 0; i < 2; i++) {
        addGrass(parts, slab.x + ((h >>> (i + 3)) % 5 - 2) * 0.35,
          0, slab.z + ((h >>> (i + 8)) % 5 - 2) * 0.35, h + i, 0.9);
      }
    }
    if (h % 9 === 0) addShrub(parts, slab.x, 0, slab.z, h, 1.0);
    if (h % 13 === 0) {
      const p = part(slab.x + 0.4, 0.08, slab.z - 0.3, 0.22, 0.26, 0.22,
        h % 3 === 0 ? "#8f5c3e" : h % 2 ? P.ROSE : P.CRIMSON, { kind: "flower" });
      if (clearOfBoard(p)) parts.push(p);
    }
    if (h % 11 === 0) {
      const brush = part(slab.x - 0.55, 0.06, slab.z + 0.42, 0.48, 0.34, 0.44,
        h % 2 ? "#7a4d3b" : "#9c6844", { kind: "shrub", ry: (h % 7) * 0.25 });
      if (clearOfBoard(brush)) parts.push(brush);
    }
  }

  for (const t of TERRACES) {
    for (let x = t.x - t.w / 2 + 1; x <= t.x + t.w / 2 - 0.5; x += 2.2) {
      for (let z = t.z - t.d / 2 + 1; z <= t.z + t.d / 2 - 0.5; z += 2.2) {
        if (clearOfLandmarks(x, z, t)) paving(x, t.y + 0.19, z, 1.65, 1.65, Math.round(x * 7 + z * 11));
      }
    }
    const edgePoints = [];
    for (let x = t.x - t.w / 2 + 0.8; x <= t.x + t.w / 2 - 0.5; x += 2.4) {
      edgePoints.push([x, t.z - t.d / 2 + 0.35], [x, t.z + t.d / 2 - 0.35]);
    }
    for (let z = t.z - t.d / 2 + 1.2; z <= t.z + t.d / 2 - 0.8; z += 2.4) {
      edgePoints.push([t.x - t.w / 2 + 0.35, z], [t.x + t.w / 2 - 0.35, z]);
    }
    edgePoints.forEach(([x, z], i) => {
      if (!clearOfLandmarks(x, z, t)) return;
      const h = hash2(x + 91, z - 37) + i;
      if (i % 5 === 0) addShrub(parts, x, t.y + 0.18, z, h, 0.72);
      else addGrass(parts, x, t.y + 0.18, z, h, 0.85);
    });
  }

  GRAVES.forEach(([x, z, y], i) => {
    if (z >= 25) {
      for (let j = 0; j < 3; j++) {
        addGrass(parts, x + (j - 1) * 0.42, y + 0.02, z + (j % 2 ? 0.35 : -0.28), i + j, 1.05);
      }
      if (i % 2 === 0) addBramble(parts, x + 1.05, y, z + 0.75, i + 19, 0.9);
    }
    if (i % 4 !== 0) return;
    for (let level = 0; level < 3; level++) {
      const p = part(x + 1.25 + level * 0.08, y + level * 0.22, z + 1.05,
        0.72 - level * 0.14, 0.24, 0.62 - level * 0.10,
        level === 2 ? P.STONE_L : P.STONE_D, { kind: "cairn", ry: i * 0.13 });
      if (clearOfBoard(p)) parts.push(p);
    }
  });
  return parts.filter(clearOfBoard);
}

function emitLocal(template, placement) {
  const { x, y, z, ry = 0, s = 1 } = placement;
  const cos = Math.cos(ry), sin = Math.sin(ry);
  return template.map((p) => {
    const lx = p.x * s, lz = p.z * s;
    return { ...p, x: x + lx * cos + lz * sin, y: y + p.y * s, z: z - lx * sin + lz * cos,
      sx: p.sx * s, sy: p.sy * s, sz: p.sz * s, ry: ry + (p.ry || 0) };
  });
}

function ravenTemplate() {
  return [
    part(0, 0, 0, 0.42, 0.28, 0.24, P.IRON, { kind: "raven" }),
    part(0.16, 0.22, 0, 0.20, 0.20, 0.20, P.PLUM_D, { kind: "raven" }),
    part(0.29, 0.27, 0, 0.16, 0.07, 0.07, P.AMBER, { kind: "raven" }),
    part(-0.28, 0.05, 0, 0.22, 0.10, 0.16, P.IRON_L, { kind: "raven" }),
  ];
}

export function roostParts() {
  const parts = [];
  for (const [x, z, y, s, ry] of ROOSTS) {
    const perch = [
      part(0, 0, 0, 0.14, 1.85, 0.14, P.TIMBER, { kind: "roost" }),
      part(0, 1.82, 0, 1.35, 0.12, 0.12, P.IRON_L, { kind: "roost" }),
    ];
    parts.push(...emitLocal(perch, { x, y, z, ry, s }));
    for (const bx of [-0.38, 0.38]) {
      const bird = ravenTemplate().map((p) => ({ ...p, x: p.x + bx }));
      parts.push(...emitLocal(bird, { x, y: y + 1.94 * s, z, ry, s }));
    }
  }
  return parts.filter(clearOfBoard);
}
