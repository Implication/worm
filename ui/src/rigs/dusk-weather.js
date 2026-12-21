// DUSK gothic weather drawer (issue #259): ground-mist ribbons, copper/crimson
// autumn leaves, lavender-white snow caps, twilight fireflies, wet slate sheen,
// and calm distant sheet-lightning. Allocation-free per frame.

const TAU = Math.PI * 2;
const SNOW_COL = 0xddd6e8;
const SNOW_EAVE = 0xeae4f2;
const MIST_FOG = 0xb58a9d;
const MIST_WET = 0x8a7188;
const MIST_EERIE = 0xb8b6d4;
const MIST_CLEAR = 0xb69db0;
const SMOKE_COL = 0x8d849a;
const SHEEN_WET = 0x7a88a8;
const LIGHTNING_COL = 0xb9b2e8;
const LEAF_COLS = [0x9a3412, 0xc2410c, 0xdc2626, 0xfda4af, 0xfbbf24, 0x7f1d1d];
const FIREFLY_COLS = [0xfbbf24, 0xf59e0b, 0xfde68a, 0xfda4af];

const { sin, cos, abs, min, max, floor } = Math;

/**
 * Draw all DUSK weather layers into preallocated InstancedMesh pools.
 * @param {any} put
 * @param {{ mist: any, leaves: any, caps: any, glow: any, sheen: any }} pools
 * @param {any} active
 * @param {{
 *   tSec: number, motion: number, reduced: boolean,
 *   fogAmt: number, wetAmt: number, stormAmt: number,
 *   petalAmt: number, snowAmt: number, fireflyAmt: number, eerieAmt: number,
 *   hasBell: boolean, bellX: number, bellZ: number,
 *   sandbox?: boolean, focusX?: number, focusZ?: number,
 * }} st
 * @param {{ mist: number, valleyMist: number, smoke: number, leaves: number, caps: number, fireflies: number, sheen: number, lightning: number, stormFlash: number }} out
 */
export function drawDuskWeather(put, pools, active, st, out) {
  const { tSec, motion, reduced, fogAmt, wetAmt, stormAmt, petalAmt, snowAmt, fireflyAmt, eerieAmt } = st;
  const { mist: mistPool, leaves: leafPool, caps: capPool, glow: glowPool, sheen: sheenPool } = pools;

  out.mist = out.valleyMist = out.smoke = out.leaves = out.caps = out.fireflies = out.sheen = out.lightning = 0;
  out.stormFlash = 0;

  // Ground-mist ribbons curling & parting along stone paths + persistent cliff-base ring.
  const mistCol = eerieAmt > 0.25 ? MIST_EERIE : wetAmt > 0.35 ? MIST_WET : fogAmt > 0.42 ? MIST_FOG : MIST_CLEAR;
  const density = min(1, max(0, fogAmt + eerieAmt * 0.42));
  if (density > 0.01) {
    const corridors = active.mist;
    if (corridors) {
      for (let i = 0; i < corridors.n; i++) {
        const m = corridors[i];
        const across = m.axis === "x";
        for (let r = 0; r < 4; r++) {
          const ph = i * 2.1 + r * 1.6;
          const drift = sin(tSec * 0.22 * motion + ph) * (across ? m.width * 0.16 : m.depth * 0.16);
          const part = (r % 2 === 0 ? 1 : -1) * (0.45 + 0.55 * abs(sin(tSec * 0.14 * motion + ph)));
          const ox = across ? drift : part * m.width * 0.26;
          const oz = across ? part * m.depth * 0.26 : drift;
          const px = m.x + ox, pz = m.z + oz;
          if (!st.sandbox && abs(px) < 11.4 && abs(pz) < 8.4) continue;
          const sx = across ? 4.8 + density * 2.4 : 2.6 + density * 1.5;
          const sz = across ? 2.2 + density * 1.4 : 4.8 + density * 2.2;
          const y = 0.32 + r * 0.18 + sin(tSec * 0.35 * motion + ph) * 0.08;
          put(mistPool, px, y, pz, sx, 0.22 + density * 0.36, sz, mistCol, 0, 0, 0, 0.55 + density * 0.45);
          out.mist++;
        }
      }
    }
    if (!st.sandbox) {
      const ringR = 34;
      for (let i = 0; i < 16; i++) {
        const ang = (i / 16) * TAU + tSec * 0.025 * motion;
        const breath = 1 + sin(tSec * 0.28 * motion + i * 1.3) * 0.07;
        const ry = -4.2 + (i % 3) * 0.65 + sin(tSec * 0.3 + i) * 0.25;
        put(mistPool, cos(ang) * ringR * breath, ry, sin(ang) * ringR * breath,
          10.5 + density * 4.5, 0.55 + density * 0.55, 6.2 + density * 2.5, mistCol, -ang, 0, 0, 0.48 + density * 0.42);
        out.mist++;
      }
    }
    // Haunted graveyard tendrils hugging upper crypts/headstones outside the playable board.
    const surfaces = active.surfaces;
    if (surfaces) {
      let gc = 0;
      for (let i = 0; i < surfaces.n && gc < 8; i++) {
        const s = surfaces[i];
        if (!st.sandbox && abs(s.x) < 11.8 && abs(s.z) < 8.8) continue;
        if (s.kind !== "grave-crypt" && !(s.kind === "grave-headstone" && i % 4 === 0)) continue;
        const ph = i * 1.7;
        put(mistPool,
          s.x + sin(tSec * 0.24 * motion + ph) * 0.9,
          s.y + 0.28 + 0.12 * sin(tSec * 0.4 + ph),
          s.z + cos(tSec * 0.2 * motion + ph) * 0.9,
          2.8 + density * 1.6, 0.22 + density * 0.2, 2.2 + density * 1.2,
          mistCol, ph * 0.25, 0, 0, 0.44 + density * 0.36);
        out.mist++;
        out.valleyMist++;
        gc++;
      }
    }
    // Low haunted mist pooling around lower-valley satellite graveyards.
    const vGraves = active.valleyGraveyards;
    if (vGraves && vGraves.n > 0) {
      const n = min(vGraves.n, 12);
      for (let i = 0; i < n; i++) {
        const vg = vGraves[i];
        const ph = i * 2.15;
        const w = vg.w != null ? vg.w : 6.8;
        const d = vg.d != null ? vg.d : 5.4;
        for (let t = 0; t < 2; t++) {
          const tp = ph + t * 2.6;
          put(mistPool,
            vg.x + sin(tSec * 0.18 * motion + tp) * (w * 0.24),
            vg.y + 0.45 + t * 0.28 + sin(tSec * 0.3 * motion + tp) * 0.16,
            vg.z + cos(tSec * 0.16 * motion + tp) * (d * 0.24),
            max(5.8, w * 0.85) + density * 2.4, 0.44 + density * 0.34, max(4.8, d * 0.85) + density * 2.0,
            mistCol, (vg.ry || 0) + tp * 0.2, 0, 0, 0.48 + density * 0.38);
          out.mist++;
          out.valleyMist++;
        }
      }
    } else if (active.valley && active.valley.n > 0) {
      const step = max(1, floor(active.valley.n / 6));
      for (let i = 0; i < active.valley.n && out.valleyMist < 16; i += step) {
        const v = active.valley[i];
        const ph = i * 1.9;
        put(mistPool,
          v.x + cos(ph) * 4.5 + sin(tSec * 0.18 * motion + ph) * 1.4,
          v.y + 0.6 + sin(tSec * 0.26 * motion + ph) * 0.16,
          v.z + sin(ph) * 4.5 + cos(tSec * 0.15 * motion + ph) * 1.4,
          6.5 + density * 2.4, 0.45 + density * 0.36, 5.2 + density * 2.0,
          mistCol, ph, 0, 0, 0.46 + density * 0.36);
        out.mist++;
        out.valleyMist++;
      }
    }
  }

  // Subtle drifting chimney-smoke wisps rising from valley & village cottage roofs.
  const windDrift = 0.55 + stormAmt * 1.35 + wetAmt * 0.25;
  const smokeFade = 1 - stormAmt * 0.32;
  if (active.valley && active.valley.n > 0) {
    const cCount = min(active.valley.n, 8);
    for (let i = 0; i < cCount; i++) {
      const v = active.valley[i];
      const ry = v.ry || 0;
      const cx = v.chimneyX != null ? v.chimneyX : v.x + cos(ry) * 0.65 - sin(ry) * 0.4;
      const cz = v.chimneyZ != null ? v.chimneyZ : v.z - sin(ry) * 0.65 - cos(ry) * 0.4;
      const baseY = v.chimneyY != null ? v.chimneyY + 0.25 : v.y + 3.1;
      for (let p = 0; p < 2; p++) {
        const life = (tSec * (0.14 + (i % 3) * 0.025) * motion + i * 0.37 + p * 0.5) % 1;
        const size = 0.38 + life * 0.85;
        const gain = (1 - life * 0.72) * 0.62 * smokeFade;
        put(mistPool,
          cx + life * (1.8 * windDrift) + sin(tSec * 0.55 + i + p * 2.1) * 0.28,
          baseY + life * 4.2,
          cz + life * (0.9 * windDrift) + cos(tSec * 0.48 + i + p * 1.7) * 0.22,
          size, size * 0.68, size, SMOKE_COL, ry + life * 0.8, 0, 0, gain);
        out.smoke++;
      }
    }
  }
  if (active.surfaces) {
    let vs = 0;
    for (let i = 0; i < active.surfaces.n && vs < 2; i++) {
      const s = active.surfaces[i];
      if (s.kind !== "cottage-roof") continue;
      const ry = s.ry || 0;
      const life = (tSec * 0.16 * motion + i * 0.41) % 1;
      const size = 0.36 + life * 0.78;
      put(mistPool,
        s.x + cos(ry) * 0.8 + life * 1.6 * windDrift,
        s.surfaceY + 0.7 + life * 3.4,
        s.z - sin(ry) * 0.5 + life * 0.8 * windDrift,
        size, size * 0.66, size, SMOKE_COL, ry + life * 0.7, 0, 0, (1 - life * 0.7) * 0.58 * smokeFade);
      out.smoke++;
      vs++;
    }
  }

  // Drifting copper/crimson autumn leaves settling softly across mossy stones.
  if (petalAmt > 0.01) {
    const driftCount = floor(48 * petalAmt);
    const driftX = st.sandbox ? st.focusX : 0;
    const driftZ = st.sandbox ? st.focusZ : 0;
    for (let i = 0; i < driftCount; i++) {
      const ph = i * 2.399963;
      const life = ((tSec * (0.42 + (i % 5) * 0.09) * 0.38 * motion) + i * 0.193) % 1;
      const radius = 12 + (i % 7) * 2.2;
      const baseAng = ph + tSec * 0.08 * motion;
      const spin = tSec * (1.8 + (i % 4) * 0.4) * motion + ph;
      put(leafPool,
        driftX + cos(baseAng) * radius + sin(tSec * 1.1 + ph) * 1.8,
        11.5 * (1 - life) + 0.18,
        driftZ + sin(baseAng) * radius + cos(tSec * 0.9 + ph) * 1.8,
        0.28, 0.06, 0.18, LEAF_COLS[i % LEAF_COLS.length], spin, sin(spin) * 0.55, cos(spin * 0.7) * 0.48);
      out.leaves++;
    }
    const surfaces = active.surfaces;
    if (surfaces) {
      const settleMax = floor(min(surfaces.n, 48) * petalAmt);
      for (let i = 0; i < settleMax; i++) {
        const s = surfaces[i];
        const jx = ((i * 37) % 11 - 5) * 0.06 * s.w;
        const jz = ((i * 53) % 11 - 5) * 0.06 * s.d;
        put(leafPool, s.x + jx, s.surfaceY + 0.04, s.z + jz, 0.26, 0.05, 0.18, LEAF_COLS[(i + 2) % LEAF_COLS.length], (s.ry || 0) + i * 0.7);
        out.leaves++;
      }
    }
  }

  // Delicate snow caps on gate arch, headstones, cottage roofs, and chapel eaves.
  if (snowAmt > 0.01) {
    const thickness = 0.05 + snowAmt * 0.14;
    const spread = 0.5 + 0.5 * snowAmt;
    if (active.gate && active.gate.n > 0) {
      const g = active.gate[0];
      const topY = g.archY != null ? g.archY : g.y + 3.8;
      put(capPool, g.x, topY + thickness * 0.5, g.z, 5.1 * spread, thickness, 0.72 * spread, SNOW_EAVE, g.ry || 0);
      out.caps++;
    }
    const surfaces = active.surfaces;
    if (surfaces) {
      for (let i = 0; i < surfaces.n; i++) {
        const s = surfaces[i];
        const ry = s.ry || 0;
        if (s.kind === "chapel-roof" || s.kind === "cottage-roof") {
          const isChapel = s.kind === "chapel-roof";
          const sc = s.d / (isChapel ? 4.65 : 3.7);
          const rz = isChapel ? 0.52 : 0.48;
          const lx = (isChapel ? 1.38 : 1.10) * sc;
          const roofCenterY = s.y + (isChapel ? 3.35 : 2.74) * sc;
          const halfThick = (isChapel ? 0.13 : 0.12) * sc + thickness * 0.46;
          const slabW = (isChapel ? 3.32 : 2.46) * sc * spread;
          const slabD = (isChapel ? 4.52 : 3.62) * sc;
          const cr = cos(ry), sr = sin(ry);
          const nx = sin(rz) * halfThick, ny = cos(rz) * halfThick;
          // Left pitched slope (+rz tilts +X up toward ridge; outward normal is -X, +Y).
          const lOff = -lx - nx, rOff = lx + nx;
          put(capPool, s.x + lOff * cr, roofCenterY + ny, s.z - lOff * sr, slabW, thickness, slabD, SNOW_EAVE, ry, 0, rz);
          // Right pitched slope (-rz tilts -X up toward ridge; outward normal is +X, +Y).
          put(capPool, s.x + rOff * cr, roofCenterY + ny, s.z - rOff * sr, slabW, thickness, slabD, SNOW_EAVE, ry, 0, -rz);
          // Subtle ridge cap unifying the two slopes.
          const ridgeY = s.y + (isChapel ? 4.28 : 3.45) * sc + thickness * 0.35;
          put(capPool, s.x, ridgeY, s.z, 0.36 * sc, thickness * 0.9, slabD, SNOW_EAVE, ry);
          out.caps += 3;
          continue;
        }
        const isTower = s.kind === "chapel-tower";
        const h = isTower ? thickness * 1.1 : thickness;
        put(capPool, s.x, s.surfaceY + h * 0.45, s.z, s.w * 0.9 * spread, h, s.d * 0.9 * spread, isTower ? SNOW_EAVE : SNOW_COL, ry);
        out.caps++;
      }
    }
  }

  // Warm amber twilight wisps drifting above the mossy hillside.
  if (fireflyAmt > 0.01) {
    const willows = active.willows;
    const wN = willows ? willows.n : 0;
    const surfaces = active.surfaces;
    const liveN = st.sandbox && wN === 0 && surfaces ? surfaces.n : 0;
    if (!st.sandbox || wN > 0 || liveN > 0) {
      const count = floor(32 * fireflyAmt);
      for (let i = 0; i < count; i++) {
        const ph = i * 2.399963;
        const bx = wN > 0 ? willows[i % wN].x + cos(ph) * (1.8 + (i % 4) * 1.1)
          : st.sandbox ? surfaces[i % liveN].x + cos(ph) * (1.8 + (i % 4) * 1.1)
            : cos(ph) * (14 + (i % 5) * 2.0);
        const bz = wN > 0 ? willows[i % wN].z + sin(ph) * (1.8 + (i % 4) * 1.1)
          : st.sandbox ? surfaces[i % liveN].z + sin(ph) * (1.8 + (i % 4) * 1.1)
            : sin(ph) * (12 + (i % 4) * 2.0);
        const by = wN > 0 ? willows[i % wN].y + 0.9 + (i % 5) * 0.45
          : st.sandbox ? surfaces[i % liveN].y + 0.9 + (i % 5) * 0.45
            : 1.4 + (i % 5) * 0.45;
        const pulse = max(0, sin(tSec * 2.1 * motion + ph * 2.3));
        const sz = 0.14 + 0.12 * pulse;
        put(glowPool,
          bx + sin(tSec * 0.65 * motion + ph) * 0.85,
          by + sin(tSec * 0.95 * motion + ph * 1.7) * 0.42,
          bz + cos(tSec * 0.58 * motion + ph * 1.3) * 0.85,
          sz, sz, sz, FIREFLY_COLS[i % FIREFLY_COLS.length], 0, 0, 0, fireflyAmt * (0.35 + 0.85 * pulse));
        out.fireflies++;
      }
    }
  }

  // Subtle moonlit wet sheen hugging terrace stones during rain/storm (strictly outside arena).
  if (wetAmt > 0.01 && active.surfaces) {
    const count = min(active.surfaces.n, 16);
    for (let i = 0; i < count; i++) {
      const s = active.surfaces[i];
      if (!st.sandbox && abs(s.x) < 12.5 && abs(s.z) < 9.5) continue;
      const scale = s.scale || 1;
      const shimmer = 0.55 + 0.45 * sin(tSec * 1.7 + i * 2.1);
      put(sheenPool, s.x, s.y + 0.03, s.z, max(0.55, s.w * 0.65 * scale), 0.025, max(0.55, s.d * 0.65 * scale), SHEEN_WET, s.ry || 0, 0, 0, wetAmt * 0.18 * shimmer);
      out.sheen++;
    }
  }

  // Calm distant sheet-lightning silhouetting the belltower & gate (never in EERIE or reducedMotion).
  let flash = 0;
  if (stormAmt > 0.05 && !reduced) {
    const slot = tSec % 9.0;
    if (slot > 6.6 && slot < 7.25) flash = stormAmt * sin(((slot - 6.6) / 0.65) * Math.PI) * 0.52;
    else if (slot > 7.45 && slot < 7.8) flash = stormAmt * sin(((slot - 7.45) / 0.35) * Math.PI) * 0.32;
  }
  out.stormFlash = flash;
  if (flash > 0.01) {
    if (st.sandbox) {
      const gates = active.gate;
      const gate = gates && gates.n > 0 ? gates[0] : null;
      const chapels = active.chapel;
      let tower = null;
      if (chapels) {
        for (let i = 0; i < chapels.n; i++) {
          if (chapels[i].kind === "belltower") { tower = chapels[i]; break; }
        }
      }
      if (gate) {
        put(sheenPool, gate.x - 4, (gate.archY != null ? gate.archY : gate.y + 3.8) + 4, gate.z - 12,
          22, 12, 0.35, LIGHTNING_COL, gate.ry || 0, 0, 0, flash * 0.72);
        out.lightning++;
      } else if (tower) {
        put(sheenPool, tower.x, (tower.towerY != null ? tower.towerY : tower.y + 8) + 2, tower.z - 14,
          36, 18, 0.4, LIGHTNING_COL, 0, 0, 0, flash);
        out.lightning++;
      }
    } else {
      put(sheenPool, st.hasBell ? st.bellX : 6, 12, st.hasBell ? st.bellZ - 14 : -34, 36, 18, 0.4, LIGHTNING_COL, 0, 0, 0, flash);
      out.lightning++;
      if (active.gate && active.gate.n > 0) {
        const g = active.gate[0];
        put(sheenPool, g.x - 4, 8, g.z - 12, 22, 12, 0.35, LIGHTNING_COL, g.ry || 0, 0, 0, flash * 0.72);
        out.lightning++;
      }
    }
  }
}
