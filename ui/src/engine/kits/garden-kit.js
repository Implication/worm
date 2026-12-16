// Extracted Zen-garden sandbox kit writer (torii, teahouse, wall, lantern,
// bamboo, voxel trees, pond flora, taiko-bashi bridges) consuming InstancedPool.

import { THEME_PALETTES } from "../../data.js";
import { hashCell } from "../../sandbox.js";

/**
 * @param {{
 *   game: any,
 *   structSlots: any[],
 *   structSlotCount: number,
 *   cx: number,
 *   cz: number,
 *   horizonColor: any,
 *   solidPool: any,
 *   glowPool: any,
 *   gardenAnchors: any,
 * }} ctx
 */
export function writeZenGardenKit(ctx) {
  const { game, structSlots, structSlotCount, cx, cz, horizonColor, solidPool, glowPool, gardenAnchors } = ctx;
  const cpal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;

  solidPool.begin();
  glowPool.begin();

  const put = (px, py, pz, sx, sy, sz, col, yaw, taper) =>
    solidPool.pushTaperedBox(px, py, pz, sx, sy, sz, col, yaw, taper, horizonColor, {
      baseMul: 0.45, spanMul: 0.55, taperMin: 0.35, taperSpan: 0.65, fadeOnTaper: true,
    });
  const putGlow = (px, py, pz, sx, sy, sz, col, taper) =>
    glowPool.pushTaperedBox(px, py, pz, sx, sy, sz, col, 0, taper, horizonColor, {
      baseMul: 0.5, spanMul: 0.5, fadeOnTaper: false,
    });

  for (let t = 0; t < structSlotCount; t++) {
    const s = structSlots[t];
    const ccx = s.ax + (s.fw - 1) / 2 - cx, ccz = s.ay + (s.fh - 1) / 2 - cz;
    const tp = s.taper;
    const hs = hashCell(game.seed ^ 0x71a3c9, s.ax, s.ay);

    if (s.facade === "pagoda") {
      if (gardenAnchors.pagodas.n < gardenAnchors.pagodas.length) {
        const a = gardenAnchors.pagodas[gardenAnchors.pagodas.n++];
        a.x = ccx; a.z = ccz; a.gy = s.gy; a.fw = s.fw; a.fh = s.fh;
        a.h = s.height; a.taper = tp;
      }
      continue;
    }

    if (s.facade === "teahouse") {
      const W = s.fw * 0.94, D = s.fh * 0.94, H = s.height;
      const wallH = H * 0.56;
      put(ccx, s.gy + 0.12, ccz, W + 0.30, 0.24, D + 0.30, "#58625c", 0, tp);
      put(ccx, s.gy + 0.28, ccz, W + 0.46, 0.09, D + 0.46, "#8b5e3c", 0, tp);
      put(ccx, s.gy + 0.32 + wallH / 2, ccz, W * 0.84, wallH, D * 0.84, "#dcd3be", 0, tp);
      putGlow(ccx, s.gy + 0.32 + wallH * 0.52, ccz, W * 0.87, wallH * 0.62, D * 0.56, "#ffd58a", tp);
      putGlow(ccx, s.gy + 0.32 + wallH * 0.52, ccz, W * 0.56, wallH * 0.62, D * 0.87, "#ffd58a", tp);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          put(ccx + sx * W * 0.43, s.gy + 0.32 + wallH / 2, ccz + sz * D * 0.43, 0.12, wallH, 0.12, "#3d2b1f", 0, tp);
        }
      }
      putGlow(ccx, s.gy + 0.32 + wallH - 0.18, ccz + D * 0.54, 0.15, 0.22, 0.15, "#ff9d3c", tp);
      const rBase = s.gy + 0.32 + wallH;
      put(ccx, rBase + 0.10, ccz, W + 0.80, 0.16, D + 0.80, "#242a32", 0, tp);
      put(ccx, rBase + 0.28, ccz, W + 0.36, 0.20, D + 0.36, "#2c333d", 0, tp);
      put(ccx, rBase + 0.48, ccz, W * 0.82, 0.20, D * 0.82, "#242a32", 0, tp);
      put(ccx, rBase + 0.68, ccz, W * 0.48, 0.18, D * 0.48, "#343c47", 0, tp);
      const alongX = W >= D;
      put(ccx, rBase + 0.82, ccz, alongX ? W * 0.86 : 0.18, 0.12, alongX ? 0.18 : D * 0.86, "#181d24", 0, tp);
      continue;
    }

    if (s.facade === "wall") {
      const axis = s.fw >= s.fh ? 0 : 1;
      const span = axis === 0 ? s.fw : s.fh;
      const H = s.height;
      put(ccx, s.gy + 0.14, ccz, axis === 0 ? span * 0.98 : 0.36, 0.28, axis === 0 ? 0.36 : span * 0.98, "#58625c", 0, tp);
      if (span >= 3 && (hs & 1)) {
        const off = span * 0.34;
        for (const sgn of [-1, 1]) {
          put(ccx + (axis === 0 ? sgn * off : 0), s.gy + 0.28 + H * 0.40,
            ccz + (axis === 1 ? sgn * off : 0),
            axis === 0 ? span * 0.28 : 0.24, H * 0.80, axis === 0 ? 0.24 : span * 0.28, "#d8cfba", 0, tp);
          put(ccx + (axis === 0 ? sgn * 0.44 : 0), s.gy + H * 0.64,
            ccz + (axis === 1 ? sgn * 0.44 : 0), 0.18, H * 1.28, 0.18, "#4a3222", 0, tp);
        }
        put(ccx, s.gy + H * 1.18, ccz, axis === 0 ? 1.45 : 0.42, 0.14, axis === 0 ? 0.42 : 1.45, "#5c3d28", 0, tp);
        put(ccx, s.gy + H * 1.32, ccz, axis === 0 ? 1.75 : 0.64, 0.16, axis === 0 ? 0.64 : 1.75, "#232930", 0, tp);
      } else {
        put(ccx, s.gy + 0.28 + H * 0.38, ccz,
          axis === 0 ? span * 0.96 : 0.24, H * 0.76, axis === 0 ? 0.24 : span * 0.96, "#d8cfba", 0, tp);
        put(ccx, s.gy + 0.28 + H * 0.80, ccz,
          axis === 0 ? span * 1.06 : 0.44, 0.16, axis === 0 ? 0.44 : span * 1.06, "#242a32", 0, tp);
      }
      continue;
    }

    if (s.facade === "torii") {
      const H = s.height;
      const axis = s.fw >= s.fh ? 0 : 1;
      const span = axis === 0 ? s.fw : s.fh;
      const off = span / 2 - 0.1;
      const verm = cpal.border;
      for (const sgn of [-1, 1]) {
        const px = ccx + (axis === 0 ? sgn * off : 0);
        const pz = ccz + (axis === 1 ? sgn * off : 0);
        put(px, s.gy + 0.13, pz, 0.30, 0.26, 0.30, "#4c5650", 0, tp);
        put(px, s.gy + H / 2 + 0.06, pz, 0.18, H - 0.12, 0.18, verm, 0, tp);
      }
      put(ccx, s.gy + H * 0.68, ccz,
        axis === 0 ? span + 0.26 : 0.14, 0.10, axis === 0 ? 0.14 : span + 0.26, verm, 0, tp);
      put(ccx, s.gy + H - 0.02, ccz,
        axis === 0 ? span + 0.34 : 0.20, 0.09, axis === 0 ? 0.20 : span + 0.34, "#b83226", 0, tp);
      put(ccx, s.gy + H + 0.08, ccz,
        axis === 0 ? span + 0.52 : 0.28, 0.12, axis === 0 ? 0.28 : span + 0.52, "#22272f", 0, tp);
      for (const sgn of [-1, 1]) {
        put(ccx + (axis === 0 ? sgn * (span * 0.5 + 0.26) : 0), s.gy + H + 0.15,
          ccz + (axis === 1 ? sgn * (span * 0.5 + 0.26) : 0),
          0.18, 0.09, 0.28, "#22272f", 0, tp);
      }
      put(ccx, s.gy + H * 0.83, ccz,
        axis === 0 ? 0.20 : 0.14, H * 0.26, axis === 0 ? 0.14 : 0.20, "#2a241d", 0, tp);
      if (gardenAnchors.torii.n < gardenAnchors.torii.length) {
        const a = gardenAnchors.torii[gardenAnchors.torii.n++];
        a.x = ccx; a.z = ccz; a.gy = s.gy; a.axis = axis; a.span = span;
        a.beamY = s.gy + H + 0.14;
        a.phase = ((hs >>> 8) % 1000) / 1000;
      }
      continue;
    }

    if (s.facade === "lantern") {
      const H = s.height;
      const stone = cpal.rock;
      const postH = Math.max(0.22, H * 0.38);
      const platY = s.gy + 0.14 + postH;
      put(ccx, s.gy + 0.07, ccz, 0.56, 0.14, 0.56, "#5c6860", 0, tp);
      put(ccx, s.gy + 0.14 + postH / 2, ccz, 0.18, postH, 0.18, stone, 0, tp);
      put(ccx, platY + 0.04, ccz, 0.48, 0.08, 0.48, "#66736b", 0, tp);
      const fireY = platY + 0.08 + H * 0.11;
      for (const sx of [-0.12, 0.12]) {
        for (const sz of [-0.12, 0.12]) {
          put(ccx + sx, fireY, ccz + sz, 0.055, H * 0.22, 0.055, "#5c6860", 0, tp);
        }
      }
      const kasaY = platY + 0.08 + H * 0.22 + 0.05;
      put(ccx, kasaY, ccz, 0.58, 0.10, 0.58, "#4f5c54", 0, tp);
      put(ccx, kasaY + 0.08, ccz, 0.36, 0.07, 0.36, "#5d6a63", 0, tp);
      put(ccx, kasaY + 0.15, ccz, 0.12, 0.12, 0.12, "#9aa69e", 0, tp);
      if (gardenAnchors.lanterns.n < gardenAnchors.lanterns.length) {
        const a = gardenAnchors.lanterns[gardenAnchors.lanterns.n++];
        a.x = ccx; a.z = ccz; a.gy = s.gy;
        a.fx = ccx; a.fy = fireY; a.fz = ccz;
        a.capY = kasaY + 0.09;
        a.phase = ((hs >>> 8) % 1000) / 1000;
      }
      continue;
    }

    if (s.facade === "bamboo") {
      if (gardenAnchors.bamboos.n < gardenAnchors.bamboos.length) {
        const a = gardenAnchors.bamboos[gardenAnchors.bamboos.n++];
        a.x = ccx; a.z = ccz; a.gy = s.gy; a.h = s.height;
        a.stalks = 3 + (hs & 1);
        a.phase = ((hs >>> 8) % 1000) / 1000 * 6.283;
        for (let k = 0; k < a.stalks && k < 4; k++) {
          a.ox[k] = (((hs >>> (k * 5 + 2)) % 100) / 100 - 0.5) * s.fw * 0.65;
          a.oz[k] = (((hs >>> (k * 5 + 9)) % 100) / 100 - 0.5) * s.fh * 0.65;
        }
      }
      continue;
    }

    const kind = s.facade === "maple" ? 0 : s.facade === "sakura" ? 1 : 2;
    const H = s.height;
    if (kind === 2) {
      put(ccx, s.gy + 0.10, ccz, 0.48, 0.20, 0.48, "#454c46", 0, tp);
      put(ccx, s.gy + 0.22, ccz, 0.38, 0.08, 0.38, "#3a6642", 0, tp);
      put(ccx - 0.04, s.gy + 0.38, ccz, 0.14, 0.32, 0.14, "#543723", 0, tp);
      put(ccx + 0.06, s.gy + 0.58, ccz + 0.04, 0.11, 0.24, 0.11, "#5c3d28", 0, tp);
      put(ccx - 0.22, s.gy + 0.56, ccz + 0.12, 0.46, 0.16, 0.42, "#2a5c37", 0, tp);
      put(ccx + 0.20, s.gy + 0.68, ccz - 0.10, 0.50, 0.18, 0.44, "#347042", 0, tp);
      put(ccx, s.gy + 0.84, ccz, 0.58, 0.20, 0.52, "#3f824e", 0, tp);
      put(ccx + 0.06, s.gy + 0.98, ccz - 0.04, 0.34, 0.14, 0.32, "#52995f", 0, tp);
    } else {
      put(ccx, s.gy + 0.10, ccz, 0.44, 0.20, 0.44, "#422b1c", 0, tp);
      put(ccx + 0.16, s.gy + 0.07, ccz - 0.12, 0.24, 0.14, 0.22, "#4a3222", 0, tp);
      put(ccx, s.gy + H * 0.22, ccz, 0.24, H * 0.40, 0.24, "#543723", 0, tp);
      const lean = ((hs & 1) ? 1 : -1) * 0.10;
      put(ccx + lean, s.gy + H * 0.46, ccz - lean * 0.5, 0.18, H * 0.28, 0.18, "#5c3d28", 0, tp);
      put(ccx + 0.30, s.gy + H * 0.54, ccz + 0.18, 0.38, 0.10, 0.10, "#543723", 0.4, tp);
      put(ccx - 0.28, s.gy + H * 0.56, ccz - 0.20, 0.36, 0.10, 0.10, "#543723", -0.5, tp);

      const cols = kind === 1
        ? ["#f9a8d4", "#fbcfe8", "#f48fb1", "#fce7f3", "#ec7cb3"]
        : ["#c92a22", "#d93829", "#e86a2c", "#a81f18", "#f59e0b"];
      const bw = s.fw > 1 ? 1.55 : 1.15;
      put(ccx, s.gy + H * 0.64, ccz, bw, 0.34, bw, cols[0], 0, tp);
      put(ccx + lean * 0.5, s.gy + H * 0.82, ccz, bw * 0.82, 0.32, bw * 0.82, cols[1], 0, tp);
      put(ccx, s.gy + H * 0.98, ccz, bw * 0.52, 0.24, bw * 0.52, cols[3], 0, tp);
      for (let k = 0; k < 6; k++) {
        const ang = k * 1.047 + (hs & 7) * 0.4;
        const rad = 0.46 + (s.fw > 1 ? 0.26 : 0.14);
        const ox = Math.cos(ang) * rad;
        const oz = Math.sin(ang) * rad;
        const oy = H * (0.58 + (k % 3) * 0.12);
        const sz = 0.44 + ((hs >>> (k * 3 + 2)) % 28) / 100;
        put(ccx + ox, s.gy + oy, ccz + oz, sz, sz * 0.62, sz, cols[k % cols.length], 0, tp);
        if (k % 2 === 0) {
          put(ccx + ox * 1.15, s.gy + oy - 0.26, ccz + oz * 1.15, 0.18, 0.26, 0.18, cols[(k + 2) % cols.length], 0, tp);
        }
      }
      put(ccx + 0.42, s.gy + 0.03, ccz + 0.34, 0.16, 0.03, 0.14, cols[1], 0, tp);
      put(ccx - 0.38, s.gy + 0.03, ccz - 0.28, 0.14, 0.03, 0.16, cols[0], 0, tp);
    }
    if (gardenAnchors.trees.n < gardenAnchors.trees.length) {
      const a = gardenAnchors.trees[gardenAnchors.trees.n++];
      a.x = ccx; a.z = ccz; a.gy = s.gy; a.h = H; a.kind = kind;
    }
  }

  for (let w = 0; w < gardenAnchors.waters.n; w++) {
    const a = gardenAnchors.waters[w];
    const wh = hashCell(game.seed ^ 0x61c88647, Math.round(a.x + cx), Math.round(a.z + cz));
    const r = wh % 100;
    if (r < 40) {
      const lx = a.x + (((wh >>> 8) % 100) / 100 - 0.5) * 0.45;
      const lz = a.z + (((wh >>> 16) % 100) / 100 - 0.5) * 0.45;
      const lsz = 0.34 + ((wh >>> 4) % 4) * 0.07;
      const pCol = (wh & 1) ? "#367343" : "#448a52";
      put(lx, a.gy + 0.13, lz, lsz, 0.035, lsz * 0.85, pCol, 0, 1);
      put(lx + lsz * 0.14, a.gy + 0.13, lz - lsz * 0.14, lsz * 0.72, 0.035, lsz * 0.72, "#2f663b", 0, 1);
      if (r < 14) {
        const lCol = (wh & 2) ? "#fbcfe8" : "#f9a8d4";
        put(lx, a.gy + 0.18, lz, 0.22, 0.08, 0.12, lCol, 0, 1);
        put(lx, a.gy + 0.18, lz, 0.12, 0.08, 0.22, lCol, 0, 1);
        put(lx, a.gy + 0.23, lz, 0.09, 0.08, 0.09, "#fde68a", 0, 1);
      }
    } else if (r < 54) {
      for (let k = 0; k < 3; k++) {
        const rx = a.x + (k - 1) * 0.18;
        const rz = a.z + (k === 1 ? 0.16 : -0.14);
        const rh = 0.45 + ((wh >>> (k * 4 + 3)) % 5) * 0.10;
        put(rx, a.gy + 0.12 + rh * 0.5, rz, 0.055, rh, 0.055, "#4d7c4f", 0, 1);
        if (k === 1) put(rx, a.gy + 0.12 + rh - 0.06, rz, 0.09, 0.16, 0.09, "#6b4423", 0, 1);
      }
    } else if (r < 64) {
      put(a.x, a.gy + 0.14, a.z, 0.44, 0.22, 0.38, "#637068", 0, 1);
      put(a.x + 0.04, a.gy + 0.27, a.z - 0.03, 0.28, 0.09, 0.24, "#3e6e46", 0, 1);
    }
  }

  for (let b = 0; b < gardenAnchors.bridges.n; b++) {
    const a = gardenAnchors.bridges[b];
    const ax = a.axis === 0;
    const wood = "#8f5d38", rail = cpal.border, gold = "#eab308", tp = a.taper;
    put(a.x, a.gy + 0.32, a.z, ax ? 0.56 : 0.78, 0.11, ax ? 0.78 : 0.56, wood, 0, tp);
    for (const sgn of [-1, 1]) {
      put(a.x + (ax ? sgn * 0.44 : 0), a.gy + 0.18, a.z + (ax ? 0 : sgn * 0.44),
        ax ? 0.44 : 0.78, 0.11, ax ? 0.78 : 0.44, "#7a4e2e", 0, tp);
    }
    for (const sgn of [-1, 1]) {
      put(a.x + (ax ? 0 : sgn * 0.35), a.gy + 0.50, a.z + (ax ? sgn * 0.35 : 0),
        ax ? 1.18 : 0.08, 0.08, ax ? 0.08 : 1.18, rail, 0, tp);
      for (const sgn2 of [-1, 1]) {
        const px = a.x + (ax ? sgn2 * 0.52 : sgn * 0.35);
        const pz = a.z + (ax ? sgn * 0.35 : sgn2 * 0.52);
        put(px, a.gy + 0.37, pz, 0.08, 0.24, 0.08, rail, 0, tp);
        put(px, a.gy + 0.56, pz, 0.10, 0.09, 0.10, gold, 0, tp);
      }
    }
  }

  solidPool.commit();
  glowPool.commit();
}
