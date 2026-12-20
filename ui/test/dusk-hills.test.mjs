import { test } from "node:test";
import assert from "node:assert/strict";

import { hillTemplate, fogApproachParts, fogBankParts } from "../src/decor/dusk-hills.js";
import { P } from "../src/decor/dusk-tables.js";
import { insideIsland } from "../src/decor/dusk-composition.js";

test("DUSK hills are broad rolling forms, not alpine snow stacks", () => {
  const parts = hillTemplate(4, 2);
  assert.ok(parts.length >= 5);
  assert.deepEqual(parts, hillTemplate(4, 2));
  const top = Math.max(...parts.map((part) => part.y + part.sy));
  assert.ok(top >= 3 && top <= 10, `rolling hill height should stay low (got ${top})`);
  assert.ok(parts[0].sx >= 6, "hill foundation must be broad");
  assert.ok(parts.some((part) => part.c === P.MOSS || part.c === P.MOSS_D || part.c === P.MOSS_L));
  assert.ok(parts.every((part) => part.c !== P.SNOW && part.c !== P.SNOW_L));
});

test("DUSK hill tiers are tagged for faceted geometry", () => {
  const parts = hillTemplate(4, 2);
  assert.ok(parts.length >= 5);
  assert.ok(parts.every((part) => part.shape === "hill"));
});

test("DUSK hill courses collapse into one solid mossy landform", async () => {
  const { collapseHillTemplate } = await import("../src/decor/dusk-hills.js");
  assert.equal(typeof collapseHillTemplate, "function");
  const landform = collapseHillTemplate(hillTemplate(4, 2));
  assert.equal(landform.length, 1);
  assert.equal(landform[0].shape, "hill");
  assert.ok(landform[0].sy >= 3, "the landform must retain the full hill height");
  assert.ok(landform[0].c === P.MOSS || landform[0].c === P.MOSS_L || landform[0].c === P.MOSS_D);
  assert.ok(landform[0].sx >= 6 && landform[0].sz >= 4, "the landform must keep a broad footprint");
});

test("DUSK hill geometry is a rounded faceted mound", async () => {
  const { createDuskHillGeometry } = await import("../src/decor/dusk-hills.js");
  assert.equal(typeof createDuskHillGeometry, "function");
  class Position {
    constructor() {
      this.points = [
        { x: 0.5, y: -0.5, z: 0 },
        { x: 0.5, y: 0, z: 0 },
        { x: 0.5, y: 0.5, z: 0 },
      ];
    }
    get count() { return this.points.length; }
    getX(i) { return this.points[i].x; }
    getY(i) { return this.points[i].y; }
    getZ(i) { return this.points[i].z; }
    setX(i, value) { this.points[i].x = value; }
    setZ(i, value) { this.points[i].z = value; }
  }
  class CylinderGeometry {
    constructor(radiusTop, radiusBottom, height, radialSegments, heightSegments) {
      this.parameters = { radiusTop, radiusBottom, height, radialSegments, heightSegments };
      this.attributes = { position: new Position() };
    }
    computeVertexNormals() { this.normalsComputed = true; }
  }
  const geometry = createDuskHillGeometry({ CylinderGeometry });
  assert.equal(geometry.parameters.radialSegments, 10);
  assert.equal(geometry.parameters.heightSegments, 6);
  assert.equal(geometry.normalsComputed, true);
  const position = geometry.attributes.position;
  assert.ok(Math.abs(position.getX(0)) > 0.4, "the base must stay broad");
  assert.ok(Math.abs(position.getX(1)) > 0.4, "the middle must remain broad and rolling");
  assert.ok(Math.abs(position.getX(2)) > 0.02 && Math.abs(position.getX(2)) < 0.15,
    "the summit needs a small rounded crown, not a needle point");
  assert.ok(Math.abs(position.getX(0)) !== Math.abs(position.getX(1)),
    "multi-ridge shoulder modulation should break smooth dome symmetry");
});

test("DUSK fog approach connects a paved path to stairs at the island edge", () => {
  const parts = fogApproachParts();
  const path = parts.filter((part) => part.kind === "path");
  const stairs = parts.filter((part) => part.kind === "stair");
  assert.ok(path.length >= 12, "the approach needs a readable path");
  assert.ok(stairs.length >= 8, "the hillside needs separate stair treads");
  assert.ok(parts.every((part) => !insideIsland(part.x, part.z)),
    "the approach must stay outside the island and playable board");
  assert.ok(Math.min(...parts.map((part) => Math.hypot(part.x, part.z))) >= 35,
    "the approach must begin at the island edge");
  const treads = parts.filter((part) => part.kind === "stairTread");
  assert.ok(Math.max(...treads.map((part) => part.y)) > -0.1,
    "the top tread must meet the island surface");
  assert.ok(Math.min(...treads.map((part) => part.y)) < -13,
    "the bottom tread must meet the valley floor");
  assert.ok(Math.max(...stairs.map((part) => part.y + part.sy))
    - Math.min(...stairs.map((part) => part.y)) > 2,
  "stair treads must climb the hillside");
  assert.ok(parts.some((part) => part.kind === "lantern" && part.glow));
  assert.ok(parts.some((part) => part.kind === "curb"), "stairs need stone side curbs");
  const sortedTreads = treads.slice().sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
  assert.ok(sortedTreads[0].y > -0.1, "innermost tread at cliff edge must sit at island height");
  assert.ok(sortedTreads[sortedTreads.length - 1].y < -13.5, "outermost tread must descend to valley floor");
  assert.deepEqual(parts, fogApproachParts());
});

test("DUSK fog banks stay low and outside the island", () => {
  const banks = fogBankParts();
  assert.ok(banks.length >= 16);
  assert.ok(banks.every((bank) => Math.hypot(bank.x, bank.z) >= 48));
  assert.ok(banks.every((bank) => bank.sy <= 1.2));
  assert.ok(banks.some((bank) => bank.y > -10));
  assert.deepEqual(banks, fogBankParts());
});
