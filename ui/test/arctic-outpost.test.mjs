// issue #254 (N1 of epic #248) — Sunlit Glacier Observatory diorama: draw-call
// budget, placement bounds, ground continuity, anchor wiring, rebuild safety,
// weather contract and source hygiene.
// Run: node ui/test/arctic-outpost.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  build, arcticDiorama, ARCTIC_ART, groundSlabs, SNOW_COLLAR,
} from "../src/decor/arctic.js";
import { CHIMNEY, PLAN, FLOES, PENGUINS } from "../src/decor/arctic-tables.js";
import { buildThemeDecor } from "../src/decor/index.js";
import { isWeatherSupported, resolveThemeWeather, effectiveWeather } from "../src/data.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(HERE, "../src/decor/arctic.js"), "utf8");
const TABLES_SRC = readFileSync(join(HERE, "../src/decor/arctic-tables.js"), "utf8");
const SIMPLE_SRC = readFileSync(join(HERE, "../src/decor/simple-themes.js"), "utf8");
const RENDERER_SRC = readFileSync(join(HERE, "../src/renderer.js"), "utf8");

// ---- Stub THREE (same discipline as christmas-market.test.mjs) -----------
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
class FakeMaterial {
  constructor(o) { Object.assign(this, o); this.color = fakeColor(o && o.color); }
  dispose() { this.disposed = true; }
}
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

// ---- Harness: mirrors renderer.js makeArcticAnchors / resetArcticAnchors --
function arcticSlots(n, extra) {
  return Object.assign(
    Array.from({ length: n }, () => ({ id: "", x: 0, y: 0, z: 0, ...(extra || {}) })),
    { n: 0 });
}
function makeArcticAnchors() {
  return {
    gen: 0,
    cableUpper: arcticSlots(1),
    cableLower: arcticSlots(1),
    pylons: arcticSlots(8, { baseY: 0, h: 0 }),
    dome: arcticSlots(1, { pivotY: 0, radius: 0 }),
    floes: arcticSlots(24, { r: 0 }),
    cabins: arcticSlots(16, { w: 0, d: 0, facing: 0, cableY: 0 }),
    chimneys: arcticSlots(16, { topY: 0 }),
    beacon: arcticSlots(1, { tipY: 0, phase: 0 }),
    wildlife: arcticSlots(24, { kind: "" }),
  };
}
function resetArcticAnchors(a) {
  for (const k in a) if (a[k] && a[k].n !== undefined) a[k].n = 0;
  a.gen++;
}

let dbCalls = [];
function makeCtx() {
  dbCalls = [];
  const decorGroup = new FakeGroup();
  const db = (x, baseY, z, sx, sy, sz, color, emissive = null, ei = 1) => {
    const mesh = {
      isMesh: true,
      position: { x, y: baseY + sy / 2, z },
      scale: { x: sx, y: sy, z: sz },
      color, emissive, ei,
      dispose() { this.disposed = true; },
    };
    decorGroup.add(mesh);
    dbCalls.push([x, baseY, z]);
    return mesh;
  };
  return {
    THREE: THREE_STUB,
    box: new FakeBoxGeometry(),
    dummy: new FakeObject3D(),
    decorGroup,
    decorMats: [],
    tmpColor: fakeColor(),
    arcticAnchors: makeArcticAnchors(),
    db,
  };
}
function buildDiorama() {
  const ctx = makeCtx();
  build(ctx);
  return { ctx, batches: ctx.decorGroup.children.slice(), anchors: ctx.arcticAnchors };
}

// ---- Draw-call budget ---------------------------------------------------
test("the diorama draws exactly four named instanced batches", () => {
  const { batches, ctx } = buildDiorama();
  assert.deepEqual(batches.map((b) => b.name),
    ["arctic-structure", "arctic-glow", "arctic-ice", "arctic-water"]);
  assert.ok(batches.every((b) => b.isInstancedMesh), "every batch must be instanced");
  assert.equal(dbCalls.length, 0, "the diorama must not fall back to per-box db() meshes");
  assert.equal(ctx.decorMats.length, 4, "each batch registers one material for decorFog");
});

test("instance census stays in the flagship band and is reported on arcticDiorama", () => {
  const { batches } = buildDiorama();
  const total = batches.reduce((n, b) => n + b.count, 0);
  assert.ok(total >= 1500 && total <= 6500, `instance total ${total} outside 1500..6500`);
  assert.equal(total, arcticDiorama.instances);
  const [structure, glow, ice, water] = batches.map((b) => b.count);
  assert.ok(structure > 1000, `expected the bulk to be structure, got ${structure}`);
  assert.ok(glow >= 40, `expected warm window/lamp glow, got ${glow}`);
  assert.ok(ice >= 60, `expected cove ice, floes, peaks and arches, got ${ice}`);
  assert.ok(water >= 30, `expected fjord water tiles, got ${water}`);
  assert.equal(arcticDiorama.built, true);
});

test("materials: glow is unlit, ice/water are glossy, structure is matte snow", () => {
  const { batches } = buildDiorama();
  const [structure, glow, ice, water] = batches;
  assert.equal(glow.material.toneMapped, false);
  assert.equal(glow.material.fog, false);
  assert.ok(structure.material.roughness >= 0.8, "structure reads as matte snow/timber");
  assert.ok(ice.material.roughness <= 0.2, "ice reads as glossy");
  assert.ok(water.material.roughness <= 0.25 && water.material.metalness >= 0.2,
    "water reads as cold glossy fjord");
});

// ---- Art contract -------------------------------------------------------
test("art contract is frozen and names every prop in the composition", () => {
  assert.ok(Object.isFrozen(ARCTIC_ART));
  assert.ok(Object.isFrozen(ARCTIC_ART.counts));
  assert.deepEqual(ARCTIC_ART.props, [
    "barrel", "campFlag", "conifer", "coniferFar", "crate", "crateStack", "dogSled",
    "drift", "gondola", "husky", "hut", "hutTall", "iceChunk", "lamp", "liftStation",
    "narwhal", "owl", "penguin", "penguinEmperor", "penguinEmperorChick", "personAmber",
    "personBlue", "personRed", "pylon", "radioMast", "runwayLight", "seal", "sealPup",
    "shed", "sign", "sled", "snowcat", "supplyDeck", "tentOrange", "tentTeal",
    "topStation", "trailFlag", "tripod", "windsock",
  ]);
  assert.equal(ARCTIC_ART.ground, 0, "diorama sits on the playfield surface");
  assert.deepEqual(ARCTIC_ART.board, { x: 10.5, z: 7.5 });
  assert.ok(ARCTIC_ART.cable.upper.y > ARCTIC_ART.cable.pylon.y
    && ARCTIC_ART.cable.pylon.y > ARCTIC_ART.cable.lower.y,
    "cableway descends from the ridge terminal to the village lift");
  assert.ok(ARCTIC_ART.observatory.pivotY > ARCTIC_ART.observatory.baseY,
    "dome pivot sits above the stone drum");
  assert.ok(ARCTIC_ART.observatory.radius >= 1.5);
  assert.ok(ARCTIC_ART.cove.rx > 0 && ARCTIC_ART.cove.rz > 0 && ARCTIC_ART.cove.waterY > 0);
});

test("every authored prop is actually placed", () => {
  const placed = new Set(Object.keys(ARCTIC_ART.counts));
  for (const prop of ARCTIC_ART.props) {
    assert.ok(placed.has(prop), `${prop} is authored but never placed`);
  }
  assert.equal(ARCTIC_ART.counts.hut, 3);
  assert.equal(ARCTIC_ART.counts.hutTall, 1);
  assert.equal(ARCTIC_ART.counts.shed, 3);
  assert.equal(ARCTIC_ART.counts.lamp, 9);
  assert.equal(ARCTIC_ART.counts.penguin, 9);
  assert.equal(ARCTIC_ART.counts.pylon, 1);
  assert.equal(ARCTIC_ART.counts.observatory, 1, "one observatory dome");
  assert.equal(ARCTIC_ART.counts.gondola, 2, "two gondolas on the wires");
  assert.equal(ARCTIC_ART.counts.radioMast, 1);
  assert.equal(ARCTIC_ART.counts.liftStation, 1);
  assert.equal(ARCTIC_ART.counts.topStation, 1);
  assert.equal(ARCTIC_ART.counts.arch, 3);
  assert.equal(ARCTIC_ART.counts.peak, 7);
  assert.ok(ARCTIC_ART.counts.conifer >= 14, "conifer grove fills the corners");
  assert.ok(ARCTIC_ART.counts.coniferFar >= 20, "far conifers back the skyline");
  assert.ok(ARCTIC_ART.counts.farPeak >= 12, "distant glacier range rings the plain");
  assert.ok(ARCTIC_ART.counts.drift >= 24, "mounds break up the far plain");
});

// ---- Placement bounds ---------------------------------------------------
test("nothing intrudes onto the playfield", () => {
  const { batches } = buildDiorama();
  for (const b of batches) {
    for (const m of b._instances) {
      if (!m) continue;
      const inside = Math.abs(m.p.x) <= 10.5 && Math.abs(m.p.z) <= 7.5;
      assert.ok(!inside, `instance in ${b.name} at (${m.p.x.toFixed(2)}, ${m.p.z.toFixed(2)}) sits on the board`);
    }
  }
});

test("ground slabs never overlap the board rectangle", () => {
  for (const s of groundSlabs()) {
    const half = s.size / 2;
    const clearX = Math.abs(s.x) - half > 10.5;
    const clearZ = Math.abs(s.z) - half > 7.5;
    assert.ok(clearX || clearZ, `slab at (${s.x}, ${s.z}) size ${s.size} covers the playfield`);
  }
});

test("ground plane is continuous out past the visible world", () => {
  const slabs = groundSlabs();
  const rects = slabs.map((s) => ({ x: s.x, z: s.z, w: s.size, d: s.size }))
    .concat(SNOW_COLLAR.map(([x, z, w, d]) => ({ x, z, w, d })));
  const covered = (x, z) => {
    for (const s of rects) {
      if (Math.abs(x - s.x) <= s.w / 2 && Math.abs(z - s.z) <= s.d / 2) return true;
    }
    return false;
  };
  const gaps = [];
  for (let x = -132; x <= 132; x += 6) {
    for (let z = -132; z <= 132; z += 6) {
      const r = Math.hypot(x, z);
      if (r > 128) continue;
      // Board + arena wall ring footprint: the arena owns this floor.
      if (Math.abs(x) <= 12.3 && Math.abs(z) <= 9.3) continue;
      if (!covered(x, z)) gaps.push([x, z]);
    }
  }
  assert.deepEqual(gaps, [], `${gaps.length} uncovered ground points: ${JSON.stringify(gaps.slice(0, 5))}`);
  // No far slab inside the visible disc boundary should stop short of r=128.
  let farthest = 0;
  for (const s of slabs) {
    farthest = Math.max(farthest, Math.hypot(Math.abs(s.x) + s.size / 2, Math.abs(s.z) + s.size / 2));
  }
  assert.ok(farthest >= 132, `snow plain reaches only r=${farthest.toFixed(1)}`);
});

// ---- Anchors ------------------------------------------------------------
test("anchors publish the hooks N2/N3 consume", () => {
  const { anchors } = buildDiorama();
  assert.equal(anchors.gen, 0, "build does not bump the generation");
  assert.equal(anchors.cableUpper.n, 1);
  assert.equal(anchors.cableLower.n, 1);
  assert.equal(anchors.pylons.n, 1);
  assert.equal(anchors.dome.n, 1);
  assert.equal(anchors.cabins.n, 2);
  assert.equal(anchors.beacon.n, 1);
  assert.equal(anchors.floes.n, FLOES.length);
  assert.equal(anchors.wildlife.n, PENGUINS.length);

  const up = anchors.cableUpper[0];
  assert.equal(up.x, ARCTIC_ART.cable.upper.x);
  assert.equal(up.z, ARCTIC_ART.cable.upper.z);
  const low = anchors.cableLower[0];
  assert.equal(low.x, ARCTIC_ART.cable.lower.x);
  assert.equal(low.z, ARCTIC_ART.cable.lower.z);
  const py = anchors.pylons[0];
  assert.ok(py.h > 0 && Math.abs(py.baseY + py.h - py.y) < 1e-9, "pylon anchor carries its mast height");

  const dome = anchors.dome[0];
  assert.equal(dome.x, ARCTIC_ART.observatory.x);
  assert.equal(dome.z, ARCTIC_ART.observatory.z);
  assert.equal(dome.pivotY, ARCTIC_ART.observatory.pivotY);
  assert.equal(dome.radius, ARCTIC_ART.observatory.radius);

  for (let i = 0; i < anchors.floes.n; i++) {
    const f = anchors.floes[i];
    assert.ok(Number.isFinite(f.r) && f.r > 0.2, "floe anchor carries a radius");
  }
  for (let i = 0; i < anchors.cabins.n; i++) {
    const c = anchors.cabins[i];
    assert.ok(c.w > 0 && c.d > 0, "cabin anchor carries body extents");
    assert.ok(c.cableY > c.y, "cabin hangs below the wire");
    assert.ok(Number.isFinite(c.facing), "cabin anchor carries yaw degrees");
  }
  const mast = PLAN.find(([n]) => n === "radioMast");
  assert.ok(anchors.beacon[0].x === mast[1] && anchors.beacon[0].z === mast[2],
    "beacon sits on the radio mast");
  assert.ok(anchors.beacon[0].tipY > 6, "beacon anchor is at the mast tip");
});

test("chimney anchors are published, one per smoking hut", () => {
  const { anchors } = buildDiorama();
  const smoking = PLAN.filter(([n]) => CHIMNEY[n]).length;
  assert.ok(smoking >= 4, "village has lit hearths");
  assert.equal(anchors.chimneys.n, smoking);
  for (let i = 0; i < anchors.chimneys.n; i++) {
    const c = anchors.chimneys[i];
    assert.ok(c.topY > 0 && Number.isFinite(c.x) && Number.isFinite(c.z));
  }
});

test("wildlife anchors place penguins on the fjord shelf", () => {
  const { anchors } = buildDiorama();
  const kinds = anchors.wildlife.slice(0, anchors.wildlife.n).map((w) => w.kind);
  assert.ok(kinds.every((k) => k === "penguin" || k === "penguin-chick"), "only penguin casts");
  assert.ok(kinds.includes("penguin") && kinds.includes("penguin-chick"));
  for (let i = 0; i < anchors.wildlife.n; i++) {
    const w = anchors.wildlife[i];
    const d = Math.hypot(w.x - ARCTIC_ART.cove.x, w.z - ARCTIC_ART.cove.z);
    assert.ok(d <= 9.5, `penguin anchor at ${d.toFixed(1)}u from the cove is lost`);
  }
});

// ---- Rebuild safety -----------------------------------------------------
test("anchor pools reset cleanly and rebuilds do not overflow", () => {
  const ctx1 = makeCtx();
  build(ctx1);
  const firstCounts = ctx1.arcticAnchors.floes.n;
  const firstMeshes = arcticDiorama.meshes.slice();
  assert.equal(firstMeshes.length, 4);

  resetArcticAnchors(ctx1.arcticAnchors);
  assert.equal(ctx1.arcticAnchors.gen, 1);
  for (const k in ctx1.arcticAnchors) {
    if (ctx1.arcticAnchors[k] && ctx1.arcticAnchors[k].n !== undefined) {
      assert.equal(ctx1.arcticAnchors[k].n, 0, `${k} pool not reset`);
    }
  }
  // Rebuilding on the same pools must refill exactly, not append.
  build(ctx1);
  assert.equal(ctx1.arcticAnchors.floes.n, firstCounts);
  assert.equal(ctx1.arcticAnchors.wildlife.n, PENGUINS.length);
  assert.ok(firstMeshes.every((m) => m.disposed), "previous batches are disposed on rebuild");
  assert.equal(arcticDiorama.meshes.length, 4);
  assert.equal(arcticDiorama.instances,
    arcticDiorama.meshes.reduce((n, m) => n + m.count, 0));
});

test("registered as the ARCTIC theme builder, stub removed", () => {
  const ctx = makeCtx();
  buildThemeDecor("ARCTIC", ctx);
  assert.deepEqual(ctx.decorGroup.children.map((b) => b.name),
    ["arctic-structure", "arctic-glow", "arctic-ice", "arctic-water"]);
  assert.ok(!SIMPLE_SRC.includes("buildArctic"), "old simple-theme stub is gone");
  assert.ok(!/ARCTIC\s*:/.test(SIMPLE_SRC.replace(/\/\/.*$/gm, "")),
    "simple-themes no longer registers ARCTIC");
});

// ---- Weather & atmosphere contract --------------------------------------
test("the daylight roster is the six supported weathers, each with an override", () => {
  const expected = ["CLEAR", "SNOW", "SNOWSTORM", "FOG", "AURORA", "METEORS"];
  assert.deepEqual(effectiveWeather("ARCTIC", "CLEAR").themeId ?? "ARCTIC", "ARCTIC");
  for (const w of expected) {
    assert.equal(isWeatherSupported("ARCTIC", w), true, `${w} should be supported`);
    const eff = effectiveWeather("ARCTIC", w);
    assert.ok(eff && eff.fogColor && typeof eff.fogColor === "string", `${w} misses fogColor`);
  }
  for (const w of ["EERIE", "LAVARAIN", "STORM", "RAIN", "ASHFALL"]) {
    assert.equal(isWeatherSupported("ARCTIC", w), false, `${w} is not in the daylight roster`);
  }
  assert.equal(resolveThemeWeather("ARCTIC", "RAIN"), "SNOW", "unsupported weather falls back to hint");
});

test("AURORA/METEORS slide the diorama into polar night; CLEAR stays sunlit", () => {
  const clear = effectiveWeather("ARCTIC", "CLEAR");
  const aurora = effectiveWeather("ARCTIC", "AURORA");
  const meteors = effectiveWeather("ARCTIC", "METEORS");
  assert.ok(clear.fogColor && aurora.fogColor && meteors.fogColor);
  assert.notEqual(clear.fogColor, aurora.fogColor);
  assert.equal(aurora.auroraLight, false, "aurora override owns its own split light");
  assert.ok(meteors.dark === true, "meteors runs as a dark-sky weather");
  assert.ok(aurora.decorFog === true && clear.decorFog !== true,
    "polar-night fog reaches decor materials, daylight does not");
});

// ---- Source hygiene -----------------------------------------------------
test("arctic module is pure scenery: no DOM, no per-box fallback", () => {
  assert.ok(!/\bdb\s*\(/.test(SRC), "arctic.js must not call db()");
  assert.ok(!/\b(document|window|requestAnimationFrame|localStorage)\b/.test(SRC),
    "arctic.js must stay DOM-free");
  const imports = [...SRC.matchAll(/^\s*import\b[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]);
  assert.deepEqual(imports,
    ["./arctic-tables.js", "./arctic-expedition-tables.js", "./arctic-expedition.js"],
    "arctic.js imports its data and expedition modules only");
  assert.ok(!/^\s*import\b/m.test(TABLES_SRC), "arctic-tables.js is a pure leaf");
});

test("renderer wires the arctic anchor pools into buildThemeDecor and resets them", () => {
  assert.ok(RENDERER_SRC.includes("makeArcticAnchors()"));
  assert.ok(RENDERER_SRC.includes("resetArcticAnchors"));
  assert.ok(RENDERER_SRC.includes("arcticAnchors: arenaArcticAnchors"));
  assert.ok(RENDERER_SRC.includes("arenaArcticAnchors"), "arena pool allocated");
});
