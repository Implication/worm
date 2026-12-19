import test from "node:test";
import assert from "node:assert/strict";

import { selectCapturePlan } from "../scripts/visual-smoke-plan.mjs";

const allCases = [
  "arena-cyber",
  "arena-garden",
  "arena-volcano",
  "sandbox-cyber",
  "sandbox-garden",
  "sandbox-volcano",
  "arena-arctic",
  "sandbox-arctic",
];
const caseSpecs = allCases.map((name) => ({ name }));

test("visual smoke defaults to the single arena-cyber happy path", () => {
  const plan = selectCapturePlan({ caseSpecs });
  assert.deepEqual(plan.cases.map((c) => c.name), ["arena-cyber"]);
  assert.equal(plan.roundTrip, false);
  assert.equal(plan.noiseFloor, false);
});

test("--full preserves the complete visual matrix and diagnostics", () => {
  const plan = selectCapturePlan({ full: true, caseSpecs });
  assert.deepEqual(plan.cases.map((c) => c.name), allCases);
  assert.equal(plan.roundTrip, true);
  assert.equal(plan.noiseFloor, true);
});

test("explicit cases select only the requested captures", () => {
  const plan = selectCapturePlan({ requested: ["sandbox-garden", "roundtrip"], caseSpecs });
  assert.deepEqual(plan.cases.map((c) => c.name), ["sandbox-garden"]);
  assert.equal(plan.roundTrip, true);
  assert.equal(plan.noiseFloor, false);
});

test("invalid or conflicting capture selections fail loudly", () => {
  assert.throws(() => selectCapturePlan({ requested: ["missing"], caseSpecs }), /unknown case/);
  assert.throws(
    () => selectCapturePlan({ full: true, requested: ["arena-cyber"], caseSpecs }),
    /mutually exclusive/,
  );
});
