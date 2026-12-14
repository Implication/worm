// Arena decor tests for the VOLCANO theme: the three concentric spatial
// rings (inner caldera ring / mid structures ring / far horizon ring), the
// spawn-clearing invariant, anchor contract conformance, and determinism.
// Pure-module tests: no DOM, no real WebGL — three.js is stubbed at the
// class level exactly like postfx-tuner.test.mjs and the rig unit tests.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build as buildVolcano } from "../src/decor/volcano.js";
import { build as buildGarden } from "../src/decor/garden.js";
import { build as buildCyber } from "../src/decor/cyber.js";
import { COLS, ROWS } from "../src/data.js";
import * as volcanoSeasons from "../src/volcano-seasons.js";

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
// Harness — mirrors renderer.js's real buildDecor ctx shape.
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
    // worm#185: production decor/index.js injects the seasonal still registry
    // into ctx (decor modules stay import-free); mirror that ctx contract here.
    volcanoSeasons,
  };
}

import { makeVolcanoAnchors as makeAnchors } from '../src/volcano-kit.js';

// Garden's decor writes its own pool vocabulary directly (no add() method),
// with preallocated record defaults — mirror renderer.js makeGardenAnchors().
function makeGardenAnchors() {
  const slots = (n, extra) => Object.assign(
    Array.from({ length: n }, () => ({ x: 0, z: 0, gy: 0, ...(extra || {}) })),
    { n: 0 });
  return {
    waters: slots(512),
    bridges: slots(64, { axis: 0, taper: 1 }),
    lanterns: slots(128, { fx: 0, fy: 0, fz: 0, capY: 0, phase: 0 }),
    torii: slots(128, { axis: 0, span: 1, beamY: 0, phase: 0 }),
    bamboos: slots(128, { h: 1, stalks: 2, phase: 0, ox: [0, 0, 0, 0], oz: [0, 0, 0, 0] }),
    trees: slots(256, { h: 1, kind: 0 }),
    pagodas: slots(16, { fw: 1, fh: 1, h: 1, taper: 1 }),
  };
}

function buildWithAnchors() {
  const ctx = makeCtx();
  const anchors = makeAnchors();
  ctx.volcanoAnchors = anchors;
  buildVolcano(ctx);
  return { ctx, anchors };
}

const CAPS = {
  vents: 128, magma: 1024, waters: 512, lanterns: 256, palms: 128, flora: 192,
  caps: 1024, blocks: 4096, windows: 1024, paths: 64, lanes: 32,
};

// Everything drawn ABOVE the playfield surface must stay clear of the spawn
// clearing: the tile field (|x| <= 10.5, |z| <= 7.5), the border walls
// (±11.5 / ±8.5 centers, ~0.5 thick → outer faces ±11.75 / ±8.75), plus a
// small clearance margin. Structures at or below y = 0.2 (ocean bands, beach
// strips, tide pools, steps) are ground-level dressing read over by the
// camera — exempt.
const CLEAR_X = 12.0;
const CLEAR_Z = 9.0;

function overlapsClearing(x, z, hx, hz) {
  return Math.abs(x) - hx < CLEAR_X && Math.abs(x) + hx > -CLEAR_X
    && Math.abs(z) - hz < CLEAR_Z && Math.abs(z) + hz > -CLEAR_Z;
}

test("volcano arena: builds into decorGroup with meshes + instanced batches", () => {
  const { ctx } = buildWithAnchors();
  assert.ok(ctx.decorGroup.children.length < 40, "static batches stay within draw budget");
  const instanced = ctx.decorGroup.children.filter((c) => c.isInstancedMesh);
  assert.ok(instanced.reduce((sum, m) => sum + m.count, 0) > 500);
  assert.ok(instanced.length >= 4, `expected >=4 instanced batches (hex/cone/planks/stones/foam), got ${instanced.length}`);
  for (const m of instanced) {
    assert.ok(m.count > 0);
    assert.ok(m.instanceMatrix, "instance matrix present");
  }
  assert.ok(ctx.decorMats.length >= 4, "batch materials registered for disposal");
});

test("volcano arena: spawn clearing is clear above ground level", () => {
  const { ctx } = buildWithAnchors();
  let offending = 0;
  for (const c of ctx.decorGroup.children) {
    if (c.isInstancedMesh) {
      // Terrain-only batches: sweep every instance XY footprint.
      for (const m of c._instances) {
        if (!m || m.position.y + m.scale.y / 2 <= 0.2) continue;
        if (overlapsClearing(m.position.x, m.position.z, m.scale.x / 2, m.scale.z / 2)) offending++;
      }
      continue;
    }
    const top = c.position.y + c.scale.y / 2;
    if (top <= 0.2) continue; // ground-level dressing exempt
    if (overlapsClearing(c.position.x, c.position.z, c.scale.x / 2, c.scale.z / 2)) offending++;
  }
  assert.equal(offending, 0, `${offending} mesh/instance intrudes into the spawn clearing above ground level`);
});

test("volcano arena: every anchor respects pool capacity and field bounds", () => {
  const { anchors } = buildWithAnchors();
  for (const [name, cap] of Object.entries(CAPS)) {
    const p = anchors[name];
    assert.ok(p.n <= cap, `pool ${name}: ${p.n} exceeds capacity ${cap}`);
    for (let i = 0; i < p.n; i++) {
      const a = p[i];
      assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z), `pool ${name}[${i}] has non-finite position`);
      // paths/lanes are flat navigation guides: sy is 0 by design and a
      // straight route may have zero extent on one axis, but must have some.
      if (name === "paths" || name === "lanes") {
        assert.ok(a.sy >= 0 && (a.sx > 0 || a.sz > 0), `pool ${name}[${i}] guide route has no extent`);
      } else {
        assert.ok(a.sx > 0 && a.sy > 0 && a.sz > 0, `pool ${name}[${i}] has non-positive scale`);
      }
      assert.ok(Number.isFinite(a.phase), `pool ${name}[${i}] missing stable phase`);
      // Anchors above ground level must not sit inside the clearing.
      const halfTop = a.y + (a.sy || 0) / 2;
      if (halfTop <= 0.2) continue;
      assert.ok(!overlapsClearing(a.x, a.z, (a.sx || 0) / 2, (a.sz || 0) / 2),
        `pool ${name}[${i}] at (${a.x.toFixed(2)},${a.z.toFixed(2)}) intrudes into the spawn clearing`);
    }
  }
});

test("volcano arena: all three concentric rings are populated", () => {
  const { ctx, anchors } = buildWithAnchors();
  // Inner caldera ring: trench magma ring + crater + springs within ~20u.
  let innerMagma = 0;
  for (let i = 0; i < anchors.magma.n; i++) {
    const a = anchors.magma[i];
    if (Math.hypot(a.x, a.z) <= 20) innerMagma++;
  }
  assert.ok(innerMagma >= 20, `inner caldera ring: expected >=20 nearby magma veins, got ${innerMagma}`);
  let crater = 0;
  for (let i = 0; i < anchors.vents.n; i++) if (anchors.vents[i].kind === "crater") crater++;
  assert.ok(crater >= 2, `expected a recessed crater vent (>=2), got ${crater}`);

  // Mid structures ring: landmarks between ~14u and ~34u from center.
  let midLandmarks = 0;
  for (let i = 0; i < anchors.lanterns.n; i++) {
    const r = Math.hypot(anchors.lanterns[i].x, anchors.lanterns[i].z);
    if (r > 14 && r < 34) midLandmarks++;
  }
  assert.ok(midLandmarks >= 8, `mid ring: expected >=8 landmark lanterns, got ${midLandmarks}`);
  const beacon = anchors.lanterns.slice(0, anchors.lanterns.n).some((a) => a.kind === "beacon");
  assert.ok(beacon, "mid ring: lighthouse beacon anchor present");
  const huts = anchors.blocks.slice(0, anchors.blocks.n).filter((b) => Math.hypot(b.x, b.z) > 16).length;
  assert.ok(huts >= 20, `mid ring: expected stilt-village blocks beyond the board, got ${huts}`);
  let palmsMid = 0;
  for (let i = 0; i < anchors.palms.n; i++) if (Math.hypot(anchors.palms[i].x, anchors.palms[i].z) > 13) palmsMid++;
  assert.ok(palmsMid >= 8, `mid ring: expected palms outside the board ring, got ${palmsMid}`);

  // Far horizon ring: stacks/islets/lanterns beyond 30u.
  let farLanterns = 0;
  for (let i = 0; i < anchors.lanterns.n; i++) if (Math.hypot(anchors.lanterns[i].x, anchors.lanterns[i].z) > 30) farLanterns++;
  assert.ok(farLanterns >= 3, `far ring: expected >=3 distant lantern silhouettes, got ${farLanterns}`);
  let farMagma = 0;
  for (let i = 0; i < anchors.magma.n; i++) if (Math.hypot(anchors.magma[i].x, anchors.magma[i].z) > 50) farMagma++;
  assert.ok(farMagma >= 1, "far ring: smoking islet crater glow present");
  const hexBatch = ctx.decorGroup.children.find(
    (c) => c.isInstancedMesh && c.geometry.type === "CylinderGeometry" && c.geometry.parameters.radialSegments === 6);
  assert.ok(hexBatch, "far ring: hex basalt-column batch present");
  let farHexes = 0;
  for (const m of hexBatch._instances) {
    if (!m || m.position.y + m.scale.y / 2 <= 0.2) continue;
    if (Math.hypot(m.position.x, m.position.z) > 30) farHexes++;
  }
  assert.ok(farHexes >= 15, `far ring: expected >=15 distant stacks/islets, got ${farHexes}`);
});

test("volcano arena: anchor kinds are valid vocabulary", () => {
  const { anchors } = buildWithAnchors();
  const ventKinds = new Set(["crater", "chimney", "geyser", "steam"]);
  for (let i = 0; i < anchors.vents.n; i++) {
    assert.ok(ventKinds.has(anchors.vents[i].kind), `unknown vent kind "${anchors.vents[i].kind}"`);
  }
  const waterKinds = new Set(["spring", "sea"]);
  for (let i = 0; i < anchors.waters.n; i++) {
    assert.ok(waterKinds.has(anchors.waters[i].kind), `unknown water kind "${anchors.waters[i].kind}"`);
  }
  // Every record carries a numeric color.
  for (const name of Object.keys(CAPS)) {
    const p = anchors[name];
    for (let i = 0; i < p.n; i++) {
      assert.equal(typeof p[i].color, "number", `pool ${name}[${i}] color must be numeric hex`);
    }
  }
});

test("volcano arena: build is deterministic (same input -> same output)", () => {
  const snap = (ctx, anchors) => {
    const meshes = ctx.decorGroup.children.map((c) => {
      if (c.isInstancedMesh) {
        return `I:${c.count}:${JSON.stringify(c._instances)}:${JSON.stringify(c._colors)}`;
      }
      return `M:${c.position.x},${c.position.y},${c.position.z}:${c.scale.x},${c.scale.y},${c.scale.z}`;
    });
    const ancs = Object.keys(CAPS).map((k) => {
      const p = anchors[k];
      return `${k}:${p.n}:` + Array.from({ length: p.n }, (_, i) => {
        const a = p[i];
        return [a.x, a.y, a.z, a.sx, a.sy, a.sz, a.kind, a.color, a.yaw, a.phase].join(",");
      }).join("|");
    });
    return meshes.join(";") + "##" + ancs.join("##");
  };
  const r1 = buildWithAnchors();
  const r2 = buildWithAnchors();
  assert.equal(snap(r1.ctx, r1.anchors), snap(r2.ctx, r2.anchors), "volcano decor build is not deterministic");
});

test("volcano arena: rebuilds do not stack anchors (counts stable)", () => {
  const ctx = makeCtx();
  const anchors = makeAnchors();
  ctx.volcanoAnchors = anchors;
  buildVolcano(ctx);
  const first = Object.fromEntries(Object.keys(CAPS).map((k) => [k, anchors[k].n]));
  anchors.reset();
  buildVolcano(ctx);
  for (const [k, n] of Object.entries(first)) {
    assert.equal(anchors[k].n, n, `pool ${k} stacked anchors across rebuilds (${n} -> ${anchors[k].n})`);
  }
});

test("volcano arena: no Math.random — fully deterministic sources", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/decor/volcano.js", import.meta.url)), "utf8");
  assert.ok(!/Math\.random/.test(src), "decor must use hashed noise, not Math.random");
});

test("volcano arena: theme isolation — garden/cyber builds unaffected", () => {
  const g = makeCtx();
  g.gardenAnchors = makeGardenAnchors();
  buildGarden(g);
  assert.ok(g.decorGroup.children.length > 80, `garden build produced ${g.decorGroup.children.length} children`);
  const c = makeCtx();
  buildCyber(c);
  assert.ok(c.decorGroup.children.length > 80, `cyber build produced ${c.decorGroup.children.length} children`);
});

test("volcano arena: source hygiene — single build export, no renderer imports", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/decor/volcano.js", import.meta.url)), "utf8");
  assert.ok(!/^\s*import\s/m.test(src), "decor modules must not import (renderer injects THREE)");
  const exports = src.match(/export\s+(function|const|class)\s+(\w+)/g) || [];
  assert.deepEqual(exports, ["export function build"], "volcano.js must export exactly one named build()");
  assert.ok(/volcanoAnchors/.test(src), "must code against the ctx.volcanoAnchors contract");
});
test("spring surfaces clear the terrace and motion phases are staggered", () => {
  const {anchors:a} = buildWithAnchors();
  const waters = a.waters.slice(0,a.waters.n);
  assert.ok(waters.some(b=>b.kind === 'spring'));
  for (const b of waters) if (b.kind === 'spring') assert.ok(b.y > 0.62);
  for (const pool of [a.paths,a.lanes,a.waters]) assert.ok(new Set(pool.slice(0,pool.n).map(b=>b.phase)).size > 3);
});
