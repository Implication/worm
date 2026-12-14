// issue #250 (M1 of epic #247) — Alpine Christmas market village: art
// contract, draw-call budget, placement bounds, anchor wiring, rebuild safety
// and source hygiene.
//
// The village draws three instanced batches (structure / glow / ice) and
// exports `christmasMarket` + `XMAS_ART` — the stable seam M2 (#251 rig) and
// M3 (#252 sandbox kit) build into.
// Run: node ui/test/christmas-market.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { build, christmasMarket, XMAS_ART } from "../src/decor/christmas.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(HERE, "../src/decor/christmas.js"), "utf8");

// ---- Stub THREE (same discipline as garden-cedar.test.mjs) ---------------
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

// ---- Harness -----------------------------------------------------------
// Mirrors renderer.js's real buildDecor ctx shape, including the
// preallocated christmasAnchors slot pools.
function xmasSlots(n, extra) {
  return Object.assign(
    Array.from({ length: n }, () => ({ x: 0, z: 0, gy: 0, ...(extra || {}) })),
    { n: 0 });
}
function makeChristmasAnchors() {
  return {
    ponds: xmasSlots(4, { w: 0, d: 0 }),
    tracks: xmasSlots(4, { axis: 0, from: 0, to: 0 }),
    firs: xmasSlots(4, { h: 0, crownY: 0, star: 0 }),
    lanterns: xmasSlots(32, { capY: 0, flameY: 0, phase: 0 }),
    stalls: xmasSlots(8, { facing: 0, awningY: 0, phase: 0 }),
    chalets: xmasSlots(8, { doorZ: 0, roofY: 0, chimneyX: 0, chimneyY: 0 }),
    snowmen: xmasSlots(4, { h: 0, headY: 0 }),
  };
}

let dbCalls = [];
function makeCtx() {
  const decorGroup = new FakeGroup();
  return {
    THREE: THREE_STUB,
    box: new FakeBoxGeometry(),
    dummy: new FakeObject3D(),
    decorGroup,
    decorMats: [],
    tmpColor: fakeColor(),
    christmasAnchors: makeChristmasAnchors(),
    db: (...args) => { dbCalls.push(args); },
  };
}

function buildVillage() {
  const ctx = makeCtx();
  build(ctx);
  return { ctx, batches: ctx.decorGroup.children.slice(), anchors: ctx.christmasAnchors };
}

// ---- Draw-call budget ---------------------------------------------------
test("the village draws exactly three named instanced batches", () => {
  const { batches, ctx } = buildVillage();
  assert.deepEqual(batches.map((b) => b.name), ["xmas-structure", "xmas-glow", "xmas-ice"]);
  assert.ok(batches.every((b) => b.isInstancedMesh), "every batch must be instanced");
  assert.equal(dbCalls.length, 0, "village must not fall back to per-box db() meshes");
  assert.equal(ctx.decorMats.length, 3, "each batch registers one material for decorFog");
});

test("instance count stays in the flagship band", () => {
  const { batches } = buildVillage();
  const total = batches.reduce((n, b) => n + b.count, 0);
  assert.ok(total >= 450 && total <= 900, `instance total ${total} outside 450..900`);
  assert.equal(total, christmasMarket.instances);
  const [structure, glow, ice] = batches.map((b) => b.count);
  assert.ok(glow >= 12, `expected lit windows/lanterns/sign, got ${glow}`);
  assert.ok(ice >= 2, `expected pond ice + shine, got ${ice}`);
});

test("glow batch is unlit and tone-mapping-immune, ice batch is glossy", () => {
  const { batches } = buildVillage();
  const [structure, glow, ice] = batches;
  assert.equal(glow.material.toneMapped, false);
  assert.equal(glow.material.fog, false);
  assert.ok(structure.material.roughness >= 0.8, "structure reads as matte snow/timber");
  assert.ok(ice.material.roughness <= 0.2, "ice reads as glossy");
});

// ---- Art contract -----------------------------------------------------
test("art contract is frozen and names every prop in the composition", () => {
  assert.ok(Object.isFrozen(XMAS_ART));
  assert.deepEqual(XMAS_ART.props, [
    "bench", "chalet", "drift", "fir", "firFar", "giftGold", "giftGreen",
    "giftRed", "lantern", "sleeper", "snowman", "stall", "station",
  ]);
  assert.equal(XMAS_ART.ground, 0, "village sits on the playfield surface");
  assert.equal(XMAS_ART.pond.x, -4.6);
  assert.equal(XMAS_ART.pond.z, 12.8);
  assert.equal(XMAS_ART.track.v.x, 16.6);
  assert.equal(XMAS_ART.track.h.z, 9.6);
});

test("every authored prop is actually placed", () => {
  const placed = new Set(Object.keys(XMAS_ART.counts));
  for (const prop of XMAS_ART.props) {
    if (prop === "drift") continue;   // reserved kit prop, unused in M1
    assert.ok(placed.has(prop), `${prop} is authored but never placed`);
  }
  assert.equal(XMAS_ART.counts.chalet, 4);
  assert.equal(XMAS_ART.counts.stall, 3);
  assert.equal(XMAS_ART.counts.lantern, 6);
  assert.equal(XMAS_ART.counts.snowman, 1);
  assert.equal(XMAS_ART.counts.station, 1);
});

// ---- Placement bounds -------------------------------------------------
test("nothing intrudes onto the playfield", () => {
  const { batches } = buildVillage();
  for (const b of batches) {
    for (const m of b._instances) {
      if (!m) continue;
      const inside = Math.abs(m.p.x) <= 10.5 && Math.abs(m.p.z) <= 7.5;
      assert.ok(!inside, `instance at (${m.p.x.toFixed(2)}, ${m.p.z.toFixed(2)}) sits on the board`);
    }
  }
});

test("everything stays inside the snow apron reach", () => {
  const { batches } = buildVillage();
  const reach = XMAS_ART.reach + 3.2;   // slab half-width slack
  for (const b of batches) {
    for (const m of b._instances) {
      if (!m) continue;
      const r = Math.hypot(m.p.x, m.p.z);
      assert.ok(r <= reach, `instance at r=${r.toFixed(1)} escapes the apron (reach ${reach})`);
    }
  }
});

// ---- Anchors ----------------------------------------------------------
test("anchors publish stable hooks for M2 and M3", () => {
  const { anchors } = buildVillage();
  assert.equal(anchors.ponds.n, 1);
  assert.equal(anchors.tracks.n, 2);
  assert.equal(anchors.firs.n, 1);
  assert.equal(anchors.lanterns.n, 6);
  assert.equal(anchors.stalls.n, 3);
  assert.equal(anchors.chalets.n, 4);
  assert.equal(anchors.snowmen.n, 1);

  const pond = anchors.ponds[0];
  assert.equal(pond.x, XMAS_ART.pond.x);
  assert.equal(pond.z, XMAS_ART.pond.z);
  assert.ok(pond.w > 0 && pond.d > 0, "pond anchor carries ice extents");

  const [vert, horiz] = anchors.tracks;
  assert.equal(vert.axis, 1, "the long run follows z");
  assert.equal(horiz.axis, 0, "the cross run follows x");
  assert.equal(vert.x, XMAS_ART.track.v.x);
  assert.equal(horiz.z, XMAS_ART.track.h.z);
  assert.ok(vert.to > vert.from && horiz.x1 === undefined);
});

test("chalet anchors expose chimney bearings for the M2 smoke rig", () => {
  const { anchors } = buildVillage();
  for (let i = 0; i < anchors.chalets.n; i++) {
    const c = anchors.chalets[i];
    assert.ok(c.chimneyY > c.roofY, "chimney top clears the roofline");
    assert.notEqual(c.chimneyX, c.x, "chimney is offset from the chalet centre");
    assert.ok(c.doorZ > c.z, "door faces south, into the square");
  }
});

// ---- Rebuild safety ---------------------------------------------------
test("rebuilding disposes the previous village instead of stacking it", () => {
  const first = buildVillage();
  const prevMeshes = christmasMarket.meshes.slice();
  const second = buildVillage();
  assert.ok(prevMeshes.every((m) => m.disposed), "previous batches must be disposed");
  assert.equal(second.batches.length, 3, "exactly three batches after a rebuild");
  assert.equal(second.batches.reduce((n, b) => n + b.count, 0), christmasMarket.instances,
    "reported instance count matches what the second build actually drew");
});

test("anchor pools are reset by the caller and refilled to the same counts", () => {
  const a = buildVillage().anchors;
  const before = Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.n]));
  for (const list of Object.values(a)) list.n = 0;
  build({ ...makeCtx(), christmasAnchors: a });
  const after = Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.n]));
  assert.deepEqual(after, before);
});

// ---- Determinism ------------------------------------------------------
test("the composition is deterministic across builds", () => {
  const a = buildVillage().batches;
  const b = buildVillage().batches;
  for (let i = 0; i < a.length; i++) {
    assert.equal(a[i].count, b[i].count);
    for (let j = 0; j < a[i].count; j++) {
      assert.deepEqual(a[i]._instances[j], b[i]._instances[j]);
      assert.deepEqual(a[i]._colors[j], b[i]._colors[j]);
    }
  }
});

// ---- Source hygiene ---------------------------------------------------
test("source is honest: no randomness, no obfuscation, no deferred work", () => {
  assert.ok(!/Math\.random/.test(SRC), "composition must be authored, not rolled per load");
  assert.ok(!/chr\(|atob\(|base64|unescape\(/.test(SRC), "no obfuscated literals");
  assert.ok(!/TODO|FIXME|XXX/.test(SRC), "no deferred work left in the module");
});

test("weather contract is present on the CHRISTMAS theme", () => {
  const data = readFileSync(join(HERE, "../src/data.js"), "utf8");
  const block = data.slice(data.indexOf("CHRISTMAS: {"), data.indexOf("HALLOWEEN: {"));
  assert.match(block, /weatherSupport: \[[^\]]*"SNOW"[^\]]*"SNOWSTORM"[^\]]*"AURORA"[^\]]*\]/);
  assert.match(block, /weatherOverrides: \{/);
  for (const w of ["SNOW", "SNOWSTORM", "CLEAR", "FOG", "WETFOG", "AURORA"]) {
    assert.ok(block.includes(w + ":"), `missing weather override for ${w}`);
  }
  const roster = (block.match(/weatherSupport: \[([^\]]*)\]/) || [])[1] || "";
  for (const w of ["EERIE", "LAVARAIN", "EMBERFALL", "ASHFALL", "HURRICANE"]) {
    assert.ok(!roster.includes(w), `${w} must stay out of the village weather roster`);
  }
});
