import { test } from "node:test";
import assert from "node:assert/strict";

// Mirror the renderer's xmasSlots pattern for headless testing.
// xmasSlots(n, extra) returns an array of n slots with {n: 0} attached.
function xmasSlots(n, extra) {
  return Object.assign(
    Array.from({ length: n }, () => ({ x: 0, z: 0, gy: 0, ...(extra || {}) })),
    { n: 0 }
  );
}

function makeChristmasAnchors() {
  return {
    ponds: xmasSlots(4, { w: 0, d: 0 }),
    tracks: xmasSlots(4, { axis: 0, from: 0, to: 0 }),
    firs: xmasSlots(4, { h: 0, crownY: 0, star: 0, starY: 0, lights: 0 }),
    lanterns: xmasSlots(32, { capY: 0, flameY: 0, phase: 0 }),
    stalls: xmasSlots(8, { facing: 0, awningY: 0, phase: 0 }),
    chalets: xmasSlots(8, { doorZ: 0, roofY: 0, chimneyX: 0, chimneyY: 0 }),
    snowmen: xmasSlots(4, { h: 0, headY: 0 }),
    station: xmasSlots(2, {
      deckY: 0, canopyY: 0, signX: 0, signY: 0, signZ: 0, berthX: 0, berthZ: 0, facing: 0,
    }),
  };
}

test("christmas anchor pools have fixed capacity", () => {
  const anchors = makeChristmasAnchors();
  assert.equal(anchors.ponds.length, 4);
  assert.equal(anchors.tracks.length, 4);
  assert.equal(anchors.firs.length, 4);
  assert.equal(anchors.lanterns.length, 32);
  assert.equal(anchors.stalls.length, 8);
  assert.equal(anchors.chalets.length, 8);
  assert.equal(anchors.snowmen.length, 4);
  assert.equal(anchors.station.length, 2);
});

test("christmas anchor pools start with n=0", () => {
  const anchors = makeChristmasAnchors();
  for (const key of Object.keys(anchors)) {
    assert.equal(anchors[key].n, 0, `pool ${key} should start at n=0`);
  }
});

test("christmas anchor pools reset on rebuild", () => {
  const anchors = makeChristmasAnchors();
  // Simulate filling some anchors
  anchors.ponds.n = 3;
  anchors.firs.n = 2;
  anchors.chalets.n = 5;
  
  // Reset (as happens in rebuildSandWindow)
  for (const k of Object.keys(anchors)) anchors[k].n = 0;
  
  for (const key of Object.keys(anchors)) {
    assert.equal(anchors[key].n, 0, `pool ${key} should reset to n=0`);
  }
});

test("christmas anchors never exceed capacity", () => {
  const anchors = makeChristmasAnchors();
  // Try to fill beyond capacity
  for (let i = 0; i < 10; i++) {
    if (anchors.ponds.n < anchors.ponds.length) {
      const p = anchors.ponds[anchors.ponds.n++];
      p.x = i;
      p.z = i * 2;
    }
  }
  assert.equal(anchors.ponds.n, 4);
  
  for (let i = 0; i < 50; i++) {
    if (anchors.lanterns.n < anchors.lanterns.length) {
      const l = anchors.lanterns[anchors.lanterns.n++];
      l.x = i;
    }
  }
  assert.equal(anchors.lanterns.n, 32);
});

test("christmas anchors decenter coordinates correctly", () => {
  const anchors = makeChristmasAnchors();
  const cx = 100, cz = 200;
  
  // Simulate a structure at world coords (150, 250)
  const ax = 150, ay = 250;
  const ccx = ax + 2, ccz = ay + 2; // assume 2x2 footprint center
  const bx = ccx - cx; // should be 52
  const bz = ccz - cz; // should be 52
  
  // Fill an anchor (as collectStructure would)
  if (anchors.firs.n < anchors.firs.length) {
    const fa = anchors.firs[anchors.firs.n++];
    fa.x = bx;
    fa.z = bz;
    fa.h = 10;
  }
  
  assert.equal(anchors.firs.n, 1);
  assert.equal(anchors.firs[0].x, 52);
  assert.equal(anchors.firs[0].z, 52);
});

test("christmas anchors evict on window rebuild", () => {
  const anchors = makeChristmasAnchors();
  
  // Fill some anchors (window 1)
  for (let i = 0; i < 3; i++) {
    const fa = anchors.firs[anchors.firs.n++];
    fa.x = i * 10;
    fa.h = 5;
  }
  assert.equal(anchors.firs.n, 3);
  
  // Window moves: reset and repopulate (window 2)
  for (const k of Object.keys(anchors)) anchors[k].n = 0;
  
  for (let i = 0; i < 2; i++) {
    const fa = anchors.firs[anchors.firs.n++];
    fa.x = (i + 10) * 10;
    fa.h = 8;
  }
  
  assert.equal(anchors.firs.n, 2);
  assert.equal(anchors.firs[0].x, 100);
  assert.equal(anchors.firs[1].x, 110);
});

test("non-CHRISTMAS theme never populates christmas anchors", () => {
  // The xmasKitOn gate ensures this: theme must be CHRISTMAS and
  // game.arch.christmas.style must be "alpine-market".
  // Without those, the pools stay at n=0.
  const anchors = makeChristmasAnchors();
  
  // Simulate a non-CHRISTMAS theme check (xmasKitOn would be false)
  const theme = "GARDEN";
  const xmasKitOn = theme === "CHRISTMAS" && !!(null && null.style === "alpine-market");
  
  assert.equal(xmasKitOn, false);
  // Pools remain at n=0 (not populated)
  assert.equal(anchors.ponds.n, 0);
  assert.equal(anchors.firs.n, 0);
});

test("CHRISTMAS theme with alpine-market style enables anchors", () => {
  const anchors = makeChristmasAnchors();
  
  // Simulate CHRISTMAS theme with alpine-market style
  const theme = "CHRISTMAS";
  const arch = { christmas: { style: "alpine-market" } };
  const xmasKitOn = theme === "CHRISTMAS" && !!(arch && arch.christmas && arch.christmas.style === "alpine-market");
  
  assert.equal(xmasKitOn, true);
  
  // Now we can populate (as would happen in collectStructure)
  if (xmasKitOn && anchors.firs.n < anchors.firs.length) {
    const fa = anchors.firs[anchors.firs.n++];
    fa.x = 10;
    fa.z = 20;
    fa.h = 15;
  }
  
  assert.equal(anchors.firs.n, 1);
});

// ---- issue #252 item 2: train rig consumes live anchors in Sandbox ----
// Minimal THREE shim for the train rig (doesn't need the full folk rig).

class FakeVector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  setScalar(s) { this.x = this.y = this.z = s; return this; }
}
class FakeQuaternion {
  constructor() { this.x = 0; this.y = 0; this.z = 0; this.w = 1; }
  setFromAxisAngle(axis, angle) {
    const h = angle / 2, s = Math.sin(h);
    this.x = axis.x * s; this.y = axis.y * s; this.z = axis.z * s; this.w = Math.cos(h);
    return this;
  }
}
class FakeMatrix4 {
  constructor() { this.elements = new Array(16).fill(0); this.elements[0] = this.elements[5] = this.elements[10] = this.elements[15] = 1; }
  compose(pos, quat, scl) {
    // Simplified: just store position for bbox testing.
    this.elements[12] = pos.x; this.elements[13] = pos.y; this.elements[14] = pos.z;
    return this;
  }
}
class FakeInstancedMesh {
  constructor(geo, mat, count) {
    this.geometry = geo; this.material = mat; this.count = count;
    this.instanceMatrix = { needsUpdate: false };
    this.instanceColor = { needsUpdate: false };
    this._matrices = new Array(count).fill(null).map(() => new FakeMatrix4());
  }
  setMatrixAt(i, m) { this._matrices[i] = m; }
  setColorAt(i, c) { /* no-op for testing */ }
}
class FakeBoxGeometry { constructor() {} }
class FakeMaterial { constructor() {} }

const THREE = {
  Vector3: FakeVector3,
  Quaternion: FakeQuaternion,
  Matrix4: FakeMatrix4,
  InstancedMesh: FakeInstancedMesh,
  BoxGeometry: FakeBoxGeometry,
  MeshStandardMaterial: FakeMaterial,
  Color: class { set(c) { return this; } },
};

test("issue #252: sandbox train draws nothing when station pool is empty", async () => {
  const { createChristmasTrain } = await import("../src/rigs/christmas-train.js");
  const game = {
    env: { theme: "CHRISTMAS" },
    sandbox: true,
  };
  const anchors = makeChristmasAnchors();
  // Empty station pool.
  const scene = { add: () => {}, remove: () => {} };
  const train = createChristmasTrain(THREE, {
    box: new FakeBoxGeometry(), scene, game, anchors,
    reducedMotion: () => true,
  });
  train.update(0.016, 1000);
  assert.strictEqual(train.trainMesh.count, 0, "empty station pool => train draws nothing");
  assert.strictEqual(train.state.src, "off");
});

test("issue #252: sandbox train tracks live station anchor, not TRACK_X", async () => {
  const { createChristmasTrain } = await import("../src/rigs/christmas-train.js");
  const game = {
    env: { theme: "CHRISTMAS" },
    sandbox: true,
  };
  const anchors = makeChristmasAnchors();
  // Live station at a non-authored position.
  anchors.station.n = 1;
  anchors.station[0] = {
    x: 50, z: 30, berthX: 50, berthZ: 30, gy: 0,
    deckY: 1.2, canopyY: 3.8, signX: 50, signY: 2.5, signZ: 32, facing: 1,
  };
  const scene = { add: () => {}, remove: () => {} };
  const train = createChristmasTrain(THREE, {
    box: new FakeBoxGeometry(), scene, game, anchors,
    reducedMotion: () => false,
  });
  train.update(0.016, 5000); // ts in ms
  assert.ok(train.trainMesh.count > 0, "live station => train draws instances");
  assert.strictEqual(train.state.src, "sandbox");
  // The track x should be the station's berthX, not the authored TRACK_X (16.6).
  assert.strictEqual(train.state.trackX, 50, "train tracks live station berthX");
  // The bbox x should be near the station, not at TRACK_X.
  const dbg = train.debug();
  const bboxCenterX = (dbg.bbox.x[0] + dbg.bbox.x[1]) / 2;
  assert.ok(Math.abs(bboxCenterX - 50) < 20, `train bbox centered near station, got ${bboxCenterX}`);
});

test("issue #252: arena mode still produces authored layout (regression guard)", async () => {
  const { createChristmasTrain } = await import("../src/rigs/christmas-train.js");
  const game = {
    env: { theme: "CHRISTMAS" },
    sandbox: false, // arena mode
  };
  const anchors = makeChristmasAnchors();
  const scene = { add: () => {}, remove: () => {} };
  const train = createChristmasTrain(THREE, {
    box: new FakeBoxGeometry(), scene, game, anchors,
    reducedMotion: () => false,
  });
  train.update(0.016, 5000);
  assert.strictEqual(train.state.src, "arena");
  assert.strictEqual(train.state.trackX, 16.6, "arena uses authored TRACK_X");
  assert.ok(train.trainMesh.count > 0, "arena train draws instances");
});