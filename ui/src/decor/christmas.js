// ui/src/decor/christmas.js
import { compileBlueprint, placeBox } from "./voxel-blueprint.js";
import {
  createFairyGeometry, createFairyHalo, fairyPart, createFairyAnimator,
} from "../engine/fairy-lights.js";
import xmasData from "./blueprints/christmas.json" with { type: "json" };

const G = xmasData.groundY;

// Shared between great-fir geometry and anchor contract (`h` / `starY`).
const FIR_TIP = 3.52;
const FIR_STAR_BASE = FIR_TIP - 0.02;
const FIR_STAR_TOP = FIR_STAR_BASE + 0.5;

const {
  SNOW, SNOW_D, SPRUCE, SPRUCE_D, SPRUCE_L, PINE_FAR, PINE_FART,
  TIMBER, TIMBER_D, TIMBER_L, PLASTER, STONE, STONE_D,
  AMBER, GOLD, CRIMSON, PINE_GREEN, CREAM, ICE, ICE_D,
  FAIRY_RED, FAIRY_GREEN, FAIRY_BLUE, WIRE, ICICLE,
  GINGER, GINGER_D, ICING,
} = xmasData.palette;

const FAIRY_SCHEMES = [
  ["#fef3c7", "#fde68a", "#fbbf24", "#fcd34d"],
  ["#ef4444", "#fbbf24", "#22c55e", "#b91c1c"],
  ["#dbeafe", "#93c5fd", "#f0f9ff", "#60a5fa"],
  [FAIRY_RED, AMBER, FAIRY_GREEN, FAIRY_BLUE],
];
const FAIRY_SLOTS = new Map([[FAIRY_RED, 0], [AMBER, 1], [FAIRY_GREEN, 2], [FAIRY_BLUE, 3]]);
// Hash constants chosen so the four arena chalets land on distinct schemes.
function houseScheme(x, z) {
  const h = (Math.round(x * 4) * 73 + Math.round(z * 4) * 157 + 11) >>> 0;
  return FAIRY_SCHEMES[(h * 2654435761 >>> 0) % FAIRY_SCHEMES.length];
}

// Batch kinds: "s" structure, "g" glow (unlit), "i" ice, "f" fairy lights/cables.
function B(x, y, z, sx, sy, sz, c, k) {
  return { x, y, z, sx, sy, sz, c, k: k || "s" };
}

const { props: PROPS } = compileBlueprint(xmasData);
const STATION = xmasData.station;

function fairyBulb(x, y, z, size, color) {
  return { x, y: y - size / 2, z, sx: size, sy: size, sz: size,
    c: color, k: "f", fairyKind: "bulb" };
}

function fairyWire(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const thickness = 0.035;
  return {
    x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - thickness / 2, z: (a.z + b.z) / 2,
    sx: Math.max(0.04, Math.hypot(dx, dy, dz)), sy: thickness, sz: thickness,
    c: WIRE, k: "f", fairyKind: "wire",
    ry: Math.atan2(-dz, dx), rz: Math.atan2(dy, Math.hypot(dx, dz)),
  };
}

function fairyFirLights(count = 36, {
  turns = 3.25, startRadius = 1.10, endRadius = 0.34, phase = 0.35,
} = {}) {
  const bulbs = [], wires = [];
  let previous = null;
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const y = G + 0.82 + t * 2.30;
    const radius = startRadius + (endRadius - startRadius) * t;
    const angle = t * Math.PI * 2 * turns + phase;
    const point = { x: Math.cos(angle) * radius, y, z: Math.sin(angle) * radius };
    const color = [FAIRY_RED, AMBER, FAIRY_GREEN, FAIRY_BLUE][i % 4];
    bulbs.push(fairyBulb(point.x, point.y, point.z, 0.16, color));
    if (previous) wires.push(fairyWire(previous, point));
    previous = point;
  }
  return [...bulbs, ...wires];
}

// Kept in the fairy batch so the star stays separate from warm hearth glow.
function fairyFirStar() {
  const out = [
    B(0, G + FIR_STAR_BASE, 0, 0.5, 0.5, 0.5, GOLD, "f"),
    B(0, G + FIR_STAR_BASE + 0.09, 0, 0.92, 0.16, 0.16, GOLD, "f"),
    B(0, G + FIR_STAR_BASE + 0.09, 0, 0.16, 0.16, 0.92, GOLD, "f"),
  ];
  for (const part of out) part.fairyKind = "bulb";
  return out;
}

// Authored templates stay fixed for layout/clearance; fairy overrides are render-only.
function firLights() {
  const tiers = [
    { y: 1.05, r: 0.98, n: 8 },
    { y: 1.95, r: 0.74, n: 6 },
    { y: 2.62, r: 0.53, n: 5 },
  ];
  const out = [];
  tiers.forEach((t, ti) => {
    for (let i = 0; i < t.n; i++) {
      const a = (i / t.n) * Math.PI * 2 + ti * 0.4;
      const c = i % 2 ? GOLD : AMBER;
      out.push(B(Math.cos(a) * t.r, G + t.y - 0.09, Math.sin(a) * t.r, 0.18, 0.18, 0.18, c, "g"));
    }
  });
  return out;
}

function firStar() {
  return [
    B(0, G + FIR_STAR_BASE, 0, 0.5, 0.5, 0.5, GOLD, "g"),
    B(0, G + FIR_STAR_BASE + 0.17, 0, 0.92, 0.16, 0.16, GOLD, "g"),
    B(0, G + FIR_STAR_BASE + 0.17, 0, 0.16, 0.16, 0.92, GOLD, "g"),
  ];
}

const FIR_LIGHTS = firLights();
const FIR_STAR = firStar();
const RENDER_FIR_LIGHTS = fairyFirLights();
const RENDER_FIR_LIGHTS_COMPACT = fairyFirLights(6, {
  turns: 0.25, startRadius: 1.4, endRadius: 0.9, phase: 1.6,
});
const RENDER_FIR_STAR = fairyFirStar();
const FIR_BULB_COUNT = RENDER_FIR_LIGHTS.filter((part) => part.fairyKind === "bulb").length;
Object.assign(PROPS, {
  firGreat: [...PROPS.fir, ...FIR_LIGHTS, ...FIR_STAR],
  giftRed: gift(CRIMSON, GOLD),
  giftGreen: gift(PINE_GREEN, CREAM),
  giftGold: gift(GOLD, CRIMSON),
});

// Centred on origin along +/-X to match footprint oracle expectations.
const WIRE_C = "#3f2d1c";
// Amber/gold only to satisfy the village glow contract's green floor (g >= 0.35).
const BULB_WARM = [AMBER, GOLD, AMBER, GOLD, AMBER];

function fairyLightRun(len, bulbs, h, posted = false) {
  const out = /** @type {any[]} */ ([fairyWire(
    { x: -len / 2, y: G + h, z: 0 },
    { x: len / 2, y: G + h, z: 0 },
  )]);
  if (posted) {
    for (const side of [-1, 1]) {
      const px = side * (len / 2);
      out.push(B(px, G, 0, 0.28, 0.18, 0.28, STONE_D));
      out.push(B(px, G + 0.18, 0, 0.16, h + 0.04, 0.16, TIMBER_D));
      out.push(B(px, G + h + 0.18, 0, 0.22, 0.14, 0.22, GOLD));
    }
  }
  for (let i = 0; i < bulbs; i++) {
    const t = (i + 0.5) / bulbs;
    const x = (t - 0.5) * len;
    const drop = 0.2 + 0.5 * Math.sin(Math.PI * t);
    const bulbY = G + h - drop;
    out.push(fairyWire({ x, y: G + h, z: 0 }, { x, y: bulbY, z: 0 }));
    out.push(fairyBulb(x, bulbY, 0, 0.18, BULB_WARM[i % BULB_WARM.length]));
  }
  return out;
}

function lightRun(len, bulbs, h, posted = false) {
  const out = [B(0, G + h, 0, len, 0.16, 0.16, WIRE_C)];
  if (posted) {
    for (const side of [-1, 1]) {
      const px = side * (len / 2);
      out.push(B(px, G, 0, 0.28, 0.18, 0.28, STONE_D));
      out.push(B(px, G + 0.18, 0, 0.16, h + 0.04, 0.16, TIMBER_D));
      out.push(B(px, G + h + 0.18, 0, 0.22, 0.14, 0.22, GOLD));
    }
  }
  for (let i = 0; i < bulbs; i++) {
    const t = (i + 0.5) / bulbs;
    const x = (t - 0.5) * len;
    const drop = 0.2 + 0.5 * Math.sin(Math.PI * t);
    out.push(B(x, G + h - drop / 2, 0, 0.08, drop, 0.08, WIRE_C));
    out.push(B(x, G + h - drop - 0.18, 0, 0.32, 0.36, 0.32, BULB_WARM[i % BULB_WARM.length], "g"));
  }
  return out;
}

Object.assign(PROPS, {
  lightRunShort: lightRun(5.4, 7, 2.9),
  lightRunMid: lightRun(8.4, 11, 3.1, true),
  lightRunLong: lightRun(11.4, 15, 3.3),
});

// Render-only templates. PROPS remains the authored layout source.
const RENDER_PROPS = {
  fir: [...PROPS.fir, ...RENDER_FIR_LIGHTS_COMPACT],
  firGreat: [...PROPS.fir, ...RENDER_FIR_LIGHTS, ...RENDER_FIR_STAR],
  lightRunShort: fairyLightRun(5.4, 7, 2.9),
  lightRunMid: fairyLightRun(8.4, 11, 3.1, true),
  lightRunLong: fairyLightRun(11.4, 15, 3.3),
};

function gift(body, ribbon) {
  return [
    B(0, G, 0, 0.8, 0.62, 0.8, body),
    B(0, G + 0.58, 0, 0.9, 0.16, 0.9, body),
    B(0, G + 0.05, 0, 0.94, 0.5, 0.18, ribbon),
    B(0, G + 0.05, 0, 0.18, 0.5, 0.94, ribbon),
    B(0, G + 0.72, 0, 0.94, 0.12, 0.2, SNOW),
  ];
}

function gingerbread(accent, hat, skating) {
  const p = [];
  p.push(B(-0.12, G + 0.0, 0, 0.15, 0.34, 0.17, GINGER_D));
  p.push(B(0.12, G + 0.0, 0, 0.15, 0.34, 0.17, GINGER_D));
  p.push(B(0, G + 0.32, 0, 0.36, 0.42, 0.19, GINGER));
  p.push(B(0, G + 0.32, 0, 0.38, 0.05, 0.21, ICING));
  p.push(B(-0.3, G + 0.5, 0, 0.26, 0.15, 0.16, GINGER));
  p.push(B(0.3, G + 0.5, 0, 0.26, 0.15, 0.16, GINGER));
  p.push(B(-0.43, G + 0.5, 0, 0.06, 0.17, 0.18, ICING));
  p.push(B(0.43, G + 0.5, 0, 0.06, 0.17, 0.18, ICING));
  p.push(B(0, G + 0.75, 0, 0.32, 0.3, 0.22, GINGER));
  p.push(B(0, G + 0.75, 0.06, 0.26, 0.24, 0.14, ICING));
  p.push(B(-0.07, G + 0.8, 0.14, 0.05, 0.06, 0.03, "#3a2412"));
  p.push(B(0.07, G + 0.8, 0.14, 0.05, 0.06, 0.03, "#3a2412"));
  p.push(B(0, G + 0.68, 0.14, 0.12, 0.035, 0.03, "#c0392b"));
  p.push(B(0, G + 0.44, 0.1, 0.06, 0.06, 0.03, accent));
  p.push(B(0, G + 0.56, 0.1, 0.06, 0.06, 0.03, accent));
  if (hat) {
    p.push(B(0, G + 0.92, 0, 0.34, 0.12, 0.24, hat));
    p.push(B(0, G + 1.02, -0.04, 0.22, 0.14, 0.2, hat));
    p.push(B(0, G + 1.12, -0.14, 0.12, 0.12, 0.12, ICING));
  }
  if (skating) {
    p.push(B(-0.12, G - 0.07, 0.06, 0.09, 0.06, 0.42, "#9fb0bf"));
    p.push(B(0.12, G - 0.07, -0.06, 0.09, 0.06, 0.42, "#9fb0bf"));
  }
  return p;
}

PROPS.gingerRed = gingerbread(CRIMSON, null, false);
PROPS.gingerGreen = gingerbread(PINE_GREEN, null, false);
PROPS.gingerGold = gingerbread(GOLD, null, false);
PROPS.gingerSanta = gingerbread(ICING, CRIMSON, false);
PROPS.gingerHolly = gingerbread(ICING, SPRUCE, false);
PROPS.skateRed = gingerbread(CRIMSON, CRIMSON, true);
PROPS.skateGreen = gingerbread(GOLD, PINE_GREEN, true);

function footprints(seed) {
  const out = [];
  for (let i = 0; i < 6; i++) {
    const h = hash2(seed * 31 + i, i * 17 + 5);
    const x = ((h >>> 3) % 100) / 100 * 2.6 - 1.3;
    const z = i * 0.62 - 1.6 + (((h >>> 9) % 20) - 10) * 0.02;
    const side = i % 2 === 0 ? -0.22 : 0.22;
    out.push(B(x + side, G + 0.02, z, 0.26, 0.06, 0.42, "#b9c8d8"));
  }
  return out;
}
PROPS.footprints = footprints(1);
PROPS.footprints2 = footprints(7);

/** @typedef {[string, number, number, number, number, number?]} XmasPlacement */
const PLAN = /** @type {XmasPlacement[]} */ (xmasData.plan);
const FILL = /** @type {XmasPlacement[]} */ (xmasData.fill);
const TRAIN = /** @type {XmasPlacement[]} */ (xmasData.train);

const RANGE_BANDS = [
  { r: 56, n: 64, sMin: 1.15, sMax: 2.10, northBoost: 0.30, jit: 3 },
  { r: 86, n: 64, sMin: 1.70, sMax: 3.40, northBoost: 0.55, jit: 3 },
];

const RANGE_WOBBLE = 0.00016;

// Shared by range placement and horizon-coverage assertions so they cannot drift.
function rangeRecords() {
  const out = [];
  RANGE_BANDS.forEach((band, bi) => {
    for (let i = 0; i < band.n; i++) {
      const a = (i / band.n) * Math.PI * 2 + ((hash2(i, band.r) % 100) - 50) * RANGE_WOBBLE;
      const h = hash2(i * 7 + 11, band.r * 3);
      const northness = Math.max(0, Math.cos(a));
      const s = band.sMin + (((h >>> 5) % 100) / 100) * (band.sMax - band.sMin)
        + northness * band.northBoost;
      const rr = band.r + ((h >>> 9) % (band.jit * 2 + 1)) - band.jit;
      const x = Math.sin(a) * rr, z = -Math.cos(a) * rr;
      if (Math.abs(x - TRACK.v.x) < TRACK.pass) continue;
      out.push({ band: bi, a, rr, s, x, z, rot: (h >>> 13) % 360 });
    }
  });
  return out;
}

/** @returns {XmasPlacement[]} */
function rangePlacements() {
  return rangeRecords().map((p) => ["mountain", p.x, p.z, p.rot, p.s]);
}

const MOUNTAIN_BASE_HALF = 3.9;

// Azimuth buckets (2.5deg) left uncovered by `bandIndex`, excluding the railway pass.
function horizonGaps(bandIndex) {
  const BUCKETS = 144;
  const cov = new Array(BUCKETS).fill(false);
  for (const p of rangeRecords()) {
    if (p.band !== bandIndex) continue;
    const half = Math.asin(Math.min(1, (MOUNTAIN_BASE_HALF * p.s) / p.rr));
    for (let b = 0; b < BUCKETS; b++) {
      const ang = (b / BUCKETS) * Math.PI * 2;
      let d = Math.abs(ang - p.a) % (Math.PI * 2);
      if (d > Math.PI) d = Math.PI * 2 - d;
      if (d <= half) cov[b] = true;
    }
  }
  const band = RANGE_BANDS[bandIndex];
  const gaps = [];
  for (let b = 0; b < BUCKETS; b++) {
    const ang = (b / BUCKETS) * Math.PI * 2;
    if (Math.abs(band.r * Math.sin(ang) - TRACK.v.x) < TRACK.pass + 1) continue;
    if (!cov[b]) gaps.push(Math.round(b * 2.5));
  }
  return gaps;
}

const CROWD_KINDS = ["gingerRed", "gingerGreen", "gingerGold", "gingerSanta", "gingerHolly"];
// [x, z, radius] keep-out circles for static crowd placement.
const CROWD_BLOCKED = [
  [12.8, -5.6, 2.4], [12.8, -0.2, 2.4], [12.8, 5.2, 2.4],
  [-11.4, -9.6, 1.5], [-3.4, -9.2, 1.5], [3.4, -9.2, 1.5], [11.4, -9.6, 1.5],
  [11.5, -2.9, 1.5], [11.5, 2.5, 1.5],
  [11.4, 13.2, 4.2],
];

function crowdBlocked(x, z) {
  for (const [bx, bz, br] of CROWD_BLOCKED) {
    if (Math.hypot(x - bx, z - bz) < br) return true;
  }
  return false;
}

function walk(name, x0, z0, x1, z1, n, deg, base) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0.5 : i / (n - 1);
    const h = ((i * 2654435761) ^ (x0 * 40503) ^ (z0 * 2246822519)) >>> 0;
    const x = x0 + (x1 - x0) * t + ((h >>> 3) % 9) * 0.18 - 0.72;
    const z = z0 + (z1 - z0) * t + ((h >>> 7) % 9) * 0.18 - 0.72;
    const kind = CROWD_KINDS[h % CROWD_KINDS.length];
    const s = base + ((h >>> 11) % 100) / 500;
    const turn = deg + ((h >>> 15) % 60) - 30;
    if (crowdBlocked(x, z)) continue;
    if (inTrainCorridor(kind, x, z, turn, s)) continue;
    out.push([kind, x, z, turn, s]);
  }
  return out;
}

/** @returns {XmasPlacement[]} */
function crowdPlacements() {
  return [
    ...walk("n", -13.4, -9.6, 13.4, -9.6, 15, 180, 1.08),
    ...walk("s", -13.4, 9.4, 13.4, 9.4, 15, 0, 1.08),
    ...walk("e", 12.2, -7.4, 12.2, 7.4, 9, -90, 1.05),
    ...walk("w", -12.2, -7.4, -12.2, 7.4, 9, 90, 1.05),
    ...walk("n2", -12.0, -11.2, 12.0, -11.2, 12, 180, 1.0),
  ];
}

const BOARD_X = 10.5, BOARD_Z = 7.5;   // playfield half-extents (22x16 cells)
const APRON_STEP = 5, APRON_REACH = 30;
const WORLD_REACH = 136;
const FAR_PLAIN = { step: 16, size: 16.4 };

function hash2(x, z) {
  return ((x * 73856093) ^ (z * 19349663)) >>> 0;
}

function apronOverlapsBoard(x, z, half) {
  return Math.abs(x) - half <= BOARD_X && Math.abs(z) - half <= BOARD_Z;
}

// Shared by apronBoxes() and groundCoverageGaps() so tests check the exact drawn slabs.
function groundSlabs() {
  const out = [];
  for (let x = -30; x <= 30; x += APRON_STEP) {
    for (let z = -30; z <= 30; z += APRON_STEP) {
      if (apronOverlapsBoard(x, z, 2.8)) continue;
      if (Math.hypot(x, z) > APRON_REACH) continue;
      out.push({ x, z, size: 5.6 });
    }
  }
  const s2 = FAR_PLAIN.size / 2;
  const lim = Math.ceil(WORLD_REACH / FAR_PLAIN.step) * FAR_PLAIN.step;
  for (let x = -lim; x <= lim; x += FAR_PLAIN.step) {
    for (let z = -lim; z <= lim; z += FAR_PLAIN.step) {
      const ax = Math.abs(x), az = Math.abs(z);
      if (Math.hypot(ax + s2, az + s2) <= APRON_REACH) continue;
      if (Math.hypot(Math.max(ax - s2, 0), Math.max(az - s2, 0)) >= WORLD_REACH) continue;
      out.push({ x, z, size: FAR_PLAIN.size });
    }
  }
  return out;
}

function apronBoxes() {
  const out = [];
  for (let x = -30; x <= 30; x += APRON_STEP) {
    for (let z = -30; z <= 30; z += APRON_STEP) {
      if (apronOverlapsBoard(x, z, 2.8)) continue;
      if (Math.hypot(x, z) > APRON_REACH) continue;
      out.push(B(x, G - 1.2, z, 5.6, 1.2, 5.6, SNOW_D));
    }
  }
  for (const s of groundSlabs()) {
    if (s.size !== FAR_PLAIN.size) continue;
    const h = hash2(s.x, s.z);
    const c = h % 5 === 0 ? SNOW : (h % 3 === 0 ? "#dfe8f1" : SNOW_D);
    out.push(B(s.x, G - 1.15, s.z, s.size, 1.0, s.size, c));
  }
  return out;
}

function bermBoxes() {
  return [
    B(0, G + 0.35, -19.6, 46, 1.1, 5.2, SNOW_D),
    B(0, G + 0.92, -22.4, 46, 1.9, 4.4, SNOW),
    B(-20.8, G + 0.3, 0, 5.2, 1.0, 42, SNOW_D),
    B(-23.6, G + 0.8, 0, 4.4, 1.7, 42, SNOW),
    B(20.8, G + 0.3, 2.0, 5.2, 1.0, 38, SNOW_D),
    B(23.6, G + 0.8, 2.0, 4.4, 1.7, 38, SNOW),
    B(-1.0, G + 0.28, 20.4, 44, 0.9, 5.0, SNOW_D),
    B(-1.0, G + 0.78, 23.0, 44, 1.6, 4.2, SNOW),
  ];
}

const TRACK = {
  v: { x: 16.6, z0: -96, z1: 96 },
  h: { z: 9.6, x0: 12.6, x1: 16.6 },
  pass: 10,                       // half-width of range pass gap
};

const TRAIN_HALF = 1.3;           // widest train part (locomotive cab roof)
const TRAIN_VERGE = 0.4;
const TRAIN_CORRIDOR = TRAIN_HALF + TRAIN_VERGE;

function propHalf(name) {
  const boxes = PROPS[name];
  if (!boxes) return null;
  let hx = 0, hz = 0;
  for (const b of boxes) {
    hx = Math.max(hx, Math.abs(b.x) + Math.abs(b.sx) / 2);
    hz = Math.max(hz, Math.abs(b.z) + Math.abs(b.sz) / 2);
  }
  return { hx, hz };
}

// Chalet/cottage roof eaves extend past wall footprints; trees must clear them.
const ROOF_OVERHANG = 0.35;

function visualHalf(h) {
  return { hx: h.hx + ROOF_OVERHANG, hz: h.hz + ROOF_OVERHANG };
}

function inTrainCorridor(name, x, z, deg = 0, s = 1) {
  const { hx, hz } = propHalf(name) || { hx: 0, hz: 0 };
  const a = (deg * Math.PI) / 180;
  const c = Math.abs(Math.cos(a)), sn = Math.abs(Math.sin(a));
  const rx = (hx * c + hz * sn) * s;
  const rz = (hx * sn + hz * c) * s;
  const v = TRACK.v, spur = TRACK.h;
  if (z > v.z0 && z < v.z1 && Math.abs(x - v.x) - rx < TRAIN_CORRIDOR) return true;
  if (x > spur.x0 && x < spur.x1 && Math.abs(z - spur.z) - rz < TRAIN_CORRIDOR) return true;
  return false;
}

const DOORFRONT = {
  chalet: { z: 1.90, w: 0.90 },
  houseTall: { z: 1.78, w: 0.85 },
  cottage: { z: 1.32, w: 0.78 },
  croft: { z: 1.32, w: 0.78 },
  workshop: { z: 4.40, w: 3.00 },
};
const DOOR_APPROACH = 2.4;
const DOOR_SIDE = 0.55;

// XZ SAT overlap using `emit` / three.js yaw convention: local +x -> (cos, -sin), +z -> (sin, cos).
function obbOverlap(a, b) {
  const ar = (a.deg * Math.PI) / 180, br = (b.deg * Math.PI) / 180;
  const e1a = [Math.cos(ar), -Math.sin(ar)], e2a = [Math.sin(ar), Math.cos(ar)];
  const e1b = [Math.cos(br), -Math.sin(br)], e2b = [Math.sin(br), Math.cos(br)];
  for (const [nx, nz] of [e1a, e2a, e1b, e2b]) {
    const ra = a.hx * Math.abs(nx * e1a[0] + nz * e1a[1]) + a.hz * Math.abs(nx * e2a[0] + nz * e2a[1]);
    const rb = b.hx * Math.abs(nx * e1b[0] + nz * e1b[1]) + b.hz * Math.abs(nx * e2b[0] + nz * e2b[1]);
    if (Math.abs((b.x - a.x) * nx + (b.z - a.z) * nz) > ra + rb) return false;
  }
  return true;
}

function doorFrontage(name, x, z, deg = 0, s = 1) {
  const df = DOORFRONT[name];
  if (!df) return null;
  const ry = (deg * Math.PI) / 180;
  const reach = (df.z + DOOR_APPROACH / 2) * s;
  return {
    x: x + Math.sin(ry) * reach,
    z: z + Math.cos(ry) * reach,
    hx: (df.w / 2 + DOOR_SIDE) * s,
    hz: (DOOR_APPROACH / 2) * s,
    deg,
  };
}

// Reads hand-authored dwelling tables only to avoid recursing into allPlacements().
function buildingFrontages() {
  const out = [];
  for (const table of [PLAN, FILL, CROFT_TABLE]) {
    for (const row of table) {
      const [name, x, z, deg = 0, s = 1] = row;
      const f = doorFrontage(name, x, z, deg, s);
      if (f) out.push({ ...f, owner: name });
    }
  }
  const w = doorFrontage("workshop", WORKSHOP.x, WORKSHOP.z, WORKSHOP.deg, WORKSHOP.s);
  if (w) out.push({ ...w, owner: "workshop" });
  return out;
}

// Buildings are exempt from each other's aprons so tightly packed houses stay put.
function blocksDoorFront(name, x, z, deg = 0, s = 1) {
  if (DOORFRONT[name]) return false;
  const h = propHalf(name);
  if (!h) return false;
  const box = { x, z, hx: h.hx * s, hz: h.hz * s, deg };
  for (const f of buildingFrontages()) {
    if (obbOverlap(f, box)) return true;
  }
  return false;
}

function doorApproach(name, x, z, deg = 0, s = 1) {
  const df = DOORFRONT[name];
  if (!df) return null;
  const r = (deg * Math.PI) / 180;
  const outX = Math.sin(r), outZ = Math.cos(r);
  return {
    ...doorFrontage(name, x, z, deg, s),
    doorX: x + outX * df.z * s,
    doorZ: z + outZ * df.z * s,
    outX, outZ,
  };
}

const STREET_LEGS = [
  [-16, -9.0, 16, -9.0],
  [-16, 9.0, 16, 9.0],
  [-11.0, -16, -11.0, 16],
  [11.0, -16, 11.0, 16],
];
const STREET_HALF = 1.25;
const LANE_HALF = 1.15;

function closestOnSeg(px, pz, x0, z0, x1, z1) {
  const dx = x1 - x0, dz = z1 - z0;
  const len2 = dx * dx + dz * dz;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x0) * dx + (pz - z0) * dz) / len2));
  const x = x0 + dx * t, z = z0 + dz * t;
  return { x, z, d: Math.hypot(px - x, pz - z) };
}

function keepClearSegments() {
  const segs = STREET_LEGS.map((s) => ({ x0: s[0], z0: s[1], x1: s[2], z1: s[3], half: STREET_HALF }));
  for (const table of [PLAN, FILL]) {
    for (const [name, x, z, deg = 0, s = 1] of table) {
      if (!DOORFRONT[name]) continue;
      const a = doorApproach(name, x, z, deg, s);
      if (!a) continue;
      let best = null, bd = Infinity;
      for (const L of STREET_LEGS) {
        const p = closestOnSeg(a.doorX, a.doorZ, L[0], L[1], L[2], L[3]);
        if (p.d < bd) { bd = p.d; best = p; }
      }
      if (!best) continue;
      segs.push({ x0: a.doorX, z0: a.doorZ, x1: best.x, z1: best.z, half: LANE_HALF });
    }
  }
  return segs;
}

let placementCache = null;
function buildingFootprints() {
  const out = [];
  for (const [name, x, z, deg = 0, s = 1] of allPlacements()) {
    if (!DOORFRONT[name]) continue;
    const h = propHalf(name);
    if (!h) continue;
    out.push({ x, z, hx: h.hx * s, hz: h.hz * s, deg });
  }
  return out;
}

function corridorBlocked(x, z, pad) {
  const v = TRACK.v, spur = TRACK.h;
  if (z > v.z0 && z < v.z1 && Math.abs(x - v.x) - pad < TRAIN_CORRIDOR) return true;
  if (x > spur.x0 && x < spur.x1 && Math.abs(z - spur.z) - pad < TRAIN_CORRIDOR) return true;
  return false;
}

function obbMTV(a, b) {
  const ar = (a.deg * Math.PI) / 180, br = (b.deg * Math.PI) / 180;
  const e1a = [Math.cos(ar), -Math.sin(ar)], e2a = [Math.sin(ar), Math.cos(ar)];
  const e1b = [Math.cos(br), -Math.sin(br)], e2b = [Math.sin(br), Math.cos(br)];
  let minDepth = Infinity, bestAxis = null;
  for (const [nx, nz] of [e1a, e2a, e1b, e2b]) {
    const pa = a.hx * Math.abs(nx * e1a[0] + nz * e1a[1]) + a.hz * Math.abs(nx * e2a[0] + nz * e2a[1]);
    const pb = b.hx * Math.abs(nx * e1b[0] + nz * e1b[1]) + b.hz * Math.abs(nx * e2b[0] + nz * e2b[1]);
    const d = Math.abs((b.x - a.x) * nx + (b.z - a.z) * nz);
    const depth = pa + pb - d;
    if (depth <= 0) return null;
    if (depth < minDepth) { minDepth = depth; bestAxis = [nx, nz]; }
  }
  if (!bestAxis) return null;
  const [nx, nz] = bestAxis;
  const sign = ((b.x - a.x) * nx + (b.z - a.z) * nz) >= 0 ? 1 : -1;
  return { dx: sign * nx * minDepth, dz: sign * nz * minDepth, depth: minDepth };
}

const SEPARATION_MAX_ITER = 400;
const SEPARATION_GAP = 0.02;

// Iteratively separate overlapping buildings along MTV, biasing displacement toward the smaller footprint.
function separateBuildings(footprints) {
  const items = footprints.map((fp) => ({ ...fp }));
  for (let iter = 0; iter < SEPARATION_MAX_ITER; iter++) {
    let moved = false;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const mtv = obbMTV(items[i], items[j]);
        if (!mtv) continue;
        const areaA = items[i].hx * items[i].hz;
        const areaB = items[j].hx * items[j].hz;
        const wA = areaB / (areaA + areaB);
        const wB = areaA / (areaA + areaB);
        const push = mtv.depth + SEPARATION_GAP;
        const nx = items[i].x - mtv.dx * wA * (push / mtv.depth);
        const nz = items[i].z - mtv.dz * wA * (push / mtv.depth);
        const bx = items[j].x + mtv.dx * wB * (push / mtv.depth);
        const bz = items[j].z + mtv.dz * wB * (push / mtv.depth);
        let okA = !corridorBlocked(nx, nz, Math.max(items[i].hx, items[i].hz))
          && !waterBlocked(nx, nz) && !inWormPit(nx, nz);
        let okB = !corridorBlocked(bx, bz, Math.max(items[j].hx, items[j].hz))
          && !waterBlocked(bx, bz) && !inWormPit(bx, bz);
        if (!okA && okB) {
          items[j].x = bx; items[j].z = bz;
          moved = true;
          continue;
        }
        if (okA && okB) {
          items[i].x = nx; items[i].z = nz;
          items[j].x = bx; items[j].z = bz;
          moved = true;
          continue;
        }
        if (okA) {
          items[i].x = nx; items[i].z = nz;
          moved = true;
          continue;
        }
        // Back off step size when both full pushes hit keep-out zones.
        let placed = false;
        for (const frac of [0.5, 0.25, 0.125]) {
          const fx = items[i].x - mtv.dx * wA * (push / mtv.depth) * frac;
          const fz = items[i].z - mtv.dz * wA * (push / mtv.depth) * frac;
          const gx = items[j].x + mtv.dx * wB * (push / mtv.depth) * frac;
          const gz = items[j].z + mtv.dz * wB * (push / mtv.depth) * frac;
          const okAf = !corridorBlocked(fx, fz, Math.max(items[i].hx, items[i].hz))
            && !waterBlocked(fx, fz) && !inWormPit(fx, fz);
          const okBf = !corridorBlocked(gx, gz, Math.max(items[j].hx, items[j].hz))
            && !waterBlocked(gx, gz) && !inWormPit(gx, gz);
          if (okAf && okBf) {
            items[i].x = fx; items[i].z = fz;
            items[j].x = gx; items[j].z = gz;
            moved = true; placed = true; break;
          }
          if (okAf) {
            items[i].x = fx; items[i].z = fz;
            moved = true; placed = true; break;
          }
          if (okBf) {
            items[j].x = gx; items[j].z = gz;
            moved = true; placed = true; break;
          }
        }
        if (placed) continue;
      }
    }
    if (!moved) break;
  }
  let remaining = 0;
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (obbMTV(items[i], items[j])) remaining++;
    }
  }
  return { converged: remaining === 0, remaining, items };
}

const POND_BERTH = 0.45;

function waterBlocked(x, z, pad = POND_BERTH) {
  return Math.abs(x - POND.x) < POND.w / 2 + pad
    && Math.abs(z - POND.z) < POND.d / 2 + pad;
}

function applySeparation(placements, separated) {
  if (separated.length === 0) return;
  const fp = footprintsFromPlacements(placements);
  if (fp.length !== separated.length) return;
  const posMap = new Map();
  for (let i = 0; i < fp.length; i++) {
    const orig = fp[i];
    const sep = separated[i];
    const key = `${orig.x}|${orig.z}`;
    posMap.set(key, { x: sep.x, z: sep.z });
  }
  for (let i = 0; i < placements.length; i++) {
    const [name, x, z, deg = 0, s = 1] = placements[i];
    if (!DOORFRONT[name]) continue;
    const key = `${x}|${z}`;
    if (posMap.has(key)) {
      const displaced = posMap.get(key);
      placements[i] = [name, displaced.x, displaced.z, deg, s];
    }
  }
}

const PIT = { x: 10.5, z: 7.5, margin: 0.4 };
function inWormPit(x, z) {
  return Math.abs(x) <= PIT.x + PIT.margin && Math.abs(z) <= PIT.z + PIT.margin;
}

// Sampled at 0.2u steps against 0.22u walker radius. `allowPlatform` lifts only the worm-pit exclusion.
function segmentWalkable(x0, z0, x1, z1, footprints, allowPlatform = false) {
  const len = Math.hypot(x1 - x0, z1 - z0);
  const steps = Math.max(2, Math.ceil(len / 0.2));
  const probe = { x: 0, z: 0, hx: 0.22, hz: 0.22, deg: 0 };
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    probe.x = x0 + (x1 - x0) * t;
    probe.z = z0 + (z1 - z0) * t;
    if (corridorBlocked(probe.x, probe.z, 0.22) || waterBlocked(probe.x, probe.z)) return false;
    if (!allowPlatform && inWormPit(probe.x, probe.z)) return false;
    for (const fp of footprints) {
      if (obbOverlap(fp, probe)) return false;
    }
  }
  return true;
}

export function wormPlatform() {
  return { hx: PIT.x, hz: PIT.z, margin: PIT.margin };
}

// Reachable spots on an inset ellipse inside the worm playfield for snack-lane trespass.
export function platformTrespassSpots() {
  if (trespassCache) return trespassCache;
  const g = residentGraph();
  const footprints = buildingFootprints();
  const INSET = 1.7;
  const SAMPLES = 16;
  const MAX_REACH = 5.0;
  const spots = [];
  for (let i = 0; i < SAMPLES; i++) {
    const a = (i * 2.399963) % (Math.PI * 2);
    const x = Math.cos(a) * (PIT.x - INSET);
    const z = Math.sin(a) * (PIT.z - INSET);
    if (corridorBlocked(x, z, 0.22) || waterBlocked(x, z)) continue;
    let best = -1, bestD = Infinity;
    for (let n = 0; n < g.nodes.length; n++) {
      const d = Math.hypot(g.nodes[n].x - x, g.nodes[n].z - z);
      if (d < bestD) { bestD = d; best = n; }
    }
    if (best < 0 || bestD > MAX_REACH) continue;
    const from = g.nodes[best];
    if (!segmentWalkable(from.x, from.z, x, z, footprints, true)) continue;
    spots.push({ x, z, from: best, fromX: from.x, fromZ: from.z });
  }
  trespassCache = spots;
  return spots;
}

const LANE_DEFS = [
  [-13.4, -9.6, 13.4, -9.6],
  [-13.4, 9.4, 13.4, 9.4],
  [12.2, -7.4, 12.2, 7.4],
  [-12.2, -7.4, -12.2, 7.4],
  [-12.0, -11.2, 12.0, -11.2],
];
const STALL_FRONTS = [[11.0, -5.6], [11.0, -0.2], [11.0, 5.2]];
const HAUNT_KINDS = ["stall", "pond", "station", "fir"];

let networkCache = null;
let trespassCache = null;

// Memoised walking graph derived from placed dwellings, streets, lattice, and haunts.
function residentGraph() {
  if (networkCache) return networkCache;
  const footprints = buildingFootprints();
  const R = 0.22;
  const probe = { x: 0, z: 0, hx: R, hz: R, deg: 0 };
  const openAt = (x, z) => {
    if (corridorBlocked(x, z, R) || waterBlocked(x, z)) return false;
    if (inWormPit(x, z)) return false;
    probe.x = x; probe.z = z;
    for (const fp of footprints) if (obbOverlap(fp, probe)) return false;
    return true;
  };

  const nodes = [];
  const adj = [];
  const add = (x, z, kind) => { nodes.push({ x, z, kind }); adj.push([]); return nodes.length - 1; };
  const link = (a, b) => {
    if (a === b || a < 0 || b < 0) return;
    if (!adj[a].includes(b)) { adj[a].push(b); adj[b].push(a); }
  };

  const STREET = [
    { axis: "z", at: -9.0, from: -15, to: 15 },
    { axis: "z", at: 9.0, from: -15, to: 15 },
    { axis: "x", at: -11.0, from: -15, to: 15 },
    { axis: "x", at: 11.0, from: -15, to: 15 },
  ];
  const STREET_STEP = 1.4;
  // Nudge laterally off the nominal line when a stall/building edge clips it.
  const NUDGE = [0, 0.5, -0.5, 1.0, -1.0, 1.6, -1.6];
  for (const leg of STREET) {
    for (let a = leg.from; a <= leg.to + 1e-6; a += STREET_STEP) {
      for (const d of NUDGE) {
        const x = leg.axis === "z" ? a : leg.at + d;
        const z = leg.axis === "z" ? leg.at + d : a;
        if (openAt(x, z)) { add(x, z, "street"); break; }
      }
    }
  }

  const LATTICE_STEP = 1.4, LATTICE_LIM = 17.0;
  for (let gx = -LATTICE_LIM; gx <= LATTICE_LIM + 1e-6; gx += LATTICE_STEP) {
    for (let gz = -LATTICE_LIM; gz <= LATTICE_LIM + 1e-6; gz += LATTICE_STEP) {
      if (openAt(gx, gz)) add(gx, gz, "lane");
    }
  }

  const MAX_EDGE = 2.2;

  // Connect isolated stubs to the nearest existing node before component pruning.
  const layFootpath = (fx, fz, kind, skip) => {
    let target = -1, bestD = Infinity;
    for (let i = 0; i < nodes.length; i++) {
      if (i === skip) continue;
      const d = Math.hypot(nodes[i].x - fx, nodes[i].z - fz);
      if (d < bestD) { bestD = d; target = i; }
    }
    if (target < 0) return;
    const base = Math.atan2(nodes[target].z - fz, nodes[target].x - fx);
    for (const off of [0, 0.3, -0.3, 0.6, -0.6, 0.95, -0.95]) {
      let px = fx, pz = fz, ok = true;
      for (let k = 0; k < 28; k++) {
        const dx = nodes[target].x - px, dz = nodes[target].z - pz;
        if (Math.hypot(dx, dz) <= MAX_EDGE) break;
        const straight = Math.atan2(dz, dx);
        const wobble = off * Math.max(0, 1 - k * 0.16);
        const a = straight + wobble;
        const nx = px + Math.cos(a) * 1.6, nz = pz + Math.sin(a) * 1.6;
        if (!openAt(nx, nz) || !segmentWalkable(px, pz, nx, nz, footprints)) { ok = false; break; }
        add(nx, nz, kind);
        px = nx; pz = nz;
      }
      if (ok) return;
    }
  };

  const stubbed = [];
  for (const table of [PLAN, FILL]) {
    for (const [name, x, z, deg = 0, s = 1] of table) {
      if (!DOORFRONT[name]) continue;
      const a = doorApproach(name, x, z, deg, s);
      if (!a) continue;
      for (const d of [0.8, 1.5, 2.2, 3.0, 3.8]) {
        const px = a.doorX + a.outX * d, pz = a.doorZ + a.outZ * d;
        if (!openAt(px, pz)) continue;
        stubbed.push({ name, x, z, px, pz });
        let last = add(px, pz, "door");
        for (let k = 0; k < 4; k++) {
          const nx = nodes[last].x + a.outX * 1.4, nz = nodes[last].z + a.outZ * 1.4;
          if (!openAt(nx, nz)) break;
          if (!segmentWalkable(nodes[last].x, nodes[last].z, nx, nz, footprints)) break;
          last = add(nx, nz, "path");
        }
        layFootpath(nodes[last].x, nodes[last].z, "path", last);
        break;
      }
    }
  }

  const haunts = [];
  for (const [x, z] of STALL_FRONTS) haunts.push({ x, z, kind: "stall" });
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    haunts.push({
      x: POND.x + Math.cos(a) * (POND.w / 2 + 0.7),
      z: POND.z + Math.sin(a) * (POND.d / 2 + 0.7),
      kind: "pond",
    });
  }
  haunts.push({ x: 11.4, z: 11.9, kind: "station" });
  haunts.push({ x: XMAS_ART.fir.x, z: XMAS_ART.fir.z + 2.4, kind: "fir" });
  for (const h of haunts) {
    if (!openAt(h.x, h.z)) continue;
    const hi = add(h.x, h.z, h.kind);
    layFootpath(h.x, h.z, "path", hi);
  }

  const buckets = new Map();
  const cellKey = (cx, cz) => cx * 4096 + cz;
  nodes.forEach((n, i) => {
    const k = cellKey(Math.floor(n.x / MAX_EDGE), Math.floor(n.z / MAX_EDGE));
    const b = buckets.get(k);
    if (b) b.push(i); else buckets.set(k, [i]);
  });
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const cx = Math.floor(n.x / MAX_EDGE), cz = Math.floor(n.z / MAX_EDGE);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = buckets.get(cellKey(cx + dx, cz + dz));
        if (!bucket) continue;
        for (const j of bucket) {
          if (j <= i) continue;
          if (Math.hypot(nodes[j].x - n.x, nodes[j].z - n.z) > MAX_EDGE) continue;
          if (segmentWalkable(n.x, n.z, nodes[j].x, nodes[j].z, footprints)) link(i, j);
        }
      }
    }
  }

  // Keep only the largest connected component so no resident spawns on an isolated island.
  const seen = new Int32Array(nodes.length).fill(-1);
  let bestComp = -1, bestSize = 0, cid = 0;
  for (let start = 0; start < nodes.length; start++) {
    if (seen[start] !== -1) continue;
    const stack = [start];
    seen[start] = cid;
    let size = 0;
    while (stack.length) {
      const cur = stack.pop();
      size++;
      for (const nxt of adj[cur]) if (seen[nxt] === -1) { seen[nxt] = cid; stack.push(nxt); }
    }
    if (size > bestSize) { bestSize = size; bestComp = cid; }
    cid++;
  }
  const keep = [];
  for (let i = 0; i < nodes.length; i++) if (seen[i] === bestComp) keep.push(i);
  const remap = new Map();
  keep.forEach((old, ni) => remap.set(old, ni));

  networkCache = {
    nodes: keep.map((i) => nodes[i]),
    adj: keep.map((i) => adj[i].filter((j) => remap.has(j)).map((j) => remap.get(j))),
    corridors: [],
    unrouted: [],
  };
  networkCache.corridors = [];
  for (let i = 0; i < networkCache.nodes.length; i++) {
    for (const j of networkCache.adj[i]) {
      if (j <= i) continue;
      networkCache.corridors.push([
        networkCache.nodes[i].x, networkCache.nodes[i].z,
        networkCache.nodes[j].x, networkCache.nodes[j].z,
      ]);
    }
  }
  const keptDoors = networkCache.nodes.filter((n) => n.kind === "door");
  networkCache.unrouted = stubbed.filter(
    (s) => !keptDoors.some((d) => Math.abs(d.x - s.px) < 1e-6 && Math.abs(d.z - s.pz) < 1e-6),
  );
  return networkCache;
}

function trackBoxes() {
  const out = [];
  const v = TRACK.v, vz = (v.z0 + v.z1) / 2, vlen = v.z1 - v.z0;
  out.push(B(v.x, G, vz, 2.8, 0.18, vlen, STONE_D));
  out.push(B(v.x - 0.55, G + 0.18, vz, 0.16, 0.14, vlen - 0.2, STONE));
  out.push(B(v.x + 0.55, G + 0.18, vz, 0.16, 0.14, vlen - 0.2, STONE));
  const h = TRACK.h, hx = (h.x0 + h.x1) / 2, hlen = h.x1 - h.x0;
  out.push(B(hx, G, h.z, hlen + 0.4, 0.18, 2.8, STONE_D));
  out.push(B(hx, G + 0.18, h.z - 0.55, hlen - 0.2, 0.14, 0.16, STONE));
  out.push(B(hx, G + 0.18, h.z + 0.55, hlen - 0.2, 0.14, 0.16, STONE));
  out.push(B(h.x0, G, h.z, 0.5, 0.9, 1.8, TIMBER_D));            // buffer stop
  out.push(B(h.x0, G + 0.9, h.z, 0.62, 0.14, 1.9, SNOW));
  return out;
}

/** @returns {XmasPlacement[]} */
function sleeperPlacements() {
  const out = [];
  for (let z = TRACK.v.z0 + 0.4; z < TRACK.v.z1; z += 0.85) out.push(["sleeper", TRACK.v.x, z, 0, 1]);
  for (let x = TRACK.h.x0 + 0.4; x < TRACK.h.x1; x += 0.85) out.push(["sleeper", x, TRACK.h.z, 90, 1]);
  return out;
}

const POND = { x: -4.6, z: 12.8, w: 6.8, d: 3.6 };

function pondBoxes() {
  return [
    B(POND.x, G - 0.05, POND.z, POND.w, 0.3, POND.d, STONE_D),
    B(POND.x, G + 0.02, POND.z, POND.w - 0.5, 0.22, POND.d - 0.55, ICE, "i"),
    B(POND.x - 1.0, G + 0.245, POND.z - 0.4, 1.6, 0.02, 0.5, "#eaf5ff", "i"),
    B(POND.x + 1.4, G + 0.245, POND.z + 0.5, 1.1, 0.02, 0.34, "#eaf5ff", "i"),
  ];
}

const RIDGE = [
  [-19.6, -14.0, 1.1], [-15.0, -17.4, 1.3], [-8.4, -18.2, 1.0], [-1.6, -18.8, 1.2],
  [5.2, -18.4, 1.05], [11.47, -17.82, 1.25], [20.89, -17.17, 1.15], [24.5, -10.6, 1.0],
  [24.5, -2.0, 1.2], [-21.0, -3.6, 1.1], [-20.6, 3.2, 1.3], [19.6, 6.6, 1.05],
];

/** @returns {XmasPlacement[]} */
function pathPlacements() {
  return [
    ...pathRun(-13.0, -11.6, -29.5, -22.0, 2.2),
    ...pathRun(-11.0, 11.8, -35.0, 30.0, 2.2),
    ...pathRun(11.0, 12.2, 15.4, 16.4, 2.2),
    ...pathRun(12.0, -11.0, 33.0, -34.0, 2.2),
  ];
}

/** @returns {XmasPlacement[]} */
function portalPlacements() {
  const out = [];
  const band = RANGE_BANDS[0];
  const half = Math.sqrt(Math.max(band.r * band.r - TRACK.v.x * TRACK.v.x, 0));
  for (const sign of [-1, 1]) out.push(["portal", TRACK.v.x, sign * half, 0, 1.15]);
  return out;
}

const SOLVED_TREES = xmasData.solvedTrees;
// Must match the offline solver's conifer predicate so ordinals stay aligned.
const SOLVED_TREE_RE = /^(fir|pine|spruce|tree)/i;

function applySolvedTreeLayout(placements) {
  let ti = 0;
  for (let i = 0; i < placements.length; i++) {
    const [name, x, z, deg = 0, s = 1] = placements[i];
    if (!SOLVED_TREE_RE.test(name)) continue;
    if (ti >= SOLVED_TREES.length) throw new Error("SOLVED_TREES shorter than the conifer list");
    const [nx, nz] = SOLVED_TREES[ti++];
    placements[i] = [name, nx, nz, deg, s];
  }
  if (ti !== SOLVED_TREES.length) {
    throw new Error(`SOLVED_TREES has ${SOLVED_TREES.length - ti} unused entries`);
  }
}

function allPlacements() {
  if (placementCache) return placementCache;
  const placements = PLAN.concat(
    FILL,
    rangePlacements(),
    crowdPlacements(),
    grovePlacements(),
    countryPlacements(),
    CROFT_TABLE,
    workshopYard(),
    pathPlacements(),
    portalPlacements(),
    sleeperPlacements(),
    RIDGE.map(([x, z, s]) => /** @type {XmasPlacement} */ (["firFar", x, z, 0, s])),
  );
  const fp = footprintsFromPlacements(placements);
  const sep = separateBuildings(fp);
  applySeparation(placements, sep.items);
  const postSep = footprintsFromPlacements(placements);
  applyBuildingClearance(placements, postSep);
  // Solved conifer coordinates run last so earlier passes cannot displace them.
  applySolvedTreeLayout(placements);
  networkCache = null;
  placementCache = placements;
  return placementCache;
}

// Non-recursive helper used inside allPlacements() during separation.
function footprintsFromPlacements(placements) {
  const out = [];
  for (const [name, x, z, deg = 0, s = 1] of placements) {
    if (!DOORFRONT[name]) continue;
    const h = propHalf(name);
    if (!h) continue;
    out.push({ x, z, hx: h.hx * s, hz: h.hz * s, deg });
  }
  return out;
}

/** @returns {XmasPlacement[]} */
function grovePlacements() {
  const out = [];
  for (let x = -22; x <= 22; x += 3) {
    for (let z = -22; z <= 22; z += 3) {
      const r = Math.hypot(x, z);
      if (r < 15.5 || r > 23.5) continue;
      const h = ((x * 73856093) ^ (z * 19349663)) >>> 0;
      if (h % 100 < 45) continue;
      const s = 0.85 + ((h >>> 7) % 100) / 140;
      const px = x + ((h >>> 3) % 7) * 0.2 - 0.6;
      const pz = z + ((h >>> 11) % 7) * 0.2 - 0.6;
      if (inTrainCorridor("fir", px, pz, 0, s)) continue;
      if (blocksDoorFront("fir", px, pz, 0, s)) continue;
      out.push(["fir", px, pz, 0, s]);
    }
  }
  return out;
}

const COUNTRY = { inner: 23, outer: 53 };
const WORKSHOP = { x: -31, z: -27, deg: 22, s: 1.0 };

/** @returns {XmasPlacement[]} */
function countryPlacements() {
  const out = [];
  for (let x = -52; x <= 52; x += 4) {
    for (let z = -52; z <= 52; z += 4) {
      const r = Math.hypot(x, z);
      if (r < COUNTRY.inner || r > COUNTRY.outer) continue;
      if (Math.abs(x - TRACK.v.x) < 8) continue;
      const h = hash2(x * 5 + 3, z * 9 + 7);
      if (h % 100 < 56) continue;
      const px = x + ((h >>> 3) % 9) * 0.3 - 1.2;
      const pz = z + ((h >>> 7) % 9) * 0.3 - 1.2;
      if (Math.abs(px - WORKSHOP.x) < 15 && Math.abs(pz - WORKSHOP.z) < 13) continue;
      const pick = (h >>> 11) % 10;
      const kind = pick < 5 ? "firFar" : pick < 7 ? "fir" : pick < 9 ? "drift" : "footprints";
      const s = pick < 5 ? 1.6 + ((h >>> 15) % 100) / 45
        : pick < 7 ? 1.4 + ((h >>> 17) % 100) / 60
        : pick < 9 ? 1.2 + ((h >>> 21) % 100) / 60
        : 1;
      const rot = pick < 9 ? (h >>> 19) % 180 : (h >>> 23) % 360;
      if (blocksDoorFront(kind, px, pz, rot, s)) continue;
      out.push([kind, px, pz, rot, s]);
    }
  }
  return out;
}

const CROFT_TABLE = /** @type {XmasPlacement[]} */ (xmasData.croftTable);

function workshopYard() {
  /** @type {XmasPlacement[]} */
  const out = [["workshop", WORKSHOP.x, WORKSHOP.z, WORKSHOP.deg, WORKSHOP.s]];
  const ry = WORKSHOP.deg * Math.PI / 180;
  const fwd = [Math.sin(ry), Math.cos(ry)];
  const side = [Math.cos(ry), -Math.sin(ry)];
  const at = (f, s) => [WORKSHOP.x + fwd[0] * f + side[0] * s, WORKSHOP.z + fwd[1] * f + side[1] * s];
  /** @type {[number, number, string, number][]} */
  const freight = [
    [9, -4, "crateStack", 12], [9, 0, "crateStack", -18], [9, 4, "barrel", 0],
    [12, -2, "crateStack", 30], [12, 5, "barrel", 22], [7, 8, "crateStack", -8],
    [14, 2, "barrel", 40], [6, -9, "crateStack", 18],
  ];
  for (const [f, s, kind, rot] of freight) {
    const [x, z] = at(f, s);
    out.push([kind, x, z, WORKSHOP.deg + rot, 1.1]);
  }
  for (let i = -3; i <= 3; i++) {
    const [x, z] = at(16, i * 2.6);
    out.push(["fence", x, z, WORKSHOP.deg, 1]);
  }
  for (let i = 0; i < 7; i++) {
    const h = hash2(i * 13 + 5, 91);
    const [x, z] = at(7 + (h % 8), ((h >>> 4) % 14) - 7);
    out.push([CROWD_KINDS[h % CROWD_KINDS.length], x, z, (h >>> 8) % 360, 1.05]);
  }
  return out;
}

function pathRun(x0, z0, x1, z1, step) {
  const out = [];
  const dx = x1 - x0, dz = z1 - z0;
  const len = Math.hypot(dx, dz);
  if (len < step) return out;
  const n = Math.round(len / step);
  const yaw = Math.atan2(dx, dz) * 180 / Math.PI;
  const nx = -Math.sin(yaw * Math.PI / 180), nz = Math.cos(yaw * Math.PI / 180);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const px = x0 + dx * t, pz = z0 + dz * t;
    out.push(["pathTile", px, pz, yaw, 1]);
    if (i % 2 === 1) {
      out.push(["footprints", px + nx * 1.7, pz + nz * 1.7, yaw, 1]);
      out.push(["footprints2", px - nx * 1.7, pz - nz * 1.7, yaw + 180, 1]);
    }
  }
  return out;
}

function countPlan() {
  const c = {};
  for (const [name] of allPlacements()) c[name] = (c[name] || 0) + 1;
  return c;
}

const BUILDING_CLEARANCE = 1.2;
const BUILDING_SEARCH_STEP = 0.25;
const BUILDING_SEARCH_RADIUS = 26.0;
const TREE_KINDS = new Set(["fir", "firFar"]);
const TREE_HOUSE_GAP = 0.5;

// Centre-to-footprint distance so rendered canopy clears the roof overhang.
function treeClearance(name, s) {
  const h = propHalf(name);
  const canopy = h ? Math.max(h.hx, h.hz) * (s || 1) : 0.6;
  return canopy + ROOF_OVERHANG + TREE_HOUSE_GAP;
}

function distToBuilding(x, z, b) {
  const r = -((b.deg || 0) * Math.PI) / 180;
  const dx = x - b.x;
  const dz = z - b.z;
  const lx = dx * Math.cos(r) - dz * Math.sin(r);
  const lz = dx * Math.sin(r) + dz * Math.cos(r);
  const ex = Math.abs(lx) - b.hx;
  const ez = Math.abs(lz) - b.hz;
  if (ex > 0 && ez > 0) return Math.hypot(ex, ez);
  return Math.max(ex, ez);
}

function closestPointOnBuilding(x, z, b) {
  const r = ((b.deg || 0) * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const dx = x - b.x;
  const dz = z - b.z;
  const lx = dx * cos + dz * sin;
  const lz = -dx * sin + dz * cos;
  const cx = Math.max(-b.hx, Math.min(b.hx, lx));
  const cz = Math.max(-b.hz, Math.min(b.hz, lz));
  return { x: b.x + cx * cos - cz * sin, z: b.z + cx * sin + cz * cos };
}

function applyBuildingClearance(placements, buildings) {
  if (placements.__cleared) return placements;
  for (let pass = 0; pass < 8; pass++) {
    if (clearOnce(placements, buildings) === 0) break;
  }
  Object.defineProperty(placements, '__cleared', { value: true, enumerable: false });
  return placements;
}

function clearOnce(placements, buildings) {
  const taken = new Set();
  for (const [name, x, z] of placements) {
    if (TREE_KINDS.has(name)) taken.add(`${name}|${x}|${z}`);
  }

  for (let i = 0; i < placements.length; i++) {
    const [name, x, z, deg, s] = placements[i];
    if (!TREE_KINDS.has(name)) continue;
    const need = treeClearance(name, s);
    let worst = null;
    for (const b of buildings) {
      const d = distToBuilding(x, z, b);
      if (d >= need) continue;
      if (!worst || d < worst.d) worst = { b, d };
    }
    if (!worst) continue;

    const { b } = worst;
    const closest = closestPointOnBuilding(x, z, b);
    let dx = x - closest.x;
    let dz = z - closest.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) {
      dx = x - b.x;
      dz = z - b.z;
      const centreLen = Math.hypot(dx, dz);
      if (centreLen < 1e-6) { dx = 1; dz = 0; }
      else { dx /= centreLen; dz /= centreLen; }
    } else { dx /= len; dz /= len; }

    let placed = null;
    const anchors = [
      { x: closest.x, z: closest.z },
      { x: b.x, z: b.z },
      { x, z },
    ];
    const angles = [Math.atan2(dz, dx)];
    for (let a = 0; a < 2 * Math.PI; a += Math.PI / 12) angles.push(a);
    for (const anchor of anchors) {
      for (const angle of angles) {
        const ax = Math.cos(angle);
        const az = Math.sin(angle);
        for (let r = need + BUILDING_SEARCH_STEP; r <= BUILDING_SEARCH_RADIUS + 1e-6; r += BUILDING_SEARCH_STEP) {
          const nx = anchor.x + ax * r;
          const nz = anchor.z + az * r;
          const key = `${name}|${nx}|${nz}`;
          if (taken.has(key)) continue;
          if (inTrainCorridor(name, nx, nz, deg || 0, s || 1)) continue;
          if (blocksDoorFront(name, nx, nz, deg || 0, s || 1)) continue;
          if (waterBlocked(nx, nz)) continue;
          if (waterBlocked(nx - 0.45, nz) || waterBlocked(nx + 0.45, nz) || waterBlocked(nx, nz - 0.45) || waterBlocked(nx, nz + 0.45)) continue;
          if (inWormPit(nx, nz)) continue;
          let clearsAll = true;
          for (const other of buildings) {
            const d = distToBuilding(nx, nz, other);
            if (d < need) { clearsAll = false; break; }
          }
          if (!clearsAll) continue;
          placed = { x: nx, z: nz };
          break;
        }
        if (placed) break;
      }
      if (placed) break;
    }

    if (placed) {
      placements[i][1] = placed.x;
      placements[i][2] = placed.z;
      taken.add(`${name}|${placed.x}|${placed.z}`);
    }
  }
  let still = 0;
  for (const [name, x, z, deg, s] of placements) {
    if (!TREE_KINDS.has(name)) continue;
    const need = treeClearance(name, s);
    for (const b of buildings) {
      if (distToBuilding(x, z, b) < need) { still++; break; }
    }
  }
  return still;
}

// World XZ of a prop-local (dx, dz) under `emit`'s yaw convention.
function place(px, pz, dx, dz, deg) {
  const ry = (deg * Math.PI) / 180, cos = Math.cos(ry), sin = Math.sin(ry);
  return [px + dx * cos + dz * sin, pz - dx * sin + dz * cos];
}

const STATION_PLAN = PLAN.find(([n]) => n === "station");
if (!STATION_PLAN) throw new Error("christmas: PLAN must place the station (M2 berths on it)");

function stationArt() {
  const [, sx, sz, deg, s] = STATION_PLAN;
  const [berthX, berthZ] = place(sx, sz, 0, STATION.berthZ * s, deg);
  const [signX, signZ] = place(sx, sz, 0, STATION.signZ * s, deg);
  return Object.freeze({
    x: sx, z: sz, deg, scale: s,
    deckY: G + STATION.deckY * s,
    canopyY: G + STATION.canopyY * s,
    signX, signY: G + STATION.signY * s, signZ,
    berthX, berthZ,
  });
}

const GREAT_FIR_PLAN = PLAN.find(([n]) => n === "firGreat");
if (!GREAT_FIR_PLAN) throw new Error("christmas: PLAN must place the decorated great fir");

function greatFirArt() {
  const [, x, z, deg, s] = GREAT_FIR_PLAN;
  return Object.freeze({
    x, z, deg, scale: s,
    height: FIR_STAR_TOP * s, tip: FIR_TIP * s,
    starY: G + (FIR_STAR_BASE + 0.25) * s,
    lights: FIR_BULB_COUNT, star: FIR_STAR.length,
  });
}

export const XMAS_ART = Object.freeze({
  ground: G,
  reach: WORLD_REACH,
  apronReach: APRON_REACH,
  worldReach: WORLD_REACH,
  farSlab: Object.freeze({ ...FAR_PLAIN }),
  country: Object.freeze({ ...COUNTRY }),
  workshop: Object.freeze({ ...WORKSHOP }),
  horizon: Object.freeze({
    high: Object.freeze(horizonGaps(1)),
    foothills: Object.freeze(horizonGaps(0)),
  }),
  pond: Object.freeze({ ...POND }),
  track: Object.freeze({ v: Object.freeze({ ...TRACK.v }), h: Object.freeze({ ...TRACK.h }) }),
  corridor: TRAIN_CORRIDOR,
  station: stationArt(),
  fir: greatFirArt(),
  props: Object.freeze(Object.keys(PROPS).sort()),
  counts: Object.freeze(countPlan()),
});

const RAILWAY_OWN = new Set(["sleeper", "portal", "locomotive", "tender", "carriage"]);
const FLAT_DECAL = new Set(["pathTile", "footprints", "footprints2", "drift"]);
const FOLK_OWN = new Set(["gingerRed", "gingerGreen", "gingerGold", "gingerSanta",
  "gingerHolly", "skateRed", "skateGreen", "skateGold"]);
const BACKDROP = new Set(["mountain"]);

// Legacy one-shot probe (unwired) reporting what applyBuildingClearance would move.
function clearBuildings(instances) {
  const buildings = buildingFootprints();
  const moved = [];
  const fixed = [];
  const taken = new Set();
  for (const inst of instances) {
    if (inst.kind === 'fir') taken.add(`fir|${inst.x}|${inst.z}`);
  }

  for (const inst of instances) {
    if (inst.kind !== 'fir') continue;
    let worst = null;
    for (const b of buildings) {
      const d = distToBuilding(inst.x, inst.z, b);
      if (d >= BUILDING_CLEARANCE) continue;
      if (!worst || d < worst.d) worst = { b, d };
    }
    if (!worst) continue;

    const { b } = worst;
    const closest = closestPointOnBuilding(inst.x, inst.z, b);
    let dx = inst.x - closest.x;
    let dz = inst.z - closest.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) {
      dx = inst.x - b.x;
      dz = inst.z - b.z;
      const centreLen = Math.hypot(dx, dz);
      if (centreLen < 1e-6) {
        dx = 1;
        dz = 0;
      } else {
        dx /= centreLen;
        dz /= centreLen;
      }
    } else {
      dx /= len;
      dz /= len;
    }

    let placed = null;
    for (let r = BUILDING_CLEARANCE + BUILDING_SEARCH_STEP; r <= BUILDING_SEARCH_RADIUS + 1e-6; r += BUILDING_SEARCH_STEP) {
      const nx = closest.x + dx * r;
      const nz = closest.z + dz * r;
      const key = `fir|${nx}|${nz}`;
      if (taken.has(key)) continue;
      if (corridorBlocked(nx, nz)) continue;
      if (waterBlocked(nx, nz)) continue;
      if (waterBlocked(nx - 0.45, nz) || waterBlocked(nx + 0.45, nz) || waterBlocked(nx, nz - 0.45) || waterBlocked(nx, nz + 0.45)) continue;
      if (inWormPit(nx, nz)) continue;
      if (distToBuilding(nx, nz, b) < BUILDING_CLEARANCE) continue;
      let overlaps = false;
      for (const other of buildings) {
        if (other === b) continue;
        if (distToBuilding(nx, nz, other) < 0.35) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) continue;
      placed = { x: nx, z: nz };
      break;
    }

    if (placed) {
      moved.push({ kind: inst.kind, from: { x: inst.x, z: inst.z }, to: placed, dist: worst.d });
      inst.x = placed.x;
      inst.z = placed.z;
      taken.add(`fir|${inst.x}|${inst.z}`);
    } else {
      fixed.push({ kind: inst.kind, x: inst.x, z: inst.z, dist: worst.d });
    }
  }
  return { moved, fixed };
}

// Exempts buildings, folk, flat decals, and backdrop mountains from doorway clearance.
export function doorFrontageViolations() {
  const out = [];
  for (const [name, x, z, deg, s] of allPlacements()) {
    if (DOORFRONT[name] || FOLK_OWN.has(name) || FLAT_DECAL.has(name) || BACKDROP.has(name)) continue;
    if (blocksDoorFront(name, x, z, deg || 0, s || 1)) out.push({ name, x, z });
  }
  return out;
}

// Drops static crowd positions — resident rigs place walkers on `graph` while keeping variant/scale mix.
export function residentRoster() {
  return {
    graph: residentGraph(),
    walkers: crowdPlacements().map(([kind, , , , s]) => ({ kind, s: s || 1 })),
    skaters: FILL.filter(([n]) => n === "skateRed").map(([, , , , s]) => ({ s: s || 1 })),
    pond: { x: POND.x, z: POND.z, w: POND.w, d: POND.d },
  };
}

export { residentGraph, PROPS, RENDER_PROPS, buildingFootprints, corridorBlocked, waterBlocked, allPlacements, keepClearSegments, TRAIN, inTrainCorridor, blocksDoorFront, doorFrontage, obbOverlap };

export function trainCorridorViolations() {
  const out = [];
  for (const [name, x, z, deg, s] of allPlacements()) {
    if (RAILWAY_OWN.has(name) || FLAT_DECAL.has(name)) continue;
    if (inTrainCorridor(name, x, z, deg || 0, s || 1)) out.push({ name, x, z });
  }
  return out;
}

export function groundCoverageGaps(step = 4) {
  const slabs = groundSlabs();
  const gaps = [];
  for (let x = -WORLD_REACH; x <= WORLD_REACH; x += step) {
    for (let z = -WORLD_REACH; z <= WORLD_REACH; z += step) {
      const r = Math.hypot(x, z);
      if (r < 30 || r > WORLD_REACH) continue;
      let covered = false;
      for (const s of slabs) {
        if (Math.abs(x - s.x) <= s.size / 2 && Math.abs(z - s.z) <= s.size / 2) {
          covered = true;
          break;
        }
      }
      if (!covered) gaps.push([x, z]);
    }
  }
  return gaps;
}

// Draw-call budget is strictly 4 instanced batches: structure, glow, ice, fairy.
export const christmasMarket = {
  built: false,
  instances: 0,
  batches: [],
  meshes: [],
  art: XMAS_ART,
};

// Facades whose glow instances breathe slowly via updateWarmGlow (not fairy animator).
const WARM_GLOW_FACADES = new Set(["chalet", "station", "workshop", "gingerhouse"]);

export function build(ctx) {
  const { THREE, box, dummy, decorGroup, decorMats, tmpColor } = ctx;

  for (const m of christmasMarket.meshes) m.dispose();
  if (christmasMarket.fairyHalo) {
    const points = christmasMarket.fairyHalo.points;
    points.parent?.remove(points);
    points.geometry.dispose();
    points.material.dispose();
    christmasMarket.fairyHalo = null;
  }
  christmasMarket.meshes.length = 0;
  christmasMarket.batches.length = 0;
  christmasMarket.warmGlow = null;

  const std = [], glow = [], ice = [], fairy = [];

  const emit = (rel, px, pz, ry, s, scheme, name) => {
    const out = placeBox(rel, px, pz, ry, s);
    // Preserve local yaw/pitch authored on fairy cable segments.
    if (rel.ry !== undefined) out.ry = ry + rel.ry;
    if (rel.rz !== undefined) out.rz = rel.rz;
    if (rel.fairyKind) out.fairyKind = rel.fairyKind;
    if (rel.k === "g") {
      if (name && WARM_GLOW_FACADES.has(name)) out.warm = true;
      glow.push(out);
    } else if (rel.k === "i") ice.push(out);
    else if (rel.k === "f") {
      if (scheme && FAIRY_SLOTS.has(rel.c)) out.c = scheme[FAIRY_SLOTS.get(rel.c)];
      const kind = rel.fairyKind || (rel.c === WIRE || rel.c === WIRE_C
        ? "wire"
        : rel.c === ICICLE || fairyPart(rel) === "icicle" ? "icicle" : "bulb");
      out.fairyKind = kind;
      fairy.push(out);
    } else if (rel.k === "s") std.push(out);
    else throw new Error("christmas: unknown batch kind '" + rel.k + "'");
  };

  for (const b of apronBoxes()) emit(b, 0, 0, 0, 1);
  for (const b of trackBoxes()) emit(b, 0, 0, 0, 1);
  for (const b of pondBoxes()) emit(b, 0, 0, 0, 1);
  for (const [name, x, z, deg, s] of allPlacements()) {
    // Folk are rendered dynamically by rigs/christmas-folk.js; skip static baking.
    if (FOLK_OWN.has(name)) continue;
    const tmpl = RENDER_PROPS[name] || PROPS[name];
    if (!tmpl) throw new Error("christmas: unknown prop '" + name + "'");
    const ry = (deg * Math.PI) / 180;
    const scheme = houseScheme(x, z);
    for (const rel of tmpl) emit(rel, x, z, ry, s, scheme, name);
  }

  const walk = allPlacements()
    .filter(([name, , z]) => name === "lantern" && z < -5)
    .sort((a, b) => a[1] - b[1]);
  for (let i = 0; i + 1 < walk.length; i++) {
    const [, x1, z1] = walk[i];
    const [, x2, z2] = walk[i + 1];
    const scheme = houseScheme((x1 + x2) / 2, (z1 + z2) / 2);
    const dist = Math.hypot(x2 - x1, z2 - z1);
    const steps = Math.max(7, Math.round(dist / 0.55));
    let prev = null;
    for (let t = 0; t <= steps; t++) {
      const f = t / steps;
      const px = x1 + (x2 - x1) * f;
      const pz = z1 + (z2 - z1) * f;
      const py = 2.3 - 0.32 * Math.sin(Math.PI * f);
      if (prev) {
        const dx = px - prev.x, dz = pz - prev.z;
        fairy.push({
          x: (prev.x + px) / 2, y: (prev.y + py) / 2, z: (prev.z + pz) / 2,
          sx: Math.hypot(dx, dz) + 0.02, sy: 0.05, sz: 0.05,
          c: WIRE, ry: Math.atan2(-dz, dx),
        });
      }
      if (t > 0 && t < steps) {
        fairy.push({ x: px, y: py, z: pz, sx: 0.15, sy: 0.15, sz: 0.15,
          c: scheme[(t + i) % scheme.length] });
      }
      prev = { x: px, y: py, z: pz };
    }
  }

  // Overhead eave-to-eave and eave-to-lantern crossings (arena chalets are all yaw 0).
  const EAVE_Y = 2.38, EAVE_Z = 2.05, EAVE_X = 2.25;
  const eaveCorners = (x, z) => [
    { x: x - EAVE_X, y: EAVE_Y, z: z + EAVE_Z },
    { x: x + EAVE_X, y: EAVE_Y, z: z + EAVE_Z },
  ];
  const [c1L, c1R] = eaveCorners(-13.6, -13);
  const [c2L, c2R] = eaveCorners(-7.2, -14.8);
  const [c3L, c3R] = eaveCorners(6.5, -14.8);
  const [c4L, c4R] = eaveCorners(12.15, -13);
  const lanternTop = (x, z) => ({ x, y: 2.35, z });
  const crossings = [
    [c1R, c2L], [c2R, c3L], [c3R, c4L],
    [c1L, lanternTop(-11.4, -9.6)],
    [c4R, lanternTop(10.83, -9.03)],
  ];
  crossings.forEach(([a, b], ci) => {
    const scheme = houseScheme((a.x + b.x) / 2, (a.z + b.z) / 2);
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    const sag = Math.min(0.55, dist * 0.09);
    const steps = Math.max(5, Math.round(dist / 0.55));
    let prev = null;
    for (let t = 0; t <= steps; t++) {
      const f = t / steps;
      const px = a.x + (b.x - a.x) * f;
      const pz = a.z + (b.z - a.z) * f;
      const py = a.y + (b.y - a.y) * f - sag * Math.sin(Math.PI * f);
      if (prev) {
        const dx = px - prev.x, dy = py - prev.y, dz = pz - prev.z;
        const lh = Math.hypot(dx, dz);
        fairy.push({
          x: (prev.x + px) / 2, y: (prev.y + py) / 2, z: (prev.z + pz) / 2,
          sx: Math.hypot(dx, dy, dz) + 0.02, sy: 0.05, sz: 0.05,
          c: WIRE, ry: Math.atan2(-dz, dx), rz: Math.atan2(dy, lh),
        });
      }
      if (t > 0 && t < steps) {
        fairy.push({ x: px, y: py, z: pz, sx: 0.22, sy: 0.22, sz: 0.22,
          c: scheme[(t + ci) % scheme.length] });
      }
      prev = { x: px, y: py, z: pz };
    }
  });

  const addBatch = (list, name, material) => {
    if (!list.length) return;
    const geometry = name === "xmas-fairy" ? createFairyGeometry(THREE) : box;
    const mesh = new THREE.InstancedMesh(geometry, material, list.length);
    mesh.frustumCulled = false;
    mesh.userData = mesh.userData || {};
    mesh.userData.disposeGeometry = name === "xmas-fairy";
    if (name === "xmas-fairy") mesh.userData.fairyParts = list.map((b) => fairyPart(b));
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      dummy.position.set(b.x, b.y + b.sy / 2, b.z);
      dummy.rotation.set(0, b.ry || 0, b.rz || 0);
      dummy.scale.set(b.sx, b.sy, b.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, tmpColor.set(b.c));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.name = name;
    decorGroup.add(mesh);
    decorMats.push(material);   // registers with theme decorFog contract
    christmasMarket.meshes.push(mesh);
    christmasMarket.batches.push(name);
    return mesh;
  };

  addBatch(std, "xmas-structure",
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.02, fog: false }));
  const glowMesh = addBatch(glow, "xmas-glow",
    new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, toneMapped: false }));
  addBatch(ice, "xmas-ice",
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.12, metalness: 0.08, fog: false }));

  christmasMarket.warmGlow = null;
  if (glowMesh && glow.length) {
    const records = [];
    for (let i = 0; i < glow.length; i++) {
      if (!glow[i].warm) continue;
      tmpColor.set(glow[i].c);
      records.push({
        instance: i,
        phase: (glow[i].x * 0.7 + glow[i].z * 1.3) % 6.283185307179586,
        r: tmpColor.r, g: tmpColor.g, b: tmpColor.b,
      });
    }
    if (records.length) {
      christmasMarket.warmGlow = { mesh: glowMesh, records, color: new THREE.Color() };
    }
  }
  const fairyMesh = addBatch(fairy, "xmas-fairy",
    new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, toneMapped: false }));
  let fairyHalo = null;
  if (fairyMesh) {
    fairyHalo = createFairyHalo(THREE, Math.max(2048, fairy.length * 2));
    fairyMesh.add(fairyHalo.points);
    christmasMarket.fairyHalo = fairyHalo;
  }

  if (fairyMesh) {
    const fairyAnimator = createFairyAnimator({
      mesh: fairyMesh,
      halo: fairyHalo,
      scratchColor: tmpColor,
      addHalos: true,
      parts: fairy.map((b, i) => ({
        instance: i,
        kind: fairyPart(b),
        color: b.c,
        x: b.x,
        y: b.y + b.sy / 2,
        z: b.z,
        phase: (Math.round(b.x * 10) * 7 + Math.round(b.z * 10) * 13
          + Math.round(b.y * 10) * 3) * 0.37,
        drip: (b.x + b.z) * 0.9,
      })),
    });
    christmasMarket.updateTwinkle = fairyAnimator.update;
    christmasMarket.twinkleDebug = fairyAnimator.debug;
  } else {
    christmasMarket.updateTwinkle = null;
    christmasMarket.twinkleDebug = null;
  }

  // Allocation-free slow hearth breath (~7 s period, ±10 %) on warm facade windows.
  christmasMarket.updateWarmGlow = (ts) => {
    const wg = christmasMarket.warmGlow;
    if (!wg) return;
    for (let i = 0; i < wg.records.length; i++) {
      const rec = wg.records[i];
      const mul = 0.9 + 0.1 * Math.sin(ts * 0.0009 + rec.phase);
      wg.color.setRGB(rec.r * mul, rec.g * mul, rec.b * mul);
      wg.mesh.setColorAt(rec.instance, wg.color);
    }
    if (wg.mesh.instanceColor) wg.mesh.instanceColor.needsUpdate = true;
  };

  christmasMarket.instances = std.length + glow.length + ice.length + fairy.length;
  christmasMarket.built = true;
  writeAnchors(ctx);
}

function writeAnchors(ctx) {
  const a = ctx.christmasAnchors;
  if (!a) return;
  const put = (list, rec) => {
    if (list.n < list.length) Object.assign(list[list.n++], rec);
  };
  const phase = (x, z) => (x * 0.7 + z * 1.3) % 6.28319;

  put(a.ponds, {
    x: POND.x, z: POND.z, gy: G + 0.24,
    w: POND.w - 0.5, d: POND.d - 0.55,
  });

  put(a.tracks, {
    x: TRACK.v.x, z: (TRACK.v.z0 + TRACK.v.z1) / 2, gy: G + 0.32,
    axis: 1, from: TRACK.v.z0, to: TRACK.v.z1,
  });
  put(a.tracks, {
    x: (TRACK.h.x0 + TRACK.h.x1) / 2, z: TRACK.h.z, gy: G + 0.32,
    axis: 0, from: TRACK.h.x0, to: TRACK.h.x1,
  });

  for (const [name, x, z, deg, s] of PLAN) {
    if (name === "firGreat") {
      put(a.firs, {
        x, z, gy: G, h: FIR_STAR_TOP * s, crownY: G + 3.1 * s,
        star: 1, starY: G + (FIR_STAR_BASE + 0.25) * s, lights: FIR_BULB_COUNT,
      });
    } else if (name === "lantern") {
      put(a.lanterns, {
        x, z, gy: G, capY: G + 2.56 * s, flameY: G + 2.08 * s, phase: phase(x, z),
      });
    } else if (name === "stall") {
      put(a.stalls, {
        x, z, gy: G + 1.34 * s, facing: deg, awningY: G + 2.6 * s, phase: phase(z, x),
      });
    } else if (name === "chalet") {
      put(a.chalets, {
        x, z, gy: G, doorZ: z + 1.97 * s, roofY: G + 4.58 * s,
        chimneyX: x - 1.3 * s, chimneyY: G + 5.13 * s,
        chimneyZ: z - 0.7 * s,
      });
    } else if (name === "snowman") {
      put(a.snowmen, { x, z, gy: G, h: 2.42 * s, headY: G + 1.79 * s });
    } else if (name === "station") {
      const [signX, signZ] = place(x, z, 0, STATION.signZ * s, deg);
      const [berthX, berthZ] = place(x, z, 0, STATION.berthZ * s, deg);
      put(a.station, {
        x, z, gy: G,
        deckY: G + STATION.deckY * s,
        canopyY: G + STATION.canopyY * s,
        signX, signY: G + STATION.signY * s, signZ,
        berthX, berthZ, facing: deg,
      });
    }
  }
}
