// Voxel debris & impact physics (worm#218): the pure, testable core of the
// shared destructive-weather layer. Destructive weather used to read as
// passive ledger ticks + "fake smoke" (weatherfx Layer C debris bits that
// only bounce on the floor); this module adds the real thing underneath:
// bounded, pooled rigid-body voxel chunks that weather rigs launch through
// the air, collide with live structures, and tear pieces off as they fly.
//
// DETERMINISM CONTRACT (same shape as world-ledger.js / weather-coats.js):
// no Math.random, no Date.now, no wall clock anywhere in the simulation
// paths. Every stochastic draw rides the injected splitmix64 stream
// (rng.js createRng), reset() restores the stream to its seed state, and
// digest() fingerprints the full live state so two runs over the same seed
// + field + step sequence are provably identical. step(dt) is a pure
// function of (pool state, fields, dt, world adapter).
//
// BOUNDS (frame-budget contract — the pool never grows):
//   * DEBRIS_MAX hard pool cap; spawn recycles the oldest slot when full,
//   * FIELD_MAX concurrent force fields (vortex / gust / downdraft),
//   * EVENTS_MAX collision events per step (preallocated, reused objects),
//   * dt clamped to (0, 0.05] so a stalled tab cannot tunnel chunks,
//   * per-chunk impact cooldown (IMPACT_CHUNK_COOLDOWN) stops one chunk
//     machine-gunning the same wall across frames,
//   * the impact lane caps ledger writes per frame (IMPACT_MAX_WRITES) and
//     bounds its slot tracker (IMPACT_TRACK_CAP, LRU eviction).
//
// Zero-allocation hot path: all chunk/field/event state lives in preallocated
// typed arrays and reused objects; world sampling writes into a caller-owned
// out param (no per-chunk objects). The 3D binding (rigs/voxel-debris.js)
// owns meshes, colors and weather coupling; the arena/2D paths never load it.

import { createRng } from "./rng.js";
import { defaultArchitecture, placedAt } from "./architecture.js";

// ---- tuning bounds (pure integers / plain fractions — no wall clock) -------

export const DEBRIS_MAX = 320;        // hard pool cap (rigid-body chunks)
export const FIELD_MAX = 8;           // concurrent force fields
export const EVENTS_MAX = 32;         // collision events per step
export const GRAVITY = -9.0;          // world units/s² (renderer scale: cells)
export const DRAG = 0.14;             // linear drag per second (all axes)
export const RESTITUTION = 0.38;      // ground bounce energy retention
export const GROUND_FRICTION = 0.82;  // horizontal speed kept per ground hit
export const SETTLE_SPEED = 0.55;     // below this rebound speed a chunk settles
export const CHUNK_LIFE_MIN = 2.4;    // lifetime range (s)
export const CHUNK_LIFE_MAX = 4.6;
export const FIELD_ACCEL_CAP = 30;    // max field acceleration per axis (u/s²)
export const IMPACT_MIN_SPEED = 2.0;  // slow taps never count as impacts
export const IMPACT_CHUNK_COOLDOWN = 0.35; // s between impacts for one chunk
export const SHATTER_SPEED = 6.5;     // impact speed that shatters a chunk
export const CHUNK_BOUNCE_X = 0.45;   // horizontal speed kept after a wall hit
export const COLLAPSE_ENERGY = 5.5;   // impact speed that collapses a DAMAGED structure
export const DAMAGE_STRONG_SPEED = 4.0; // impact speed for a 2-point DAMAGE (else 1)
export const IMPACT_COOLDOWN_TICKS = 45; // sim ticks between DAMAGE on one slot
export const IMPACT_MAX_WRITES = 3;   // ledger writes per frame (lane budget)
export const IMPACT_TRACK_CAP = 256;  // lane slot tracker bound (LRU)

// Chunk states.
export const DS_DEAD = 0, DS_FLYING = 1, DS_SETTLED = 2;
// Chunk kinds (binding picks size/color/emissive treatment per kind).
export const DK_CHUNK = 0, DK_RUBBLE = 1;
// Collision event kinds: the chunk bounced off; or it shattered (the core
// kills it and the binding spawns secondary rubble/sparks from the event).
export const EV_IMPACT = 0, EV_SHATTER = 1;
// Force-field kinds.
export const FK_VORTEX = 0, FK_GUST = 1;

const clampNum = (v, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
};

/**
 * @typedef {object} DebrisWorld
 * World adapter the core samples while integrating. `sample` writes into the
 * caller-owned `out` object (zero-allocation contract) and must report:
 *   ground — the solid surface height at world (x, z) (terrain top, 0 for
 *            open ground), and
 *   top    — the LIVE STRUCTURE top height at (x, z) when the cell carries a
 *            collidable structure (ledger/spec building or district tower),
 *            else null. Chunks below `top` inside the structure volume are
 *            structure impacts; the binding maps those to ledger slots.
 * @property {(x: number, z: number, out: {ground: number, top: number | null}) => void} sample
 */

/**
 * @typedef {object} DebrisEvent
 * @property {number} kind EV_IMPACT | EV_SHATTER
 * @property {number} x world x @property {number} y world y @property {number} z world z
 * @property {number} speed impact speed at the contact
 * @property {number} size chunk size
 * @property {number} r @property {number} g @property {number} b chunk color 0..1
 */

/**
 * @typedef {object} DebrisPhysics
 * @property {(x: number, y: number, z: number, sx: number, sy: number, sz: number, opts?: any) => number} spawn
 * @property {(x: number, y: number, z: number, n: number, opts?: any) => number} spawnBurst
 * @property {(x: number, y: number, z: number, radius: number, power: number, opts?: any) => {affected: number, spawned: number}} blast
 * @property {(wx: number, wz: number, opts?: any) => {surf: number, struckStructure: boolean, spawned: number, affected: number} | null} strike weather-projectile surface strike (worm#221)
 * @property {(x: number, z: number, radius: number, lift: number, swirl: number, ttl: number) => boolean} addVortex
 * @property {(dx: number, dy: number, dz: number, power: number, ttl: number) => boolean} addGust
 * @property {() => void} clearFields
 * @property {(dt: number) => number} step advance one fixed-dt step; returns event count
 * @property {() => void} reset clear pools + fields, restore the seeded stream
 * @property {() => {alive: number, flying: number, settled: number, fields: number, cap: number}} snapshot
 * @property {() => number} aliveCount live chunk count
 * @property {(i: number, out: any) => any | null} readSlot zero-alloc per-chunk read
 * @property {() => number} digest deterministic state fingerprint (tests/replay)
 * @property {() => {ok: boolean, bad: string[]}} validate NaN audit
 * @property {DebrisEvent[]} events preallocated event buffer (read after step)
 */

/**
 * Create the debris physics pool.
 * @param {{ seed?: number, world?: DebrisWorld }} [opts]
 * @returns {DebrisPhysics}
 */
export function createDebrisPhysics(opts = {}) {
  const seed = Number.isFinite(Number(opts.seed)) ? (Number(opts.seed) | 0) : 0;
  const world = opts.world && typeof opts.world.sample === "function" ? opts.world : null;
  const rng = createRng(seed);
  const seedState = rng.state(); // reset() rewinds the stream to this

  // ---- chunk pool (preallocated; never grows) ------------------------------
  const px = new Float32Array(DEBRIS_MAX), py = new Float32Array(DEBRIS_MAX), pz = new Float32Array(DEBRIS_MAX);
  const vx = new Float32Array(DEBRIS_MAX), vy = new Float32Array(DEBRIS_MAX), vz = new Float32Array(DEBRIS_MAX);
  const size = new Float32Array(DEBRIS_MAX), life = new Float32Array(DEBRIS_MAX), maxLife = new Float32Array(DEBRIS_MAX);
  const spin = new Float32Array(DEBRIS_MAX), rot = new Float32Array(DEBRIS_MAX);
  const cool = new Float32Array(DEBRIS_MAX);           // per-chunk impact cooldown (s)
  const cr = new Float32Array(DEBRIS_MAX), cg = new Float32Array(DEBRIS_MAX), cb = new Float32Array(DEBRIS_MAX);
  const st = new Uint8Array(DEBRIS_MAX), kind = new Uint8Array(DEBRIS_MAX);
  let cursor = 0, aliveN = 0;

  // ---- force-field pool -----------------------------------------------------
  const fKind = new Uint8Array(FIELD_MAX);
  const fx = new Float32Array(FIELD_MAX), fz = new Float32Array(FIELD_MAX);
  const fRadius = new Float32Array(FIELD_MAX), fLift = new Float32Array(FIELD_MAX), fSwirl = new Float32Array(FIELD_MAX);
  const gdx = new Float32Array(FIELD_MAX), gdy = new Float32Array(FIELD_MAX), gdz = new Float32Array(FIELD_MAX);
  const fPower = new Float32Array(FIELD_MAX), fTtl = new Float32Array(FIELD_MAX), fAge = new Float32Array(FIELD_MAX);
  let fieldCursor = 0;

  // ---- event buffer (preallocated; reused every step) -----------------------
  /** @type {DebrisEvent[]} */
  const events = Array.from({ length: EVENTS_MAX }, () => ({
    kind: 0, x: 0, y: 0, z: 0, speed: 0, size: 0, r: 0, g: 0, b: 0,
  }));
  let eventCount = 0;

  // Shared world-sample out param (zero-allocation sampling).
  const sampleOut = { ground: 0, top: null };

  function acquire() {
    // First dead slot from the cursor; when the pool is full, recycle the
    // slot the cursor points at (the oldest allocation) — bounded, never
    // grows, deterministic.
    for (let k = 0; k < DEBRIS_MAX; k++) {
      const i = (cursor + k) % DEBRIS_MAX;
      if (st[i] === DS_DEAD) { cursor = (i + 1) % DEBRIS_MAX; return i; }
    }
    const i = cursor;
    cursor = (cursor + 1) % DEBRIS_MAX;
    return i;
  }

  /**
   * Launch one chunk. Returns its slot index, or -1 when the inputs are
   * unusable (pool always accepts via recycling, so -1 is garbage-in only).
   */
  function spawn(x, y, z, sx, sy, sz, o = {}) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return -1;
    const i = acquire();
    px[i] = x; py[i] = y; pz[i] = z;
    vx[i] = Number.isFinite(sx) ? sx : 0;
    vy[i] = Number.isFinite(sy) ? sy : 0;
    vz[i] = Number.isFinite(sz) ? sz : 0;
    size[i] = clampNum(o.size, 0.04, 1.2) || 0.18;
    // Explicit `life` wins (bounded to 60 s so a bad option can't mint an
    // immortal chunk); otherwise draw from the [lifeMin, lifeMax] range.
    const lo = Number.isFinite(o.lifeMin) ? o.lifeMin : CHUNK_LIFE_MIN;
    const hi = Number.isFinite(o.lifeMax) ? o.lifeMax : CHUNK_LIFE_MAX;
    const lf = Number.isFinite(o.life) && o.life > 0
      ? Math.min(o.life, 60)
      : lo + rng.next() * Math.max(0, hi - lo);
    life[i] = maxLife[i] = lf > 0 ? lf : CHUNK_LIFE_MIN;
    spin[i] = clampNum(o.spin, -14, 14) || (rng.next() - 0.5) * 9;
    rot[i] = rng.next() * Math.PI * 2;
    cool[i] = 0;
    cr[i] = clampNum(o.r, 0, 1); cg[i] = clampNum(o.g, 0, 1); cb[i] = clampNum(o.b, 0, 1);
    kind[i] = o.kind === DK_RUBBLE ? DK_RUBBLE : DK_CHUNK;
    st[i] = DS_FLYING;
    return i;
  }

  /**
   * Launch `n` chunks in a seeded random spread around (x, y, z).
   * opts: {speedMin, speedMax, upMin, upMax, sizeMin, sizeMax, lifeMin,
   *        lifeMax, r, g, b, kind, dirX, dirZ, dirBias}
   * @returns {number} chunks actually spawned
   */
  function spawnBurst(x, y, z, n, o = {}) {
    const count = clampNum(n, 0, 64) | 0;
    let spawned = 0;
    const speedMin = Number.isFinite(o.speedMin) ? o.speedMin : 1.4;
    const speedMax = Number.isFinite(o.speedMax) ? o.speedMax : 3.2;
    const upMin = Number.isFinite(o.upMin) ? o.upMin : 2.0;
    const upMax = Number.isFinite(o.upMax) ? o.upMax : 4.4;
    const sizeMin = Number.isFinite(o.sizeMin) ? o.sizeMin : 0.13;
    const sizeMax = Number.isFinite(o.sizeMax) ? o.sizeMax : 0.3;
    const dirX = Number.isFinite(o.dirX) ? o.dirX : 0;
    const dirZ = Number.isFinite(o.dirZ) ? o.dirZ : 0;
    const dirBias = clampNum(o.dirBias, 0, 1);
    for (let k = 0; k < count; k++) {
      const ang = rng.next() * Math.PI * 2;
      let hx = Math.cos(ang), hz = Math.sin(ang);
      if (dirBias > 0 && (dirX || dirZ)) {
        // Blend the random ring toward the launch direction (gust-driven
        // bursts read as directional sprays, not fireworks).
        hx = hx * (1 - dirBias) + dirX * dirBias;
        hz = hz * (1 - dirBias) + dirZ * dirBias;
        const hl = Math.hypot(hx, hz) || 1;
        hx /= hl; hz /= hl;
      }
      const sp = speedMin + rng.next() * Math.max(0, speedMax - speedMin);
      const up = upMin + rng.next() * Math.max(0, upMax - upMin);
      const sz = sizeMin + rng.next() * Math.max(0, sizeMax - sizeMin);
      if (spawn(x, y, z, hx * sp, up, hz * sp, {
        size: sz,
        lifeMin: Number.isFinite(o.lifeMin) ? o.lifeMin : undefined,
        lifeMax: Number.isFinite(o.lifeMax) ? o.lifeMax : undefined,
        r: o.r, g: o.g, b: o.b, kind: o.kind,
      }) >= 0) spawned++;
    }
    return spawned;
  }

  /**
   * Radial blast impulse (meteor impacts): every chunk within `radius` takes
   * an outward impulse scaled by (1 - d/radius) plus an upward bias; settled
   * chunks are relaunched. `opts.spawn` optionally launches extra chunks at
   * the blast center (the binding passes its rubble opts).
   * @returns {{affected: number, spawned: number}}
   */
  function blast(x, y, z, radius, power, o = {}) {
    const R = clampNum(radius, 0.5, 40);
    const P = clampNum(power, 0, 40);
    let affected = 0;
    for (let i = 0; i < DEBRIS_MAX; i++) {
      if (st[i] === DS_DEAD) continue;
      const dx = px[i] - x, dz = pz[i] - z, dy = py[i] - y;
      const d = Math.hypot(dx, dy, dz);
      if (d > R) continue;
      const fall = 1 - d / R;
      const inv = 1 / (d || 1);
      const imp = P * fall;
      vx[i] += dx * inv * imp;
      vz[i] += dz * inv * imp;
      vy[i] += imp * 0.55 + Math.abs(dy) * inv * imp * 0.3;
      spin[i] += (rng.next() - 0.5) * 6 * fall;
      st[i] = DS_FLYING; // relaunch settled chunks
      cool[i] = 0;
      affected++;
    }
    let spawned = 0;
    const n = clampNum(o.spawn, 0, 24) | 0;
    if (n > 0 && P > 0) {
      spawned = spawnBurst(x, y + 0.2, z, n, o);
    }
    return { affected, spawned };
  }

  /**
   * Weather-strike primitive (worm#221): a destructive weather projectile
   * (lava blob, ember cinder) lands at world (wx, wz). Samples the bound
   * world, launches contact chunks just INSIDE the struck surface so the
   * next step registers real structure impacts (→ the impact lane writes
   * live DAMAGE) instead of spraying harmlessly over the roof, scatters
   * rubble, and applies a small radial blast that relaunches nearby
   * settled debris. Pure mechanics: which weathers strike, their colors and
   * the strike rate are the binding's coupling (rigs/voxel-debris.js).
   * @param {number} wx world x @param {number} wz world z
   * @param {{chunks?:number, rubble?:number, blastRadius?:number, blastPower?:number,
   *   speedMin?:number, speedMax?:number, upMin?:number, upMax?:number,
   *   sizeMin?:number, sizeMax?:number, r?:number, g?:number, b?:number}} [o]
   * @returns {{surf: number, struckStructure: boolean, spawned: number, affected: number} | null}
   *   null when no world adapter is bound or the inputs are unusable.
   */
  function strike(wx, wz, o = {}) {
    if (!world) return null;
    if (!Number.isFinite(wx) || !Number.isFinite(wz)) return null;
    world.sample(wx, wz, sampleOut);
    const ground = sampleOut.ground;
    const top = sampleOut.top;
    const struck = top !== null && top !== undefined;
    // Surface height at the contact column. The rig adapter reports
    // ground == top on structure cells; test adapters report ground =
    // terrain and top = structure height — max() covers both.
    const surf = struck ? Math.max(ground, top) : ground;
    // Contact point: just inside the struck volume so the first integrated
    // step sees py < top and emits a real impact event (IMPACT_MIN_SPEED
    // applies); open ground gets a small hop above the surface.
    const y = struck ? surf - 0.15 : surf + 0.12;
    let spawned = spawnBurst(wx, y, wz, clampNum(o.chunks, 0, 16) | 0, {
      speedMin: o.speedMin, speedMax: o.speedMax,
      upMin: o.upMin, upMax: o.upMax,
      sizeMin: o.sizeMin, sizeMax: o.sizeMax,
      r: o.r, g: o.g, b: o.b, kind: DK_CHUNK,
    });
    spawned += spawnBurst(wx, surf + 0.04, wz, clampNum(o.rubble, 0, 16) | 0, {
      speedMin: 0.8, speedMax: 2.2, upMin: 0.8, upMax: 2.4,
      sizeMin: 0.06, sizeMax: 0.15,
      r: o.r, g: o.g, b: o.b, kind: DK_RUBBLE,
    });
    const b = blast(wx, y, wz, o.blastRadius || 2.2, o.blastPower || 2.0);
    return { surf, struckStructure: struck, spawned, affected: b.affected };
  }

  /**
   * Register a persistent vortex field (tornado/hurricane lift + tangential
   * swirl). Chunks inside `radius` take tangential acceleration around the
   * axis (counter-clockwise seen from +Y), a slight inward pull, and lift
   * scaled by (1 - d/radius). `ttl` seconds; the binding refreshes short-ttl
   * fields every frame so the field dies with the weather.
   */
  function addVortex(x, z, radius, lift, swirl, ttl) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
    let slot = -1;
    for (let k = 0; k < FIELD_MAX; k++) {
      const i = (fieldCursor + k) % FIELD_MAX;
      if (fTtl[i] <= 0) { slot = i; break; }
    }
    if (slot < 0) { slot = fieldCursor; } // full: overwrite (bounded, deterministic)
    fieldCursor = (slot + 1) % FIELD_MAX;
    fKind[slot] = FK_VORTEX;
    fx[slot] = x; fz[slot] = z;
    fRadius[slot] = clampNum(radius, 0.5, 60);
    fLift[slot] = clampNum(lift, -30, 30);
    fSwirl[slot] = clampNum(swirl, -40, 40);
    fTtl[slot] = clampNum(ttl, 0.05, 60);
    fAge[slot] = 0;
    return true;
  }

  /**
   * Register a directional gust / downdraft field: constant acceleration
   * (dx, dy, dz) × power on every chunk (global wind, no radius). dy < 0 is
   * a downdraft. Normalized internally when a direction is given.
   */
  function addGust(dx, dy, dz, power, ttl) {
    let slot = -1;
    for (let k = 0; k < FIELD_MAX; k++) {
      const i = (fieldCursor + k) % FIELD_MAX;
      if (fTtl[i] <= 0) { slot = i; break; }
    }
    if (slot < 0) { slot = fieldCursor; }
    fieldCursor = (slot + 1) % FIELD_MAX;
    const l = Math.hypot(dx, dy, dz) || 1;
    fKind[slot] = FK_GUST;
    gdx[slot] = dx / l; gdy[slot] = dy / l; gdz[slot] = dz / l;
    fPower[slot] = clampNum(power, -40, 40);
    fTtl[slot] = clampNum(ttl, 0.05, 60);
    fAge[slot] = 0;
    return true;
  }

  function clearFields() {
    for (let i = 0; i < FIELD_MAX; i++) { fTtl[i] = 0; fAge[i] = 0; }
  }

  /**
   * Advance the pool one fixed step. Integrates gravity + drag + force
   * fields, resolves structure impacts (emit + bounce/shatter) and ground
   * bounces/settling, and ages lifetimes. Returns the number of collision
   * events written into `events` (read them before the next step).
   * @param {number} dt seconds (clamped to (0, 0.05])
   */
  function step(dt) {
    eventCount = 0;
    const h = Number(dt);
    if (!Number.isFinite(h) || h <= 0) return 0;
    const step = Math.min(h, 0.05); // stall guard: never tunnel through geometry

    // Age fields; expired ones free their slot.
    for (let i = 0; i < FIELD_MAX; i++) {
      if (fTtl[i] <= 0) continue;
      fTtl[i] -= step;
      fAge[i] += step;
    }

    const dragMul = Math.max(0, 1 - DRAG * step);
    for (let i = 0; i < DEBRIS_MAX; i++) {
      const s = st[i];
      if (s === DS_DEAD) continue;
      life[i] -= step;
      if (life[i] <= 0) { st[i] = DS_DEAD; continue; }
      if (s === DS_SETTLED) continue; // settled chunks only fade (a blast relaunches them)
      if (cool[i] > 0) cool[i] -= step;

      // ---- force fields ----------------------------------------------------
      let ax = 0, ay = 0, az = 0;
      for (let f = 0; f < FIELD_MAX; f++) {
        if (fTtl[f] <= 0) continue;
        if (fKind[f] === FK_VORTEX) {
          const dx = px[i] - fx[f], dz = pz[i] - fz[f];
          const d2 = dx * dx + dz * dz;
          const R = fRadius[f];
          if (d2 > R * R) continue;
          const d = Math.sqrt(Math.max(d2, 0.02)); // singular-axis guard
          const fall = 1 - d / R;
          const inv = 1 / d;
          // Tangential swirl (counter-clockwise from +Y) + slight inward pull.
          const swirl = fSwirl[f] * fall;
          ax += (-dz * inv) * swirl - dx * inv * swirl * 0.22;
          az += (dx * inv) * swirl - dz * inv * swirl * 0.22;
          ay += fLift[f] * fall;
        } else {
          ax += gdx[f] * fPower[f];
          ay += gdy[f] * fPower[f];
          az += gdz[f] * fPower[f];
        }
      }
      // Cap field acceleration so stacked fields stay inside the frame budget.
      const hCap = Math.hypot(ax, az);
      if (hCap > FIELD_ACCEL_CAP) { const k = FIELD_ACCEL_CAP / hCap; ax *= k; az *= k; }
      ay = clampNum(ay, -FIELD_ACCEL_CAP, FIELD_ACCEL_CAP * 0.8);

      // ---- integrate ---------------------------------------------------------
      vy[i] += (GRAVITY + ay) * step;
      vx[i] += ax * step;
      vz[i] += az * step;
      vx[i] *= dragMul; vy[i] *= dragMul; vz[i] *= dragMul;
      px[i] += vx[i] * step;
      py[i] += vy[i] * step;
      pz[i] += vz[i] * step;
      rot[i] += spin[i] * step;

      // ---- world sample (one query per flying chunk, zero-alloc) -------------
      if (world) world.sample(px[i], pz[i], sampleOut);
      else { sampleOut.ground = 0; sampleOut.top = null; }

      // ---- structure impact ---------------------------------------------------
      const top = sampleOut.top;
      if (top !== null && top !== undefined && py[i] < top && cool[i] <= 0) {
        const speed = Math.hypot(vx[i], vy[i], vz[i]);
        if (speed >= IMPACT_MIN_SPEED) {
          const ev = events[eventCount < EVENTS_MAX ? eventCount : EVENTS_MAX - 1];
          const shatter = speed >= SHATTER_SPEED;
          ev.kind = shatter ? EV_SHATTER : EV_IMPACT;
          ev.x = px[i]; ev.y = py[i]; ev.z = pz[i];
          ev.speed = speed; ev.size = size[i];
          ev.r = cr[i]; ev.g = cg[i]; ev.b = cb[i];
          if (eventCount < EVENTS_MAX) eventCount++;
          cool[i] = IMPACT_CHUNK_COOLDOWN;
          if (shatter) {
            // The chunk is consumed by the impact — the binding spawns
            // secondary rubble/sparks from this event.
            st[i] = DS_DEAD;
            continue;
          }
          // Bounce: reflect away from the face, pop upward, damp spin.
          vx[i] = -vx[i] * CHUNK_BOUNCE_X;
          vz[i] = -vz[i] * CHUNK_BOUNCE_X;
          vy[i] = Math.abs(vy[i]) * 0.35 + 0.6;
          spin[i] *= 0.6;
        }
      }

      // ---- ground bounce / settle ---------------------------------------------
      const half = size[i] * 0.5;
      if (py[i] - half < sampleOut.ground && vy[i] <= 0) {
        py[i] = sampleOut.ground + half;
        vy[i] = -vy[i] * RESTITUTION;
        vx[i] *= GROUND_FRICTION;
        vz[i] *= GROUND_FRICTION;
        spin[i] *= 0.7;
        if (vy[i] < SETTLE_SPEED) {
          st[i] = DS_SETTLED;
          vx[i] = 0; vy[i] = 0; vz[i] = 0; spin[i] = 0;
        }
      }
    }
    return eventCount;
  }

  /** Clear every pool + field and rewind the RNG stream to its seed state. */
  function reset() {
    st.fill(DS_DEAD);
    life.fill(0); maxLife.fill(0);
    cool.fill(0); rot.fill(0); spin.fill(0);
    px.fill(0); py.fill(0); pz.fill(0);
    vx.fill(0); vy.fill(0); vz.fill(0);
    cursor = 0; aliveN = 0; eventCount = 0;
    clearFields();
    rng.restore(seedState);
  }

  function snapshot() {
    let flying = 0, settled = 0, fields = 0;
    for (let i = 0; i < DEBRIS_MAX; i++) {
      if (st[i] === DS_FLYING) flying++;
      else if (st[i] === DS_SETTLED) settled++;
    }
    for (let f = 0; f < FIELD_MAX; f++) if (fTtl[f] > 0) fields++;
    aliveN = flying + settled;
    return { alive: aliveN, flying, settled, fields, cap: DEBRIS_MAX };
  }

  /** Live chunk count (debug/probe reads; O(cap) scan, never in the hot path). */
  function aliveCount() {
    let n = 0;
    for (let i = 0; i < DEBRIS_MAX; i++) if (st[i] !== DS_DEAD) n++;
    return n;
  }

  /**
   * Zero-allocation per-chunk read for renderers: writes slot `i`'s live
   * state into the caller-owned `out` and returns it, or null when the slot
   * is dead. The binding iterates the pool with a single reused out object.
   * @param {number} i slot index
   * @param {{x:number,y:number,z:number,size:number,life:number,maxLife:number,rot:number,r:number,g:number,b:number,kind:number,st:number,vx?:number,vy?:number,vz?:number}} out
   */
  function readSlot(i, out) {
    if (st[i] === DS_DEAD || i < 0 || i >= DEBRIS_MAX) return null;
    out.x = px[i]; out.y = py[i]; out.z = pz[i];
    out.size = size[i]; out.life = life[i]; out.maxLife = maxLife[i];
    out.rot = rot[i];
    out.r = cr[i]; out.g = cg[i]; out.b = cb[i];
    out.kind = kind[i]; out.st = st[i];
    out.vx = vx[i]; out.vy = vy[i]; out.vz = vz[i];   // worm#219 readout (rip aim / debug)
    return out;
  }

  // Deterministic fingerprint: FNV-1a over the quantized live state (chunks
  // in slot order, then fields). Two physics instances over the same seed +
  // call sequence must produce identical digests — the replay/test hook.
  function digest() {
    let h = 0x811c9dc5;
    const mix = (v) => {
      const q = Math.round(v * 1000) | 0;
      h ^= q & 0xff; h = Math.imul(h, 0x01000193);
      h ^= (q >>> 8) & 0xff; h = Math.imul(h, 0x01000193);
      h ^= (q >>> 16) & 0xff; h = Math.imul(h, 0x01000193);
    };
    for (let i = 0; i < DEBRIS_MAX; i++) {
      if (st[i] === DS_DEAD) continue;
      mix(st[i]); mix(kind[i]);
      mix(px[i]); mix(py[i]); mix(pz[i]);
      mix(vx[i]); mix(vy[i]); mix(vz[i]);
      mix(size[i]); mix(life[i]); mix(rot[i]); mix(spin[i]);
    }
    for (let f = 0; f < FIELD_MAX; f++) {
      if (fTtl[f] <= 0) continue;
      mix(fKind[f]); mix(fx[f]); mix(fz[f]);
      mix(fRadius[f]); mix(fLift[f]); mix(fSwirl[f]);
      mix(gdx[f]); mix(gdy[f]); mix(gdz[f]); mix(fPower[f]); mix(fTtl[f]);
    }
    return h >>> 0;
  }

  /** NaN/Infinity audit over every pool array (debug/probe-only, O(n)). */
  function validate() {
    const bad = [];
    const check = (arr, name) => {
      for (let i = 0; i < arr.length; i++) {
        if (!Number.isFinite(arr[i])) { bad.push(name + "[" + i + "]"); break; }
      }
    };
    check(px, "px"); check(py, "py"); check(pz, "pz");
    check(vx, "vx"); check(vy, "vy"); check(vz, "vz");
    check(size, "size"); check(life, "life"); check(spin, "spin"); check(rot, "rot"); check(cool, "cool");
    return { ok: bad.length === 0, bad };
  }

  return {
    spawn, spawnBurst, blast, strike, addVortex, addGust, clearFields,
    step, reset, snapshot, digest, validate, aliveCount, readSlot, events,
  };
}

// ---- impact damage lane (collision → live ledger writes) ---------------------

/**
 * @typedef {object} ImpactLane
 * @property {() => void} beginStep reset the per-frame write budget
 * @property {(arg: {seed?: number, arch?: any, cellX: number, cellY: number, speed: number, t: number}) => {kind: string, sx: number, sy: number} | null} impact
 * @property {() => void} reset
 * @property {() => {tracked: number, writes: number}} snapshot
 */

/**
 * Create the collision → ledger damage lane. Turns debris/structure impacts
 * into bounded, real-time World Mutation Ledger writes (worm#106 vocabulary):
 *
 *   * authored downtown cores are IMMUNE (placedAt wins the read — the same
 *     immunity contract weather-coats.js uses),
 *   * per-slot cooldown (IMPACT_COOLDOWN_TICKS sim ticks) stops one building
 *     being machine-gunned by a debris stream,
 *   * an intact structure takes DAMAGE (1 point, or 2 above
 *     DAMAGE_STRONG_SPEED); only an ALREADY-DAMAGED structure hit above
 *     COLLAPSE_ENERGY collapses — chip damage never erases a building in one
 *     blow, matching the ledger's DAMAGE_MIN_TIER_FLOOR philosophy,
 *   * at most IMPACT_MAX_WRITES writes per frame (beginStep resets the
 *     budget), and the slot tracker is LRU-bounded (IMPACT_TRACK_CAP).
 *
 * Fail-soft by construction: a missing/broken ledger degrades to a no-op,
 * never a throw into the render loop. `t` is the caller-supplied sim tick
 * (game.tick) — the lane never reads a clock.
 * @param {{ ledger?: {append?: any, slotState?: any}, cooldownTicks?: number, maxWrites?: number, trackCap?: number }} [opts]
 * @returns {ImpactLane}
 */
export function createImpactLane(opts = {}) {
  const ledger = opts.ledger && typeof opts.ledger.append === "function" ? opts.ledger : null;
  const cooldown = clampNum(opts.cooldownTicks === undefined ? IMPACT_COOLDOWN_TICKS : opts.cooldownTicks, 1, 100000);
  const maxWrites = clampNum(opts.maxWrites === undefined ? IMPACT_MAX_WRITES : opts.maxWrites, 1, 64) | 0;
  const trackCap = clampNum(opts.trackCap === undefined ? IMPACT_TRACK_CAP : opts.trackCap, 1, 4096) | 0;
  /** @type {Map<string, number>} */ const lastHit = new Map();
  let writes = 0;
  let lastKind = "";

  function beginStep() { writes = 0; }

  /**
   * Resolve one impact against the ledger. Returns the written mutation's
   * { kind, sx, sy } or null when nothing was written (immune slot, cooled
   * down, no structure, budget spent, or no ledger).
   */
  function impact(arg) {
    if (!ledger || !arg) return null;
    if (writes >= maxWrites) return null;
    const cellX = Number(arg.cellX), cellY = Number(arg.cellY);
    if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) return null;
    const a = arg.arch || defaultArchitecture();
    const cx = Math.round(cellX), cy = Math.round(cellY);
    // Authored downtown immunity: placements win the read (weather-coats rule).
    if (placedAt(a, cx, cy)) return null;
    const S = a.slot;
    const sx = Math.floor(cx / S), sy = Math.floor(cy / S);
    const key = sx + "," + sy;
    const t = Number.isFinite(Number(arg.t)) ? Math.round(Number(arg.t)) : 0;
    const last = lastHit.get(key);
    if (last !== undefined && t - last < cooldown) return null;
    // Only live structures take damage; empty slots fold to a no-op (the
    // binding still spawns rubble/sparks at the contact point).
    const st = typeof ledger.slotState === "function"
      ? ledger.slotState(Number.isFinite(Number(arg.seed)) ? (arg.seed | 0) : 0, a, sx, sy)
      : null;
    if (!st || !st.structure) return null;
    const speed = Number.isFinite(Number(arg.speed)) ? Number(arg.speed) : 0;
    let kind = null;
    /** @type {any} */ let data = null;
    if (st.damaged && speed >= COLLAPSE_ENERGY) {
      kind = "COLLAPSE";
    } else if (speed >= IMPACT_MIN_SPEED) {
      kind = "DAMAGE";
      data = { amount: speed >= DAMAGE_STRONG_SPEED ? 2 : 1 };
    }
    if (!kind) return null;
    const m = ledger.append(kind, sx, sy, data || {}, {
      seed: Number.isFinite(Number(arg.seed)) ? (arg.seed | 0) : 0,
      t,
    });
    if (!m) return null;
    writes++;
    lastKind = kind;
    lastHit.delete(key); lastHit.set(key, t); // LRU touch (re-insert moves to the end)
    while (lastHit.size > trackCap) {
      const oldest = lastHit.keys().next().value;
      if (oldest === undefined) break;
      lastHit.delete(oldest);
    }
    return { kind, sx, sy };
  }

  function reset() {
    lastHit.clear();
    writes = 0;
    lastKind = "";
  }

  function snapshot() {
    return { tracked: lastHit.size, writes, lastKind };
  }

  return { beginStep, impact, reset, snapshot };
}