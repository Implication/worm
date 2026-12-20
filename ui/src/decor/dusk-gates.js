import { P, CHAPEL, GATE } from "./dusk-tables.js";

const BOARD_X = 10.5;
const BOARD_Z = 7.5;

function b(x, y, z, sx, sy, sz, c, extra = {}) {
  return { x, y, z, sx, sy, sz, c, glow: false, rx: 0, ry: 0, rz: 0, ...extra };
}

function clearOfBoard(p) {
  return Math.abs(p.x) - p.sx / 2 >= BOARD_X || Math.abs(p.z) - p.sz / 2 >= BOARD_Z;
}

/** Warm wrought-iron post lantern with optional hanging bracket arm. */
export function lanternPostParts(x, y, z, s = 1, extra = {}) {
  const { tag, bracketDir = 0, height = 1.85 } = extra;
  const meta = tag ? { group: tag } : {};
  const parts = [
    b(x, y, z, 0.30 * s, 0.22 * s, 0.30 * s, P.STONE_D, meta),
    b(x, y + 0.22 * s, z, 0.16 * s, height * s, 0.16 * s, P.IRON, meta),
  ];
  const topY = y + (0.22 + height) * s;
  const lx = x + bracketDir * 0.36 * s;
  if (bracketDir !== 0) {
    parts.push(
      b(x + bracketDir * 0.18 * s, topY - 0.08 * s, z, 0.44 * s, 0.10 * s, 0.10 * s, P.IRON_L, meta),
      b(x + bracketDir * 0.14 * s, topY - 0.22 * s, z, 0.08 * s, 0.28 * s, 0.08 * s, P.IRON_L, { rz: -bracketDir * 0.65, ...meta }),
      b(lx, topY - 0.26 * s, z, 0.08 * s, 0.22 * s, 0.08 * s, P.IRON_L, meta),
    );
    const ly = topY - 0.52 * s;
    parts.push(
      b(lx, ly + 0.24 * s, z, 0.42 * s, 0.10 * s, 0.42 * s, P.IRON, meta),
      b(lx, ly, z, 0.22 * s, 0.24 * s, 0.22 * s, P.AMBER, { glow: true, ...meta }),
      b(lx, ly - 0.10 * s, z, 0.36 * s, 0.09 * s, 0.36 * s, P.IRON_L, meta),
    );
  } else {
    parts.push(
      b(x, topY, z, 0.44 * s, 0.12 * s, 0.44 * s, P.IRON_L, meta),
      b(x, topY + 0.14 * s, z, 0.24 * s, 0.26 * s, 0.24 * s, P.AMBER, { glow: true, ...meta }),
      b(x, topY + 0.44 * s, z, 0.46 * s, 0.10 * s, 0.46 * s, P.IRON, meta),
      b(x, topY + 0.54 * s, z, 0.24 * s, 0.14 * s, 0.24 * s, P.IRON_L, meta),
    );
  }
  return parts;
}

/** Stone fence pier with stepped plinth, mossy ledge, and cap finial. */
export function stonePierParts(x, y, z, h = 1.65, w = 0.72, rz = 0) {
  return [
    b(x, y, z, w * 1.24, 0.28, w * 1.24, P.STONE_D, { rz }),
    b(x, y + 0.28, z, w, h, w, P.STONE, { rz }),
    b(x, y + 0.28 + h * 0.45, z, w * 1.06, 0.10, w * 1.06, P.STONE_L, { rz }),
    b(x, y + 0.28 + h, z, w * 1.26, 0.20, w * 1.26, P.STONE_L, { rz }),
    b(x, y + 0.48 + h, z, w * 0.78, 0.22, w * 0.78, P.STONE_D, { rz }),
    b(x, y + 0.48 + h * 0.02, z + w * 0.44, w * 0.42, 0.14, 0.12, P.MOSS, { rz }),
  ];
}

/** Straight wrought-iron fence span with optional low stone curb and corner piers. */
export function ironFenceSpanParts(length = 8, opts = {}) {
  const { curb = true, endPiers = false, height = 1.52, spacing = 0.58 } = opts;
  const t = [];
  const base = curb ? 0.34 : 0;
  if (curb) {
    t.push(b(0, 0, 0, length + 0.12, 0.34, 0.42, P.STONE_D));
    t.push(b(0, 0.30, 0, length + 0.18, 0.08, 0.50, P.STONE_L));
  }
  const half = length / 2;
  const count = Math.max(2, Math.floor(length / spacing));
  for (let i = 0; i <= count; i++) {
    const x = -half + (i / count) * length;
    const tall = i === 0 || i === count || i % 4 === 0;
    const ph = height + (tall ? 0.18 : 0);
    t.push(b(x, base, 0, tall ? 0.13 : 0.10, ph, tall ? 0.13 : 0.10, tall ? P.IRON_L : P.IRON));
    t.push(b(x, base + ph, 0, tall ? 0.22 : 0.17, tall ? 0.24 : 0.18, tall ? 0.22 : 0.17, P.IRON_L));
  }
  t.push(b(0, base + 0.30, 0, length, 0.12, 0.13, P.IRON));
  t.push(b(0, base + height - 0.18, 0, length, 0.13, 0.14, P.IRON_L));
  t.push(b(0, base + height - 0.46, 0, length, 0.09, 0.10, P.IRON));
  if (endPiers) {
    t.push(...stonePierParts(-half, 0, 0, height + 0.05, 0.68));
    t.push(...stonePierParts(half, 0, 0, height + 0.05, 0.68));
  }
  return t;
}

/** One wrought-iron swinging gate leaf hinged at x=0 extending by dir * width. */
function gateLeafParts(hingeX, width, dir, yaw, yBase = 0.08) {
  const leaf = [];
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const place = (lx, ly, lz, sx, sy, sz, c, extra = {}) => {
    leaf.push(b(
      hingeX + lx * cos + lz * sin,
      yBase + ly,
      -lx * sin + lz * cos,
      sx, sy, sz, c, { ry: yaw + (extra.ry || 0), rz: extra.rz || 0 },
    ));
  };
  const bars = 6;
  for (let i = 0; i <= bars; i++) {
    const f = i / bars;
    const lx = dir * f * width;
    const h = 2.45 + 0.55 * (1 - f) + Math.sin(f * Math.PI) * 0.25;
    place(lx, 0, 0, i === 0 || i === bars ? 0.14 : 0.10, h, 0.12, i === bars ? P.IRON_L : P.IRON);
    place(lx, h, 0, 0.18, 0.22, 0.18, P.IRON_L);
  }
  place(dir * width / 2, 0.45, 0, width, 0.12, 0.12, P.IRON);
  place(dir * width / 2, 1.35, 0, width, 0.12, 0.12, P.IRON_L);
  place(dir * width / 2, 2.38, 0, width, 0.13, 0.13, P.IRON_L);
  // Diagonal brace hints at old hand-forged wrought iron.
  place(dir * width * 0.5, 0.90, 0, width * 0.92, 0.08, 0.09, P.IRON_L, { rz: dir * 0.36 });
  return leaf;
}

/**
 * Prominent crooked gothic wrought-iron cemetery archway gate (matching dusk_target.jpg):
 * mossy stone piers, hanging lanterns, double arched iron scroll crown, cross finial,
 * and slightly ajar swinging double gate leaves.
 */
export function crookedGateTemplate() {
  const t = [];
  const pierX = 2.75;
  // Slightly crooked tilts lend cozy-gothic weathered charm; keep one bracket lantern per pier.
  t.push(...stonePierParts(-pierX, 0, 0, 3.15, 0.96, 0.035));
  t.push(...stonePierParts(pierX, 0, 0, 3.15, 0.96, -0.025));
  // Hanging inward gate brackets for clean warm amber silhouette glow without clutter.
  t.push(...lanternPostParts(-pierX - 0.10, 0.85, 0.72, 0.72, { tag: "gateLanterns", bracketDir: 1, height: 1.95 }));
  t.push(...lanternPostParts(pierX + 0.10, 0.85, 0.72, 0.72, { tag: "gateLanterns", bracketDir: -1, height: 1.95 }));

  // Double arched wrought-iron overhead frame spanning between the stone piers.
  const segs = 12;
  const halfSpan = pierX - 0.36;
  const archY = (x, lift = 0) => 3.35 + lift + 1.55 * (1 - (x / halfSpan) ** 2);
  for (let i = 0; i < segs; i++) {
    const x0 = -halfSpan + (i / segs) * (halfSpan * 2);
    const x1 = -halfSpan + ((i + 1) / segs) * (halfSpan * 2);
    const xm = (x0 + x1) / 2;
    const dx = x1 - x0;
    const len = Math.hypot(dx, archY(x1) - archY(x0)) + 0.10;
    const rzOuter = Math.atan2(archY(x1) - archY(x0), dx);
    t.push(b(xm, (archY(x0, 0.38) + archY(x1, 0.38)) / 2, 0, len, 0.16, 0.18, P.IRON_L, { rz: rzOuter }));
    t.push(b(xm, (archY(x0) + archY(x1)) / 2, 0, len, 0.14, 0.16, P.IRON, { rz: rzOuter }));
    // Radiating wrought-iron scroll spokes & decorative spear tips.
    const yIn = archY(xm);
    t.push(b(xm, yIn, 0, 0.11, 0.56, 0.11, P.IRON_L, { rz: -xm * 0.12 }));
    t.push(b(xm, yIn + 0.56, 0, 0.17, 0.24, 0.17, P.IRON_L, { rz: -xm * 0.12 }));
  }
  // Prominent gothic iron cross crowning the archway apex.
  const apexY = archY(0, 0.44);
  t.push(b(0, apexY + 0.10, 0, 0.20, 1.38, 0.20, P.IRON_L, { rz: 0.04 }));
  t.push(b(0, apexY + 0.88, 0, 0.96, 0.17, 0.17, P.IRON_L, { rz: 0.04 }));
  t.push(b(0, apexY + 1.48, 0, 0.26, 0.18, 0.26, P.IRON_L, { rz: 0.04 }));

  // Ajar double gate leaves so the archway frames an inviting dark passage toward the chapel.
  t.push(...gateLeafParts(-halfSpan + 0.08, 1.92, 1, -0.42));
  t.push(...gateLeafParts(halfSpan - 0.08, 1.92, -1, 0.82));
  return t;
}

function emit(template, x, y, z, ry, out) {
  const cos = Math.cos(ry), sin = Math.sin(ry);
  for (const part of template) {
    const p = {
      ...part,
      x: x + part.x * cos + part.z * sin,
      y: y + part.y,
      z: z - part.x * sin + part.z * cos,
      ry: ry + (part.ry || 0),
    };
    if (clearOfBoard(p)) out.push(p);
  }
}

/**
 * Courtyard perimeter iron fencing with stone piers framing the 22×16 playable arena,
 * leaving clear openings aligned to all 4 terrace stairs and warm stair-landing lanterns.
 */
export function courtyardPerimeterParts() {
  const parts = [];
  const zEdge = 8.75;
  const xEdge = 11.75;
  // North edge: open x = -5.8..-2.2 aligned with gate terrace stair at x = -4.
  emit(ironFenceSpanParts(5.95, { endPiers: true }), -8.775, 0, -zEdge, 0, parts);
  emit(ironFenceSpanParts(6.95, { endPiers: true }), 1.275, 0, -zEdge, 0, parts);
  emit(ironFenceSpanParts(6.95, { endPiers: true }), 8.275, 0, -zEdge, 0, parts);
  // South edge: open x = -2.2..+2.2 aligned with south terrace stair at x = 0.
  emit(ironFenceSpanParts(9.55, { endPiers: true }), -6.975, 0, zEdge, 0, parts);
  emit(ironFenceSpanParts(9.55, { endPiers: true }), 6.975, 0, zEdge, 0, parts);
  // West edge: open z = -6.8..-3.2 aligned with west terrace stair at z = -5.
  emit(ironFenceSpanParts(1.95, { endPiers: true }), -xEdge, 0, -7.775, Math.PI / 2, parts);
  emit(ironFenceSpanParts(6.0, { endPiers: true }), -xEdge, 0, -0.2, Math.PI / 2, parts);
  emit(ironFenceSpanParts(5.95, { endPiers: true }), -xEdge, 0, 5.775, Math.PI / 2, parts);
  // East edge: open z = -0.8..+2.8 aligned with east terrace stair at z = 1.
  emit(ironFenceSpanParts(7.95, { endPiers: true }), xEdge, 0, -4.775, Math.PI / 2, parts);
  emit(ironFenceSpanParts(5.95, { endPiers: true }), xEdge, 0, 5.775, Math.PI / 2, parts);

  // Flanking stair-landing & entry-path iron lantern posts (matching dusk_target.jpg).
  const landings = [
    [-5.85, 0, -zEdge, 0.96], [-2.15, 0, -zEdge, 0.96],
    [-2.25, 0, zEdge, 0.92], [2.25, 0, zEdge, 0.92],
    [-xEdge, 0, -6.85, 0.90], [-xEdge, 0, -3.15, 0.90],
    [xEdge, 0, -0.85, 0.90], [xEdge, 0, 2.85, 0.90],
  ];
  for (const [lx, ly, lz, s] of landings) {
    for (const part of lanternPostParts(lx, ly, lz, s, { tag: "stairLanterns" })) {
      if (clearOfBoard(part)) parts.push(part);
    }
  }
  return parts;
}

/** Upper chapel/gate terrace fencing kept strictly clear of the chapel terrace stair (x = -1.2..+3.2). */
export function upperTerraceFenceParts() {
  const parts = [];
  const cy = CHAPEL.y - 0.2;
  const gy = GATE.y - 0.2;
  // Back & side walls of chapel terrace.
  emit(ironFenceSpanParts(17.2, { curb: true, endPiers: true }), CHAPEL.x, cy, -24.75, 0, parts);
  emit(ironFenceSpanParts(9.2, { curb: true, endPiers: true }), -2.75, cy, -20.0, Math.PI / 2, parts);
  emit(ironFenceSpanParts(9.2, { curb: true, endPiers: true }), 14.75, cy, -20.0, Math.PI / 2, parts);
  // Front chapel terrace right wing (clears BOTH the gate stair x=-0.5..2.8 and chapel porch x=4.0..8.0).
  emit(ironFenceSpanParts(6.2, { curb: true, endPiers: true }), 11.5, cy, -15.2, 0, parts);
  // Gate terrace west wing joining up to the crooked archway gate pier.
  emit(ironFenceSpanParts(3.4, { curb: true, endPiers: true }), -8.35, gy, -13.0, 0, parts);
  emit(ironFenceSpanParts(4.2, { curb: true, endPiers: true }), -9.85, gy, -13.0, Math.PI / 2, parts);
  // Warm flanking lanterns at the top of the chapel terrace stair.
  parts.push(...lanternPostParts(-0.6, cy, -15.1, 0.84, { tag: "stairLanterns" }));
  parts.push(...lanternPostParts(2.9, cy, -15.1, 0.84, { tag: "stairLanterns" }));
  return parts.filter(clearOfBoard);
}

/** Tiny glowing street-lamps and cloaked townsfolk silhouettes along the misty valley hamlet. */
export function valleyTownLifeParts(valleyRecords) {
  const parts = [];
  valleyRecords.forEach((home, i) => {
    const angle = Math.atan2(home.z, home.x);
    const nx = -Math.sin(angle), nz = Math.cos(angle);
    const lx = home.x + nx * 2.8 * home.s;
    const lz = home.z + nz * 2.8 * home.s;
    const ly = home.y;
    // Warm valley street-lamp speck raised slightly so golden light reads softly through cliff-base mist.
    parts.push(
      b(lx, ly, lz, 0.16, 2.05, 0.16, P.IRON, { group: "valleyLamps" }),
      b(lx, ly + 2.05, lz, 0.38, 0.10, 0.38, P.IRON_L, { group: "valleyLamps" }),
      b(lx, ly + 2.15, lz, 0.34, 0.36, 0.34, i % 3 === 0 ? P.GOLD : P.AMBER, { glow: true, group: "valleyLamps" }),
    );
    // Warm cottage porch lantern speck on alternating homes to cluster village lights in the mist.
    if (i % 2 === 1) {
      parts.push(b(home.x + nx * 1.15 * home.s, ly + 1.15, home.z + nz * 1.15 * home.s,
        0.26, 0.28, 0.26, P.GOLD, { glow: true, group: "valleyLamps" }));
    }
    // Subtle cloaked townsfolk silhouette near alternating cottages carrying a tiny warm lantern.
    if (i % 2 === 0) {
      const px = home.x - nx * 2.2 * home.s;
      const pz = home.z - nz * 2.2 * home.s;
      const py = home.y;
      parts.push(
        b(px, py, pz, 0.36, 0.88, 0.32, P.PLUM_D, { group: "townsfolk" }),
        b(px, py + 0.88, pz, 0.24, 0.26, 0.24, P.STONE_D, { group: "townsfolk" }),
        b(px + nx * 0.28, py + 0.48, pz + nz * 0.28, 0.16, 0.18, 0.16, P.AMBER, { glow: true, group: "valleyLamps" }),
      );
    }
  });
  return parts;
}
