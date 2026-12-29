import test from "node:test";
import assert from "node:assert/strict";
import { createSkyClouds } from "../src/rigs/skyclouds.js";

function makeStubThree() {
  class Color {
    constructor(v = 0xffffff) { this.r = 1; this.g = 1; this.b = 1; this.set(v); }
    set(v) {
      if (typeof v === "string" && v.startsWith("#") && v.length === 7) {
        const n = parseInt(v.slice(1), 16);
        this.r = ((n >> 16) & 255) / 255;
        this.g = ((n >> 8) & 255) / 255;
        this.b = (n & 255) / 255;
      } else if (typeof v === "number") {
        this.r = ((v >> 16) & 255) / 255;
        this.g = ((v >> 8) & 255) / 255;
        this.b = (v & 255) / 255;
      }
      return this;
    }
    setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; return this; }
    copy(c) { this.r = c.r; this.g = c.g; this.b = c.b; return this; }
    lerp(c, t) {
      this.r += (c.r - this.r) * t;
      this.g += (c.g - this.g) * t;
      this.b += (c.b - this.b) * t;
      return this;
    }
    multiplyScalar(s) { this.r *= s; this.g *= s; this.b *= s; return this; }
    getHexString() {
      const h = (x) => Math.max(0, Math.min(255, Math.round(x * 255))).toString(16).padStart(2, "0");
      return h(this.r) + h(this.g) + h(this.b);
    }
  }
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    project() { return this; }
  }
  class Group {
    constructor() { this.children = []; this.visible = true; }
    add(c) { this.children.push(c); }
  }
  class MeshBasicMaterial {
    constructor(opts = {}) { Object.assign(this, opts); this.color = new Color(opts.color ?? 0xffffff); }
  }
  class InstancedMesh {
    constructor(geo, mat, count) {
      this.geo = geo; this.material = mat; this.count = count; this.visible = true;
      this.matrices = new Array(count);
      this.colors = new Array(count);
      this.instanceMatrix = { needsUpdate: false, setUsage() {} };
      this.instanceColor = { needsUpdate: false };
    }
    setMatrixAt(i, m) { this.matrices[i] = { ...m }; }
    setColorAt(i, c) { this.colors[i] = { r: c.r, g: c.g, b: c.b }; }
  }
  const dummy = {
    position: new Vector3(),
    rotation: new Vector3(),
    scale: new Vector3(1, 1, 1),
    matrix: {},
    updateMatrix() {
      this.matrix = {
        px: this.position.x, py: this.position.y, pz: this.position.z,
        sx: this.scale.x, sy: this.scale.y, sz: this.scale.z,
      };
    },
  };
  return {
    THREE: { Color, Vector3, Group, MeshBasicMaterial, InstancedMesh, AdditiveBlending: 2, DynamicDrawUsage: 1 },
    dummy,
    scene: new Group(),
  };
}

test("CYBER clouds drift linearly with wind rather than orbiting in a circle", () => {
  const { THREE, dummy, scene } = makeStubThree();
  const game = { env: { theme: "CYBER", weather: "CLEAR" } };
  const rig = createSkyClouds(THREE, { box: {}, dummy, scene, game, camera: null });

  rig.update(0.1, 1000, 0);
  const dbg = rig.debug();
  const p0 = dbg.samplePos;
  assert.equal(dbg.driftMode, "linear");
  assert.equal(dbg.beaconCount, 0, "antenna masts/beacons must be removed");
  assert.ok(dbg.minAltitude >= 16 && dbg.minAltitude <= 20, `clouds should frame skyline altitude 16..20, got ${dbg.minAltitude}`);
  assert.equal(dbg.outlineTiers, 3, "clouds should have 3-tier stepped silhouette outlines");
  assert.ok(p0 && Number.isFinite(p0.x) && Number.isFinite(p0.z));

  // Even in dark EERIE weather, subtle silhouette outline stays visible (>= 0.16)
  game.env.weather = "EERIE";
  rig.update(0.1, 1100, 0);
  assert.ok(rig.debug().glowOp >= 0.16, "dark weather must preserve subtle cloud outline");
  game.env.weather = "CLEAR";
  rig.update(0.1, 1200, 0);
  const p0b = rig.debug().samplePos;

  rig.update(1.0, 2200, 0);
  const p1 = rig.debug().samplePos;
  rig.update(1.0, 3200, 0);
  const p2 = rig.debug().samplePos;

  // Constant linear velocity vector (dx1 == dx2, dz1 == dz2) when not wrapping
  const dx1 = p1.x - p0b.x, dz1 = p1.z - p0b.z;
  const dx2 = p2.x - p1.x, dz2 = p2.z - p1.z;
  assert.ok(dx1 > 0.5, `expected positive linear X drift, got ${dx1}`);
  assert.ok(Math.abs(dx2 - dx1) < 0.05, `expected linear X velocity, got ${dx1} vs ${dx2}`);
  assert.ok(Math.abs(dz2 - dz1) < 0.05, `expected linear Z velocity, got ${dz1} vs ${dz2}`);
});

test("CYBER clouds gate cleanly on toggle and theme exit without affecting GARDEN", () => {
  const { THREE, dummy, scene } = makeStubThree();
  const game = { env: { theme: "CYBER", weather: "STORM" } };
  const rig = createSkyClouds(THREE, { box: {}, dummy, scene, game, camera: null });

  rig.update(0.016, 1000, 0);
  assert.equal(rig.group.visible, true);
  assert.equal(rig.gardenCloudGroup.visible, false);

  rig.setCloudsEnabled(false);
  rig.update(0.016, 1016, 0);
  assert.equal(rig.group.visible, false);

  rig.setCloudsEnabled(true);
  game.env.theme = "GARDEN";
  rig.update(0.016, 1032, 0);
  assert.equal(rig.group.visible, false);
  assert.equal(rig.gardenCloudGroup.visible, true);

  game.env.theme = "VOLCANO";
  rig.update(0.016, 1048, 0);
  assert.equal(rig.group.visible, false);
  assert.equal(rig.gardenCloudGroup.visible, false);
});
