import test from "node:test";
import assert from "node:assert/strict";
import { createArena3DRig } from "../src/arena-3d-rig.js";
import { registerArena3DEnclosure } from "../src/arena-3d-themes.js";

function createFakeThree() {
  const geometries = [];
  const materials = [];
  class Vec3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    setScalar(s) { this.x = s; this.y = s; this.z = s; return this; }
    copy(o) { this.x = o.x; this.y = o.y; this.z = o.z; return this; }
  }
  class Color {
    constructor(v = 0) { this.value = v; }
    set(v) { this.value = v; return this; }
  }
  class Obj3D {
    constructor() {
      this.name = "";
      this.children = [];
      this.visible = true;
      this.position = new Vec3();
      this.scale = new Vec3(1, 1, 1);
      this.rotation = new Vec3();
      this.renderOrder = 0;
    }
    add(child) { this.children.push(child); return this; }
    remove(child) { this.children = this.children.filter((c) => c !== child); return this; }
  }
  class Geo {
    constructor(kind, args) {
      this.kind = kind;
      this.args = args;
      this.disposed = 0;
      geometries.push(this);
    }
    rotateX() { return this; }
    rotateY() { return this; }
    dispose() { this.disposed += 1; }
  }
  class Mat {
    constructor(kind, opts = {}) {
      this.kind = kind;
      Object.assign(this, opts);
      this.color = new Color(opts.color);
      this.disposed = 0;
      materials.push(this);
    }
    clone() { return new Mat(this.kind, { ...this, color: this.color.value }); }
    dispose() { this.disposed += 1; }
  }
  return {
    geometries,
    materials,
    THREE: {
      DoubleSide: 2,
      Group: class Group extends Obj3D {},
      Mesh: class Mesh extends Obj3D {
        constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; }
      },
      LineSegments: class LineSegments extends Obj3D {
        constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; }
      },
      BoxGeometry: class BoxGeometry extends Geo { constructor(...a) { super("Box", a); } },
      CylinderGeometry: class CylinderGeometry extends Geo { constructor(...a) { super("Cylinder", a); } },
      SphereGeometry: class SphereGeometry extends Geo { constructor(...a) { super("Sphere", a); } },
      ConeGeometry: class ConeGeometry extends Geo { constructor(...a) { super("Cone", a); } },
      OctahedronGeometry: class OctahedronGeometry extends Geo { constructor(...a) { super("Octahedron", a); } },
      TorusGeometry: class TorusGeometry extends Geo { constructor(...a) { super("Torus", a); } },
      RingGeometry: class RingGeometry extends Geo { constructor(...a) { super("Ring", a); } },
      CircleGeometry: class CircleGeometry extends Geo { constructor(...a) { super("Circle", a); } },
      EdgesGeometry: class EdgesGeometry extends Geo { constructor(...a) { super("Edges", a); } },
      MeshBasicMaterial: class MeshBasicMaterial extends Mat { constructor(o) { super("Basic", o); } },
      MeshStandardMaterial: class MeshStandardMaterial extends Mat { constructor(o) { super("Standard", o); } },
      LineBasicMaterial: class LineBasicMaterial extends Mat { constructor(o) { super("Line", o); } },
    },
  };
}

function makeGame(theme, obstacles = "CUBE3D", sandbox = false, cubeEnclosure = null) {
  return {
    sandbox,
    tick: 10,
    fruitEffects: false,
    env: { theme, obstacles, cubeEnclosure },
    arena: { pendingDrops: [] },
    foods: [{ x: 10, y: 8, z: 4 }],
  };
}

test("arena-3d-rig swaps enclosures on theme hop & variant change and disposes on exit", () => {
  registerArena3DEnclosure("CYBER", {
    variantId: "test-alt-cyber",
    name: "Test Alt Cyber",
    style: "test-alt-cyber",
    colors: { edge: "#38bdf8", corner: "#a855f7", accent: "#f472b6", plumb: "#38bdf8", fruit: "#f43f5e" },
    build(kit) {
      kit.addShell();
    },
  });

  const fake = createFakeThree();
  const scene = new fake.THREE.Group();
  const rig = createArena3DRig(fake.THREE, scene, 10.5, 7.5);
  const root = scene.children[0];
  const cubeGroup = root.children.find((c) => c.name === "arena-3d-cube");
  assert.ok(cubeGroup);
  assert.equal(cubeGroup.visible, false);

  const pal = { head: "#22d3ee", food: "#f43f5e" };
  const headPos = { x: 0, y: 3, z: 0 };

  // 1. Non-CUBE3D mode leaves enclosure unmounted and cubeGroup hidden.
  rig.update(makeGame("CYBER", "CLEAR", false), pal, headPos, 100, 0.016);
  assert.equal(cubeGroup.visible, false);
  assert.equal(cubeGroup.children.some((c) => c.name.startsWith("arena-3d-CYBER")), false);

  // 2. Entering CUBE3D mounts CYBER default magnetic-trap enclosure.
  const geosBefore = fake.geometries.length;
  rig.update(makeGame("CYBER", "CUBE3D", false), pal, headPos, 200, 0.016);
  assert.equal(cubeGroup.visible, true);
  assert.ok(cubeGroup.children.some((c) => c.name === "arena-3d-CYBER-magnetic-trap"));
  const cyberGeos = fake.geometries.slice(geosBefore);
  assert.ok(cyberGeos.length > 0);

  // 3. Switching variant within CYBER disposes previous enclosure and mounts new variant.
  rig.update(makeGame("CYBER", "CUBE3D", false, "test-alt-cyber"), pal, headPos, 300, 0.016);
  assert.ok(cyberGeos.every((g) => g.disposed === 1));
  assert.ok(cubeGroup.children.some((c) => c.name === "arena-3d-CYBER-test-alt-cyber"));

  // 4. Theme hop to CHRISTMAS swaps to snow-globe cleanly.
  const altGeos = fake.geometries.filter((g) => g.disposed === 0 && !cyberGeos.includes(g));
  rig.update(makeGame("CHRISTMAS", "CUBE3D", false), pal, headPos, 400, 0.016);
  assert.ok(cubeGroup.children.some((c) => c.name === "arena-3d-CHRISTMAS-snow-globe"));
  assert.ok(altGeos.some((g) => g.disposed === 1));

  // 5. Entering Sandbox hides cubeGroup and disposes active enclosure.
  rig.update(makeGame("CHRISTMAS", "CUBE3D", true), pal, headPos, 500, 0.016);
  assert.equal(cubeGroup.visible, false);
  assert.equal(cubeGroup.children.some((c) => c.name.startsWith("arena-3d-CHRISTMAS")), false);

  rig.dispose();
  assert.ok(fake.geometries.every((g) => g.disposed >= 1));
  assert.ok(fake.materials.every((m) => m.disposed >= 1));
});
