// issue #250 — the through train runs instead of standing parked.
// issue #251 — the run is a scheduled pause: the train decelerates into the
// timber-station berth, dwells with soft steam, then departs.
//
// The consist used to be four static props on the ridge. This pins the
// properties that make it a train rather than a diorama: it starts where it
// was authored, it travels, the couplings hold, the plume appears, it pulls
// into and out of the station berth smoothly, and the whole thing vanishes
// the moment the theme is not CHRISTMAS.
import { test } from "node:test";
import assert from "node:assert/strict";

import { createChristmasTrain } from "../src/rigs/christmas-train.js";
import { TRAIN } from "../src/decor/christmas.js";

// ---- Minimal THREE stand-ins ------------------------------------------
class V3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
}
class Q {}
class M4 {
  constructor() { this.elements = new Array(16).fill(0); this.p = { x: 0, y: 0, z: 0 }; }
  compose(pos, _q, scl) {
    this.p = { x: pos.x, y: pos.y, z: pos.z };
    this.s = { x: scl.x, y: scl.y, z: scl.z };
    this.elements[12] = pos.x; this.elements[13] = pos.y; this.elements[14] = pos.z;
    return this;
  }
}
class FakeInstancedMesh {
  constructor(_geo, _mat, capacity) {
    this.capacity = capacity;
    this.count = 0;
    this.instanceMatrix = { needsUpdate: false };
    this.instanceColor = null;
    this.matrices = [];
  }
  setMatrixAt(i, m) { this.matrices[i] = { x: m.p.x, y: m.p.y, z: m.p.z, s: m.s }; }
  setColorAt(i) { if (!this.instanceColor) this.instanceColor = { needsUpdate: false }; }
}
const THREE_STUB = {
  Vector3: V3,
  Quaternion: Q,
  Matrix4: M4,
  Color: class { set() { return this; } setRGB() { return this; } },
  MeshStandardMaterial: class { constructor(o) { Object.assign(this, o); } },
  InstancedMesh: FakeInstancedMesh,
};

function harness(opts = {}) {
  const game = { env: { theme: opts.theme || "CHRISTMAS" } };
  const scene = { added: [], add(o) { this.added.push(o); } };
  const rig = createChristmasTrain(THREE_STUB, {
    box: {}, scene, game,
    reducedMotion: () => !!opts.reduced,
  });
  return { rig, game, scene };
}

/** Live instance z values for the consist. */
function consistZ(rig) {
  const out = [];
  for (let i = 0; i < rig.trainMesh.count; i++) out.push(rig.trainMesh.matrices[i].z);
  return out;
}

test("the consist is built from the authored train table", () => {
  const { rig } = harness();
  assert.equal(rig.state.COUPLING.length, TRAIN.length, "one coupling per authored unit");
  assert.equal(rig.state.COUPLING[0], 0, "the leading unit has zero coupling");
  for (let i = 1; i < rig.state.COUPLING.length; i++) {
    assert.ok(rig.state.COUPLING[i] > rig.state.COUPLING[i - 1],
      "couplings increase away from the lead");
  }
});

test("the run starts where the consist was authored", () => {
  const { rig } = harness();
  rig.update(0.016, 0);
  const leadZ = Math.max(...consistZ(rig));
  // The cowcatcher leads at local z=2.62, so the loco centre is that much
  // behind the frontmost instance.
  const locoZ = rig.debug().locoZ;
  assert.ok(Math.abs(locoZ - 6.0) < 0.05, `starts at the authored z=6.0, got ${locoZ}`);
  assert.ok(leadZ > locoZ, "the locomotive leads the consist");
});

test("ts is milliseconds: one second of cruise moves the loco exactly SPEED units", () => {
  // Guards the renderer clock convention. Treating ts as seconds would make
  // this delta 1000x larger and the train would teleport instead of run.
  // Measured inside a cruise segment: the station pause legitimately bends
  // the speed profile near the berth, so the window must sit away from it.
  const { rig } = harness();
  const { cruiseWindow } = rig.state;
  rig.update(1 / 60, cruiseWindow[0]);
  const a = rig.debug().locoZ;
  rig.update(1 / 60, cruiseWindow[0] + 1000);
  const b = rig.debug().locoZ;
  const moved = b - a;
  assert.ok(Math.abs(moved - rig.state.SPEED) < 0.01,
    `1s of cruise must move ${rig.state.SPEED}u, moved ${moved.toFixed(3)}`);
});

test("the train travels: position advances with elapsed time", () => {
  const { rig } = harness();
  const [w0, w1] = rig.state.cruiseWindow;
  rig.update(0.016, w0);
  const a = rig.debug().locoZ;
  rig.update(0.016, w1);
  const b = rig.debug().locoZ;
  assert.ok(b > a + 20, `4s at cruise speed should move ~28 units, moved ${(b - a).toFixed(2)}`);
});

// ---- issue #251: the station pause ---------------------------------------

test("the train decelerates into the berth and comes to a full stop", () => {
  const { rig } = harness();
  const { BERTH_Z, BRAKE_T, DWELL } = rig.state;
  // Brake completes at BRAKE_T-ish after the first brake segment; by ts=3s
  // the train must be parked at the platform edge, not crawling past it.
  rig.update(1 / 60, 3000);
  const parked = rig.debug().locoZ;
  assert.ok(Math.abs(parked - BERTH_Z) < 0.05, `parked at the berth z=${BERTH_Z}, got ${parked}`);
  assert.ok(rig.debug().speed < 0.01, `fully stopped at the platform, speed ${rig.debug().speed}`);
  // The pause holds: position is constant through the dwell.
  const z1 = rig.debug().locoZ;
  rig.update(1 / 60, 3000 + (DWELL - 1.5) * 1000);
  assert.ok(Math.abs(rig.debug().locoZ - z1) < 1e-6, "the train waits at the platform");
  assert.ok(Math.abs(rig.debug().locoZ - BERTH_Z) < 0.05, "still at the berth after the dwell");
  // And it departs: full cruise speed is recovered after the pause.
  rig.update(1 / 60, 9000);
  assert.ok(Math.abs(rig.debug().speed - rig.state.SPEED) < 0.01,
    `departs back to cruise speed, got ${rig.debug().speed}`);
  assert.ok(rig.debug().locoZ > BERTH_Z + 5, "the train has left the platform behind");
});

test("the approach is gentle: no teleport, speed only decreases into the stop", () => {
  const { rig } = harness();
  const dt = 1 / 60;
  rig.update(dt, 0);
  let prevSpeed = rig.debug().speed;
  // Walk the first brake segment frame by frame: speed must decrease
  // monotonically (smoothstep brake) and per-frame travel must stay bounded.
  let prevZ = rig.debug().locoZ;
  for (let t = dt * 1000; t <= 2600; t += dt * 1000) {
    rig.update(dt, t);
    const d = rig.debug();
    assert.ok(d.speed <= prevSpeed + 1e-9,
      `speed must not increase while braking into the stop (t=${t})`);
    assert.ok(Math.abs(d.locoZ - prevZ) <= rig.state.SPEED * dt + 1e-6,
      `per-frame travel exceeds cruise speed — teleporting (t=${t})`);
    prevSpeed = d.speed;
    prevZ = d.locoZ;
  }
});

test("steam keeps rising while the train is paused at the platform", () => {
  const { rig } = harness();
  // Smoke accumulates on dt, not on ts — step the frames up to the pause
  // rather than jumping the clock in one update.
  for (let t = 0; t < 3000; t += 1000 / 60) rig.update(1 / 60, t + 1000 / 60);
  assert.ok(rig.debug().speed < 0.01, "parked first");
  assert.ok(rig.smokeMesh.count > 0, "the idle engine still puffs steam at the platform");
  // Puffs rise above the funnel even while the train sits still.
  const { funnel } = rig.state;
  assert.ok(rig.debug().puffMaxY > funnel.y + 0.3,
    `steam rises above the funnel while paused (maxY ${rig.debug().puffMaxY})`);
});

test("couplings hold: the consist keeps its length while moving", () => {
  const { rig } = harness();
  rig.update(0.016, 0);
  const span0 = Math.max(...consistZ(rig)) - Math.min(...consistZ(rig));
  rig.update(0.016, 9500);
  const span1 = Math.max(...consistZ(rig)) - Math.min(...consistZ(rig));
  assert.ok(Math.abs(span0 - span1) < 1e-6,
    `consist stretched: ${span0.toFixed(3)} vs ${span1.toFixed(3)}`);
  assert.ok(span0 > 15 && span0 < 25, `consist length looks like a train, got ${span0.toFixed(2)}`);
});

test("the loop happens off-run, never inside the visible village", () => {
  const { rig } = harness();
  const { RUN_FROM, RUN_TO } = rig.state;
  // Walk a whole cycle and assert the wrap only ever occurs outside the
  // village's visible extent (|z| <= 24).
  let wraps = 0, prev = null;
  for (let t = 0; t <= 32; t += 0.25) {
    rig.update(0.25, t * 1000);
    const z = rig.debug().locoZ;
    if (prev !== null && z < prev) {
      wraps++;
      assert.ok(Math.abs(z) > 24, `wrapped at z=${z.toFixed(1)} — visible pop in the village`);
    }
    prev = z;
  }
  assert.ok(wraps >= 1, "the cycle should wrap at least once in 32s");
  assert.ok(RUN_FROM < -24 && RUN_TO > 24, "the run must extend past the visible village");
});

/** Drive the rig for `seconds` of wall time at a realistic frame step.
 *  `ts` is passed in milliseconds exactly as renderer.render() supplies it. */
function run(rig, seconds, dt = 1 / 60) {
  let t = 0;
  while (t < seconds - 1e-9) { rig.update(dt, t * 1000); t += dt; }
  return t;
}

test("smoke appears and is left behind by the train", () => {
  const { rig } = harness();
  // Cruise window: the train is actually moving, so puffs dropped earlier
  // must trail behind it. (At the station pause the loco is still, and the
  // trailing test below covers that state separately.)
  const [w0] = rig.state.cruiseWindow;
  for (let t = w0; t < w0 + 3000; t += 1000 / 60) rig.update(1 / 60, t + 1000 / 60);
  assert.ok(rig.smokeMesh.count > 0, "the funnel should be puffing");
  assert.ok(rig.smokeMesh.count <= 32, "puff pool is bounded");
  // A puff dropped earlier must not have travelled with the train: its z is
  // behind the loco, not locked to it.
  const locoZ = rig.debug().locoZ;
  const puffs = [];
  for (let i = 0; i < rig.smokeMesh.count; i++) puffs.push(rig.smokeMesh.matrices[i].z);
  assert.ok(Math.max(...puffs) < locoZ + 1.0, "smoke never runs ahead of the funnel");
});

test("reduced motion freezes the consist but still draws it", () => {
  const { rig } = harness({ reduced: true });
  run(rig, 1);
  const a = rig.debug().locoZ;
  run(rig, 10);
  const b = rig.debug().locoZ;
  assert.equal(a, b, "reduced motion must not move the train");
  assert.ok(rig.trainMesh.count > 0, "the train is still drawn, just parked");
  assert.equal(rig.smokeMesh.count, 0, "no plume on a stationary train");
});

test("self-gating: leaving CHRISTMAS drops every instance", () => {
  const { rig, game } = harness();
  run(rig, 5);
  assert.ok(rig.trainMesh.count > 0, "train drawn");
  assert.ok(rig.smokeMesh.count > 0, "plume drawn");
  game.env.theme = "CYBER";
  rig.update(0.016, 5016);
  assert.equal(rig.trainMesh.count, 0, "no train outside CHRISTMAS");
  assert.equal(rig.smokeMesh.count, 0, "no leftover plume either");
  game.env.theme = "CHRISTMAS";
  rig.update(0.016, 5032);
  assert.ok(rig.trainMesh.count > 0, "returns cleanly on theme return");
});


test("pause, visibility resume, and theme re-entry keep the train clock bounded", () => {
  const { rig, game } = harness();
  const { cruiseWindow, SPEED } = rig.state;
  rig.update(1 / 60, cruiseWindow[0]);
  const paused = rig.debug();
  rig.update(0, cruiseWindow[0]);
  assert.equal(rig.debug().locoZ, paused.locoZ, "zero dt must not advance the train");

  rig.resume(cruiseWindow[0] + 30000);
  rig.update(1 / 60, cruiseWindow[0] + 30000 + 1000 / 60);
  const resumed = rig.debug();
  assert.ok(Math.abs(resumed.locoZ - paused.locoZ) <= SPEED * 0.1 + 0.05,
    `visibility resume jumped from ${paused.locoZ} to ${resumed.locoZ}`);

  const fresh = harness().rig;
  fresh.update(0, 0);
  const authoredZ = fresh.debug().locoZ;
  game.env.theme = "CYBER";
  rig.update(0.1, cruiseWindow[0] + 30100);
  assert.equal(rig.trainMesh.count, 0);
  assert.equal(rig.smokeMesh.count, 0);
  game.env.theme = "CHRISTMAS";
  rig.update(0.1, cruiseWindow[0] + 30200);
  assert.ok(Math.abs(rig.debug().locoZ - authoredZ) < 0.05,
    `re-entry must restart at the authored phase, got ${rig.debug().locoZ} vs ${authoredZ}`);
});

test("update() allocates no per-instance meshes over a long run", () => {
  const { rig, scene } = harness();
  const added0 = scene.added.length;
  for (let t = 0; t < 120; t += 0.016) rig.update(0.016, t);
  assert.equal(scene.added.length, added0, "rig must not add objects to the scene per frame");
  assert.ok(rig.trainMesh.capacity > 0, "pool sized at construction");
  assert.ok(rig.trainMesh.count <= rig.trainMesh.capacity, "never exceeds the fixed pool");
});
