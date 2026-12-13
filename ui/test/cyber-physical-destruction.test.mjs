// worm#219 — CYBER physical destruction wiring: tornado funnel coupling,
// meteor direct ledger impacts, and the blizzard electrical-grid blackout.
//
// Three layers are pinned here:
//   1. blizzard-grid.js    — pure storm lifecycle (brownout → blackout → recovery)
//   2. tornado-coupling.js — pure funnel→vortex selection + rooftop rip rules
//   3. rigs/voxel-debris.js — the binding that turns those cores into real
//      ledger DAMAGE/COLLAPSE writes and live force fields (stubbed THREE).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  createBlizzardGrid, BG_PHASE_IDLE, BG_PHASE_RAISING, BG_PHASE_RECOVERING,
  BG_OFF, BG_OFF_GAIN, BG_RAMP_S, BG_RECOVER_S,
} from "../src/blizzard-grid.js";
import {
  createTornadoRipper, selectVortexSources,
  RIP_MAX_PER_SOURCE, RIP_INTERVAL_S, RIP_COOLDOWN_TICKS, RIP_TRACK_CAP,
} from "../src/tornado-coupling.js";
import { createVoxelDebrisRig } from "../src/rigs/voxel-debris.js";
import { createWorldLedger } from "../src/world-ledger.js";
import { resolveArchitecture } from "../src/architecture.js";
import { cellAt } from "../src/sandbox.js";

const SEED = 4242;
const CYBER = resolveArchitecture("CYBER", null);
const SLOT = CYBER.slot;
const DT = 1 / 60;

// ---------------------------------------------------------------------------
// shared helpers
// ---------------------------------------------------------------------------

/** Ledger that records every append (same shape as debris-physics.test.mjs). */
function recordingLedger() {
  const inner = createWorldLedger({ storage: null, capacity: 512 });
  const appends = [];
  return {
    appends,
    append(kind, sx, sy, data, opts) {
      const m = inner.append(kind, sx, sy, data, opts);
      if (m) appends.push({ kind, sx, sy, data });
      return m;
    },
    list: () => inner.list(),
    slotState: (s, a, x, y) => inner.slotState(s, a, x, y),
  };
}

/** First cell (grid coords) whose ledger-resolved cell is a live structure. */
function firstStructCell(ledger) {
  for (let gz = -30; gz <= 30; gz++) {
    for (let gx = -30; gx <= 30; gx++) {
      const c = cellAt(SEED, gx, gz, 0, 0, CYBER, ledger);
      if (c.solid && c.struct) return { gx, gz, height: c.struct.height };
    }
  }
  return null;
}

/** Step a blizzard grid for `seconds` and return the final snapshot. */
function runGrid(grid, seconds) {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) grid.step(DT);
  return grid.snapshot();
}

// ---------------------------------------------------------------------------
// 1. Blizzard grid: progressive blackout + recovery
// ---------------------------------------------------------------------------

test("blizzard grid: idle until a storm starts", () => {
  const g = createBlizzardGrid({ seed: SEED });
  g.ensureCircuits(256);
  assert.equal(g.snapshot().phase, BG_PHASE_IDLE);
  assert.equal(g.active(), false);
  assert.equal(g.severity(), 0);
  assert.equal(g.offFraction(), 0);
  for (let i = 0; i < 256; i++) assert.equal(g.gain(i, 0), 1);
});

test("blizzard grid: brownout flickers before the blackout (progressive, not instant)", () => {
  const g = createBlizzardGrid({ seed: SEED });
  g.ensureCircuits(512);
  g.stormStart();
  assert.equal(g.snapshot().phase, BG_PHASE_RAISING);

  let sawFlicker = false;
  let prevOff = 0;
  const steps = Math.round(BG_RAMP_S / DT);
  for (let i = 0; i < steps; i++) {
    g.step(DT);
    const s = g.snapshot();
    // While the front is still rising the dark share can only grow: a circuit
    // never returns to light until severity falls below its cut threshold.
    assert.ok(s.off >= prevOff, `off count regressed at step ${i}: ${s.off} < ${prevOff}`);
    prevOff = s.off;
    if (s.flicker > 0) sawFlicker = true;
    // Nothing may be dark before the cold front has any weight.
    if (g.severity() < 0.05) assert.equal(s.off, 0);
  }
  assert.ok(sawFlicker, "expected a brownout flicker stage before the hard cuts");
});

test("blizzard grid: cold peak kills the grid — everything hard OFF, nothing still lit", () => {
  const g = createBlizzardGrid({ seed: SEED });
  g.ensureCircuits(512);
  g.stormStart();
  const s = runGrid(g, BG_RAMP_S + 3); // +3s lets the longest flicker timers expire
  assert.equal(g.severity(), 1);
  assert.equal(s.on, 0, "no circuit may stay fully lit at the cold peak");
  assert.equal(s.off, s.circuits, "the whole grid is dark at the cold peak");
  assert.ok(g.offFraction() >= 0.99);
  // OFF circuits read the dead-filament gain (never a pure 0).
  let checked = 0;
  for (let i = 0; i < s.circuits; i++) {
    if (g.gain(i, 12500) === BG_OFF_GAIN) checked++;
  }
  assert.ok(checked > s.circuits * 0.9, "most circuits must read the off gain");
});

test("blizzard grid: recovery restores staggered, then lands the exact baseline", () => {
  const g = createBlizzardGrid({ seed: SEED });
  g.ensureCircuits(512);
  g.stormStart();
  runGrid(g, BG_RAMP_S + 3);
  assert.ok(g.offFraction() > 0.9);

  g.stormEnd();
  assert.equal(g.snapshot().phase, BG_PHASE_RECOVERING);

  // Staggered: the first circuit back must be a small slice of the grid,
  // not the whole city snapping on at once.
  let firstBack = -1, atFirstBack = 0;
  const steps = Math.round(BG_RECOVER_S / DT);
  for (let i = 0; i < steps; i++) {
    g.step(DT);
    const s = g.snapshot();
    if (firstBack < 0 && s.on > 0) { firstBack = i; atFirstBack = s.on; }
  }
  assert.ok(firstBack > 0, "circuits must restore during the recovery window");
  assert.ok(atFirstBack <= g.snapshot().circuits * 0.25,
    `restoration must stagger: ${atFirstBack} circuits came back on the first frame`);

  // Past the stagger cap everything is provably back on the baseline.
  const s = runGrid(g, BG_RECOVER_S + 3);
  assert.equal(s.off, 0);
  assert.equal(s.restore, 0);
  assert.equal(s.on, s.circuits);
  assert.equal(s.phase, BG_PHASE_IDLE);
  assert.equal(g.active(), false);
  for (let i = 0; i < s.circuits; i++) assert.equal(g.gain(i, 99000), 1);
});

test("blizzard grid: same seed + same storm ⇒ identical digest; different seed ⇒ different", () => {
  const seq = (seed) => {
    const g = createBlizzardGrid({ seed });
    g.ensureCircuits(512);
    g.stormStart();
    runGrid(g, BG_RAMP_S + 0.5);
    g.stormEnd();
    runGrid(g, BG_RECOVER_S + 3);
    return g.digest();
  };
  const a = seq(SEED), b = seq(SEED), c = seq(SEED + 7);
  assert.equal(a, b, "same seed must replay bit-identically");
  assert.notEqual(a, c, "different seed must diverge");
});

test("blizzard grid: reset rewinds to the seeded stream", () => {
  const g = createBlizzardGrid({ seed: SEED });
  const play = () => {
    g.ensureCircuits(256);
    g.stormStart();
    runGrid(g, BG_RAMP_S + 0.5);
    g.stormEnd();
    runGrid(g, BG_RECOVER_S + 3);
    return g.digest();
  };
  const first = play();
  g.reset();
  assert.equal(g.snapshot().phase, BG_PHASE_IDLE);
  assert.equal(g.offFraction(), 0);
  assert.equal(play(), first, "reset() must reproduce the first run exactly");
});

test("blizzard + tornado cores carry no wall clock or Math.random", () => {
  for (const rel of ["../src/blizzard-grid.js", "../src/tornado-coupling.js"]) {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8");
    // Strip line comments: the modules document the ban by naming it.
    const code = src.split("\n").map((l) => l.replace(/\/\/.*$/, "")).join("\n");
    for (const banned of ["Math.random", "Date.now", "performance.now"]) {
      assert.ok(!code.includes(banned), `${rel} must not call ${banned}`);
    }
  }
});

// ---------------------------------------------------------------------------
// 2. Tornado coupling: vortex source selection + rooftop rip
// ---------------------------------------------------------------------------

test("vortex sources: nearest-first, capped, invalid entries skipped", () => {
  const out = Array.from({ length: 4 }, () => ({ src: null, d: 0 }));
  const srcs = [
    { x: 40, z: 0 }, { x: 1, z: 0 }, { x: NaN, z: 5 }, { x: 3, z: 0 }, { x: 0, z: 0 },
  ];
  const n = selectVortexSources(srcs, 0, 0, 3, out);
  assert.equal(n, 3);
  assert.deepEqual(out.slice(0, 3).map((e) => e.src.x), [0, 1, 3]);
  assert.equal(selectVortexSources(null, 0, 0, 3, out), 0);
  assert.equal(selectVortexSources(srcs, 0, 0, 0, out), 0);
  assert.equal(selectVortexSources(srcs, 0, 0, 3, []), 0);
});

/** Physics stub that records spawn calls (position + aim vector). */
function recordingPhysics() {
  const spawns = [];
  return {
    spawns,
    spawn(x, y, z, vx, vy, vz, opts) {
      spawns.push({ x, y, z, vx, vy, vz, opts });
      return spawns.length - 1;
    },
  };
}

/** structAt backed by an explicit cell set. */
function cellSetStruct(cells) {
  const map = new Map();
  for (const c of cells) map.set(`${c.gx},${c.gz}`, c.height ?? 5);
  return (gx, gz) => (map.has(`${gx},${gz}`) ? { height: map.get(`${gx},${gz}`) } : null);
}

const FUNNEL = { x: 0, z: 0 };
const RIP_OPTS = (structAt, tick, extra = {}) => ({
  dt: RIP_INTERVAL_S, structAt, cx: 0, cz: 0, tick,
  color: () => ({ r: 0.4, g: 0.45, b: 0.5 }), ...extra,
});

test("rip: nothing tears when no live structure is inside the funnel reach", () => {
  const phys = recordingPhysics();
  const rip = createTornadoRipper({ seed: SEED });
  const far = [{ gx: 40, gz: 40, height: 6 }];
  const r = rip.ripStep(phys, [FUNNEL], RIP_OPTS(cellSetStruct(far), 0));
  assert.ok(r, "a rip window ran");
  assert.equal(r.spawned, 0);
  assert.equal(phys.spawns.length, 0);
});

test("rip: roof chunks tear at the roofline, aimed INTO the funnel with an upward kick", () => {
  const phys = recordingPhysics();
  const rip = createTornadoRipper({ seed: SEED });
  const cells = [];
  for (let gx = -4; gx <= 4; gx++) for (let gz = -4; gz <= 4; gz++) cells.push({ gx, gz, height: 5 });
  const r = rip.ripStep(phys, [FUNNEL], RIP_OPTS(cellSetStruct(cells), 0));
  assert.ok(r.spawned >= 1, "a roof inside the reach must tear");
  assert.ok(r.spawned <= RIP_MAX_PER_SOURCE,
    `per-source cap ${RIP_MAX_PER_SOURCE} exceeded (${r.spawned})`);
  for (const s of phys.spawns) {
    assert.ok(Math.abs(s.y - 5.25) < 1e-6, "chunk must spawn at the roofline");
    const dx = FUNNEL.x - s.x, dz = FUNNEL.z - s.z;
    assert.ok(s.vx * dx + s.vz * dz > 0, "chunk velocity must aim toward the funnel axis");
    assert.ok(s.vy > 0, "chunk must be lifted");
  }
});

test("rip: sub-roof cells (sheds) are not torn", () => {
  const phys = recordingPhysics();
  const rip = createTornadoRipper({ seed: SEED });
  const cells = [{ gx: 1, gz: 0, height: 0.5 }];
  const r = rip.ripStep(phys, [FUNNEL], RIP_OPTS(cellSetStruct(cells), 0));
  assert.equal(r.spawned, 0);
});

test("rip: per-cell cooldown stops the same roof being shredded every window", () => {
  const phys = recordingPhysics();
  const rip = createTornadoRipper({ seed: SEED });
  const cells = [{ gx: 1, gz: 0, height: 5 }, { gx: -1, gz: 0, height: 5 }];
  const struct = cellSetStruct(cells);
  const first = rip.ripStep(phys, [FUNNEL], RIP_OPTS(struct, 0));
  assert.ok(first.spawned >= 1);
  const during = rip.ripStep(phys, [FUNNEL], RIP_OPTS(struct, 10));
  assert.equal(during.spawned, 0, "cells inside cooldown must not re-tear");
  const later = rip.ripStep(phys, [FUNNEL], RIP_OPTS(struct, RIP_COOLDOWN_TICKS + 1));
  assert.ok(later.spawned >= 1, "cells must be re-rippable once the cooldown expires");
});

test("rip: rip windows are spaced by the interval", () => {
  const phys = recordingPhysics();
  const rip = createTornadoRipper({ seed: SEED });
  const cells = [];
  for (let gx = -3; gx <= 3; gx++) for (let gz = -3; gz <= 3; gz++) cells.push({ gx, gz, height: 5 });
  const struct = cellSetStruct(cells);
  assert.ok(rip.ripStep(phys, [FUNNEL], RIP_OPTS(struct, 0)), "first window rips");
  const n1 = phys.spawns.length;
  // A sub-interval step is a cheap no-op frame.
  assert.equal(rip.ripStep(phys, [FUNNEL], { dt: RIP_INTERVAL_S * 0.5, structAt: struct, cx: 0, cz: 0, tick: 1, color: () => ({ r: 0.4, g: 0.45, b: 0.5 }) }), null);
  assert.equal(phys.spawns.length, n1, "no spawns between windows");
});

test("rip: cooldown tracker stays LRU-bounded", () => {
  const phys = recordingPhysics();
  const rip = createTornadoRipper({ seed: SEED });
  const cells = [];
  for (let gx = -20; gx <= 20; gx++) for (let gz = -20; gz <= 20; gz++) cells.push({ gx, gz, height: 5 });
  const struct = cellSetStruct(cells);
  // Sweep the funnel across many blocks so many distinct cells get touched.
  for (let k = 0; k < 400; k++) {
    const f = { x: (k % 20) * 2 - 20, z: Math.floor(k / 20) * 2 - 20 };
    rip.ripStep(phys, [f], RIP_OPTS(struct, k + 1));
  }
  assert.ok(rip.debug().tracked <= RIP_TRACK_CAP,
    `tracker ${rip.debug().tracked} exceeded cap ${RIP_TRACK_CAP}`);
});

test("rip: same seed ⇒ identical tear pattern", () => {
  const cells = [];
  for (let gx = -5; gx <= 5; gx++) for (let gz = -5; gz <= 5; gz++) cells.push({ gx, gz, height: 4 + ((gx + gz) % 3) });
  const struct = cellSetStruct(cells);
  const run = (seed) => {
    const phys = recordingPhysics();
    const rip = createTornadoRipper({ seed });
    for (let k = 0; k < 12; k++) rip.ripStep(phys, [FUNNEL], RIP_OPTS(struct, k + 1));
    assert.ok(phys.spawns.length > 0, "seed run must produce tears");
    return JSON.stringify(phys.spawns.map((s) =>
      [s.x, s.y, s.z, s.vx, s.vy, s.vz].map((v) => v.toFixed(6))));
  };
  assert.equal(run(SEED), run(SEED));
  assert.notEqual(run(SEED), run(SEED + 11));
});

// ---------------------------------------------------------------------------
// 3. Rig binding: stubbed THREE, real ledger + real cellAt
// ---------------------------------------------------------------------------

function v3like() {
  return {
    x: 0, y: 0, z: 0,
    set(a, b, c) { this.x = a; this.y = b; this.z = c; return this; },
  };
}

/** THREE.Color stand-in: hex set() + setRGB() + r/g/b reads. */
function colorLike() {
  return {
    r: 0, g: 0, b: 0,
    set(hex) {
      const s = String(hex).replace("#", "");
      this.r = parseInt(s.slice(0, 2), 16) / 255;
      this.g = parseInt(s.slice(2, 4), 16) / 255;
      this.b = parseInt(s.slice(4, 6), 16) / 255;
      return this;
    },
    setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; return this; },
  };
}

function stubTHREE() {
  const v3 = v3like;
  const color = colorLike;
  class Geo { constructor() { this.dispose = () => {}; } }
  class Mat {
    constructor(o = {}) {
      Object.assign(this, o);
      this.opacity = o.opacity ?? 1;
      this.transparent = !!o.transparent;
      this.color = color();
      if (o.color != null) this.color.set(o.color);
      this.dispose = () => {};
    }
  }
  class Mesh {
    constructor(geometry, material) {
      this.geometry = geometry; this.material = material;
      this.visible = true; this.renderOrder = 0;
      this.position = v3(); this.rotation = v3(); this.scale = v3();
    }
  }
  class InstancedMesh extends Mesh {
    constructor(geometry, material, count) {
      super(geometry, material);
      this.instanceMatrix = { setUsage() {}, needsUpdate: false, writes: 0 };
      this.instanceColor = { needsUpdate: false, records: [] };
      this._count = count;
    }
    get count() { return this._count; }
    set count(v) { this._count = v; }
    setMatrixAt() { this.instanceMatrix.writes++; }
    setColorAt(i, c) { this.instanceColor.records.push({ i, r: c.r, g: c.g, b: c.b }); }
  }
  return {
    DynamicDrawUsage: 35048, AdditiveBlending: 2, DoubleSide: 2,
    BufferGeometry: Geo, RingGeometry: Geo, MeshBasicMaterial: Mat,
    MeshStandardMaterial: Mat, Mesh, InstancedMesh,
  };
}

function makeRig({ weather = "HURRICANE", theme = "CYBER", sandbox = true, reduced = false, seed = SEED } = {}) {
  const ledger = recordingLedger();
  const THREE = stubTHREE();
  const game = {
    seed, chron: 0, sandbox, tick: 100,
    env: { weather, theme, obstacles: 0 },
    arch: CYBER, ledger,
  };
  const dummy = {
    position: v3like(), rotation: v3like(), scale: v3like(),
    matrix: {}, updateMatrix() {},
  };
  const scene = { add() {}, remove() {} };
  const rig = createVoxelDebrisRig(THREE, {
    box: {}, dummy, scene, game, tmpColor: colorLike(), cx: 0, cz: 0,
    cam: { target: { x: 0, z: 0 } },
    reducedMotion: () => reduced,
  });
  return { rig, game, ledger, THREE, mesh: rig.mesh };
}

test("meteor: a CYBER impact writes live ledger DAMAGE at the struck slot + spawns a shockwave", () => {
  const { rig, ledger } = makeRig({ weather: "METEORS" });
  const cell = firstStructCell(ledger);
  assert.ok(cell, "test world must contain a structure");

  rig.meteorImpact(cell.gx, cell.gz);
  const dmg = ledger.appends.filter((a) => a.kind === "DAMAGE");
  assert.equal(dmg.length, 1, `expected one DAMAGE write, got ${JSON.stringify(ledger.appends)}`);
  assert.equal(dmg[0].sx, Math.floor(cell.gx / SLOT));
  assert.equal(dmg[0].sy, Math.floor(cell.gz / SLOT));
  assert.equal(dmg[0].data.amount, 2, "a direct meteor hit is a strong (2-point) hit");
  const d = rig.debug();
  assert.equal(d.stats.directMeteorWrites, 1);
  assert.ok(d.shocksAlive >= 1, "impact must spawn a shockwave ring");
  assert.ok(d.stats.blasts >= 1, "impact must blast rubble");
});

test("meteor: a second hit on an already-DAMAGED structure collapses it", () => {
  const { rig, game, ledger } = makeRig({ weather: "METEORS" });
  const cell = firstStructCell(ledger);
  rig.meteorImpact(cell.gx, cell.gz);
  assert.equal(ledger.appends[ledger.appends.length - 1].kind, "DAMAGE");

  // Advance past the blast rate-limiter and the per-slot impact cooldown.
  for (let i = 0; i < 25; i++) rig.update(DT, i);
  game.tick += 45;
  rig.meteorImpact(cell.gx, cell.gz);
  const kinds = ledger.appends.map((a) => a.kind);
  assert.ok(kinds.includes("COLLAPSE"), `expected a COLLAPSE after damaging, got ${kinds}`);
  assert.equal(rig.debug().stats.directMeteorWrites, 2);
});

test("meteor: an impact on open ground blasts rubble but writes no ledger damage", () => {
  const { rig, ledger } = makeRig({ weather: "METEORS" });
  let open = null;
  for (let gz = -25; gz <= 25 && !open; gz++) {
    for (let gx = -25; gx <= 25 && !open; gx++) {
      const c = cellAt(SEED, gx, gz, 0, 0, CYBER, ledger);
      if (!c.solid) open = { gx, gz };
    }
  }
  assert.ok(open, "need an open cell");
  rig.meteorImpact(open.gx, open.gz);
  assert.equal(ledger.appends.length, 0, "no structure → no ledger write");
  assert.equal(rig.debug().stats.directMeteorWrites, 0);
  assert.ok(rig.debug().stats.blasts >= 1, "the blast still happens");
});

test("meteor: arena mode (sandbox off) never writes the ledger", () => {
  const { rig, ledger } = makeRig({ weather: "METEORS", sandbox: false });
  const cell = firstStructCell(ledger);
  rig.meteorImpact(cell.gx, cell.gz);
  assert.equal(ledger.appends.length, 0);
  assert.equal(rig.debug().stats.directMeteorWrites, 0);
});

test("tornado: attached CYBER funnels become vortex sources and tear roof chunks", () => {
  const { rig, ledger } = makeRig({ weather: "HURRICANE" });
  const cell = firstStructCell(ledger);
  const twisters = [{
    x: cell.gx, z: cell.gz, segs: 6,
    segR: Float32Array.from([0.8, 1.2, 1.7, 2.2, 2.6, 2.9]),
  }];
  rig.attachTornadoField(() => twisters);

  for (let i = 0; i < 40; i++) rig.update(DT, i * 16.7);

  const d = rig.debug();
  assert.equal(d.tornadoCoupled, true, "funnels must be coupled this frame");
  assert.ok(d.twisterVortices >= 1, "the funnel must register a vortex at its axis");
  assert.ok(d.stats.rips >= 1, `funnel must tear roof chunks, got ${d.stats.rips}`);
  assert.ok(d.flying >= 1, "torn chunks must be live in the physics pool");
});

test("tornado: with no funnel attached the camera-centred vortex still runs (no regression)", () => {
  const { rig } = makeRig({ weather: "HURRICANE" });
  for (let i = 0; i < 10; i++) rig.update(DT, i * 16.7);
  const d = rig.debug();
  assert.equal(d.tornadoCoupled, false);
  assert.ok(d.fields >= 1, "camera vortex must still be present");
});

test("tornado: an empty funnel list does not couple", () => {
  const { rig } = makeRig({ weather: "HURRICANE" });
  rig.attachTornadoField(() => []);
  for (let i = 0; i < 10; i++) rig.update(DT, i * 16.7);
  assert.equal(rig.debug().tornadoCoupled, false);
});

test("blizzard ice tint: SNOWSTORM CYBER chunks read frostier than HURRICANE chunks", () => {
  const sample = (weather) => {
    const { rig, mesh } = makeRig({ weather });
    rig.wormImpact(0, 1, 0);
    mesh.instanceColor.records.length = 0;
    rig.update(DT, 30);
    const rec = mesh.instanceColor.records;
    assert.ok(rec.length >= 1, `${weather}: expected chunk colors written`);
    let br = 0;
    for (const r of rec) br += r.b - r.r;
    return br / rec.length;
  };
  const storm = sample("HURRICANE");
  const ice = sample("SNOWSTORM");
  assert.ok(ice > storm + 0.03,
    `ice-tinted chunks must be bluer (ice ${ice.toFixed(4)} vs storm ${storm.toFixed(4)})`);
});

test("rig: reduced motion keeps the lane inert (no fields, no writes, no chunks)", () => {
  const { rig, ledger } = makeRig({ weather: "HURRICANE", reduced: true });
  const cell = firstStructCell(ledger);
  rig.attachTornadoField(() => [{ x: cell.gx, z: cell.gz, segs: 6, segR: Float32Array.from([1, 1, 1, 1, 1, 2.9]) }]);
  rig.meteorImpact(cell.gx, cell.gz);
  for (let i = 0; i < 30; i++) rig.update(DT, i * 16.7);
  assert.equal(ledger.appends.length, 0);
  assert.equal(rig.debug().flying, 0);
  assert.equal(rig.debug().shocksAlive, 0);
});

test("rig: same seed + same call sequence ⇒ identical debug state", () => {
  const run = () => {
    const { rig, ledger } = makeRig({ weather: "HURRICANE" });
    const cell = firstStructCell(ledger);
    rig.attachTornadoField(() => [{
      x: cell.gx, z: cell.gz, segs: 6,
      segR: Float32Array.from([0.8, 1.2, 1.7, 2.2, 2.6, 2.9]),
    }]);
    for (let i = 0; i < 60; i++) {
      rig.update(DT, i * 16.7);
      if (i === 20) rig.meteorImpact(cell.gx, cell.gz);
      if (i === 40) rig.wormImpact(1, 1, 1);
    }
    return rig.debug();
  };
  const a = run(), b = run();
  assert.deepEqual(a, b, "rig must be deterministic for a fixed seed + call sequence");
});
