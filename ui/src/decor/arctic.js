// Sunlit glacier outpost diorama (epic #248, N1 #254). Scenery only: builds
// the whole ARCTIC arena world into instanced batches (structure / glow /
// ice / water) and writes the generation-aware anchors N2 (cable-car, fjord
// wildlife) and N3 (sandbox kit) consume from ctx.arcticAnchors.
import {
  ARCTIC_PAL as P, PROPS, CHIMNEY, BOARD, COVE, CABLE, DOME, TERRACE,
  PLAN, CONIFERS, FAR_CONIFERS, PEAKS, FAR_PEAKS, ARCHES, FLOES, PENGUINS, DRIFTS, ICE_CHUNKS,
} from "./arctic-tables.js";
import { EXPEDITION_PROPS } from "./arctic-expedition-tables.js";
import { expeditionBoxes, EXPEDITION_COUNTS } from "./arctic-expedition.js";

const G = 0;                    // playfield surface y
const APRON_STEP = 5, APRON_REACH = 30;
const FAR_PLAIN = { step: 16, size: 16.4 };
const WORLD_REACH = 136;
const COVE_Y = 0.04;            // water surface
const RIM_Y = 0.3;              // snow bank rim top
const FLOE_Y = 0.25;            // floe snow-cap top
const CABLE_OFF = 0.28;         // haul / return cable lane offset

/** Snow collar slabs closing the moat between the wall ring and apron slabs. */
export const SNOW_COLLAR = [
  [0, 10.6, 24.0, 3.2, P.SNOW_D], [0, -10.6, 24.0, 3.2, P.SNOW_D],
  [12.1, 0, 0.2, 24.4, P.SNOW_D], [-12.1, 0, 0.2, 24.4, P.SNOW_D],
];

export const arcticDiorama = { meshes: [], batches: [], instances: 0, built: false };

/** Deterministic per-cell hash: same world, same numbers, every run. */
function hash2(x, z) {
  return ((x * 73856093) ^ (z * 19349663)) >>> 0;
}

/** @param {number} x @param {number} z @param {number} half @returns {boolean} */
function apronOverlapsBoard(x, z, half) {
  return Math.abs(x) - half <= BOARD.x && Math.abs(z) - half <= BOARD.z;
}

/**
 * Ground plane as {x, z, size} rectangles before they become boxes. Near
 * apron around the board, then one continuous coarse far plain.
 * @returns {{x:number,z:number,size:number}[]}
 */
export function groundSlabs() {
  /** @type {{x:number,z:number,size:number}[]} */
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

// Composed placements, counted for the frozen art contract.
const COUNTS = (() => {
  /** @type {Record<string, number>} */
  const c = {};
  const add = (n) => { c[n] = (c[n] || 0) + 1; };
  for (const [n] of PLAN) add(n);
  for (const [n] of CONIFERS) add(n);
  for (let i = 0; i < FAR_CONIFERS.length; i++) add("coniferFar");
  for (const [n] of DRIFTS) add(n);
  for (const [n] of ICE_CHUNKS) add(n);
  for (const [n] of PENGUINS) add(n);
  add("liftStation"); add("topStation"); add("pylon"); add("gondola"); add("gondola");
  add("observatory");
  for (let i = 0; i < ARCHES.length; i++) add("arch");
  for (let i = 0; i < PEAKS.length; i++) add("peak");
  for (let i = 0; i < FAR_PEAKS.length; i++) add("farPeak");
  return Object.freeze(c);
})();

/** Point along a cable span at t with a horizontal lane offset. */
function cablePoint(a, b, t, off) {
  const yaw = Math.atan2(b.x - a.x, b.z - a.z);
  const px = Math.cos(yaw), pz = -Math.sin(yaw);
  return {
    x: a.x + (b.x - a.x) * t + px * off,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t + pz * off,
    yaw,
  };
}

/** Rotate a template-local point by yaw and translate: mirrors emit(). */
function worldPoint(lx, lz, px, pz, ry, s) {
  const rx = lx * s, rz = lz * s;
  const cos = Math.cos(ry), sin = Math.sin(ry);
  return { x: px + rx * cos + rz * sin, z: pz - rx * sin + rz * cos };
}

function writeAnchors(ctx) {
  const a = ctx.arcticAnchors;
  if (!a) return;
  const put = (list, rec) => {
    if (list.n < list.length) Object.assign(list[list.n++], rec);
  };
  const phase = (x, z) => (x * 0.7 + z * 1.3) % 6.28319;

  put(a.cableUpper, { id: "cable-upper", x: CABLE.upper.x, y: CABLE.upper.y, z: CABLE.upper.z });
  put(a.cableLower, { id: "cable-lower", x: CABLE.lower.x, y: CABLE.lower.y, z: CABLE.lower.z });
  put(a.pylons, {
    id: "cable-pylon-0", x: CABLE.pylon.x, y: CABLE.pylon.y, z: CABLE.pylon.z,
    baseY: CABLE.pylonBaseY, h: CABLE.pylon.y - CABLE.pylonBaseY,
  });
  put(a.dome, {
    id: "observatory-dome", x: DOME.x, y: DOME.baseY, z: DOME.z,
    pivotY: DOME.pivotY, radius: DOME.radius,
  });

  for (let i = 0; i < FLOES.length; i++) {
    const [u, v, w, d] = FLOES[i];
    put(a.floes, {
      id: `floe-${i}`, x: COVE.x + u * COVE.rx, y: FLOE_Y, z: COVE.z + v * COVE.rz,
      r: Math.max(w, d) / 2,
    });
  }

  // Gondolas sit on the two cable spans; anchors carry the cabin body centre.
  const g1 = cablePoint(CABLE.upper, CABLE.pylon, 0.42, CABLE_OFF);
  const g2 = cablePoint(CABLE.pylon, CABLE.lower, 0.55, -CABLE_OFF);
  put(a.cabins, {
    id: "cabin-0", x: g1.x, y: g1.y - 1.15, z: g1.z, w: 0.9, d: 0.74,
    facing: (g1.yaw * 180) / Math.PI, cableY: g1.y,
  });
  put(a.cabins, {
    id: "cabin-1", x: g2.x, y: g2.y - 1.15, z: g2.z, w: 0.9, d: 0.74,
    facing: ((g2.yaw + Math.PI) * 180) / Math.PI, cableY: g2.y,
  });

  let chimneyIdx = 0;
  for (const [name, x, z, deg, s] of PLAN) {
    const spec = CHIMNEY[name];
    if (!spec) continue;
    const w = worldPoint(spec[0], spec[2], x, z, (deg * Math.PI) / 180, s);
    put(a.chimneys, {
      id: `chimney-${chimneyIdx++}`, x: w.x, y: spec[1] * s, z: w.z, topY: spec[1] * s,
    });
  }

  for (const [name, x, z, deg, s] of PLAN) {
    if (name !== "radioMast") continue;
    const w = worldPoint(0, 0, x, z, (deg * Math.PI) / 180, 1);
    put(a.beacon, { id: "beacon", x: w.x, y: 6.7 * s, z: w.z, tipY: 7.02 * s, phase: phase(w.x, w.z) });
  }

  for (let i = 0; i < PENGUINS.length; i++) {
    const [name, x, z, , s, baseY] = PENGUINS[i];
    put(a.wildlife, {
      id: `wildlife-${i}`, x, y: baseY, z, kind: s < 0.8 ? "penguin-chick" : "penguin",
    });
  }
}

/** Deep-freeze helper for the exported art contract. */
function deepFreeze(o) {
  for (const v of Object.values(o)) if (v && typeof v === "object") deepFreeze(v);
  return Object.freeze(o);
}

export const ARCTIC_ART = deepFreeze({
  ground: G,
  board: { x: BOARD.x, z: BOARD.z },
  cable: {
    upper: { ...CABLE.upper }, pylon: { ...CABLE.pylon }, lower: { ...CABLE.lower },
    spanYaw: CABLE.spanYaw, laneOffset: CABLE_OFF,
  },
  observatory: { x: DOME.x, z: DOME.z, baseY: DOME.baseY, pivotY: DOME.pivotY, radius: DOME.radius },
  cove: { x: COVE.x, z: COVE.z, rx: COVE.rx, rz: COVE.rz, waterY: COVE_Y },
  beacon: { x: 20.2, z: -5.2 },
  props: Object.freeze(Object.keys(PROPS).concat(Object.keys(EXPEDITION_PROPS)).sort()),
  counts: Object.freeze(Object.entries(EXPEDITION_COUNTS).reduce(
    (c, [k, v]) => { c[k] = (c[k] || 0) + v; return c; },
    /** @type {Record<string, number>} */ ({ ...COUNTS }),
  )),
});

export function build(ctx) {
  const { THREE, box, dummy, decorGroup, decorMats, tmpColor } = ctx;

  // Rebuild-safe: drop the previous diorama before laying the new one down.
  for (const m of arcticDiorama.meshes) m.dispose();
  arcticDiorama.meshes.length = 0;
  arcticDiorama.batches.length = 0;

  /** @type {{x:number,y:number,z:number,sx:number,sy:number,sz:number,c:string,ry:number}[]} */
  const std = [];
  /** @type {typeof std} */
  const glow = [];
  /** @type {typeof std} */
  const ice = [];
  /** @type {typeof std} */
  const water = [];

  const push = (list, x, y, z, sx, sy, sz, c, ry = 0) => {
    list.push({ x, y, z, sx, sy, sz, c, ry });
  };
  /** Emit a template box through a (yaw, scale, baseY) transform. */
  const emitBox = (rel, px, pz, ry, s, baseY) => {
    const rx = rel.x * s, rz = rel.z * s;
    const cos = Math.cos(ry), sin = Math.sin(ry);
    const out = {
      x: px + rx * cos + rz * sin,
      y: baseY + rel.y * s,
      z: pz - rx * sin + rz * cos,
      sx: rel.sx * s, sy: rel.sy * s, sz: rel.sz * s,
      c: rel.c, ry,
    };
    if (rel.k === "g") glow.push(out);
    else if (rel.k === "i") ice.push(out);
    else if (rel.k === "w") water.push(out);
    else std.push(out);
  };
  const emitTemplate = (name, px, pz, ry, s = 1, baseY = 0) => {
    const tmpl = PROPS[name];
    if (!tmpl) throw new Error("arctic: unknown prop '" + name + "'");
    for (const rel of tmpl) emitBox(rel, px, pz, ry, s, baseY);
  };

  // ---- Ground: snow apron, far plain, bowl berms -------------------------
  for (const slab of groundSlabs()) {
    const h = hash2(slab.x, slab.z);
    if (slab.size === FAR_PLAIN.size) {
      const farCols = ["#dfecf6", "#e8f1f9", "#f1f7fc", "#e3eef7"];
      push(std, slab.x, G - 1.15, slab.z, slab.size, 1.0, slab.size, farCols[h % farCols.length]);
      if (h % 4 === 0) {
        push(std, slab.x + ((h % 9) - 4) * 0.9, G - 0.15, slab.z + ((h % 13) - 6) * 0.7,
          slab.size * 0.44, 0.15, slab.size * 0.38, P.SNOW_L);
      }
    } else {
      const nearCols = ["#e6f0f9", "#dceaf5", "#f7fafd", "#e2eef8"];
      push(std, slab.x, G - 1.2, slab.z, slab.size, 1.2, slab.size, nearCols[h % nearCols.length]);
      if (h % 5 === 0) {
        push(std, slab.x + ((h % 7) - 3) * 0.2, G, slab.z + ((h % 11) - 5) * 0.16,
          slab.size * 0.56, 0.1, slab.size * 0.48, P.SNOW_L);
      }
    }
  }
  /** @type {[number, number, number, number, number, string][]} */
  const berms = [
    [-28.6, 0, 5.2, 1.0, 44, P.SNOW_D], [-31.0, 0.5, 4.4, 1.3, 44, P.SNOW],
    [28.6, 1, 5.2, 1.0, 40, P.SNOW_D], [31.0, 1.5, 4.4, 1.3, 40, P.SNOW],
    [0, 21.6, 46, 0.95, 5.0, P.SNOW_D], [0, 24.2, 46, 1.6, 4.2, P.SNOW],
  ];
  for (const [bx, bz, sw, sh, sd, bc] of berms) push(std, bx, 0, bz, sw, sh, sd, bc);

  // snow collar filling the moat between the wall ring and the apron slabs
  for (const [cx, cz, cw, cd, cc] of SNOW_COLLAR) push(std, cx, G - 1.2, cz, cw, 1.2, cd, cc);

  // ---- Fjord cove: water, frozen shore rim, floes, penguins -------------
  for (let gx = -6; gx <= 6; gx++) {
    for (let gz = -5; gz <= 5; gz++) {
      const x = COVE.x + gx * 1.55, z = COVE.z + gz * 1.55;
      const r = ((x - COVE.x) / COVE.rx) ** 2 + ((z - COVE.z) / COVE.rz) ** 2;
      if (r > 1.04) continue;
      const h = hash2(gx * 31 + 7, gz * 17 + 3);
      if (r > 0.9) {
        push(ice, x, 0.02, z, 1.62, 0.12, 1.62, P.ICE_L);
      } else {
        const wc = r < 0.5 ? "#0e7490" : r < 0.8 ? "#0b87ad" : "#1395bd";
        push(water, x, COVE_Y - 0.16, z, 1.62, 0.16, 1.62, wc);
        if (h % 3 === 0) push(water, x + 0.24, COVE_Y + 0.01, z, 0.84, 0.04, 0.14, P.WATER_S);
      }
    }
  }
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const x = COVE.x + Math.cos(a) * COVE.rx * COVE.rim;
    const z = COVE.z + Math.sin(a) * COVE.rz * COVE.rim;
    const h = hash2(i * 13 + 5, i * 7 + 2);
    const rc = [P.SNOW, P.SNOW_L, P.SNOW_D][h % 3];
    push(std, x, 0, z, 1.8, RIM_Y, 1.8, rc);
  }
  for (let i = 0; i < FLOES.length; i++) {
    const [u, v, w, d, yaw] = FLOES[i];
    const x = COVE.x + u * COVE.rx, z = COVE.z + v * COVE.rz;
    push(ice, x, COVE_Y - 0.14, z, w * 0.92, 0.2, d * 0.92, P.ICE_M, yaw);
    push(ice, x, COVE_Y, z, w, 0.16, d, P.ICE_L, yaw);
    push(std, x, 0.14, z, w * 0.76, 0.11, d * 0.76, P.SNOW_L, yaw);
  }
  for (const [name, x, z, deg, s, baseY] of PENGUINS) {
    emitTemplate(name, x, z, (deg * Math.PI) / 180, s, baseY);
  }

  // ---- Glacier ridge peaks -----------------------------------------------
  // Four-tier ice massif with a per-peak yaw: broad blue base, tapering
  // shoulder, steep snow-white summit cap and a small bright tip, plus a
  // snow ledge and crevices on the camera face. The steep upper taper keeps
  // the skyline reading as a mountain from the high diorama camera.
  const buildPeak = (px, pz, pw, ph) => {
    const h = hash2(px, pz);
    const jx = ((h % 5) - 2) * 0.06 * pw, jz = ((h % 7) - 3) * 0.04 * pw;
    const yaw = ((h % 9) - 4) * 0.028;
    let y = 0;
    /** @type {[number, number, number, string, number][]} */
    const stack = [
      [pw, ph * 0.38, pw * 0.94, P.ICE_D, 0],
      [pw * 0.6, ph * 0.28, pw * 0.55, P.ICE_M, 0.04],
      [pw * 0.32, ph * 0.22, pw * 0.28, P.SNOW, -0.02],
      [pw * 0.13, ph * 0.12, pw * 0.115, P.SNOW_L, 0.01],
    ];
    for (let ti = 0; ti < stack.length; ti++) {
      const [tw, th, td, tc, side] = stack[ti];
      push(std, px + jx + side * pw, y, pz + jz, tw, th, td, tc, yaw);
      y += th;
    }
    // snow ledge on the mid slope, teal crevices on the camera face, skirt
    push(std, px + jx - pw * 0.14, ph * 0.6, pz + pw * 0.27, pw * 0.3, 0.22, pw * 0.16, P.SNOW, yaw);
    for (let ci = 0; ci < 3; ci++) {
      const cx = px + (ci - 1) * pw * 0.24 + ((h >> (ci + 1)) % 5) * 0.14 - 0.28;
      push(std, cx, 0.1, pz + pw * 0.44, 0.26, ph * (0.3 - ci * 0.05), 0.18, ci % 2 ? P.CREV : P.CREV_D);
    }
    push(std, px + jx, 0, pz + pw * 0.43, pw * 0.94, 0.34, 0.55, P.SNOW);
    push(ice, px + jx - pw * 0.22, 0.4, pz + pw * 0.3, pw * 0.2, ph * 0.36, 0.2, P.ICE_L);
  };
  for (const [px, pz, pw, ph] of PEAKS) buildPeak(px, pz, pw, ph);
  for (const [px, pz, pw, ph] of FAR_PEAKS) buildPeak(px, pz, pw, ph);

  // ---- Prism-ice arches --------------------------------------------------
  const buildArch = (a) => {
    const pw = a.h * 0.24, half = a.span / 2;
    for (const sgn of [-1, 1]) {
      const bx = a.x + sgn * (half - pw / 2);
      push(ice, bx, 0, a.z, pw, a.h * 0.42, a.d, P.ICE_M);
      push(ice, bx - sgn * pw * 0.1, a.h * 0.42, a.z, pw * 0.78, a.h * 0.3, a.d * 0.78, P.ICE_L);
      push(ice, bx - sgn * pw * 0.2, a.h * 0.72, a.z, pw * 0.54, a.h * 0.28, a.d * 0.56, P.ICE);
      push(ice, bx - sgn * pw * 0.4, 0, a.z + a.d * 0.28, 0.12, a.h * 0.6, 0.34, P.ICE_D);
      push(std, bx + sgn * pw * 0.36, 0, a.z - a.d * 0.3, pw * 0.28, a.h * 0.46, 0.16, sgn > 0 ? P.CREV : P.CREV_D);
      push(ice, bx, a.h * 0.86, a.z + a.d * 0.1, pw * 0.36, a.h * 0.1, a.d * 0.36, P.ICE_L);
      push(std, bx, 0, a.z + a.d * 0.32, pw * 1.25, 0.22, 0.62, P.SNOW_L);
    }
    const segs = 4;
    for (let i = 0; i < segs; i++) {
      const f = (i + 0.5) / segs;
      const mid = Math.abs(f - 0.5) * 2;
      const bx = a.x - half + f * a.span;
      const segW = a.span / segs + 0.12;
      const under = a.h * (0.62 + 0.1 * (1 - mid));
      push(ice, bx, under, a.z, segW, a.h - under, a.d * 0.82, mid > 0.5 ? P.ICE_L : P.ICE);
      push(ice, bx, a.h - 0.02, a.z + a.d * 0.2, segW * 0.8, 0.16, a.d * 0.4, P.ICE_L);
      push(std, bx, a.h + 0.1, a.z, segW * 0.86, 0.12, a.d * 0.7, P.SNOW_L);
      if (mid < 0.6) push(std, bx, under - 0.02, a.z + a.d * 0.3, segW * 0.7, 0.14, 0.12, P.CREV);
    }
    push(glow, a.x - half * 0.22, a.h * 0.98, a.z + a.d * 0.34, 0.14, 0.14, 0.14, P.ICE_L);
    push(glow, a.x + half * 0.16, a.h * 0.84, a.z + a.d * 0.32, 0.11, 0.11, 0.11, P.ICE_L);
  };
  for (const a of ARCHES) buildArch(a);

  // ---- Observatory ridge terrace + dome ---------------------------------
  push(std, TERRACE.x, 0, TERRACE.z, 13.2, 2.0, 6.8, P.ICE_D);
  push(std, TERRACE.x, 2.0, TERRACE.z, 11.0, 0.9, 5.8, P.ICE_M);
  push(std, TERRACE.x, 2.9, TERRACE.z, 9.6, 0.5, 5.0, P.ICE_L);
  push(std, TERRACE.x, 3.4, TERRACE.z, 9.6, 0.08, 5.0, P.SNOW_L);
  for (let ci = 0; ci < 3; ci++) {
    push(std, TERRACE.x - 3.6 + ci * 3.6, 0.1, TERRACE.z + 3.4, 0.32, 1.7 - ci * 0.25, 0.16, ci % 2 ? P.CREV_D : P.CREV);
  }
  const o = DOME, b = DOME.baseY;
  push(std, o.x, b, o.z, 4.6, 0.4, 4.6, P.STONE_D);
  push(std, o.x, b + 0.4, o.z, 3.8, 1.1, 3.8, P.STONE);
  // stone pilasters + warm lit slits on the four faces
  push(std, o.x, b + 0.4, o.z + 1.94, 0.5, 1.1, 0.12, P.STONE_L);
  push(std, o.x, b + 0.4, o.z - 1.94, 0.5, 1.1, 0.12, P.STONE);
  push(std, o.x + 1.94, b + 0.4, o.z, 0.12, 1.1, 0.5, P.STONE_L);
  push(std, o.x - 1.94, b + 0.4, o.z, 0.12, 1.1, 0.5, P.STONE);
  push(glow, o.x - 0.9, b + 0.75, o.z + 1.92, 0.34, 0.5, 0.05, P.AMBER);
  push(glow, o.x + 0.9, b + 0.75, o.z + 1.92, 0.34, 0.5, 0.05, P.AMBER);
  push(glow, o.x + 1.92, b + 0.75, o.z, 0.05, 0.5, 0.34, P.AMBER);
  push(glow, o.x - 1.92, b + 0.75, o.z, 0.05, 0.5, 0.34, P.AMBER);
  // door + amber transom
  push(std, o.x, b + 0.4, o.z + 1.93, 0.8, 1.0, 0.08, P.TIMBER_D);
  push(glow, o.x, b + 1.19, o.z + 1.95, 0.56, 0.14, 0.05, P.AMBER_L);
  // brass band + pale dome tiers
  push(std, o.x, b + 1.5, o.z, 4.0, 0.22, 4.0, P.BRASS);
  push(std, o.x, b + 1.54, o.z + 2.01, 2.4, 0.08, 0.06, P.BRASS_L);
  push(std, o.x, b + 1.72, o.z, 3.6, 0.46, 3.6, P.STONE_L);
  /** @type {[number, number, string][]} */
  const domeTiers = [
    [3.3, 0.62, P.ICE_L], [2.75, 0.58, P.SNOW], [2.15, 0.52, P.ICE_L],
    [1.55, 0.46, P.SNOW], [0.95, 0.4, P.ICE_L], [0.45, 0.3, P.SNOW],
  ];
  let dy = b + 2.18;
  let dTop = dy;
  for (const [tw, th, tc] of domeTiers) {
    push(std, o.x, dy, o.z, tw, th, tw, tc);
    dTop = dy + th;
    dy += th;
  }
  push(std, o.x, b + 2.78, o.z, 2.84, 0.12, 2.84, P.BRASS_L);
  // dome aperture, telescope, finial + weather vane
  push(std, o.x, b + 3.0, o.z + 1.18, 0.62, 0.42, 0.08, P.STONE_D);
  push(glow, o.x, b + 3.06, o.z + 1.22, 0.44, 0.3, 0.06, P.AMBER_L);
  push(std, o.x - 0.75, b + 3.12, o.z + 0.4, 1.15, 0.26, 0.26, P.BRASS);
  push(glow, o.x - 1.36, b + 3.15, o.z + 0.4, 0.06, 0.18, 0.18, P.AMBER_L);
  push(std, o.x, dTop, o.z, 0.12, 0.8, 0.12, P.BRASS);
  push(std, o.x, dTop + 0.62, o.z, 0.9, 0.1, 0.08, P.BRASS_L);
  push(std, o.x, dTop + 0.8, o.z, 0.22, 0.22, 0.22, P.BRASS_L);
  push(glow, o.x, dTop + 0.86, o.z + 0.13, 0.1, 0.1, 0.1, P.AMBER_L);
  // brass forecourt railing along the snow lip, left of the top station
  const railX0 = TERRACE.x - 4.62, railX1 = TERRACE.x - 0.45;
  for (let ri = 0; ri < 4; ri++) {
    push(std, railX0 + ((railX1 - railX0) * ri) / 3, 3.48, TERRACE.z + 2.42, 0.08, 0.55, 0.08, P.BRASS);
  }
  push(std, (railX0 + railX1) / 2, 3.98, TERRACE.z + 2.42, railX1 - railX0, 0.07, 0.07, P.BRASS);
  for (let ri = 0; ri < 5; ri++) {
    push(std, railX0, 3.48, TERRACE.z - 2.42 + (4.84 * ri) / 4, 0.08, 0.55, 0.08, P.BRASS);
  }
  push(std, railX0, 3.98, TERRACE.z, 0.07, 0.07, 4.84, P.BRASS);
  // two warm terrace lamps flanking the top station
  for (const lx of [TERRACE.x - 0.02, TERRACE.x + 4.68]) {
    push(std, lx, 3.48, TERRACE.z + 2.25, 0.08, 1.0, 0.08, P.COPPER);
    push(glow, lx, 4.44, TERRACE.z + 2.25, 0.18, 0.18, 0.18, P.AMBER_L);
    push(std, lx, 4.62, TERRACE.z + 2.25, 0.24, 0.06, 0.24, P.COPPER);
  }

  // ---- Cableway: terminals, cable spans, gondolas ------------------------
  const us = CABLE.upperStation, ls = CABLE.lowerStation;
  emitTemplate("topStation", us.x, us.z, us.yaw, 1, us.baseY);
  push(std, CABLE.pylon.x, 0, CABLE.pylon.z, 3.2, 0.55, 3.2, P.ICE_M);
  push(std, CABLE.pylon.x, 0.55, CABLE.pylon.z, 2.4, CABLE.pylonBaseY - 0.55, 2.4, P.ICE_L);
  emitTemplate("pylon", CABLE.pylon.x, CABLE.pylon.z, CABLE.spanYaw, 1, CABLE.pylonBaseY);
  emitTemplate("liftStation", ls.x, ls.z, ls.yaw, 1, ls.baseY);

  const cableSpan = (a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const yaw = Math.atan2(dx, dz);
    const px = Math.cos(yaw), pz = -Math.sin(yaw);
    const n = Math.max(2, Math.ceil(Math.hypot(dx, dz) / 0.46));
    for (const off of [-CABLE_OFF, CABLE_OFF]) {
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n;
        push(std, a.x + dx * t + px * off, a.y + dy * t - 0.035, a.z + dz * t + pz * off,
          0.07, 0.07, 0.52, P.STEEL_D, yaw);
      }
    }
  };
  cableSpan(CABLE.upper, CABLE.pylon);
  cableSpan(CABLE.pylon, CABLE.lower);
  const g1 = cablePoint(CABLE.upper, CABLE.pylon, 0.42, CABLE_OFF);
  const g2 = cablePoint(CABLE.pylon, CABLE.lower, 0.55, -CABLE_OFF);
  emitTemplate("gondola", g1.x, g1.z, g1.yaw, 1, g1.y);
  emitTemplate("gondola", g2.x, g2.z, g2.yaw + Math.PI, 1, g2.y);
  // small sheave wheels at the terminal eyes
  push(std, CABLE.upper.x, CABLE.upper.y - 0.12, CABLE.upper.z, 0.56, 0.22, 0.28, P.STEEL, CABLE.spanYaw);
  push(std, CABLE.lower.x, CABLE.lower.y - 0.12, CABLE.lower.z, 0.56, 0.22, 0.28, P.STEEL, CABLE.spanYaw);

  // ---- Ground props, conifers, drifts, ice chunks -----------------------
  for (const [name, x, z, deg, s] of PLAN) {
    emitTemplate(name, x, z, (deg * Math.PI) / 180, s, 0);
  }
  for (const [name, x, z, deg, s] of CONIFERS) {
    emitTemplate(name, x, z, (deg * Math.PI) / 180, s, 0);
  }
  for (const [x, z, deg, s] of FAR_CONIFERS) {
    emitTemplate("coniferFar", x, z, (deg * Math.PI) / 180, s, 0);
  }
  for (const [name, x, z, deg, s] of DRIFTS) {
    emitTemplate(name, x, z, (deg * Math.PI) / 180, s, 0);
  }
  for (const [name, x, z, deg, s] of ICE_CHUNKS) {
    emitTemplate(name, x, z, (deg * Math.PI) / 180, s, 0);
  }

  // ---- Expedition layer: ship, lighthouse, radar, rig, airstrip, camp ----
  for (const b of expeditionBoxes()) {
    const list = b.list === "glow" ? glow : b.list === "ice" ? ice : b.list === "water" ? water : std;
    list.push({ x: b.x, y: b.y, z: b.z, sx: b.sx, sy: b.sy, sz: b.sz, c: b.c, ry: b.ry });
  }

  // ---- Instanced batches -------------------------------------------------
  const addBatch = (list, name, material) => {
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(box, material, list.length);
    mesh.frustumCulled = false;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      dummy.position.set(m.x, m.y + m.sy / 2, m.z);
      dummy.rotation.set(0, m.ry, 0);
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
    arcticDiorama.meshes.push(mesh);
    arcticDiorama.batches.push(name);
  };
  addBatch(std, "arctic-structure",
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82, metalness: 0.04, fog: false }));
  addBatch(glow, "arctic-glow",
    new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, toneMapped: false }));
  addBatch(ice, "arctic-ice",
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.14, metalness: 0.1, fog: false }));
  addBatch(water, "arctic-water",
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.2, metalness: 0.24, fog: false }));

  arcticDiorama.instances = std.length + glow.length + ice.length + water.length;
  arcticDiorama.built = true;
  writeAnchors(ctx);
}
