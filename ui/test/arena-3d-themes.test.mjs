import test from "node:test";
import assert from "node:assert/strict";

import { ALL_THEMES } from "../src/data.js";
import { resolveArena3DTheme } from "../src/arena-3d-themes.js";

test("every registered theme resolves to a complete CUBE3D enclosure spec", () => {
  for (const theme of ALL_THEMES) {
    const spec = resolveArena3DTheme(theme);
    assert.equal(spec.id, theme);
    assert.ok(spec.name.length > 0, `${theme} needs a readable enclosure name`);
    assert.ok(spec.colors.boundary, `${theme} needs a boundary color`);
    assert.ok(spec.colors.accent, `${theme} needs an accent color`);
    assert.ok(spec.colors.plumb, `${theme} needs a plumb-line color`);
    assert.ok(spec.boundary.opacity > 0 && spec.boundary.opacity < 0.25,
      `${theme} boundary must remain translucent`);
    assert.equal(spec.boundary.depthWrite, false);
    assert.ok(Array.isArray(spec.corners) && spec.corners.length >= 4,
      `${theme} needs corner structures`);
  }
});

test("unknown themes fall back to a safe generic prism", () => {
  const spec = resolveArena3DTheme("NOT_A_THEME");
  assert.equal(spec.id, "DEFAULT");
  assert.equal(spec.boundary.depthWrite, false);
});

test("enclosure builder creates translucent themed geometry and disposes it", async () => {
  const { createArena3DEnclosure } = await import("../src/arena-3d-themes.js");
  const resources = [];
  class Vec3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v) { return this.set(v.x, v.y, v.z); }
    setScalar(s) { return this.set(s, s, s); }
  }
  class Group {
    constructor() { this.children = []; this.position = new Vec3(); this.visible = true; }
    add(child) { this.children.push(child); return this; }
  }
  class Geometry {
    constructor(type) { this.type = type; resources.push(this); }
    rotateX() { return this; }
    rotateY() { return this; }
    dispose() { this.disposed = true; }
  }
  class Material {
    constructor(options = {}) { Object.assign(this, options); this.color = { set() {} }; resources.push(this); }
    dispose() { this.disposed = true; }
  }
  class Object3D {
    constructor(geometry, material) {
      this.geometry = geometry; this.material = material;
      this.position = new Vec3(); this.rotation = new Vec3(); this.scale = new Vec3(1, 1, 1);
      this.visible = true;
    }
  }
  const THREE = {
    Group, MeshBasicMaterial: Material, LineBasicMaterial: Material,
    BoxGeometry: class extends Geometry { constructor() { super("BoxGeometry"); } },
    CylinderGeometry: class extends Geometry { constructor() { super("CylinderGeometry"); } },
    SphereGeometry: class extends Geometry { constructor() { super("SphereGeometry"); } },
    ConeGeometry: class extends Geometry { constructor() { super("ConeGeometry"); } },
    EdgesGeometry: class extends Geometry { constructor() { super("EdgesGeometry"); } },
    Mesh: Object3D, LineSegments: Object3D, DoubleSide: 2,
  };
  const enclosure = createArena3DEnclosure(THREE, "CYBER", { cx: 11, cz: 8 });
  assert.equal(enclosure.spec.id, "CYBER");
  const boundary = enclosure.group.children.find((child) => child.name === "boundary");
  assert.ok(boundary, "boundary mesh exists");
  assert.equal(boundary.material.transparent, true);
  assert.equal(boundary.material.depthWrite, false);
  assert.ok(enclosure.group.children.length > 4, "theme adds architectural detail");
  enclosure.dispose();
  assert.ok(resources.length > 0);
  assert.ok(resources.every((resource) => resource.disposed), "all GPU resources are disposed");
});
