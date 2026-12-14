// worm#193 (J6) — GARDEN cedar-site origin + geometry contract.
// The cedar landmark that Arena shows at a fixed board origin must ALSO exist
// in the streamed Sandbox world at ONE reproducible world anchor per (theme,
// seed) — so a roam away evicts it and a return finds the SAME cedar, at the
// SAME cells, already at its current confirmed revision (no installation
// replay). This file locks the I5 site-lifetime contract for GARDEN:
//   1. The geometry contract (centroid / footprint / solid sub-footprint /
//      height / ground plane) is re-derived from the FROZEN art tables
//      (CEDAR_ART + WORKS_ART) — never transcribed by hand.
//   2. The documented transform seats the art (authored against the arena
//      ground plane G = -0.5) onto the sandbox ground with NO floating base,
//      translation-only (the arena composition's orientation is preserved).
//   3. findGardenSite — deterministic per seed, hard-clear (flat + DRY + open
//      under BOTH district presets, independently re-verified), inside the
//      Chebyshev band, with seed variety and the backed-pond-bank framing.
//   4. isGardenSiteArch — the theme/style-override gate.
//   5. Source hygiene — no Math.random (seeded hashed start angle only).
// Scenery only: nothing here reads or feeds gameplay.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  GARDEN_SITE_GROUND, GARDEN_SITE_CENTROID, GARDEN_SITE_FOOTPRINT,
  GARDEN_SITE_SOLID, GARDEN_SITE_HEIGHT, GARDEN_SITE_RADIUS,
  gardenSiteTransform, findGardenSite, isGardenSiteArch,
} from "../src/garden-site.js";
import { CEDAR_ART } from "../src/decor/garden-cedar.js";
import { WORKS_ART } from "../src/decor/garden-works.js";
import { STORM_ART } from "../src/rigs/garden-works.js";
import { resolveArchitecture } from "../src/architecture.js";
import { BAND, bandAt, cellAt, groundYAt } from "../src/sandbox.js";
import { sandboxSkin } from "../src/data.js";

const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const { hw, hh, margin } = GARDEN_SITE_FOOTPRINT;

// The ground-contact filter: a box is ground-supported when its base sits at
// or below the highest ground-level bearing course (the cradle posts at
// yBase 0.20). The next course up (stair treads, yBase 0.40) is structure-
// supported by the footings/stringers below it, so 0.26 separates the two.
const GROUND_BEARING_COURSE = 0.26;

/** Every pose-3 box of the frozen J1 cedar + J2 works, tagged by source. */
function artBoxes(filter) {
  const out = [];
  for (const m of CEDAR_ART.members) {
    if (m.fromPose > 3) continue;
    for (const b of m.boxes) if (b.from <= 3 && filter(b)) out.push({ src: `cedar:${m.id}`, ...b });
  }
  for (const inst of WORKS_ART.installations) {
    for (const b of inst.boxes) if (b.from <= 3 && filter(b)) out.push({ src: `works:${inst.id}`, ...b });
  }
  return out;
}

/** Cell index an art-local offset lands in (cell k covers [k-0.5, k+0.5)). */
const cellOf = (offset) => Math.floor(offset + 0.5);

// ===========================================================================
// 1. Geometry contract — re-derived from the frozen art, never transcribed
// ===========================================================================
test("the ground plane matches the arena composition the art was authored against", () => {
  assert.equal(GARDEN_SITE_GROUND, CEDAR_ART.base.ground,
    "the site ground plane IS the arena ground top (garden-cedar.js G)");
  // Every ground-bearing box bottoms out exactly on the arena ground plane.
  const grounded = artBoxes((b) => b.yBase <= GROUND_BEARING_COURSE);
  assert.ok(grounded.length >= 20, "the frozen art has a substantial ground mass");
  for (const b of grounded) {
    assert.ok(b.yBase >= GARDEN_SITE_GROUND - 1e-9,
      `${b.src} base ${b.yBase} never sinks below the arena ground plane`);
  }
});

test("the centroid is the ground-contact mass centre (re-derived, not transcribed)", () => {
  const grounded = artBoxes((b) => b.yBase <= GROUND_BEARING_COURSE);
  let xmin = Infinity, xmax = -Infinity, zmin = Infinity, zmax = -Infinity;
  for (const b of grounded) {
    xmin = Math.min(xmin, b.x - b.sx / 2); xmax = Math.max(xmax, b.x + b.sx / 2);
    zmin = Math.min(zmin, b.z - b.sz / 2); zmax = Math.max(zmax, b.z + b.sz / 2);
  }
  const cx = (xmin + xmax) / 2, cz = (zmin + zmax) / 2;
  assert.ok(near(GARDEN_SITE_CENTROID.x, cx, 0.01),
    `centroid x ${GARDEN_SITE_CENTROID.x} ≈ derived centre ${cx}`);
  assert.ok(near(GARDEN_SITE_CENTROID.z, cz, 0.01),
    `centroid z ${GARDEN_SITE_CENTROID.z} ≈ derived centre ${cz}`);
});

test("the footprint contains the whole ground-contact mass (continuous + cell coverage)", () => {
  const grounded = artBoxes((b) => b.yBase <= GROUND_BEARING_COURSE);
  let xmin = Infinity, xmax = -Infinity, zmin = Infinity, zmax = -Infinity;
  for (const b of grounded) {
    xmin = Math.min(xmin, b.x - b.sx / 2); xmax = Math.max(xmax, b.x + b.sx / 2);
    zmin = Math.min(zmin, b.z - b.sz / 2); zmax = Math.max(zmax, b.z + b.sz / 2);
  }
  // Continuous containment: the footprint box covers every ground-bearing box.
  assert.ok(xmin >= GARDEN_SITE_CENTROID.x - hw, `ground x-min ${xmin} inside footprint (${GARDEN_SITE_CENTROID.x - hw})`);
  assert.ok(xmax <= GARDEN_SITE_CENTROID.x + hw, `ground x-max ${xmax} inside footprint (${GARDEN_SITE_CENTROID.x + hw})`);
  assert.ok(zmin >= GARDEN_SITE_CENTROID.z - hh, `ground z-min ${zmin} inside footprint (${GARDEN_SITE_CENTROID.z - hh})`);
  assert.ok(zmax <= GARDEN_SITE_CENTROID.z + hh, `ground z-max ${zmax} inside footprint (${GARDEN_SITE_CENTROID.z + hh})`);
  // Cell coverage: every ground-bearing box lands inside the scanned cells.
  for (const b of grounded) {
    const dx0 = cellOf(b.x - b.sx / 2 - GARDEN_SITE_CENTROID.x);
    const dx1 = cellOf(b.x + b.sx / 2 - GARDEN_SITE_CENTROID.x);
    const dz0 = cellOf(b.z - b.sz / 2 - GARDEN_SITE_CENTROID.z);
    const dz1 = cellOf(b.z + b.sz / 2 - GARDEN_SITE_CENTROID.z);
    assert.ok(dx0 >= -hw && dx1 <= hw, `${b.src} x cells [${dx0},${dx1}] inside ±${hw}`);
    assert.ok(dz0 >= -hh && dz1 <= hh, `${b.src} z cells [${dz0},${dz1}] inside ±${hh}`);
  }
  // The solid sub-footprint is a subset of the full footprint.
  assert.ok(GARDEN_SITE_SOLID.dx0 >= -hw && GARDEN_SITE_SOLID.dx1 <= hw, "solid x within footprint");
  assert.ok(GARDEN_SITE_SOLID.dz0 >= -hh && GARDEN_SITE_SOLID.dz1 <= hh, "solid z within footprint");
});

test("the storm ground light-pools ride inside the scanned footprint cells", () => {
  // The amber pools lie ON the ground (yBase ≈ G) — their cells are scanned
  // ground, so they can never float over unscanned terrain.
  for (const b of STORM_ART.amberPools) {
    const dx = cellOf(b.x - GARDEN_SITE_CENTROID.x);
    const dz = cellOf(b.z - GARDEN_SITE_CENTROID.z);
    assert.ok(dx >= GARDEN_SITE_SOLID.dx0 && dx <= GARDEN_SITE_SOLID.dx1,
      `pool (${b.x},${b.z}) x-cell ${dx} inside solid [${GARDEN_SITE_SOLID.dx0},${GARDEN_SITE_SOLID.dx1}]`);
    assert.ok(dz >= GARDEN_SITE_SOLID.dz0 && dz <= GARDEN_SITE_SOLID.dz1,
      `pool (${b.x},${b.z}) z-cell ${dz} inside solid [${GARDEN_SITE_SOLID.dz0},${GARDEN_SITE_SOLID.dz1}]`);
    assert.ok(near(b.yBase, GARDEN_SITE_GROUND + 0.02, 0.03),
      "the pools lie on the ground plane (same 0.02 riding convention as the arena)");
  }
});

test("the cutaway height covers the crown above the reseated ground plane", () => {
  // Measured crown-spray top + the declared crown envelope, both through the
  // +0.5 reseat shift, must fit under the cutaway AABB height.
  let top = -Infinity;
  for (const m of CEDAR_ART.members) {
    if (m.fromPose > 3) continue;
    for (const b of m.boxes) if (b.from <= 3) top = Math.max(top, b.yBase + b.sy);
  }
  // Both the measured top and the declared envelope are ART-LOCAL (authored
  // against the arena ground plane) — compare them directly; the reseat shift
  // applies only to the height checks below.
  assert.ok(top <= CEDAR_ART.crown.y1 + 1e-9,
    "the measured top never exceeds the declared crown envelope");
  assert.ok(CEDAR_ART.crown.y1 - GARDEN_SITE_GROUND <= GARDEN_SITE_HEIGHT,
    `crown envelope ${CEDAR_ART.crown.y1 - GARDEN_SITE_GROUND} above ground fits the height ${GARDEN_SITE_HEIGHT}`);
  assert.ok(top - GARDEN_SITE_GROUND <= GARDEN_SITE_HEIGHT,
    `measured crown top ${top - GARDEN_SITE_GROUND} fits the height ${GARDEN_SITE_HEIGHT}`);
});

// ===========================================================================
// 2. The documented transform — translation-only, ground plane reseated
// ===========================================================================
test("gardenSiteTransform seats the art ground plane on the anchor ground (no floating base)", () => {
  const anchor = { x: 40, y: 50, gy: 0.28 };
  const t = gardenSiteTransform(anchor, 10, 20);
  // The art is authored against the arena ground plane (G = -0.5); the
  // transform maps that plane onto the anchor's sandbox ground height.
  assert.ok(near(t.y + GARDEN_SITE_GROUND, anchor.gy),
    `art ground plane ${GARDEN_SITE_GROUND} maps onto gy ${anchor.gy} (got ${t.y})`);
  // Translation-only: the art-local centroid lands exactly on the anchor.
  assert.ok(near(t.x, anchor.x - 10 - GARDEN_SITE_CENTROID.x), "x = anchor.x - cx - centroid.x");
  assert.ok(near(t.z, anchor.y - 20 - GARDEN_SITE_CENTROID.z), "z = anchor.y - cz - centroid.z");
  // Orientation is preserved (no rotation/scale in the transform): the pond
  // side (art -z) maps to the cell -y side — the waterline elements face the
  // scanned pond-side ring.
  const pondPointZ = anchor.y - 20 + (GARDEN_SITE_CENTROID.z - 1 - GARDEN_SITE_CENTROID.z);
  assert.ok(near(pondPointZ, t.z + GARDEN_SITE_CENTROID.z - 1),
    "art -z maps to world -z (cell -y) — the arena composition's orientation survives");
});

// ===========================================================================
// 3. findGardenSite — deterministic, hard-clear, backed-pond-bank framed
// ===========================================================================
const GARDEN_ARCH = resolveArchitecture("GARDEN", null);
const SEEDS = [1337, 42, 7, 999999, 20261213];

test("findGardenSite is deterministic per (theme, seed) and never uses a system RNG", () => {
  for (const seed of SEEDS) {
    const a = findGardenSite({ theme: "GARDEN", seed, arch: GARDEN_ARCH });
    const b = findGardenSite({ theme: "GARDEN", seed, arch: GARDEN_ARCH });
    assert.deepEqual({ x: a.x, y: a.y, gy: a.gy }, { x: b.x, y: b.y, gy: b.gy }, `seed ${seed} reproducible`);
  }
});

test("findGardenSite finds a hard-clear anchor inside the band (flat + dry + open, re-verified)", () => {
  const strata = sandboxSkin("GARDEN").groundY;
  for (const seed of SEEDS) {
    const s = findGardenSite({ theme: "GARDEN", seed, arch: GARDEN_ARCH });
    assert.equal(s.ok, true, `seed ${seed}: a hard-clear candidate exists`);
    assert.notEqual(s.reason, "fallback", `seed ${seed}: not a degenerate fallback`);
    assert.ok(["framed", "placed"].includes(s.reason), `seed ${seed}: reason is framed/placed (${s.reason})`);
    const cheb = Math.max(Math.abs(s.x), Math.abs(s.y));
    assert.ok(cheb >= GARDEN_SITE_RADIUS.min, `seed ${seed}: anchor at Chebyshev ${cheb} >= band min ${GARDEN_SITE_RADIUS.min}`);
    assert.ok(cheb <= GARDEN_SITE_RADIUS.max, `seed ${seed}: anchor inside the band max ${GARDEN_SITE_RADIUS.max}`);
    assert.ok(Number.isFinite(s.gy), `seed ${seed}: finite ground height`);
    // Independent re-verification of the HARD gates over EVERY solid cell:
    // flat (no floating base), dry (no pond under the ground mass), and open
    // under BOTH district presets (no interpenetration with a block or kit).
    for (let dx = GARDEN_SITE_SOLID.dx0; dx <= GARDEN_SITE_SOLID.dx1; dx++) {
      for (let dz = GARDEN_SITE_SOLID.dz0; dz <= GARDEN_SITE_SOLID.dz1; dz++) {
        const x = s.x + dx, y = s.y + dz;
        assert.equal(groundYAt(seed, x, y, strata), s.gy,
          `seed ${seed}: flat ground at offset (${dx},${dz})`);
        assert.notEqual(bandAt(seed, x, y, strata), BAND.WATER,
          `seed ${seed}: solid cell (${dx},${dz}) is dry bank (never pond)`);
        for (const preset of ["MAZE", "CLEAR"]) {
          const cell = cellAt(seed, x, y, null, preset, GARDEN_ARCH, null);
          assert.equal(cell.solid, false, `seed ${seed}: solid cell (${dx},${dz}) open under ${preset}`);
        }
      }
    }
  }
});

test("findGardenSite frames a backed pond bank when the ring has pond-side water", () => {
  const strata = sandboxSkin("GARDEN").groundY;
  let framed = 0;
  for (const seed of SEEDS) {
    const s = findGardenSite({ theme: "GARDEN", seed, arch: GARDEN_ARCH });
    if (s.reason !== "framed") continue;
    framed++;
    assert.equal(s.adjacentPond, true, `seed ${seed}: framed implies adjacentPond`);
    // Independently re-verify: a WATER-band cell exists in the margin ring on
    // the pond side (art -z = cell -y), outside the footprint itself.
    let pond = false;
    for (let dx = -hw - margin; dx <= hw + margin && !pond; dx++) {
      for (let dz = -hh - margin; dz <= hh + margin && !pond; dz++) {
        if (Math.abs(dx) <= hw && Math.abs(dz) <= hh) continue;
        if (dz < 0 && bandAt(seed, s.x + dx, s.y + dz, strata) === BAND.WATER) pond = true;
      }
    }
    assert.ok(pond, `seed ${seed}: the framed anchor really has pond-side water in its ring`);
  }
  assert.ok(framed >= 1, "at least one test seed frames a backed pond bank");
});

test("findGardenSite varies across seeds (not one anchor everywhere)", () => {
  const anchors = SEEDS.map((seed) => {
    const s = findGardenSite({ theme: "GARDEN", seed, arch: GARDEN_ARCH });
    return `${s.x},${s.y}`;
  });
  assert.ok(new Set(anchors).size >= 2, `seeds land on varied anchors (${anchors.join(" | ")})`);
});

// ===========================================================================
// 4. isGardenSiteArch — the theme/style-override gate
// ===========================================================================
test("isGardenSiteArch accepts only the resolved GARDEN spec", () => {
  assert.equal(isGardenSiteArch({ id: "GARDEN" }), true);
  assert.equal(isGardenSiteArch(GARDEN_ARCH), true, "the real GARDEN architecture passes");
  assert.equal(isGardenSiteArch({ id: "CYBER" }), false);
  assert.equal(isGardenSiteArch({ id: "GARDEN_VARIANT" }), false, "a style-override id is rejected");
  assert.equal(isGardenSiteArch({}), false);
  assert.equal(isGardenSiteArch(null), false);
  assert.equal(isGardenSiteArch(undefined), false);
  assert.equal(isGardenSiteArch("GARDEN"), false, "a bare string is not a resolved spec");
});

// ===========================================================================
// 5. Source hygiene — seeded RNG only (reproducible anchors)
// ===========================================================================
test("garden-site.js source hygiene — no Math.random (seeded hashed start angle only)", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/garden-site.js", import.meta.url)), "utf8");
  assert.ok(!/Math\.random/.test(src), "the anchor scan must never read a system RNG");
});