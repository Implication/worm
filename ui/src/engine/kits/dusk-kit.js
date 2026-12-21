// Render-only DUSK sandbox graveyard. Placement uses pure architecture queries;
// no cellAt/cellBlocked/chunk payload is involved.

import { SAFE_RADIUS, structureAt as specStructureAt } from "../../architecture.js";
import { hashCell } from "../../chronicle.js";
import { groundYAt } from "../../sandbox.js";
import { clearDuskAnchorPools, makeDuskAnchors, putDuskAnchor } from "../../decor/dusk-anchors.js";
import { P } from "../../decor/dusk-tables.js";
import { collapseHillTemplate, hillTemplate } from "../../decor/dusk-hills.js";

const MAX_ANCHORS = 1024;
const SCATTER_KINDS = [
  "tombstone", "cross", "dead-tree", "cypress", "skeleton",
  "fence", "wall", "lantern", "moss",
];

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
    ry: item.yaw || 0, wx: item.wx, wz: item.wz, scale: item.scale || 1,
  };
  const surfaceKind = kind === "tombstone" ? "grave-headstone"
    : kind === "cross" ? "grave-cross"
      : kind === "crypt" || kind === "mausoleum" ? "grave-crypt" : kind;
  const surfaceY = gy + (record.h || 1) * (record.scale || 1);
  putDuskAnchor(anchors.surfaces, "surfaces", {
    ...base, kind: surfaceKind, surfaceY, w: record.w || 1, d: record.d || 1,
  }, anchors.gen);
  if (kind === "skeleton") {
    putDuskAnchor(anchors.skeletons, "skeletons", {
      ...base, kind: "bone-skeleton", surfaceY: gy + 0.28, w: record.w || 1, d: record.d || 1,
    }, anchors.gen);
  } else if (kind === "dead-tree" || kind === "cypress") {
    putDuskAnchor(anchors.deadTrees, "deadTrees", { ...base, kind, canopyY: surfaceY }, anchors.gen);
    putDuskAnchor(anchors.roosts, "roosts", {
      ...base, kind: "perch", perchY: surfaceY + 0.35,
    }, anchors.gen);
  } else if (kind === "gate") {
    putDuskAnchor(anchors.gate, "gate", { ...base, kind: "arch", archY: surfaceY }, anchors.gen);
  } else if (kind === "chapel") {
    putDuskAnchor(anchors.chapel, "chapel", { ...base, kind: "belltower", towerY: surfaceY }, anchors.gen);
  } else if (kind === "lantern") {
    const waypoint = anchors.lanterns.n;
    putDuskAnchor(anchors.lanterns, "lanterns", {
      ...base, kind: "waypoint",
      waypoint, nextId: "", lanternY: surfaceY,
    }, anchors.gen);
  } else if (kind === "mist") {
    putDuskAnchor(anchors.mist, "mist", {
      ...base, kind: "bank", width: record.w || 8, depth: record.d || 2, axis: record.axis || "x",
    }, anchors.gen);
  }
}

export function resetDuskSandboxAnchors(anchors) {
  anchors.gen = (anchors.gen + 1) >>> 0;
  anchors.items.length = 0;
  clearDuskAnchorPools(anchors, anchors.gen);
}

/** Populate a fresh window identity; ids stay stable when the window is revisited. */
export function populateDuskSandboxAnchors(anchors, ctx) {
  const { seed, arch, x0, y0, width, height, cx, cz, strata } = ctx;
  resetDuskSandboxAnchors(anchors);
  if (!arch || arch.dusk?.style !== "valley-graveyard") return anchors;

  const gyAt = (x, y) => strata ? groundYAt(seed, x, y, strata) : 0;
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
      addAnchor(anchors, {
        id: `dusk:structure:${st.key}`, kind: st.id,
        wx, wz, x: wx - cx, z: wz - cz, gy: gyAt(wx, wz),
        w: st.fw, d: st.fh, h: st.height || 1,
        yaw: ((h & 15) / 15 - 0.5) * 0.35, scale: 1,
        taper: edgeTaper(wx, wz, x0, y0, width, height),
      });
    }
  }

  // Low mist follows the streamed window with deterministic per-index sizing
  // so banks never jump or resize across 3-cell window rebuilds.
  const focusX = x0 + width / 2, focusZ = y0 + height / 2;
  const mistRadius = Math.max(width, height) * 0.54;
  for (let i = 0; i < 32; i++) {
    const angle = (i / 32) * Math.PI * 2;
    const h = hashCell((seed | 0) ^ 0x71c5, i, 17);
    const r = mistRadius + ((h % 5) - 2) * 0.8;
    const wx = focusX + Math.cos(angle) * r;
    const wz = focusZ + Math.sin(angle) * r;
    putDuskAnchor(anchors.mist, "mist", {
      id: `dusk:sandbox:mist:${x0},${y0}:${i}`, kind: "bank", gen: anchors.gen,
      x: wx - cx, y: gyAt(wx, wz), z: wz - cz, ry: -angle,
      wx, wz, width: 8 + (h % 5), depth: 1.8 + ((h >>> 3) % 3) * 0.5,
      axis: i % 2 ? "z" : "x",
    }, anchors.gen);
  }

  // Small graves fill the spaces between authored slot structures. This is a
  // visual-only pass: it never writes solidity, props, ledgers, or sensors.
  for (let y = y0; y < y0 + height; y++) {
    for (let x = x0; x < x0 + width; x++) {
      if (occupied.has(`${x},${y}`)) continue;
      if (Math.abs(x) <= SAFE_RADIUS && Math.abs(y) <= SAFE_RADIUS) continue;
      const h = hashCell((seed | 0) ^ 0x6a17e5, x, y);
      if (h % 13 !== 0) continue;
      const variant = SCATTER_KINDS[(h >>> 8) % SCATTER_KINDS.length];
      const wx = x + (((h >>> 12) & 7) - 3.5) * 0.055;
      const wz = y + (((h >>> 16) & 7) - 3.5) * 0.055;
      addAnchor(anchors, {
        id: `dusk:scatter:${x},${y}`, kind: "scatter", variant,
        wx, wz, x: wx - cx, z: wz - cz, gy: gyAt(wx, wz), w: 1, d: 1,
        h: variant === "dead-tree" || variant === "cypress" ? 2.4
          : variant === "lantern" ? 1.7 : variant === "skeleton" ? 0.35 : 0.9,
        yaw: ((h >>> 20) & 15) * 0.19, scale: 0.82 + ((h >>> 24) & 3) * 0.08,
        taper: edgeTaper(wx, wz, x0, y0, width, height),
      });
    }
  }
  for (let i = 0; i < anchors.lanterns.n; i++) {
    const next = anchors.lanterns[(i + 1) % anchors.lanterns.n];
    anchors.lanterns[i].nextId = anchors.lanterns.n > 1 ? next.id : "";
  }
  return anchors;
}

export function writeDuskHorizon(pool, seed, cx, cz, horizonColor, focusX = cx, focusZ = cz) {
  if (!pool) return;
  pool.begin();
  const centerX = focusX - cx, centerZ = focusZ - cz;
  // Two staggered overlapping rings keyed only by (seed, ring, i) — never by
  // moving world coords — so hills stay rock-steady as the window streams.
  const rings = [
    { count: 18, baseR: 37.5, jitter: 0.9, heightScale: 0.72, taper: 0.74, widthMul: 1.25, phase: 0 },
    { count: 18, baseR: 44.5, jitter: 1.1, heightScale: 0.96, taper: 0.54, widthMul: 1.35, phase: Math.PI / 18 },
  ];
  for (let ringIdx = 0; ringIdx < rings.length; ringIdx++) {
    const ring = rings[ringIdx];
    for (let i = 0; i < ring.count; i++) {
      const h = hashCell((seed | 0) ^ 0x71c5, i + ringIdx * 64, ringIdx + 1);
      const angle = (i / ring.count) * Math.PI * 2 + ring.phase + (((h >>> 8) % 5) - 2) * 0.025;
      const radius = ring.baseR + (h % 5) * ring.jitter;
      const band = (i + ringIdx) % 3;
      const [mound] = collapseHillTemplate(hillTemplate((seed + i * 37 + ringIdx * 193) | 0, band, ring.heightScale, 1));
      if (!mound) continue;
      pool.pushTaperedBox(
        centerX + Math.cos(angle) * radius, mound.y + mound.sy / 2 - 0.35,
        centerZ + Math.sin(angle) * radius,
        mound.sx * ring.widthMul, mound.sy, mound.sz * 1.15,
        mound.c, -angle + (mound.ry || 0), ring.taper, horizonColor,
      );
    }
  }
  pool.commit();
  if (pool.mesh) pool.mesh.visible = pool.count > 0;
}

export function writeDuskMist(pool, anchors, horizonColor) {
  if (!pool) return;
  pool.begin();
  const banks = anchors?.mist;
  for (let i = 0; banks && i < banks.n; i++) {
    const a = banks[i];
    const alongX = a.axis !== "z";
    pool.pushTaperedBox(
      a.x, (a.y || 0) + 0.24, a.z,
      alongX ? a.width || 8 : a.depth || 2, 0.42, alongX ? a.depth || 2 : a.width || 8,
      "#8f849b", a.ry || 0, 0.9, horizonColor,
    );
  }
  pool.commit();
  if (pool.mesh) pool.mesh.visible = pool.count > 0;
}

/** Draw the streamed anchors into the shared sandbox solid/glow pools. */
export function writeDuskKit(ctx) {
  const { game, anchors, cx = 0, cz = 0, horizonColor, solidPool, glowPool,
    horizonPool, mistPool, focusX = cx, focusZ = cz } = ctx;
  const arch = game.renderArch || game.arch;
  const active = game.env.theme === "DUSK" && game.sandbox
    && arch?.dusk?.style === "valley-graveyard";
  if (!active) return;

  solidPool.begin();
  glowPool.begin();
  const put = (a, ox, oy, oz, sx, sy, sz, color, localYaw = 0) => {
    const baseYaw = a.yaw || 0;
    const cos = Math.cos(baseYaw), sin = Math.sin(baseYaw);
    const rx = ox * cos + oz * sin;
    const rz = -ox * sin + oz * cos;
    return solidPool.pushTaperedBox(a.x + rx, (a.gy || 0) + oy, a.z + rz, sx, sy, sz,
      color, baseYaw + localYaw, a.taper ?? 1, horizonColor);
  };
  const glow = (a, ox, oy, oz, sx, sy, sz, color = String(P.AMBER), localYaw = 0) => {
    const baseYaw = a.yaw || 0;
    const cos = Math.cos(baseYaw), sin = Math.sin(baseYaw);
    const rx = ox * cos + oz * sin;
    const rz = -ox * sin + oz * cos;
    return glowPool.pushTaperedBox(a.x + rx, (a.gy || 0) + oy, a.z + rz, sx, sy, sz,
      color, baseYaw + localYaw, a.taper ?? 1, horizonColor, true);
  };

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
      case "dead-tree":
        put(a, 0, 0.75 * s, 0, 0.20 * s, 1.50 * s, 0.20 * s, P.TIMBER);
        put(a, -0.30 * s, 1.18 * s, 0, 0.70 * s, 0.13 * s, 0.13 * s, P.TIMBER, 0.55);
        put(a, 0.28 * s, 1.42 * s, 0, 0.62 * s, 0.12 * s, 0.12 * s, P.TIMBER, -0.65);
        put(a, 0, 0.10, 0, 0.70 * s, 0.16, 0.60 * s, P.MOSS_D);
        break;
      case "cypress":
        put(a, 0, 0.65 * s, 0, 0.18 * s, 1.30 * s, 0.18 * s, P.TIMBER);
        for (let level = 0; level < 4; level++) {
          const y = (0.75 + level * 0.42) * s;
          const width = (0.92 - level * 0.17) * s;
          put(a, 0, y, 0, width, 0.58 * s, width, level % 2 ? P.CYPRESS : P.CYPRESS_L);
        }
        break;
      case "skeleton":
        // Articulated flat bone skeleton lying directly on the mossy ground
        // (no rectangular slab underneath); all parts rotate rigidly with a.yaw.
        put(a, 0, 0.06 * s, -0.44 * s, 0.24 * s, 0.11 * s, 0.26 * s, P.STONE_L);
        put(a, 0, 0.04 * s, -0.30 * s, 0.15 * s, 0.06 * s, 0.12 * s, P.BONE);
        put(a, -0.055 * s, 0.12 * s, -0.46 * s, 0.055 * s, 0.02, 0.055 * s, P.PLUM_D);
        put(a, 0.055 * s, 0.12 * s, -0.46 * s, 0.055 * s, 0.02, 0.055 * s, P.PLUM_D);
        put(a, 0, 0.045 * s, 0.02 * s, 0.065 * s, 0.055 * s, 0.52 * s, P.BONE);
        put(a, 0, 0.055 * s, -0.15 * s, 0.34 * s, 0.05 * s, 0.055 * s, P.BONE);
        put(a, 0, 0.055 * s, -0.04 * s, 0.38 * s, 0.05 * s, 0.055 * s, P.BONE);
        put(a, 0, 0.055 * s, 0.07 * s, 0.30 * s, 0.05 * s, 0.055 * s, P.BONE);
        put(a, 0, 0.045 * s, 0.24 * s, 0.26 * s, 0.055 * s, 0.09 * s, P.BONE);
        put(a, -0.28 * s, 0.04 * s, -0.01 * s, 0.065 * s, 0.05 * s, 0.42 * s, P.BONE, 0.34);
        put(a, 0.28 * s, 0.04 * s, -0.01 * s, 0.065 * s, 0.05 * s, 0.42 * s, P.BONE, -0.34);
        put(a, -0.14 * s, 0.04 * s, 0.48 * s, 0.07 * s, 0.055 * s, 0.44 * s, P.BONE, 0.16);
        put(a, 0.14 * s, 0.04 * s, 0.48 * s, 0.07 * s, 0.055 * s, 0.44 * s, P.BONE, -0.16);
        break;
      case "fence":
      case "iron-fence": {
        const alongZ = d > w;
        const span = Math.max(w, d);
        const railYaw = alongZ ? Math.PI / 2 : 0;
        const half = span * 0.42;
        for (const t of [-half, 0, half]) {
          put(a, alongZ ? 0 : t, 0.38 * s, alongZ ? t : 0, 0.08 * s, 0.76 * s, 0.08 * s, P.IRON);
        }
        put(a, 0, 0.28 * s, 0, span * 0.94, 0.07 * s, 0.07 * s, P.IRON_L, railYaw);
        put(a, 0, 0.58 * s, 0, span * 0.94, 0.07 * s, 0.07 * s, P.IRON_L, railYaw);
        break;
      }
      case "wall":
      case "low-wall": {
        const alongZ = d > w;
        const span = Math.max(w, d);
        const wallYaw = alongZ ? Math.PI / 2 : 0;
        put(a, 0, 0.20 * s, 0, span * 0.96, 0.40 * s, 0.34 * s, P.STONE_D, wallYaw);
        put(a, 0, 0.43 * s, 0, span * 0.88, 0.10 * s, 0.30 * s, P.MOSS, wallYaw);
        put(a, alongZ ? 0.02 : -span * 0.26, 0.48 * s, alongZ ? -span * 0.26 : 0.02, 0.22 * s, 0.08 * s, 0.24 * s, P.MOSS_L, wallYaw);
        break;
      }
      case "mausoleum":
      case "crypt":
        put(a, 0, 0.08, 0, w * 0.94, 0.16, d * 0.94, P.STONE_D);
        put(a, 0, 0.52 * s, 0, w * 0.78, 0.88 * s, d * 0.78, P.STONE);
        put(a, 0, 1.02 * s, 0, w * 0.90, 0.16 * s, d * 0.90, P.ROOF);
        put(a, 0, 1.32 * s, 0, 0.12 * s, 0.48 * s, 0.12 * s, P.STONE_L);
        put(a, 0, 1.40 * s, 0, 0.34 * s, 0.10 * s, 0.12 * s, P.STONE_L);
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
        glow(a, 0, 1.05 * s, d * 0.40, 0.18 * s, 0.32 * s, 0.06, P.WINDOW);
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
  solidPool.commit();
  glowPool.commit();
  writeDuskMist(mistPool, anchors, horizonColor);
  writeDuskHorizon(horizonPool, game.seed, cx, cz, horizonColor, focusX, focusZ);
}
