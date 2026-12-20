import { test } from "node:test";
import assert from "node:assert/strict";

import { surfaceDetailParts, roostParts } from "../src/decor/dusk-detail.js";

const clearOfBoard = (part) => Math.abs(part.x) - part.sx / 2 >= 10.5
  || Math.abs(part.z) - part.sz / 2 >= 7.5;

test("DUSK static detail adds paving, planted edges, and cairns clear of the board", () => {
  const parts = surfaceDetailParts();
  assert.ok(parts.filter((part) => part.kind === "paving").length >= 40);
  assert.ok(parts.filter((part) => part.kind === "grass").length >= 40);
  assert.ok(parts.filter((part) => part.kind === "shrub").length >= 12);
  assert.ok(parts.filter((part) => part.kind === "cairn").length >= 8);
  assert.ok(parts.every(clearOfBoard), "detail must not cover the playable tile field");
  assert.deepEqual(parts, surfaceDetailParts());
});

test("DUSK foreground graves include planted brambles and grass clear of the board", () => {
  const parts = surfaceDetailParts();
  assert.ok(parts.filter((part) => part.kind === "bramble").length >= 4);
  assert.ok(parts.filter((part) => part.kind === "grass" && part.z >= 25).length >= 12);
  assert.ok(parts.every(clearOfBoard), "foreground planting must not cover the playable tile field");
  assert.deepEqual(parts, surfaceDetailParts());
});

test("DUSK roosts include visible raven silhouettes", () => {
  const parts = roostParts();
  assert.ok(parts.filter((part) => part.kind === "raven").length >= 6);
  assert.ok(parts.every((part) => Number.isFinite(part.x) && Number.isFinite(part.y) && Number.isFinite(part.z)));
  assert.deepEqual(parts, roostParts());
});
