// Deterministic chunked world for SANDBOX mode.
//
// The sandbox world is an infinite integer grid. Every cell's terrain is a
// pure function of (seed, x, y) — no borders, no wrap, no stored map. Chunk
// streaming is a *presentation* concern only: the chunk cache below decodes
// and caches terrain + district props per CHUNK×CHUNK block around the
// camera focus (issue #57: the view streams, not the worm) and evicts
// whatever falls behind, but the sensor path (game.js isDanger /
// computeSensors) reads the pure cellAt()/cellSolid() directly. That keeps
// the WASM brain's 8-sensor contract unchanged: sensors always see the same
// world the renderer will stream in, whether or not a chunk is cached.
//
// Determinism: hashCell uses 32-bit integer math only (Math.imul / xor /
// shifts), which is identical across platforms and JS engines — the same
// seed rebuilds the exact same world after any eviction or reload. hashCell
// itself lives in chronicle.js (worm#66) so terrain and chronicle share one
// mixer; this module re-exports it for existing callers.
//
// The World Scribe (worm#66): every terrain read takes an optional chronicle
// (createChronicle() instance). When present, cellAt/cellSolid/cellBlocked
// layer the chronicle's deterministic overlay mutations on top of the base
// terrain — crash-site ruins and PR obelisks turn cells solid, high-score
// boulevards and stuck-escape reclamations clear them. The chronicle is part
// of the world function: same seed + same chronicle ⇒ same world, sensors and
// renderer alike (chunk caches invalidate on chronicle rev bumps).
//
// Skins: terrain reads are theme-agnostic; the renderer paints them with the
// active theme's SANDBOX_SKINS template (data.js). Nothing here imports DOM,
// three.js, or the event bus — the bus stays the integration point for
// cluster logic.

import { hashCell, overlayOf, OV } from './chronicle.js';

export { hashCell }; // single source of truth moved to chronicle.js (worm#66)

export const CHUNK = 8;          // cells per chunk side
export const SAFE_RADIUS = 3;    // Chebyshev clear zone around spawn (0,0)
export const SAND_WIN = 72;      // streamed render window size in cells (issue #57: widened from 64 so the tapered horizon ring stays off-screen)
export const SAND_HALF = SAND_WIN >> 1;   // ±half around the camera focus (shared: renderer + weatherfx)
const SOLID_PCT = 6;             // % of cells that are district blocks
const PROP_PCT = 10;             // % of open cells that carry a decor prop

// ---- District layer (worm#61) ---------------------------------------------
// `Obstacles: MAZE | CLEAR` wires into chunk structure/prop density:
//   MAZE  — denser cyber blocks: more solid cells, more props, sparser
//           (wider-spaced) avenue grid.
//   CLEAR — wider plazas/avenues: fewer blocks, fewer props, denser avenue
//           grid + more plaza pockets.
// The layer is OPT-IN: callers passing no usable `obstacles` (undefined/null/
// unknown string) get the byte-identical legacy base world, so the sensor
// contract (game.js isDanger/isPhaseable), the headless terrain ports and
// every pre-#61 test vector keep working untouched. All gates are 32-bit
// integer hashes — the district layout is as deterministic as the terrain.
const DISTRICTS = {
  MAZE:  { solidPct: 11, propPct: 14, avenueStep: 13, plazaPct: 2, ventPct: 12, pocketPct: 2 },
  CLEAR: { solidPct: 5,  propPct: 7,  avenueStep: 8,  plazaPct: 5, ventPct: 16, pocketPct: 4 },
};

// District cell codes (districtOf).
export const DIST = { NONE: 0, AVENUE: 1, PLAZA: 2 };
// District structure kinds (structureAt). Volumetric structures (billboard,
// monorail pylon) register in cellBlocked/phasingSegments so phasing always
// triggers the glitch-hologram effect; flush street furniture (steam-vent
// grate, lit-snow pocket) stays outside the phase zone — same precedent as
// floor studs (prop kind 2). Movement NEVER blocks on any of them: the
// sandbox stays 100% phase-through (only hitsBody kills).
export const ST = { NONE: 0, BILLBOARD: 1, MONORAIL_PYLON: 2, STEAM_VENT: 3, SNOW_POCKET: 4 };
// Monorail deck bitmask (monorailDeckAt): elevated track segments run along
// every third avenue line — X-running at y = k*AV (k ≡ 1 mod 3), Z-running
// at x = k*AV (k ≡ 2 mod 3). Both bits can set at a line crossing.
export const MONORAIL = { NONE: 0, X_LINE: 1, Z_LINE: 2 };

function districtPreset(obstacles) {
  return (obstacles && DISTRICTS[obstacles]) || null;
}
function fmod(n, m) { return ((n % m) + m) % m; }   // floor-mod (negative-safe)

/** True when the district layer is active for this obstacles value. */
export function districtActive(obstacles) { return districtPreset(obstacles) !== null; }

/** Avenue grid spacing for an obstacles value (0 = legacy world, no grid). */
export function avenueStep(obstacles) {
  const d = districtPreset(obstacles);
  return d ? d.avenueStep : 0;
}

// Terrain for one cell. `solid` cells are district blocks the worm must
// avoid (they feed game.js isDanger); `variant` 0..3 shapes the block look.
// Cells inside the spawn safe zone are always open so a reset never traps —
// chronicle overlays never touch the zone either (pristine spawn).
// `chron` (optional, worm#66): World Scribe overlay mutations layered on the
// base terrain — RUIN/OBELISK cells turn solid, BOULEVARD/RECLAIM cells open
// up. Absent chron ⇒ pure base world (unchanged behavior for all callers).
// `obstacles` (optional, worm#61): district density preset. With a usable
// preset the avenue/plaza grid carves solid cells back open (streets read
// clear to sensors and renderer alike) and solidPct/propPct shift with the
// preset; without one the legacy base world is returned byte-identically.
export function cellAt(seed, x, y, chron, obstacles) {
  if (Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS) return { solid: false, variant: 0 };
  const d = districtPreset(obstacles);
  const h = hashCell(seed, x, y);
  let solid = (h % 100) < (d ? d.solidPct : SOLID_PCT);
  const variant = (h >>> 8) & 3;
  // District carving (worm#61): avenue/plaza cells are open street corridors.
  if (d && districtOf(seed, x, y, obstacles) !== DIST.NONE) solid = false;
  if (chron) {
    const ov = overlayOf(chron, x, y, SAFE_RADIUS);
    if (ov) {
      if (ov.code === OV.RUIN || ov.code === OV.OBELISK) solid = true;
      else if (ov.code === OV.BOULEVARD || ov.code === OV.RECLAIM) solid = false;
    }
  }
  return { solid, variant };
}

export function cellSolid(seed, x, y, chron, obstacles) {
  return cellAt(seed, x, y, chron, obstacles).solid;
}

// Decor prop for one open cell. kind: 0 none, 1 neon pylon (glow),
// 2 floor stud (glow), 3 low slab (solid-looking decor). `tint` 0..3 and
// `h` 0..1 (rounded to a byte) vary look/height deterministically.
// Chronicle-solid cells (worm#66 ruins/obelisks) carry no base props.
// District cells (worm#61 avenues/plazas) carry none either — streets stay
// clear; `obstacles` also shifts the prop density with the preset.
export function propAt(seed, x, y, chron, obstacles) {
  if (cellSolid(seed, x, y, chron, obstacles)) return { kind: 0, tint: 0, h: 0 };
  const d = districtPreset(obstacles);
  if (d && districtOf(seed, x, y, obstacles) !== DIST.NONE) return { kind: 0, tint: 0, h: 0 };
  const h = hashCell(seed ^ 0x5f3a7c11, x, y);
  const r = h % 100;
  const tint = (h >>> 8) & 3;
  const hv = ((h >>> 10) & 255) / 255;
  if (r >= (d ? d.propPct : PROP_PCT)) return { kind: 0, tint, h: hv };
  const kind = r < 4 ? 1 : r < 7 ? 2 : 3;
  return { kind, tint, h: hv };
}

// ---- District layer queries (worm#61) --------------------------------------
// Pure functions of (seed, x, y) + the obstacles preset — sensors, food
// placement, phasing and the renderer all read the same layout. Monorail
// line membership is shared by the deck and pylon gates so the column and
// the track it carries can never disagree.
function monorailXLine(y, av) { return fmod(y, av) === 0 && fmod(Math.floor(y / av), 3) === 1; }
function monorailZLine(x, av) { return fmod(x, av) === 0 && fmod(Math.floor(x / av), 3) === 2; }

/**
 * District cell code for one cell. AVENUE: on the avenue grid (x ≡ 0 or
 * y ≡ 0 mod avenueStep) — the open street corridors the district lines.
 * PLAZA: a hash-gated pocket one step off the grid. Legacy world (no usable
 * preset) => DIST.NONE everywhere.
 */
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

/**
 * Monorail deck bitmask for one cell: elevated track segments along every
 * third avenue line (X-running y = k*AV, k ≡ 1 mod 3; Z-running x = k*AV,
 * k ≡ 2 mod 3). The renderer instances a deck slab per line cell; support
 * pylons land every fourth cell (structureAt MONORAIL_PYLON).
 */
export function monorailDeckAt(x, y, obstacles) {
  const d = districtPreset(obstacles);
  if (!d) return MONORAIL.NONE;
  let m = MONORAIL.NONE;
  if (monorailXLine(y, d.avenueStep)) m |= MONORAIL.X_LINE;
  if (monorailZLine(x, d.avenueStep)) m |= MONORAIL.Z_LINE;
  return m;
}

/**
 * District structure for one cell. Deterministic from (seed, x, y) + the
 * obstacles preset. Cells already owned by something else stay owned: the
 * spawn safe zone (pristine spawn), chronicle overlay cells (the overlay
 * structure draws there) and solid cells (towers/ruins/obelisks).
 * Kinds: ST.BILLBOARD — one deterministic slot cell per chunk on ordinary
 * open ground; ST.MONORAIL_PYLON — track support every fourth cell of an
 * elevated line; ST.STEAM_VENT — flush street grate on avenue cells;
 * ST.SNOW_POCKET — lit-snow drift over plazas and ordinary open ground.
 */
export function structureAt(seed, x, y, chron, obstacles) {
  const d = districtPreset(obstacles);
  if (!d) return ST.NONE;
  if (Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS) return ST.NONE;
  if (chron && overlayOf(chron, x, y, SAFE_RADIUS)) return ST.NONE;
  if (cellSolid(seed, x, y, chron, obstacles)) return ST.NONE;
  if (districtOf(seed, x, y, obstacles) === DIST.AVENUE) {
    const av = d.avenueStep;
    if ((monorailXLine(y, av) && fmod(x, 4) === 0) || (monorailZLine(x, av) && fmod(y, 4) === 0)) {
      return ST.MONORAIL_PYLON;
    }
    if ((hashCell(seed ^ 0x5eed1a7, x, y) % 100) < d.ventPct) return ST.STEAM_VENT;
    return ST.NONE;
  }
  // Chunk billboard: one deterministic slot cell per chunk (hash of the
  // chunk coords), claimed only when it lands on ordinary open ground with
  // no base prop — towers/streets/chronicle structures always win their cell.
  const ccx = Math.floor(x / CHUNK), ccy = Math.floor(y / CHUNK);
  const hc = hashCell(seed ^ 0x3c9b41d, ccx, ccy);
  if (x === ccx * CHUNK + (hc & (CHUNK - 1)) && y === ccy * CHUNK + ((hc >>> 8) & (CHUNK - 1))) {
    if (districtOf(seed, x, y, obstacles) === DIST.NONE && propAt(seed, x, y, chron, obstacles).kind === 0) {
      return ST.BILLBOARD;
    }
  }
  if ((hashCell(seed ^ 0x5b0c12, x, y) % 100) < d.pocketPct) return ST.SNOW_POCKET;
  return ST.NONE;
}

/**
 * Deterministic district-tower profile for a solid cell (worm#61): the tier
 * drives height/width — low-rise (0.95-2.15), mid-rise (2.65-4.35),
 * high-rise (4.75-7.25). `tall` flags the cutaway-eligible range (h >= 2.5):
 * tall towers overlapping the worm fade to holographic opacity so they never
 * blind the camera. Pure hash of (seed, x, y) — no obstacles dependency.
 */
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

// Phase-zone cells: district blocks (solid) plus cell-occupying props —
// neon pylons (kind 1) and low slabs (kind 3) — plus the volumetric district
// structures (worm#61: chunk billboards, monorail pylons), so phasing always
// triggers the glitch-hologram effect. Floor studs (kind 2) are flush floor
// lights and stay outside the zone, and so do the flush street furniture of
// the district layer (steam vents, lit-snow pockets). The worm PHASES THROUGH
// all of these cells (the renderer sells it with a themed glitch-hologram
// effect — see SANDBOX_SKINS.phase); movement never blocks on them. Sensors
// keep reading cellAt/cellSolid/propAt unchanged; food spawning avoids the
// zone.
// `chron` (optional, worm#66): chronicle mutations count as terrain — a ruin
// cell is phase-zone blocked, a boulevard cell food can spawn on.
// `obstacles` (optional, worm#61): district density preset — with it, the
// district structures join the phase zone.
export function cellBlocked(seed, x, y, chron, obstacles) {
  if (cellSolid(seed, x, y, chron, obstacles)) return true;
  if (chron) {
    const ov = overlayOf(chron, x, y, SAFE_RADIUS);
    // Cleared cells (boulevard/reclaim) are open ground: the overlay
    // structure suppresses the base decor visually, so sensors must not see
    // a phantom blocker there either.
    if (ov && (ov.code === OV.BOULEVARD || ov.code === OV.RECLAIM)) return false;
  }
  const k = propAt(seed, x, y, chron, obstacles).kind;
  if (k === 1 || k === 3) return true;
  const s = structureAt(seed, x, y, chron, obstacles);
  return s === ST.BILLBOARD || s === ST.MONORAIL_PYLON;
}

/**
 * Phase-zone membership: indices of worm segments currently standing on
 * phase-zone cells (see cellBlocked). Writes into `out` (reused array) so
 * per-frame callers stay allocation-free. Pure: same seed + worm (+ chron)
 * => same indices, whether or not chunks are cached.
 * @param {number} seed
 * @param {{x:number, y:number}[]} worm
 * @param {number[]} [out]
 * @param {object} [chron]
 * @param {string} [obstacles] worm#61: district density preset
 * @returns {number[]}
 */
export function phasingSegments(seed, worm, out, chron, obstacles) {
  const res = out || [];
  res.length = 0;
  for (let i = 0; i < worm.length; i++) {
    if (cellBlocked(seed, worm[i].x, worm[i].y, chron, obstacles)) res.push(i);
  }
  return res;
}

/**
 * Bounded chunk cache around a moving focus point.
 *
 * `ensure(hx, hy)` decodes every chunk within `radius` of the focus chunk
 * (memoized) and evicts chunks beyond radius+1, so memory stays bounded no
 * matter how far the worm roams. `chunksInRect` yields the cached chunks
 * overlapping a world-space rectangle for the renderer to instance. Chunk
 * payloads are decoded once and identical on regeneration (pure hashes), so
 * evict-then-return rebuilds the exact same terrain.
 *
 * `chron` (optional, worm#66): World Scribe chronicle. Chunk payloads carry
 * the per-cell overlay layer (code/height/tint/flags) alongside terrain, and
 * the whole cache invalidates when the chronicle rev bumps — a new milestone
 * re-decodes the streamed chunks with its mutation layered in, and the
 * evict-then-return determinism property still holds (same chronicle rev ⇒
 * same payload).
 *
 * `obstacles` (optional, worm#61): district density preset. The payload's
 * solid/prop layers decode through the district-aware cell functions, so a
 * streamed chunk always matches what the sensors read for the same setting
 * (rebuild the stream when the setting flips — the renderer does).
 */
export function createChunkStream(seed, radius = 4, chron = null, obstacles = null) {
  /** @type {Map<string, {cx:number, cy:number, solid:Uint8Array, variant:Uint8Array, props:Int8Array, propTint:Uint8Array, propH:Uint8Array, overlay:Uint8Array, ovH:Uint8Array, ovTint:Uint8Array, ovFlags:Uint8Array}>} */
  const chunks = new Map();
  let generated = 0, evicted = 0;
  let lastCX = NaN, lastCY = NaN;
  let seenRev = chron && typeof chron.rev === "function" ? chron.rev() : -1;
  const key = (cx, cy) => cx + ":" + cy;

  // Chronicle mutation invalidation: any append/clear bumps rev; drop the
  // cache so the next decode layers the new world state in. The focus-chunk
  // memo is reset too, so ensure() re-decodes around the CURRENT focus even
  // when the head never moved (stationary worm + new milestone).
  function maybeInvalidate() {
    if (!chron || typeof chron.rev !== "function") return;
    const r = chron.rev();
    if (r !== seenRev) {
      seenRev = r;
      chunks.clear();
      lastCX = NaN; lastCY = NaN;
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
    for (let ly = 0; ly < CHUNK; ly++) {
      for (let lx = 0; lx < CHUNK; lx++) {
        const x = cx * CHUNK + lx, y = cy * CHUNK + ly, i = ly * CHUNK + lx;
        const c = cellAt(seed, x, y, chron, obstacles);
        solid[i] = c.solid ? 1 : 0;
        variant[i] = c.variant;
        const p = propAt(seed, x, y, chron, obstacles);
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
      }
    }
    generated++;
    return { cx, cy, solid, variant, props, propTint, propH, overlay, ovH, ovTint, ovFlags };
  }

  function chunkAt(cx, cy) {
    const k = key(cx, cy);
    let c = chunks.get(k);
    if (!c) { c = makeChunk(cx, cy); chunks.set(k, c); }
    return c;
  }

  function stats() {
    return { loaded: chunks.size, generated, evicted, radius };
  }

  return {
    seed,
    radius,
    /** Stream chunks in around (hx, hy); evict distant ones. Cheap no-op when the focus chunk is unchanged. */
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
    /** Cached chunks overlapping the world-space rect [x0, x0+w) × [y0, y0+h). */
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
      return { loaded: chunks.size, generated, evicted, radius };
    },
  };
}