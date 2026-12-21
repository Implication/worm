// Render-only DUSK sandbox graveyard. Placement uses pure architecture queries;
// no cellAt/cellBlocked/chunk payload is involved.

import { SAFE_RADIUS, structureAt as specStructureAt } from "../../architecture.js";
import { hashCell } from "../../chronicle.js";
import { groundYAt } from "../../sandbox.js";
import { clearDuskAnchorPools, makeDuskAnchors, putDuskAnchor } from "../../decor/dusk-anchors.js";
import { P } from "../../decor/dusk-tables.js";
import { collapseHillTemplate, hillTemplate } from "../../decor/dusk-hills.js";

const MAX_ANCHORS = 1024;
const SCATTER_KINDS = ["tombstone", "cross", "dead-tree", "cypress", "skeleton", "fence", "wall", "moss", "lantern"];

export function makeDuskSandboxAnchors() {
  return Object.assign(makeDuskAnchors(), { items: [] });
}

function edgeTaper(wx, wz, x0, y0, width, height) {
  const edge = Math.min(wx - x0, x0 + width - 1 - wx, wz - y0, y0 + height - 1 - wz);
  if (edge >= 7) return 1;
  const t = Math.max(0, edge / 7);
  return t * t * (3 - 2 * t);
}

function addAnchor(anchors, record) {
  if (anchors.items.length >= MAX_ANCHORS) return;
  const item = { gen: anchors.gen, ...record };
  anchors.items.push(item);
  const kind = record.kind === "scatter" ? record.variant : record.kind;
  const gy = record.gy || 0;
  const base = {
    id: item.id, kind, x: item.x, y: gy, z: item.z,
    ry: item.yaw || 0, scale: item.scale || 1,
  };
  const surfaceKind = kind === "tombstone" ? "grave-headstone"
    : kind === "cross" ? "grave-cross"
      : kind === "crypt" || kind === "mausoleum" ? "grave-crypt" : kind;
  putDuskAnchor(anchors.surfaces, {
    ...base, kind: surfaceKind, surfaceY: gy + (item.h || 1), w: item.w || 1, d: item.d || 1,
  }, anchors.gen);
  if (kind === "skeleton") {
    putDuskAnchor(anchors.skeletons, base, anchors.gen);
  } else if (kind === "dead-tree" || kind === "cypress") {
    putDuskAnchor(anchors.deadTrees, base, anchors.gen);
    putDuskAnchor(anchors.roosts, {
      ...base, kind: "perch", perchY: gy + (item.h || 2) + 0.35,
    }, anchors.gen);
  } else if (kind === "gate") {
    putDuskAnchor(anchors.gate, { ...base, kind: "arch", archY: gy + (item.h || 2) }, anchors.gen);
  } else if (kind === "chapel") {
    putDuskAnchor(anchors.chapel, { ...base, kind: "belltower", towerY: gy + (item.h || 3) }, anchors.gen);
  } else if (kind === "lantern") {
    putDuskAnchor(anchors.lanterns, { ...base, kind: "waypoint", nextId: "" }, anchors.gen);
  }
}

export function resetDuskSandboxAnchors(anchors) {
  anchors.gen = (anchors.gen + 1) >>> 0;
  anchors.items.length = 0;
  clearDuskAnchorPools(anchors);
}

/** Populate a fresh window identity; ids stay stable when the window is revisited. */
export function populateDuskSandboxAnchors(anchors, ctx) {
  const { seed, arch, x0, y0, width, height, cx, cz, strata } = ctx;
  resetDuskSandboxAnchors(anchors);
  if (!arch || arch.dusk?.style !== "valley-graveyard") return anchors;

  const occupied = new Set();
  const seen = new Set();
  for (let y = y0; y < y0 + height; y++) {
    for (let x = x0; x < x0 + width; x++) {
      const st = specStructureAt(seed, x, y, arch);
      if (!st) continue;
      for (let fx = st.ax; fx < st.ax + st.fw; fx++) {
        for (let fy = st.ay; fy < st.ay + st.fh; fy++) occupied.add(`${fx},${fy}`);
      }
      if (seen.has(st.key)) continue;
      seen.add(st.key);
      const wx = st.ax + (st.fw - 1) / 2;
      const wz = st.ay + (st.fh - 1) / 2;
      const h = hashCell((seed | 0) ^ 0x44d05c, st.ax, st.ay);
      const kind = st.facade || st.id;
      const gy = strata ? groundYAt(seed, wx, wz, strata) : 0;
      addAnchor(anchors, {
        id: `dusk:structure:${st.key}`, kind,
        wx, wz, x: wx - cx, z: wz - cz, gy, w: st.fw, d: st.fh, h: st.height,
        yaw: ((h & 15) / 15 - 0.5) * 0.35, scale: 1,
        taper: edgeTaper(wx, wz, x0, y0, width, height),
      });
    }
  }

  // Small graves fill the spaces between authored slot structures. This is a
  // visual-only pass: it never writes solidity, props, ledgers, or sensors.
  for (let y = y0; y < y0 + height; y++) {
    for (let x = x0; x < x0 + width; x++) {
      if (occupied.has(`${x},${y}`)) continue;
      if (Math.abs(x) <= SAFE_RADIUS && Math.abs(y) <= SAFE_RADIUS) continue;
      const h = hashCell((seed | 0) ^ 0x6a17e5, x, y);
      if (h % 11 !== 0) continue;
      const variant = SCATTER_KINDS[(h >>> 8) % SCATTER_KINDS.length];
      const wx = x + (((h >>> 12) & 7) - 3.5) * 0.055;
      const wz = y + (((h >>> 16) & 7) - 3.5) * 0.055;
      const gy = strata ? groundYAt(seed, wx, wz, strata) : 0;
      const scatterHeight = variant === "dead-tree" || variant === "cypress" ? 1.8
        : variant === "lantern" ? 1.7 : variant === "skeleton" ? 0.8 : 0.9;
      addAnchor(anchors, {
        id: `dusk:scatter:${x},${y}`, kind: "scatter", variant,
        wx, wz, x: wx - cx, z: wz - cz, gy, w: 1, d: 1,
        h: scatterHeight,
        yaw: ((h >>> 20) & 15) * 0.19, scale: 0.82 + ((h >>> 24) & 3) * 0.08,
        taper: edgeTaper(wx, wz, x0, y0, width, height),
      });
    }
  }

  const focusX = x0 + (width - 1) / 2;
  const focusZ = y0 + (height - 1) / 2;
  for (let i = 0; i < 32; i++) {
    const h = hashCell((seed | 0) ^ 0x51f0, i, x0 + y0);
    const wx = focusX + (((h & 255) / 255) - 0.5) * width * 0.82;
    const wz = focusZ + ((((h >>> 8) & 255) / 255) - 0.5) * height * 0.82;
    const gy = strata ? groundYAt(seed, wx, wz, strata) : 0;
    putDuskAnchor(anchors.mist, {
      id: `dusk:sandbox:mist:${x0},${y0}:${i}`, kind: "bank",
      x: wx - cx, y: gy, z: wz - cz, ry: (h >>> 24) * 0.01,
      axis: (h & 1) ? "x" : "z",
      width: 5 + (h % 5), depth: 2 + ((h >>> 16) % 3), surfaceY: gy,
    }, anchors.gen);
  }
  return anchors;
}

function writeHorizon(pool, seed, cx, cz, horizonColor, focusX = cx, focusZ = cz) {
  if (!pool) return;
  pool.begin();
  const count = 20;
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    const radius = 43 + ((hashCell((seed | 0) ^ 0x71c5, i, Math.round(focusX + focusZ)) % 5) * 1.8);
    const wx = focusX + Math.cos(angle) * radius;
    const wz = focusZ + Math.sin(angle) * radius;
    const [mound] = collapseHillTemplate(hillTemplate((seed + i * 37) | 0, i % 3, 0.9, 1));
    if (!mound) continue;
    pool.pushTaperedBox(
      wx - cx + mound.x, mound.y + mound.sy / 2 - 0.28,
      wz - cz + mound.z, mound.sx, mound.sy, mound.sz,
      mound.c, mound.ry, 0.86, horizonColor,
    );
  }
  pool.commit();
}

function writeDuskMist(pool, anchors, horizonColor) {
  if (!pool || !anchors?.mist) return;
  for (let i = 0; i < anchors.mist.n; i++) {
    const a = anchors.mist[i];
    pool.pushTaperedBox(a.x, a.y + 0.55, a.z, a.width, 0.7, a.depth,
      P.SNOW_L, a.ry || 0, 0.32, horizonColor, true);
  }
}

/** Draw the streamed anchors into the shared sandbox solid/glow pools. */
export function writeDuskKit(ctx) {
  const { game, anchors, cx = 0, cz = 0, horizonColor, solidPool, glowPool, horizonPool } = ctx;
  const arch = game.renderArch || game.arch;
  const active = game.env.theme === "DUSK" && game.sandbox
    && arch?.dusk?.style === "valley-graveyard";
  if (!active) return;

  solidPool.begin();
  glowPool.begin();
  const put = (a, ox, oy, oz, sx, sy, sz, color, yaw = a.yaw || 0) =>
    solidPool.pushTaperedBox(a.x + ox, (a.gy || 0) + oy, a.z + oz, sx, sy, sz,
      color, yaw, a.taper ?? 1, horizonColor);
  const glow = (a, ox, oy, oz, sx, sy, sz, color = String(P.AMBER)) =>
    glowPool.pushTaperedBox(a.x + ox, (a.gy || 0) + oy, a.z + oz, sx, sy, sz,
      color, a.yaw || 0, a.taper ?? 1, horizonColor, true);

  const draw = (a) => {
    const s = a.scale || 1;
    const w = (a.w || 1) * s, d = (a.d || 1) * s;
    switch (a.kind === "scatter" ? a.variant : a.kind) {
      case "tombstone":
        put(a, 0, 0.08, 0, 0.72 * s, 0.16, 0.48 * s, P.STONE_D);
        put(a, 0, 0.48, 0, 0.52 * s, 0.72 * s, 0.20 * s, P.STONE);
        put(a, 0, 0.88, 0, 0.62 * s, 0.12, 0.28 * s, P.STONE_L);
        put(a, -0.16, 0.18, 0.12, 0.28 * s, 0.08, 0.18 * s, P.MOSS_D);
        break;
      case "cross":
        put(a, 0, 0.10, 0, 0.62 * s, 0.20, 0.42 * s, P.STONE_D);
        put(a, 0, 0.68, 0, 0.16 * s, 1.10 * s, 0.16 * s, P.STONE_L);
        put(a, 0, 0.78, 0, 0.66 * s, 0.15 * s, 0.16 * s, P.STONE);
        break;
      case "cypress":
        put(a, 0, 0.65 * s, 0, 0.20 * s, 1.30 * s, 0.20 * s, P.TIMBER);
        put(a, 0, 1.20 * s, 0, 0.82 * s, 0.70 * s, 0.82 * s, P.CYPRESS);
        put(a, 0, 1.72 * s, 0, 0.58 * s, 0.62 * s, 0.58 * s, P.CYPRESS_L);
        put(a, 0, 2.12 * s, 0, 0.30 * s, 0.48 * s, 0.30 * s, P.CYPRESS);
        break;
      case "skeleton":
        put(a, 0, 0.035, 0, 0.88 * s, 0.07, 1.30 * s, P.MOSS_D);
        put(a, 0, 0.10, 0, 0.10 * s, 0.08 * s, 0.62 * s, P.BONE);
        for (const oz of [-0.18, 0, 0.18]) {
          put(a, 0, 0.12, oz * s, 0.48 * s, 0.07 * s, 0.08 * s, P.BONE);
        }
        for (const ox of [-0.31, 0.31]) {
          put(a, ox * s, 0.10, -0.02 * s, 0.09 * s, 0.07 * s, 0.44 * s, P.BONE);
        }
        for (const ox of [-0.13, 0.13]) {
          put(a, ox * s, 0.10, 0.43 * s, 0.09 * s, 0.07 * s, 0.42 * s, P.BONE);
        }
        put(a, 0, 0.10, -0.48 * s, 0.30 * s, 0.14 * s, 0.34 * s, P.STONE_L);
        put(a, -0.07 * s, 0.18, -0.50 * s, 0.06 * s, 0.02, 0.06 * s, P.PLUM_D);
        put(a, 0.07 * s, 0.18, -0.50 * s, 0.06 * s, 0.02, 0.06 * s, P.PLUM_D);
        break;
      case "wall":
        put(a, 0, 0.18 * s, 0, 0.96 * s, 0.34 * s, 0.28 * s, P.STONE_D);
        put(a, 0, 0.42 * s, 0, 0.88 * s, 0.18 * s, 0.24 * s, P.STONE);
        put(a, -0.38 * s, 0.58 * s, 0, 0.16 * s, 0.34 * s, 0.34 * s, P.STONE_L);
        put(a, 0.38 * s, 0.58 * s, 0, 0.16 * s, 0.34 * s, 0.34 * s, P.STONE_L);
        break;
      case "dead-tree":
        put(a, 0, 0.75 * s, 0, 0.20 * s, 1.50 * s, 0.20 * s, P.TIMBER);
        put(a, -0.30 * s, 1.18 * s, 0, 0.70 * s, 0.13 * s, 0.13 * s, P.TIMBER, (a.yaw || 0) + 0.55);
        put(a, 0.28 * s, 1.42 * s, 0, 0.62 * s, 0.12 * s, 0.12 * s, P.TIMBER, (a.yaw || 0) - 0.65);
        put(a, 0, 0.10, 0, 0.70 * s, 0.16, 0.60 * s, P.MOSS_D);
        break;
      case "fence":
        for (const ox of [-0.38, 0, 0.38]) put(a, ox * s, 0.38 * s, 0, 0.08 * s, 0.76 * s, 0.08 * s, P.IRON);
        put(a, 0, 0.28 * s, 0, 0.92 * s, 0.07 * s, 0.07 * s, P.IRON_L);
        put(a, 0, 0.58 * s, 0, 0.92 * s, 0.07 * s, 0.07 * s, P.IRON_L);
        break;
      case "mausoleum":
      case "crypt":
        put(a, 0, 0.08, 0, w * 0.94, 0.16, d * 0.94, P.STONE_D);
        put(a, 0, 0.52 * s, 0, w * 0.78, 0.88 * s, d * 0.78, P.STONE);
        put(a, 0, 1.02 * s, 0, w * 0.90, 0.16 * s, d * 0.90, P.ROOF);
        put(a, 0, 0.42 * s, d * 0.40, w * 0.24, 0.58 * s, 0.06, P.IRON);
        put(a, -w * 0.25, 0.18, d * 0.30, w * 0.20, 0.10, d * 0.20, P.MOSS);
        break;
      case "chapel":
        put(a, 0, 0.10, 0, w * 0.94, 0.20, d * 0.94, P.STONE_D);
        put(a, 0, 0.85 * s, 0, w * 0.78, 1.50 * s, d * 0.78, P.PLASTER);
        put(a, 0, 1.68 * s, 0, w * 0.90, 0.22 * s, d * 0.90, P.ROOF);
        put(a, -w * 0.28, 2.10 * s, 0, w * 0.24, 1.10 * s, d * 0.30, P.STONE);
        put(a, -w * 0.28, 2.72 * s, 0, w * 0.28, 0.14 * s, d * 0.34, P.ROOF_L);
        glow(a, -w * 0.28, 2.15 * s, d * 0.17, 0.16 * s, 0.28 * s, 0.06);
        glow(a, 0, 1.05 * s, d * 0.40, 0.18 * s, 0.32 * s, 0.06, P.WINDOW_ROSE);
        break;
      case "gate":
        put(a, -0.65 * s, 1.0 * s, 0, 0.20 * s, 2.0 * s, 0.20 * s, P.IRON);
        put(a, 0.65 * s, 1.0 * s, 0, 0.20 * s, 2.0 * s, 0.20 * s, P.IRON);
        put(a, 0, 1.92 * s, 0, 1.55 * s, 0.18 * s, 0.20 * s, P.IRON_L);
        glow(a, -0.65 * s, 1.55 * s, 0, 0.20 * s, 0.28 * s, 0.20 * s);
        glow(a, 0.65 * s, 1.55 * s, 0, 0.20 * s, 0.28 * s, 0.20 * s);
        break;
      case "lantern":
        put(a, 0, 0.72 * s, 0, 0.10 * s, 1.44 * s, 0.10 * s, P.IRON);
        put(a, 0, 1.48 * s, 0, 0.36 * s, 0.10 * s, 0.36 * s, P.IRON_L);
        glow(a, 0, 1.62 * s, 0, 0.26 * s, 0.30 * s, 0.26 * s);
        put(a, 0, 1.82 * s, 0, 0.38 * s, 0.08 * s, 0.38 * s, P.IRON);
        break;
      case "moss":
        put(a, 0, 0.06, 0, 0.88 * s, 0.12, 0.72 * s, P.MOSS_D);
        put(a, -0.18, 0.13, 0.10, 0.36 * s, 0.08, 0.28 * s, P.MOSS);
        break;
      default:
        put(a, 0, 0.35 * s, 0, 0.52 * s, 0.70 * s, 0.24 * s, P.STONE);
    }
  };

  for (const a of anchors?.items || []) draw(a);
  writeDuskMist(glowPool, anchors, horizonColor);
  solidPool.commit();
  glowPool.commit();
  writeHorizon(horizonPool, game.seed, cx, cz, horizonColor, ctx.focusX, ctx.focusZ);
}
