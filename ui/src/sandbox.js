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
// seed rebuilds the exact same world after any eviction or reload.
//
// Skins: terrain reads are theme-agnostic; the renderer paints them with the
// active theme's SANDBOX_SKINS template (data.js). Nothing here imports DOM,
// three.js, or the event bus — the bus stays the integration point for
// cluster logic.

export const CHUNK = 8;          // cells per chunk side
export const SAFE_RADIUS = 3;    // Chebyshev clear zone around spawn (0,0)
export const SAND_WIN = 72;      // streamed render window size in cells (issue #57: widened from 64 so the tapered horizon ring stays off-screen)
export const SAND_HALF = SAND_WIN >> 1;   // ±half around the camera focus (shared: renderer + weatherfx)
const SOLID_PCT = 6;             // % of cells that are district blocks
const PROP_PCT = 10;             // % of open cells that carry a decor prop

// 32-bit integer hash — deterministic across engines (no float math).
export function hashCell(seed, x, y) {
  let h = (seed | 0) ^ Math.imul(x | 0, 0x27d4eb2f) ^ Math.imul(y | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

// Terrain for one cell. `solid` cells are district blocks the worm must
// avoid (they feed game.js isDanger); `variant` 0..3 shapes the block look.
// Cells inside the spawn safe zone are always open so a reset never traps.
export function cellAt(seed, x, y) {
  if (Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS) return { solid: false, variant: 0 };
  const h = hashCell(seed, x, y);
  return { solid: (h % 100) < SOLID_PCT, variant: (h >>> 8) & 3 };
}

export function cellSolid(seed, x, y) {
  return cellAt(seed, x, y).solid;
}

// Decor prop for one open cell. kind: 0 none, 1 neon pylon (glow),
// 2 floor stud (glow), 3 low slab (solid-looking decor). `tint` 0..3 and
// `h` 0..1 (rounded to a byte) vary look/height deterministically.
export function propAt(seed, x, y) {
  if (cellSolid(seed, x, y)) return { kind: 0, tint: 0, h: 0 };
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
export function cellBlocked(seed, x, y) {
  if (cellSolid(seed, x, y)) return true;
  const k = propAt(seed, x, y).kind;
  return k === 1 || k === 3;
}

/**
 * Phase-zone membership: indices of worm segments currently standing on
 * phase-zone cells (see cellBlocked). Writes into `out` (reused array) so
 * per-frame callers stay allocation-free. Pure: same seed + worm => same
 * indices, whether or not chunks are cached.
 * @param {number} seed
 * @param {{x:number, y:number}[]} worm
 * @param {number[]} [out]
 * @returns {number[]}
 */
export function phasingSegments(seed, worm, out) {
  const res = out || [];
  res.length = 0;
  for (let i = 0; i < worm.length; i++) {
    if (cellBlocked(seed, worm[i].x, worm[i].y)) res.push(i);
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
 */
export function createChunkStream(seed, radius = 4) {
  /** @type {Map<string, {cx:number, cy:number, solid:Uint8Array, variant:Uint8Array, props:Int8Array, propTint:Uint8Array, propH:Uint8Array}>} */
  const chunks = new Map();
  let generated = 0, evicted = 0;
  let lastCX = NaN, lastCY = NaN;
  const key = (cx, cy) => cx + ":" + cy;

  function makeChunk(cx, cy) {
    const solid = new Uint8Array(CHUNK * CHUNK);
    const variant = new Uint8Array(CHUNK * CHUNK);
    const props = new Int8Array(CHUNK * CHUNK);
    const propTint = new Uint8Array(CHUNK * CHUNK);
    const propH = new Uint8Array(CHUNK * CHUNK);
    for (let ly = 0; ly < CHUNK; ly++) {
      for (let lx = 0; lx < CHUNK; lx++) {
        const x = cx * CHUNK + lx, y = cy * CHUNK + ly, i = ly * CHUNK + lx;
        const c = cellAt(seed, x, y);
        solid[i] = c.solid ? 1 : 0;
        variant[i] = c.variant;
        const p = propAt(seed, x, y);
        props[i] = p.kind;
        propTint[i] = p.tint;
        propH[i] = Math.round(p.h * 255);
      }
    }
    generated++;
    return { cx, cy, solid, variant, props, propTint, propH };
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