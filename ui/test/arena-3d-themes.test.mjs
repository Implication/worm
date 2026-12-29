import test from "node:test";
import assert from "node:assert/strict";
import { ALL_THEMES } from "../src/data.js";
import {
  ARENA_3D_THEME_SPECS,
  createArena3DEnclosure,
  listArena3DEnclosures,
  registerArena3DEnclosure,
  resolveArena3DTheme,
} from "../src/arena-3d-themes.js";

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
      EdgesGeometry: class EdgesGeometry extends Geo { constructor(...a) { super("Edges", a); } },
      MeshBasicMaterial: class MeshBasicMaterial extends Mat { constructor(o) { super("Basic", o); } },
      MeshStandardMaterial: class MeshStandardMaterial extends Mat { constructor(o) { super("Standard", o); } },
      LineBasicMaterial: class LineBasicMaterial extends Mat { constructor(o) { super("Line", o); } },
    },
  };
}

test("every registered theme in ALL_THEMES resolves to a unique unorthodox enclosure spec", () => {
  const seenStyles = new Set();
  for (const themeId of ALL_THEMES) {
    const spec = resolveArena3DTheme(themeId);
    assert.equal(spec.themeId, themeId);
    assert.ok(spec.variantId && spec.name && spec.style);
    assert.equal(spec.boundary.depthWrite, false);
    assert.ok(spec.boundary.opacity > 0 && spec.boundary.opacity < 0.12);
    assert.equal(seenStyles.has(spec.style), false, `duplicate style ${spec.style}`);
    seenStyles.add(spec.style);
    assert.equal(ARENA_3D_THEME_SPECS[themeId].variantId, spec.variantId);
  }
  const fallback = resolveArena3DTheme("NON_EXISTENT_THEME");
  assert.equal(fallback.themeId, "DEFAULT");
  assert.equal(fallback.variantId, "arena-prism");
});

test("each theme enclosure builds distinct geometry, animates cleanly, and disposes all GPU resources", () => {
  for (const themeId of [...ALL_THEMES, "UNKNOWN"]) {
    const fake = createFakeThree();
    const enc = createArena3DEnclosure(fake.THREE, themeId, { cx: 10.5, cz: 7.5 });
    assert.ok(enc.group.children.length >= 6, `${themeId} should have rich enclosure children`);
    const boundary = enc.group.children.find((c) => c.name === "boundary");
    assert.ok(boundary, `${themeId} should include a translucent boundary`);
    assert.equal(boundary.material.depthWrite, false);

    // Tick animation twice without throwing.
    enc.update(1000, 0.016, {});
    enc.update(2500, 0.016, {});

    // Disposal must release every allocated geometry and material exactly once.
    const geoCount = fake.geometries.length;
    const matCount = fake.materials.length;
    assert.ok(geoCount > 0 && matCount > 0);
    enc.dispose();
    enc.dispose(); // idempotent
    assert.equal(fake.geometries.filter((g) => g.disposed === 1).length, geoCount);
    assert.equal(fake.materials.filter((m) => m.disposed === 1).length, matCount);
  }
});

test("registerArena3DEnclosure allows registering and selecting multiple variants per theme", () => {
  const customVariant = registerArena3DEnclosure("GARDEN", {
    variantId: "test-wardian-case",
    name: "Test Wardian Case",
    style: "test-wardian-case",
    colors: { edge: "#34d399", corner: "#b45309", accent: "#fde68a", plumb: "#a7f3d0", fruit: "#f97316" },
    build(kit) {
      kit.addShell({ boundaryOpacity: 0.03, edgeOpacity: 0.5 });
      kit.box("wardian-roof-ridge", [kit.frame.midX, kit.frame.height + 0.5, kit.frame.midZ], [4, 0.2, 0.2], kit.mat({ color: "#b45309" }));
    },
  });

  const variants = listArena3DEnclosures("GARDEN");
  assert.ok(variants.some((v) => v.variantId === "koi-suiban"));
  assert.ok(variants.some((v) => v.variantId === "test-wardian-case"));

  // Default resolution still returns the primary variant.
  assert.equal(resolveArena3DTheme("GARDEN").variantId, "koi-suiban");
  // Explicit variantId resolves to the newly registered variant.
  assert.equal(resolveArena3DTheme("GARDEN", "test-wardian-case"), customVariant);

  const fake = createFakeThree();
  const enc = createArena3DEnclosure(fake.THREE, "GARDEN", { variantId: "test-wardian-case" });
  assert.equal(enc.spec.variantId, "test-wardian-case");
  assert.ok(enc.group.children.some((c) => c.name === "wardian-roof-ridge"));
  enc.dispose();
  assert.ok(fake.geometries.every((g) => g.disposed === 1));
  assert.ok(fake.materials.every((m) => m.disposed === 1));
});
