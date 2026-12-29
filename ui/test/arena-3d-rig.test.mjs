import test from "node:test";
import assert from "node:assert/strict";

import { createArena3DRig } from "../src/arena-3d-rig.js";

class Vec3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { return this.set(v.x, v.y, v.z); }
  setScalar(s) { return this.set(s, s, s); }
}
class Color {
  constructor(value) { this.value = value; }
  set(value) { this.value = value; return this; }
}
class Geometry {
  constructor(type) { this.type = type; }
  rotateX() { return this; }
  rotateY() { return this; }
  dispose() { this.disposed = true; }
}
class Material {
  constructor(options = {}) { Object.assign(this, options); this.color = new Color(options.color); }
  clone() { return new Material(this); }
  dispose() { this.disposed = true; }
}
class Object3D {
  constructor(geometry, material) {
    this.geometry = geometry; this.material = material;
    this.position = new Vec3(); this.rotation = new Vec3(); this.scale = new Vec3(1, 1, 1);
    this.visible = true; this.children = [];
  }
  add(child) { this.children.push(child); child.parent = this; return this; }
  remove(child) { this.children = this.children.filter((item) => item !== child); child.parent = null; }
}
class Group extends Object3D {
  constructor() { super(); }
}
const geometryTypes = ["RingGeometry", "BoxGeometry", "EdgesGeometry", "CylinderGeometry", "CircleGeometry", "OctahedronGeometry", "SphereGeometry", "ConeGeometry"];
const THREE = {
  Group,
  Mesh: Object3D,
  LineSegments: Object3D,
  MeshBasicMaterial: Material,
  LineBasicMaterial: Material,
  DoubleSide: 2,
};
for (const type of geometryTypes) THREE[type] = class extends Geometry {
  constructor() { super(type); }
};

function makeRig() {
  const scene = new Group();
  const rig = createArena3DRig(THREE, scene, 11, 8);
  const game = {
    sandbox: false,
    env: { obstacles: "CUBE3D", theme: "CYBER" },
    arena: { pendingDrops: [] }, foods: [], fruitEffects: false, tick: 0,
  };
  const palette = { head: "#22d3ee", food: "#f472b6" };
  const head = { x: 10, y: 2, z: 8 };
  const update = () => rig.update(game, palette, head, 1000, 0.016);
  return { scene, rig, game, update };
}
function findNamed(root, name) {
  if (root.name === name) return root;
  for (const child of root.children || []) {
    const found = findNamed(child, name);
    if (found) return found;
  }
  return null;
}
function resources(root) {
  const geometries = new Set();
  const materials = new Set();
  function visit(object) {
    if (object.geometry) geometries.add(object.geometry);
    if (object.material) materials.add(object.material);
    for (const child of object.children || []) visit(child);
  }
  visit(root);
  return { geometries, materials };
}

test("CUBE3D theme hops dispose the previous enclosure and create the new rig", () => {
  const { scene, game, update } = makeRig();
  update();
  const cyber = findNamed(scene, "arena-3d-CYBER");
  assert.ok(cyber, "CYBER Holocube is built");
  const oldResources = resources(cyber);
  game.env.theme = "GARDEN";
  update();
  assert.equal(findNamed(scene, "arena-3d-CYBER"), null);
  assert.ok(findNamed(scene, "arena-3d-GARDEN"), "GARDEN canopy is built");
  for (const resource of [...oldResources.geometries, ...oldResources.materials]) {
    assert.equal(resource.disposed, true, "old enclosure GPU resource was disposed");
  }
});

test("leaving CUBE3D and entering Sandbox hide and release the enclosure", () => {
  const { scene, game, update } = makeRig();
  update();
  const cyber = findNamed(scene, "arena-3d-CYBER");
  const oldResources = resources(cyber);
  game.env.obstacles = "CLEAR";
  update();
  assert.equal(findNamed(scene, "arena-3d-CYBER"), null);
  assert.equal(findNamed(scene, "arena-3d-cube").visible, false);
  for (const resource of [...oldResources.geometries, ...oldResources.materials]) {
    assert.equal(resource.disposed, true);
  }
  game.env.obstacles = "CUBE3D";
  game.sandbox = true;
  update();
  assert.equal(findNamed(scene, "arena-3d-cube").visible, false);
  assert.equal(findNamed(scene, "arena-3d-CYBER"), null);
});

test("2D arena layouts do not create CUBE3D enclosures", () => {
  const { scene, game, update } = makeRig();
  for (const layout of ["CLEAR", "MAZE", "RINGS", "CROSS", "ROCKFALL"]) {
    game.env.obstacles = layout;
    update();
    assert.equal(findNamed(scene, "arena-3d-cube").visible, false, layout);
    assert.equal([...scene.children].some((child) => (child.name || "").startsWith("arena-3d-") && child.name !== "arena-3d-cube"), false, layout);
  }
});
