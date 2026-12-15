import test from "node:test";
import assert from "node:assert/strict";
import { makeVolcanoAnchors } from "../src/volcano-kit.js";
import { createVolcanoRig } from "../src/rigs/volcano.js";

// Record transforms the rig actually uploads, including resets after weather changes.
class Batch {
  instanceMatrix = { setUsage() {} };
  instanceColor = { setUsage() {} };
  poses = [];
  colors = [];
  constructor(geometry, material, limit) {
    this.limit = limit;
    this.material = material;
  }
  setMatrixAt(i, m) {
    assert.ok(i < this.limit && m.every(Number.isFinite));
    this.poses[i] = m;
  }
  setColorAt(i, c) {
    this.colors[i] = [c.hex, c.gain];
  }
  dispose() {}
}
class Material {
  constructor(options) {
    Object.assign(this, options);
  }
}
const three = {
  InstancedMesh: Batch,
  MeshStandardMaterial: Material,
  MeshBasicMaterial: Material,
  RingGeometry: class {
    rotateX() {}
    dispose() {}
  },
  DynamicDrawUsage: 1,
};
function fixture(opts = {}) {
  const meshes = [];
  const game = { sandbox: false, env: { theme: "VOLCANO", weather: "CLEAR" }, arch: { volcano: { style: "archipelago" } } };
  const a = makeVolcanoAnchors(),
    anchors = makeVolcanoAnchors();
  a.add("vents", 2, 4, 0, 1, 1, 1, "crater");
  a.add("blocks", 2, 1, 0);
  a.add("windows", 2, 2, 0);
  a.add("caps", 2, 3, 0);
  a.add("magma", 1, 0, 0);
  a.add("paths", 1, 0, 2, 2, 0, 0);
  a.add("lanes", 4, 0, 5, 3, 0, 0);
  a.add("lanterns", 1, 2, 3);
  a.add("palms", 3, 0, 0);
  a.add("waters", 2, 0, 1);
  const dummy = {
    position: {
      set(...v) {
        this.v = v;
      },
    },
    rotation: {
      set(x, y, z, order) {
        assert.equal(order, "YXZ");
        this.v = [x, y, z];
      },
    },
    scale: {
      set(...v) {
        this.v = v;
      },
    },
    updateMatrix() {
      this.matrix = [...this.position.v, ...this.rotation.v, ...this.scale.v];
    },
  };
  const tmpColor = {
    setHex(hex) {
      this.hex = hex;
      this.gain = 1;
      return this;
    },
    multiplyScalar(g) {
      this.gain = g;
      return this;
    },
  };
  const rig = createVolcanoRig(three, {
    box: {},
    scene: { add: (m) => meshes.push(m), remove() {} },
    game,
    dummy,
    tmpColor,
    anchors,
    arenaAnchors: a,
    cam: { target: { x: 0, z: 0 } },
    reducedMotion: opts.reducedMotion,
  });
  function frame(weather, ts = 1230) {
    game.env.weather = weather;
    rig.update(0.1, ts);
    return rig.debug();
  }
  return { rig, game, anchors, arena: a, meshes, frame };
}

test("eruption and storm restore exact transforms, ash settles then clears, teardown hides every pool", () => {
  const { game, meshes, frame } = fixture();
  const clear = frame("CLEAR");
  assert.ok(clear.boats && clear.visitors && clear.birds);
  const blocks = meshes.find((m) => m.name === "volcanoBlocks"),
    windows = meshes.find((m) => m.name === "volcanoWindows");
  const rest = blocks.poses[0],
    lit = windows.colors[0];
  assert.ok(frame("LAVARAIN").bombs);
  assert.notDeepEqual(blocks.poses[0], rest);
  assert.ok(frame("STORM").umbrellas);
  frame("EERIE");
  frame("CLEAR");
  assert.deepEqual(blocks.poses[0], rest);
  assert.deepEqual(windows.colors[0], lit);
  const dust = frame("ASHFALL");
  assert.ok(dust.ashCover > 0 && dust.ashCover < 1 && dust.caps);
  for (let i = 0; i < 70; i++) frame("CLEAR");
  assert.equal(frame("CLEAR").ashCover, 0);
  frame("ASHFALL");
  game.env.theme = "MATRIX";
  assert.equal(frame("CLEAR").ashCover, 0);
  assert.ok(meshes.every((m) => m.count === 0 && !m.visible));
});

test("stream generations replace the Arena anchors and require the island style", () => {
  const { game, anchors, meshes, frame } = fixture();
  frame("CLEAR");
  game.sandbox = true;
  anchors.add("blocks", 41, 0, 0);
  frame("CLEAR");
  const block = meshes.find((m) => m.name === "volcanoBlocks");
  assert.equal(block.poses[0][0], 41);
  anchors.reset();
  anchors.add("blocks", -800, 0, 0);
  frame("CLEAR");
  assert.equal(block.poses[0][0], -800);
  game.arch = {};
  frame("CLEAR");
  assert.ok(meshes.every((m) => !m.visible && !m.count));
});

// ---------------------------------------------------------------------------
// worm#189 (K3): the tongue flow layer — arena-only, story-driven, single
// owner. The rig draws the confirmed flow into the EXISTING molten/mist/light
// pools (never new ones), skips baked tongue/delta anchors while the flow is
// live, and fans steam over the water at contact.
// ---------------------------------------------------------------------------
function k3Pose(name, work, target, extra = {}) {
  return {
    version: 2, profile: "VOLCANO", site_id: "volcano:1337", phase: "SHAPING",
    cycle: 1, stage: { index: 2, name, work, target },
    pieces: 10, revision: 1, hold: { elapsed_ms: 0, duration_ms: 900000 },
    repair: 0, prep: 0, last_scar: "", last_change: "", affected: [], bays: [],
    renewed_module: "TONGUE_SOUTH", dedication_marked: false,
    last_shelf: null, recent_outcomes: [], crew_beat: null, ...extra,
  };
}

test("worm#189: the flow layer stays dormant without a confirmed pose or in sandbox", () => {
  const { game, frame } = fixture();
  const clear = frame("CLEAR");
  assert.equal(clear.tongue.active, false);
  assert.equal(clear.magma, 1); // only the baked anchor; no band instances
  game.landmarkView = { pose: () => k3Pose("AUTUMN_OVERFLOW", 720, 1440) };
  game.sandbox = true;
  const sand = frame("CLEAR", 5000);
  assert.equal(sand.tongue.active, false, "sandbox keeps its own world");
  game.sandbox = false;
  // A drifted profile is ignored, never fabricated.
  game.landmarkView = { pose: () => ({ ...k3Pose("AUTUMN_OVERFLOW", 720, 1440), profile: "GARDEN" }) };
  const drift = frame("CLEAR", 6000);
  assert.equal(drift.tongue.active, false);
});

test("worm#189: the autumn flow rides the path and owns the tongue/delta light", () => {
  const { game, arena, meshes, frame } = fixture();
  game.landmarkView = { pose: () => k3Pose("AUTUMN_OVERFLOW", 720, 1440) }; // frac 0.5
  const mid = frame("CLEAR", 5000);
  assert.equal(mid.tongue.active, true);
  assert.equal(mid.tongue.mode, "rising");
  assert.ok(Math.abs(mid.tongue.headF - 0.5) < 1e-12, "reload reconstruction snaps to the confirmed work");
  assert.ok(mid.magma > 20, `expected a full band in the molten pool, got ${mid.magma}`);
  // Single owner: the baked tongue/delta anchors are skipped while the flow
  // is live — adding them changes nothing in the drawn pool.
  const before = meshes.find((m) => m.name === "volcanoMagma").count;
  arena.add("magma", 30, 0, 30, 1, 1, 1, "tongue");
  arena.add("magma", 31, 0, 31, 1, 1, 1, "delta");
  const after = frame("CLEAR", 5123);
  assert.equal(after.magma, before, "the flow layer never double-draws the baked tongue");
});

test("worm#189: contact fans steam over the water, then the summit goes quiet", () => {
  const { game, frame } = fixture();
  let pose = k3Pose("AUTUMN_OVERFLOW", 720, 1440); // frac 0.5 — snaps in
  game.landmarkView = { pose: () => pose };
  frame("CLEAR", 1000);
  // Live crossing: the contact event fires now, the fan ramps over the water.
  pose = k3Pose("AUTUMN_OVERFLOW", 1440, 1440, { revision: 2 });
  const hit = frame("CLEAR", 12000);
  assert.equal(hit.tongue.mode, "contact");
  assert.equal(hit.steam, 8, "the fan ramps from zero — only the crater vent yet");
  const hold = frame("CLEAR", 14500);
  assert.equal(hold.tongue.mode, "contact");
  assert.equal(hold.steam, 18, "the short steam fan adds 10 instances over the sea terminus");
  // The beat ends: attention retreats, the cooled band stays, the heat dies.
  const cool = frame("CLEAR", 19500);
  assert.equal(cool.tongue.mode, "cooled");
  assert.equal(cool.steam, 8);
  assert.ok(cool.magma > 20, "the cooled band persists after the beat");
  const dark = frame("CLEAR", 40000);
  assert.equal(dark.tongue.heat, 0, "the ember fades into the crust");
  assert.ok(dark.magma > 20, "the new coastline remains when all glow is off");
});

test("worm#189: reduced motion degrades to static confirmed poses", () => {
  const { game, frame } = fixture({ reducedMotion: () => true });
  let pose = k3Pose("AUTUMN_OVERFLOW", 720, 1440);
  game.landmarkView = { pose: () => pose };
  const snap = frame("CLEAR", 1000);
  assert.ok(Math.abs(snap.tongue.headF - 0.5) < 1e-12, "no easing under reduced motion");
  // A live crossing under reduced motion: no fan, no fade — straight to dark.
  pose = k3Pose("AUTUMN_OVERFLOW", 1440, 1440, { revision: 2 });
  const hit = frame("CLEAR", 2000);
  assert.equal(hit.tongue.mode, "cooled");
  assert.equal(hit.tongue.heat, 0);
  assert.equal(hit.steam, 8, "the steam fan never runs under reduced motion");
});
