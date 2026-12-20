import { P } from "./dusk-tables.js";
import { stonePierParts, ironFenceSpanParts, lanternPostParts } from "./dusk-gates.js";

function b(x, y, z, sx, sy, sz, c, extra = {}) {
  return { x, y, z, sx, sy, sz, c, glow: false, rx: 0, ry: 0, rz: 0, ...extra };
}

function hash2(x, z) {
  return ((Math.round(x * 7) * 73856093) ^ (Math.round(z * 7) * 19349663)) >>> 0;
}

/** Fallback satellite graveyard pockets down in the misty valley floor. */
export const DEFAULT_VALLEY_GRAVEYARDS = Object.freeze([
  { x: -42, z: -30, ry: 0.35, s: 1.0 },
  { x: 42, z: -30, ry: -0.30, s: 1.0 },
  { x: -48, z: 24, ry: 0.18, s: 0.92 },
]);

function emitLocal(template, x, y, z, ry, s, out) {
  const cos = Math.cos(ry), sin = Math.sin(ry);
  for (const p of template) {
    const lx = p.x * s, lz = p.z * s;
    out.push({
      ...p,
      x: x + lx * cos + lz * sin,
      y: y + p.y * s,
      z: z - lx * sin + lz * cos,
      sx: p.sx * s,
      sy: p.sy * s,
      sz: p.sz * s,
      ry: ry + (p.ry || 0),
    });
  }
}

/**
 * Rich cliff-edge mossy stonework, hanging sage-moss/ivy curtains, and warm autumn brush
 * spilling over rocky headland ledges (matching dusk_target.jpg).
 */
export function cliffDressingParts(cliffList) {
  const parts = [];
  const ivyColors = ["#4a6354", "#5c755d", "#3c5446", "#647a5d"];
  const autumnColors = ["#8b583d", "#744937", "#9d6b44"];
  for (const part of cliffList) {
    const h = hash2(part.x + part.level * 13, part.z - part.level * 17);
    const dx = part.side === "E" ? 1 : part.side === "W" ? -1 : 0;
    const dz = part.side === "S" ? 1 : part.side === "N" ? -1 : 0;
    const horizontal = part.side === "N" || part.side === "S";
    const outward = (h % 4) * 0.22;

    if (part.level === 0) {
      // Weathered stone retaining ledge tucked along upper headland rim.
      parts.push(b(
        part.x + dx * (outward + 0.18), -0.36, part.z + dz * (outward + 0.18),
        horizontal ? part.sx * 0.92 : 0.42, 0.34, horizontal ? 0.42 : part.sz * 0.92,
        h % 2 ? "#4c4756" : P.STONE_D,
      ));
      // Hanging sage-moss / ivy curtains cascading down the upper cliff edge.
      if (h % 2 === 0) {
        const drop = 1.6 + (h % 4) * 0.85;
        const spread = ((h >>> 4) % 3 - 1) * 0.72;
        parts.push(b(
          part.x + dx * (outward + 0.34) + (horizontal ? spread : 0),
          -drop + 0.08,
          part.z + dz * (outward + 0.34) + (horizontal ? 0 : spread),
          horizontal ? 0.56 : 0.24, drop, horizontal ? 0.24 : 0.56,
          ivyColors[h % ivyColors.length],
        ));
      }
      // Subtle warm autumn brush tufts perched on the cliff rim.
      if (h % 5 === 0) {
        const off = ((h >>> 6) % 3 - 1) * 0.65;
        parts.push(b(
          part.x + dx * (outward - 0.10) + (horizontal ? off : 0),
          0.08,
          part.z + dz * (outward - 0.10) + (horizontal ? 0 : off),
          0.52, 0.38, 0.48, autumnColors[h % autumnColors.length], { ry: (h % 7) * 0.2 },
        ));
      }
    } else if (part.level === 2 && h % 3 === 0) {
      // Mid-cliff trailing ivy strip breaking up vertical strata.
      const drop = 1.4 + (h % 3) * 0.55;
      parts.push(b(
        part.x + dx * (outward + 0.28),
        part.y + part.sy - drop,
        part.z + dz * (outward + 0.28),
        horizontal ? 0.48 : 0.22, drop, horizontal ? 0.22 : 0.48,
        ivyColors[(h >>> 3) % ivyColors.length],
      ));
    }
  }
  return parts;
}

/**
 * 2-3 haunted satellite graveyard plots down on the foggy valley floor (y = -14):
 * leaning headstones, crosses, mossy crypt, broken iron fence runs, and dim lanterns.
 */
export function valleySatelliteGraveyardParts(plots, groundYFn, graveTemplate) {
  const parts = [];
  plots.forEach((plot, idx) => {
    const s = plot.s ?? 1;
    const ry = plot.ry ?? 0;
    const baseY = groundYFn(plot.x, plot.z);
    const local = [];
    // Low mossy burial mound / stone plinth visible emerging through valley mist.
    local.push(b(0, -0.35, 0, 9.2, 0.45, 7.2, "#3f4b44"));
    local.push(b(0, 0.08, 0, 8.6, 0.16, 6.6, P.MOSS_D));
    // Broken crooked wrought-iron fence runs framing two sides with leaning stone piers.
    emitLocal(ironFenceSpanParts(5.6, { curb: true, endPiers: true, height: 1.25, spacing: 0.72 }), -1.1, 0.10, -3.1, 0.03, 1, local);
    emitLocal(ironFenceSpanParts(4.2, { curb: false, endPiers: false, height: 1.15, spacing: 0.75 }), 4.1, 0.10, -0.8, Math.PI / 2 - 0.05, 1, local);
    local.push(...stonePierParts(-4.1, 0.10, 2.9, 1.45, 0.62, 0.06));
    // Mossy valley crypt + leaning headstones & stone crosses.
    emitLocal(graveTemplate("crypt"), -1.8, 0.14, -1.2, 0.08, 1.05, local);
    const spots = [
      [1.2, -1.4, 0.14, 1.0, "cross"],
      [2.6, 0.4, -0.16, 0.95, "headstone"],
      [0.4, 1.2, 0.12, 0.92, "headstone"],
      [-2.1, 1.5, -0.10, 1.05, "cross"],
      [1.9, 1.9, 0.09, 0.90, "headstone"],
    ];
    for (const [gx, gz, gry, gs, kind] of spots) {
      emitLocal(graveTemplate(kind), gx, 0.14, gz, gry, gs, local);
    }
    // Two dim warm graveyard lanterns emerging from the valley fog.
    local.push(...lanternPostParts(-3.8, 0.10, 2.6, 0.95, { tag: "valleyLamps", height: 1.9 }));
    local.push(...lanternPostParts(3.5, 0.10, -2.6, 0.90, { tag: "valleyLamps", height: 1.8 }));
    // Flanking dark cypress / autumn brush silhouette framing the plot.
    local.push(
      b(-4.0, 0.12, -2.2, 0.34, 2.2, 0.34, P.TIMBER),
      b(-4.0, 1.1, -2.2, 1.35, 1.8, 1.35, P.CYPRESS),
      b(-4.0, 2.6, -2.2, 0.85, 1.4, 0.85, "#425849"),
      b(3.2, 0.12, 2.5, 0.95, 0.58, 0.85, idx % 2 ? "#7f5039" : P.MOSS_D),
    );
    emitLocal(local, plot.x, baseY, plot.z, ry, s, parts);
  });
  return parts;
}

/**
 * Enriches the foggy valley cottages into clustered twilight hamlet neighborhoods:
 * cobblestone lanes, autumn/cypress tufts, tiny timber sheds, and cloaked lantern-bearers.
 */
export function valleyHamletClusterParts(valleyRecords) {
  const parts = [];
  const autumnShrub = ["#8f5c3e", "#7a4d3b", "#a36d45", "#566a50"];
  valleyRecords.forEach((home, i) => {
    const h = hash2(home.x, home.z);
    const angle = Math.atan2(home.z, home.x);
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const tx = -sin, tz = cos;
    const ly = home.y;
    // Short cobblestone hamlet lane strip linking cottages inward toward cliff base.
    for (let step = 0; step < 3; step++) {
      const dist = (2.6 + step * 1.9) * home.s;
      parts.push(b(
        home.x - cos * dist + tx * (step % 2 ? 0.25 : -0.20),
        ly - 0.08,
        home.z - sin * dist + tz * (step % 2 ? 0.25 : -0.20),
        1.75, 0.14, 1.45, step % 2 ? "#59545c" : "#666168", { ry: -angle },
      ));
    }
    // Autumn foliage & dark cypress beside each cottage matching dusk_target.jpg.
    parts.push(
      b(home.x - tx * 3.0 * home.s, ly, home.z - tz * 3.0 * home.s, 1.25, 0.82, 1.15, autumnShrub[i % autumnShrub.length], { ry: h * 0.1 }),
      b(home.x + tx * 2.4 * home.s - cos * 1.6, ly, home.z + tz * 2.4 * home.s - sin * 1.6, 0.95, 0.65, 0.90, autumnShrub[(i + 1) % autumnShrub.length], { ry: h * 0.2 }),
    );
    // Tiny gabled timber shed / outbuilding beside every third cottage to create village clusters.
    if (i % 3 === 0) {
      const sx = home.x + tx * 4.2 * home.s;
      const sz = home.z + tz * 4.2 * home.s;
      parts.push(
        b(sx, ly - 0.6, sz, 2.0, 2.1, 1.7, P.STONE_D, { ry: home.ry + 0.12 }),
        b(sx, ly + 1.5, sz, 2.25, 0.28, 1.95, P.ROOF, { ry: home.ry + 0.12 }),
        b(sx + tx * 0.95, ly + 0.72, sz + tz * 0.95, 0.24, 0.28, 0.24, P.AMBER, { glow: true, group: "cottageWindows" }),
      );
    }
  });
  return parts;
}

/** Mossy cobblestone path, warm flanking lamp specks & townsfolk along @terrain's VALLEY_PATHS. */
export function valleyPathParts(pathNodes, groundYFn) {
  const parts = [];
  pathNodes.forEach((node, i) => {
    const py = groundYFn ? groundYFn(node.x, node.z) : node.y;
    const next = pathNodes[i + 1];
    const yaw = next ? Math.atan2(-(next.z - node.z), next.x - node.x) : 0;
    parts.push(b(node.x, py - 0.08, node.z, 2.6, 0.16, 2.2, i % 2 ? "#59545c" : "#666168", { ry: yaw }));
    if (i % 2 === 0) {
      const nx = Math.sin(yaw), nz = Math.cos(yaw);
      parts.push(...lanternPostParts(node.x + nx * 1.65, py, node.z + nz * 1.65, 0.85, { tag: "valleyLamps", height: 1.9 }));
    }
    if (i % 3 === 1) {
      const nx = -Math.sin(yaw), nz = -Math.cos(yaw);
      const px = node.x + nx * 1.15, pz = node.z + nz * 1.15;
      parts.push(
        b(px, py, pz, 0.36, 0.90, 0.32, P.PLUM_D, { group: "townsfolk" }),
        b(px, py + 0.90, pz, 0.24, 0.26, 0.24, P.STONE_D, { group: "townsfolk" }),
        b(px - nx * 0.26, py + 0.50, pz - nz * 0.26, 0.20, 0.22, 0.20, P.GOLD, { glow: true, group: "valleyLamps" }),
      );
    }
  });
  return parts;
}
