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

// Terrain for one cell. `solid` cells are district blocks the worm must
// avoid (they feed game.js isDanger); `variant` 0..3 shapes the block look.
// Cells inside the spawn safe zone are always open so a reset never traps —
// chronicle overlays never touch the zone either (pristine spawn).
// `chron` (optional, worm#66): World Scribe overlay mutations layered on the
// base terrain — RUIN/OBELISK cells turn solid, BOULEVARD/RECLAIM cells open
// up. Absent chron ⇒ pure base world (unchanged behavior for all callers).
export function cellAt(seed, x, y, chron) {
  if (Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS) return { solid: false, variant: 0 };
  const h = hashCell(seed, x, y);
  let solid = (h % 100) < SOLID_PCT;
  const variant = (h >>> 8) & 3;
  if (chron) {
    const ov = overlayOf(chron, x, y, SAFE_RADIUS);
    if (ov) {
      if (ov.code === OV.RUIN || ov.code === OV.OBELISK) solid = true;
      else if (ov.code === OV.BOULEVARD || ov.code === OV.RECLAIM) solid = false;
    }
  }
  return { solid, variant };
}

export function cellSolid(seed, x, y, chron) {
  return cellAt(seed, x, y, chron).solid;
}

// Decor prop for one open cell. kind: 0 none, 1 neon pylon (glow),
// 2 floor stud (glow), 3 low slab (solid-looking decor). `tint` 0..3 and
// `h` 0..1 (rounded to a byte) vary look/height deterministically.
// Chronicle-solid cells (worm#66 ruins/obelisks) carry no base props.
export function propAt(seed, x, y, chron) {
  if (cellSolid(seed, x, y, chron)) return { kind: 0, tint: 0, h: 0 };
  const h = hashCell(seed ^ 0x5f3a7c11, x, y);
  const r = h % 100;
  const tint = (h >>> 8) & 3;
  const hv = ((h >>> 10) & 255) / 255;
  if (r >= PROP_PCT) return { kind: 0, tint, h: hv };
  const kind = r < 4 ? 1 : r < 7 ? 2 : 3;
  return { kind, tint, h: hv };
}

// Phase-zone cells: district blocks (solid) plus cell-occupying props —
// neon pylons (kind 1) and low slabs (kind 3). Floor studs (kind 2) are
// flush floor lights and stay outside the zone. The worm PHASES THROUGH
// these cells (the renderer sells it with a themed glitch-hologram effect —
// see SANDBOX_SKINS.phase); movement never blocks on them. Sensors keep
// reading cellAt/cellSolid/propAt unchanged; food spawning avoids the zone.
// `chron` (optional, worm#66): chronicle mutations count as terrain — a ruin
// cell is phase-zone blocked, a boulevard cell food can spawn on.
export function cellBlocked(seed, x, y, chron) {
  if (cellSolid(seed, x, y, chron)) return true;
  if (chron) {
    const ov = overlayOf(chron, x, y, SAFE_RADIUS);
    // Cleared cells (boulevard/reclaim) are open ground: the overlay
    // structure suppresses the base decor visually, so sensors must not see
    // a phantom blocker there either.
    if (ov && (ov.code === OV.BOULEVARD || ov.code === OV.RECLAIM)) return false;
  }
  const k = propAt(seed, x, y, chron).kind;
  return k === 1 || k === 3;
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
 * @returns {number[]}
 */
export function phasingSegments(seed, worm, out, chron) {
  const res = out || [];
  res.length = 0;
  for (let i = 0; i < worm.length; i++) {
    if (cellBlocked(seed, worm[i].x, worm[i].y, chron)) res.push(i);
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
 */
export function createChunkStream(seed, radius = 4, chron = null) {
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
        const c = cellAt(seed, x, y, chron);
        solid[i] = c.solid ? 1 : 0;
        variant[i] = c.variant;
        const p = propAt(seed, x, y, chron);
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