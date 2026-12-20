import { test } from "node:test";
import assert from "node:assert/strict";

import { build, disposeDuskDiorama, duskDiorama, groundSlabs, rangeRecords, terrainRecords, mountainTemplate, DUSK_ART } from "../src/decor/dusk.js";
import { makeDuskAnchors } from "../src/decor/dusk-anchors.js";
import { ISLAND, duskGroundRise, valleyFloorSlabs } from "../src/decor/dusk-composition.js";
import { CHAPEL, P } from "../src/decor/dusk-tables.js";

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
  dispose() { this.disposed = true; this.disposeCalls = (this.disposeCalls || 0) + 1; }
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
    matrix: {}, updateMatrix() {
      this.matrix = {
        x: this.position.x, y: this.position.y, z: this.position.z,
        rx: this.rotation.x, ry: this.rotation.y, rz: this.rotation.z,
        sx: this.scale.x, sy: this.scale.y, sz: this.scale.z,
      };
    },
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

test("DUSK rolling hill templates are broad and low rather than alpine towers", () => {
  const hill = mountainTemplate(4, 2);
  const top = Math.max(...hill.map((part) => part.y + part.sy));
  assert.ok(top >= 3 && top <= 12, `hill summit must stay in the rolling band (got ${top})`);
  const baseWidth = Math.max(...hill.map((part) => part.sx));
  assert.ok(baseWidth >= top * 1.5, "hill base must be broad enough to avoid a tower silhouette");
  assert.ok(hill.every((part) => part.c !== P.SNOW && part.c !== P.SNOW_L));
});

test("DUSK hill ranges keep an open camera-facing saddle", () => {
  const far = rangeRecords().filter((record) => record.band === 2);
  const saddle = far.filter((record) => record.pass > 0.85);
  const flanks = far.filter((record) => record.pass < 0.05);
  assert.ok(saddle.length > 0 && flanks.length > 0);
  assert.ok(saddle.every((record) => record.heightScale < 0.51));
  const template = mountainTemplate(4, 2);
  assert.ok(template.length >= 5);
  const base = template[0];
  const cap = template[template.length - 1];
  assert.ok(cap.sx < base.sx && cap.sz < base.sz,
    "summits must taper into the broad rolling base");
  for (let i = 1; i < template.length; i++) {
    assert.ok(template[i].y < template[i - 1].y + template[i - 1].sy + 1e-9,
      "hill courses must overlap or touch without floating gaps");
  }
  for (const record of far) {
    assert.ok(record.northness >= 0 && record.northness <= 1);
  }
});

test("DUSK distant skyline leaves headroom above the chapel tower", () => {
  const center = -Math.PI / 2 - 0.66;
  const delta = (angle) => Math.abs(Math.atan2(Math.sin(angle - center), Math.cos(angle - center)));
  const visible = rangeRecords().filter((record) => record.band === 2 && !record.hero
    && delta(Math.atan2(record.z, record.x)) < 0.65);
  assert.ok(visible.length >= 8);
  const summit = (record) => (record.baseY ?? record.y) + Math.max(...mountainTemplate(record.seed, record.band, record.heightScale, record.verticalScale)
    .map((part) => (part.y + part.sy) * record.s));
  const chapelTop = CHAPEL.y + 8.25 * CHAPEL.s;
  assert.ok(Math.max(...visible.map(summit)) < chapelTop * 0.7,
    "distant peaks must stay below the chapel silhouette with visible sky headroom");
  const visibleHeroes = rangeRecords().filter((record) => record.hero
    && delta(Math.atan2(record.z, record.x)) < 0.65);
  assert.ok(visibleHeroes.every((record) => summit(record) < chapelTop),
    "framing hero peaks must stay below the chapel cross tip");
});

test("DUSK side peaks frame the saddle without filling the camera corridor", () => {
  const far = rangeRecords().filter((record) => record.band === 2);
  const summit = (record) => (record.baseY ?? record.y) + Math.max(...mountainTemplate(
    record.seed, record.band, record.heightScale, record.verticalScale,
  ).map((part) => (part.y + part.sy) * record.s));
  const side = far.filter((record) => record.hero);
  assert.equal(side.length, 4);
  assert.ok(Math.max(...side.map(summit)) > 10,
    "outer side peaks must give the wide canvas a layered horizon");
  assert.ok(far.filter((record) => record.pass > 0.85)
    .every((record) => record.verticalScale === 1.35),
  "the camera-facing saddle must remain low");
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

test("DUSK saddle lowers every hill course while retaining the foundation footprint", () => {
  const record = rangeRecords().find((item) => item.band === 2 && item.pass > 0.85);
  const full = mountainTemplate(record.seed, record.band, 1);
  const saddle = mountainTemplate(record.seed, record.band, record.heightScale);
  assert.equal(saddle.length, full.length);
  for (let i = 0; i < full.length; i++) {
    assert.equal(saddle[i].sx, full[i].sx);
    assert.equal(saddle[i].sz, full[i].sz);
    assert.ok(saddle[i].y <= full[i].y);
    assert.ok(saddle[i].sy < full[i].sy, "every hill course must sink into the saddle");
  }
});

test("DUSK mountain ranges root to the actual shallow ground", () => {
  const records = rangeRecords();
  for (const record of records) {
    assert.equal(record.y, ISLAND.valleyY, "every range keeps its valley root");
    assert.ok(Math.abs(record.baseY - (ISLAND.valleyY + duskGroundRise(record.x, record.z))) < 1e-9,
      "each range must meet the ground at its own position");
    assert.ok(record.baseY >= ISLAND.valleyY && record.baseY <= ISLAND.valleyY + 0.18,
      "the ground swell must remain shallow");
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
  const visibleArc = far.filter((record) => !record.hero && delta(Math.atan2(record.z, record.x)) < 0.65);
  assert.ok(visibleArc.length >= 8);
  assert.ok(visibleArc.every((record) => record.heightScale <= 0.41),
    "the camera-facing saddle stays lower than the side peaks");
  assert.ok(far.some((record) => record.pass < 0.05 && record.heightScale > 0.9),
    "distant side peaks must remain for a layered horizon");
});

test("DUSK hill silhouettes use original overlapping mossy forms", () => {
  const template = mountainTemplate(4, 2);
  assert.ok(template.length >= 5);
  assert.ok(template.filter((part) => part.sx > part.sy * 2).length >= 3,
    "broad overlapping forms must create a rolling silhouette");
  assert.ok(template.some((part) => part.c === P.MOSS || part.c === P.MOSS_L));
  assert.ok(template.every((part) => part.c !== P.SNOW && part.c !== P.SNOW_L));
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

test("DUSK build emits one solid landform per terrain hill", () => {
  const ctx = makeCtx();
  build(ctx);
  const hills = ctx.decorGroup.children.find((mesh) => mesh.name === "dusk-hills");
  const records = terrainRecords();
  const expected = records.filter((record) => record.kind === "hill").length
    + records.filter((record) => record.kind === "outcrop").length
    + rangeRecords().length;
  assert.equal(hills.count, expected,
    "stacked courses and rectangular cap slabs must not reach the live hill batch");
});

test("DUSK build emits a separate faceted hill batch", () => {
  const ctx = makeCtx();
  ctx.hillGeometry = { kind: "faceted-hill" };
  build(ctx);
  const hills = ctx.decorGroup.children.find((mesh) => mesh.name === "dusk-hills");
  assert.ok(hills, "faceted hill batch is missing");
  assert.equal(hills.geometry, ctx.hillGeometry);
  assert.ok(hills.count > 0);
});

test("DUSK builds continuous ground in bounded instanced batches", () => {
  const ctx = makeCtx();
  build(ctx);
  assert.equal(duskDiorama.built, true);
  assert.deepEqual(duskDiorama.batches, ["dusk-structure", "dusk-hills", "dusk-glow", "dusk-fog"]);
  assert.ok(duskDiorama.instances >= 100);
  assert.equal(ctx.decorGroup.children.length, 4);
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

test("DUSK continuous floor top meets the valley ground", () => {
  const ctx = makeCtx();
  build(ctx);
  const mesh = ctx.decorGroup.children.find((item) => item.name === "dusk-structure");
  const slab = valleyFloorSlabs()[0];
  const floor = mesh._matrices.find((m) => m.sx === slab.size && m.sy === 3.12);
  assert.ok(floor, "continuous floor instance is missing");
  assert.ok(Math.abs(floor.y + floor.sy / 2 - ISLAND.valleyY) < 1e-9,
    "the floor top must meet the valley ground without covering the approach");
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
  assert.ok([...new Set(materials)].every((material) => material.disposeCalls === 1),
    "shared batch materials must be disposed exactly once");
  assert.equal(duskDiorama.meshes.length, 4);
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

test("DUSK build includes the original fog hillside and haunted detail layers", () => {
  build(makeCtx());
  assert.ok(duskDiorama.features.fogApproach >= 1);
  assert.ok(duskDiorama.features.vegetation >= 40);
  assert.ok(duskDiorama.features.ravens >= 6);
  assert.ok(duskDiorama.features.bareTrees >= 8);
  assert.ok(duskDiorama.batches.includes("dusk-fog"));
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
  assert.equal(duskDiorama.meshes.length, 4);
});

test("DUSK exposes courtyard fencing, valley town life, shadows, polygonOffset, and glowRanges", () => {
  const ctx = makeCtx();
  build(ctx);
  assert.ok(duskDiorama.features.perimeterFences >= 1);
  assert.ok(duskDiorama.features.valleyLife >= 16);
  for (const group of ["stainedGlass", "gateLanterns", "stairLanterns", "cottageWindows", "valleyLamps"]) {
    assert.ok(duskDiorama.glowRanges[group]?.count > 0, `missing glowRange ${group}`);
  }
  const { structureMesh, hillsMesh, glowMesh } = duskDiorama.refs;
  assert.equal(structureMesh.castShadow, true);
  assert.equal(structureMesh.receiveShadow, true);
  assert.equal(structureMesh.material.polygonOffset, true);
  assert.equal(hillsMesh.receiveShadow, true);
  assert.equal(glowMesh.name, "dusk-glow");
  // Verify chapel A-frame roof pitches upward toward the ridge (left +rz, right -rz).
  const chapelRoofSlabs = structureMesh._matrices.filter((m) =>
    Math.abs(Math.abs(m.rz) - 0.52) < 0.01 && m.sx > 5 && m.z > CHAPEL.z - 2 && m.z < CHAPEL.z + 2);
  assert.equal(chapelRoofSlabs.length, 2, "chapel must have 2 pitched roof panels");
  const left = chapelRoofSlabs.find((m) => m.x < CHAPEL.x);
  const right = chapelRoofSlabs.find((m) => m.x > CHAPEL.x);
  assert.ok(left && left.rz > 0, "left chapel roof slope must pitch upward toward center");
  assert.ok(right && right.rz < 0, "right chapel roof slope must pitch upward toward center");
});

test("DUSK crooked gate and perimeter fencing keep the 22x16 playable arena unobstructed", async () => {
  const { crookedGateTemplate, courtyardPerimeterParts, upperTerraceFenceParts } = await import("../src/decor/dusk-gates.js");
  assert.ok(crookedGateTemplate().length >= 40, "crooked archway gate needs piers, scroll arch, cross finial, leaves, and lanterns");
  const fences = [...courtyardPerimeterParts(), ...upperTerraceFenceParts()];
  assert.ok(fences.length >= 120);
  for (const part of fences) {
    assert.ok(Math.abs(part.x) - part.sx / 2 >= 10.5 || Math.abs(part.z) - part.sz / 2 >= 7.5,
      `fence part overlaps arena at ${part.x},${part.z}`);
  }
});

test("DUSK Wave 4 builds cliff dressing, valley hamlet clusters, and satellite graveyards", () => {
  const ctx = makeCtx();
  build(ctx);
  assert.ok(duskDiorama.features.cliffDressing >= 40);
  assert.ok(duskDiorama.features.cliffTalus >= 10);
  assert.ok(duskDiorama.features.valleyHamlet >= 40);
  assert.ok(duskDiorama.features.valleyGraveyards >= 3);
  assert.ok(duskDiorama.features.valleyPaths >= 6);
  assert.equal(duskDiorama.batches.length, 4, "Wave 4 dressing must reuse existing instanced batches");
});
