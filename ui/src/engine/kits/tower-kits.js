// Extracted generic/CYBER sandbox tower, structure, window, rooftop, signage,
// and overhead-cable kit writer consuming InstancedPool.

import { THEME_PALETTES, WEATHER_REGISTRY, sandboxSkin } from "../../data.js";
import { hashCell } from "../../sandbox.js";
import { cyberNeighborhood } from "../../architecture.js";
import { COAT_CODE } from "../../world-ledger.js";

const WIN_COL_CYBER = [0x22d3ee, 0xec4899, 0x9be7ff, 0x22d3ee, 0x6366f1];
const WIN_COL_PURPLE = [0xa855f7, 0xc084fc, 0x818cf8, 0x22d3ee, 0xec4899];
const WIN_COL_YELLOW = [0xf59e0b, 0xfbbf24, 0xfde047, 0x22d3ee];

/**
 * @param {{
 *   ts?: number,
 *   game: any,
 *   tune: any,
 *   volcanoKitOn: boolean,
 *   volcanoKit: any,
 *   cyberCity: boolean,
 *   cx: number,
 *   cz: number,
 *   dummy: any,
 *   tmpColor: any,
 *   sandCapC: any,
 *   sandGlowC: any,
 *   sandWinC: any,
 *   sandStructBody: any,
 *   sandStructEdge: any,
 *   horizonColor: any,
 *   coatTints: any[],
 *   towerSlots: any[],
 *   towerCount: number,
 *   cutMark: Uint8Array,
 *   structSlots: any[],
 *   structSlotCount: number,
 *   structCutMark: Uint8Array,
 *   tallIdxBuf: Int16Array,
 *   gardenKitFacades: Set<string>,
 *   xmasKitFacades: Set<string>,
 *   arcticKitFacades: Set<string>,
 *   pools: { towers: any, towerCut: any, caps: any, strips: any, windows: any, cables: any },
 * }} ctx
 */
export function writeTowerKits(ctx) {
  const {
    ts = 0, game, tune, volcanoKitOn, volcanoKit, cyberCity, cx, cz,
    dummy, tmpColor, sandCapC, sandGlowC, sandWinC, sandStructBody, sandStructEdge,
    horizonColor, coatTints, towerSlots, towerCount, cutMark, structSlots,
    structSlotCount, structCutMark, tallIdxBuf,
    gardenKitFacades, xmasKitFacades, arcticKitFacades, pools,
  } = ctx;

  if (volcanoKitOn && volcanoKit) {
    volcanoKit.buildings(structSlots, structSlotCount, structCutMark, game.seed);
  }
  const skin = sandboxSkin(game.env.theme);
  const cpal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
  const wCap = WEATHER_REGISTRY[game.env.weather] || WEATHER_REGISTRY.CLEAR;
  const capCover = tune && tune.snowCover != null ? tune.snowCover : (wCap.snowCover || 0);
  const capHex = wCap.capColor || null;
  const stormShake = game.env.weather === "HURRICANE" ? 1.0 : game.env.weather === "STORM" ? 0.35 : 0;
  const tSec = ts * 0.001;

  pools.towers.begin();
  pools.towerCut.begin();
  pools.caps.begin();
  pools.strips.begin();
  pools.windows.begin();
  pools.cables.begin();

  for (let t = 0; t < towerCount; t++) {
    const tw = towerSlots[t];
    const shrink = 0.3 + 0.7 * tw.taper;
    tmpColor.setRGB(tw.r, tw.g, tw.b);
    if (tw.taper < 1) {
      tmpColor.multiplyScalar(0.35 + 0.65 * tw.taper);
      tmpColor.lerp(horizonColor, 1 - tw.taper);
    }
    dummy.rotation.set(0, tw.yaw, 0);
    dummy.position.set(tw.x - cx, (tw.h * shrink) / 2 - 0.02 + tw.gy, tw.y - cz);
    dummy.scale.set(tw.w * shrink, tw.h * shrink, tw.w * shrink);
    dummy.updateMatrix();
    if (cutMark[t]) {
      pools.towerCut.pushMatrix(dummy.matrix, tmpColor);
      continue;
    }
    pools.towers.pushMatrix(dummy.matrix, tmpColor);

    if (pools.caps.remaining() > 0) {
      dummy.position.set(tw.x - cx, tw.h * shrink + 0.035 + tw.gy, tw.y - cz);
      dummy.scale.set(tw.w * 0.94 * shrink, 0.09, tw.w * 0.94 * shrink);
      dummy.updateMatrix();
      if (capHex) tmpColor.set(capHex);
      else tmpColor.copy(sandCapC);
      if (tw.taper < 1) {
        tmpColor.multiplyScalar(0.35 + 0.65 * tw.taper);
        tmpColor.lerp(horizonColor, 1 - tw.taper);
      }
      pools.caps.pushMatrix(dummy.matrix, tmpColor);
    }

    if (skin.glowProps) {
      for (let j = 0; j < tw.strips && pools.strips.remaining() > 0; j++) {
        const n2 = hashCell(0x517c19 ^ tw.h2, j, tw.x);
        const frac = 0.3 + (((n2 >>> 8) % 1000) / 1000) * 0.55;
        dummy.position.set(tw.x - cx, tw.h * shrink * frac + tw.gy, tw.y - cz);
        dummy.scale.set(tw.w * shrink + 0.05, 0.11, tw.w * shrink + 0.05);
        dummy.updateMatrix();
        sandGlowC.set(((n2 >>> 4) & 1) ? cpal.border : cpal.head);
        sandGlowC.multiplyScalar(0.7 + ((n2 >>> 12) % 100) / 100 * 0.3);
        if (tw.taper < 1) sandGlowC.lerp(horizonColor, 1 - tw.taper);
        pools.strips.pushMatrix(dummy.matrix, sandGlowC);
      }
    }
  }

  const gardenKitOn = game.env.theme === "GARDEN" &&
    !!(game.arch && game.arch.garden && game.arch.garden.style === "zen");
  const arcticKitOn = game.env.theme === "ARCTIC" &&
    !!(game.arch && game.arch.arctic && game.arch.arctic.style === "glacier-outpost");
  const xmasKitOn = game.env.theme === "CHRISTMAS" &&
    !!(game.arch && game.arch.christmas && game.arch.christmas.style === "alpine-market");

  for (let t = 0; t < structSlotCount; t++) {
    const s = structSlots[t];
    if (volcanoKitOn || (gardenKitOn && gardenKitFacades.has(s.facade)) || (xmasKitOn && xmasKitFacades.has(s.facade))) continue;
    if (arcticKitOn && arcticKitFacades.has(s.facade)) continue;

    const isCut = !!structCutMark[t];
    const ccx = s.ax + (s.fw - 1) / 2, ccz = s.ay + (s.fh - 1) / 2;
    const lit = 0.45 + 0.55 * s.taper;
    const dmg = s.damaged ? 0.62 : 1;
    const zone = cyberCity ? cyberNeighborhood(game.seed, s.ax, s.ay) : null;
    const isYellow = zone === "yellow";
    const isPurple = zone === "purple";

    if (cyberCity) {
      sandStructBody.set(isYellow ? 0x141826 : (s.isLandmark ? 0x1e254d : 0x151d36));
      sandStructEdge.set(isYellow ? 0xf59e0b : isPurple ? 0xa855f7 : (s.isLandmark ? 0x22d3ee : 0xec4899));
    } else {
      sandStructBody.set(s.isLandmark ? cpal.border : cpal.body).multiplyScalar(0.55);
      sandStructEdge.set(s.isLandmark ? cpal.head : cpal.border);
    }
    if (s.facade === "pagoda") {
      sandStructBody.set("#262a33");
      sandStructEdge.set(cpal.border);
    }

    const nT = Math.max(1, s.tiers | 0);
    const segH = s.height / nT;
    const yaw = s.facade === "spire" ? Math.PI / 4 : 0;
    let shX = 0, shZ = 0, leanX = 0, leanZ = 0;
    if (stormShake > 0 && !isCut) {
      const ph = ((s.ax * 73 + s.ay * 151) & 1023) * 0.00614;
      const gust = 0.55 + 0.45 * Math.sin(tSec * 2.1 + ph);
      const hf = Math.min(2.2, 0.65 + s.height * 0.11);
      const amp = stormShake * gust * hf;
      shX = Math.sin(tSec * 29 + ph * 3.1) * 0.055 * amp;
      shZ = Math.cos(tSec * 23 + ph * 2.7) * 0.045 * amp;
      leanX = Math.sin(tSec * 4.5 + ph) * 0.028 * amp;
      leanZ = Math.cos(tSec * 3.8 + ph * 1.4) * 0.022 * amp;
    }

    let topY = s.gy;
    for (let k = 0; k < nT; k++) {
      const h = Math.max(0.18, segH * (0.5 + 0.5 * s.taper));
      const setback = 1 - k * 0.16;
      const tierFrac = (k + 0.5) / nT;
      dummy.position.set(ccx - cx + shX * tierFrac, topY + h / 2 - 0.02, ccz - cz + shZ * tierFrac);
      dummy.rotation.set(leanZ * tierFrac, yaw, leanX * tierFrac);
      dummy.scale.set(
        Math.max(0.1, s.fw * setback * (0.62 + 0.38 * s.taper)),
        h,
        Math.max(0.1, s.fh * setback * (0.62 + 0.38 * s.taper)),
      );
      dummy.updateMatrix();
      tmpColor.copy(sandStructBody).multiplyScalar((0.72 + 0.2 * k) * lit * dmg);
      if (k === nT - 1) tmpColor.lerp(sandStructEdge, 0.22 * lit);
      if (isCut) pools.towerCut.pushMatrix(dummy.matrix, tmpColor);
      else pools.towers.pushMatrix(dummy.matrix, tmpColor);

      if (s.facade === "pagoda" && !isCut) {
        const tW = Math.max(0.1, s.fw * setback * (0.62 + 0.38 * s.taper));
        const tD = Math.max(0.1, s.fh * setback * (0.62 + 0.38 * s.taper));
        if (pools.caps.remaining() > 0) {
          tmpColor.set("#181b21").multiplyScalar(lit);
          if (s.taper < 1) { tmpColor.multiplyScalar(0.35 + 0.65 * s.taper); tmpColor.lerp(horizonColor, 1 - s.taper); }
          pools.caps.pushBox(ccx - cx + shX * tierFrac, topY + h + 0.025, ccz - cz + shZ * tierFrac, tW * 1.30, 0.09, tD * 1.30, tmpColor);
        }
        if (pools.strips.remaining() > 0) {
          sandGlowC.copy(sandStructEdge).multiplyScalar(0.7 + 0.3 * s.taper);
          pools.strips.pushBox(ccx - cx + shX * tierFrac, topY + h - 0.02, ccz - cz + shZ * tierFrac, tW * 1.44, 0.05, tD * 1.44, sandGlowC);
        }
      }
      topY += h;
    }

    const slotCoat = !isCut && game.ledger ? game.ledger.coatAt(game.seed, game.arch, s.ax, s.ay) : null;
    const coatDepth = slotCoat ? slotCoat.depth : 0;
    const effectiveCover = Math.max(capCover, coatDepth);
    if (!isCut && effectiveCover > 0.04 && pools.caps.remaining() > 0) {
      const topSetback = 1 - (nT - 1) * 0.16;
      const capH = 0.06 + effectiveCover * 0.12;
      const coatTint = slotCoat && coatDepth >= capCover ? coatTints[COAT_CODE[slotCoat.surface]] : null;
      if (coatTint) tmpColor.copy(coatTint);
      else if (capHex) tmpColor.set(capHex);
      else tmpColor.set("#eef6ff");
      if (s.taper < 1) { tmpColor.multiplyScalar(0.4 + 0.6 * s.taper); tmpColor.lerp(horizonColor, 1 - s.taper); }
      pools.caps.pushBox(
        ccx - cx + shX, topY + capH * 0.5 - 0.01, ccz - cz + shZ,
        Math.max(0.12, s.fw * topSetback * (0.62 + 0.38 * s.taper) * 0.96),
        capH,
        Math.max(0.12, s.fh * topSetback * (0.62 + 0.38 * s.taper) * 0.96),
        tmpColor, leanZ, yaw, leanX,
      );
    }

    if (skin.glowProps && !isCut && s.facade !== "grid" && s.facade !== "plain") {
      const nB = Math.min(4, 1 + Math.floor(s.height / 3));
      const bandSeed = (s.ax * 131 + s.ay * 17) | 0;
      const bw = Math.max(0.12, s.fw * (0.62 + 0.38 * s.taper)) + 0.06;
      const bh = Math.max(0.12, s.fh * (0.62 + 0.38 * s.taper)) + 0.06;
      for (let b = 0; b < nB && pools.strips.remaining() > 0; b++) {
        const n2 = hashCell(bandSeed, b, 0x86);
        const frac = 0.28 + (((n2 >>> 8) % 1000) / 1000) * 0.5;
        if (cyberCity) {
          sandGlowC.set(isYellow ? (((n2 >>> 4) & 1) ? 0xf59e0b : 0x22d3ee)
            : isPurple ? (((n2 >>> 4) & 1) ? 0xa855f7 : 0xec4899)
            : (((n2 >>> 4) & 1) ? 0xec4899 : 0x22d3ee));
        } else {
          sandGlowC.set(((n2 >>> 4) & 1) ? cpal.border : cpal.head);
        }
        sandGlowC.multiplyScalar(0.7 + ((n2 >>> 12) % 100) / 100 * 0.3);
        if (s.taper < 1) sandGlowC.lerp(horizonColor, 1 - s.taper);
        pools.strips.pushBox(ccx - cx, s.gy + s.height * frac, ccz - cz, bw, 0.11, bh, sandGlowC, 0, yaw, 0);
      }
    }

    if (skin.glowProps && !isCut && s.facade === "grid") {
      const wSeed = (s.ax * 977 + s.ay * 131) | 0;
      const baseDens = isYellow ? 0.25 : 0.32;
      const density = baseDens + ((hashCell(wSeed, 5, 0x88) >>> 3) % 1000) / 1000 * 0.45;
      const winPal = cyberCity ? (isYellow ? WIN_COL_YELLOW : isPurple ? WIN_COL_PURPLE : WIN_COL_CYBER) : null;
      const baseWinCol = winPal
        ? winPal[(hashCell(wSeed, 9, 0x89) >>> 5) % winPal.length]
        : [cpal.head, cpal.border, cpal.food][(hashCell(wSeed, 9, 0x89) >>> 5) % 3];
      let wy = s.gy;
      for (let k = 0; k < nT; k++) {
        const h = Math.max(0.18, segH * (0.5 + 0.5 * s.taper));
        const setback = 1 - k * 0.16;
        const wk = s.fw * setback * (0.62 + 0.38 * s.taper);
        const dk = s.fh * setback * (0.62 + 0.38 * s.taper);
        const rows = Math.max(1, Math.round(h / 0.62));
        const wh = Math.min(0.3, h / rows * 0.62);
        for (let f = 0; f < 4; f++) {
          const faceW = f < 2 ? dk : wk;
          const cols = Math.max(1, Math.round(faceW / 0.62));
          const wl = Math.min(0.26, faceW / cols * 0.6);
          for (let r = 0; r < rows; r++) {
            const y = wy + (r + 0.5) * h / rows;
            for (let c = 0; c < cols; c++) {
              if (pools.windows.remaining() <= 0) break;
              const n = hashCell(wSeed, k * 1301 + f * 271 + r * 37 + c * 11, 0x8a);
              if (((n >>> 3) % 1000) / 1000 > density) continue;
              const fracC = (c + 0.5) / cols - 0.5;
              let px, pz;
              if (f === 0) { px = ccx - cx + wk / 2 + 0.05; pz = ccz - cz + dk * fracC; }
              else if (f === 1) { px = ccx - cx - wk / 2 - 0.05; pz = ccz - cz + dk * fracC; }
              else if (f === 2) { px = ccx - cx + wk * fracC; pz = ccz - cz + dk / 2 + 0.05; }
              else { px = ccx - cx + wk * fracC; pz = ccz - cz - dk / 2 - 0.05; }
              const wc = winPal && ((n >>> 18) % 4 === 0) ? winPal[(n >>> 20) % winPal.length] : baseWinCol;
              sandWinC.set(wc).multiplyScalar(0.72 + ((n >>> 13) % 100) / 100 * 0.28);
              if (s.taper < 1) sandWinC.lerp(horizonColor, 1 - s.taper);
              pools.windows.pushBox(px, y, pz, f < 2 ? 0.06 : wl, wh, f < 2 ? wl : 0.06, sandWinC);
            }
          }
        }
        wy += h;
      }
    }

    if (s.beacon && !isCut && !s.damaged && pools.strips.remaining() > 0) {
      if (s.facade === "pagoda") {
        sandGlowC.set(0xf5c542);
        pools.strips.pushBox(ccx - cx, topY + 0.7, ccz - cz, 0.16, 1.4, 0.16, sandGlowC);
        sandGlowC.set(0xfde68a);
        pools.strips.pushBox(ccx - cx, topY + 1.5, ccz - cz, 0.26, 0.26, 0.26, sandGlowC);
      } else {
        sandGlowC.set(cyberCity && isYellow ? 0xf59e0b : cpal.head);
        pools.strips.pushBox(ccx - cx, topY + 0.35, ccz - cz, 0.16, 0.7, 0.16, sandGlowC);
      }
    }

    if (cyberCity && !isCut && !s.isLandmark && s.height >= 8 && pools.towers.remaining() > 0 && pools.strips.remaining() > 0) {
      const aSeed = (s.ax * 313 + s.ay * 57) | 0;
      const mastH = 0.5 + ((hashCell(aSeed, 3, 0x8c) >>> 7) % 100) / 100 * 1.2;
      tmpColor.set(cpal.border).multiplyScalar(0.5);
      pools.towers.pushBox(ccx - cx, topY + mastH / 2, ccz - cz, 0.07, mastH, 0.07, tmpColor);
      sandGlowC.set(isYellow ? 0xf59e0b : isPurple ? 0xa855f7 : (((hashCell(aSeed, 7, 0x8d) >>> 2) & 1) ? 0x22d3ee : 0xec4899));
      pools.strips.pushBox(ccx - cx, topY + mastH + 0.07, ccz - cz, 0.13, 0.13, 0.13, sandGlowC);
    }

    if (cyberCity && !isCut && pools.strips.remaining() > 8 && (s.facade === "grid" || s.facade === "strips")) {
      const sgSeed = (s.ax * 211 + s.ay * 73) | 0;
      if (((hashCell(sgSeed, 11, 0x8e) >>> 4) % 1000) < 380) {
        const face = (hashCell(sgSeed, 13, 0x8f) >>> 6) % 4;
        const nBlades = 2 + ((hashCell(sgSeed, 17, 0x90) >>> 8) % 3);
        const signCols = isYellow ? [0xf59e0b, 0x22d3ee, 0xec4899]
          : isPurple ? [0xa855f7, 0x22d3ee, 0xec4899]
          : [0x22d3ee, 0xec4899, 0x6366f1];
        const baseY = s.gy + 0.7 + ((hashCell(sgSeed, 19, 0x91) >>> 10) % 100) / 100 * Math.max(0.4, s.height * 0.35);
        const halfW = s.fw * (0.62 + 0.38 * s.taper) / 2;
        const halfD = s.fh * (0.62 + 0.38 * s.taper) / 2;
        const lat = ((hashCell(sgSeed, 23, 0x92) >>> 12) % 1000) / 1000 - 0.5;
        const depth = 0.46, thin = 0.14;
        for (let k = 0; k < nBlades && pools.strips.remaining() > 2; k++) {
          const py = baseY + k * 0.5;
          const col = signCols[(k + (sgSeed & 3)) % 3];
          let px, pz, sx, sz;
          if (face === 0) { px = ccx - cx + halfW + depth / 2; pz = ccz - cz + lat * halfD; sx = depth; sz = thin; }
          else if (face === 1) { px = ccx - cx - halfW - depth / 2; pz = ccz - cz + lat * halfD; sx = depth; sz = thin; }
          else if (face === 2) { px = ccx - cx + lat * halfW; pz = ccz - cz + halfD + depth / 2; sx = thin; sz = depth; }
          else { px = ccx - cx + lat * halfW; pz = ccz - cz - halfD - depth / 2; sx = thin; sz = depth; }
          sandGlowC.set(col);
          pools.strips.pushBox(px, py, pz, sx, 0.42, sz, sandGlowC);
          if ((k + sgSeed) % 3 === 0 && pools.strips.remaining() > 0) {
            let gx = px, gz = pz;
            if (face === 0) gx += depth / 2 + 0.03;
            else if (face === 1) gx -= depth / 2 + 0.03;
            else if (face === 2) gz += depth / 2 + 0.03;
            else gz -= depth / 2 + 0.03;
            sandGlowC.set("#f8fafc");
            pools.strips.pushBox(gx, py, gz, face < 2 ? 0.06 : 0.16, 0.2, face < 2 ? 0.16 : 0.06, sandGlowC);
          }
        }
      }
    }

    if (cyberCity && !isCut && pools.strips.remaining() > 2 && s.height < 3.6) {
      const rSeed = (s.ax * 149 + s.ay * 83) | 0;
      if (((hashCell(rSeed, 29, 0x93) >>> 5) % 1000) < 420) {
        const cols = isYellow ? [0xf59e0b, 0x22d3ee, 0xec4899]
          : isPurple ? [0xa855f7, 0x22d3ee, 0xec4899]
          : [0x22d3ee, 0xec4899, 0x6366f1];
        sandGlowC.set(cols[(hashCell(rSeed, 31, 0x94) >>> 7) % 3]);
        const sw = Math.max(0.4, s.fw * (0.62 + 0.38 * s.taper)) * 0.6;
        pools.strips.pushBox(ccx - cx, topY + 0.34, ccz - cz, sw, 0.46, 0.12, sandGlowC);
      }
      if (pools.strips.remaining() > 1 && ((hashCell(rSeed, 41, 0x95) >>> 3) % 100) < 55) {
        const halfD = s.fh * (0.62 + 0.38 * s.taper) / 2;
        const side = ((rSeed >>> 2) & 1) ? 1 : -1;
        sandGlowC.set(isYellow ? 0xf59e0b : isPurple ? 0xa855f7 : (((rSeed >>> 4) & 1) ? 0x22d3ee : 0xec4899));
        pools.strips.pushBox(ccx - cx, s.gy + 0.52, ccz - cz + side * (halfD + 0.08), Math.max(0.5, s.fw * 0.55), 0.18, 0.12, sandGlowC);
      }
    }
  }

  if (cyberCity) {
    let tallN = 0;
    for (let t = 0; t < structSlotCount && tallN < 64; t++) {
      const s = structSlots[t];
      if (structCutMark[t] || s.height < 6) continue;
      tallIdxBuf[tallN++] = t;
    }
    for (let i = 0; i < tallN && pools.cables.remaining() > 1; i++) {
      const sa = structSlots[tallIdxBuf[i]];
      const axc = sa.ax + (sa.fw - 1) / 2 - cx, azc = sa.ay + (sa.fh - 1) / 2 - cz;
      for (let j = i + 1; j < tallN && pools.cables.remaining() > 1; j++) {
        const sb = structSlots[tallIdxBuf[j]];
        const bxc = sb.ax + (sb.fw - 1) / 2 - cx, bzc = sb.ay + (sb.fh - 1) / 2 - cz;
        const dx = bxc - axc, dz = bzc - azc;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist < 4 || dist > 15) continue;
        const pairSeed = (sa.ax * 131 + sa.ay * 197 + sb.ax * 211 + sb.ay * 89) | 0;
        if ((hashCell(pairSeed, 37, 0xcab) >>> 5) % 100 >= 30) continue;
        const attachY = sa.gy + Math.min(sa.height, sb.height) * 0.72;
        pools.cables.pushBox((axc + bxc) / 2, attachY, (azc + bzc) / 2, dist, 0.07, 0.07, undefined, 0, Math.atan2(-dz, dx), 0);
      }
    }
  }

  pools.cables.commit();
  pools.towers.commit();
  pools.towerCut.commit();
  pools.caps.commit();
  pools.strips.commit();
  pools.windows.commit();
}
