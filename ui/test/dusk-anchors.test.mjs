import assert from "node:assert/strict";
import test from "node:test";

import { makeDuskAnchors } from "../src/decor/dusk-anchors.js";
import * as anchorModule from "../src/decor/dusk-anchors.js";

test("DUSK anchors allocate independent bounded pools", () => {
  const anchors = makeDuskAnchors();
  assert.equal(anchors.gen, 0);
  const names = ["gate", "chapel", "lanterns", "roosts", "willows", "surfaces", "mist"];
  for (const name of names) {
    assert.ok(Array.isArray(anchors[name]), name);
    assert.ok(anchors[name].length > 0, name);
    assert.equal(anchors[name].n, 0, name);
  }
  assert.notEqual(anchors.gate, anchors.chapel);
  assert.notEqual(anchors.surfaces, anchors.mist);
});

test("DUSK anchors write deterministic landmark and surface records", () => {
  const anchors = makeDuskAnchors();
  assert.equal(typeof anchorModule.writeDuskAnchors, "function");
  anchorModule.writeDuskAnchors(anchors);

  assert.equal(anchors.gate.n, 1);
  assert.ok(anchors.gate[0].archY > anchors.gate[0].y);
  assert.ok(anchors.chapel.n >= 2);
  assert.ok(anchors.chapel.some((r) => r.kind === "belltower" && r.towerY > r.y));
  assert.ok(anchors.chapel.some((r) => r.kind === "stainedGlass" && r.glassY > r.y));
  assert.ok(anchors.lanterns.n >= 8);
  assert.ok(anchors.roosts.n >= 4);
  assert.ok(anchors.roosts.slice(0, anchors.roosts.n).every((r) => r.perchY > r.y));
  assert.ok(anchors.willows.n >= 4);
  assert.ok(anchors.willows.slice(0, anchors.willows.n).every((r) => r.canopyY > r.y && r.radius > 0));
  assert.ok(anchors.surfaces.n >= 20);
  assert.ok(anchors.surfaces.slice(0, anchors.surfaces.n).every((r) => r.surfaceY >= r.y && r.w > 0 && r.d > 0));
  assert.ok(anchors.mist.n >= 2);
  assert.ok(anchors.mist.slice(0, anchors.mist.n).every((r) => r.width > 0 && r.depth > 0));
  assert.ok(anchors.valley.n >= 8);
  assert.ok(anchors.valley.slice(0, anchors.valley.n).every((r) => r.id.startsWith("dusk:valley:") && r.glassY > r.y && r.chimneyY > r.glassY));
  assert.ok(anchors.valleyGraveyards.n >= 3);
  assert.ok(anchors.valleyGraveyards.slice(0, anchors.valleyGraveyards.n).every((r) => r.id.startsWith("dusk:valley-grave:") && r.w > 0 && r.d > 0 && r.lanternY > r.y));
  assert.ok(anchors.valleyPaths.n >= 8);
  assert.ok(anchors.valleyPaths.slice(0, anchors.valleyPaths.n).every((r, i) => r.id === `dusk:valley-path:${String(i).padStart(2, "0")}` && r.waypoint === i));
  const firstLantern = anchors.lanterns[0];
  const lastLantern = anchors.lanterns[anchors.lanterns.n - 1];
  assert.ok(firstLantern.z > lastLantern.z, "lantern procession must ascend south-to-north");
  assert.ok(firstLantern.y < lastLantern.y, "lantern procession must climb toward the chapel");

  const ids = Object.values(anchors).flatMap((pool) => Array.isArray(pool)
    ? pool.slice(0, pool.n).map((r) => r.id) : []);
  assert.equal(new Set(ids).size, ids.length);
  const firstIds = ids.join("|");
  anchorModule.writeDuskAnchors(anchors);
  const secondIds = Object.values(anchors).flatMap((pool) => Array.isArray(pool)
    ? pool.slice(0, pool.n).map((r) => r.id) : []);
  assert.equal(secondIds.join("|"), firstIds);
});

test("DUSK anchor reset advances generation and clears inactive records", () => {
  const anchors = makeDuskAnchors();
  assert.equal(typeof anchorModule.resetDuskAnchors, "function");
  anchorModule.writeDuskAnchors(anchors);
  anchorModule.resetDuskAnchors(anchors);
  assert.equal(anchors.gen, 1);
  for (const pool of Object.values(anchors)) {
    if (!Array.isArray(pool)) continue;
    assert.equal(pool.n, 0);
    assert.ok(pool.every((r) => r.id === "" && r.gen === 1));
  }
  anchorModule.writeDuskAnchors(anchors);
  assert.ok(anchors.gate[0].gen === 1);
  assert.ok(anchors.gate[0].id === "dusk:gate:north");
});
