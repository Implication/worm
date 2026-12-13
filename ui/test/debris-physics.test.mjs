// Voxel debris & impact physics (worm#218): pure-core acceptance tests.
// Covers the issue's test matrix: debris trajectories, vortex lift, blast
// impulse, structure collision detection, ledger damage writes (DAMAGE /
// COLLAPSE / downtown immunity / per-slot cooldown), pool bounds (hard caps,
// event buffer, dt clamp, garbage input) and cleanup (reset + seeded replay
// determinism via digest()).
import test from "node:test";
import assert from "node:assert/strict";
import {
  createDebrisPhysics, createImpactLane,
  DEBRIS_MAX, FIELD_MAX, EVENTS_MAX,
  DS_DEAD, DS_FLYING, DS_SETTLED,
  DK_CHUNK, DK_RUBBLE, EV_IMPACT, EV_SHATTER,
  GRAVITY, IMPACT_MIN_SPEED, SHATTER_SPEED, COLLAPSE_ENERGY,
  IMPACT_COOLDOWN_TICKS,
} from "../src/debris-physics.js";
import { createWorldLedger } from "../src/world-ledger.js";
import { resolveArchitecture, placedAt } from "../src/architecture.js";

const SEED = 4242;
const CYBER = resolveArchitecture("CYBER", null);
const DT = 1 / 60;

// Flat world adapter: constant ground, optional per-cell structure tops
// ("gx,gz" → height). Mirrors the rig's contract without the renderer.
function flatWorld(opts = {}) {
  const ground = opts.ground !== undefined ? opts.ground : 0;
  const tops = opts.tops || null;
  return {
    sample(x, z, out) {
      out.ground = ground;
      out.top = null;
      if (tops) {
        const k = Math.round(x) + "," + Math.round(z);
        if (tops.has(k)) out.top = tops.get(k);
      }
    },
  };
}

function physics(opts = {}) {
  return createDebrisPhysics({ seed: opts.seed === undefined ? 7 : opts.seed, world: opts.world === undefined ? flatWorld() : opts.world });
}

// Read one chunk slot's live state (null when dead).
function read(p, i) {
  return p.readSlot(i, { x: 0, y: 0, z: 0, size: 0, life: 0, maxLife: 0, rot: 0, r: 0, g: 0, b: 0, kind: 0, st: 0 });
}

// Collect every live chunk position (deterministic slot order).
function positions(p) {
  const out = [];
  for (let i = 0; i < DEBRIS_MAX; i++) {
    const s = read(p, i);
    if (s) out.push([+s.x.toFixed(6), +s.y.toFixed(6), +s.z.toFixed(6)]);
  }
  return out;
}

// Recording ledger: real session-only store + full append history.
function recordingLedger(capacity = 512) {
  const inner = createWorldLedger({ storage: null, capacity });
  const appends = [];
  return {
    appends,
    append(kind, sx, sy, data, opts) {
      const m = inner.append(kind, sx, sy, data, opts);
      if (m) appends.push(m);
      return m;
    },
    list: () => inner.list(),
    slotState: (s, a, x, y) => inner.slotState(s, a, x, y),
  };
}

// First procedural structure slot in a scan window (authored downtown cells
// are skipped — the ledger lane never targets them).
function findStructSlot(ledger, arch, seed, lo = 8, hi = 16) {
  const S = arch.slot;
  for (let sy = lo; sy <= hi; sy++) {
    for (let sx = lo; sx <= hi; sx++) {
      if (placedAt(arch, sx * S + (S >> 1), sy * S + (S >> 1))) continue;
      const st = ledger.slotState(seed, arch, sx, sy);
      if (st && st.structure) return { sx, sy };
    }
  }
  return null;
}

// ---- trajectories ------------------------------------------------------------

test("spawn → ballistic flight → ground bounce → settle", () => {
  const p = physics();
  // Launch upward: apex, then gravity wins; the chunk bounces and settles.
  const j = p.spawn(0, 5, 0, 0, 8, 0, { size: 0.2, life: 30 });
  assert.ok(j >= 0);
  assert.equal(p.snapshot().flying, 1);
  let apex = 5, settledAt = -1;
  for (let k = 0; k < 600; k++) {
    p.step(DT);
    const s = read(p, j);
    if (!s) break; // lifetime expiry (not expected with life=30)
    if (s.y > apex) apex = s.y;
    if (s.st === DS_SETTLED) { settledAt = k; break; }
  }
  assert.ok(apex > 5.5, "chunk must rise before falling (apex=" + apex + ")");
  assert.ok(settledAt > 0, "chunk must settle on the ground");
  const snap = p.snapshot();
  assert.equal(snap.settled, 1);
  assert.equal(snap.flying, 0);
});

test("lifetime expiry kills the chunk (no leak past the pool)", () => {
  const p = physics();
  p.spawn(0, 1, 0, 0, 0, 0, { size: 0.2, life: 0.5 });
  assert.equal(p.snapshot().alive, 1);
  for (let k = 0; k < 60; k++) p.step(DT); // 1 s > 0.5 s lifetime
  assert.equal(p.snapshot().alive, 0);
  assert.equal(read(p, 0), null);
});

test("gravity pulls a launched chunk down (ballistic sanity)", () => {
  const p = physics({ world: null }); // no adapter → flat ground at 0
  const i = p.spawn(0, 10, 0, 0, 0, 0, { size: 0.2, life: 30 });
  p.step(DT);
  const s = read(p, i);
  assert.ok(s.y < 10, "y must decrease under gravity");
  assert.ok(p.validate().ok);
});

// ---- force fields --------------------------------------------------------------

test("vortex lifts chunks and imparts tangential swirl", () => {
  const spawnAt = (p) => p.spawn(3, 1, 0, 0, 0, 0, { size: 0.2, life: 30 });
  const a = physics();
  const b = physics();
  spawnAt(a); spawnAt(b);
  a.addVortex(0, 0, 6, 12, 8, 5);
  for (let k = 0; k < 60; k++) { a.step(DT); b.step(DT); }
  const sa = read(a, 0), sb = read(b, 0);
  assert.ok(sa.y > sb.y, "vortex lift must hold the chunk higher (a=" + sa.y + " b=" + sb.y + ")");
  // At +x of the axis the tangential swirl points +z (counter-clockwise from +Y).
  assert.ok(sa.z > sb.z + 0.2, "swirl must deflect the chunk tangentially");
});

test("gust accelerates chunks along its direction (downdraft pushes down)", () => {
  const p = physics();
  const control = physics();
  p.spawn(0, 3, 0, 0, 0, 0, { size: 0.2, life: 30 });   // slot 0: +x gust
  p.spawn(0, 3, 0, 0, 0, 0, { size: 0.2, life: 30 });   // slot 1: downdraft
  control.spawn(0, 3, 0, 0, 0, 0, { size: 0.2, life: 30 });
  p.addGust(1, 0, 0, 8, 5);
  p.addGust(0, -1, 0, 8, 5);
  for (let k = 0; k < 30; k++) { p.step(DT); control.step(DT); }
  const g = read(p, 0), d = read(p, 1), c = read(control, 0);
  assert.ok(g.x > 0.5, "gust must push +x (x=" + g.x + ")");
  assert.ok(d.y < c.y - 0.5, "downdraft must push the chunk below free-fall (d=" + d.y + " c=" + c.y + ")");
});

test("blast relaunches settled chunks radially and spares distant ones", () => {
  const p = physics();
  p.spawn(2, 0.05, 0, 0, 0, 0, { size: 0.2, life: 30 });   // settles immediately
  p.spawn(20, 0.05, 0, 0, 0, 0, { size: 0.2, life: 30 });  // out of radius
  p.step(DT);
  assert.equal(p.snapshot().settled, 2);
  const r = p.blast(0, 0.1, 0, 5, 10, { spawn: 4 });
  assert.equal(r.affected, 1);
  assert.ok(r.spawned >= 1);
  p.step(DT); // velocities integrate on the next step
  const near = read(p, 0), far = read(p, 1);
  assert.equal(near.st, DS_FLYING, "settled chunk inside radius must relaunch");
  assert.ok(near.x > 2.05, "impulse must push outward (+x at +x), x=" + near.x);
  assert.equal(far.st, DS_SETTLED, "chunk outside radius is untouched");
});

// ---- structure collision --------------------------------------------------------

test("fast chunk shatters on a structure (EV_SHATTER, chunk consumed)", () => {
  const tops = new Map([["5,0", 3]]);
  const p = physics({ world: flatWorld({ tops }) });
  const i = p.spawn(4, 1, 0, 8, 0, 0, { size: 0.2, life: 10 }); // speed 8 ≥ SHATTER_SPEED
  let events = 0, shattered = 0;
  for (let k = 0; k < 120 && read(p, i); k++) {
    const n = p.step(DT);
    events += n;
    for (let e = 0; e < n; e++) if (p.events[e].kind === EV_SHATTER) shattered++;
  }
  assert.ok(shattered >= 1, "high-speed structure hit must shatter");
  assert.equal(read(p, i), null, "shattered chunk is consumed");
  assert.equal(events, shattered, "exactly one event (no machine-gun re-hits)");
});

test("slow chunk bounces off a structure (EV_IMPACT, velocity reversed)", () => {
  const tops = new Map([["5,0", 3]]);
  const p = physics({ world: flatWorld({ tops }) });
  const i = p.spawn(4, 1, 0, 2.5, 0, 0, { size: 0.2, life: 10 }); // ≥ IMPACT_MIN_SPEED, < SHATTER
  let impacts = 0;
  for (let k = 0; k < 180; k++) {
    const n = p.step(DT);
    impacts += n;
    if (!read(p, i)) break;
  }
  assert.ok(impacts >= 1, "slow structure hit must register an impact");
  const s = read(p, i);
  if (s) {
    // Bounce reflects away from the face: after the hit the chunk moved -x.
    assert.ok(s.x < 4.5, "chunk must bounce back away from the structure (x=" + s.x + ")");
  }
});

test("impact events carry position, speed and chunk color", () => {
  const tops = new Map([["5,0", 3]]);
  const p = physics({ world: flatWorld({ tops }) });
  p.spawn(4, 1, 0, 8, 0, 0, { size: 0.3, life: 10, r: 0.25, g: 0.5, b: 0.75 });
  let ev = null;
  for (let k = 0; k < 60 && !ev; k++) {
    const n = p.step(DT);
    if (n) ev = { ...p.events[0] };
  }
  assert.ok(ev, "event must fire");
  assert.equal(ev.kind, EV_SHATTER);
  assert.ok(ev.x > 4 && ev.x < 5.6, "event x near the structure face");
  assert.ok(ev.speed >= SHATTER_SPEED);
  assert.ok(Math.abs(ev.r - 0.25) < 1e-6 && Math.abs(ev.g - 0.5) < 1e-6 && Math.abs(ev.b - 0.75) < 1e-6);
});

// ---- pool bounds ------------------------------------------------------------------

test("pool never grows past DEBRIS_MAX (recycling, not allocation)", () => {
  const p = physics();
  for (let k = 0; k < DEBRIS_MAX + 64; k++) {
    p.spawn((k % 20) - 10, 1 + (k % 5) * 0.2, 0, 0, 1, 0, { size: 0.2, life: 99 });
  }
  assert.equal(p.aliveCount(), DEBRIS_MAX);
  assert.equal(p.snapshot().cap, DEBRIS_MAX);
  p.step(DT);
  assert.ok(p.validate().ok, "no NaN after cap-pressure stepping");
});

test("field pool is bounded (FIELD_MAX) and events buffer is EVENTS_MAX", () => {
  const p = physics();
  for (let k = 0; k < FIELD_MAX + 3; k++) p.addVortex(k, k, 4, 5, 5, 2);
  assert.equal(p.snapshot().fields, FIELD_MAX);
  assert.equal(p.events.length, EVENTS_MAX);
});

test("garbage dt and garbage spawn inputs are rejected without NaN", () => {
  const p = physics();
  assert.equal(p.step(NaN), 0);
  assert.equal(p.step(0), 0);
  assert.equal(p.step(-1), 0);
  assert.equal(p.spawn(NaN, 0, 0, 0, 0, 0), -1);
  assert.equal(p.spawn(0, Infinity, 0, 0, 0, 0), -1);
  p.spawnBurst(0, 1, 0, 8, {});
  for (let k = 0; k < 30; k++) p.step(DT);
  assert.ok(p.validate().ok);
});

test("dt is clamped so a stalled tab cannot tunnel through geometry", () => {
  const tops = new Map([["5,0", 3]]);
  const p = physics({ world: flatWorld({ tops }) });
  p.spawn(4, 1, 0, 8, 0, 0, { size: 0.2, life: 10 });
  // A 10 s "frame" must advance at most the 0.05 s clamp — the chunk cannot
  // cross the whole structure in one step.
  p.step(10);
  const s = read(p, 0);
  assert.ok(s && s.x < 4 + 8 * 0.05 + 1e-6, "clamped step moved x=" + (s && s.x));
});

// ---- determinism + cleanup -----------------------------------------------------------

test("same seed + same call sequence ⇒ identical digest and positions", () => {
  const run = (seed) => {
    const p = createDebrisPhysics({ seed, world: flatWorld({ ground: 0 }) });
    p.spawnBurst(0, 2, 0, 10, { r: 0.5, g: 0.4, b: 0.3 });
    p.addVortex(0, 0, 8, 6, 7, 5);
    p.addGust(1, 0.2, 0, 4, 3);
    for (let k = 0; k < 90; k++) p.step(DT);
    return { digest: p.digest(), snap: p.snapshot(), pos: positions(p) };
  };
  const a = run(SEED), b = run(SEED);
  assert.equal(a.digest, b.digest);
  assert.deepEqual(a.snap, b.snap);
  assert.deepEqual(a.pos, b.pos);
  // A different seed diverges (the stream is actually seed-sensitive).
  // NOTE: createRng forces the seed odd (Rust parity), so adjacent seeds
  // 4242/4243 normalize to the SAME stream — use a seed that differs after
  // the |1 normalization.
  const c = run(SEED + 2);
  assert.notEqual(a.digest, c.digest);
});

test("reset() clears pools/fields and rewinds the RNG stream (replay-identical)", () => {
  const fresh = createDebrisPhysics({ seed: SEED, world: flatWorld() });
  const emptyDigest = fresh.digest();
  const p = createDebrisPhysics({ seed: SEED, world: flatWorld() });
  const seq = () => {
    p.spawnBurst(0, 2, 0, 10, {});
    p.addVortex(0, 0, 8, 6, 7, 5);
    for (let k = 0; k < 90; k++) p.step(DT);
  };
  seq();
  const firstDigest = p.digest();
  p.reset();
  const snap = p.snapshot();
  assert.equal(snap.alive, 0);
  assert.equal(snap.fields, 0);
  assert.equal(p.digest(), emptyDigest, "reset must restore the empty-state digest");
  seq(); // replay: RNG rewound to seed state ⇒ identical stream
  assert.equal(p.digest(), firstDigest, "replay after reset must be byte-identical");
});

test("clearFields() drops every field immediately", () => {
  const p = physics();
  p.addVortex(0, 0, 6, 8, 8, 5);
  p.addGust(1, 0, 0, 5, 5);
  assert.equal(p.snapshot().fields, 2);
  p.clearFields();
  assert.equal(p.snapshot().fields, 0);
});

// ---- impact damage lane (collision → live ledger writes) ------------------------------

test("lane writes bounded DAMAGE to a procedural structure slot", () => {
  const ledger = recordingLedger();
  const lane = createImpactLane({ ledger });
  const slot = findStructSlot(ledger, CYBER, SEED);
  assert.ok(slot, "scan window must contain a procedural structure slot");
  const S = CYBER.slot;
  lane.beginStep();
  const res = lane.impact({ seed: SEED, arch: CYBER, cellX: slot.sx * S + 1, cellY: slot.sy * S + 1, speed: 3, t: 100 });
  assert.deepEqual(res, { kind: "DAMAGE", sx: slot.sx, sy: slot.sy });
  assert.equal(ledger.appends.length, 1);
  assert.equal(ledger.appends[0].kind, "DAMAGE");
  assert.equal(ledger.appends[0].data.amount, 1, "speed < DAMAGE_STRONG_SPEED ⇒ 1 point");
  // The fold must now report the slot as damaged.
  const st = ledger.slotState(SEED, CYBER, slot.sx, slot.sy);
  assert.equal(st.damaged, true);
});

test("strong impacts write 2-point DAMAGE; damaged slots can COLLAPSE", () => {
  const ledger = recordingLedger();
  const lane = createImpactLane({ ledger });
  const slot = findStructSlot(ledger, CYBER, SEED);
  const S = CYBER.slot;
  lane.beginStep();
  lane.impact({ seed: SEED, arch: CYBER, cellX: slot.sx * S + 1, cellY: slot.sy * S + 1, speed: 5, t: 100 });
  assert.equal(ledger.appends[0].data.amount, 2, "speed ≥ DAMAGE_STRONG_SPEED ⇒ 2 points");
  // Per-slot cooldown: too soon ⇒ no write.
  lane.beginStep();
  assert.equal(lane.impact({ seed: SEED, arch: CYBER, cellX: slot.sx * S + 1, cellY: slot.sy * S + 1, speed: 9, t: 100 + IMPACT_COOLDOWN_TICKS - 1 }), null);
  // After the cooldown, a heavy hit on the damaged slot collapses it.
  lane.beginStep();
  const res = lane.impact({ seed: SEED, arch: CYBER, cellX: slot.sx * S + 1, cellY: slot.sy * S + 1, speed: COLLAPSE_ENERGY + 1, t: 100 + IMPACT_COOLDOWN_TICKS });
  assert.equal(res.kind, "COLLAPSE");
  assert.equal(ledger.appends.length, 2);
  assert.equal(ledger.appends[1].kind, "COLLAPSE");
});

test("authored downtown cells are immune to impact damage", () => {
  const ledger = recordingLedger();
  const lane = createImpactLane({ ledger });
  const p = CYBER.placements && CYBER.placements[0];
  assert.ok(p, "CYBER spec must carry authored placements");
  assert.ok(placedAt(CYBER, p.ax, p.ay), "precondition: anchor cell is an authored placement");
  lane.beginStep();
  const res = lane.impact({ seed: SEED, arch: CYBER, cellX: p.ax, cellY: p.ay, speed: 99, t: 500 });
  assert.equal(res, null, "placed cells never take ledger damage");
  assert.equal(ledger.appends.length, 0);
});

test("lane write budget caps per-frame writes; beginStep resets it", () => {
  const ledger = recordingLedger();
  const lane = createImpactLane({ ledger, maxWrites: 2 });
  const S = CYBER.slot;
  // Two distinct structure slots.
  const a = findStructSlot(ledger, CYBER, SEED, 8, 16);
  const b = findStructSlot(ledger, CYBER, SEED, 17, 24);
  assert.ok(a && b);
  lane.beginStep();
  assert.ok(lane.impact({ seed: SEED, arch: CYBER, cellX: a.sx * S + 1, cellY: a.sy * S + 1, speed: 3, t: 10 }));
  assert.ok(lane.impact({ seed: SEED, arch: CYBER, cellX: b.sx * S + 1, cellY: b.sy * S + 1, speed: 3, t: 10 }));
  const c = findStructSlot(ledger, CYBER, SEED, 25, 32);
  assert.ok(c);
  assert.equal(lane.impact({ seed: SEED, arch: CYBER, cellX: c.sx * S + 1, cellY: c.sy * S + 1, speed: 3, t: 10 }), null, "third write of the frame is refused");
  lane.beginStep();
  assert.ok(lane.impact({ seed: SEED, arch: CYBER, cellX: c.sx * S + 1, cellY: c.sy * S + 1, speed: 3, t: 20 }), "next frame writes again");
});

test("lane degrades to a no-op without a ledger and skips empty slots", () => {
  const lane = createImpactLane({});
  assert.equal(lane.impact({ seed: SEED, arch: CYBER, cellX: 40, cellY: 40, speed: 9, t: 1 }), null);
  const ledger = recordingLedger();
  const lane2 = createImpactLane({ ledger });
  // Scan for a slot with NO structure (empty procedural slot).
  let empty = null;
  const S = CYBER.slot;
  for (let sy = 8; sy <= 16 && !empty; sy++) {
    for (let sx = 8; sx <= 16 && !empty; sx++) {
      if (placedAt(CYBER, sx * S + (S >> 1), sy * S + (S >> 1))) continue;
      const st = ledger.slotState(SEED, CYBER, sx, sy);
      if (!st || !st.structure) empty = { sx, sy };
    }
  }
  assert.ok(empty, "scan window must contain an empty slot");
  lane2.beginStep();
  assert.equal(lane2.impact({ seed: SEED, arch: CYBER, cellX: empty.sx * S + 1, cellY: empty.sy * S + 1, speed: 9, t: 1 }), null);
  assert.equal(ledger.appends.length, 0);
});

test("lane slot tracker stays bounded (LRU eviction)", () => {
  const ledger = recordingLedger();
  const lane = createImpactLane({ ledger, trackCap: 4 });
  const S = CYBER.slot;
  // Impact nine distinct slots; the tracker must never exceed the cap.
  let hits = 0;
  for (let sy = 4; sy <= 12 && hits < 9; sy++) {
    for (let sx = 4; sx <= 12 && hits < 9; sx++) {
      if (placedAt(CYBER, sx * S + (S >> 1), sy * S + (S >> 1))) continue;
      const st = ledger.slotState(SEED, CYBER, sx, sy);
      if (!st || !st.structure) continue;
      lane.beginStep();
      if (lane.impact({ seed: SEED, arch: CYBER, cellX: sx * S + 1, cellY: sy * S + 1, speed: 3, t: 100 + hits * 50 })) hits++;
    }
  }
  assert.ok(hits >= 5, "test needs several structure slots (hits=" + hits + ")");
  assert.ok(lane.snapshot().tracked <= 4, "tracker must stay ≤ trackCap (tracked=" + lane.snapshot().tracked + ")");
});

test("lane impact sequence is deterministic (same inputs ⇒ same ledger log)", () => {
  const run = () => {
    const ledger = recordingLedger();
    const lane = createImpactLane({ ledger });
    const S = CYBER.slot;
    for (let k = 0; k < 6; k++) {
      const slot = findStructSlot(ledger, CYBER, SEED, 8 + k, 16 + k);
      if (!slot) continue;
      lane.beginStep();
      lane.impact({ seed: SEED, arch: CYBER, cellX: slot.sx * S + 1, cellY: slot.sy * S + 1, speed: 3 + k, t: 100 + k * 50 });
    }
    return ledger.appends.map((m) => [m.kind, m.sx, m.sy, m.data && m.data.amount, m.t]);
  };
  assert.deepEqual(run(), run());
});

test("lane snapshot reports writes and last kind", () => {
  const ledger = recordingLedger();
  const lane = createImpactLane({ ledger });
  const slot = findStructSlot(ledger, CYBER, SEED);
  const S = CYBER.slot;
  lane.beginStep();
  lane.impact({ seed: SEED, arch: CYBER, cellX: slot.sx * S + 1, cellY: slot.sy * S + 1, speed: 3, t: 100 });
  const snap = lane.snapshot();
  assert.equal(snap.writes, 1);
  assert.equal(snap.lastKind, "DAMAGE");
  assert.equal(snap.tracked, 1);
  lane.reset();
  assert.equal(lane.snapshot().tracked, 0);
});

// ---- weather strike primitive (worm#221: falling projectiles → live DAMAGE) ----

test("strike on a structure cell launches chunks inside the struck surface → live DAMAGE", () => {
  const ledger = recordingLedger();
  const lane = createImpactLane({ ledger });
  const slot = findStructSlot(ledger, CYBER, SEED);
  assert.ok(slot, "scan window must contain a procedural structure slot");
  const S = CYBER.slot;
  const cellX = slot.sx * S + 1, cellY = slot.sy * S + 1;
  const world = flatWorld({ ground: 0, tops: new Map([[cellX + "," + cellY, 3]]) });
  const p = physics({ world });
  const res = p.strike(cellX, cellY, {
    chunks: 2, rubble: 2,
    speedMin: 2.6, speedMax: 3.4, upMin: 2.4, upMax: 3.2,
  });
  assert.ok(res, "strike must return a result with a bound world");
  assert.equal(res.struckStructure, true, "the struck column carries a live structure");
  assert.equal(res.surf, 3, "surface height = structure top");
  assert.ok(res.spawned >= 2, "contact chunks must spawn (got " + res.spawned + ")");
  // Mirror the rig's frame loop (rigs/voxel-debris.js consumeEvents):
  // step → beginStep → lane.impact per collision event.
  let writes = 0;
  for (let f = 0; f < 60 && writes === 0; f++) {
    const n = p.step(DT);
    lane.beginStep();
    for (let e = 0; e < n; e++) {
      const ev = p.events[e];
      const r = lane.impact({
        seed: SEED, arch: CYBER,
        cellX: Math.round(ev.x), cellY: Math.round(ev.z),
        speed: ev.speed, t: 200 + f,
      });
      if (r) writes++;
    }
  }
  assert.ok(writes > 0, "strike chunks must write live DAMAGE through the lane");
  assert.equal(ledger.appends[0].kind, "DAMAGE");
  assert.equal(ledger.appends[0].sx, slot.sx);
  assert.equal(ledger.appends[0].sy, slot.sy);
});

test("strike on open ground: no structure hit, chunks still scatter", () => {
  const p = physics({ world: flatWorld({ ground: 0.9 }) });
  const res = p.strike(5, 5, { chunks: 2, rubble: 2 });
  assert.ok(res);
  assert.equal(res.struckStructure, false);
  assert.equal(res.surf, 0.9);
  assert.equal(res.spawned, 4, "chunks + rubble both spawn on open ground");
  assert.ok(p.aliveCount() >= 4);
});

test("strike guards: no world bound or unusable coords → null", () => {
  const noWorld = physics({ world: null });
  assert.equal(noWorld.strike(1, 1), null);
  const p = physics();
  assert.equal(p.strike(NaN, 2), null);
  assert.equal(p.strike(2, Infinity), null);
  assert.equal(p.aliveCount(), 0, "guarded strikes must not spawn anything");
});

test("strike replay determinism: same seed + strike sequence → identical digest", () => {
  const run = () => {
    const world = flatWorld({ ground: 0, tops: new Map([["3,3", 2.5], ["7,6", 4]]) });
    const p = physics({ seed: 99, world });
    p.strike(3, 3, { chunks: 2, rubble: 2 });
    p.strike(7, 6, { chunks: 3, rubble: 1 });
    p.strike(1, 9, { chunks: 1, rubble: 1 });
    for (let f = 0; f < 40; f++) p.step(DT);
    return p.digest();
  };
  assert.equal(run(), run());
});