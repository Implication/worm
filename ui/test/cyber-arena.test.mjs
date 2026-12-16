// Cyber Arena east-worksite geometry tests (worm#173, I1 under #169/#118).
// Pure-module tests: no DOM, no real WebGL — three.js is stubbed at the
// class level exactly like volcano-arena.test.mjs and the rig unit tests.
//
// The worksite is a staged, batched assembly owned by the CYBER decor builder
// (src/decor/cyber.js). These tests lock the geometry contract I3 animates
// against: stable component IDs, the hook/pickup/bridge-seat/crown anchors
// (world coords + base-vs-center Y), seat-vs-hoist span seating, and the
// clearances (grounded supports, elevated span, cores clear of the avenue)
// at all three stages. Scenery only — the renderer shows progress; the worm
// never drives it, so nothing here reads or feeds gameplay state.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build as buildCyber, cityWorks } from "../src/decor/cyber.js";

// ---------------------------------------------------------------------------
// THREE stubs (class-shape only — same pattern as the other unit tests).
// ---------------------------------------------------------------------------
class FakeColor {
  constructor(c) { this.r = 1; this.g = 1; this.b = 1; if (c !== undefined) this.set(c); }
  set(c) {
    if (typeof c === "number") {
      this.r = ((c >> 16) & 255) / 255; this.g = ((c >> 8) & 255) / 255; this.b = (c & 255) / 255;
    } else if (typeof c === "string") {
      const h = c.replace("#", "");
      this.r = parseInt(h.slice(0, 2), 16) / 255;
      this.g = parseInt(h.slice(2, 4), 16) / 255;
      this.b = parseInt(h.slice(4, 6), 16) / 255;
    }
    return this;
  }
}
class FakeVec3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  setScalar(s) { this.x = s; this.y = s; this.z = s; return this; }
}
class FakeEuler {
  constructor() { this.x = 0; this.y = 0; this.z = 0; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
}
class FakeGeometry {
  constructor(type, parameters = {}) { this.type = type; this.parameters = parameters; }
  translate() { return this; }
  dispose() { this.disposed = true; }
}
class FakeCylinderGeometry extends FakeGeometry {
  constructor(rt, rb, h, rs) { super("CylinderGeometry", { radiusTop: rt, radiusBottom: rb, height: h, radialSegments: rs }); }
}
class FakeBoxGeometry extends FakeGeometry {
  constructor() { super("BoxGeometry", { width: 1, height: 1, depth: 1 }); }
}
class FakeMaterial {
  constructor(o = {}) {
    Object.assign(this, o);
    if (o.color !== undefined) this.color = new FakeColor(o.color);
    if (o.emissive !== undefined) this.emissive = new FakeColor(o.emissive);
  }
  dispose() { this.disposed = true; }
}
class FakeObject3D {
  constructor() {
    this.position = new FakeVec3();
    this.rotation = new FakeEuler();
    this.scale = new FakeVec3(1, 1, 1);
    this.matrix = null;
  }
  updateMatrix() {
    this.matrix = {
      position: { x: this.position.x, y: this.position.y, z: this.position.z },
      rotation: { y: this.rotation.y },
      scale: { x: this.scale.x, y: this.scale.y, z: this.scale.z },
    };
    return this.matrix;
  }
}
class FakeInstancedMesh {
  constructor(geo, mat, count) {
    this.geometry = geo; this.material = mat;
    this.count = count;
    this.isInstancedMesh = true;
    this.instanceMatrix = { needsUpdate: false, setUsage() {} };
    this.instanceColor = null;
    this.frustumCulled = true;
    this._instances = [];
    this._colors = [];
  }
  setMatrixAt(i, m) { this._instances[i] = m; }
  setColorAt(i, c) {
    // Real three.js lazily creates instanceColor as an InstancedBufferAttribute
    // with a Float32Array; cyber.js's rig snapshots .array for its baseline.
    if (!this.instanceColor) {
      this.instanceColor = { needsUpdate: false, array: new Float32Array(this.count * 3) };
    }
    this.instanceColor.array[i * 3] = c.r;
    this.instanceColor.array[i * 3 + 1] = c.g;
    this.instanceColor.array[i * 3 + 2] = c.b;
    this._colors[i] = { r: c.r, g: c.g, b: c.b };
  }
}
class FakeGroup {
  constructor() { this.children = []; this.isGroup = true; }
  add(c) { this.children.push(c); }
  clear() { this.children.length = 0; }
}
const THREE_STUB = {
  Color: FakeColor,
  MeshStandardMaterial: FakeMaterial,
  MeshBasicMaterial: FakeMaterial,
  InstancedMesh: FakeInstancedMesh,
  CylinderGeometry: FakeCylinderGeometry,
  BoxGeometry: FakeBoxGeometry,
  Object3D: FakeObject3D,
  Group: FakeGroup,
  DynamicDrawUsage: 35048,
};

// ---------------------------------------------------------------------------
// Harness — mirrors renderer.js's real buildDecor ctx shape (as in
// volcano-arena.test.mjs). cyber.build reads only ctx.worksStage beyond the
// destructured primitives; everything else it needs is supplied here.
// ---------------------------------------------------------------------------
function makeCtx() {
  const decorGroup = new FakeGroup();
  const box = new FakeBoxGeometry();
  const db = (x, baseY, z, sx, sy, sz, color, emissive = null, ei = 1) => {
    const mesh = {
      isMesh: true,
      position: { x, y: baseY + sy / 2, z },
      scale: { x: sx, y: sy, z: sz },
      color, emissive, ei,
    };
    decorGroup.add(mesh);
    return mesh;
  };
  return {
    THREE: THREE_STUB, box, dummy: new FakeObject3D(), decorGroup, decorMats: [], tmpColor: new FakeColor(), db,
  };
}

// ---------------------------------------------------------------------------
// Contract mirrored from src/decor/cyber.js (the values under test). The
// arithmetic is kept identical so float comparisons stay honest.
// ---------------------------------------------------------------------------
const CORE_A = { x: 14.1, z: -0.35, w: 1.1, d: 1.1 };   // west/south core
const CORE_B = { x: 18.15, z: -0.65, w: 1.2, d: 1.2 };  // east/north core (taller)
const CORE_H = [{ a: 2.4, b: 2.9 }, { a: 3.2, b: 3.8 }, { a: 5.9, b: 6.8 }];
const GIRDER_H = 0.32;
const SEAT_Y = 4.2;                                     // seated span girder baseY
const SEAT_CENTER = SEAT_Y + GIRDER_H / 2;
const SUSP_CENTER = SEAT_CENTER + 0.5;                  // hoisted span centre (stage 2)
const HOOK = { x: 16.6, y: 5.72, z: -0.5 };             // existing crane hook centre
const PICKUP = { x: 18.8, z: 1.4 };                     // truss staging yard
const MID_X = (CORE_A.x + CORE_B.x) / 2;
const MID_Z = (CORE_A.z + CORE_B.z) / 2;
const AVENUE = { x0: 15.55, x1: 17.45 };                // right avenue the cores must clear

const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

function buildStage(stage) {
  const ctx = makeCtx();
  ctx.worksStage = stage;
  buildCyber(ctx);
  return {
    ctx,
    stage: cityWorks.stage,
    built: cityWorks.built,
    components: structuredClone(cityWorks.components),
    anchors: structuredClone(cityWorks.anchors),
  };
}
const compIds = (stage) => buildStage(stage).components.map((c) => c.id);
const findComp = (stage, id) => buildStage(stage).components.find((c) => c.id === id);
function assertAnchor(a, x, y, z, yRef) {
  assert.ok(a, "anchor present");
  assert.ok(near(a.x, x), `anchor x ${a.x} != ${x}`);
  assert.ok(near(a.y, y), `anchor y ${a.y} != ${y}`);
  assert.ok(near(a.z, z), `anchor z ${a.z} != ${z}`);
  assert.equal(a.yRef, yRef);
  assert.ok(typeof a.note === "string" && a.note.length > 0, "anchor carries a note");
}

// ---------------------------------------------------------------------------
// Staging + component vocabulary
// ---------------------------------------------------------------------------

test("cyber worksite: shipping default stages the seated worksite (stage 3)", () => {
  const ctx = makeCtx();                 // no worksStage -> shipping default
  buildCyber(ctx);
  assert.equal(cityWorks.built, true);
  assert.equal(cityWorks.stage, 3);
});

test("cyber worksite: stable component IDs per stage", () => {
  assert.deepEqual(compIds(1), ["core-west", "core-east", "work-deck"]);
  assert.deepEqual(compIds(2), ["core-west", "core-east", "work-deck", "span", "lift-cable"]);
  assert.deepEqual(compIds(3), ["core-west", "core-east", "crown", "glazing", "span"]);
});

// ---------------------------------------------------------------------------
// Anchor contract (world coords + base-vs-center Y) for I3
// ---------------------------------------------------------------------------

test("cyber worksite: anchor contract holds at every stage", () => {
  for (const stage of [1, 2, 3]) {
    const { anchors } = buildStage(stage);
    assertAnchor(anchors.hook, HOOK.x, HOOK.y, HOOK.z, "center");
    assertAnchor(anchors.pickup, PICKUP.x, 0, PICKUP.z, "base");
    assertAnchor(anchors.bridgeSeat, MID_X, SEAT_Y, MID_Z, "base");
    // crown tracks the top of the taller east core, which grows per stage
    assertAnchor(anchors.crown, CORE_B.x, -0.5 + CORE_H[stage - 1].b, CORE_B.z, "base");
  }
});

// ---------------------------------------------------------------------------
// Seat-vs-hoist: the acceptance read that must work without labels
// ---------------------------------------------------------------------------

test("cyber worksite: stage-3 span is SEATED on the bridge-seat anchor", () => {
  const { components, anchors } = buildStage(3);
  const span = components.find((c) => c.id === "span");
  assert.equal(span.seated, true);
  assert.ok(near(span.yBase, anchors.bridgeSeat.y), "seated girder base lands on the seat");
  assert.ok(near(span.yBase, SEAT_Y));
});

test("cyber worksite: stage-2 span is HOISTED above the seat, suspended from the hook", () => {
  const { components, anchors } = buildStage(2);
  const span = components.find((c) => c.id === "span");
  const cable = components.find((c) => c.id === "lift-cable");
  assert.equal(span.seated, false);
  assert.ok(span.yBase > anchors.bridgeSeat.y, "hoisted span sits above the seat");
  assert.ok(near(span.yBase, SUSP_CENTER - GIRDER_H / 2));
  assert.ok(cable, "stage 2 suspends the span from a lift cable");
  assert.ok(near(cable.x, HOOK.x) && near(cable.z, HOOK.z), "cable rides the hook axis");
  assert.ok(near(cable.yBase + cable.sy, HOOK.y), "lift cable reaches the hook centre");
});

test("cyber worksite: stage 3 carries no lift cable (crane clear once seated)", () => {
  const { components } = buildStage(3);
  assert.ok(!components.some((c) => c.id === "lift-cable"), "no cable once the span is seated");
});

// ---------------------------------------------------------------------------
// Clearances: grounded supports, elevated span, cores clear of the avenue
// ---------------------------------------------------------------------------

test("cyber worksite: supports grounded, span elevated, cores clear the avenue", () => {
  const { components } = buildStage(3);
  const west = components.find((c) => c.id === "core-west");
  const east = components.find((c) => c.id === "core-east");
  const span = components.find((c) => c.id === "span");
  assert.equal(west.yBase, -0.5);          // planted on the ground plane
  assert.equal(east.yBase, -0.5);
  assert.ok(span.yBase > 0, "span is elevated — never clips the board");
  assert.ok(west.x + west.sx / 2 < AVENUE.x0, "west core clears the avenue");
  assert.ok(east.x - east.sx / 2 > AVENUE.x1, "east core clears the avenue");
});

// ---------------------------------------------------------------------------
// Determinism + decor-module hygiene
// ---------------------------------------------------------------------------

test("cyber worksite: cityWorks is deterministic across rebuilds (no RNG)", () => {
  const a = buildStage(3);
  const b = buildStage(3);
  assert.equal(a.stage, b.stage);
  assert.deepEqual(a.components, b.components);
  assert.deepEqual(a.anchors, b.anchors);
});

test("cyber worksite: source hygiene — only static JSON, no Math.random (decor contract)", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/decor/cyber.js", import.meta.url)), "utf8");
  assert.deepEqual(src.match(/^\s*import\s.+$/gm), ['import cityData from "./blueprints/cyber.json" with { type: "json" };']);
  assert.ok(!/Math\.random/.test(src), "decor must use hashed noise, not Math.random");
});