// Pure deterministic voxel debris physics pool and collision-to-ledger impact lane.

import { createRng } from "./rng.js";
import { defaultArchitecture, placedAt } from "./architecture.js";

export const DEBRIS_MAX = 320;
export const FIELD_MAX = 8;
export const EVENTS_MAX = 32;
export const GRAVITY = -9.0;
export const DRAG = 0.14;
export const RESTITUTION = 0.38;
export const GROUND_FRICTION = 0.82;
export const SETTLE_SPEED = 0.55;
export const CHUNK_LIFE_MIN = 2.4;
export const CHUNK_LIFE_MAX = 4.6;
export const FIELD_ACCEL_CAP = 30;
export const IMPACT_MIN_SPEED = 2.0;
export const IMPACT_CHUNK_COOLDOWN = 0.35;
export const SHATTER_SPEED = 6.5;
export const CHUNK_BOUNCE_X = 0.45;
export const COLLAPSE_ENERGY = 5.5;
export const DAMAGE_STRONG_SPEED = 4.0;
export const IMPACT_COOLDOWN_TICKS = 45;
export const IMPACT_MAX_WRITES = 3;
export const IMPACT_TRACK_CAP = 256;

export const DS_DEAD = 0, DS_FLYING = 1, DS_SETTLED = 2;
export const DK_CHUNK = 0, DK_RUBBLE = 1;
export const EV_IMPACT = 0, EV_SHATTER = 1;
export const FK_VORTEX = 0, FK_GUST = 1;

const clampNum = (v, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
};

export function createDebrisPhysics(opts = {}) {
  const seed = Number.isFinite(Number(opts.seed)) ? (Number(opts.seed) | 0) : 0;
  const world = opts.world && typeof opts.world.sample === "function" ? opts.world : null;
  const rng = createRng(seed);
  const seedState = rng.state();

  const px = new Float32Array(DEBRIS_MAX), py = new Float32Array(DEBRIS_MAX), pz = new Float32Array(DEBRIS_MAX);
  const vx = new Float32Array(DEBRIS_MAX), vy = new Float32Array(DEBRIS_MAX), vz = new Float32Array(DEBRIS_MAX);
  const size = new Float32Array(DEBRIS_MAX), life = new Float32Array(DEBRIS_MAX), maxLife = new Float32Array(DEBRIS_MAX);
  const spin = new Float32Array(DEBRIS_MAX), rot = new Float32Array(DEBRIS_MAX);
  const cool = new Float32Array(DEBRIS_MAX);
  const cr = new Float32Array(DEBRIS_MAX), cg = new Float32Array(DEBRIS_MAX), cb = new Float32Array(DEBRIS_MAX);
  const st = new Uint8Array(DEBRIS_MAX), kind = new Uint8Array(DEBRIS_MAX);
  let cursor = 0, aliveN = 0;

  const fKind = new Uint8Array(FIELD_MAX);
  const fx = new Float32Array(FIELD_MAX), fz = new Float32Array(FIELD_MAX);
  const fRadius = new Float32Array(FIELD_MAX), fLift = new Float32Array(FIELD_MAX), fSwirl = new Float32Array(FIELD_MAX);
  const gdx = new Float32Array(FIELD_MAX), gdy = new Float32Array(FIELD_MAX), gdz = new Float32Array(FIELD_MAX);
  const fPower = new Float32Array(FIELD_MAX), fTtl = new Float32Array(FIELD_MAX), fAge = new Float32Array(FIELD_MAX);
  let fieldCursor = 0;

  const events = Array.from({ length: EVENTS_MAX }, () => ({
    kind: 0, x: 0, y: 0, z: 0, speed: 0, size: 0, r: 0, g: 0, b: 0,
  }));
  let eventCount = 0;

  const sampleOut = { ground: 0, top: null };

  function acquire() {
    for (let k = 0; k < DEBRIS_MAX; k++) {
      const i = (cursor + k) % DEBRIS_MAX;
      if (st[i] === DS_DEAD) { cursor = (i + 1) % DEBRIS_MAX; return i; }
    }
    const i = cursor;
    cursor = (cursor + 1) % DEBRIS_MAX;
    return i;
  }

  function spawn(x, y, z, sx, sy, sz, o = {}) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return -1;
    const i = acquire();
    px[i] = x; py[i] = y; pz[i] = z;
    vx[i] = Number.isFinite(sx) ? sx : 0;
    vy[i] = Number.isFinite(sy) ? sy : 0;
    vz[i] = Number.isFinite(sz) ? sz : 0;
    size[i] = clampNum(o.size, 0.04, 1.2) || 0.18;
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
      st[i] = DS_FLYING;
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

  function strike(wx, wz, o = {}) {
    if (!world) return null;
    if (!Number.isFinite(wx) || !Number.isFinite(wz)) return null;
    world.sample(wx, wz, sampleOut);
    const ground = sampleOut.ground;
    const top = sampleOut.top;
    const struck = top !== null && top !== undefined;
    const surf = struck ? Math.max(ground, top) : ground;
    // Spawn slightly inside struck structures so the next step registers py < top as a real impact.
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

  function addVortex(x, z, radius, lift, swirl, ttl) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
    let slot = -1;
    for (let k = 0; k < FIELD_MAX; k++) {
      const i = (fieldCursor + k) % FIELD_MAX;
      if (fTtl[i] <= 0) { slot = i; break; }
    }
    if (slot < 0) { slot = fieldCursor; }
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

  function step(dt) {
    eventCount = 0;
    const h = Number(dt);
    if (!Number.isFinite(h) || h <= 0) return 0;
    const step = Math.min(h, 0.05); // clamp dt to prevent tunneling on stalls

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
      if (s === DS_SETTLED) continue;
      if (cool[i] > 0) cool[i] -= step;

      let ax = 0, ay = 0, az = 0;
      for (let f = 0; f < FIELD_MAX; f++) {
        if (fTtl[f] <= 0) continue;
        if (fKind[f] === FK_VORTEX) {
          const dx = px[i] - fx[f], dz = pz[i] - fz[f];
          const d2 = dx * dx + dz * dz;
          const R = fRadius[f];
          if (d2 > R * R) continue;
          const d = Math.sqrt(Math.max(d2, 0.02)); // avoid axis singularity
          const fall = 1 - d / R;
          const inv = 1 / d;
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
      const hCap = Math.hypot(ax, az);
      if (hCap > FIELD_ACCEL_CAP) { const k = FIELD_ACCEL_CAP / hCap; ax *= k; az *= k; }
      ay = clampNum(ay, -FIELD_ACCEL_CAP, FIELD_ACCEL_CAP * 0.8);

      vy[i] += (GRAVITY + ay) * step;
      vx[i] += ax * step;
      vz[i] += az * step;
      vx[i] *= dragMul; vy[i] *= dragMul; vz[i] *= dragMul;
      px[i] += vx[i] * step;
      py[i] += vy[i] * step;
      pz[i] += vz[i] * step;
      rot[i] += spin[i] * step;

      if (world) world.sample(px[i], pz[i], sampleOut);
      else { sampleOut.ground = 0; sampleOut.top = null; }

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
            st[i] = DS_DEAD;
            continue;
          }
          vx[i] = -vx[i] * CHUNK_BOUNCE_X;
          vz[i] = -vz[i] * CHUNK_BOUNCE_X;
          vy[i] = Math.abs(vy[i]) * 0.35 + 0.6;
          spin[i] *= 0.6;
        }
      }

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

  function aliveCount() {
    let n = 0;
    for (let i = 0; i < DEBRIS_MAX; i++) if (st[i] !== DS_DEAD) n++;
    return n;
  }

  function readSlot(i, out) {
    if (st[i] === DS_DEAD || i < 0 || i >= DEBRIS_MAX) return null;
    out.x = px[i]; out.y = py[i]; out.z = pz[i];
    out.size = size[i]; out.life = life[i]; out.maxLife = maxLife[i];
    out.rot = rot[i];
    out.r = cr[i]; out.g = cg[i]; out.b = cb[i];
    out.kind = kind[i]; out.st = st[i];
    out.vx = vx[i]; out.vy = vy[i]; out.vz = vz[i];
    return out;
  }

  // Deterministic FNV-1a fingerprint over quantized live chunks and fields (replay/test hook).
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

// Translates debris-structure impacts into bounded World Mutation Ledger writes.
// Authored downtown cores are immune; intact structures take DAMAGE before COLLAPSE.
export function createImpactLane(opts = {}) {
  const ledger = opts.ledger && typeof opts.ledger.append === "function" ? opts.ledger : null;
  const cooldown = clampNum(opts.cooldownTicks === undefined ? IMPACT_COOLDOWN_TICKS : opts.cooldownTicks, 1, 100000);
  const maxWrites = clampNum(opts.maxWrites === undefined ? IMPACT_MAX_WRITES : opts.maxWrites, 1, 64) | 0;
  const trackCap = clampNum(opts.trackCap === undefined ? IMPACT_TRACK_CAP : opts.trackCap, 1, 4096) | 0;
  const lastHit = new Map();
  let writes = 0;
  let lastKind = "";

  function beginStep() { writes = 0; }

  function impact(arg) {
    if (!ledger || !arg) return null;
    if (writes >= maxWrites) return null;
    const cellX = Number(arg.cellX), cellY = Number(arg.cellY);
    if (!Number.isFinite(cellX) || !Number.isFinite(cellY)) return null;
    const a = arg.arch || defaultArchitecture();
    const cx = Math.round(cellX), cy = Math.round(cellY);
    if (placedAt(a, cx, cy)) return null;
    const S = a.slot;
    const sx = Math.floor(cx / S), sy = Math.floor(cy / S);
    const key = sx + "," + sy;
    const t = Number.isFinite(Number(arg.t)) ? Math.round(Number(arg.t)) : 0;
    const last = lastHit.get(key);
    if (last !== undefined && t - last < cooldown) return null;
    const st = typeof ledger.slotState === "function"
      ? ledger.slotState(Number.isFinite(Number(arg.seed)) ? (arg.seed | 0) : 0, a, sx, sy)
      : null;
    if (!st || !st.structure) return null;
    const speed = Number.isFinite(Number(arg.speed)) ? Number(arg.speed) : 0;
    let kind = null;
    let data = null;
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
    lastHit.delete(key); lastHit.set(key, t); // LRU refresh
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