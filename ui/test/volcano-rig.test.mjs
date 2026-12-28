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
function fixture() {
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
  });
  function frame(weather, ts = 1230) {
    game.env.weather = weather;
    rig.update(0.1, ts);
    return rig.debug();
  }
  return { rig, game, anchors, meshes, frame };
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
  game.env.theme = "ARCTIC";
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

test("reactive rig profiles drive eruption response and expire cleanly", () => {
  const { rig, frame } = fixture();
  frame("CLEAR", 1000);
  rig.react(1000, { kind: "eruption", power: 1, durationMs: 500 });
  const hot = frame("CLEAR", 1200);
  assert.equal(hot.reaction, 1);
  assert.equal(hot.reactionKind, "eruption");
  assert.notEqual(hot.shake, 0);
  const expired = frame("CLEAR", 1700);
  assert.equal(expired.reaction, 0);
  assert.equal(expired.reactionKind, "");
});
