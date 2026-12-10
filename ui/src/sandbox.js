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
const PROP_PCT = 10;             // % of open cells that carry a decor prop
// M2 city grid: block-kind percentages (per 8×8 block hash) + per-kind hash
// salts. Streets live on the CHUNK lines themselves (isStreetCell), so block
// interiors are 7×7: a 1-cell sidewalk ring around a 5×5 building core.
const PLAZA_PCT = 22;            // % of blocks that stay open plazas
const MID_PCT = 30;              // % of the rest that are mid-rise (partial core)
const MID_FILL = 62;             // % of a mid-rise core that is built out
const BLOCK_SEED_XOR = 0x2f175c3d;   // block-kind hash stream
const MID_SEED_XOR = 0x114d7a5b;     // mid-rise cell hash stream

// M2 city grid: streets run on chunk-aligned lines — every cell with
// x ≡ 0 or y ≡ 0 (mod CHUNK) is street. Streets are always open and never
// carry props (the renderer instances lane dashes on their centerlines), so
// the procedural world reads as a street grid instead of scattered blocks.
// Pure geometry, no hash stream: identical in every port (world_sim.rs).
export function isStreetCell(x, y) {
  return x % CHUNK === 0 || y % CHUNK === 0;
}

// Building footprint for one interior (non-street) cell: each 8×8 block is
// hashed once into a kind — plaza (open), mid-rise (partial 5×5 core, low
// variants 0..3) or tower (full core, tall variants 4..7). The 1-cell ring
// inside the street lines stays open as sidewalk. Chronicle overlays still
// apply on top (a ruin field may block a street cell — world memory wins).
function buildingAt(seed, x, y) {
  const bx = Math.floor(x / CHUNK), by = Math.floor(y / CHUNK);
  const lx = x - bx * CHUNK, ly = y - by * CHUNK;
  if (lx < 2 || lx > 6 || ly < 2 || ly > 6) return { solid: false, variant: 0 };
  const hb = hashCell(seed ^ BLOCK_SEED_XOR, bx, by);
  const t = hb % 100;
  if (t < PLAZA_PCT) return { solid: false, variant: 0 };
  // M3a: variant is per-building (block hash bits), not per-cell — the whole
  // footprint shares one look so makeChunk can merge runs into single boxes.
  const v = (hb >>> 8) & 3;
  if (t < PLAZA_PCT + MID_PCT) {
    const hc = hashCell(seed ^ MID_SEED_XOR, x, y);
    if (hc % 100 >= MID_FILL) return { solid: false, variant: 0 };
    return { solid: true, variant: v };
  }
  return { solid: true, variant: 4 | v };
}

// Terrain for one cell. `solid` cells are building blocks the worm must
// avoid (they feed game.js isDanger); `variant` 0..7 shapes the block look
// (0..3 mid-rise, 4..7 tower). Cells inside the spawn safe zone are always
// open so a reset never traps — chronicle overlays never touch the zone
// either (pristine spawn).
// `chron` (optional, worm#66): World Scribe overlay mutations layered on the
// base terrain — RUIN/OBELISK cells turn solid, BOULEVARD/RECLAIM cells open
// up. Absent chron ⇒ pure base world (unchanged behavior for all callers).
export function cellAt(seed, x, y, chron) {
  if (Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS) return { solid: false, variant: 0 };
  let solid = false, variant = 0;
  if (!isStreetCell(x, y)) {
    const b = buildingAt(seed, x, y);
    solid = b.solid; variant = b.variant;
  }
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
  // M2: street lines never carry props — lane dashes own the centerline.
  if (isStreetCell(x, y)) return { kind: 0, tint: 0, h: 0 };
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
  let generated = 0, evicted = 0, redecoded = 0;
  let lastCX = NaN, lastCY = NaN;
  let seenRev = chron && typeof chron.rev === "function" ? chron.rev() : -1;
  const key = (cx, cy) => cx + ":" + cy;

  // Overlay map under the current rev (null = no chronicle info). Shared
  // reference from the chronicle's rev-cached index — immutable after build.
  function overlayMap() {
    if (!chron || typeof chron.overlayIndex !== "function") return null;
    return chron.overlayIndex(SAFE_RADIUS) || null;
  }

  // Chunk key for an overlay cell key "x:y".
  function chunkOfCell(k) {
    const ci = k.indexOf(":");
    return Math.floor((+k.slice(0, ci)) / CHUNK) + ":" + Math.floor((+k.slice(ci + 1)) / CHUNK);
  }

  let prevOverlay = overlayMap();
  // Chunk keys whose winning overlay changed at the last rev bump — the
  // surgical-invalidation working set (renderer window-skip check rides it).
  let dirty = new Set();

  // Chronicle mutation invalidation — surgical (perf M1): only chunks whose
  // winning overlay actually changed (cell code/geometry/event-id differs
  // between revs) are re-decoded; untouched payloads are pure base terrain
  // or unchanged structures and stay cached bit-identical. Full drop remains
  // for overlay *removal* (chron.clear()/disable empties the index while
  // cached payloads may still carry old structures). The focus-chunk memo
  // resets only on the full-drop path, so ensure() still re-decodes around
  // the CURRENT focus when the head never moved (stationary worm + new
  // milestone).
  function maybeInvalidate() {
    if (!chron || typeof chron.rev !== "function") return;
    const r = chron.rev();
    if (r === seenRev) return;
    seenRev = r;
    const next = overlayMap();
    const prev = prevOverlay;
    prevOverlay = next;
    dirty = new Set();
    if (prev && prev.size > 0 && (!next || next.size === 0)) {
      // Overlays were removed: cached payloads may carry stale structures.
      chunks.clear();
      lastCX = NaN; lastCY = NaN;
      return;
    }
    if (!prev || !next) return;
    // Diff the winning descriptors: buildOverlayIndex rebuilds entries with
    // fresh objects each rev, so compare the identifying tuple (code, gh,
    // id) — equal tuples render identically (h/tint/flags derive from the
    // cell coords, lore/t from the event id).
    for (const [k, v] of next) {
      const p = prev.get(k);
      if (!p || p.code !== v.code || p.gh !== v.gh || p.id !== v.id) dirty.add(chunkOfCell(k));
    }
    // Replace-in-place during iteration is safe (existing keys are not
    // revisited); makeChunk never touches the map.
    for (const [k, c] of chunks) {
      if (dirty.has(k)) { chunks.set(k, makeChunk(c.cx, c.cy)); redecoded++; }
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
    // M3a: greedy-merge base building cells into boxes. Horizontal runs of
    // same-variant, structure-free solid cells merge along x, then identical
    // spans merge vertically — a full 5×5 tower core becomes ONE instance
    // instead of 25. Overlay-owned cells never merge (structures draw
    // themselves per-cell); blocks never cross a chunk (street lines bound
    // every 8×8 block).
    const boxes = [];
    const used = new Uint8Array(CHUNK * CHUNK);
    for (let ly = 0; ly < CHUNK; ly++) {
      for (let lx = 0; lx < CHUNK; lx++) {
        const i = ly * CHUNK + lx;
        if (used[i] || !solid[i] || overlay[i]) continue;
        const v = variant[i];
        let x1 = lx;
        while (x1 + 1 < CHUNK) {
          const j = ly * CHUNK + x1 + 1;
          if (used[j] || !solid[j] || overlay[j] || variant[j] !== v) break;
          x1++;
        }
        let y1 = ly;
        grow: while (y1 + 1 < CHUNK) {
          for (let xx = lx; xx <= x1; xx++) {
            const j = (y1 + 1) * CHUNK + xx;
            if (used[j] || !solid[j] || overlay[j] || variant[j] !== v) break grow;
          }
          y1++;
        }
        for (let yy = ly; yy <= y1; yy++) {
          for (let xx = lx; xx <= x1; xx++) used[yy * CHUNK + xx] = 1;
        }
        boxes.push({ x0: lx, x1, y0: ly, y1, v });
      }
    }
    generated++;
    return { cx, cy, solid, variant, props, propTint, propH, overlay, ovH, ovTint, ovFlags, boxes };
  }

  function chunkAt(cx, cy) {
    const k = key(cx, cy);
    let c = chunks.get(k);
    if (!c) { c = makeChunk(cx, cy); chunks.set(k, c); }
    return c;
  }

  function stats() {
    return { loaded: chunks.size, generated, evicted, redecoded, dirty: dirty.size, radius };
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
    /**
     * True if any recently-changed overlay chunk overlaps the world rect.
     * The renderer uses this to skip a full window re-instance when a
     * chronicle milestone lands outside the streamed view (perf M1).
     */
    touchedInRect(x0, y0, w, h) {
      maybeInvalidate();
      for (const k of dirty) {
        const ci = k.indexOf(":");
        const ccx = +k.slice(0, ci), ccy = +k.slice(ci + 1);
        if (ccx * CHUNK < x0 + w && (ccx + 1) * CHUNK > x0 &&
            ccy * CHUNK < y0 + h && (ccy + 1) * CHUNK > y0) return true;
      }
      return false;
    },
    stats() {
      return { loaded: chunks.size, generated, evicted, redecoded, dirty: dirty.size, radius };
    },
  };
}

// ---- Reactive floor field (issue #62) ----------------------------------
// World-coordinate ring buffer for the sandbox's reactive floor: slither
// trails, eat/death ripples and weather-landing residue all tint the
// streamed sandGround tiles through it, identically to the arena's
// trailEnergy/ripple/resKind fields — but indexed by WORLD cell on a
// 64×64 torus (`((x & 63) << 6) | (y & 63)`) instead of the arena's
// bounded board, so an infinite world needs no unbounded map. Cells 64
// apart alias by design (the render window is 72 cells wide; the far
// taper hides the seam). Everything is preallocated typed arrays plus a
// fixed ripple pool: deposit/decay/update are allocation-free per frame.

export const TRAIL_MOD = 64;                  // torus side, in cells
export const TRAIL_N = TRAIL_MOD * TRAIL_MOD; // 4096 slots
const TRAIL_DECAY_S = 0.22;                   // arena trail decay constant
const TRAIL_FLOOR = 0.004;                    // arena decay cutoff
const RIP_MAX = 16;                           // pooled ripple slots (wrap = oldest overwritten)
const RIP_MS = 90;                            // ms per expanding ring (arena math)
const RIP_MAXR = 5;                           // rings before a ripple dies (arena math)

// Residue kind ids + decay lifetimes — mirror weatherfx.js's arena decal
// table (T_WET..T_SCORCH / LIFE) so both floors age residue identically.
// "ember" is deliberately absent: it is a transient settle glow, not a
// tile residue (the arena TYPE_BY_NAME excludes it too).
export const RES_BY_NAME = { wet: 1, snow: 2, lava: 3, ash: 4, petals: 5, scorch: 6 };
export const RES_LIFE = [0, 34, 52, 44, 40, 36, 58];

/** Torus slot for world cell (x, y). Negative coords wrap via two's-complement &. */
export function trailIndex(x, y) {
  return ((x & 63) << 6) | (y & 63);
}

/**
 * Create the reactive floor field. Pure data + math (no DOM/three): the
 * renderer reads energyAt/resKindAt/resAmtAt per tile and paints; the
 * weather rig deposits residue on particle landings; burst() queues
 * eat/death ripples.
 */
export function createTrailField() {
  const energy = new Float32Array(TRAIL_N);
  const resKind = new Uint8Array(TRAIL_N);
  const resAmt = new Float32Array(TRAIL_N);
  // Fixed ripple pool — slots are reused round-robin, so even the event
  // path (eat/death/reactive bursts) allocates nothing.
  const ripples = Array.from({ length: RIP_MAX }, () => ({ on: false, x: 0, y: 0, t: 0 }));
  let ripCursor = 0;
  let scan = false;   // an energy/residue decay scan is owed next update

  function addEnergy(x, y, e) {
    const i = trailIndex(x, y);
    if (e > energy[i]) energy[i] = e;
  }

  return {
    /** Slither trail under the head: unconditional 1 (arena parity). */
    deposit(x, y) {
      energy[trailIndex(x, y)] = 1;
      scan = true;
    },
    /** Eat/death shockwave: expands as a square wavefront (arena math). */
    ripple(x, y, ts) {
      const r = ripples[ripCursor];
      ripCursor = (ripCursor + 1) % RIP_MAX;
      r.on = true; r.x = x; r.y = y; r.t = ts;
    },
    /**
     * Weather residue deposit — arena accumulation semantics: a new kind
     * over the old adds 0.34, the same kind adds 0.13, both capped at 1;
     * the amount carries across kind switches. Unknown names (ember) are
     * ignored.
     */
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
    /**
     * Advance ripples, then decay energy + residue. Returns true while
     * anything is alive — the renderer re-shades only then, plus one
     * trailing pass that clears the last tint. Idle fields skip the
     * 4096-cell scan entirely (only the ripple slots are polled).
     */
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
            // Arena decay: multiply while above the floor, snap to zero at
            // or below it. `any` tracks ne > 0 (not > floor) so a cell that
            // decays just past the floor still gets its final zeroing pass.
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
    /** Debug snapshot (allocation fine outside the hot path). */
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
