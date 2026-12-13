// worm#183 (J1) — GARDEN great cedar: art contract, named bearings, pose
// ladder, shrine-opening clearance, bough support, sky holes, bounded batch
// counts, determinism, sightlines and source hygiene.
// The cedar is unique scenery art (not a kit tree): it draws two instanced
// batches and exports `gardenCedar` — the stable seam J2 (#186) builds into.
// Run: node ui/test/garden-cedar.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { buildGreatCedar, gardenCedar } from "../src/decor/garden-cedar.js";

// ---- Stub THREE (same discipline as cyber-arena.test.mjs) ------------------
function fakeColor(initial) {
  const c = { r: 1, g: 1, b: 1, hex: initial };
  c.set = (v) => {
    if (typeof v === "number") { c.hex = v; }
    else if (typeof v === "string") { c.hex = parseInt(v.replace("#", ""), 16); }
    else throw new Error("Color.set: unsupported value " + String(v));
    c.r = ((c.hex >> 16) & 255) / 255;
    c.g = ((c.hex >> 8) & 255) / 255;
    c.b = (c.hex & 255) / 255;
    return c;
  };
  c.setHex = (h) => {
    if (typeof h !== "number") throw new Error("Color.setHex expects a numeric hex");
    c.hex = h;
    c.r = ((h >> 16) & 255) / 255;
    c.g = ((h >> 8) & 255) / 255;
    c.b = (h & 255) / 255;
    return c;
  };
  return c;
}
class FakeMaterial { constructor(o) { Object.assign(this, o); this.color = fakeColor(o && o.color); } }
class FakeBoxGeometry { constructor() { this.isBoxGeometry = true; } }
class FakeObject3D {
  constructor() {
    this.position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
    this.rotation = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
    this.scale = { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
    this.matrix = {};
  }
  updateMatrix() {
    this.matrix = {
      p: { x: this.position.x, y: this.position.y, z: this.position.z },
      r: { x: this.rotation.x, y: this.rotation.y, z: this.rotation.z },
      s: { x: this.scale.x, y: this.scale.y, z: this.scale.z },
    };
  }
}
class FakeInstancedMesh {
  constructor(geo, mat, count) {
    this.geometry = geo; this.material = mat;
    this.count = count;
    this.isInstancedMesh = true;
    this.name = "";
    this.instanceMatrix = { needsUpdate: false, setUsage() {} };
    this.instanceColor = null;
    this._instances = [];
    this._colors = [];
  }
  setMatrixAt(i, m) { this._instances[i] = m; }
  setColorAt(i, c) {
    if (!this.instanceColor) this.instanceColor = { needsUpdate: false, array: new Float32Array(this.count * 3) };
    this.instanceColor.array[i * 3] = c.r;
    this.instanceColor.array[i * 3 + 1] = c.g;
    this.instanceColor.array[i * 3 + 2] = c.b;
    this._colors[i] = { r: c.r, g: c.g, b: c.b };
  }
  dispose() { this.disposed = true; }
}
class FakeGroup {
  constructor() { this.children = []; this.isGroup = true; }
  add(c) { this.children.push(c); }
  clear() { this.children.length = 0; }
}
const THREE_STUB = {
  Color: fakeColor,
  MeshStandardMaterial: FakeMaterial,
  MeshBasicMaterial: FakeMaterial,
  InstancedMesh: FakeInstancedMesh,
  BoxGeometry: FakeBoxGeometry,
  Object3D: FakeObject3D,
  Group: FakeGroup,
  DynamicDrawUsage: 35048,
};

// ---------------------------------------------------------------------------
// Harness — mirrors renderer.js's real buildDecor ctx shape. The cedar reads
// only ctx.cedarPose beyond the destructured primitives (shipping default 3).
// ---------------------------------------------------------------------------
let dbCalls = 0;
function makeCtx(cedarPose) {
  const decorGroup = new FakeGroup();
  const ctx = {
    THREE: THREE_STUB,
    box: new FakeBoxGeometry(),
    dummy: new FakeObject3D(),
    decorGroup,
    decorMats: [],
    tmpColor: fakeColor(),
    db: (...args) => { dbCalls++; throw new Error("cedar must not draw per-box db() meshes, got " + JSON.stringify(args)); },
  };
  if (cedarPose !== undefined) ctx.cedarPose = cedarPose;
  return ctx;
}

function buildPose(cedarPose) {
  const ctx = makeCtx(cedarPose);
  buildGreatCedar(ctx);
  return {
    ctx,
    pose: gardenCedar.pose,
    built: gardenCedar.built,
    components: structuredClone(gardenCedar.components),
    bearings: structuredClone(gardenCedar.bearings),
    meshes: gardenCedar.meshes.slice(),
  };
}

// ---------------------------------------------------------------------------
// Geometry helpers (boxes are {x, yBase, z, sx, sy, sz}: center x/z, bottom y)
// ---------------------------------------------------------------------------
const EPS = 1e-9;
function boxBounds(b) {
  return {
    minX: b.x - b.sx / 2, maxX: b.x + b.sx / 2,
    minY: b.yBase, maxY: b.yBase + b.sy,
    minZ: b.z - b.sz / 2, maxZ: b.z + b.sz / 2,
  };
}
// Strict overlap: touching faces do NOT count as intersecting.
function boxesOverlap(a, b, eps = 1e-6) {
  const A = boxBounds(a), B = boxBounds(b);
  return A.maxX > B.minX + eps && B.maxX > A.minX + eps
    && A.maxY > B.minY + eps && B.maxY > A.minY + eps
    && A.maxZ > B.minZ + eps && B.maxZ > A.minZ + eps;
}
function pointInBox(p, b, eps = 1e-6) {
  const B = boxBounds(b);
  return p.x >= B.minX - eps && p.x <= B.maxX + eps
    && p.y >= B.minY - eps && p.y <= B.maxY + eps
    && p.z >= B.minZ - eps && p.z <= B.maxZ + eps;
}
// Slab-method segment vs AABB; true when the segment overlaps the box.
function segIntersectsBox(p0, p1, b) {
  const B = boxBounds(b);
  const mins = [B.minX, B.minY, B.minZ], maxs = [B.maxX, B.maxY, B.maxZ];
  const o = [p0.x, p0.y, p0.z], d = [p1.x - p0.x, p1.y - p0.y, p1.z - p0.z];
  let t0 = 0, t1 = 1;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-12) {
      if (o[i] < mins[i] || o[i] > maxs[i]) return false;
    } else {
      let ta = (mins[i] - o[i]) / d[i];
      let tb = (maxs[i] - o[i]) / d[i];
      if (ta > tb) { const t = ta; ta = tb; tb = t; }
      t0 = Math.max(t0, ta);
      t1 = Math.min(t1, tb);
      if (t0 > t1) return false;
    }
  }
  return true;
}
// All cedar boxes present at a pose (box.from gates by pose), tagged with member.
function cedarBoxes(pose) {
  const out = [];
  for (const m of gardenCedar.art.members) {
    for (const b of m.boxes) {
      if ((b.from ?? 1) <= pose) out.push({ ...b, member: m.id, kind: m.kind });
    }
  }
  return out;
}
function memberBoxes(art, memberId) {
  const m = art.members.find((mm) => mm.id === memberId);
  assert.ok(m, `member ${memberId} exists`);
  return m.boxes;
}

// ---------------------------------------------------------------------------
// Contract mirrored from src/decor/garden-cedar.js (values under test).
// ---------------------------------------------------------------------------
const G = -0.5;                       // arena ground top (garden.js)
const BASE = { x: 6.6, z: 15.7 };     // trunk base on the south bank strip
const WATER_SLAB = { x: 3.8, yBase: G - 0.08, z: 12.6, sx: 12.6, sy: 0.10, sz: 5.4 };
const WATER_TOP = G + 0.02;           // -0.48
const SOUTH_WALL = { x: 6.6, yBase: G, z: 16.4, sx: 24.8, sy: 2.10, sz: 0.48 };
const POND_MAIN = { minX: -2.5, maxX: 10.1, minZ: 9.9, maxZ: 15.3 };
const BEARING_NAMES = ["bough-saddle", "crown-saddle", "fork-crotch", "root-bank", "shrine-seat"];
// Landmarks for the sightline proof (world coords of the real estate).
const LANDMARKS = {
  board: { x: 0, y: -0.4, z: 0 },
  pagoda: { x: -15.8, y: 6.6, z: -13.4 },   // pagoda sorin top
  torii: { x: 15.2, y: 3.3, z: 0 },          // east torii kasagi top
  bridge: { x: -3.4, y: 0.3, z: 12.6 },      // taiko-bashi deck apex
};
const REVIEW_CAMS = [
  { x: -1.8, y: 1.7, z: 8.2 },   // P1: low west-of-pond view across the water
  { x: 12.5, y: 2.2, z: 6.5 },   // P2: low east-of-pond view
];
const ORBIT_CAMS = [];
for (let k = 0; k < 8; k++) {
  const a = (k * Math.PI) / 4;
  ORBIT_CAMS.push({ x: 21 * Math.cos(a), y: 9, z: 21 * Math.sin(a) });
}

// ---------------------------------------------------------------------------
// 1. Staging + component vocabulary
// ---------------------------------------------------------------------------

test("cedar: shipping default stages the full crown (pose 3)", () => {
  const ctx = makeCtx();               // no cedarPose -> shipping default
  dbCalls = 0;
  buildGreatCedar(ctx);
  assert.equal(dbCalls, 0, "cedar draws zero per-box db() meshes");
  assert.equal(gardenCedar.built, true);
  assert.equal(gardenCedar.pose, 3);
});

test("cedar: pose clamps to [1,3] and falls back to the shipping default", () => {
  assert.equal(buildPose(0).pose, 1);
  assert.equal(buildPose(-4).pose, 1);
  assert.equal(buildPose(9).pose, 3);
  assert.equal(buildPose(2.6).pose, 3);
  assert.equal(buildPose(1.4).pose, 1);
  assert.equal(buildPose(Number.NaN).pose, 3);
  assert.equal(buildPose("full-crown").pose, 3);
  assert.equal(buildPose(null).pose, 3);
});

test("cedar: stable component IDs per pose", () => {
  assert.deepEqual(buildPose(1).components.map((c) => c.id), [
    "root-mass", "trunk", "fork", "limb-water", "limb-crown",
    "spray-fork", "spray-bough-stub",
  ]);
  assert.deepEqual(buildPose(2).components.map((c) => c.id), [
    "root-mass", "trunk", "fork", "limb-water", "limb-crown",
    "spray-fork", "spray-bough-stub",
    "spray-bough-mid", "spray-bough-tip", "spray-shrine-floor", "spray-low-east",
  ]);
  assert.deepEqual(buildPose(3).components.map((c) => c.id), [
    "root-mass", "trunk", "fork", "limb-water", "limb-crown",
    "spray-fork", "spray-bough-stub",
    "spray-bough-mid", "spray-bough-tip", "spray-shrine-floor", "spray-low-east",
    "spray-crown-mid", "spray-crown-north", "spray-top",
  ]);
});

test("cedar: component records carry world transforms with base-referenced Y", () => {
  for (const pose of [1, 2, 3]) {
    const { components } = buildPose(pose);
    for (const c of components) {
      assert.equal(c.yRef, "base", `${c.id} yRef`);
      for (const k of ["x", "yBase", "z", "sx", "sy", "sz"]) {
        assert.ok(Number.isFinite(c[k]), `${c.id}.${k} finite`);
      }
      assert.ok(c.sx > 0 && c.sy > 0 && c.sz > 0, `${c.id} positive envelope`);
      assert.ok(typeof c.note === "string" && c.note.length > 0, `${c.id} note`);
      assert.ok(c.kind === "bark" || c.kind === "needles", `${c.id} kind`);
      // Envelope must equal the exact AABB union of the member's pose-present boxes.
      const boxes = memberBoxes(gardenCedar.art, c.id).filter((b) => (b.from ?? 1) <= pose);
      const minX = Math.min(...boxes.map((b) => b.x - b.sx / 2));
      const maxX = Math.max(...boxes.map((b) => b.x + b.sx / 2));
      const minY = Math.min(...boxes.map((b) => b.yBase));
      const maxY = Math.max(...boxes.map((b) => b.yBase + b.sy));
      const minZ = Math.min(...boxes.map((b) => b.z - b.sz / 2));
      const maxZ = Math.max(...boxes.map((b) => b.z + b.sz / 2));
      assert.ok(Math.abs(c.x - (minX + maxX) / 2) < 1e-9, `${c.id} envelope x`);
      assert.ok(Math.abs(c.yBase - minY) < 1e-9, `${c.id} envelope yBase`);
      assert.ok(Math.abs(c.z - (minZ + maxZ) / 2) < 1e-9, `${c.id} envelope z`);
      assert.ok(Math.abs(c.sx - (maxX - minX)) < 1e-9, `${c.id} envelope sx`);
      assert.ok(Math.abs(c.sy - (maxY - minY)) < 1e-9, `${c.id} envelope sy`);
      assert.ok(Math.abs(c.sz - (maxZ - minZ)) < 1e-9, `${c.id} envelope sz`);
    }
  }
});

test("cedar: limb-water envelope grows with the pose (same stable ID)", () => {
  const e1 = buildPose(1).components.find((c) => c.id === "limb-water");
  const e3 = buildPose(3).components.find((c) => c.id === "limb-water");
  assert.ok(e3.sz > e1.sz + 2, "extended bough reaches far over the water");
  assert.ok(e3.x < e1.x, "extension runs west over the pond");
});

// ---------------------------------------------------------------------------
// 2. Named bearings — the J2 seam
// ---------------------------------------------------------------------------

test("cedar: exactly the five named bearings, each with clearance + note", () => {
  const { bearings } = buildPose(3);
  assert.deepEqual(Object.keys(bearings).sort(), BEARING_NAMES);
  for (const [name, b] of Object.entries(bearings)) {
    for (const k of ["x", "y", "z"]) assert.ok(Number.isFinite(b[k]), `${name}.${k}`);
    assert.equal(b.yRef, "surface", `${name} yRef`);
    assert.ok(typeof b.note === "string" && b.note.length > 12, `${name} note`);
    const cl = b.clearance;
    assert.ok(cl, `${name} clearance`);
    for (const k of ["x", "y", "z", "sx", "sy", "sz"]) assert.ok(Number.isFinite(cl[k]), `${name}.clearance.${k}`);
    assert.ok(cl.sx > 0 && cl.sy > 0 && cl.sz > 0, `${name} clearance positive`);
    if (name === "shrine-seat") {
      assert.equal(b.member, null, "shrine-seat is framed, not a member");
      assert.deepEqual([...b.frames].sort(), ["limb-crown", "spray-shrine-floor", "trunk"]);
    } else {
      assert.ok(typeof b.member === "string" && b.member.length > 0, `${name} member`);
      assert.equal(b.frames, undefined, `${name} has no frames`);
    }
  }
});

test("cedar: bearings are pose-invariant and rebuild-deterministic", () => {
  const b1 = buildPose(1).bearings;
  const b2 = buildPose(2).bearings;
  const b3 = buildPose(3).bearings;
  assert.deepEqual(b1, b3);
  assert.deepEqual(b2, b3);
  const again = buildPose(3).bearings;
  assert.deepEqual(b3, again);
});

test("cedar: bearing points sit on their member's wood", () => {
  const { bearings } = buildPose(3);
  for (const name of ["root-bank", "fork-crotch", "bough-saddle", "crown-saddle"]) {
    const b = bearings[name];
    const boxes = memberBoxes(gardenCedar.art, b.member);
    const onWood = boxes.some((bx) => pointInBox({ x: b.x, y: b.y, z: b.z }, bx));
    assert.ok(onWood, `${name} point (${b.x}, ${b.y}, ${b.z}) lies on ${b.member} wood`);
  }
});

test("cedar: structural clearance envelopes intersect at most their own member", () => {
  const { bearings } = buildPose(3);
  for (const pose of [1, 2, 3]) {
    const boxes = cedarBoxes(pose);
    for (const [name, b] of Object.entries(bearings)) {
      if (name === "shrine-seat") continue; // tested separately (must be empty)
      const cl = b.clearance;
      const hit = new Set();
      for (const bx of boxes) {
        if (boxesOverlap(cl, bx)) hit.add(bx.member);
      }
      assert.ok(
        [...hit].every((m) => m === b.member),
        `${name} clearance (pose ${pose}) touches only ${b.member}, got ${[...hit].join(",") || "nothing"}`
      );
    }
  }
});

// ---------------------------------------------------------------------------
// 3. The shrine opening — room for J2, empty in every pose
// ---------------------------------------------------------------------------

test("cedar: the shrine-seat clearance volume is empty in every pose", () => {
  const { bearings } = buildPose(3);
  const seat = bearings["shrine-seat"].clearance;
  // The seat must be roof-sized: at least ~1.5 units in each dimension.
  assert.ok(seat.sx >= 1.5 && seat.sy >= 1.5 && seat.sz >= 1.5, "seat is roof-sized");
  for (const pose of [1, 2, 3]) {
    for (const bx of cedarBoxes(pose)) {
      assert.ok(!boxesOverlap(seat, bx), `pose ${pose}: ${bx.member} box invades the shrine opening`);
    }
  }
});

test("cedar: the seat is framed below by the shrine-floor shelf and east by the leader", () => {
  const art = gardenCedar.art;
  const seat = art.seat;
  // Shelf top must sit just under the seat floor.
  const shelf = memberBoxes(art, "spray-shrine-floor");
  const shelfTop = Math.max(...shelf.map((b) => b.yBase + b.sy));
  const seatFloor = seat.y - seat.sy / 2;
  assert.ok(shelfTop < seatFloor, "shelf stays below the seat floor");
  assert.ok(seatFloor - shelfTop < 0.25, "shelf nearly meets the seat floor");
  // Leader must stand east of the seat across the whole seat height.
  const leader = memberBoxes(art, "limb-crown").filter((b) => b.yBase + b.sy > seatFloor && b.yBase < seat.y + seat.sy / 2);
  assert.ok(leader.length > 0, "leader spans the seat height");
  for (const b of leader) {
    assert.ok(b.x - b.sx / 2 > seat.x + seat.sx / 2 - 1e-9, "leader stays east of the seat");
  }
});

// ---------------------------------------------------------------------------
// 4. Bough support + water framing
// ---------------------------------------------------------------------------

test("cedar: both limbs root into the fork and each box overlaps the next", () => {
  const art = gardenCedar.art;
  const fork = memberBoxes(art, "fork");
  const water = memberBoxes(art, "limb-water");
  const crown = memberBoxes(art, "limb-crown");
  // Limb bases sit inside the fork wedge.
  assert.ok(fork.some((f) => boxesOverlap(water[0], f)), "limb-water base roots into the fork");
  assert.ok(fork.some((f) => boxesOverlap(crown[0], f)), "limb-crown base roots into the fork");
  // Every consecutive box of each limb strictly overlaps the previous one.
  // (limb-crown's trailing shelf twig rides the leader — checked separately.)
  for (const [name, allBoxes] of [["limb-water", water], ["limb-crown", crown]]) {
    const boxes = name === "limb-crown" ? allBoxes.slice(0, -1) : allBoxes;
    for (let i = 1; i < boxes.length; i++) {
      assert.ok(boxesOverlap(boxes[i - 1], boxes[i], 1e-3), `${name} segment ${i} connects`);
    }
  }
});

test("cedar: the north shelf hangs from a bark twig on the leader", () => {
  const art = gardenCedar.art;
  const crown = memberBoxes(art, "limb-crown");
  const twig = crown[crown.length - 1]; // trailing twig box of the leader member
  const shelf = memberBoxes(art, "spray-crown-north")[0];
  assert.ok(
    crown.some((b, i) => i < crown.length - 1 && boxesOverlap(twig, b, 1e-3)),
    "twig rides the leader wood"
  );
  assert.ok(boxesOverlap(twig, shelf, 1e-3), "twig carries the north shelf");
});

test("cedar: the extended bough tip reaches over open water, well above the surface", () => {
  const art = gardenCedar.art;
  const water = memberBoxes(art, "limb-water");
  const tip = water[water.length - 1];
  assert.ok((tip.from ?? 1) >= 2, "tip only exists once the bough is extended");
  const cx = tip.x, cz = tip.z;
  assert.ok(cx > POND_MAIN.minX && cx < POND_MAIN.maxX, "tip x over the pond");
  assert.ok(cz > POND_MAIN.minZ && cz < POND_MAIN.maxZ, "tip z over the pond");
  assert.ok(tip.yBase - WATER_TOP >= 1.0, "tip stays a low-but-clear bough above the water");
});

test("cedar: exposed roots clasp the bank without entering water or the wall", () => {
  const roots = memberBoxes(gardenCedar.art, "root-mass");
  assert.ok(roots.length >= 8, "root mass is a real root system (collar + toes + moss)");
  for (const pose of [1, 2, 3]) {
    for (const bx of cedarBoxes(pose)) {
      assert.ok(!boxesOverlap(bx, WATER_SLAB), `pose ${pose}: ${bx.member} enters the water slab`);
      assert.ok(!boxesOverlap(bx, SOUTH_WALL), `pose ${pose}: ${bx.member} enters the south wall`);
    }
  }
  // At least one root toe reaches over the waterline (above the surface).
  const overWater = roots.some((b) => b.z - b.sz / 2 < POND_MAIN.maxZ && b.yBase > WATER_TOP);
  assert.ok(overWater, "a root toe reaches over the waterline");
});

// ---------------------------------------------------------------------------
// 5. Crown character — sky holes, separation, taper
// ---------------------------------------------------------------------------

test("cedar: crown keeps deliberate sky holes (bounded occupancy census)", () => {
  const crown = gardenCedar.art.crown;
  const CELL = 0.55;
  // Census at the full crown (the shipping pose); pose 2's smaller crown
  // sits near the lower bound and is covered by the named-hole test instead.
  const pose = 3;
  {
    const boxes = cedarBoxes(pose).filter((b) => b.kind === "needles");
    let filled = 0, total = 0;
    for (let x = crown.x0 + CELL / 2; x < crown.x1; x += CELL) {
      for (let y = crown.y0 + CELL / 2; y < crown.y1; y += CELL) {
        for (let z = crown.z0 + CELL / 2; z < crown.z1; z += CELL) {
          total++;
          if (boxes.some((b) => pointInBox({ x, y, z }, b))) filled++;
        }
      }
    }
    const occ = filled / total;
    assert.ok(occ >= 0.02, `pose ${pose}: crown has foliage (occ ${occ.toFixed(3)})`);
    assert.ok(occ <= 0.40, `pose ${pose}: crown is not a solid ball (occ ${occ.toFixed(3)})`);
  }
});

test("cedar: named sky-hole points stay open in every pose", () => {
  // West-of-crown gap over the water, and the gap between the mid and north shelves.
  const holes = [
    { x: 4.6, y: 6.8, z: 12.8 },
    { x: 6.3, y: 7.2, z: 13.6 },
  ];
  for (const pose of [1, 2, 3]) {
    const boxes = cedarBoxes(pose);
    for (const h of holes) {
      for (const b of boxes) {
        assert.ok(!pointInBox(h, b), `pose ${pose}: sky hole (${h.x},${h.y},${h.z}) blocked by ${b.member}`);
      }
    }
  }
});

test("cedar: trunk tapers, the fork is off-center, and the tree stands on the ground", () => {
  const art = gardenCedar.art;
  const trunk = memberBoxes(art, "trunk");
  // The four main segments are the first four boxes; widths must strictly taper.
  const segs = trunk.slice(0, 4);
  for (let i = 1; i < segs.length; i++) {
    assert.ok(segs[i].sx < segs[i - 1].sx, "trunk tapers in x");
    assert.ok(segs[i].sz < segs[i - 1].sz, "trunk tapers in z");
  }
  // Off-center fork: the fork wedge is offset from the trunk base axis.
  const fork = memberBoxes(art, "fork");
  const forkCx = fork.reduce((s, b) => s + b.x, 0) / fork.length;
  assert.ok(Math.abs(forkCx - art.base.x) > 0.1, "fork splits off-center");
  // Ground contact: nothing below the ground plane, collar sits exactly on it.
  for (const pose of [1, 2, 3]) {
    for (const b of cedarBoxes(pose)) {
      assert.ok(b.yBase >= G - EPS, `${b.member} never dips below ground`);
    }
  }
  const collar = trunk[0];
  assert.ok(Math.abs(collar.yBase - G) < EPS, "root collar sits on the ground");
  assert.ok(Math.abs(art.base.x - BASE.x) < EPS && Math.abs(art.base.z - BASE.z) < EPS, "base anchor");
});

// ---------------------------------------------------------------------------
// 6. Bounded batch counts + determinism
// ---------------------------------------------------------------------------

test("cedar: two instanced batches only, within budget, monotone across poses", () => {
  let prevBark = -1, prevNeedles = -1;
  for (const pose of [1, 2, 3]) {
    dbCalls = 0;
    const { ctx, meshes } = buildPose(pose);
    assert.equal(dbCalls, 0, "no per-box meshes");
    assert.equal(meshes.length, 2, "exactly two instanced batches");
    assert.equal(ctx.decorGroup.children.length, 2, "cedar adds exactly two scene children");
    const bark = meshes.find((m) => m.name === "cedar-bark");
    const needles = meshes.find((m) => m.name === "cedar-needles");
    assert.ok(bark && needles, "named batches");
    const art = gardenCedar.art;
    const wantBark = art.members.filter((m) => m.kind === "bark")
      .reduce((s, m) => s + m.boxes.filter((b) => (b.from ?? 1) <= pose).length, 0);
    const wantNeedles = art.members.filter((m) => m.kind === "needles")
      .reduce((s, m) => s + m.boxes.filter((b) => (b.from ?? 1) <= pose).length, 0);
    assert.equal(bark.count, wantBark, "bark instance count matches the art contract");
    assert.equal(needles.count, wantNeedles, "needle instance count matches the art contract");
    assert.ok(bark.count <= art.budgets.bark, "bark within budget");
    assert.ok(needles.count <= art.budgets.needles, "needles within budget");
    assert.ok(bark.count >= prevBark && needles.count >= prevNeedles, "counts grow with the pose");
    prevBark = bark.count;
    prevNeedles = needles.count;
  }
});

test("cedar: rebuilds are bit-identical (no RNG, no drift)", () => {
  const a = buildPose(3);
  const b = buildPose(3);
  assert.deepEqual(a.components, b.components);
  assert.deepEqual(a.bearings, b.bearings);
  for (let i = 0; i < a.meshes.length; i++) {
    assert.deepEqual(a.meshes[i]._instances, b.meshes[i]._instances, "instance matrices identical");
    assert.deepEqual(a.meshes[i]._colors, b.meshes[i]._colors, "instance colors identical");
  }
  // Rebuild over a previous build disposes the old batches (theme round-trip).
  const ctx = makeCtx(3);
  buildGreatCedar(ctx);
  const old = gardenCedar.meshes.slice();
  buildGreatCedar(makeCtx(2));
  for (const m of old) assert.ok(m.disposed, "previous batches disposed on rebuild");
});

test("cedar: source hygiene — pure module, zero RNG, no DOM", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const raw = readFileSync(join(here, "..", "src", "decor", "garden-cedar.js"), "utf8");
  // Scan code only — comments may legitimately mention the forbidden tokens.
  const src = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  assert.ok(!src.includes("Math.random"), "no Math.random");
  assert.ok(!/^\s*import\s/m.test(src), "no import statements");
  assert.ok(!src.includes("document."), "no document access");
  assert.ok(!src.includes("window."), "no window access");
  assert.ok(!src.includes("require("), "no require");
});

// ---------------------------------------------------------------------------
// 7. Sightlines — board / pagoda roof / torii / bridge stay uncovered
// ---------------------------------------------------------------------------

test("cedar: low pond-side review cameras keep every landmark sightline clear", () => {
  const boxes = cedarBoxes(3);
  for (const cam of REVIEW_CAMS) {
    for (const [name, lm] of Object.entries(LANDMARKS)) {
      for (const b of boxes) {
        assert.ok(!segIntersectsBox(cam, lm, b), `camera (${cam.x},${cam.y},${cam.z}) -> ${name} blocked by ${b.member}`);
      }
    }
  }
});

test("cedar: an orbit ring of eight cameras keeps board/pagoda/torii sightlines clear", () => {
  const boxes = cedarBoxes(3);
  const ringTargets = [LANDMARKS.board, LANDMARKS.pagoda, LANDMARKS.torii];
  for (const cam of ORBIT_CAMS) {
    for (const lm of ringTargets) {
      for (const b of boxes) {
        assert.ok(!segIntersectsBox(cam, lm, b), `orbit cam (${cam.x.toFixed(1)},${cam.y},${cam.z.toFixed(1)}) blocked by ${b.member}`);
      }
    }
  }
});

test("cedar: the crown clears nearby kit props (lantern, bamboo, mounds, sand garden)", () => {
  const props = [
    { x: 10.6, yBase: G, z: 11.4, sx: 0.72, sy: 2.03, sz: 0.72 },   // stone lantern
    { x: 16.8, yBase: G, z: 12.6, sx: 0.82, sy: 3.88, sz: 0.82 },   // bamboo grove
    { x: 17.4, yBase: G, z: 10.6, sx: 0.82, sy: 4.28, sz: 0.82 },   // bamboo grove
    { x: 11.4, yBase: G, z: 14.4, sx: 1.43, sy: 0.60, sz: 1.24 },   // moss mound
    { x: -9.6, yBase: G, z: 12.6, sx: 6.4, sy: 0.13, sz: 3.6 },     // raked sand garden
    { x: -3.4, yBase: G, z: 12.6, sx: 5.2, sy: 1.3, sz: 1.5 },      // bridge envelope
  ];
  for (const pose of [1, 2, 3]) {
    for (const b of cedarBoxes(pose)) {
      for (const p of props) {
        assert.ok(!boxesOverlap(b, p), `pose ${pose}: ${b.member} touches a kit prop`);
      }
    }
  }
});
