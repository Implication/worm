// Terrain-hash parity gate (worm#65): the headless Rust world (src/world_sim.rs)
// must reproduce the browser world (ui/src/sandbox.js) cell-for-cell. Both
// sides are pinned to ui/test/hash-parity.json — this test recomputes the JS
// side and fails on any drift; the Rust unit tests include the same fixture.
// Fixture regeneration: node ui/test/gen-hash-parity.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hashCell, cellAt, propAt, cellBlocked } from "../src/sandbox.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(readFileSync(join(here, "hash-parity.json"), "utf8"));

test("hash-parity fixture is populated", () => {
  assert.ok(Array.isArray(fixture.vectors));
  assert.ok(fixture.vectors.length > 200, `only ${fixture.vectors.length} vectors`);
});

test("sandbox.js matches the committed hash-parity fixture (Rust port parity)", () => {
  for (const v of fixture.vectors) {
    const cell = cellAt(v.seed, v.x, v.y);
    const prop = propAt(v.seed, v.x, v.y);
    const label = `seed ${v.seed} cell ${v.x},${v.y}`;
    assert.equal(hashCell(v.seed, v.x, v.y), v.hash, `${label} hashCell`);
    assert.equal(cell.solid, v.solid, `${label} solid`);
    assert.equal(cell.variant, v.variant, `${label} variant`);
    assert.equal(prop.kind, v.kind, `${label} prop kind`);
    assert.equal(prop.tint, v.tint, `${label} prop tint`);
    assert.equal(Math.round(prop.h * 255), v.hue, `${label} prop hue`);
    assert.equal(cellBlocked(v.seed, v.x, v.y), v.blocked, `${label} cellBlocked`);
  }
});