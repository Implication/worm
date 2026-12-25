import test from "node:test";
import assert from "node:assert/strict";

import { findLeakedDuskBatches, isLeakedDuskBatch } from "../scripts/dusk-cleanup-contract.mjs";

// worm#367 — DUSK-cleanup contract semantics. The dusk-roundtrip lane must
// measure leaked CONTENT, not scene-graph membership: the persistent
// dusk-sandbox-mist pool is added to the scene once at renderer init and is
// never removed (parked hidden + zero-instance outside DUSK for perf), so
// existence alone must not fail the lane. A dusk-* batch that carries
// instances, or is visibly rendered, during a non-DUSK phase IS outgoing
// state and must still fail.

test("zero-instance hidden dusk pool is parked state, not a leak", () => {
  const parked = { name: "dusk-sandbox-mist", count: 0, visible: false };
  const batches = [parked, { name: "cyber-traffic", count: 12, visible: true }];
  assert.deepEqual(findLeakedDuskBatches(batches), []);
  assert.equal(isLeakedDuskBatch(parked), false);
});

test("dusk batch with instances during CYBER is a leak", () => {
  const leak = { name: "dusk-structure", count: 42, visible: false };
  assert.deepEqual(findLeakedDuskBatches([leak]), [leak]);
  assert.equal(isLeakedDuskBatch(leak), true);
});

test("visible dusk pool with instances during CYBER is a leak", () => {
  const leak = { name: "dusk-glow", count: 7, visible: true };
  assert.deepEqual(findLeakedDuskBatches([leak]), [leak]);
});

test("visible dusk pool with zero instances is a leak (exit sweep never ran)", () => {
  // count=0 draws nothing, but a dusk pool still visible during a non-DUSK
  // phase means the theme-exit visibility sweep failed — outgoing state.
  const leak = { name: "dusk-sandbox-mist", count: 0, visible: true };
  assert.deepEqual(findLeakedDuskBatches([leak]), [leak]);
});

test("other themes' persistent pools never trip the dusk filter", () => {
  const batches = [
    { name: "xmas-fairy", count: 120, visible: true },
    { name: "xmas-sand-fairy", count: 0, visible: false },
    { name: "xmas-sand-fairy-halo", count: 0, visible: false },
    { name: "arctic-ridge", count: 5, visible: true },
    { name: "volcano-ash", count: 3, visible: false },
  ];
  assert.deepEqual(findLeakedDuskBatches(batches), []);
});

test("legacy probe shape (no visible field) still detects instance leaks", () => {
  assert.deepEqual(
    findLeakedDuskBatches([{ name: "dusk-hills", count: 9 }]),
    [{ name: "dusk-hills", count: 9 }],
  );
});

test("malformed or missing input never crashes the contract", () => {
  assert.deepEqual(findLeakedDuskBatches(null), []);
  assert.deepEqual(findLeakedDuskBatches(undefined), []);
  assert.equal(isLeakedDuskBatch(null), false);
  assert.equal(isLeakedDuskBatch({}), false);
  assert.equal(isLeakedDuskBatch({ name: "dusk-fog" }), false);
  assert.equal(isLeakedDuskBatch({ name: null, count: 4 }), false);
});