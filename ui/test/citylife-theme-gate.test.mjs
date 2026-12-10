// worm#93 — theme-gate regression for the CYBER city-life rig.
//
// The city-life rig (monorail trains, sky traffic, drones, pedestrians and
// the EERIE short-circuit spark pool) must go fully dark whenever the theme
// leaves CYBER — or the worm roams out of the sandbox district — in ANY
// sandbox state. The spark pool is the sharp edge: it rides the scene
// directly (not the CYBER decor group), so a springback that only restores
// the derelict pass freezes live bursts into the next theme.
//
// Runs in plain node against a thin THREE mock — the rig only touches a
// narrow three surface (materials, colors, instanced meshes, groups, the
// dummy/object3D write surface), so no DOM or WebGL is needed.
import test from "node:test";
import assert from "node:assert/strict";
import { createCityLife } from "../src/rigs/citylife.js";
import { cityBlocks } from "../src/decor/cyber.js";

// ---- Minimal THREE mock ---------------------------------------------------

function normHex(c) {
  if (typeof c === "number") return "#" + c.toString(16).padStart(6, "0");
  return c;
}

class Color {
  constructor(c) { this.hex = normHex(c === undefined ? "#ffffff" : c); }
  copy(o) { this.hex = o.hex; return this; }
  clone() { return new Color(this.hex); }
  set(c) { this.hex = normHex(c); return this; }
  // Stub: snow-cap blending only runs when a snow mesh exists (never in tests).
  lerpColors(a) { this.hex = a.hex; return this; }
}

class Material {
  constructor(params = {}) {
    Object.assign(this, params);
    this.color = new Color(params.color);
    if (this.opacity === undefined) this.opacity = 1;
  }
}

class Object3D {
  constructor() {
    this.position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
    this.rotation = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
    this.scale = {
      x: 1, y: 1, z: 1,
      set(x, y, z) { this.x = x; this.y = y; this.z = z; },
      setScalar(s) { this.x = this.y = this.z = s; },
    };
    this.visible = true;
    this.children = [];
  }
  add(...objs) { this.children.push(...objs); }
  updateMatrix() { this.matrix = {}; }
}

class Mesh extends Object3D {
  constructor(_box, mat) { super(); this.isMesh = true; this.material = mat; }
}

class Group extends Object3D {
  constructor() { super(); this.isGroup = true; }
}

class InstancedMesh extends Object3D {
  constructor(_box, mat, count) {
    super();
    this.isInstancedMesh = true;
    this.material = mat;
    this.count = count;
    this.frustumCulled = true;
    this.instanceMatrix = { needsUpdate: false, setUsage() {} };
    this.instanceColor = null;
  }
  setMatrixAt() {}
  setColorAt() {
    if (!this.instanceColor) this.instanceColor = { array: new Float32Array(this.count * 3), needsUpdate: false };
  }
}

const THREE = {
  MeshBasicMaterial: Material,
  Color,
  Mesh,
  Group,
  InstancedMesh,
  DynamicDrawUsage: 35048,
  AdditiveBlending: 2,
};

// ---- Harness ----------------------------------------------------------------

function makeDummy() { return new Object3D(); }

function setup(theme, weather, sandbox = false) {
  const added = [];
  const game = { env: { theme, weather }, sandbox, worm: [{ x: 0, y: 0 }], seed: 1 };
  // A fake derelict-district block so the spark spawner has a target.
  // kind 2 = the parts/base path (updateEerieDistort rewrites part positions).
  const savedLen = cityBlocks.list.length;
  const part = new Mesh({}, new Material({}));
  cityBlocks.list.push({ x: 0, z: 0, w: 4, h: 3, kind: 2, parts: [part], base: [[0, 0, 0]] });
  const rig = createCityLife(THREE, {
    box: {}, dummy: makeDummy(),
    scene: { add: (...objs) => added.push(...objs) },
    game, tmpColor: new Color("#ffffff"), cx: 0, cz: 0, tune: {},
  });
  // The spark pool is the only additive #ffd9a0 instanced mesh the rig adds.
  const sparks = added.find(
    o => o.isInstancedMesh && o.material.color.hex === "#ffd9a0" && o.material.blending === THREE.AdditiveBlending,
  );
  assert.ok(sparks, "spark pool exists in the scene");
  return { rig, game, sparks, added, restoreBlocks: () => { cityBlocks.list.length = savedLen; } };
}

// Pump the rig at 60 fps; returns the elapsed ts in ms.
function pump(rig, seconds) {
  const dt = 1 / 60;
  let t = 0;
  const n = Math.round(seconds * 60);
  for (let i = 0; i < n; i++) { t += dt * 1000; rig.update(dt, t); }
  return t;
}

// Pump until the EERIE spawner fires a burst (first burst lands ~0.6 s in).
function pumpUntilSparks(rig, sparks, maxSeconds = 15) {
  const dt = 1 / 60;
  let t = 0;
  while (sparks.count === 0 && t < maxSeconds * 1000) { t += dt * 1000; rig.update(dt, t); }
  return t;
}

// ---- Tests --------------------------------------------------------------------

test("city-life rig goes fully dark off-CYBER, in every sandbox state", () => {
  for (const sandbox of [false, true]) {
    const { rig, game, added, restoreBlocks } = setup("CYBER", "CLEAR", sandbox);
    pump(rig, 8);
    // Sanity: the district is alive under CYBER — otherwise this test passes vacuously.
    const liveInst = added.filter(o => o.isInstancedMesh && o.count > 0);
    assert.ok(liveInst.length >= 3, `expected live instanced layers under CYBER (sandbox=${sandbox})`);
    assert.ok(rig.trains[0].visible && rig.trains[1].visible, "monorail visible under CYBER");

    // Theme switch: every city-life layer must go dark in the same frame.
    game.env.theme = "MATRIX";
    pump(rig, 1);
    for (const o of added) {
      if (o.isInstancedMesh) assert.equal(o.count, 0, `instanced layer leaked instances (sandbox=${sandbox})`);
      else assert.equal(o.visible, false, `mesh/group stayed visible (sandbox=${sandbox})`);
    }
    restoreBlocks();
  }
});

test("EERIE spark pool springs back to zero when the theme leaves CYBER (worm#93 regression)", () => {
  const { rig, game, sparks, restoreBlocks } = setup("CYBER", "EERIE", false);
  const t = pumpUntilSparks(rig, sparks);
  assert.ok(sparks.count > 0, "sparks spawn under EERIE");
  assert.equal(rig.debug().applied, true, "eerie pass applied");

  // Theme switch mid-burst: the rig must spring the spark pool back, not
  // freeze live additive bursts into the next theme (the original leak).
  game.env.theme = "MATRIX";
  rig.update(1 / 60, t + 1000 / 60);
  assert.equal(sparks.count, 0, "spark pool zeroed on theme departure");
  assert.equal(rig.debug().sparks, 0, "debug probe exposes the springback");
  assert.equal(rig.debug().applied, false, "eerie flag cleared");
  assert.equal(rig.debug().derelict, false, "derelict flag cleared");
  restoreBlocks();
});

test("roaming out of the district springs the eerie state back (sandbox state)", () => {
  const { rig, game, sparks, restoreBlocks } = setup("CYBER", "EERIE", true);
  const t = pumpUntilSparks(rig, sparks);
  assert.ok(sparks.count > 0, "sparks spawn under EERIE near spawn");

  // The worm roams past the 40 m district boundary — the city-life rig must
  // spring back even though the theme is still CYBER.
  game.worm[0] = { x: 60, y: 60 };
  rig.update(1 / 60, t + 1000 / 60);
  assert.equal(sparks.count, 0, "spark pool zeroed when roaming out of the district");
  assert.equal(rig.trains[0].visible, false, "monorail hidden once the district is out of range");
  restoreBlocks();
});

test("weather change away from EERIE still restores the baseline (existing path guard)", () => {
  const { rig, game, sparks, restoreBlocks } = setup("CYBER", "EERIE", false);
  const t = pumpUntilSparks(rig, sparks);
  assert.ok(sparks.count > 0, "sparks spawn under EERIE");

  game.env.weather = "CLEAR";
  rig.update(1 / 60, t + 1000 / 60);
  assert.equal(sparks.count, 0, "spark pool zeroed on weather change");
  assert.equal(rig.debug().applied, false, "eerie flag cleared");
  restoreBlocks();
});