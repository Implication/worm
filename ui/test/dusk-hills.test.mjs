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
