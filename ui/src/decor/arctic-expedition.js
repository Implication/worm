// Sunlit glacier outpost diorama (epic #248, N1 expansion): the expedition
// layer — icebreaker, lighthouse, radar dish, drill derrick, ski-plane,
// weather balloon, wildlife colonies, camp, glacier wall and far seracs.
// Pure geometry: returns tagged boxes; arctic.js owns batches and counters.
import { ARCTIC_PAL as P, PROPS } from "./arctic-tables.js";
import {
  EXPEDITION_PROPS, EXPEDITION_PLAN, EXPEDITION_EXTRA_CONIFERS,
  SHIP, LIGHTHOUSE, RADAR, DRILL, PLANE, BALLOON,
  POLYNYA, SEAL_PAN, ROOKERY, CAMP_FIRE, SPIRES, GLACIER_WALL,
} from "./arctic-expedition-tables.js";

/** Deterministic per-position hash for jitter, matching arctic.js style. */
function hash2(x, z) {
  return (((Math.round(x * 10) + 4099) * 73856093) ^ ((Math.round(z * 10) + 4099) * 19349663)) >>> 0;
}

/** Frozen count of expedition-era placements, merged into ARCTIC_ART.counts. */
export const EXPEDITION_COUNTS = (() => {
  /** @type {Record<string, number>} */
  const c = {};
  const add = (n) => { c[n] = (c[n] || 0) + 1; };
  for (const [n] of EXPEDITION_PLAN) add(n);
  for (let i = 0; i < EXPEDITION_EXTRA_CONIFERS.length; i++) add("coniferFar");
  add("ship"); add("lighthouse"); add("radarStation"); add("drillRig"); add("skiPlane");
  add("weatherBalloon"); add("polynya"); add("sealPan"); add("rookery"); add("campfire");
  add("crystalGarden");
  for (let i = 0; i < SPIRES.length; i++) add("seracSpire");
  for (let i = 0; i < GLACIER_WALL.length; i++) add("glacierWall");
  return Object.freeze(c);
})();

/**
 * Build every expedition box. Each entry: {owner, list, x, y, z, sx, sy, sz, c, ry}
 * where y is the box BOTTOM and list is std | glow | ice | water.
 */
export function expeditionBoxes() {
  /** @type {{owner:string,list:string,x:number,y:number,z:number,sx:number,sy:number,sz:number,c:string,ry:number}[]} */
  const out = [];
  const emit = (owner, list, x, y, z, sx, sy, sz, c, ry = 0) => {
    out.push({ owner, list, x, y, z, sx, sy, sz, c, ry });
  };
  const tmplOf = (name) => {
    const t = PROPS[name] || EXPEDITION_PROPS[name];
    if (!t) throw new Error("arctic expedition: unknown prop '" + name + "'");
    return t;
  };
  const emitTemplate = (owner, tmpl, px, pz, ry, s, baseY) => {
    const cos = Math.cos(ry), sin = Math.sin(ry);
    for (const rel of tmpl) {
      const rx = rel.x * s, rz = rel.z * s;
      const list = rel.k === "g" ? "glow" : rel.k === "i" ? "ice" : rel.k === "w" ? "water" : "std";
      emit(owner, list, px + rx * cos + rz * sin, baseY + rel.y * s, pz - rx * sin + rz * cos,
        rel.sx * s, rel.sy * s, rel.sz * s, rel.c, ry);
    }
  };
  /** Local-frame helper for authored landmark builders. */
  const frame = (owner, ox, oz, yaw) => {
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    const wx = (lx, lz) => ox + lx * cos + lz * sin;
    const wz = (lx, lz) => oz - lx * sin + lz * cos;
    const box = (list, lx, ly, lz, sx, sy, sz, c) =>
      emit(owner, list, wx(lx, lz), ly, wz(lx, lz), sx, sy, sz, c, yaw);
    return {
      b: (lx, ly, lz, sx, sy, sz, c) => box("std", lx, ly, lz, sx, sy, sz, c),
      g: (lx, ly, lz, sx, sy, sz, c) => box("glow", lx, ly, lz, sx, sy, sz, c),
      i: (lx, ly, lz, sx, sy, sz, c) => box("ice", lx, ly, lz, sx, sy, sz, c),
      w: (lx, ly, lz, sx, sy, sz, c) => box("water", lx, ly, lz, sx, sy, sz, c),
      prop: (name, lx, lz, ly, ryLocal, s) =>
        emitTemplate(owner, tmplOf(name), wx(lx, lz), wz(lx, lz), yaw + ryLocal, s, ly),
    };
  };

  // ---- Authored prop placements -----------------------------------------
  for (const [name, x, z, deg, s, baseY] of EXPEDITION_PLAN) {
    emitTemplate(name, tmplOf(name), x, z, (deg * Math.PI) / 180, s, baseY || 0);
  }
  for (const [x, z, deg, s] of EXPEDITION_EXTRA_CONIFERS) {
    emitTemplate("coniferFar", tmplOf("coniferFar"), x, z, (deg * Math.PI) / 180, s, 0);
  }

  // ---- Icebreaker frozen into its channel --------------------------------
  {
    const f = frame("ship", SHIP.x, SHIP.z, SHIP.yaw);
    // Water channel + brash ice
    const wcols = [P.CREV, P.CREV_D, P.WATER_L];
    for (let lz = -13.5; lz <= 12; lz += 1.8) {
      const taperEnd = lz > 8.5 ? (lz - 8.5) / 3.5 : lz < -9.5 ? (-9.5 - lz) / 4 : 0;
      const halfW = 3.6 * (1 - taperEnd * 0.35);
      for (let lx = -3.6; lx <= 3.6; lx += 1.8) {
        if (Math.abs(lx) > halfW) continue;
        const h = hash2(lx, lz + 50);
        f.w(lx, -0.34, lz, 1.86, 0.3, 1.86, wcols[h % 3]);
        // rim ice where the channel ends or edges
        if (Math.abs(lx) + 1.8 > halfW) {
          f.b(lx + (lx > 0 ? 0.55 : -0.55), -0.26, lz, 0.7, 0.26, 1.5, h % 2 ? P.ICE_M : P.ICE_L);
        }
      }
    }
    // Floating floes and chunks pressed against the hull
    const floes = [
      [-3.0, -10.0, 1.0], [2.9, -8.2, 0.8], [-2.7, -5.4, 0.7], [3.1, -3.0, 0.95],
      [2.6, 0.4, 0.75], [-3.0, 2.6, 0.85], [2.8, 5.2, 0.9], [-2.6, 7.2, 0.7], [2.4, 9.0, 0.8],
    ];
    for (const [lx, lz, sz] of floes) {
      f.i(lx, -0.3, lz, sz, 0.24, sz * 0.85, P.ICE_L);
      f.b(lx + 0.1, -0.06, lz + 0.05, sz * 0.8, 0.14, sz * 0.66, P.SNOW_L);
    }
    // Hull: boot stripe, red strake, sheer strake, deck
    f.b(0, 0, 0.9, 5.72, 0.4, 18.6, P.DARK);
    f.b(0, 0.05, 10.55, 4.4, 0.35, 1.1, P.DARK);
    f.b(0, 0.1, 11.35, 2.6, 0.32, 0.8, P.DARK);
    f.b(0, 0.14, 11.9, 1.2, 0.28, 0.45, P.DARK);
    f.b(0, 0.05, -8.9, 4.4, 0.36, 1.2, P.DARK);
    f.b(0, 0.1, -9.75, 2.8, 0.34, 0.8, P.DARK);
    f.b(0, 0.38, 0.9, 5.5, 1.5, 18.4, P.RED);
    f.b(0, 0.38, 10.65, 4.2, 1.5, 1.1, P.RED);
    f.b(0, 0.42, 11.55, 2.4, 1.46, 0.8, P.RED);
    f.b(0, 0.5, 12.2, 1.0, 1.38, 0.5, P.RED_D);
    f.b(0, 0.38, -9.05, 4.2, 1.5, 1.3, P.RED);
    f.b(0, 0.42, -9.8, 2.6, 1.46, 0.7, P.RED_D);
    f.b(0, 1.82, 0.9, 5.56, 0.12, 18.2, P.STEEL_D);
    f.b(0, 1.88, 0.7, 5.2, 0.62, 17.8, P.SNOW_L);
    f.b(0, 1.88, 10.0, 3.9, 0.62, 1.0, P.SNOW_L);
    f.b(0, 1.9, 10.9, 2.1, 0.6, 0.8, P.SNOW_L);
    f.b(0, 1.88, -8.75, 3.9, 0.62, 1.2, P.SNOW_L);
    f.b(0, 2.5, 0.5, 4.9, 0.16, 16.8, P.SNOW_L);
    f.b(0, 2.5, 9.6, 3.4, 0.16, 1.2, P.SNOW);
    f.b(0, 2.52, 10.6, 1.8, 0.14, 0.7, P.SNOW_L);
    f.b(0, 2.5, -8.3, 3.6, 0.16, 0.8, P.SNOW_D);
    f.b(0, 2.66, -4.8, 3.2, 0.06, 3.2, P.TIMBER_L);
    // Portholes along the white strake
    for (const lz of [-6.2, -4.0, -1.8, 0.4, 2.6, 4.8, 7.0, 8.6]) {
      f.g(2.62, 2.05, lz, 0.06, 0.22, 0.22, P.AMBER_L);
      f.g(-2.62, 2.05, lz, 0.06, 0.22, 0.22, P.AMBER_L);
    }
    // Superstructure blocks
    f.b(0, 2.66, 0.4, 4.06, 0.14, 8.46, P.STEEL_D);
    f.b(0, 2.66, 0.4, 4.0, 1.5, 8.4, P.SNOW_L);
    f.b(0, 4.16, 1.25, 3.36, 0.12, 5.46, P.STEEL_D);
    f.b(0, 4.16, 1.25, 3.3, 1.2, 5.4, P.SNOW);
    f.b(0, 5.36, 2.45, 3.9, 0.62, 2.5, P.SNOW_L);
    f.b(0, 5.98, 2.45, 4.0, 0.12, 2.6, P.STEEL_D);
    f.b(0, 6.1, 2.45, 3.7, 0.1, 2.3, P.SNOW);
    // Windows: block 1 sides, block 2 sides, bridge front + wings
    for (const lz of [-2.6, -1.2, 0.2, 1.6, 3.0, 4.0]) {
      f.g(2.02, 2.95, lz, 0.06, 0.42, 0.7, P.AMBER_L);
      f.g(-2.02, 2.95, lz, 0.06, 0.42, 0.7, P.AMBER_L);
    }
    for (const lz of [-0.6, 0.7, 2.0, 3.2]) {
      f.g(1.67, 4.55, lz, 0.06, 0.38, 0.62, P.AMBER_L);
      f.g(-1.67, 4.55, lz, 0.06, 0.38, 0.62, P.AMBER_L);
    }
    for (const lx of [-1.2, 0, 1.2]) {
      f.g(lx, 5.5, 3.71, 0.72, 0.34, 0.06, P.AMBER_L);
    }
    for (const lx of [-1.97, 1.97]) {
      f.g(lx, 5.5, 1.75, 0.06, 0.32, 0.6, P.AMBER_L);
      f.g(lx, 5.5, 2.95, 0.06, 0.32, 0.6, P.AMBER_L);
    }
    // Bridge wings
    f.b(2.75, 5.36, 2.45, 1.05, 0.16, 1.7, P.STEEL_L);
    f.b(-2.75, 5.36, 2.45, 1.05, 0.16, 1.7, P.STEEL_L);
    f.b(3.25, 5.52, 2.45, 0.08, 0.5, 1.7, P.STEEL_D);
    f.b(-3.25, 5.52, 2.45, 0.08, 0.5, 1.7, P.STEEL_D);
    // Funnel
    f.b(0, 4.16, -2.5, 2.0, 0.9, 2.6, P.SNOW_D);
    f.b(0, 5.06, -2.55, 1.45, 2.1, 1.8, P.RED);
    f.b(0, 6.0, -2.55, 1.5, 0.55, 1.86, P.SNOW);
    f.b(0, 7.16, -2.55, 1.3, 0.34, 1.65, P.DARK);
    f.b(0.42, 7.5, -2.55, 0.14, 0.42, 0.14, P.DARK);
    f.b(-0.42, 7.5, -2.55, 0.14, 0.42, 0.14, P.DARK);
    // Masts, radar scanner, rigging wires (stepped)
    f.b(0, 6.2, 2.3, 0.16, 3.1, 0.16, P.STEEL_D);
    f.b(0, 8.0, 2.3, 2.2, 0.12, 0.14, P.STEEL_D);
    f.b(0, 8.3, 2.3, 1.1, 0.26, 0.3, P.STEEL);
    f.g(0, 9.3, 2.3, 0.2, 0.2, 0.2, P.BEACON);
    f.g(-1.05, 8.0, 2.3, 0.12, 0.12, 0.12, P.AMBER_L);
    f.g(1.05, 8.0, 2.3, 0.12, 0.12, 0.12, P.AMBER_L);
    f.b(0, 4.3, -6.3, 0.12, 3.4, 0.12, P.STEEL_D);
    f.b(0, 7.0, -6.3, 1.4, 0.1, 0.12, P.STEEL_D);
    f.g(0, 7.75, -6.3, 0.14, 0.14, 0.14, P.BEACON);
    const wire = (a, b, n) => {
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) / n;
        f.b(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - 0.03,
          a[2] + (b[2] - a[2]) * t, 0.06, 0.06, 0.06, P.STEEL_D);
      }
    };
    wire([0, 9.0, 2.3], [0, 2.72, 11.4], 10);
    wire([0, 9.0, 2.3], [0, 7.3, -2.55], 5);
    wire([0, 7.3, -2.55], [0, 7.6, -6.3], 5);
    // Lifeboats on davits
    for (const sx of [-1, 1]) {
      f.b(sx * 2.95, 3.3, 0.9, 0.68, 0.55, 2.2, P.ORANGE);
      f.b(sx * 2.98, 3.58, 0.9, 0.72, 0.14, 2.26, P.SNOW_L);
      f.b(sx * 2.95, 2.7, 0.9, 0.14, 0.6, 0.14, P.STEEL_D);
      f.b(sx * 2.95, 2.7, -0.05, 0.14, 0.6, 0.14, P.STEEL_D);
      f.b(sx * 2.95, 2.7, 1.85, 0.14, 0.6, 0.14, P.STEEL_D);
    }
    // Aft deck: helipad, crane, cargo, liferafts
    f.b(0, 2.66, -7.2, 4.2, 0.1, 3.9, P.STEEL_D);
    f.b(-0.55, 2.76, -7.2, 0.26, 0.05, 1.8, P.SNOW);
    f.b(0.55, 2.76, -7.2, 0.26, 0.05, 1.8, P.SNOW);
    f.b(0, 2.76, -7.2, 0.82, 0.05, 0.26, P.SNOW);
    for (const [lx, lz] of [[-1.85, -5.4], [-1.85, -9.0], [1.85, -5.4], [1.85, -9.0]]) {
      f.g(lx, 2.76, lz, 0.16, 0.12, 0.16, P.AMBER_L);
    }
    f.b(-1.55, 2.66, -4.2, 0.9, 0.9, 0.9, P.STEEL);
    f.b(-1.55, 3.56, -4.2, 0.7, 1.1, 1.3, P.ORANGE_D);
    f.g(-1.55, 4.0, -3.54, 0.42, 0.3, 0.06, P.AMBER_L);
    for (let k = 0; k < 4; k++) {
      f.b(-1.55, 4.7 + k * 0.22, -3.5 + k * 0.95, 0.28, 0.28, 1.05, P.STEEL);
    }
    f.b(-1.55, 4.5, 0.35, 0.06, 1.2, 0.06, P.STEEL_D);
    f.b(-1.55, 4.0, 0.35, 0.6, 0.55, 0.6, P.TIMBER_L);
    f.b(-1.9, 2.66, 6.2, 0.85, 0.72, 0.85, P.TIMBER_L);
    f.b(-1.1, 2.66, 6.6, 0.8, 0.62, 0.8, P.ORANGE_D);
    f.b(-1.5, 3.38, 6.35, 0.9, 0.14, 0.9, P.SNOW);
    f.b(1.7, 2.66, 7.0, 0.46, 0.62, 0.46, P.STEEL_D);
    f.b(2.2, 2.66, 6.5, 0.46, 0.62, 0.46, P.STEEL_D);
    f.b(2.0, 2.66, 7.7, 0.5, 0.5, 0.7, P.ORANGE);
    f.b(-1.9, 4.16, -0.6, 0.6, 0.5, 1.6, P.ORANGE);
    f.b(1.9, 4.16, -0.6, 0.6, 0.5, 1.6, P.ORANGE);
    // Crew on bridge wing and foredeck
    f.prop("personBlue", 2.75, 2.2, 5.52, Math.PI / 2, 0.88);
    f.prop("personRed", -1.5, 7.5, 2.66, 0.4, 0.85);
  }

  // ---- Lighthouse and keeper's cottage -----------------------------------
  {
    const f = frame("lighthouse", LIGHTHOUSE.x, LIGHTHOUSE.z, LIGHTHOUSE.yaw);
    f.b(0, 0, 0, 3.6, 0.6, 3.6, P.STONE_D);
    f.b(0, 0.6, 0, 3.0, 0.35, 3.0, P.STONE);
    const widths = [2.35, 2.1, 1.85, 1.6, 1.35, 1.12];
    let y = 1.1;
    for (let k = 0; k < 6; k++) {
      f.b(0, y, 0, widths[k], 1.12, widths[k], k % 2 ? P.RED : P.SNOW_L);
      if (k % 2 === 0 && k > 0) {
        const h = widths[k] / 2;
        f.g(0, y + 0.28, h + 0.02, 0.26, 0.46, 0.08, P.AMBER_L);
        f.g(h + 0.02, y + 0.28, 0, 0.08, 0.46, 0.26, P.AMBER_L);
        f.g(-h - 0.02, y + 0.28, 0, 0.08, 0.46, 0.26, P.AMBER_L);
      }
      y += 1.12;
    }
    // base door + lamp
    f.b(0, 1.1, 1.18, 0.66, 1.0, 0.08, P.TIMBER_D);
    f.g(0, 2.14, 1.07, 0.3, 0.2, 0.06, P.AMBER_L);
    // gallery deck + railing
    f.b(0, 7.82, 0, 2.9, 0.2, 2.9, P.STONE_D);
    for (const [px, pz] of [[-1.38, -1.38], [0, -1.38], [1.38, -1.38], [-1.38, 0], [1.38, 0],
      [-1.38, 1.38], [0, 1.38], [1.38, 1.38]]) {
      f.b(px, 8.02, pz, 0.1, 0.66, 0.1, P.STEEL_D);
    }
    f.b(0, 8.58, 1.38, 2.86, 0.08, 0.08, P.STEEL_D);
    f.b(0, 8.58, -1.38, 2.86, 0.08, 0.08, P.STEEL_D);
    f.b(1.38, 8.58, 0, 0.08, 0.08, 2.86, P.STEEL_D);
    f.b(-1.38, 8.58, 0, 0.08, 0.08, 2.86, P.STEEL_D);
    // lantern room + roof
    f.b(0, 8.02, 0, 1.9, 0.3, 1.9, P.STONE_D);
    f.g(0, 8.32, 0.68, 1.28, 0.95, 0.08, P.AMBER_L);
    f.g(0, 8.32, -0.68, 1.28, 0.95, 0.08, P.AMBER_L);
    f.g(0.68, 8.32, 0, 0.08, 0.95, 1.2, P.AMBER_L);
    f.g(-0.68, 8.32, 0, 0.08, 0.95, 1.2, P.AMBER_L);
    for (const [px, pz] of [[-0.68, -0.68], [0.68, -0.68], [-0.68, 0.68], [0.68, 0.68]]) {
      f.b(px, 8.32, pz, 0.14, 0.95, 0.14, P.BRASS);
    }
    f.g(0, 8.42, 0, 0.4, 0.62, 0.4, P.AMBER_L);
    f.b(0, 9.27, 0, 2.0, 0.24, 2.0, P.RED_D);
    f.b(0, 9.51, 0, 1.6, 0.24, 1.6, P.RED);
    f.b(0, 9.75, 0, 1.15, 0.24, 1.15, P.RED_D);
    f.b(0, 9.99, 0, 0.65, 0.26, 0.65, P.RED);
    f.b(0, 10.25, 0, 0.22, 0.22, 0.22, P.BRASS_L);
    f.b(0, 10.47, 0, 0.06, 0.75, 0.06, P.STEEL_D);
    f.g(0, 11.22, 0, 0.14, 0.14, 0.14, P.BEACON);
    // keeper's cottage behind the tower
    f.b(0, 0, -2.9, 3.0, 0.28, 2.3, P.STONE_D);
    f.b(0, 0.28, -2.9, 2.6, 1.75, 1.9, P.TIMBER);
    f.b(0, 2.03, -2.9, 2.9, 0.16, 2.2, P.STEEL_D);
    f.b(0, 2.19, -2.9, 2.5, 0.16, 1.8, P.SNOW);
    f.b(0, 2.35, -2.9, 1.5, 0.14, 1.0, P.SNOW_L);
    f.g(-0.6, 1.05, -1.93, 0.5, 0.5, 0.06, P.AMBER_L);
    f.g(1.31, 1.05, -2.9, 0.06, 0.45, 0.5, P.AMBER_L);
    f.g(-1.31, 1.05, -2.9, 0.06, 0.45, 0.5, P.AMBER_L);
    f.b(0.7, 0.28, -1.93, 0.62, 1.25, 0.08, P.TIMBER_D);
    f.g(0.7, 1.68, -1.9, 0.14, 0.12, 0.1, P.AMBER_L);
    f.b(-0.75, 2.35, -3.3, 0.16, 0.8, 0.16, P.STEEL_D);
    f.b(-0.75, 3.15, -3.3, 0.26, 0.08, 0.26, P.SNOW);
    // woodpile, barrel, flagpole, door step
    f.b(2.0, 0, -2.4, 0.95, 0.35, 0.95, P.TIMBER_D);
    f.b(2.0, 0.35, -2.4, 0.85, 0.3, 0.85, P.TIMBER);
    f.b(2.0, 0.65, -2.4, 0.9, 0.1, 0.9, P.SNOW);
    f.b(0, 0, 1.95, 1.4, 0.2, 0.5, P.STONE_D);
    f.prop("campFlag", -2.3, -1.2, 0, 0, 0.8);
  }

  // ---- Zenith radio-telescope dish station -------------------------------
  {
    const f = frame("radarStation", RADAR.x, RADAR.z, RADAR.yaw);
    f.b(0, 0, 0, 5.2, 0.5, 5.2, P.STONE_D);
    f.b(0, 0.0, 0, 4.2, 0.56, 4.2, P.STONE);
    // pedestal legs + centre column
    for (const [px, pz] of [[-1.7, -1.7], [1.7, -1.7], [-1.7, 1.7], [1.7, 1.7]]) {
      f.b(px, 0.5, pz, 0.24, 2.7, 0.24, P.STEEL);
      f.b(px * 0.79, 3.2, pz * 0.79, 0.2, 2.2, 0.2, P.STEEL);
    }
    f.b(0, 0.5, 0, 0.6, 4.9, 0.6, P.STEEL_D);
    f.b(0, 2.0, 0, 3.5, 0.14, 0.14, P.STEEL_D);
    f.b(0, 2.0, 0, 0.14, 0.14, 3.5, P.STEEL_D);
    f.b(0, 3.6, 0, 2.7, 0.12, 0.12, P.STEEL_D);
    f.b(0, 3.6, 0, 0.12, 0.12, 2.7, P.STEEL_D);
    // concave bowl in concentric square rings
    f.b(0, 5.4, 0, 2.4, 0.26, 2.4, P.STEEL_D);
    f.b(0, 5.66, -1.75, 4.0, 0.32, 0.5, P.ICE_L);
    f.b(0, 5.66, 1.75, 4.0, 0.32, 0.5, P.ICE_L);
    f.b(-1.75, 5.66, 0, 0.5, 0.32, 3.0, P.ICE_L);
    f.b(1.75, 5.66, 0, 0.5, 0.32, 3.0, P.ICE_L);
    f.b(0, 6.05, -2.55, 5.8, 0.34, 0.7, P.SNOW_L);
    f.b(0, 6.05, 2.55, 5.8, 0.34, 0.7, P.SNOW_L);
    f.b(-2.55, 6.05, 0, 0.7, 0.34, 4.4, P.SNOW_L);
    f.b(2.55, 6.05, 0, 0.7, 0.34, 4.4, P.SNOW_L);
    f.b(0, 6.55, -3.6, 8.0, 0.38, 0.8, P.ICE_L);
    f.b(0, 6.55, 3.6, 8.0, 0.38, 0.8, P.ICE_L);
    f.b(-3.6, 6.55, 0, 0.8, 0.38, 6.4, P.ICE_L);
    f.b(3.6, 6.55, 0, 0.8, 0.38, 6.4, P.ICE_L);
    // feed supports + receiver
    for (const [px, pz] of [[-2.2, -2.2], [2.2, -2.2], [-2.2, 2.2], [2.2, 2.2]]) {
      f.b(px, 6.39, pz, 0.14, 1.5, 0.14, P.STEEL_D);
      f.b(px * 0.6, 7.89, pz * 0.6, 0.12, 1.25, 0.12, P.STEEL_D);
    }
    f.b(0, 9.14, 0, 1.15, 0.95, 1.15, P.STEEL_D);
    f.b(0, 9.6, 0, 1.22, 0.14, 1.22, P.STEEL);
    f.b(0, 10.09, 0, 0.4, 0.12, 0.4, P.BRASS);
    f.g(0, 10.21, 0, 0.18, 0.18, 0.18, P.BEACON);
    // service ladder on the front face
    f.b(1.9, 0.5, 2.8, 0.12, 4.9, 0.12, P.STEEL_D);
    f.b(2.5, 0.5, 2.8, 0.12, 4.9, 0.12, P.STEEL_D);
    for (let ry = 0.9; ry < 5.3; ry += 0.62) f.b(2.2, ry, 2.8, 0.7, 0.07, 0.12, P.STEEL_D);
    // equipment hut
    f.b(0, 0, -3.2, 2.8, 0.25, 1.9, P.STONE_D);
    f.b(0, 0.25, -3.2, 2.5, 1.85, 1.65, P.TIMBER);
    f.b(0, 2.1, -3.2, 2.75, 0.16, 1.9, P.STEEL_D);
    f.b(0, 2.26, -3.2, 2.35, 0.14, 1.5, P.SNOW);
    f.g(-0.55, 1.15, -2.37, 0.55, 0.5, 0.06, P.AMBER_L);
    f.g(0.55, 1.15, -2.37, 0.55, 0.5, 0.06, P.AMBER_L);
    f.g(1.27, 1.15, -3.2, 0.06, 0.45, 0.5, P.AMBER_L);
    f.b(1.27, 0.25, -3.6, 0.06, 1.15, 0.55, P.TIMBER_D);
    f.g(1.31, 1.55, -3.5, 0.1, 0.1, 0.14, P.AMBER_L);
    f.b(0.8, 2.4, -3.4, 0.16, 0.85, 0.16, P.STEEL_D);
    f.b(-1.05, 2.4, -2.6, 0.08, 1.5, 0.08, P.STEEL_D);
    f.g(-1.05, 3.9, -2.6, 0.12, 0.12, 0.12, P.BEACON);
  }

  // ---- Ice-core drill derrick --------------------------------------------
  {
    const f = frame("drillRig", DRILL.x, DRILL.z, DRILL.yaw);
    const stages = [[0, 3.0, 1.05], [3.0, 2.6, 0.82], [5.6, 2.0, 0.6], [7.6, 1.7, 0.36]];
    for (const [y0, h, w] of stages) {
      for (const [px, pz] of [[-w, -w], [w, -w], [-w, w], [w, w]]) {
        f.b(px, y0, pz, 0.16, h + 0.15, 0.16, P.STEEL);
      }
      f.b(0, y0 + h - 0.14, w, 2 * w + 0.16, 0.12, 0.12, P.STEEL_D);
      f.b(0, y0 + h - 0.14, -w, 2 * w + 0.16, 0.12, 0.12, P.STEEL_D);
      f.b(w, y0 + h - 0.14, 0, 0.12, 0.12, 2 * w + 0.16, P.STEEL_D);
      f.b(-w, y0 + h - 0.14, 0, 0.12, 0.12, 2 * w + 0.16, P.STEEL_D);
      if (w > 0.5) {
        f.b(0, y0 + h * 0.5, w, 2 * w, 0.1, 0.1, P.STEEL_D);
        f.b(0, y0 + h * 0.5, -w, 2 * w, 0.1, 0.1, P.STEEL_D);
        f.b(w, y0 + h * 0.5, 0, 0.1, 0.1, 2 * w, P.STEEL_D);
        f.b(-w, y0 + h * 0.5, 0, 0.1, 0.1, 2 * w, P.STEEL_D);
      }
    }
    f.b(0, 0.4, 1.08, 1.4, 0.8, 0.08, P.ORANGE);
    f.b(0, 9.3, 0, 1.1, 0.26, 1.1, P.STEEL_D);
    f.b(0, 9.56, 0, 0.5, 0.5, 0.5, P.STEEL);
    f.b(0, 9.7, 0, 0.3, 0.5, 0.14, P.STEEL_L);
    f.b(0.35, 9.85, 0, 0.5, 0.28, 0.05, P.ORANGE);
    f.g(0, 10.06, 0, 0.18, 0.18, 0.18, P.BEACON);
    f.g(0.45, 9.56, 0.45, 0.12, 0.12, 0.12, P.AMBER_L);
    for (let k = 0; k < 11; k++) {
      f.b(0, 2.55 + k * 0.6, 0, 0.06, 0.06, 0.06, P.STEEL_D);
    }
    f.b(0, 0.55, 0, 0.34, 1.85, 0.34, P.STEEL);
    f.b(0, 0, 0, 1.3, 0.55, 1.3, P.STEEL_D);
    f.b(0, 0.55, 0, 0.7, 0.08, 0.7, P.DARK);
    f.b(0.9, 0, 0.5, 0.5, 0.18, 0.7, P.SNOW_D);
    f.b(-0.8, 0, 0.6, 0.6, 0.2, 0.6, P.SNOW_D);
    // winch house
    f.b(2.15, 0, -1.1, 2.0, 0.3, 1.7, P.STEEL_D);
    f.b(2.15, 0.3, -1.1, 1.8, 1.5, 1.4, P.TIMBER);
    f.b(2.15, 1.8, -1.1, 2.05, 0.16, 1.65, P.STEEL_D);
    f.b(2.15, 1.96, -1.1, 1.6, 0.14, 1.2, P.SNOW);
    f.g(1.75, 1.05, -0.38, 0.45, 0.45, 0.06, P.AMBER_L);
    f.g(2.45, 1.05, -0.38, 0.45, 0.45, 0.06, P.AMBER_L);
    f.b(2.75, 0.3, -0.4, 0.5, 1.25, 0.08, P.TIMBER_D);
    f.b(2.7, 1.96, -1.3, 0.14, 0.7, 0.14, P.STEEL_D);
    // core sample racks
    f.b(-2.0, 0, -0.2, 1.0, 0.5, 1.6, P.TIMBER);
    for (const dx of [-0.32, 0, 0.32]) {
      f.b(-2.0 + dx, 0.5, -0.2, 0.18, 0.18, 1.3, P.ICE_L);
    }
    f.b(-2.32, 0.68, -0.2, 0.18, 0.18, 1.3, P.ICE_M);
    f.b(-1.98, 0.68, -0.2, 0.18, 0.18, 1.3, P.ICE_L);
    f.b(-2.0, 0, 1.5, 0.9, 0.46, 1.1, P.TIMBER_L);
    f.b(-2.24, 0.46, 1.5, 0.18, 0.18, 0.95, P.ICE_L);
    f.b(-1.78, 0.46, 1.5, 0.18, 0.18, 0.95, P.ICE_M);
    // cable reel and fuel drums
    f.b(1.6, 0, 1.2, 0.9, 0.9, 0.5, P.TIMBER_D);
    f.b(1.6, 0.9, 1.2, 0.16, 0.1, 0.16, P.STEEL_D);
    f.b(2.2, 0, 1.3, 0.46, 0.62, 0.46, P.STEEL_D);
    f.b(2.3, 0, 1.9, 0.46, 0.62, 0.46, P.STEEL_D);
  }

  // ---- Ski-equipped twin-prop transport ----------------------------------
  {
    const f = frame("skiPlane", PLANE.x, PLANE.z, (PLANE.yawDeg * Math.PI) / 180);
    // skis
    f.b(-1.15, 0, 0.2, 0.34, 0.16, 5.2, P.STEEL_D);
    f.b(1.15, 0, 0.2, 0.34, 0.16, 5.2, P.STEEL_D);
    f.b(-1.15, 0.14, 2.95, 0.34, 0.3, 0.32, P.STEEL_D);
    f.b(1.15, 0.14, 2.95, 0.34, 0.3, 0.32, P.STEEL_D);
    for (const sx of [-1, 1]) {
      f.b(sx * 1.15, 0.1, 1.2, 0.14, 1.2, 0.14, P.STEEL);
      f.b(sx * 1.15, 0.1, -1.0, 0.14, 1.2, 0.14, P.STEEL);
    }
    // fuselage
    f.b(0, 1.15, -0.2, 1.6, 1.7, 8.4, P.RED);
    f.b(0, 1.15, -0.2, 1.66, 0.5, 8.2, P.SNOW_L);
    f.b(0, 1.25, 4.45, 1.3, 1.4, 1.0, P.RED);
    f.b(0, 1.4, 5.1, 0.9, 1.0, 0.5, P.RED);
    f.b(0, 1.48, 4.72, 1.34, 0.5, 1.04, P.SNOW_L);
    f.b(0, 1.7, 5.5, 0.42, 0.42, 0.42, P.STEEL_D);
    f.b(0, 2.85, -0.6, 1.3, 0.15, 6.4, P.RED_D);
    // cockpit + cabin windows
    f.g(-0.32, 2.05, 4.28, 0.4, 0.4, 0.08, P.AMBER_L);
    f.g(0.32, 2.05, 4.28, 0.4, 0.4, 0.08, P.AMBER_L);
    for (const sx of [-1, 1]) {
      f.g(sx * 0.82, 2.05, 3.85, 0.06, 0.4, 0.5, P.AMBER_L);
      for (const lz of [-2.6, -1.4, -0.2, 1.0]) {
        f.g(sx * 0.82, 2.0, lz, 0.06, 0.36, 0.55, P.AMBER_L);
      }
    }
    f.b(0.82, 1.35, 2.9, 0.08, 1.0, 0.62, P.TIMBER_D);
    // high wing + snow load + tips + struts
    f.b(0, 3.05, -0.4, 12.0, 0.3, 1.7, P.RED);
    f.b(0, 3.35, -0.4, 11.6, 0.1, 1.5, P.SNOW_L);
    f.b(-5.99, 3.0, -0.4, 0.24, 0.4, 1.8, P.SNOW_L);
    f.b(5.99, 3.0, -0.4, 0.24, 0.4, 1.8, P.SNOW_L);
    for (const sx of [-1, 1]) {
      f.b(sx * 2.6, 1.95, -0.4, 0.12, 1.1, 0.12, P.STEEL_D);
      f.b(sx * 2.1, 1.9, -0.4, 1.0, 0.12, 0.12, P.STEEL_D);
    }
    // engines + propellers
    for (const sx of [-1, 1]) {
      f.b(sx * 2.3, 2.75, 0.55, 0.72, 0.72, 2.1, P.RED_D);
      f.b(sx * 2.3, 2.85, 1.62, 0.5, 0.5, 0.1, P.DARK);
      f.b(sx * 2.3, 3.0, 1.75, 0.24, 0.24, 0.26, P.STEEL_L);
      f.b(sx * 2.3, 2.54, 1.68, 0.12, 1.15, 0.08, P.STEEL_D);
      f.b(sx * 2.3, 3.05, 1.68, 1.15, 0.12, 0.08, P.STEEL_D);
      f.b(sx * 2.3, 3.5, 0.2, 0.12, 0.12, 0.7, P.STEEL_D);
    }
    // tailplane + fin
    f.b(0, 2.85, -4.15, 0.26, 1.9, 1.5, P.RED);
    f.b(0, 3.3, -4.15, 0.28, 0.5, 0.9, P.SNOW_L);
    f.b(0, 4.75, -4.15, 0.32, 0.16, 1.5, P.SNOW_L);
    f.b(0, 3.55, -4.35, 4.2, 0.2, 1.25, P.RED);
    f.b(0, 3.75, -4.35, 4.0, 0.08, 1.1, P.SNOW_L);
    f.b(0, 0, -3.9, 0.3, 0.14, 1.1, P.STEEL_D);
    f.b(0, 0.1, -3.9, 0.12, 0.9, 0.12, P.STEEL);
    f.g(0, 4.92, -4.15, 0.14, 0.14, 0.14, P.BEACON);
    f.g(0, 3.0, -2.2, 0.14, 0.14, 0.14, P.BEACON);
  }

  // ---- Weather balloon release cart --------------------------------------
  {
    const f = frame("weatherBalloon", BALLOON.x, BALLOON.z, BALLOON.yaw);
    // cart
    f.b(-0.72, 0, 1.3, 0.16, 0.14, 1.5, P.TIMBER_D);
    f.b(0.72, 0, 1.3, 0.16, 0.14, 1.5, P.TIMBER_D);
    f.b(0, 0.14, 1.3, 1.8, 0.14, 1.3, P.TIMBER);
    f.b(0, 0.28, 1.05, 1.35, 0.62, 0.62, P.STEEL_D);
    f.b(0, 0.28, 1.05, 1.4, 0.12, 0.66, P.STEEL);
    f.b(-0.2, 0.3, 1.68, 0.7, 0.5, 0.42, P.STEEL_L);
    f.b(0.55, 0.62, 1.45, 0.46, 0.5, 0.8, P.TIMBER_L);
    f.b(0.55, 0.62, 1.85, 0.5, 0.14, 0.14, P.STEEL_D);
    f.b(-0.62, 0.28, 1.7, 0.5, 0.42, 0.4, P.TIMBER_L);
    f.g(0.3, 0.72, 1.05, 0.12, 0.12, 0.12, P.AMBER_L);
    // tether (stepped)
    for (let k = 0; k < 14; k++) {
      const t = (k + 0.5) / 14;
      f.b(0.15 + (0.6 - 0.15) * t, 0.85 + (10.4 - 0.85) * t, 1.1 + (-0.6 - 1.1) * t,
        0.06, 0.06, 0.06, P.STEEL_L);
    }
    // envelope
    f.b(0.45, 10.45, -0.6, 0.8, 0.4, 0.8, P.SNOW_D);
    f.b(0.45, 10.85, -0.6, 1.7, 0.75, 1.7, P.SNOW_D);
    f.b(0.45, 11.6, -0.6, 2.6, 1.3, 2.6, P.SNOW_L);
    f.b(0.45, 12.05, -0.6, 2.68, 0.32, 2.68, P.RED);
    f.b(0.45, 12.9, -0.6, 2.0, 1.15, 2.0, P.SNOW_L);
    f.b(0.45, 14.05, -0.6, 1.0, 0.6, 1.0, P.SNOW_D);
    f.b(-0.92, 11.35, -0.6, 0.14, 0.9, 0.9, P.RED_D);
    f.b(1.82, 11.35, -0.6, 0.14, 0.9, 0.9, P.RED_D);
    f.g(0.45, 14.65, -0.6, 0.16, 0.16, 0.16, P.BEACON);
    // instrument package
    f.b(0.45, 9.55, -0.6, 0.72, 0.52, 0.72, P.STEEL_D);
    f.b(0.45, 10.07, -0.6, 0.18, 0.38, 0.18, P.STEEL_D);
    f.g(0.45, 9.62, -0.22, 0.1, 0.1, 0.1, P.AMBER_L);
    f.b(0.95, 9.6, -0.6, 0.2, 0.28, 0.2, P.BRASS);
  }

  // ---- Ice-shelf penguin rookery -----------------------------------------
  {
    const f = frame("rookery", ROOKERY.x, ROOKERY.z, 0);
    f.b(0, -0.15, 0, 7.6, 0.5, 4.6, P.ICE_D);
    f.b(-1.7, 0.35, 0, 3.4, 0.18, 3.8, P.ICE_L);
    f.b(1.7, 0.35, 0, 3.4, 0.18, 3.8, P.SNOW_L);
    f.b(0, 0.35, 2.05, 4.0, 0.12, 0.5, P.SNOW_D);
    f.i(-3.55, -0.15, -1.2, 0.6, 0.36, 0.7, P.ICE_M);
    f.i(3.55, -0.15, -1.4, 0.6, 0.36, 0.7, P.ICE_M);
    f.b(-3.5, 0.2, 1.3, 0.5, 0.3, 0.6, P.SNOW_D);
    f.b(3.5, 0.2, 1.4, 0.5, 0.3, 0.6, P.SNOW_D);
  }

  // ---- Seal pan -----------------------------------------------------------
  {
    const f = frame("sealPan", SEAL_PAN.x, SEAL_PAN.z, 0);
    f.b(0, -0.15, 0, 5.0, 0.5, 3.8, P.ICE_D);
    f.b(0, 0.35, 0, 4.6, 0.14, 3.4, P.ICE_L);
    const rim = [[-2.3, -1.45, 0.4], [2.3, -1.45, 0.42], [-2.3, 1.45, 0.4], [2.3, 1.45, 0.44],
      [-1.3, -2.0, 0.45], [1.2, 2.0, 0.45], [0.2, -1.95, 0.38], [0.6, 2.02, 0.36]];
    for (let k = 0; k < rim.length; k++) {
      const [lx, lz, sz] = rim[k];
      f.i(lx, -0.12, lz, sz + 0.2, 0.3, sz + 0.2, k % 2 ? P.ICE_M : P.SNOW_D);
    }
  }

  // ---- Narwhal polynya ----------------------------------------------------
  {
    const f = frame("polynya", POLYNYA.x, POLYNYA.z, 0);
    for (let lx = -2.3; lx <= 2.31; lx += 1.15) {
      for (let lz = -2.3; lz <= 2.31; lz += 1.15) {
        const r = Math.hypot(lx, lz);
        if (r > 2.55) continue;
        const col = r < 1.1 ? P.CREV : r < 1.9 ? P.WATER_L : P.CREV_D;
        f.w(lx, -0.33, lz, 1.2, 0.3, 1.2, col);
      }
    }
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * Math.PI * 2 + 0.25;
      const R = 2.9 + ((hash2(k * 3.1, 7.3) % 7) * 0.06);
      const lx = Math.cos(a) * R, lz = Math.sin(a) * R;
      if (lx < -2.2 && lz < -1.3) continue; // keep the ship channel clear
      const sz = 0.62 + ((hash2(k, 11.7) % 5) * 0.06);
      const h = 0.3 + ((hash2(k, 3.3) % 4) * 0.06);
      f.b(lx, -0.28, lz, sz + 0.25, h, sz + 0.15, k % 3 === 0 ? P.SNOW_D : P.ICE_M);
      if (k % 2 === 0) f.b(lx, h - 0.02, lz, sz * 0.8, 0.12, sz * 0.7, P.SNOW_L);
    }
  }

  // ---- Aurora crystal garden ---------------------------------------------
  {
    const f = frame("crystalGarden", -31, -1, 0.3);
    const shards = [
      [-1.2, -0.8, 0.95, 5.8], [-0.15, -0.1, 0.78, 4.1], [1.05, -0.95, 0.85, 3.2],
      [-0.9, 1.1, 0.72, 2.7], [0.45, 1.25, 0.66, 3.6], [1.65, 0.55, 0.62, 2.0], [0.2, -1.6, 0.7, 2.4],
    ];
    for (const [lx, lz, w, h] of shards) {
      f.b(lx, 0, lz, w * 1.5, 0.16, w * 1.3, P.SNOW_D);
      const h1 = h * 0.34, h2 = h * 0.4, h3 = h * 0.26;
      f.b(lx, 0.1, lz, w, h1 + 0.1, w * 0.9, P.ICE_D);
      f.b(lx + 0.04, 0.1 + h1, lz, w * 0.78, h2, w * 0.7, P.ICE_M);
      f.b(lx + 0.04, 0.1 + h1 + h2, lz, w * 0.52, h3, w * 0.46, P.ICE_L);
      f.b(lx + 0.04, 0.1 + h1 + h2 + h3, lz, w * 0.22, h * 0.12, w * 0.2, P.SNOW_L);
    }
    f.g(-0.6, 1.7, 0.6, 0.12, 0.12, 0.12, P.SNOW);
    f.g(0.4, 2.4, -0.4, 0.12, 0.12, 0.12, P.AMBER_L);
    f.g(-1.0, 3.3, -0.3, 0.1, 0.1, 0.1, P.SNOW);
    f.g(0.8, 1.2, 0.2, 0.1, 0.1, 0.1, P.SNOW);
  }

  // ---- Campfire -----------------------------------------------------------
  {
    const f = frame("campfire", CAMP_FIRE.x, CAMP_FIRE.z, 0);
    f.b(0, 0, 0, 1.7, 0.12, 1.7, P.SNOW_D);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2 + 0.2;
      f.b(Math.cos(a) * 0.45, 0.1, Math.sin(a) * 0.45, 0.3, 0.22, 0.3, k % 2 ? P.STONE_D : P.STONE);
    }
    f.b(0, 0.12, 0, 0.78, 0.16, 0.2, P.TIMBER_D);
    f.b(0, 0.2, 0, 0.2, 0.16, 0.74, P.TIMBER);
    f.g(0, 0.24, 0, 0.42, 0.14, 0.42, P.AMBER);
    f.g(-0.12, 0.3, 0.05, 0.16, 0.32, 0.16, P.AMBER_L);
    f.g(0.1, 0.3, -0.06, 0.14, 0.28, 0.14, P.AMBER);
    f.g(0, 0.54, 0.02, 0.12, 0.22, 0.12, P.AMBER_L);
  }

  // ---- Far serac spires + glacier wall + extra far ridge trees -----------
  for (const [x, z, pw, ph] of SPIRES) {
    const yaw = (((hash2(x, z) % 60) - 30) * Math.PI) / 180;
    const f = frame("seracSpire", x, z, yaw);
    const tiers = 4;
    const tierH = (ph * 0.9) / tiers;
    for (let t = 0; t < tiers; t++) {
      const ty = tierH * t;
      const tw = pw * (1 - t * 0.21);
      const td = pw * 0.82 * (1 - t * 0.21);
      f.b(0, ty, 0, tw, tierH + 0.25, td, t % 2 ? P.ICE_M : P.ICE_D);
    }
    f.b(0, ph * 0.9, 0, pw * 0.2, ph * 0.13, pw * 0.16, P.SNOW_L);
    f.i(-pw * 0.28, 0, pw * 0.3, pw * 0.34, 0.5, pw * 0.3, P.ICE_L);
    f.b(pw * 0.3, 0, pw * 0.3, pw * 0.36, 0.4, pw * 0.3, P.SNOW_D);
  }
  for (const [x, z, w, h, d] of GLACIER_WALL) {
    const f = frame("glacierWall", x, z, 0);
    f.b(0, 0, 0, w, h * 0.5, d, P.ICE_D);
    f.b(0, h * 0.5, 0, w * 0.84, h * 0.28, d * 0.8, P.ICE_M);
    f.b(0, h * 0.78, 0, w * 0.62, h * 0.14, d * 0.56, P.ICE_L);
    f.b(0, h * 0.92, 0, w * 0.52, h * 0.08, d * 0.42, P.SNOW_L);
    // crevasse stripes on the camera-facing wall
    const n = Math.max(4, Math.round(w / 3.2));
    for (let k = 0; k < n; k++) {
      const lx = -w * 0.4 + (k / (n - 1)) * w * 0.8;
      const ch = h * (0.3 + ((hash2(x + k, z) % 5) * 0.06));
      f.b(lx, h * 0.06, d * 0.5 + 0.02, 0.36, ch, 0.12, P.CREV_D);
    }
    // snow apron lumps along the base
    for (let k = 0; k < 4; k++) {
      const lx = -w * 0.4 + (k * w * 0.27);
      f.b(lx, 0, d * 0.5 + 0.3, 1.8, 0.5 + ((hash2(x + k, z + 1) % 3) * 0.12), 1.0, P.SNOW_D);
    }
  }

  return out;
}
