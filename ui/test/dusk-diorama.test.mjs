import { test } from "node:test";
import assert from "node:assert/strict";

import { build, disposeDuskDiorama, duskDiorama, groundSlabs, rangeRecords, mountainTemplate, DUSK_ART } from "../src/decor/dusk.js";
import { makeDuskAnchors } from "../src/decor/dusk-anchors.js";
import { ISLAND } from "../src/decor/dusk-composition.js";
import { CHAPEL } from "../src/decor/dusk-tables.js";

function color(initial) {
  const c = { hex: initial, r: 1, g: 1, b: 1 };
  c.set = (v) => {
    c.hex = typeof v === "number" ? v : parseInt(String(v).replace("#", ""), 16);
    c.r = ((c.hex >> 16) & 255) / 255;
    c.g = ((c.hex >> 8) & 255) / 255;
    c.b = (c.hex & 255) / 255;
    return c;
  };
  return c.set(initial);
}
class Material {
  constructor(o) { Object.assign(this, o); this.color = color(o.color); }
  dispose() { this.disposed = true; }
}
class InstancedMesh {
  constructor(geometry, material, count) {
    this.geometry = geometry; this.material = material; this.count = count;
    this.isInstancedMesh = true; this.name = ""; this.instanceMatrix = {};
    this.instanceColor = null; this._matrices = []; this._colors = [];
  }
  setMatrixAt(i, matrix) { this._matrices[i] = matrix; }
  setColorAt(i, c) {
    if (!this.instanceColor) this.instanceColor = { needsUpdate: false };
    this._colors[i] = { r: c.r, g: c.g, b: c.b };
  }
  dispose() { this.disposed = true; }
}
function makeCtx() {
  const dummy = {
    position: { set(x, y, z) { Object.assign(this, { x, y, z }); } },
    rotation: { set(x, y, z) { Object.assign(this, { x, y, z }); } },
    scale: { set(x, y, z) { Object.assign(this, { x, y, z }); } },
    matrix: {}, updateMatrix() { this.matrix = { ...this.position, ...this.rotation, ...this.scale }; },
  };
  return {
    THREE: { MeshStandardMaterial: Material, MeshBasicMaterial: Material, InstancedMesh },
    box: {}, dummy, tmpColor: color("#ffffff"),
    decorGroup: { children: [], add(mesh) { this.children.push(mesh); } },
    decorMats: [], db() { throw new Error("DUSK must not use per-box db fallback"); },
  };
}

test("DUSK mountain placements have finite ground heights", () => {
  const records = rangeRecords();
  assert.ok(records.length >= 16);
  for (const record of records) {
    assert.ok(Number.isFinite(record.y), `mountain ${record.seed} has invalid y`);
    assert.ok(Number.isFinite(record.x) && Number.isFinite(record.z));
  }
});

test("DUSK mountain templates have alpine silhouettes rather than house-height stacks", () => {
  const peak = mountainTemplate(4, 2);
  const top = Math.max(...peak.map((part) => part.y + part.sy));
  assert.ok(top >= 8 && top <= 14, `mountain summit must stay within the alpine height band (got ${top})`);
  const baseWidth = Math.max(...peak.map((part) => part.sx));
  assert.ok(baseWidth >= top * 0.75, "mountain base must be broad enough to avoid a tower silhouette");
});

test("DUSK mountains keep tall side flanks around an open camera-facing saddle", () => {
  const far = rangeRecords().filter((record) => record.band === 2);
  const summit = (record) => (record.baseY ?? record.y) + Math.max(...mountainTemplate(record.seed, record.band, record.heightScale, record.verticalScale)
    .map((part) => (part.y + part.sy) * record.s));
  const south = far.filter((record) => record.northness < 0.2).map(summit);
  const saddle = far.filter((record) => record.pass > 0.85);
  const flanks = far.filter((record) => record.northness > 0.8 && record.pass < 0.05);
  assert.ok(saddle.length > 0 && flanks.length > 0);
  assert.ok(Math.max(...flanks.map(summit)) > Math.max(...south) + 8,
    "side placements must retain a tall horizon behind the low saddle");
  assert.ok(saddle.every((record) => record.heightScale < 0.51));
  assert.ok(Math.max(...saddle.map(summit)) < Math.max(...flanks.map(summit)) - 4,
    "the central camera-facing backdrop must open lower than its tall side flanks");
  const template = mountainTemplate(4, 2);
  const cap = template.reduce((best, part) =>
    part.y + part.sy > best.y + best.sy ? part : best, template[0]);
  assert.ok(cap.sx < template[0].sx * 0.35 && cap.sz < template[0].sz * 0.4,
    "summits must taper into the base instead of reading as rectangular towers");
  for (let i = 1; i < 6; i++) {
    assert.ok(template[i].y >= template[i - 1].y
      && template[i].y <= template[i - 1].y + template[i - 1].sy + 1e-9,
    "mountain tiers must overlap or touch without floating gaps");
  }
  for (const record of far) {
    assert.ok(record.northness >= 0 && record.northness <= 1);
  }
});

test("DUSK distant skyline leaves headroom above the chapel tower", () => {
  const center = -Math.PI / 2 - 0.66;
  const delta = (angle) => Math.abs(Math.atan2(Math.sin(angle - center), Math.cos(angle - center)));
  const visible = rangeRecords().filter((record) => record.band === 2
    && delta(Math.atan2(record.z, record.x)) < 0.65);
  assert.ok(visible.length >= 8);
  const summit = (record) => (record.baseY ?? record.y) + Math.max(...mountainTemplate(record.seed, record.band, record.heightScale, record.verticalScale)
    .map((part) => (part.y + part.sy) * record.s));
  const chapelTop = CHAPEL.y + 8.25 * CHAPEL.s;
  assert.ok(Math.max(...visible.map(summit)) < chapelTop * 0.7,
    "distant peaks must stay below the chapel silhouette with visible sky headroom");
});

test("DUSK range bands separate low foothills from the high alpine horizon", () => {
  const records = rangeRecords();
  const near = records.filter((record) => record.band === 0);
  const far = records.filter((record) => record.band === 2);
  assert.ok(near.length >= 16 && far.length >= 16);
  assert.ok(near.every((record) => record.s <= 1.0));
  assert.ok(far.every((record) => record.s >= 1.2));
  assert.ok(far.some((record) => record.s >= 1.6));
});

test("DUSK saddle preserves the broad base footprint while lowering the summit", () => {
  const record = rangeRecords().find((item) => item.band === 2 && item.pass > 0.85);
  assert.ok(record, "camera-facing saddle record is missing");
  const full = mountainTemplate(record.seed, record.band, 1);
  const saddle = mountainTemplate(record.seed, record.band, record.heightScale);
  assert.equal(saddle[0].sx, full[0].sx, "the horizon-supporting footprint must not shrink");
  assert.equal(saddle[0].sz, full[0].sz, "the foundation depth must not shrink");
  assert.ok(saddle[0].sy < full[0].sy * 0.5, "the foundation height must sink into the saddle");
  const summit = (template) => Math.max(...template.map((part) => part.y + part.sy));
  assert.ok(summit(saddle) < summit(full), "the mountain must drop into the saddle");
});

test("DUSK saddle lowers every course while retaining the foundation footprint", () => {
  const record = rangeRecords().find((item) => item.band === 2 && item.pass > 0.85);
  const full = mountainTemplate(record.seed, record.band, 1);
  const saddle = mountainTemplate(record.seed, record.band, record.heightScale);
  assert.equal(saddle[0].sx, full[0].sx);
  assert.ok(saddle[0].sy < full[0].sy * 0.5, "the foundation must not remain a wall");
  assert.ok(saddle[1].y < full[1].y * 0.5, "the second course must sink into the saddle");
  assert.ok(saddle[1].sy < full[1].sy * 0.5, "the second course must not remain a wall");
});

test("DUSK mountain ranges use per-band bases above the valley root", () => {
  const records = rangeRecords();
  assert.deepEqual([...new Set(records.map((record) => record.baseY))].sort((a, b) => a - b),
    [ISLAND.valleyY, ISLAND.valleyY / 2, 0]);
  for (const record of records) {
    assert.equal(record.y, ISLAND.valleyY, "every range keeps its valley root");
    assert.ok(record.baseY >= record.y, "lifted ranges need a foundation down to the root");
  }
});

test("DUSK saddle keeps valley roots while lowering the summit", () => {
  const far = rangeRecords().filter((record) => record.band === 2);
  const saddle = far.filter((record) => record.pass > 0.85);
  const flanks = far.filter((record) => record.pass < 0.05);
  assert.ok(saddle.length > 0 && flanks.length > 0);
  assert.ok(saddle.every((record) => record.y === ISLAND.valleyY),
    "the visible saddle must stay rooted above the valley horizon");
  assert.ok(saddle.every((record) => record.heightScale < 1),
    "the saddle lowers the summit without moving its foundation");
  assert.ok(flanks.every((record) => record.y === ISLAND.valleyY),
    "side peaks must remain rooted at the valley floor");
});

test("DUSK saddle covers the camera-facing arc without removing side peaks", () => {
  const center = -Math.PI / 2 - 0.66;
  const delta = (angle) => Math.abs(Math.atan2(Math.sin(angle - center), Math.cos(angle - center)));
  const far = rangeRecords().filter((record) => record.band === 2);
  const visibleArc = far.filter((record) => delta(Math.atan2(record.z, record.x)) < 0.65);
  assert.ok(visibleArc.length >= 8);
  assert.ok(visibleArc.every((record) => record.heightScale <= 0.41),
    "the camera-facing saddle stays lower than the side peaks");
  assert.ok(far.some((record) => record.pass < 0.05 && record.heightScale > 0.9),
    "distant side peaks must remain for a layered horizon");
});

test("DUSK mountain silhouettes include the Christmas side buttresses", () => {
  const template = mountainTemplate(4, 2);
  assert.equal(template.length, 11);
  assert.ok(template.slice(6).some((part) => Math.abs(part.x) > 3),
    "side ridges must broaden the alpine silhouette");
});

test("DUSK hills render as tapered overlapping tiers", async () => {
  const { terrainRecords, terrainTemplate } = await import("../src/decor/dusk.js");
  assert.equal(typeof terrainTemplate, "function");
  const hill = terrainRecords().find((record) => record.kind === "hill");
  assert.ok(hill, "hill record is missing");
  const parts = terrainTemplate(hill);
  assert.ok(parts.length >= 3);
  assert.ok(parts[0].sx > parts[1].sx && parts[1].sx > parts[2].sx,
    "each successive hill course must taper");
  for (let i = 1; i < parts.length; i++) {
    assert.ok(parts[i].y < parts[i - 1].y + parts[i - 1].sy,
      "hill courses must overlap rather than float");
  }
});

test("DUSK build emits the tapered terrain templates", () => {
  build(makeCtx());
  assert.ok(duskDiorama.features.terrainParts >= duskDiorama.features.terrain * 2,
    "the live batch must use multi-course hills, not single flat cards");
});

test("DUSK builds continuous ground in bounded instanced batches", () => {
  const ctx = makeCtx();
  build(ctx);
  assert.equal(duskDiorama.built, true);
  assert.deepEqual(duskDiorama.batches, ["dusk-structure", "dusk-glow"]);
  assert.ok(duskDiorama.instances >= 100);
  assert.equal(ctx.decorGroup.children.length, 2);
  for (const mesh of ctx.decorGroup.children) {
    assert.equal(mesh.isInstancedMesh, true);
    assert.notEqual(mesh.material.fog, false);
    assert.equal(ctx.decorMats.includes(mesh.material), true);
  }
  const slabs = groundSlabs();
  assert.ok(slabs.length > 100);
  assert.ok(slabs.every((s) => s.underlay || Math.max(Math.abs(s.x), Math.abs(s.z)) <= 35),
    "the island ground must stay bounded");
  for (const s of slabs) {
    if (s.underlay) continue;
    const h = s.size / 2;
    assert.ok(Math.abs(s.x) - h >= 10.5 || Math.abs(s.z) - h >= 7.5,
      `ground slab overlaps arena at ${s.x},${s.z}`);
  }
});

test("DUSK ground has no holes around the playable tile field", () => {
  const slabs = groundSlabs();
  const underlay = slabs.find((s) => s.underlay);
  assert.ok(underlay, "continuous ground underlay is missing");
  assert.ok(underlay.y + underlay.height <= -0.5, "underlay must stay below the board");
  const covered = (x, z) => slabs.some((s) =>
    Math.abs(x - s.x) <= s.size / 2 && Math.abs(z - s.z) <= s.size / 2);
  for (let x = -11; x <= 11; x += 2) {
    for (const z of [-11, -9, -7, -5, -3, -1, 1, 3, 5, 7, 9, 11]) {
      if (Math.abs(x) <= 10.5 && Math.abs(z) <= 7.5) continue;
      assert.ok(covered(x, z), `ground hole at ${x},${z}`);
    }
  }
});

test("DUSK near ridge stays low and distant enough to leave an open sky band", () => {
  const near = rangeRecords().filter((r) => Math.hypot(r.x, r.z) < 65);
  assert.ok(near.length >= 32);
  for (const record of near) {
    const radius = Math.hypot(record.x, record.z);
    assert.ok(radius >= 52, `near ridge intrudes at radius ${radius}`);
    assert.ok(record.s <= 1.35, `near ridge is too tall at scale ${record.s}`);
  }
});

test("DUSK rebuild disposes outgoing instance buffers and owned materials", () => {
  const ctx = makeCtx();
  build(ctx);
  const first = duskDiorama.meshes.slice();
  const materials = first.map((mesh) => mesh.material);
  build(ctx);
  assert.ok(first.every((mesh) => mesh.disposed));
  assert.ok(materials.every((material) => material.disposed));
  assert.equal(duskDiorama.meshes.length, 2);
  assert.equal(duskDiorama.instances,
    duskDiorama.meshes.reduce((total, mesh) => total + mesh.count, 0));
});

test("DUSK builds the complete landmark families around the playable arena", () => {
  build(makeCtx());
  assert.ok(duskDiorama.features.chapel >= 1);
  assert.ok(duskDiorama.features.gate >= 1);
  assert.ok(duskDiorama.features.graveyard >= 12);
  assert.ok(duskDiorama.features.village >= 4);
  assert.ok(duskDiorama.features.trees >= 12);
  assert.ok(duskDiorama.features.mountains >= 16);
  assert.ok(duskDiorama.features.lanterns >= 8);
  assert.equal(duskDiorama.features.moon, undefined,
    "the block-stack moon must not be emitted into the sky");
  assert.ok(duskDiorama.features.valley >= 4);
  assert.ok(DUSK_ART.worldReach >= 160, "outer landscape must reach the horizon");
});

test("DUSK build writes generation-aware anchors into ctx", () => {
  const ctx = makeCtx();
  ctx.duskAnchors = makeDuskAnchors();
  build(ctx);
  assert.equal(ctx.duskAnchors.gate.n, 1);
  assert.equal(ctx.duskAnchors.gate[0].gen, 0);
  assert.ok(ctx.duskAnchors.chapel.n >= 2);
  assert.ok(ctx.duskAnchors.surfaces.n >= 20);
  assert.ok(ctx.duskAnchors.mist.n >= 2);
});

test("DUSK teardown releases outgoing meshes and resets the live census", () => {
  const ctx = makeCtx();
  build(ctx);
  const outgoing = duskDiorama.meshes.slice();
  const materials = outgoing.map((mesh) => mesh.material);
  disposeDuskDiorama();
  assert.ok(outgoing.every((mesh) => mesh.disposed));
  assert.ok(materials.every((material) => material.disposed));
  assert.equal(duskDiorama.meshes.length, 0);
  assert.equal(duskDiorama.batches.length, 0);
  assert.equal(duskDiorama.instances, 0);
  assert.equal(duskDiorama.built, false);
  build(ctx);
  assert.equal(duskDiorama.built, true);
  assert.equal(duskDiorama.meshes.length, 2);
});
