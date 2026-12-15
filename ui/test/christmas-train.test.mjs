// issue #250 — the through train runs instead of standing parked.
//
// The consist used to be four static props on the ridge. This pins the
// properties that make it a train rather than a diorama: it starts where it
// was authored, it travels, the couplings hold, the plume appears, and the
// whole thing vanishes the moment the theme is not CHRISTMAS.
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

test("ts is milliseconds: one second of clock moves the loco exactly SPEED units", () => {
  // Guards the renderer clock convention. Treating ts as seconds would make
  // this delta 1000x larger and the train would teleport instead of run.
  const { rig } = harness();
  rig.update(1 / 60, 0);
  const a = rig.debug().locoZ;
  rig.update(1 / 60, 1000);
  const b = rig.debug().locoZ;
  const moved = b - a;
  assert.ok(Math.abs(moved - rig.state.SPEED) < 0.01,
    `1s of clock must move ${rig.state.SPEED}u, moved ${moved.toFixed(3)}`);
});

test("the train travels: position advances with elapsed time", () => {
  const { rig } = harness();
  rig.update(0.016, 0);
  const a = rig.debug().locoZ;
  rig.update(0.016, 4000);
  const b = rig.debug().locoZ;
  assert.ok(b > a + 20, `4s at 7u/s should move ~28 units, moved ${(b - a).toFixed(2)}`);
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
  run(rig, 3);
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

test("update() allocates no per-instance meshes over a long run", () => {
  const { rig, scene } = harness();
  const added0 = scene.added.length;
  for (let t = 0; t < 120; t += 0.016) rig.update(0.016, t);
  assert.equal(scene.added.length, added0, "rig must not add objects to the scene per frame");
  assert.ok(rig.trainMesh.capacity > 0, "pool sized at construction");
  assert.ok(rig.trainMesh.count <= rig.trainMesh.capacity, "never exceeds the fixed pool");
});
