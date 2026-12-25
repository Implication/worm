// Deterministic chunked world, strata, district queries, and reactive floor field for SANDBOX mode.

import { hashCell, overlayOf, OV } from './chronicle.js';
import { SAFE_RADIUS, structureAt as specStructureAt, propMixKind, defaultArchitecture, hasArchitecture } from './architecture.js';
import { COAT_CODE } from './world-ledger.js';

const clamp01 = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
};

export { SAFE_RADIUS };
export { hashCell };

export const CHUNK = 8;
export const SAND_WIN = 72; // widened from 64 so the tapered horizon ring stays off-screen
export const SAND_HALF = SAND_WIN >> 1;

const DISTRICTS = {
  MAZE:  { solidPct: 11, propPct: 14, avenueStep: 13, plazaPct: 2, ventPct: 12, pocketPct: 2 },
  CLEAR: { solidPct: 5,  propPct: 7,  avenueStep: 8,  plazaPct: 5, ventPct: 16, pocketPct: 4 },
};

export const DIST = { NONE: 0, AVENUE: 1, PLAZA: 2 };
export const ST = { NONE: 0, BILLBOARD: 1, MONORAIL_PYLON: 2, STEAM_VENT: 3, SNOW_POCKET: 4 };
export const MONORAIL = { NONE: 0, X_LINE: 1, Z_LINE: 2 };

function districtPreset(obstacles) {
  return (obstacles && DISTRICTS[obstacles]) || null;
}
function fmod(n, m) { return ((n % m) + m) % m; }

export function districtActive(obstacles) { return districtPreset(obstacles) !== null; }

export function avenueStep(obstacles) {
  const d = districtPreset(obstacles);
  return d ? d.avenueStep : 0;
}

// Procedural structures whose footprint touches a street/plaza yield entirely;
// authored placements (`placed: true`) are immune so spawn neighborhoods stay stable.
export function archStructureAt(seed, x, y, obstacles, arch, ledger) {
  const a = arch || defaultArchitecture();
  const st = ledger && typeof ledger.structureAt === "function"
    ? ledger.structureAt(seed, a, x, y)
    : specStructureAt(seed, x, y, a);
  if (!st || st.placed) return st;
  if (!districtPreset(obstacles)) return st;
  if (a.volcano?.style === "archipelago" || a.garden?.style === "zen") return st;
  for (let fx = st.ax; fx < st.ax + st.fw; fx++) {
    for (let fy = st.ay; fy < st.ay + st.fh; fy++) {
      if (districtOf(seed, fx, fy, obstacles) !== DIST.NONE) return null;
    }
  }
  return st;
}

export function cellAt(seed, x, y, chron, obstacles, arch, ledger) {
  if (Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS) return { solid: false, variant: 0, struct: null };
  const a = arch || defaultArchitecture();
  const d = districtPreset(obstacles);
  const h = hashCell(seed, x, y);
  const variant = (h >>> 8) & 3;
  const struct = archStructureAt(seed, x, y, obstacles, a, ledger);
  if (struct) return { solid: true, variant, struct };
  let solid = (h % 100) < (hasArchitecture(a) ? a.basePct : (d ? d.solidPct : a.basePct));
  if (d && districtOf(seed, x, y, obstacles) !== DIST.NONE) solid = false;
  if (chron) {
    const ov = overlayOf(chron, x, y, SAFE_RADIUS);
    if (ov && ov.code === OV.BOULEVARD) solid = false;
  }
  return { solid, variant, struct: null };
}

export function cellSolid(seed, x, y, chron, obstacles, arch, ledger) {
  return cellAt(seed, x, y, chron, obstacles, arch, ledger).solid;
}

export const BAND = { BASE: 0, WATER: 1, TERRACE: 2, MAGMA: 3 };

function smoothLatticeNoise(seed, x, y, scale) {
  const gx = Math.floor(x / scale);
  const gy = Math.floor(y / scale);
  const tx = (x - gx * scale) / scale;
  const ty = (y - gy * scale) / scale;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const v00 = (hashCell(seed, gx, gy) & 0xffff) / 65535;
  const v10 = (hashCell(seed, gx + 1, gy) & 0xffff) / 65535;
  const v01 = (hashCell(seed, gx, gy + 1) & 0xffff) / 65535;
  const v11 = (hashCell(seed, gx + 1, gy + 1) & 0xffff) / 65535;
  const a = v00 + (v10 - v00) * sx;
  const b = v01 + (v11 - v01) * sx;
  return a + (b - a) * sy;
}

// Logistic CDF keeps marginal distribution uniform in (0, 1) so waterPct/terracePct track targets.
function gardenElevation01(seed, x, y) {
  const n1 = smoothLatticeNoise(seed ^ 0x2b71c5a3, x, y, 6);
  const n2 = smoothLatticeNoise(seed ^ 0x6c8e9cf5, x, y, 3);
  const v = n1 * 0.72 + n2 * 0.28;
  return 1 / (1 + Math.exp(-(v - 0.5) * 9.3));
}

export function bandAt(seed, x, y, strata) {
  if (!strata) return BAND.BASE;
  if (Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS) return BAND.BASE;
  const waterPct = strata.waterPct ?? 0;
  const terracePct = strata.terracePct ?? 0;
  if (strata.style === "archipelago") {
    const coast = smoothLatticeNoise(seed ^ 0x131d503, x, y, 10) * 72 +
      smoothLatticeNoise(seed ^ 0x15ca1d, x, y, 4) * 28;
    if (coast < waterPct) return BAND.WATER;
    if (Math.abs(smoothLatticeNoise(seed ^ 0xc41d, x, y, 7) - 0.5) < 0.021) return BAND.MAGMA;
    return coast >= 100 - terracePct ? BAND.TERRACE : BAND.BASE;
  }
  const e = gardenElevation01(seed, x, y) * 100;
  if (e < waterPct) return BAND.WATER;
  if (e >= 100 - terracePct) return BAND.TERRACE;
  return BAND.BASE;
}

export function groundYAt(seed, x, y, strata) {
  if (!strata) return 0;
  const base = strata.base ?? 0;
  const band = bandAt(seed, x, y, strata);
  if (band === BAND.MAGMA) return strata.magma ?? base;
  if (band === BAND.WATER) return strata.water ?? base;
  if (band === BAND.TERRACE) return strata.terrace ?? base;
  return base;
}

export function bridgeAt(seed, x, y, strata) {
  if (!strata || (strata.waterPct ?? 0) <= 0) return false;
  if (strata.style === "archipelago") return islandCrossing(seed, x, y, strata) !== 0;
  if (bandAt(seed, x, y, strata) !== BAND.WATER) return false;
  const bankX = bandAt(seed, x - 1, y, strata) !== BAND.WATER || bandAt(seed, x + 1, y, strata) !== BAND.WATER;
  const bankY = bandAt(seed, x, y - 1, strata) !== BAND.WATER || bandAt(seed, x, y + 1, strata) !== BAND.WATER;
  if (!bankX && !bankY) return false;
  return (hashCell(seed ^ 0x5a17e9b3, x, y) % 100) < 12;
}

// Signed axis (1 = east, -1 = south) for a short bank-to-bank crossing.
export function islandCrossing(seed, x, y, strata) {
  if (strata?.style !== "archipelago" || Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS + 2 ||
      hashCell(seed ^ 0x63b89, x, y) % 9 !== 0) return 0;
  const b = bandAt(seed, x, y, strata);
  if (b !== BAND.MAGMA && b !== BAND.WATER) return 0;
  if (groundYAt(seed,x-2,y,strata) >= 0 && groundYAt(seed,x+2,y,strata) >= 0) return 1;
  if (groundYAt(seed,x,y-2,strata) >= 0 && groundYAt(seed,x,y+2,strata) >= 0) return -1;
  return 0;
}

export function propAt(seed, x, y, chron, obstacles, arch, ledger) {
  if (cellSolid(seed, x, y, chron, obstacles, arch, ledger)) return { kind: 0, tint: 0, h: 0 };
  const d = districtPreset(obstacles);
  if (d && districtOf(seed, x, y, obstacles) !== DIST.NONE) return { kind: 0, tint: 0, h: 0 };
  const a = arch || defaultArchitecture();
  const h = hashCell((seed | 0) ^ a.props.salt, x, y);
  const r = h % 100;
  const tint = (h >>> 8) & 3;
  const hv = ((h >>> 10) & 255) / 255;
  if (r >= (hasArchitecture(a) ? a.props.pct : (d ? d.propPct : a.props.pct))) return { kind: 0, tint, h: hv };
  const spec = hasArchitecture(a);
  const kind = spec ? propMixKind(r, a.props.mix) : (r < 4 ? 1 : r < 7 ? 2 : 3);
  return { kind, tint, h: spec ? hv * a.props.heightScale : hv };
}

function monorailXLine(y, av) { return fmod(y, av) === 0 && fmod(Math.floor(y / av), 3) === 1; }
function monorailZLine(x, av) { return fmod(x, av) === 0 && fmod(Math.floor(x / av), 3) === 2; }

export function districtOf(seed, x, y, obstacles) {
  const d = districtPreset(obstacles);
  if (!d) return DIST.NONE;
  const av = d.avenueStep;
  if (fmod(x, av) === 0 || fmod(y, av) === 0) return DIST.AVENUE;
  const fx = fmod(x, av), fy = fmod(y, av);
  if (fx === 1 || fx === av - 1 || fy === 1 || fy === av - 1) {
    if ((hashCell(seed ^ 0x71a2c9, x, y) % 100) < d.plazaPct) return DIST.PLAZA;
  }
  return DIST.NONE;
}

export function monorailDeckAt(x, y, obstacles) {
  const d = districtPreset(obstacles);
  if (!d) return MONORAIL.NONE;
  let m = MONORAIL.NONE;
  if (monorailXLine(y, d.avenueStep)) m |= MONORAIL.X_LINE;
  if (monorailZLine(x, d.avenueStep)) m |= MONORAIL.Z_LINE;
  return m;
}

export function structureAt(seed, x, y, chron, obstacles, arch, ledger) {
  const d = districtPreset(obstacles);
  if (!d) return ST.NONE;
  if (arch?.volcano?.style === "archipelago" || arch?.garden?.style === "zen") return ST.NONE;
  if (Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS) return ST.NONE;
  if (chron && overlayOf(chron, x, y, SAFE_RADIUS)) return ST.NONE;
  if (cellSolid(seed, x, y, chron, obstacles, arch, ledger)) return ST.NONE;
  if (districtOf(seed, x, y, obstacles) === DIST.AVENUE) {
    const av = d.avenueStep;
    if ((monorailXLine(y, av) && fmod(x, 4) === 0) || (monorailZLine(x, av) && fmod(y, 4) === 0)) {
      return ST.MONORAIL_PYLON;
    }
    if ((hashCell(seed ^ 0x5eed1a7, x, y) % 100) < d.ventPct) return ST.STEAM_VENT;
    return ST.NONE;
  }
  const ccx = Math.floor(x / CHUNK), ccy = Math.floor(y / CHUNK);
  const hc = hashCell(seed ^ 0x3c9b41d, ccx, ccy);
  if (x === ccx * CHUNK + (hc & (CHUNK - 1)) && y === ccy * CHUNK + ((hc >>> 8) & (CHUNK - 1))) {
    if (districtOf(seed, x, y, obstacles) === DIST.NONE && propAt(seed, x, y, chron, obstacles, arch, ledger).kind === 0) {
      return ST.BILLBOARD;
    }
  }
  if ((hashCell(seed ^ 0x5b0c12, x, y) % 100) < d.pocketPct) return ST.SNOW_POCKET;
  return ST.NONE;
}

export function towerAt(seed, x, y) {
  const h2 = hashCell(seed ^ 0x2f6e1d7, x, y);
  const tier = h2 % 10;
  const h = tier < 5 ? 0.95 + tier * 0.3
          : tier < 8 ? 2.65 + (tier - 5) * 0.85
          :            4.75 + (tier - 8) * 1.25;
  const w = tier < 5 ? 0.88 - tier * 0.02
          : tier < 8 ? 0.76 - (tier - 5) * 0.04
          :            0.62 - (tier - 8) * 0.03;
  return { tier, h, w, tall: h >= 2.5, h2 };
}

export function cellBlocked(seed, x, y, chron, obstacles, arch, ledger) {
  if (cellSolid(seed, x, y, chron, obstacles, arch, ledger)) return true;
  if (chron) {
    const ov = overlayOf(chron, x, y, SAFE_RADIUS);
    if (ov && ov.code === OV.BOULEVARD) return false;
  }
  const k = propAt(seed, x, y, chron, obstacles, arch, ledger).kind;
  if (k === 1 || k === 3) return true;
  const s = structureAt(seed, x, y, chron, obstacles, arch, ledger);
  return s === ST.BILLBOARD || s === ST.MONORAIL_PYLON;
}

export function phasingSegments(seed, worm, out, chron, obstacles, arch, ledger) {
  const res = out || [];
  res.length = 0;
  for (let i = 0; i < worm.length; i++) {
    if (cellBlocked(seed, worm[i].x, worm[i].y, chron, obstacles, arch, ledger)) res.push(i);
  }
  return res;
}

// Bounded chunk cache around a moving focus point; invalidates surgically on chronicle
// rev bumps and fully on ledger rev bumps.
export function createChunkStream(seed, radius = 4, chron = null, obstacles = null, arch = null, ledger = null) {
  const chunks = new Map();
  let generated = 0, evicted = 0, redecoded = 0;
  let lastCX = NaN, lastCY = NaN;
  const archId = arch ? arch.id : "DEFAULT";
  let seenRev = chron && typeof chron.rev === "function" ? chron.rev() : -1;
  let seenLedgerRev = ledger && typeof ledger.rev === "function" ? ledger.rev() : -1;
  let prevOvSig = new Map();
  const dirtyChunks = new Set();
  const key = (cx, cy) => cx + ":" + cy;

  function ovSig(d) {
    return d.code + ":" + (d.gh || 0) + ":" + (d.id || "");
  }

  function snapshotOverlays() {
    prevOvSig.clear();
    if (!chron || typeof chron.overlayIndex !== "function") return;
    const idx = chron.overlayIndex(SAFE_RADIUS);
    for (const [cellK, d] of idx) prevOvSig.set(cellK, ovSig(d));
  }
  snapshotOverlays();

  function maybeInvalidate() {
    if (ledger && typeof ledger.rev === "function") {
      const lr = ledger.rev();
      if (lr !== seenLedgerRev) {
        seenLedgerRev = lr;
        redecoded += chunks.size;
        chunks.clear();
        lastCX = NaN; lastCY = NaN;
      }
    }
    if (!chron || typeof chron.rev !== "function") return;
    const r = chron.rev();
    if (r === seenRev) return;
    seenRev = r;
    if (typeof chron.overlayIndex !== "function") {
      chunks.clear();
      lastCX = NaN; lastCY = NaN;
      return;
    }
    const idx = chron.overlayIndex(SAFE_RADIUS);
    const affected = new Set();
    const markCell = (cellK) => {
      const sep = cellK.indexOf(":");
      if (sep < 0) return;
      const cx = Math.floor(Number(cellK.slice(0, sep)) / CHUNK);
      const cy = Math.floor(Number(cellK.slice(sep + 1)) / CHUNK);
      affected.add(key(cx, cy));
    };
    for (const [cellK, d] of idx) {
      const sig = ovSig(d);
      if (prevOvSig.get(cellK) !== sig) markCell(cellK);
    }
    for (const cellK of prevOvSig.keys()) {
      if (!idx.has(cellK)) markCell(cellK);
    }
    prevOvSig.clear();
    for (const [cellK, d] of idx) prevOvSig.set(cellK, ovSig(d));
    for (const ck of affected) {
      dirtyChunks.add(ck);
      if (chunks.delete(ck)) {
        redecoded++;
        lastCX = NaN; lastCY = NaN;
      }
    }
  }

  function makeChunk(cx, cy) {
    const solid = new Uint8Array(CHUNK * CHUNK);
    const variant = new Uint8Array(CHUNK * CHUNK);
    const props = new Int8Array(CHUNK * CHUNK);
    const propTint = new Uint8Array(CHUNK * CHUNK);
    const propH = new Uint8Array(CHUNK * CHUNK);
    const overlay = new Uint8Array(CHUNK * CHUNK);
    const ovH = new Uint8Array(CHUNK * CHUNK);
    const ovTint = new Uint8Array(CHUNK * CHUNK);
    const ovFlags = new Uint8Array(CHUNK * CHUNK);
    const coat = new Uint8Array(CHUNK * CHUNK);
    const coatAmt = new Uint8Array(CHUNK * CHUNK);
    for (let ly = 0; ly < CHUNK; ly++) {
      for (let lx = 0; lx < CHUNK; lx++) {
        const x = cx * CHUNK + lx, y = cy * CHUNK + ly, i = ly * CHUNK + lx;
        const c = cellAt(seed, x, y, chron, obstacles, arch, ledger);
        solid[i] = c.solid ? 1 : 0;
        variant[i] = c.variant;
        const p = propAt(seed, x, y, chron, obstacles, arch, ledger);
        props[i] = p.kind;
        propTint[i] = p.tint;
        propH[i] = Math.round(p.h * 255);
        const ov = chron ? overlayOf(chron, x, y, SAFE_RADIUS) : null;
        if (ov) {
          overlay[i] = ov.code;
          ovH[i] = Math.round(ov.h * 255);
          ovTint[i] = ov.tint;
          ovFlags[i] = ov.flags;
        }
        if (ledger && typeof ledger.coatAt === "function") {
          const ct = ledger.coatAt(seed, arch, x, y);
          if (ct) {
            coat[i] = COAT_CODE[ct.surface] || 0;
            coatAmt[i] = Math.round(clamp01(ct.depth) * 255);
          }
        }
      }
    }
    generated++;
    return { cx, cy, solid, variant, props, propTint, propH, overlay, ovH, ovTint, ovFlags, coat, coatAmt };
  }

  function chunkAt(cx, cy) {
    const k = key(cx, cy);
    let c = chunks.get(k);
    if (!c) { c = makeChunk(cx, cy); chunks.set(k, c); }
    return c;
  }

  function stats() {
    return { loaded: chunks.size, generated, evicted, redecoded, dirty: dirtyChunks.size, radius, arch: archId };
  }

  return {
    seed,
    radius,
    ensure(hx, hy) {
      maybeInvalidate();
      const ccx = Math.floor(hx / CHUNK), ccy = Math.floor(hy / CHUNK);
      if (ccx === lastCX && ccy === lastCY) return stats();
      lastCX = ccx; lastCY = ccy;
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) chunkAt(ccx + dx, ccy + dy);
      }
      const lim = radius + 1;
      for (const [k, c] of chunks) {
        if (Math.abs(c.cx - ccx) > lim || Math.abs(c.cy - ccy) > lim) {
          chunks.delete(k);
          evicted++;
        }
      }
      return stats();
    },
    touchedInRect(x0, y0, w, h) {
      maybeInvalidate();
      if (dirtyChunks.size === 0) return false;
      const cx0 = Math.floor(x0 / CHUNK), cx1 = Math.floor((x0 + w - 1) / CHUNK);
      const cy0 = Math.floor(y0 / CHUNK), cy1 = Math.floor((y0 + h - 1) / CHUNK);
      let hit = false;
      for (let cy = cy0; cy <= cy1 && !hit; cy++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          if (dirtyChunks.has(key(cx, cy))) { hit = true; break; }
        }
      }
      dirtyChunks.clear();
      return hit;
    },
    chunksInRect(x0, y0, w, h) {
      maybeInvalidate();
      const out = [];
      const cx0 = Math.floor(x0 / CHUNK), cx1 = Math.floor((x0 + w - 1) / CHUNK);
      const cy0 = Math.floor(y0 / CHUNK), cy1 = Math.floor((y0 + h - 1) / CHUNK);
      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const c = chunks.get(key(cx, cy));
          if (c) out.push(c);
        }
      }
      return out;
    },
    stats() {
      return stats();
    },
  };
}

// Reactive floor field (64x64 torus)
export const TRAIL_MOD = 64;
export const TRAIL_N = TRAIL_MOD * TRAIL_MOD;
const TRAIL_DECAY_S = 0.22;
const TRAIL_FLOOR = 0.004;
const RIP_MAX = 16;
const RIP_MS = 90;
const RIP_MAXR = 5;

export const RES_BY_NAME = { wet: 1, snow: 2, lava: 3, ash: 4, petals: 5, scorch: 6 };
export const RES_LIFE = [0, 34, 52, 44, 40, 36, 58];

export function trailIndex(x, y) {
  return ((x & 63) << 6) | (y & 63);
}

export function createTrailField() {
  const energy = new Float32Array(TRAIL_N);
  const resKind = new Uint8Array(TRAIL_N);
  const resAmt = new Float32Array(TRAIL_N);
  const ripples = Array.from({ length: RIP_MAX }, () => ({ on: false, x: 0, y: 0, t: 0 }));
  let ripCursor = 0;
  let scan = false;

  function addEnergy(x, y, e) {
    const i = trailIndex(x, y);
    if (e > energy[i]) energy[i] = e;
  }

  return {
    deposit(x, y) {
      energy[trailIndex(x, y)] = 1;
      scan = true;
    },
    ripple(x, y, ts) {
      const r = ripples[ripCursor];
      ripCursor = (ripCursor + 1) % RIP_MAX;
      r.on = true; r.x = x; r.y = y; r.t = ts;
    },
    depositResidue(x, y, name) {
      const t = RES_BY_NAME[name] || 0;
      if (!t) return;
      const i = trailIndex(x, y);
      if (resKind[i] !== t) { resKind[i] = t; resAmt[i] = Math.min(1, resAmt[i] + 0.34); }
      else resAmt[i] = Math.min(1, resAmt[i] + 0.13);
      scan = true;
    },
    energyAt(x, y) { return energy[trailIndex(x, y)]; },
    resKindAt(x, y) { return resKind[trailIndex(x, y)]; },
    resAmtAt(x, y) { return resAmt[trailIndex(x, y)]; },
    update(ts, dt) {
      let active = false;
      for (let i = 0; i < RIP_MAX; i++) {
        const r = ripples[i];
        if (!r.on) continue;
        active = true;
        const rad = (ts - r.t) / RIP_MS;
        if (rad > RIP_MAXR) { r.on = false; continue; }
        const ring = Math.max(1, Math.floor(rad));
        const e = 1 - rad / RIP_MAXR;
        for (let dy = -ring; dy <= ring; dy++) {
          for (let dx = -ring; dx <= ring; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
            addEnergy(r.x + dx, r.y + dy, e);
          }
        }
      }
      if (active || scan) {
        const f = Math.exp(-dt / TRAIL_DECAY_S);
        let any = active;
        for (let i = 0; i < TRAIL_N; i++) {
          const e = energy[i];
          if (e > 0) {
            // Keep scanning one pass past TRAIL_FLOOR so the final zeroing paint runs.
            const ne = e > TRAIL_FLOOR ? e * f : 0;
            energy[i] = ne;
            if (ne > 0) any = true;
          }
          const k = resKind[i];
          if (k) {
            const na = resAmt[i] - dt / RES_LIFE[k];
            if (na <= 0) { resKind[i] = 0; resAmt[i] = 0; }
            else { resAmt[i] = na; any = true; }
          }
        }
        scan = any;
      }
      return active || scan;
    },
    stats() {
      let energyCells = 0, residueCells = 0, on = 0;
      for (let i = 0; i < TRAIL_N; i++) {
        if (energy[i] > 0.01) energyCells++;
        if (resKind[i]) residueCells++;
      }
      for (let i = 0; i < RIP_MAX; i++) if (ripples[i].on) on++;
      return { energyCells, residueCells, ripples: on };
    },
  };
}
