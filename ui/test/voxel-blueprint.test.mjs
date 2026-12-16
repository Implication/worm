import test from "node:test";
import assert from "node:assert/strict";
import city from "../src/decor/blueprints/cyber.json" with { type: "json" };

import {
  VALID_BATCH_KINDS,
  resolvePaletteColor,
  compileBox,
  placeBox,
  compilePropMap,
  compileBlueprint,
} from "../src/decor/voxel-blueprint.js";
import { XMAS_ART, allPlacements, TRAIN, doorFrontageViolations, trainCorridorViolations } from "../src/decor/christmas.js";
import christmasBlueprint from "../src/decor/blueprints/christmas.json" with { type: "json" };

test("resolvePaletteColor resolves palette keys, passes hex literals, and rejects unknown keys", () => {
  const pal = { SNOW: "#f1f5f9", AMBER: "#fbbf24" };
  assert.equal(resolvePaletteColor("SNOW", pal), "#f1f5f9");
  assert.equal(resolvePaletteColor("#123456", pal), "#123456");
  assert.throws(() => resolvePaletteColor("MISSING_KEY", pal), /unknown palette key/i);
  assert.throws(() => resolvePaletteColor("", pal), /invalid voxel color/i);
  assert.throws(() => resolvePaletteColor(42, pal), /invalid voxel color/i);
});

test("compileBox expands compact tuples with ground offset and strict batch-kind validation", () => {
  const pal = { SNOW: "#f1f5f9", AMBER: "#fbbf24" };
  const solid = compileBox([1, 2, 3, 4, 5, 6, "SNOW"], pal, { groundY: 0.5 });
  assert.deepEqual(solid, { x: 1, y: 2.5, z: 3, sx: 4, sy: 5, sz: 6, c: "#f1f5f9", k: "s" });

  const glow = compileBox([0, 1, 2, 0.5, 0.5, 0.5, "AMBER", "g"], pal);
  assert.deepEqual(glow, { x: 0, y: 1, z: 2, sx: 0.5, sy: 0.5, sz: 0.5, c: "#fbbf24", k: "g" });

  assert.throws(() => compileBox([0, 0, 0, 1, 1, 1, "SNOW", "z"], pal), /invalid batch kind/i);
  assert.ok(VALID_BATCH_KINDS.has("s") && VALID_BATCH_KINDS.has("g") && VALID_BATCH_KINDS.has("i"));
});

test("compileBox rejects malformed tuples: wrong length, non-finite geometry, bad kinds", () => {
  const pal = { SNOW: "#f1f5f9" };

  assert.throws(() => compileBox([1, "bad", 3, 4, 5, 6, "#abc", false], pal), /tuple\[1\]/);
  assert.throws(() => compileBox([1, 2, 3, 4, 5, 6], pal), /length/);
  assert.throws(() => compileBox([1, 2, 3, 4, 5, 6, "SNOW", "g", "extra"], pal), /length/);
  assert.throws(() => compileBox([NaN, 0, 0, 1, 1, 1, "SNOW"], pal), /tuple\[0\]/);
  assert.throws(() => compileBox([0, Infinity, 0, 1, 1, 1, "SNOW"], pal), /tuple\[1\]/);
  assert.throws(() => compileBox([0, 0, 0, "1", 1, 1, "SNOW"], pal), /tuple\[3\]/);
  assert.throws(() => compileBox([0, 0, 0, 1, 1, 1, "SNOW", 7], pal), /invalid batch kind/i);
  assert.throws(() => compileBox([0, 0, 0, 1, 1, 1, "SNOW", null], pal), /invalid batch kind/i);
});

test("blueprint kinds can narrow but never extend the supported batches", () => {
  const props = { bad: [[0, 0, 0, 1, 1, 1, "#fff", "z"]] };
  assert.throws(() => compileBlueprint({ allowedKinds: ["z"], props }), /invalid batch kind/);
  assert.throws(() => compileBox([0, 0, 0, 1, 1, 1, "#oops"]), /invalid voxel color/);
});

test("compilePropMap and compileBlueprint support base prop extension", () => {
  const compiled = compileBlueprint({
    groundY: 0,
    palette: { WOOD: "#6b442a", SNOW: "#f1f5f9" },
    props: {
      base: [[0, 0, 0, 2, 2, 2, "WOOD"]],
      derived: { extend: "base", boxes: [[0, 2, 0, 2.2, 0.2, 2.2, "SNOW"]] },
    },
  });
  assert.equal(compiled.props.base.length, 1);
  assert.equal(compiled.props.derived.length, 2);
  assert.equal(compiled.props.derived[0].c, "#6b442a");
  assert.equal(compiled.props.derived[1].c, "#f1f5f9");

  assert.throws(
    () => compilePropMap({ bad: { extend: "nope", boxes: [] } }, { WOOD: "#6b442a" }),
    /unknown base prop/i,
  );
});

test("compilePropMap memoizes own properties and rejects cycles and prototype pollution", () => {

  assert.throws(
    () => compilePropMap({ a: { extend: "toString", boxes: [] } }, {}),
    /unknown base prop/i,
  );
  assert.throws(
    () => compilePropMap({ b: { extend: "constructor", boxes: [] } }, {}),
    /unknown base prop/i,
  );

  assert.throws(
    () => compilePropMap({
      a: { extend: "b", boxes: [] },
      b: { extend: "a", boxes: [] },
    }, {}),
    /cyclic prop extend/i,
  );

  const out = compilePropMap({
    base: [[0, 0, 0, 1, 1, 1, "#fff"]],
    derived: { extend: "base", boxes: [] },
  }, {});
  assert.equal(out.derived.length, 1);
  assert.deepEqual(out.derived, out.base);
});

test("compiled christmas JSON blueprint preserves exact XMAS_ART, placement counts, and zero violations", () => {
  assert.ok(Object.keys(christmasBlueprint.props).length >= 18);
  assert.equal(christmasBlueprint.train.length, 4);
  assert.equal(christmasBlueprint.solvedTrees.length, 162);

  // 789 baseline + 40 issue #305 additions (18 gifts, 10 candy canes,
  // 2 toy benches, 5 reindeer, 5 festoon runs).
  assert.equal(allPlacements().length, 829);
  assert.equal(TRAIN.length, 4);
  assert.equal(XMAS_ART.fir.tip, 8.096);
  assert.equal(XMAS_ART.fir.starY, 8.625);
  assert.equal(XMAS_ART.station.deckY, 0.5);
  assert.equal(XMAS_ART.station.canopyY, 2.5);
  assert.equal(XMAS_ART.counts.chalet, 4);
  assert.equal(XMAS_ART.counts.fir, 77);
  assert.equal(XMAS_ART.counts.sleeper, 231);
  assert.equal(doorFrontageViolations().length, 0);
  assert.equal(trainCorridorViolations().length, 0);
});

test("christmas.json blueprint kinds stay inside the declared allowedKinds", () => {
  const allowed = new Set(christmasBlueprint.allowedKinds);
  const scan = (tuples, where) => {
    for (const t of tuples) {
      const k = t.length > 7 ? t[7] : "s";
      assert.ok(allowed.has(k), `${where}: kind ${JSON.stringify(k)} not in allowedKinds`);
    }
  };
  for (const [name, spec] of Object.entries(christmasBlueprint.props)) {
    if (Array.isArray(spec)) scan(spec, `props.${name}`);
    else scan(spec.boxes || [], `props.${name}`);
  }
});

test("placement applies yaw, uniform scale and an instance tint without mutating the prop", () => {
  const box = compileBox([1, 2, 3, 4, 5, 6, "#abc", "i"]);
  const placed = placeBox(box, 10, 20, Math.PI / 2, 2, "#123456");
  assert.deepEqual(placed, { x: 16, y: 4, z: 18, sx: 8, sy: 10, sz: 12, c: "#123456", ry: Math.PI / 2 });
  assert.equal(box.c, "#abc");
  assert.equal(box.k, "i");
});

test("CYBER placements retain tower bounds, signage, and street geometry", () => {
  assert.deepEqual(Object.fromEntries(Object.entries(city).map(([k, rows]) => [k, rows.length])), {
    lowRises: 22, towers: 10, holoSigns: 3, adScreens: 3, signs: 5, vendMachines: 4, kiosks: 3, landmarks: 6, streets: 5,
  });
  assert.deepEqual(city.lowRises[0], [-15.3, -4.8, 2, 2.6]);
  assert.deepEqual(city.towers[9], [-21, 3.5, 2.4, 5.5]);
  assert.deepEqual(city.signs[4], [9, 1.4, 3.6, "#ec4899", 1.4, false]);
  assert.deepEqual(city.streets[1], [0, -10.9, 43, 0.05, 1.7]);
  assert.equal(Math.min(...city.towers.map(([x, , w]) => x - w / 2)), -23.1);
  assert.equal(Math.max(...city.towers.map(([, , , h]) => h)), 12);
});
