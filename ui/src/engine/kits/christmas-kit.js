// Extracted alpine Christmas-market sandbox kit writer (chalet, stall,
// station, pine/fir/greatfir, woodshed, fence) consuming InstancedPool.

import { hashCell } from "../../sandbox.js";
import { createFairyAnimator } from "../fairy-lights.js";

const SNOW = "#f1f5f9";
const SPRUCE = "#166534";
const SPRUCE_D = "#0f3d24";
const SPRUCE_L = "#1f7a44";
const TIMBER = "#6b442a";
const TIMBER_D = "#4a2f1d";
const TIMBER_L = "#8a5a37";
const PLASTER = "#e6d8c2";
const COTTAGE = ["#e6d8c2", "#c9705a", "#7f9c7a", "#8fa8bd", "#e3c98a", "#b5736a"];
const CRIMSON = "#dc2626";
const AMBER = "#fbbf24";
const GOLD = "#fcd34d";
const STONE_D = "#39434c";
const STONE = "#4a5560";
const GINGER = "#9c5a2c";
const GINGER_D = "#7a421e";
const FAIRY_CYCLE = ["#ef4444", "#fbbf24", "#22c55e", "#3b82f6"];
const FAIRY_WIRE = "#2b2118";

export const XMAS_KIT_FACADES = new Set([
  "chalet", "gingerhouse", "workshop", "stall", "station", "pine", "greatfir", "fir", "woodshed", "fence",
]);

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
 *   fairyPool: any,
 *   fairyHalo: any,
 *   scratchColor: any,
 *   christmasAnchors: any,
 * }} ctx
 */
export function writeChristmasKit(ctx) {
  const { game, structSlots, structSlotCount, cx, cz, horizonColor, solidPool, glowPool,
    fairyPool, fairyHalo, scratchColor, christmasAnchors } = ctx;
  const xmasKitOn = game.env.theme === "CHRISTMAS" &&
    !!(game.arch && game.arch.christmas && game.arch.christmas.style === "alpine-market");
  // The shared garden pools also carry the ARCTIC kit; writeGardenKit owns
  // clearing them when no kit is active.
  if (!xmasKitOn) return;

  solidPool.begin();
  glowPool.begin();
  if (fairyPool) {
    fairyPool.begin();
    if (fairyHalo) fairyHalo.begin();
  }

  const put = (px, py, pz, sx, sy, sz, col, yaw, taper) =>
    solidPool.pushTaperedBox(px, py, pz, sx, sy, sz, col, yaw, taper, horizonColor);
  const putGlow = (px, py, pz, sx, sy, sz, col, taper) =>
    glowPool.pushTaperedBox(px, py, pz, sx, sy, sz, col, 0, taper, horizonColor, true);
  // issue #251 — window glow that breathes: record the fog-blended base colour
  // at write time so the renderer can modulate it per frame without
  // re-deriving the pool's taper/horizon blend (same formula as pushTaperedBox).
  const warmWindows = [];
  const writeAnchor = (list, values) => {
    if (!list || list.n >= list.length) return;
    Object.assign(list[list.n++], values);
  };
  const putWarmGlow = (px, py, pz, sx, sy, sz, col, taper) => {
    if (!glowPool.pushTaperedBox(px, py, pz, sx, sy, sz, col, 0, taper, horizonColor, true)) return;
    scratchColor.set(col).multiplyScalar(0.5 + 0.5 * taper);
    if (taper < 1 && horizonColor) scratchColor.lerp(horizonColor, 1 - taper);
    warmWindows.push({
      instance: glowPool.count - 1,
      r: scratchColor.r, g: scratchColor.g, b: scratchColor.b,
      phase: (px * 0.7 + pz * 1.3) % 6.283185307179586,
    });
  };
  const fairyParts = [];
  const putFairy = (px, py, pz, sx, sy, sz, col, yaw = 0, pitch = 0, kind = "bulb") => {
    if (!fairyPool || !fairyPool.pushBox(px, py, pz, sx, sy, sz, col, 0, yaw, pitch)) return;
    const haloIndex = kind !== "wire" && fairyHalo ? fairyHalo.add(px, py, pz, col) : -1;
    fairyParts.push({
      kind, instance: fairyPool.count - 1, color: col, haloIndex,
      x: px, y: py, z: pz,
    });
  };
  const putFairyWire = (a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const length = Math.max(0.04, Math.hypot(dx, dy, dz));
    putFairy((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2,
      length, 0.035, 0.035, FAIRY_WIRE,
      Math.atan2(-dz, dx), Math.atan2(dy, Math.hypot(dx, dz)), "wire");
  };
  const snowCap = (px, py, pz, sx, sz, taper) => put(px, py, pz, sx, 0.10, sz, SNOW, 0, taper);
  const putCandyCane = (px, gy, pz, tp) => {
    put(px, gy + 0.12, pz, 0.10, 0.24, 0.10, CRIMSON, 0, tp);
    put(px, gy + 0.36, pz, 0.10, 0.24, 0.10, SNOW, 0, tp);
    put(px, gy + 0.60, pz, 0.10, 0.24, 0.10, CRIMSON, 0, tp);
    put(px + 0.08, gy + 0.74, pz, 0.18, 0.10, 0.10, SNOW, 0, tp);
    put(px + 0.16, gy + 0.68, pz, 0.10, 0.12, 0.10, CRIMSON, 0, tp);
  };
  const putEaveLights = (cx0, y, z, span, n, tp) => {
    if (!fairyPool) {
      put(cx0, y + 0.07, z, span * 0.92, 0.03, 0.03, FAIRY_WIRE, 0, tp);
      for (let i = 0; i < n; i++) {
        const lx = cx0 - span * 0.44 + (span * 0.88 * i) / Math.max(1, n - 1);
        putGlow(lx, y, z, 0.09, 0.09, 0.09, FAIRY_CYCLE[i % FAIRY_CYCLE.length], tp);
      }
      return;
    }
    putFairy(cx0, y + 0.07, z, span * 0.92, 0.035, 0.035, FAIRY_WIRE, 0, 0, "wire");
    for (let i = 0; i < n; i++) {
      const lx = cx0 - span * 0.44 + (span * 0.88 * i) / Math.max(1, n - 1);
      putFairy(lx, y, z, 0.11, 0.11, 0.11, FAIRY_CYCLE[i % FAIRY_CYCLE.length]);
    }
  };
  const putFairyTreeLights = (ccx, ccz, s, treeW, trunkH, crownH, isGreat) => {
    const count = isGreat ? 24 : 12;
    let previous = null;
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      const angle = t * Math.PI * 2 * (isGreat ? 3.25 : 2.25) + 0.35;
      const radius = treeW * (0.46 - t * 0.27);
      const point = {
        x: ccx + Math.cos(angle) * radius,
        y: s.gy + trunkH + crownH * (0.14 + t * 0.72),
        z: ccz + Math.sin(angle) * radius,
      };
      const size = isGreat ? 0.15 : 0.11;
      putFairy(point.x, point.y, point.z, size, size, size, FAIRY_CYCLE[i % FAIRY_CYCLE.length]);
      if (previous) putFairyWire(previous, point);
      previous = point;
    }
    if (!isGreat) return;
    const starY = s.gy + s.height + 0.08;
    putFairy(ccx, starY, ccz, 0.30, 0.30, 0.30, GOLD);
    putFairy(ccx, starY + 0.06, ccz, 0.62, 0.12, 0.12, GOLD);
    putFairy(ccx, starY + 0.06, ccz, 0.12, 0.12, 0.62, GOLD);
  };
  const putMiniReindeer = (rx, gy, rz, tp) => {
    put(rx - 0.10, gy + 0.14, rz + 0.16, 0.07, 0.28, 0.07, TIMBER_D, 0, tp);
    put(rx + 0.10, gy + 0.14, rz + 0.16, 0.07, 0.28, 0.07, TIMBER_D, 0, tp);
    put(rx - 0.10, gy + 0.14, rz - 0.16, 0.07, 0.28, 0.07, TIMBER_D, 0, tp);
    put(rx + 0.10, gy + 0.14, rz - 0.16, 0.07, 0.28, 0.07, TIMBER_D, 0, tp);
    put(rx, gy + 0.36, rz, 0.28, 0.22, 0.48, TIMBER, 0, tp);
    put(rx, gy + 0.56, rz + 0.22, 0.18, 0.22, 0.22, TIMBER, 0, tp);
    put(rx, gy + 0.58, rz + 0.36, 0.08, 0.08, 0.08, CRIMSON, 0, tp);
    put(rx - 0.08, gy + 0.74, rz + 0.20, 0.05, 0.18, 0.05, TIMBER_D, 0, tp);
    put(rx + 0.08, gy + 0.74, rz + 0.20, 0.05, 0.18, 0.05, TIMBER_D, 0, tp);
  };

  for (let t = 0; t < structSlotCount; t++) {
    const s = structSlots[t];
    if (!XMAS_KIT_FACADES.has(s.facade)) continue;
    const ccx = s.ax + (s.fw - 1) / 2 - cx, ccz = s.ay + (s.fh - 1) / 2 - cz;
    const tp = s.taper;
    const hs = hashCell(game.seed ^ 0x2c0d15e5, s.ax, s.ay);
    const W = s.fw * 0.94, D = s.fh * 0.94, H = s.height;

    if (s.facade === "chalet") {
      const wallH = H * 0.52;
      put(ccx, s.gy + 0.06, ccz, W + 0.20, 0.12, D + 0.16, STONE_D, 0, tp);
      put(ccx, s.gy + 0.12 + wallH / 2, ccz, W * 0.88, wallH, D * 0.88, COTTAGE[hs % COTTAGE.length], 0, tp);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          put(ccx + sx * W * 0.44, s.gy + 0.12 + wallH / 2, ccz + sz * D * 0.44, 0.10, wallH, 0.10, TIMBER_D, 0, tp);
        }
      }
      put(ccx, s.gy + 0.12 + wallH + 0.06, ccz, W + 0.30, 0.10, D + 0.26, TIMBER_L, 0, tp);
      const rBase = s.gy + 0.12 + wallH + 0.12;
      put(ccx, rBase + 0.08, ccz, W + 0.40, 0.16, D + 0.36, TIMBER_D, 0, tp);
      put(ccx, rBase + 0.24, ccz, W * 0.74, 0.16, D * 0.70, TIMBER_D, 0, tp);
      put(ccx, rBase + 0.40, ccz, W * 0.42, 0.14, D * 0.44, TIMBER_D, 0, tp);
      snowCap(ccx, rBase + 0.18, ccz, W + 0.36, D + 0.32, tp);
      snowCap(ccx, rBase + 0.34, ccz, W * 0.72, D * 0.68, tp);
      snowCap(ccx, rBase + 0.50, ccz, W * 0.40, D * 0.42, tp);
      const chOx = ((hs & 1) ? -1 : 1) * W * 0.28;
      const chOz = ((hs & 2) ? -1 : 1) * D * 0.22;
      put(ccx + chOx, rBase + 0.30, ccz + chOz, 0.22, 0.44, 0.22, STONE, 0, tp);
      snowCap(ccx + chOx, rBase + 0.54, ccz + chOz, 0.20, 0.20, tp);
      put(ccx, s.gy + 0.12 + wallH * 0.38, ccz + D * 0.45, 0.36, wallH * 0.68, 0.08, CRIMSON, 0, tp);
      put(ccx, s.gy + 0.12 + wallH * 0.74, ccz + D * 0.46, 0.52, 0.07, 0.10, SNOW, 0, tp);
      put(ccx, s.gy + 0.06, ccz + D * 0.50, 0.44, 0.06, 0.22, SNOW, 0, tp);
      const winY = s.gy + 0.12 + wallH * 0.50;
      const winZ = ccz + D * 0.46;
      const winOx = W * 0.26;
      putWarmGlow(ccx - winOx, winY, winZ, 0.28, 0.26, 0.06, AMBER, tp);
      putWarmGlow(ccx + winOx, winY, winZ, 0.28, 0.26, 0.06, AMBER, tp);
      putWarmGlow(ccx - W * 0.45, winY, ccz, 0.06, 0.22, 0.22, AMBER, tp);
      putWarmGlow(ccx + W * 0.45, winY, ccz, 0.06, 0.22, 0.22, AMBER, tp);
      put(ccx - winOx, winY, winZ + 0.02, 0.32, 0.30, 0.04, TIMBER, 0, tp);
      put(ccx + winOx, winY, winZ + 0.02, 0.32, 0.30, 0.04, TIMBER, 0, tp);
      putEaveLights(ccx, s.gy + 0.12 + wallH + 0.04, ccz + D * 0.52, W, 4, tp);
      writeAnchor(christmasAnchors?.chalets, {
        x: ccx, z: ccz, gy: s.gy, doorZ: ccz + 1.2,
        roofY: rBase + 0.55,
        chimneyX: ccx + chOx, chimneyY: rBase + 0.59, chimneyZ: ccz + chOz,
        hasChimney: true,
      });
      continue;
    }

    if (s.facade === "gingerhouse") {
      const wallH = H * 0.52;
      put(ccx, s.gy + 0.06, ccz, W + 0.22, 0.12, D + 0.18, SNOW, 0, tp);
      put(ccx, s.gy + 0.12 + wallH / 2, ccz, W * 0.88, wallH, D * 0.88, GINGER, 0, tp);
      // Piped white-icing corner columns and eave trim
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          put(ccx + sx * W * 0.44, s.gy + 0.12 + wallH / 2, ccz + sz * D * 0.44, 0.12, wallH, 0.12, SNOW, 0, tp);
        }
      }
      put(ccx, s.gy + 0.12 + wallH + 0.06, ccz, W + 0.32, 0.10, D + 0.28, SNOW, 0, tp);
      const rBase = s.gy + 0.12 + wallH + 0.12;
      put(ccx, rBase + 0.08, ccz, W + 0.42, 0.16, D + 0.38, GINGER_D, 0, tp);
      put(ccx, rBase + 0.24, ccz, W * 0.74, 0.16, D * 0.70, GINGER_D, 0, tp);
      put(ccx, rBase + 0.40, ccz, W * 0.42, 0.14, D * 0.44, GINGER_D, 0, tp);
      snowCap(ccx, rBase + 0.18, ccz, W + 0.38, D + 0.34, tp);
      snowCap(ccx, rBase + 0.34, ccz, W * 0.72, D * 0.68, tp);
      snowCap(ccx, rBase + 0.50, ccz, W * 0.40, D * 0.42, tp);
      // Gumdrop candy buttons along the frosted roof
      const drops = [CRIMSON, SPRUCE_L, GOLD, CRIMSON];
      for (let g = 0; g < 4; g++) {
        const gx = ccx - W * 0.30 + g * W * 0.20;
        put(gx, rBase + 0.26, ccz + D * 0.34, 0.14, 0.12, 0.14, drops[g], 0, tp);
      }
      // Chimney with frosting cap
      const chOx = ((hs & 1) ? -1 : 1) * W * 0.26;
      put(ccx + chOx, rBase + 0.32, ccz - D * 0.16, 0.24, 0.48, 0.24, GINGER_D, 0, tp);
      snowCap(ccx + chOx, rBase + 0.58, ccz - D * 0.16, 0.28, 0.28, tp);
      // Door + peppermint candy-cane door posts
      put(ccx, s.gy + 0.12 + wallH * 0.36, ccz + D * 0.45, 0.38, wallH * 0.66, 0.08, CRIMSON, 0, tp);
      put(ccx, s.gy + 0.12 + wallH * 0.72, ccz + D * 0.46, 0.50, 0.08, 0.10, SNOW, 0, tp);
      putCandyCane(ccx - 0.34, s.gy + 0.08, ccz + D * 0.52, tp);
      putCandyCane(ccx + 0.30, s.gy + 0.08, ccz + D * 0.52, tp);
      // Glowing warm windows + eave string lights
      const winY = s.gy + 0.12 + wallH * 0.52;
      const winZ = ccz + D * 0.46;
      const winOx = W * 0.28;
      putWarmGlow(ccx - winOx, winY, winZ, 0.26, 0.26, 0.06, AMBER, tp);
      putWarmGlow(ccx + winOx, winY, winZ, 0.26, 0.26, 0.06, AMBER, tp);
      put(ccx - winOx, winY, winZ + 0.02, 0.32, 0.32, 0.04, SNOW, 0, tp);
      put(ccx + winOx, winY, winZ + 0.02, 0.32, 0.32, 0.04, SNOW, 0, tp);
      putEaveLights(ccx, s.gy + 0.12 + wallH + 0.04, ccz + D * 0.52, W, 5, tp);
      writeAnchor(christmasAnchors?.chalets, {
        x: ccx, z: ccz, gy: s.gy, doorZ: ccz + 1.2,
        roofY: rBase + 0.55,
        chimneyX: ccx + chOx, chimneyY: rBase + 0.63, chimneyZ: ccz - D * 0.16,
        hasChimney: true,
      });
      continue;
    }

    if (s.facade === "workshop") {
      const wallH = H * 0.54;
      put(ccx, s.gy + 0.08, ccz, W + 0.24, 0.16, D + 0.20, STONE_D, 0, tp);
      put(ccx, s.gy + 0.16 + wallH / 2, ccz, W * 0.90, wallH, D * 0.86, TIMBER, 0, tp);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          put(ccx + sx * W * 0.45, s.gy + 0.16 + wallH / 2, ccz + sz * D * 0.43, 0.12, wallH, 0.12, TIMBER_D, 0, tp);
        }
      }
      const rBase = s.gy + 0.16 + wallH + 0.06;
      put(ccx, rBase + 0.10, ccz, W + 0.44, 0.18, D + 0.38, CRIMSON, 0, tp);
      put(ccx, rBase + 0.28, ccz, W * 0.68, 0.16, D * 0.64, CRIMSON, 0, tp);
      snowCap(ccx, rBase + 0.20, ccz, W + 0.40, D + 0.34, tp);
      snowCap(ccx, rBase + 0.38, ccz, W * 0.66, D * 0.62, tp);
      // Warm workshop windows + glowing eave lights
      const winY = s.gy + 0.16 + wallH * 0.50;
      for (let w = -1; w <= 1; w += 2) {
        putWarmGlow(ccx + w * W * 0.26, winY, ccz + D * 0.44, 0.32, 0.28, 0.06, GOLD, tp);
        put(ccx + w * W * 0.26, winY, ccz + D * 0.46, 0.36, 0.32, 0.04, TIMBER_D, 0, tp);
      }
      putEaveLights(ccx, s.gy + 0.16 + wallH + 0.02, ccz + D * 0.50, W, 5, tp);
      // Outdoor toy workshop bench out front with wrapped toys + lantern
      const bz = ccz + D * 0.56;
      put(ccx - 0.32, s.gy + 0.18, bz, 0.08, 0.36, 0.08, TIMBER_D, 0, tp);
      put(ccx + 0.32, s.gy + 0.18, bz, 0.08, 0.36, 0.08, TIMBER_D, 0, tp);
      put(ccx, s.gy + 0.38, bz, 0.82, 0.08, 0.34, TIMBER_L, 0, tp);
      put(ccx - 0.22, s.gy + 0.48, bz, 0.16, 0.14, 0.16, CRIMSON, 0, tp);
      put(ccx + 0.02, s.gy + 0.47, bz, 0.14, 0.12, 0.14, SPRUCE_L, 0, tp);
      putGlow(ccx + 0.26, s.gy + 0.50, bz, 0.10, 0.14, 0.10, AMBER, tp);
      writeAnchor(christmasAnchors?.chalets, {
        x: ccx, z: ccz, gy: s.gy, doorZ: ccz + 1.2,
        roofY: rBase + 0.43,
        chimneyX: ccx, chimneyY: null, chimneyZ: ccz,
        hasChimney: false,
      });
      continue;
    }

    if (s.facade === "stall") {
      const bodyH = H * 0.40;
      put(ccx, s.gy + bodyH / 2, ccz, W * 0.90, bodyH, D * 0.90, TIMBER, 0, tp);
      put(ccx, s.gy + bodyH + 0.05, ccz, W * 0.96, 0.08, D * 0.96, TIMBER_L, 0, tp);
      put(ccx, s.gy + bodyH * 0.6, ccz - D * 0.42, W * 0.86, bodyH * 0.8, 0.08, TIMBER_D, 0, tp);
      const postH = H * 0.72;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          put(ccx + sx * W * 0.42, s.gy + postH / 2, ccz + sz * D * 0.42, 0.08, postH, 0.08, TIMBER, 0, tp);
        }
      }
      const canopyY = s.gy + postH + 0.06;
      const stripeW = (W + 0.20) / 5;
      for (let i = 0; i < 5; i++) {
        const c = (i & 1) ? CRIMSON : SNOW;
        const sx0 = ccx - (W + 0.20) / 2 + stripeW * (i + 0.5);
        put(sx0, canopyY, ccz, stripeW * 0.92, 0.07, D + 0.24, c, 0, tp);
        if (!(i & 1)) snowCap(sx0, canopyY + 0.05, ccz, stripeW * 0.88, D + 0.20, tp);
      }
      const goodsCols = [CRIMSON, GOLD, SPRUCE_L, PLASTER];
      for (let g = 0; g < 4; g++) {
        const gx = ccx - W * 0.28 + g * W * 0.20;
        put(gx, s.gy + bodyH + 0.14, ccz, 0.18, 0.14, 0.18, goodsCols[g], 0, tp);
      }
      putEaveLights(ccx, canopyY - 0.05, ccz + D * 0.52, W, 3, tp);
      if ((hs & 1) === 0) putCandyCane(ccx + W * 0.46, s.gy, ccz + D * 0.44, tp);
      writeAnchor(christmasAnchors?.stalls, {
        x: ccx, z: ccz, gy: s.gy, facing: 0,
        awningY: canopyY + 0.10, phase: (s.ax * 17 + s.ay * 31) % 1000,
      });
      continue;
    }

    if (s.facade === "station") {
      const wallH = H * 0.48;
      put(ccx, s.gy + 0.08, ccz, W + 0.50, 0.16, D + 0.50, STONE_D, 0, tp);
      put(ccx, s.gy + 0.18, ccz, W + 0.60, 0.06, D + 0.60, TIMBER_L, 0, tp);
      put(ccx, s.gy + 0.20 + wallH / 2, ccz, W * 0.92, wallH, D * 0.88, PLASTER, 0, tp);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          put(ccx + sx * W * 0.46, s.gy + 0.20 + wallH / 2, ccz + sz * D * 0.44, 0.12, wallH, 0.12, TIMBER_D, 0, tp);
        }
      }
      put(ccx, s.gy + 0.20 + wallH + 0.07, ccz, W + 0.56, 0.12, D + 0.52, TIMBER_L, 0, tp);
      const rBase = s.gy + 0.20 + wallH + 0.14;
      put(ccx, rBase + 0.10, ccz, W + 0.50, 0.18, D + 0.46, TIMBER_D, 0, tp);
      put(ccx, rBase + 0.28, ccz, W * 0.60, 0.16, D * 0.60, TIMBER_D, 0, tp);
      snowCap(ccx, rBase + 0.20, ccz, W + 0.46, D + 0.42, tp);
      snowCap(ccx, rBase + 0.38, ccz, W * 0.58, D * 0.58, tp);
      put(ccx, rBase + 0.08, ccz + D * 0.50, W * 0.60, 0.20, 0.06, TIMBER, 0, tp);
      const winY = s.gy + 0.20 + wallH * 0.48;
      const winZ = ccz + D * 0.45;
      for (let w = -1; w <= 1; w++) {
        putWarmGlow(ccx + w * W * 0.28, winY, winZ, 0.24, 0.22, 0.06, AMBER, tp);
        put(ccx + w * W * 0.28, winY, winZ + 0.02, 0.28, 0.26, 0.04, TIMBER, 0, tp);
      }
      putWarmGlow(ccx - W * 0.46, winY, ccz, 0.06, 0.18, 0.18, AMBER, tp);
      putWarmGlow(ccx + W * 0.46, winY, ccz, 0.06, 0.18, 0.18, AMBER, tp);
      const canopyPostH = H * 0.68;
      for (const sx of [-1, 1]) {
        put(ccx + sx * W * 0.36, s.gy + 0.18 + canopyPostH / 2, ccz + D * 0.52, 0.10, canopyPostH, 0.10, TIMBER, 0, tp);
      }
      put(ccx, s.gy + 0.18 + canopyPostH + 0.05, ccz + D * 0.30, W * 0.80, 0.08, D * 0.56, TIMBER_D, 0, tp);
      snowCap(ccx, s.gy + 0.18 + canopyPostH + 0.10, ccz + D * 0.30, W * 0.78, D * 0.54, tp);
      writeAnchor(christmasAnchors?.station, {
        x: ccx, z: ccz, gy: s.gy, kind: "station",
        deckY: s.gy, canopyY: s.gy + H * 0.8,
        signX: ccx, signY: s.gy + H, signZ: ccz,
        berthX: ccx, berthZ: ccz + 1.5, facing: 0,
      });
      continue;
    }

    if (s.facade === "pine" || s.facade === "fir" || s.facade === "greatfir") {
      const isGreat = s.facade === "greatfir";
      const isFir = s.facade === "fir";
      const treeW = Math.min(W, D) * (isGreat ? 0.80 : 0.72);
      const trunkH = H * (isGreat ? 0.18 : 0.14);
      const crownH = H - trunkH;
      put(ccx, s.gy + trunkH / 2, ccz, 0.28, trunkH, 0.28, TIMBER_D, 0, tp);
      const nTiers = 4;
      for (let ti = 0; ti < nTiers; ti++) {
        const frac = ti / nTiers;
        const tierY = s.gy + trunkH + crownH * (frac * 0.90 + 0.10);
        const tierH = crownH / nTiers * 0.88;
        const tierW = treeW * (1.0 - frac * 0.65);
        const col = ti === 0 ? SPRUCE_D : ti === 1 ? SPRUCE : ti === 2 ? SPRUCE_L : SPRUCE;
        put(ccx, tierY + tierH / 2, ccz, tierW, tierH, tierW, col, 0, tp);
        if (ti < 3) {
          put(ccx, tierY + tierH + 0.02, ccz, tierW * 0.90, 0.07, tierW * 0.90, SNOW, 0, tp);
        } else {
          put(ccx, tierY + tierH + 0.06, ccz, tierW * 0.50, 0.10, tierW * 0.50, SNOW, 0, tp);
        }
      }
      if (fairyPool) {
        putFairyTreeLights(ccx, ccz, s, treeW, trunkH, crownH, isGreat);
      } else if (isGreat) {
        const lightY = s.gy + trunkH + crownH * 0.40;
        const lightR = treeW * 0.38;
        for (let li = 0; li < 8; li++) {
          const a = (li / 8) * Math.PI * 2;
          putGlow(ccx + Math.cos(a) * lightR, lightY, ccz + Math.sin(a) * lightR, 0.10, 0.10, 0.10, (li & 1) ? GOLD : AMBER, tp);
        }
        const starY = s.gy + H + 0.08;
        putGlow(ccx, starY, ccz, 0.18, 0.18, 0.18, GOLD, tp);
        putGlow(ccx, starY + 0.06, ccz, 0.40, 0.08, 0.08, GOLD, tp);
        putGlow(ccx, starY + 0.06, ccz, 0.08, 0.08, 0.40, GOLD, tp);
      }
      if (isGreat && christmasAnchors.firs.n < christmasAnchors.firs.length) {
        const fa = christmasAnchors.firs[christmasAnchors.firs.n++];
        fa.x = ccx; fa.z = ccz; fa.gy = s.gy;
        fa.h = H; fa.crownY = s.gy + H * 0.7;
        fa.star = 1; fa.starY = s.gy + H + 0.16; fa.lights = fairyPool ? 24 : 8;
      }
      if (isFir && (hs & 3) === 0) {
        put(ccx + 0.30, s.gy + 0.10, ccz + 0.24, 0.18, 0.18, 0.18, ((hs >>> 2) & 1) ? CRIMSON : SPRUCE_L, 0, tp);
      } else if (isFir && (hs & 7) === 1) {
        putMiniReindeer(ccx + treeW * 0.42, s.gy, ccz + treeW * 0.32, tp);
      }
      continue;
    }

    if (s.facade === "woodshed") {
      const wallH = H * 0.60;
      put(ccx, s.gy + wallH / 2, ccz, W * 0.88, wallH, D * 0.88, TIMBER_D, 0, tp);
      for (let p = 0; p < 3; p++) {
        put(ccx, s.gy + wallH * (0.20 + p * 0.28), ccz + D * 0.45, W * 0.86, 0.04, 0.04, TIMBER, 0, tp);
      }
      put(ccx, s.gy + wallH + 0.06, ccz, W + 0.18, 0.10, D + 0.18, TIMBER, 0, tp);
      snowCap(ccx, s.gy + wallH + 0.12, ccz, W + 0.14, D + 0.14, tp);
      continue;
    }

    if (s.facade === "fence") {
      const axis = s.fw >= s.fh ? 0 : 1;
      const span = axis === 0 ? s.fw : s.fh;
      const railH = s.height * 0.70;
      for (let r = 0; r < 2; r++) {
        put(ccx, s.gy + railH * (0.38 + r * 0.38), ccz,
          axis === 0 ? span * 0.96 : 0.06, 0.06, axis === 0 ? 0.06 : span * 0.96, TIMBER, 0, tp);
      }
      const nPosts = Math.max(2, Math.round(span));
      for (let p = 0; p < nPosts; p++) {
        const frac = p / (nPosts - 1) - 0.5;
        const px = ccx + (axis === 0 ? frac * span * 0.94 : 0);
        const pz = ccz + (axis === 1 ? frac * span * 0.94 : 0);
        put(px, s.gy + railH * 0.50, pz, 0.06, railH, 0.06, TIMBER_D, 0, tp);
        put(px, s.gy + railH + 0.04, pz, 0.05, 0.05, 0.05, SNOW, 0, tp);
      }
    }
  }

  solidPool.commit();
  glowPool.commit();
  // issue #251 — the kit's window glow breathes with the village: hand the
  // renderer the recorded instances (refreshed on every kit write).
  glowPool.mesh.userData = glowPool.mesh.userData || {};
  glowPool.mesh.userData.warmWindows = warmWindows;
  let fairyAnimator = null;
  if (fairyPool) {
    fairyPool.commit();
    if (fairyPool.mesh) {
      fairyPool.mesh.userData = fairyPool.mesh.userData || {};
      fairyPool.mesh.userData.fairyParts = fairyParts;
    }
    if (fairyHalo) fairyHalo.commit();
    if (fairyPool.mesh) {
      fairyAnimator = createFairyAnimator({
        mesh: fairyPool.mesh,
        halo: fairyHalo,
        scratchColor,
        parts: fairyParts,
      });
      fairyPool.mesh.userData.fairyAnimator = fairyAnimator;
    }
  }
  return fairyAnimator;
}
