import test from "node:test";
import assert from "node:assert/strict";

import {
  VALID_BATCH_KINDS,
  resolvePaletteColor,
  compileBox,
  compilePropMap,
  compileBlueprint,
  emitDbBlueprint,
} from "../src/decor/voxel-blueprint.js";
import { XMAS_ART, allPlacements, TRAIN, doorFrontageViolations, trainCorridorViolations } from "../src/decor/christmas.js";
import { SIMPLE_THEME_BUILDERS } from "../src/decor/simple-themes.js";
import christmasBlueprint from "../src/decor/blueprints/christmas.json" with { type: "json" };
import simpleThemesBlueprint from "../src/decor/blueprints/simple-themes.json" with { type: "json" };

test("resolvePaletteColor resolves palette keys, passes hex literals, and rejects unknown keys", () => {
  const pal = { SNOW: "#f1f5f9", AMBER: "#fbbf24" };
  assert.equal(resolvePaletteColor("SNOW", pal), "#f1f5f9");
  assert.equal(resolvePaletteColor("#123456", pal), "#123456");
  assert.throws(() => resolvePaletteColor("MISSING_KEY", pal), /unknown palette key/i);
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

test("compilePropMap and compileBlueprint support base prop extension and immutability", () => {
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

test("emitDbBlueprint emits exact db() calls with optional emissive parameters", () => {
  const calls = [];
  const db = (...args) => calls.push(args);
  emitDbBlueprint(db, [
    [1, 2, 3, 4, 5, 6, "BASE"],
    [0, 1, 0, 0.5, 0.5, 0.5, "GLOW", "GLOW", 1.8],
  ], { BASE: "#334455", GLOW: "#fbbf24" });
  assert.deepEqual(calls, [
    [1, 2, 3, 4, 5, 6, "#334455"],
    [0, 1, 0, 0.5, 0.5, 0.5, "#fbbf24", "#fbbf24", 1.8],
  ]);
});

test("compiled christmas JSON blueprint preserves exact XMAS_ART, placement counts, and zero violations", () => {
  assert.ok(Object.keys(christmasBlueprint.props).length >= 18);
  assert.equal(christmasBlueprint.train.length, 4);
  assert.equal(christmasBlueprint.solvedTrees.length, 162);

  assert.equal(allPlacements().length, 789);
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

test("compiled simple-themes JSON blueprint preserves exact box counts across all 12 themes", () => {
  const expectedCounts = {
    DESERT: 43,
    DUSK: 19,
    HALLOWEEN: 29,
    THANKSGIVING: 19,
    LUNAR: 25,
    DIWALI: 28,
    NEWYEAR: 12,
    VALENTINE: 58,
    STPATRICK: 19,
    EASTER: 31,
    JULY4: 14,
    MATRIX: 20,
  };
  assert.ok(Object.keys(simpleThemesBlueprint.themes).length === 12);
  for (const [theme, want] of Object.entries(expectedCounts)) {
    const calls = [];
    SIMPLE_THEME_BUILDERS[theme].build({ db: (...a) => calls.push(a) });
    assert.equal(calls.length, want, `${theme} box count mismatch`);
  }
});
