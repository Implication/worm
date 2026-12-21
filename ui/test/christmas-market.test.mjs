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

import { build, christmasMarket, XMAS_ART, PROPS, RENDER_PROPS, groundCoverageGaps, trainCorridorViolations, doorFrontageViolations, allPlacements, buildingFootprints, doorFrontage, obbOverlap, TRAIN } from "../src/decor/christmas.js";
import { buildThemeDecor } from "../src/decor/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(HERE, "../src/decor/christmas.js"), "utf8");

// ---- Stub THREE (same discipline as garden-cedar.test.mjs) ---------------
function fakeColor(initial) {
  const c = { r: 1, g: 1, b: 1, hex: initial };
  c.setRGB = (r, g, b) => {
    c.r = r; c.g = g; c.b = b;
    c.hex = (Math.round(r * 255) << 16) | (Math.round(g * 255) << 8) | Math.round(b * 255);
    return c;
  };
  c.set = (v) => {
    if (v && typeof v === "object" && "r" in v) {
      c.r = v.r; c.g = v.g; c.b = v.b;
      c.hex = (Math.round(c.r * 255) << 16) | (Math.round(c.g * 255) << 8) | Math.round(c.b * 255);
      return c;
    }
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
class FakeSphereGeometry {
  constructor() { this.isSphereGeometry = true; }
  dispose() { this.disposed = true; }
}
class FakeBufferAttribute {
  constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.count = array.length / itemSize; this.needsUpdate = false; }
  setUsage(usage) { this.usage = usage; }
}
class FakeBufferGeometry {
  constructor() { this.attributes = {}; this.drawRange = { start: 0, count: Infinity }; }
  setAttribute(name, attribute) { this.attributes[name] = attribute; }
  setDrawRange(start, count) { this.drawRange = { start, count }; }
  dispose() { this.disposed = true; }
}
class FakeObject3D {
  constructor() {
    this.position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; }, setScalar(v) { this.x = v; this.y = v; this.z = v; } };
    this.rotation = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
    this.scale = { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; }, setScalar(v) { this.x = v; this.y = v; this.z = v; } };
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
    this.children = [];
  }
  add(child) { this.children.push(child); child.parent = this; }
  remove(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parent = null;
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
  add(c) { this.children.push(c); c.parent = this; }
  remove(c) {
    const index = this.children.indexOf(c);
    if (index >= 0) this.children.splice(index, 1);
    c.parent = null;
  }
  clear() { this.children.length = 0; }
}
class FakePoints extends FakeInstancedMesh {
  constructor(geometry, material) {
    super(geometry, material, 0);
    this.isPoints = true;
  }
}
const THREE_STUB = {
  Color: fakeColor,
  MeshStandardMaterial: FakeMaterial,
  MeshBasicMaterial: FakeMaterial,
  ShaderMaterial: FakeMaterial,
  InstancedMesh: FakeInstancedMesh,
  Points: FakePoints,
  BoxGeometry: FakeBoxGeometry,
  SphereGeometry: FakeSphereGeometry,
  BufferGeometry: FakeBufferGeometry,
  BufferAttribute: FakeBufferAttribute,
  AdditiveBlending: 2,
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
    firs: xmasSlots(4, { h: 0, crownY: 0, star: 0, starY: 0, lights: 0 }),
    lanterns: xmasSlots(32, { capY: 0, flameY: 0, phase: 0 }),
    stalls: xmasSlots(8, { facing: 0, awningY: 0, phase: 0 }),
    chalets: xmasSlots(8, { doorZ: 0, roofY: 0, chimneyX: 0, chimneyY: 0 }),
    snowmen: xmasSlots(4, { h: 0, headY: 0 }),
    station: xmasSlots(2, {
      deckY: 0, canopyY: 0, signX: 0, signY: 0, signZ: 0, berthX: 0, berthZ: 0, facing: 0,
    }),
  };
}

// Mirrors the renderer's db(): returns a real mesh object (cyber.build reads
// the return value) and records the call so the "no per-box fallback" test
// can prove the village never used it.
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
    christmasAnchors: makeChristmasAnchors(),
    db,
  };
}

function buildVillage() {
  const ctx = makeCtx();
  build(ctx);
  return { ctx, batches: ctx.decorGroup.children.slice(), anchors: ctx.christmasAnchors };
}

// ---- Draw-call budget ---------------------------------------------------
test("the village draws exactly four named instanced batches", () => {
  const { batches, ctx } = buildVillage();
  assert.deepEqual(batches.map((b) => b.name),
    ["xmas-structure", "xmas-glow", "xmas-ice", "xmas-fairy"]);
  assert.ok(batches.every((b) => b.isInstancedMesh), "every batch must be instanced");
  assert.equal(dbCalls.length, 0, "village must not fall back to per-box db() meshes");
  assert.equal(ctx.decorMats.length, 4, "each batch registers one material for decorFog");
});

test("fairy strands use rounded bulbs and a separate batched halo", () => {
  const { batches } = buildVillage();
  const fairy = batches.find((b) => b.name === "xmas-fairy");
  assert.ok(fairy, "fairy batch exists");
  assert.ok(fairy.geometry.isSphereGeometry, "close-up lights must use rounded geometry, not boxes");
  const halo = fairy.children.find((c) => c.isPoints && c.name === "xmas-fairy-halo");
  assert.ok(halo, "bulbs have a batched additive halo");
  assert.ok(halo.geometry.attributes.position.count > 0, "halo contains actual bulbs");
  assert.equal(halo.material.blending, THREE_STUB.AdditiveBlending);
});

test("compact fir garlands stay outside the authored foliage", () => {
  const foliage = PROPS.fir.slice(1, 5);
  const parts = RENDER_PROPS.fir.slice(PROPS.fir.length);
  const bulbs = parts.filter((p) => p.fairyKind === "bulb");
  const wires = parts.filter((p) => p.fairyKind === "wire");
  assert.equal(bulbs.length, 6);
  assert.equal(wires.length, 5);
  const buried = (p) => foliage.some((b) =>
    Math.abs(p.x - b.x) <= b.sx / 2 && Math.abs(p.z - b.z) <= b.sz / 2
    && p.y >= b.y && p.y <= b.y + b.sy);
  for (const b of bulbs) {
    assert.ok(!buried({ ...b, y: b.y + b.sy / 2 }),
      `bulb buried in foliage at ${b.x}, ${b.y}, ${b.z}`);
  }
  for (const w of wires) {
    const yaw = w.ry || 0, pitch = w.rz || 0;
    const dir = { x: Math.cos(yaw) * Math.cos(pitch), y: Math.sin(pitch),
      z: -Math.sin(yaw) * Math.cos(pitch) };
    for (let i = 0; i <= 8; i++) {
      const d = (i / 8 - 0.5) * w.sx;
      const p = { x: w.x + dir.x * d, y: w.y + dir.y * d, z: w.z + dir.z * d };
      assert.ok(!buried(p), `wire buried in foliage at ${p.x}, ${p.y}, ${p.z}`);
    }
  }
});

test("instance count stays in the flagship band", () => {
  const { batches } = buildVillage();
  const total = batches.reduce((n, b) => n + b.count, 0);
  // Widened with the countryside pass: the valley, the range and the far snow
  // plain are all instanced, so the whole expanded world is still three draws.
  // Floor dropped by ~980 when the gingerbread folk left the static batches
  // for rigs/christmas-folk.js — they are drawn by the resident rig now,
  // not by the village, so they are counted there instead.
  assert.ok(total >= 4700 && total <= 6400, `instance total ${total} outside 4700..6400`);
  assert.equal(total, christmasMarket.instances);
  const [structure, glow, ice] = batches.map((b) => b.count);
  assert.ok(glow >= 150, `expected a lit village, got ${glow}`);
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

// ---- The decorated great fir ------------------------------------------
test("fir lights and star use rounded fairy bulbs, not glow boxes", () => {
  const { batches } = buildVillage();
  const fairy = batches.find((b) => b.name === "xmas-fairy");
  const glow = batches.find((b) => b.name === "xmas-glow");
  const f = XMAS_ART.fir;
  const fairyOnTree = [];
  const glowOnTree = [];
  fairy._instances.forEach((m, i) => {
    if (m && Math.hypot(m.p.x - f.x, m.p.z - f.z) <= 3.0) fairyOnTree.push(i);
  });
  glow._instances.forEach((m, i) => {
    if (m && Math.hypot(m.p.x - f.x, m.p.z - f.z) <= 3.0) glowOnTree.push(i);
  });
  assert.ok(fairyOnTree.length >= 24, "the great fir needs a dense, wrapped light string");
  assert.equal(glowOnTree.length, 0, "tree lights must not remain as voxel glow boxes");
  assert.ok(fairy.geometry.isSphereGeometry);
  const aboveTip = fairyOnTree.filter((i) => fairy._instances[i].p.y > f.tip - 0.1);
  assert.equal(aboveTip.length, f.star, "only the star cap sits above the tree tip");
});

test("the glow batch is warm hearth light only — zero cyan/magenta bleed", () => {
  const { batches } = buildVillage();
  const glow = batches[1];
  assert.ok(glow.count >= 150, `expected a lit village, got ${glow.count} glow instances`);
  // Every lit instance must read as hearth amber / gold: red leads, blue is
  // the smallest channel, and green is present enough to avoid a magenta cast.
  for (const c of glow._colors) {
    if (!c) continue;
    assert.ok(c.r >= 0.55, `glow too dim for hearth light: ${JSON.stringify(c)}`);
    assert.ok(c.r > c.b, `glow is blue-led, not warm: ${JSON.stringify(c)}`);
    assert.ok(c.g >= 0.35, `glow has a teal/cyan cast: ${JSON.stringify(c)}`);
  }
});

// ---- Fairy string lights -------------------------------------------------
function fairyParts() {
  const { batches } = buildVillage();
  const fairy = batches.find((b) => b.name === "xmas-fairy");
  assert.ok(fairy, "xmas-fairy batch must exist");
  const bulbs = [], wires = [], icicles = [];
  const kinds = fairy.userData.fairyParts || [];
  for (let i = 0; i < fairy.count; i++) {
    const { p, r, s } = fairy._instances[i];
    const kind = kinds[i];
    const alongZ = s.z > s.x && s.z >= s.y;
    const alongY = !alongZ && s.y > s.x && s.y > s.z;
    const yaw = r.y || 0, pitch = r.z || 0;
    let dir;
    if (alongZ) dir = { x: Math.sin(yaw), y: 0, z: Math.cos(yaw) };
    else if (alongY) dir = { x: -Math.cos(yaw) * Math.sin(pitch), y: Math.cos(pitch), z: Math.sin(yaw) * Math.sin(pitch) };
    else dir = { x: Math.cos(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: -Math.sin(yaw) * Math.cos(pitch) };
    const half = (alongZ ? s.z : alongY ? s.y : s.x) / 2;
    const rec = {
      x: p.x, y: p.y, z: p.z, sx: s.x, sy: s.y, sz: s.z,
      hx: half, dir, kind, c: fairy._colors[i],
    };
    if (kind === "bulb") bulbs.push(rec);
    else if (kind === "icicle") icicles.push(rec);
    else if (kind === "wire") wires.push(rec);
  }
  return { fairy, bulbs, wires, icicles };
}

test("fairy batch shows multiple decorating personalities, not one uniform string", () => {
  const { bulbs } = fairyParts();
  const SCHEME_HEX = [
    ["#fef3c7", "#fde68a", "#fbbf24", "#fcd34d"], // warm-white purists
    ["#ef4444", "#fbbf24", "#22c55e", "#b91c1c"], // red-and-gold traditionalists
    ["#dbeafe", "#93c5fd", "#f0f9ff", "#60a5fa"], // blue-white showoffs
    ["#ef4444", "#fbbf24", "#22c55e", "#3b82f6"], // full rainbow chaos
  ];
  const toHex = (c) => "#" + [c.r, c.g, c.b]
    .map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
  const schemeHits = new Set();
  for (const b of bulbs) {
    const h = toHex(b.c);
    const si = SCHEME_HEX.findIndex((s) => s.includes(h));
    assert.ok(si >= 0, `bulb ${h} belongs to no decorating scheme`);
    schemeHits.add(si);
  }
  assert.ok(schemeHits.size >= 3,
    `expected >=3 decorating personalities on the street, got ${[...schemeHits]}`);
  // The street still spans the classic colours overall.
  const reds = bulbs.filter((b) => b.c.r > 0.85 && b.c.g < 0.45 && b.c.b < 0.45).length;
  const greens = bulbs.filter((b) => b.c.g > 0.7 && b.c.r < 0.3).length;
  const blues = bulbs.filter((b) => b.c.b > 0.9 && b.c.g < 0.6).length;
  const warms = bulbs.filter((b) => b.c.r > 0.9 && b.c.g > 0.6).length;
  assert.ok(bulbs.length >= 60, `expected a real string of bulbs, got ${bulbs.length}`);
  assert.ok(reds >= 2 && greens >= 2 && blues >= 1 && warms >= 8,
    `colour span too thin: red=${reds} green=${greens} blue=${blues} warm=${warms}`);
});

test("every fairy bulb hangs on a wire (no floating bulbs)", () => {
  const { bulbs, wires } = fairyParts();
  assert.ok(wires.length >= 30, `expected wire runs, got ${wires.length}`);
  // The three star-cap parts are mounted on the great fir's tip, not hung from
  // a cable; every other fairy bulb must belong to a string.
  const hangingBulbs = bulbs.filter((b) => b.y <= XMAS_ART.fir.tip);
  const orphans = hangingBulbs.filter((b) => wires.every((w) => {
    const dx = b.x - w.x, dy = b.y - w.y, dz = b.z - w.z;
    const along = dx * w.dir.x + dy * w.dir.y + dz * w.dir.z;
    const t = Math.max(-w.hx, Math.min(w.hx, along));
    return Math.hypot(dx - w.dir.x * t, dy - w.dir.y * t, dz - w.dir.z * t) > 0.35;
  }));
  assert.equal(orphans.length, 0, `${orphans.length} bulbs float free of any wire`);
});

test("icicle strands hang from the decorated eaves", () => {
  const { icicles } = fairyParts();
  assert.ok(icicles.length >= 20, `expected icicles on chalets/stalls/station, got ${icicles.length}`);
  assert.ok(icicles.every((r) => r.sx <= 0.06 && r.sz <= 0.06 && r.sy >= 0.2),
    "icicles must be thin vertical drops");
  // Cool-white: every icicle is blue-dominant or white, never warm red.
  assert.ok(icicles.every((r) => r.c.b >= 0.85 && r.c.r < 0.9),
    "icicles stay cool-white/icy blue");
});

test("overhead crossings span the gaps between neighbours", () => {
  const { bulbs } = fairyParts();
  // The big crossing between the two chalet pairs runs over the open
  // street between x=-4.95 and x=4.25 at z=-12.75, dipping below the
  // eave line mid-span.
  const over = bulbs.filter((b) =>
    b.x > -4.9 && b.x < 4.2 && b.z < -11 && b.y < 2.3 && b.y > 1.5);
  assert.ok(over.length >= 8, `expected bulbs over the street gap, got ${over.length}`);
  // And the corner drops to the street lanterns carry bulbs too.
  const toLantern = bulbs.filter((b) =>
    b.z > -11 && b.z < -9.5 && b.y < 2.35 && b.y > 1.5);
  assert.ok(toLantern.length >= 6, `expected bulbs on lantern drops, got ${toLantern.length}`);
});

test("twinkle pulses bulbs and drips icicles; wires stay put", () => {
  const { batches } = buildVillage();
  const fairy = batches.find((b) => b.name === "xmas-fairy");
  assert.ok(christmasMarket.updateTwinkle, "build must expose the twinkle update");
  const before = fairy._colors.map((c) => ({ r: c.r, g: c.g, b: c.b }));
  christmasMarket.updateTwinkle(700);
  let bulbTotal = 0, bulbMoved = 0, icicleTotal = 0, icicleMoved = 0, wireMoved = 0;
  const kinds = fairy.userData.fairyParts || [];
  for (let i = 0; i < fairy.count; i++) {
    const kind = kinds[i];
    const delta = Math.abs(fairy._colors[i].r - before[i].r)
      + Math.abs(fairy._colors[i].g - before[i].g)
      + Math.abs(fairy._colors[i].b - before[i].b);
    if (kind === "bulb") { bulbTotal++; if (delta > 1e-4) bulbMoved++; }
    else if (kind === "icicle") { icicleTotal++; if (delta > 1e-4) icicleMoved++; }
    else if (kind === "wire") { if (delta > 1e-4) wireMoved++; }
  }
  assert.ok(bulbTotal >= 60 && icicleTotal >= 20,
    `expected animated bulbs+icicles, got bulbs=${bulbTotal} icicles=${icicleTotal}`);
  assert.ok(bulbMoved >= bulbTotal * 0.8, `bulbs barely twinkle: ${bulbMoved}/${bulbTotal}`);
  assert.ok(icicleMoved >= icicleTotal * 0.8, `icicles barely drip: ${icicleMoved}/${icicleTotal}`);
  assert.equal(wireMoved, 0, "wires must never change colour");
  const dbg = christmasMarket.twinkleDebug();
  assert.ok(dbg.bulbs === bulbTotal && dbg.icicles === icicleTotal, "debug counts must match");
});

test("fairy batch is always-lit: unlit material, tone-mapping off", () => {
  const { fairy } = fairyParts();
  assert.equal(fairy.material.toneMapped, false);
  assert.equal(fairy.material.fog, false);
});

// ---- Art contract -----------------------------------------------------
test("art contract is frozen and names every prop in the composition", () => {
  assert.ok(Object.isFrozen(XMAS_ART));
  assert.deepEqual(XMAS_ART.props, [
    "barrel", "bench", "candyCane", "carriage", "chalet", "cottage", "crateStack",
    "croft", "drift", "fence", "fir", "firFar", "firGreat", "footprints",
    "footprints2", "giftGold", "giftGreen", "giftRed", "gingerGold",
    "gingerGreen", "gingerHolly", "gingerRed", "gingerSanta", "houseTall",
    "lantern", "lightRunLong", "lightRunMid", "lightRunShort", "locomotive",
    "mountain", "pathTile", "portal", "reindeer", "skateGreen", "skateRed",
    "sleeper", "snowman", "stall", "station", "tender", "toyBench", "workshop",
  ]);
  assert.equal(XMAS_ART.ground, 0, "village sits on the playfield surface");
  assert.equal(XMAS_ART.pond.x, -4.6);
  assert.equal(XMAS_ART.pond.z, 12.8);
  assert.equal(XMAS_ART.track.v.x, 16.6);
  assert.equal(XMAS_ART.track.h.z, 9.6);
  // The running line is a through line, not a stub: it must span the world so
  // M2 can drive the train past the village rather than out of a dead end.
  assert.ok(XMAS_ART.track.v.z1 - XMAS_ART.track.v.z0 >= 180,
    "running line spans the visible world");
});

test("art contract exports the station berth M2's train rig needs", () => {
  const s = XMAS_ART.station;
  assert.ok(s, "XMAS_ART.station present");
  assert.equal(s.x, 11.4);
  assert.equal(s.z, 13.2);
  assert.ok(s.deckY > 0 && s.canopyY > s.deckY, "deck under a canopy with headroom");
  // The berth sits on the track side of the platform, i.e. north of the
  // station centre, and lines up with the cross run's rail band (z 9.05..10.15).
  assert.ok(s.berthZ < s.z, "berth is on the track-facing edge");
  assert.ok(Math.abs(s.berthZ - 11.1) < 1e-9, "berth edge is the drawn platform edge");
  assert.ok(s.signZ < s.berthZ + 0.1, "sign faces out over the platform toward the track");
  assert.ok(Object.isFrozen(s), "station art is frozen like the rest of the contract");
});

test("every authored prop is actually placed", () => {
  const placed = new Set(Object.keys(XMAS_ART.counts));
  // The train consist is drawn by the running-train rig
  // (src/rigs/christmas-train.js), not by the placement tables, so it is
  // deliberately absent from the static counts. Assert the rig owns exactly
  // the authored units and nothing else has slipped in there.
  const rigOwned = ["carriage", "locomotive", "tender"];
  for (const prop of XMAS_ART.props) {
    if (rigOwned.includes(prop)) continue;
    assert.ok(placed.has(prop), `${prop} is authored but never placed`);
  }
  assert.deepEqual(
    [...new Set(TRAIN.map(([k]) => k))].sort(),
    rigOwned,
    "the rig-owned consist is exactly the authored train units",
  );
  assert.equal(XMAS_ART.counts.chalet, 4);
  assert.equal(XMAS_ART.counts.stall, 3);
  assert.equal(XMAS_ART.counts.lantern, 6);
  assert.equal(XMAS_ART.counts.snowman, 1);
  assert.equal(XMAS_ART.counts.station, 1);
  assert.equal(XMAS_ART.counts.workshop, 1, "one workshop, not a second one somewhere else");
  assert.ok(XMAS_ART.counts.croft >= 4, "outlying crofts populate the valley");
  assert.ok(XMAS_ART.counts.footprints + XMAS_ART.counts.footprints2 > 40,
    "the snow is walked, not pristine");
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
  // Far slabs are kept whenever their NEAREST point is inside the reach, so
  // the centre can sit further out than that. Worst case is the diagonal
  // corner: with both |x| and |z| past the half-size, nearest = sqrt2*(a-s2)
  // and centre = a*sqrt2, so the centre may reach worldReach + s2*sqrt2.
  const reach = XMAS_ART.worldReach
    + (XMAS_ART.farSlab.size / 2) * Math.SQRT2 + 0.5;
  for (const b of batches) {
    for (const m of b._instances) {
      if (!m) continue;
      const r = Math.hypot(m.p.x, m.p.z);
      assert.ok(r <= reach, `instance at r=${r.toFixed(1)} escapes the apron (reach ${reach})`);
    }
  }
});

// ---- Negative space ---------------------------------------------------
// Owner directive (Dusk, #250 review): the frame must not be mostly empty.
// These three pin exactly the regions that were circled in red — bare sky at
// the horizon, void past the slab edge, and unwalked foreground — so no
// later pass can quietly leave them empty again.

test("the mountain range fills the horizon — no bare sky between peaks", () => {
  assert.deepEqual(XMAS_ART.horizon.high, [],
    `bare sky at azimuths: ${XMAS_ART.horizon.high.join(", ")}`);
  assert.deepEqual(XMAS_ART.horizon.foothills, [],
    `bare sky between foothills at azimuths: ${XMAS_ART.horizon.foothills.join(", ")}`);
});

test("the ground plane is continuous — no holes in the world", () => {
  // Culling far slabs by centre radius left 1764 uncovered points across
  // r30..112, which rendered as uniformly black cells at the frame edges.
  // Sampling the annulus against the slabs that actually get drawn keeps
  // that from coming back.
  const gaps = groundCoverageGaps(4);
  assert.deepEqual(gaps, [],
    `${gaps.length} uncovered ground points, first: ${JSON.stringify(gaps.slice(0, 5))}`);
});

test("the railway right-of-way is clear — nothing sits on the train", () => {
  // The village was authored before the through line existed, and a
  // centre-point clearance test admits far less than a chalet's eave or a
  // fat fir's canopy actually reach. Ten solid props ended up over the
  // rails, one fir growing straight through the locomotive at (16.6, 7.4).
  // Clearance is measured against each prop's rotated, scaled footprint.
  const hits = trainCorridorViolations();
  assert.deepEqual(hits, [],
    `${hits.length} props inside the ${XMAS_ART.corridor.toFixed(2)}u right-of-way: ` +
    hits.map((h) => `${h.name}@(${h.x.toFixed(1)},${h.z.toFixed(1)})`).join(", "));
});

test("no tree or clutter blocks a front door — people get in and out", () => {
  // Every dwelling's door sits on its local +z face, and the ground straight
  // outside it has to stay walkable. The village was authored without that
  // notion: 48 trees and 21 yard props stood in doorways across 27 of 31
  // dwellings, a fir growing in a chalet's threshold. Buildings, folk,
  // flat decals and the mountain backdrop are exempt by design.
  const hits = doorFrontageViolations();
  assert.deepEqual(hits, [],
    `${hits.length} props blocking a door apron: ` +
    hits.map((h) => `${h.name}@(${h.x.toFixed(1)},${h.z.toFixed(1)})`).join(", "));
});

test("the snow plain reaches past the visible world so no slab edge shows", () => {
  // Measured against the camera: max zoom-out at the default elevation sees
  // ground out to r~103, and at low elevation ground runs to the far clip.
  assert.ok(XMAS_ART.worldReach >= 103,
    `plain reaches ${XMAS_ART.worldReach}, camera sees to ~103 at max zoom-out`);
});

test("the valley band is populated, not open snow", () => {
  const { batches } = buildVillage();
  let country = 0;
  for (const b of batches) {
    for (const m of b._instances) {
      if (!m) continue;
      const r = Math.hypot(m.p.x, m.p.z);
      if (r >= XMAS_ART.country.inner && r <= XMAS_ART.country.outer) country++;
    }
  }
  assert.ok(country >= 600,
    `only ${country} instances in the valley band r${XMAS_ART.country.inner}..${XMAS_ART.country.outer}`);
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

test("station anchor gives M2 the berth, deck and canopy bearings", () => {
  const { anchors } = buildVillage();
  assert.equal(anchors.station.n, 1, "one station berth published");
  const st = anchors.station[0];
  const art = XMAS_ART.station;
  assert.equal(st.x, art.x);
  assert.equal(st.z, art.z);
  assert.equal(st.deckY, art.deckY);
  assert.equal(st.canopyY, art.canopyY);
  assert.equal(st.berthZ, art.berthZ);
  assert.equal(st.signZ, art.signZ);
  assert.ok(st.canopyY - st.deckY > 1.5, "a train car fits under the canopy");
  assert.ok(st.signY > st.deckY, "the lit sign hangs above the deck");
  assert.equal(st.facing, 0);
});

test("the fir anchor's star flag has geometry behind it", () => {
  const { anchors } = buildVillage();
  assert.equal(anchors.firs.n, 1);
  const fir = anchors.firs[0];
  const art = XMAS_ART.fir;
  assert.equal(fir.star, 1);
  assert.equal(fir.lights, art.lights, "anchor reports the real bauble count");
  assert.equal(fir.h, art.height, "anchor height reaches the star cap, not the bare tip");
  assert.ok(fir.h > art.tip, "the star adds height above the plain fir tip");
  assert.ok(fir.starY > fir.crownY, "the star sits above the crown");
});

// ---- Rebuild safety ---------------------------------------------------
test("rebuilding disposes the previous village instead of stacking it", () => {
  const first = buildVillage();
  const prevMeshes = christmasMarket.meshes.slice();
  const second = buildVillage();
  assert.ok(prevMeshes.every((m) => m.disposed), "previous batches must be disposed");
  assert.equal(second.batches.length, 4, "exactly four batches after a rebuild");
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

// ---- Cross-theme rebuild: CHRISTMAS → CYBER → CHRISTMAS ---------------
// renderer.js buildDecor() teardown, mirrored: dispose the decor materials,
// clear the group, reset every christmas anchor pool, then build the
// incoming theme through the real registry. (The renderer also bumps
// sigGeneration and drops its material cache; neither is observable here.)
function rendererSwitch(ctx, themeId) {
  const mats = ctx.decorMats.slice();
  for (const m of mats) m.dispose();
  ctx.decorMats.length = 0;
  ctx.decorGroup.clear();
  for (const list of Object.values(ctx.christmasAnchors)) list.n = 0;
  buildThemeDecor(themeId, ctx);
  return mats;
}

const batchSnapshot = (meshes) => meshes.map((m) => JSON.stringify({
  name: m.name, count: m.count, instances: m._instances || null, colors: m._colors || null,
}));
const anchorCounts = (a) => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.n]));

test("CHRISTMAS → CYBER → CHRISTMAS cleans up fully and rebuilds identically", () => {
  const ctx = makeCtx();
  const anchors = ctx.christmasAnchors;

  buildThemeDecor("CHRISTMAS", ctx);
  const first = ctx.decorGroup.children.slice();
  const snap = batchSnapshot(first);
  const counts = anchorCounts(anchors);
  assert.equal(first.length, 4, "the village starts as four batches");
  assert.equal(counts.station, 1, "and the station berth is live");

  // Away to CYBER.
  const awayMats = rendererSwitch(ctx, "CYBER");
  assert.ok(awayMats.length === 4 && awayMats.every((m) => m.disposed),
    "the village's four materials are disposed on the switch");
  const cyber = ctx.decorGroup.children.slice();
  assert.ok(cyber.length > 0, "CYBER actually draws, or the round trip proves nothing");
  assert.equal(cyber.filter((c) => String(c.name).startsWith("xmas-")).length, 0,
    "no christmas batch survives the group clear");
  const empty = Object.fromEntries(Object.keys(counts).map((k) => [k, 0]));
  assert.deepEqual(anchorCounts(anchors), empty, "anchor pools stay empty while CYBER is live");

  // And back to CHRISTMAS.
  rendererSwitch(ctx, "CHRISTMAS");
  const back = ctx.decorGroup.children.slice();
  assert.equal(back.length, 4, "exactly four batches after the round trip");
  assert.deepEqual(back.map((m) => m.name), ["xmas-structure", "xmas-glow", "xmas-ice", "xmas-fairy"]);
  assert.ok(first.every((m) => m.disposed), "the first village's meshes are disposed, not parked");
  assert.ok(back.every((m) => !first.includes(m)), "batches are fresh objects, not resurrected");
  assert.deepEqual(batchSnapshot(back), snap, "the village comes back identical");
  assert.deepEqual(anchorCounts(anchors), counts, "anchor pools refill to the same counts");
  assert.equal(back.filter((c) => !String(c.name).startsWith("xmas-")).length, 0,
    "zero cyber residue in the rebuilt group");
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
  // CHRISTMAS is the last THEME_REGISTRY entry (issue #343 removed the nine
  // holiday themes that used to follow it), so the block ends at the
  // registry's closing brace.
  const block = data.slice(data.indexOf("CHRISTMAS: {"), data.indexOf("};", data.indexOf("CHRISTMAS: {")));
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

test("no tree grows inside a house yard", () => {
  // Regression: the clearance pass matched only kind `fir`, so `firFar` ridge
  // trees were exempt and a dozen sat inside house footprints while the suite
  // stayed green. Assert across every tree kind, not one name.
  const trees = allPlacements().filter((p) => /^fir/i.test(p[0]));
  const buildings = buildingFootprints();
  assert.ok(trees.some((t) => t[0] === "firFar"), "firFar trees must be in the set this covers");
  const offenders = [];
  for (const t of trees) {
    for (const b of buildings) {
      const a = (-(b.deg || 0) * Math.PI) / 180;
      const dx = t[1] - b.x, dz = t[2] - b.z;
      const lx = dx * Math.cos(a) - dz * Math.sin(a);
      const lz = dx * Math.sin(a) + dz * Math.cos(a);
      const d = Math.hypot(Math.max(Math.abs(lx) - b.hx, 0), Math.max(Math.abs(lz) - b.hz, 0));
      if (d < 1.0) offenders.push(`${t[0]} @ ${t[1].toFixed(1)},${t[2].toFixed(1)} is ${d.toFixed(2)} from building @ ${b.x},${b.z}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("no dwelling stands in another dwelling's door apron", () => {
  const buildings = allPlacements()
    .map(([name, x, z, deg = 0, s = 1], idx) => ({
      idx,
      name,
      x,
      z,
      deg,
      s,
      apron: doorFrontage(name, x, z, deg, s),
    }))
    .filter((b) => b.apron);
  const fps = buildingFootprints();
  assert.equal(buildings.length, fps.length, "buildingFootprints matches dwelling list");
  const offenders = [];
  for (let i = 0; i < buildings.length; i++) {
    for (let j = 0; j < buildings.length; j++) {
      if (i === j) continue;
      if (obbOverlap(fps[i], buildings[j].apron)) {
        offenders.push(`${buildings[i].name}@(${buildings[i].x.toFixed(1)},${buildings[i].z.toFixed(1)}) blocks ${buildings[j].name}@(${buildings[j].x.toFixed(1)},${buildings[j].z.toFixed(1)})`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test("no two buildings interpenetrate", () => {
  const fps = buildingFootprints();
  const offenders = [];
  for (let i = 0; i < fps.length; i++) {
    for (let j = i + 1; j < fps.length; j++) {
      if (obbOverlap(fps[i], fps[j])) {
        offenders.push(`#${i}@(${fps[i].x.toFixed(1)},${fps[i].z.toFixed(1)}) overlaps #${j}@(${fps[j].x.toFixed(1)},${fps[j].z.toFixed(1)})`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test("no dark-green firFar backdrop tree sits inside the inner village", () => {
  const offenders = allPlacements()
    .filter(([name, x, z]) => name === "firFar" && Math.abs(x) < 16 && Math.abs(z) < 16)
    .map(([name, x, z, , s]) => `${name}@(${x.toFixed(1)},${z.toFixed(1)}) s=${s}`);
  assert.deepEqual(offenders, []);
});

test("no two conifers interpenetrate outside the Great Fir cluster", () => {
  const trees = allPlacements().filter(([name]) => /^(fir|pine)/.test(name));
  const treeR = (name, s = 1) => (name === "firGreat" ? 1.55 : name === "firFar" ? 1.05 : 1.0) * s;
  const offenders = [];
  for (let i = 0; i < trees.length; i++) {
    const [n1, x1, z1, , s1 = 1] = trees[i];
    const r1 = treeR(n1, s1);
    for (let j = i + 1; j < trees.length; j++) {
      if (i <= 2 && j <= 2) continue;
      const [n2, x2, z2, , s2 = 1] = trees[j];
      const minDist = (r1 + treeR(n2, s2)) * 0.85;
      const dist = Math.hypot(x2 - x1, z2 - z1);
      if (dist < minDist) {
        offenders.push(`${n1}@(${x1.toFixed(1)},${z1.toFixed(1)}) <-> ${n2}@(${x2.toFixed(1)},${z2.toFixed(1)}) dist=${dist.toFixed(2)} < ${minDist.toFixed(2)}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test("issue #305 decorative props do not merge into buildings or other props", () => {
  const flat = new Set(["pathTile", "footprints", "footprints2", "drift", "sleeper"]);
  const checked = new Set(["candyCane", "reindeer", "toyBench"]);
  const boxOf = ([name, x, z, deg = 0, s = 1]) => {
    const parts = PROPS[name];
    if (!parts) return null;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of parts) {
      minX = Math.min(minX, p.x - p.sx / 2); maxX = Math.max(maxX, p.x + p.sx / 2);
      minZ = Math.min(minZ, p.z - p.sz / 2); maxZ = Math.max(maxZ, p.z + p.sz / 2);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y + p.sy);
    }
    const hx = ((maxX - minX) / 2) * s, hz = ((maxZ - minZ) / 2) * s;
    const cx = ((minX + maxX) / 2) * s, cz = ((minZ + maxZ) / 2) * s;
    const rad = (deg * Math.PI) / 180;
    return {
      name, rawX: x, rawZ: z,
      x: x + cx * Math.cos(rad) + cz * Math.sin(rad),
      z: z - cx * Math.sin(rad) + cz * Math.cos(rad),
      hx, hz, deg, minY: minY * s, maxY: maxY * s,
    };
  };
  const all = allPlacements().map(boxOf).filter(Boolean);
  const offenders = [];
  for (let i = 0; i < all.length; i++) {
    const a = all[i];
    if (!checked.has(a.name)) continue;
    for (let j = 0; j < all.length; j++) {
      if (i === j) continue;
      const b = all[j];
      if (flat.has(b.name) || b.name.startsWith("lightRun")) continue;
      if (a.maxY <= b.minY + 0.05 || b.maxY <= a.minY + 0.05) continue;
      if (obbOverlap(a, b)) {
        offenders.push(`${a.name}@(${a.rawX},${a.rawZ}) <-> ${b.name}@(${b.rawX},${b.rawZ})`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test("freestanding canopy festoon runs carry ground-to-wire support poles", () => {
  const parts = PROPS.lightRunMid;
  assert.ok(parts && parts.length > 0, "lightRunMid missing");
  const poles = parts.filter((p) => p.y <= 0.25 && p.sy >= 2.5);
  assert.equal(poles.length, 2, `expected 2 ground-to-wire support poles, got ${poles.length}`);
  assert.ok(poles.some((p) => p.x < -3.5) && poles.some((p) => p.x > 3.5),
    "support poles must anchor both ends of the light run");
});

test("issue #251: warm facade glow is tagged at build time and breathes within +/-10%", () => {
  buildVillage();
  const wg = christmasMarket.warmGlow;
  assert.ok(wg, "arena build must tag warm glow instances");
  assert.ok(wg.records.length >= 6,
    `chalet + station windows must be tagged, got ${wg.records.length}`);
  const mesh = wg.mesh;
  // Every recorded instance exists in the glow batch, and phases are staggered
  // (position-derived) so neighbours never breathe in lockstep.
  const phases = new Set();
  for (const rec of wg.records) {
    assert.ok(rec.instance >= 0 && rec.instance < mesh.count,
      `instance ${rec.instance} vs mesh.count ${mesh.count} (records ${wg.records.length})`);
    phases.add(Math.round(rec.phase * 1000));
  }
  assert.ok(phases.size >= 3, `warm glow phases must desynchronise, got ${phases.size}`);

  // The breath: mul in [0.8, 1.0] — never above base (no over-bright), never
  // below 0.8 (no strobe), and exactly the sine of the slow phase. Writes are
  // snapshotted per call (the fake mesh stores color refs, THREE copies).
  const written = [];
  const origSetColorAt = mesh.setColorAt.bind(mesh);
  mesh.setColorAt = (i, c) => {
    written[i] = { r: c.r, g: c.g, b: c.b };
    origSetColorAt(i, c);
  };
  for (const ts of [0, 1745, 3490, 6981]) {
    christmasMarket.updateWarmGlow(ts);
    for (const rec of wg.records) {
      const mul = 0.9 + 0.1 * Math.sin(ts * 0.0009 + rec.phase);
      assert.ok(mul >= 0.8 - 1e-12 && mul <= 1.0 + 1e-12, "breath band");
      const w = written[rec.instance];
      assert.ok(Math.abs(w.r - rec.r * mul) < 1e-9, "red channel");
      assert.ok(Math.abs(w.g - rec.g * mul) < 1e-9, "green channel");
      assert.ok(Math.abs(w.b - rec.b * mul) < 1e-9, "blue channel");
    }
  }
  // Deterministic: same clock, same colours.
  christmasMarket.updateWarmGlow(1234);
  const first = { ...written[wg.records[0].instance] };
  christmasMarket.updateWarmGlow(1234);
  const second = written[wg.records[0].instance];
  assert.equal(first.r, second.r);
  assert.equal(first.g, second.g);
  assert.equal(first.b, second.b);
});
