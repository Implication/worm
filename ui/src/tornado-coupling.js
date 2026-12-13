// Tornado → debris-physics coupling (worm#219): the pure, testable seam
// that wires the CYBER hurricane rig's active tornado funnels (including
// the baby tornadoes in rigs/hurricane.js) into the L1 vortex force field
// (debris-physics.js). Before this, the HURRICANE vortex sat on the camera
// target and the visible funnels only wobbled decor; now the FUNNELS are
// the force sources: each nearby twister registers a vortex at its own
// axis, and a rip pass tears roof chunks off live structures inside the
// funnel's reach so they get whirled upward and flung into neighbouring
// buildings — where the existing impact lane writes real-time ledger
// DAMAGE/COLLAPSE.
//
// DETERMINISM CONTRACT: no Math.random, no wall clock. The rip selection
// rides hashCell (chronicle.js) for positional variety + the injected
// splitmix64 stream for jitter; cooldowns key off the caller-supplied sim
// tick. Two runs over the same seed + source sequence are identical.
//
// BOUNDS:
//   * RIP_RADIUS_MAX caps a funnel's rip reach regardless of visuals,
//   * RIP_MAX_PER_SOURCE caps chunks torn per funnel per rip window,
//   * RIP_INTERVAL_S spaces the rip windows (scan cost amortised),
//   * per-cell cooldown (ripCooldownTicks sim ticks) stops one roof being
//     machine-gunned while a funnel parks over it,
//   * the cooldown tracker is LRU-bounded (RIP_TRACK_CAP).

import { createRng } from "./rng.js";
import { hashCell } from "./chronicle.js";

export const RIP_RADIUS_MAX = 9;         // hard cap on funnel rip reach (cells)
export const RIP_MAX_PER_SOURCE = 3;    // chunks torn per funnel per rip window
export const RIP_INTERVAL_S = 0.35;     // s between rip windows per ripper
export const RIP_COOLDOWN_TICKS = 90;   // sim ticks before one cell may rip again
export const RIP_TRACK_CAP = 512;       // LRU bound on the rip cooldown tracker
export const RIP_MIN_HEIGHT = 0.8;      // sub-shed cells are not roofs
export const RIP_SALT = 0x7a11c0de;    // positional ranking salt

const clampNum = (v, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
};

/**
 * Pick the `max` nearest sources to the camera, filling a caller-owned
 * result array (zero per-frame allocation). Sources need only {x, z};
 * anything else rides along by reference.
 * @param {{x: number, z: number}[] | null} sources
 * @param {number} camX @param {number} camZ scene-space camera focus
 * @param {number} max
 * @param {{src: any, d: number}[]} out preallocated entries (grown by caller)
 * @param {number} [count] valid prefix length (defaults to sources.length)
 * @returns {number} count written into `out` (nearest-first)
 */
export function selectVortexSources(sources, camX, camZ, max, out, count) {
  if (!sources || !sources.length || max <= 0 || !out || !out.length) return 0;
  const cap = Math.min(max | 0, out.length);
  if (cap <= 0) return 0;
  const total = Number.isFinite(count) ? Math.min(count | 0, sources.length) : sources.length;
  const copy = (dst, s) => { dst.src = s.src; dst.d = s.d; };
  let found = 0;
  for (let si = 0; si < total; si++) {
    const src = sources[si];
    if (!src || !Number.isFinite(src.x) || !Number.isFinite(src.z)) continue;
    const d = Math.hypot(src.x - camX, src.z - camZ);
    if (found < cap) {
      // Insertion sort into the nearest-first window (tiny n — ≤ FIELD_MAX).
      let j = found;
      while (j > 0 && out[j - 1].d > d) { copy(out[j], out[j - 1]); j--; }
      out[j].src = src; out[j].d = d;
      found++;
    } else if (d < out[cap - 1].d) {
      let j = cap - 1;
      while (j > 0 && out[j - 1].d > d) { copy(out[j], out[j - 1]); j--; }
      out[j].src = src; out[j].d = d;
    }
  }
  return found;
}

/**
 * Create the rooftop ripper.
 * @param {{ seed?: number, interval?: number, cooldownTicks?: number,
 *           maxPerSource?: number, radius?: number }} [opts]
 */
export function createTornadoRipper(opts = {}) {
  const seed = Number.isFinite(Number(opts.seed)) ? (Number(opts.seed) | 0) : 0;
  const rng = createRng(seed ^ RIP_SALT);
  const seedState = rng.state(); // reset() rewinds the stream to this
  const interval = clampNum(opts.interval === undefined ? RIP_INTERVAL_S : opts.interval, 0.05, 10);
  const cooldownTicks = clampNum(opts.cooldownTicks === undefined ? RIP_COOLDOWN_TICKS : opts.cooldownTicks, 1, 100000);
  const maxPerSource = clampNum(opts.maxPerSource === undefined ? RIP_MAX_PER_SOURCE : opts.maxPerSource, 1, 8) | 0;
  const radius = clampNum(opts.radius === undefined ? 6 : opts.radius, 1, RIP_RADIUS_MAX);
  /** @type {Map<string, number>} cell key → tick of last rip */
  const lastRip = new Map();
  let timer = 0;
  let ripsTotal = 0;
  let spawnedTotal = 0;

  /**
   * One rip window: for each funnel source, scan live structures inside the
   * funnel's reach, rank them by hashCell (deterministic positional
   * variety), and launch up to `maxPerSource` roof chunks aimed INTO the
   * funnel axis with an upward kick — the vortex then whirls and flings
   * them. The physics pool's own recycling bounds the total.
   *
   * @param {{ spawn: Function, spawnBurst?: Function }} physics debris pool
   * @param {{x: number, z: number}[]} sources funnel axes (scene space)
   * @param {{
   *   dt: number,
   *   structAt: (gx: number, gz: number) => {height: number} | null,
   *   cx: number, cz: number,   // grid→scene centering (scene = grid − c)
   *   tick: number,
   *   count?: number,           // valid prefix of `sources` (defaults to sources.length)
   *   color: () => {r: number, g: number, b: number},
   *   radius?: number,
   * }} o
   * @returns {{ ripped: {gx: number, gz: number, h: number}[], spawned: number } | null}
   *          null when the rip window hasn't elapsed (cheap no-op frames)
   */
  function ripStep(physics, sources, o) {
    const h = Number(o && o.dt);
    if (!physics || !sources || !sources.length || !Number.isFinite(h) || h <= 0) return null;
    timer -= h;
    if (timer > 0) return null;
    timer = interval;

    const R = clampNum(o.radius === undefined ? radius : o.radius, 1, RIP_RADIUS_MAX);
    const cx = Number(o.cx) || 0, cz = Number(o.cz) || 0;
    const tick = Number.isFinite(Number(o.tick)) ? Math.round(Number(o.tick)) : 0;
    const total = Number.isFinite(o.count) ? Math.min(o.count | 0, sources.length) : sources.length;
    const ripped = [];
    let spawned = 0;

    for (let si = 0; si < total; si++) {
      const src = sources[si];
      if (!src || !Number.isFinite(src.x) || !Number.isFinite(src.z)) continue;
      const sx = src.x + cx, sz = src.z + cz;   // funnel axis in grid space
      const cgx = Math.round(sx), cgz = Math.round(sz);
      // Deterministic candidate scan: every struct cell in the square,
      // ranked by hashCell so the torn roofs vary per funnel but replay
      // identically. Cells on rip cooldown are skipped entirely.
      const cands = [];
      for (let dz = -R; dz <= R; dz++) {
        for (let dx = -R; dx <= R; dx++) {
          const gx = cgx + dx, gz = cgz + dz;
          const ddx = gx - sx, ddz = gz - sz;
          if (ddx * ddx + ddz * ddz > R * R) continue;   // circular reach
          const key = gx + "," + gz;
          const last = lastRip.get(key);
          if (last !== undefined && tick - last < cooldownTicks) continue;
          const st = o.structAt ? o.structAt(gx, gz) : null;
          if (!st || !Number.isFinite(st.height) || st.height < RIP_MIN_HEIGHT) continue;
          cands.push({ gx, gz, h: st.height, rank: hashCell(seed ^ RIP_SALT, gx, gz) });
        }
      }
      cands.sort((a, b) => a.rank - b.rank);   // stable; ties keep scan order
      let count = 0;
      for (const c of cands) {
        if (count >= maxPerSource) break;
        // Scene-space roof center (matches the voxel-debris onset convention:
        // scene = grid + 0.5 − c).
        const wx = c.gx + 0.5 - cx, wz = c.gz + 0.5 - cz;
        // Aim INTO the funnel axis with an upward kick; jitter keeps the
        // swirl from stacking every chunk on one radius.
        let ax = src.x - wx, az = src.z - wz;
        const al = Math.hypot(ax, az) || 1;
        ax /= al; az /= al;
        const pull = 1.6 + rng.next() * 1.8;
        const lift = 3.4 + rng.next() * 2.6 + c.h * 0.12;
        const jit = (rng.next() - 0.5) * 1.4;
        const col = o.color ? o.color() : { r: 0.4, g: 0.45, b: 0.5 };
        const slot = physics.spawn(
          wx + (rng.next() - 0.5) * 0.4, c.h + 0.25, wz + (rng.next() - 0.5) * 0.4,
          ax * pull - az * jit, lift, az * pull + ax * jit,
          { size: 0.18 + rng.next() * 0.16, lifeMin: 3.0, lifeMax: 5.0, r: col.r, g: col.g, b: col.b },
        );
        if (slot < 0) continue;
        spawned++; count++;
        ripped.push({ gx: c.gx, gz: c.gz, h: c.h });
        lastRip.delete(key(c)); lastRip.set(key(c), tick);   // LRU touch
        while (lastRip.size > RIP_TRACK_CAP) {
          const oldest = lastRip.keys().next().value;
          if (oldest === undefined) break;
          lastRip.delete(oldest);
        }
      }
      ripsTotal += count;
      spawnedTotal += spawned;
    }
    return { ripped, spawned };
  }

  function reset() {
    lastRip.clear();
    timer = 0; ripsTotal = 0; spawnedTotal = 0;
    rng.restore(seedState);
  }

  function debug() {
    return { rips: ripsTotal, spawned: spawnedTotal, tracked: lastRip.size, interval, cooldownTicks, maxPerSource, radius };
  }

  return { ripStep, reset, debug };
}

// Cell key helper (kept out of the hot closure for clarity).
function key(c) { return c.gx + "," + c.gz; }
