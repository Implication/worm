// worm#194 (K5 under #171/#118) — VOLCANO headland site contract.
// The headland is the SANDBOX sibling of the Arena's curved shore: ONE
// reproducible world-space anchor per (theme, seed) carrying the reviewed K1
// shore art (volcano-seasons buildShore, scoped) + the K4 coast beacon lamp
// line, reseat-ed onto a streamed-island window cell with separate ownership.
// These tests lock the site-lifetime contract the issue demands:
//   * the geometry contract is DERIVED from the frozen art (never transcribed)
//   * the transform is translation-only with a documented ground reseat
//   * findVolcanoHeadland is deterministic per (theme, seed), hard-clear at
//     the seat core, seaward-framed when the band allows, and never reads a
//     system RNG
//   * the arch gate rejects a nonmatching style (theme/style override gates)
//   * the frozen shore pose is a scoped reuse of buildShore (counts + tags +
//     yaw locked; beacon posts excluded — the rig owns the lamp line)
// Scenery only: nothing here reads the worm, and no terrain/sim function
// changed (hash parity untouched).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  VOLCANO_SEASONS, DEFAULT_VOLCANO_SEASON, VOLCANO_BEACON_SOCKETS,
  volcanoHeadlandShore, resolveVolcanoSeason,
} from "../src/volcano-seasons.js";
import {
  VOLCANO_HEADLAND_GROUND, VOLCANO_HEADLAND_CENTROID, VOLCANO_HEADLAND_FOOTPRINT,
  VOLCANO_HEADLAND_SOLID, VOLCANO_HEADLAND_CORE, VOLCANO_HEADLAND_RADIUS,
  VOLCANO_HEADLAND_HEIGHT, VOLCANO_HEADLAND_POST, VOLCANO_HEADLAND_LAMP,
  volcanoHeadlandTransform, isVolcanoHeadlandArch, findVolcanoHeadland,
} from "../src/volcano-headland.js";
import {
  BAND, bandAt, cellAt, groundYAt, islandCrossing,
} from "../src/sandbox.js";
import { resolveArchitecture } from "../src/architecture.js";
import { sandboxSkin } from "../src/data.js";

const STRATA = sandboxSkin("VOLCANO").groundY;
const PRESETS = ["MAZE", "CLEAR"];
const VOLCANO_ARCH = resolveArchitecture("VOLCANO", null);

// cellOf: the sibling convention — cell k covers [k-0.5, k+0.5).
const cellOf = (v) => Math.floor(v + 0.5);

// ---- 1. The frozen shore pose: a scoped reuse of the reviewed buildShore ----

test("volcanoHeadlandShore is frozen, cached, and season-validated", () => {
  for (const s of VOLCANO_SEASONS) {
    const a = volcanoHeadlandShore(s);
    const b = volcanoHeadlandShore(s);
    assert.equal(a, b, `${s}: the pose is cached (same reference)`);
    assert.ok(Object.isFrozen(a), `${s}: the pose is frozen`);
    assert.equal(a.season, s);
  }
  assert.throws(() => volcanoHeadlandShore("NOT_A_SEASON"), RangeError);
  assert.throws(() => volcanoHeadlandShore(null), RangeError);
});

test("the shore pose locks the reviewed buildShore record counts per season", () => {
  // SPRING: 6 beach + 4 skirts + gapSlab = 11; SUMMER: same (no seasonal
  // course); AUTUMN: + 8 lobe = 19; WINTER: + 4 steps + 8 lobe = 23.
  const expected = {
    SPRING_RUNOFF: { stones: 11, foams: 6 },
    SUMMER_PRESSURE: { stones: 11, foams: 4 },
    AUTUMN_OVERFLOW: { stones: 19, foams: 7 },
    WINTER_CRUST: { stones: 23, foams: 5 },
  };
  for (const s of VOLCANO_SEASONS) {
    const p = volcanoHeadlandShore(s);
    assert.equal(p.stones.length, expected[s].stones, `${s}: stone count`);
    assert.equal(p.foams.length, expected[s].foams, `${s}: foam count`);
  }
});

test("the shore pose carries the K4 coast lamp line and never beacon posts", () => {
  const coast = VOLCANO_BEACON_SOCKETS.filter((s) => s.line === "coast");
  for (const s of VOLCANO_SEASONS) {
    const p = volcanoHeadlandShore(s);
    assert.equal(p.lamps.length, coast.length, `${s}: one lamp per coast socket`);
    for (let i = 0; i < coast.length; i++) {
      assert.equal(p.lamps[i].x, coast[i].x);
      assert.equal(p.lamps[i].y, coast[i].y);
      assert.equal(p.lamps[i].z, coast[i].z);
    }
    // The rig owns the beacon POSTS (permanent, every season) — the winter
    // buildWinterBeacons beaconPost stones must NEVER leak into the pose.
    for (const r of p.stones) assert.notEqual(r.tag, "beaconPost", `${s}: no double posts`);
  }
});

test("every shore record is yaw-0 translation-only art with base-Y semantics", () => {
  for (const s of VOLCANO_SEASONS) {
    const p = volcanoHeadlandShore(s);
    const tags = new Set();
    for (const r of p.stones) {
      assert.equal(r.yaw, 0, `${s}: stone yaw`);
      assert.equal(typeof r.color, "string", `${s}: stone color`);
      tags.add(r.tag);
    }
    for (const f of p.foams) {
      assert.equal(f.yaw, 0, `${s}: foam yaw`);
      assert.equal(f.sy, 0.06, `${s}: foam slab height`);
      tags.add(f.tag);
    }
    // Scoped reuse: beach/skirts + seasonal steps/lobes + the inlet slab.
    for (const t of tags) {
      assert.ok(["beach", "step", "lobe", "gapSlab", "foamArc"].includes(t), `${s}: tag ${t}`);
    }
    assert.ok(tags.has("gapSlab"), `${s}: the quiet inlet slab is part of the headland`);
    assert.ok(tags.has("beach"), `${s}: the beach arc is part of the headland`);
  }
});

// ---- 2. The geometry contract is DERIVED from the frozen art ---------------

test("GROUND is the shelf seating plane the art was authored against", () => {
  // The coast sockets seat at SHELF_TOP; the beach top course seats at
  // SHELF_TOP - 0.1 with sy 0.12 (top face SHELF_TOP + 0.02 — seated into
  // the shelf). The reseat maps this plane onto the anchor ground.
  const coast = VOLCANO_BEACON_SOCKETS.find((s) => s.line === "coast");
  assert.equal(VOLCANO_HEADLAND_GROUND, coast.y, "GROUND === coast socket y");
  const beach = volcanoHeadlandShore(DEFAULT_VOLCANO_SEASON).stones.find((r) => r.tag === "beach" && r.y >= 0);
  assert.equal(beach.y, VOLCANO_HEADLAND_GROUND - 0.1, "beach course seats at GROUND - 0.1");
});

test("CENTROID is re-derived from the ground-contact mass (beach + posts)", () => {
  // The permanent ground-contact course: top beach stones (tag "beach",
  // base >= 0 — skirts descend below) + the coast beacon posts (0.14 sq).
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const consider = (x, z, hx, hz) => {
    minX = Math.min(minX, x - hx); maxX = Math.max(maxX, x + hx);
    minZ = Math.min(minZ, z - hz); maxZ = Math.max(maxZ, z + hz);
  };
  for (const s of VOLCANO_SEASONS) {
    const p = volcanoHeadlandShore(s);
    for (const r of p.stones) if (r.tag === "beach" && r.y >= 0) consider(r.x, r.z, r.sx / 2, r.sz / 2);
    for (const l of p.lamps) consider(l.x, l.z, VOLCANO_HEADLAND_POST.sx / 2, VOLCANO_HEADLAND_POST.sz / 2);
  }
  const cx = Math.round(((minX + maxX) / 2) * 100) / 100;
  const cz = Math.round(((minZ + maxZ) / 2) * 100) / 100;
  assert.equal(VOLCANO_HEADLAND_CENTROID.x, cx, "centroid x re-derives from the art");
  assert.equal(VOLCANO_HEADLAND_CENTROID.z, cz, "centroid z re-derives from the art");
});

test("FOOTPRINT covers every record of every season (cell coverage locked)", () => {
  const C = VOLCANO_HEADLAND_CENTROID;
  let dx0 = Infinity, dx1 = -Infinity, dz0 = Infinity, dz1 = -Infinity;
  const consider = (x, z, hx, hz) => {
    dx0 = Math.min(dx0, cellOf(x - C.x - hx)); dx1 = Math.max(dx1, cellOf(x - C.x + hx));
    dz0 = Math.min(dz0, cellOf(z - C.z - hz)); dz1 = Math.max(dz1, cellOf(z - C.z + hz));
  };
  for (const s of VOLCANO_SEASONS) {
    const p = volcanoHeadlandShore(s);
    for (const r of p.stones) consider(r.x, r.z, r.sx / 2, r.sz / 2);
    for (const f of p.foams) consider(f.x, f.z, f.sx / 2, f.sz / 2);
    for (const l of p.lamps) consider(l.x, l.z, VOLCANO_HEADLAND_POST.sx / 2, VOLCANO_HEADLAND_POST.sz / 2);
  }
  // The footprint is a symmetric box around the centroid (sibling discipline):
  // half-extent = the worst cell offset on either axis.
  const hw = Math.max(Math.abs(dx0), Math.abs(dx1));
  const hh = Math.max(Math.abs(dz0), Math.abs(dz1));
  assert.equal(VOLCANO_HEADLAND_FOOTPRINT.hw, hw, "footprint hw covers the art");
  assert.equal(VOLCANO_HEADLAND_FOOTPRINT.hh, hh, "footprint hh covers the art");
  assert.ok(VOLCANO_HEADLAND_FOOTPRINT.margin >= 1, "margin ring exists");
});

test("SOLID is the ground-contact sub-footprint in cell offsets", () => {
  const C = VOLCANO_HEADLAND_CENTROID;
  let dx0 = Infinity, dx1 = -Infinity, dz0 = Infinity, dz1 = -Infinity;
  const consider = (x, z, hx, hz) => {
    dx0 = Math.min(dx0, cellOf(x - C.x - hx)); dx1 = Math.max(dx1, cellOf(x - C.x + hx));
    dz0 = Math.min(dz0, cellOf(z - C.z - hz)); dz1 = Math.max(dz1, cellOf(z - C.z + hz));
  };
  for (const s of VOLCANO_SEASONS) {
    const p = volcanoHeadlandShore(s);
    for (const r of p.stones) if (r.tag === "beach" && r.y >= 0) consider(r.x, r.z, r.sx / 2, r.sz / 2);
    for (const l of p.lamps) consider(l.x, l.z, VOLCANO_HEADLAND_POST.sx / 2, VOLCANO_HEADLAND_POST.sz / 2);
  }
  assert.deepEqual(VOLCANO_HEADLAND_SOLID, { dx0, dx1, dz0, dz1 }, "solid re-derives from the art");
  // The solid mass must sit inside the footprint.
  assert.ok(VOLCANO_HEADLAND_SOLID.dx0 >= -VOLCANO_HEADLAND_FOOTPRINT.hw);
  assert.ok(VOLCANO_HEADLAND_SOLID.dx1 <= VOLCANO_HEADLAND_FOOTPRINT.hw);
  assert.ok(VOLCANO_HEADLAND_SOLID.dz0 >= -VOLCANO_HEADLAND_FOOTPRINT.hh);
  assert.ok(VOLCANO_HEADLAND_SOLID.dz1 <= VOLCANO_HEADLAND_FOOTPRINT.hh);
});

test("HEIGHT covers the lamp tops above the anchor ground (rounded up)", () => {
  const C = VOLCANO_HEADLAND_CENTROID;
  let top = -Infinity;
  for (const s of VOLCANO_SEASONS) {
    const p = volcanoHeadlandShore(s);
    for (const r of p.stones) top = Math.max(top, r.y + r.sy - VOLCANO_HEADLAND_GROUND);
    for (const f of p.foams) top = Math.max(top, f.y + f.sy - VOLCANO_HEADLAND_GROUND);
    for (const l of p.lamps) {
      top = Math.max(top, l.y + VOLCANO_HEADLAND_LAMP.dy + VOLCANO_HEADLAND_LAMP.sy - VOLCANO_HEADLAND_GROUND);
    }
  }
  assert.equal(VOLCANO_HEADLAND_HEIGHT, Math.ceil(top), "height re-derives from the art");
  // The post/lamp dims mirror the reviewed K4 coast beacon geometry.
  assert.deepEqual(VOLCANO_HEADLAND_POST, { sx: 0.14, sy: 0.5, sz: 0.14 });
  assert.deepEqual(VOLCANO_HEADLAND_LAMP, { sx: 0.2, sy: 0.26, dy: 0.58 });
});

test("the band is the DISTANT ring beyond the sibling site bands", () => {
  // Sibling rationale (I5/#182/#193): outside the spawn/downtown core. The
  // headland is the "distant backed skyline" of the issue: farther out than
  // the sibling {30,52} bands, still within streamed roaming distance.
  assert.deepEqual(VOLCANO_HEADLAND_RADIUS, { min: 40, max: 60 });
  assert.ok(VOLCANO_HEADLAND_RADIUS.min > 30, "beyond the sibling band floor");
  assert.deepEqual(VOLCANO_HEADLAND_CORE, { half: 1 }, "the hard-clear seat is the 3x3 core");
});

// ---- 3. The documented transform -------------------------------------------

test("volcanoHeadlandTransform reseats the art ground plane onto the anchor", () => {
  const cx = 10, cz = 20;
  const anchor = { x: 40, y: -50, gy: 0.32 };
  const t = volcanoHeadlandTransform(anchor, cx, cz);
  // Translation-only: art centroid maps onto the anchor cell; art +x -> +x,
  // art +z -> +z (arena orientation preserved); the GROUND plane reseats.
  assert.equal(t.x, anchor.x - cx - VOLCANO_HEADLAND_CENTROID.x);
  assert.equal(t.z, anchor.y - cz - VOLCANO_HEADLAND_CENTROID.z);
  assert.equal(t.y, anchor.gy - VOLCANO_HEADLAND_GROUND);
  // The centroid point of the art lands exactly on the anchor ground.
  assert.equal(t.y + VOLCANO_HEADLAND_GROUND, anchor.gy);
});

// ---- 4. The arch / style-override gate --------------------------------------

test("isVolcanoHeadlandArch gates on the archipelago style only", () => {
  assert.equal(isVolcanoHeadlandArch(VOLCANO_ARCH), true);
  assert.equal(isVolcanoHeadlandArch({ volcano: { style: "archipelago" } }), true);
  // A nonmatching style (theme/style override) is rejected — same gate the
  // island kit itself uses (structureAt suppresses furniture off-archipelago).
  assert.equal(isVolcanoHeadlandArch({ volcano: { style: "atoll" } }), false);
  assert.equal(isVolcanoHeadlandArch(resolveArchitecture("CYBER", null)), false);
  assert.equal(isVolcanoHeadlandArch(resolveArchitecture("GARDEN", null)), false);
  assert.equal(isVolcanoHeadlandArch(null), false);
  assert.equal(isVolcanoHeadlandArch(undefined), false);
  assert.equal(isVolcanoHeadlandArch({}), false);
});

// ---- 5. findVolcanoHeadland: deterministic, hard-clear, seaward-framed ------

function coreClear(seed, x, y) {
  const h = VOLCANO_HEADLAND_CORE.half;
  const gy = groundYAt(seed, x, y, STRATA);
  if (!Number.isFinite(gy)) return false;
  for (let dy = -h; dy <= h; dy++) {
    for (let dx = -h; dx <= h; dx++) {
      const b = bandAt(seed, x + dx, y + dy, STRATA);
      if (b === BAND.WATER || b === BAND.MAGMA) return false;   // dry seat only
      if (groundYAt(seed, x + dx, y + dy, STRATA) !== gy) return false; // no floating base
      for (const p of PRESETS) {
        if (cellAt(seed, x + dx, y + dy, null, p, VOLCANO_ARCH, null).solid) return false;
      }
    }
  }
  return true;
}

function seawardWater(seed, x, y) {
  const { hw, hh, margin } = VOLCANO_HEADLAND_FOOTPRINT;
  for (let dy = hh - margin; dy <= hh + margin; dy++) {
    for (let dx = hw - margin; dx <= hw + margin; dx++) {
      if (dx <= 0 || dy <= 0) continue; // the art's seaward corner (+x/+z)
      const onRing = Math.abs(dx) > hw - margin || Math.abs(dy) > hh - margin;
      if (!onRing) continue;
      if (bandAt(seed, x + dx, y + dy, STRATA) === BAND.WATER) return true;
    }
  }
  return false;
}

test("findVolcanoHeadland is deterministic per (theme, seed) and never uses a system RNG", () => {
  for (const seed of [1337, 42, 7, 999]) {
    const a = findVolcanoHeadland({ theme: "VOLCANO", seed, arch: VOLCANO_ARCH });
    const b = findVolcanoHeadland({ theme: "VOLCANO", seed, arch: VOLCANO_ARCH });
    assert.deepEqual(a, b, `seed ${seed}: identical results`);
    assert.equal(a.x, b.x); assert.equal(a.y, b.y);
  }
});

test("findVolcanoHeadland returns a hard-clear, in-band, seaward-framed anchor", () => {
  for (const seed of [1337, 42, 7, 999, 12345]) {
    const s = findVolcanoHeadland({ theme: "VOLCANO", seed, arch: VOLCANO_ARCH });
    assert.equal(s.ok, true, `seed ${seed}: a hard-clear candidate exists`);
    assert.ok(["framed", "placed", "fallback"].includes(s.reason), `seed ${seed}: reason`);
    const r = Math.max(Math.abs(s.x), Math.abs(s.y));
    assert.ok(r >= VOLCANO_HEADLAND_RADIUS.min && r <= VOLCANO_HEADLAND_RADIUS.max,
      `seed ${seed}: anchor r=${r} inside the distant band`);
    assert.equal(s.gy, groundYAt(seed, s.x, s.y, STRATA), `seed ${seed}: gy matches the terrain`);
    // Self-verification: the returned anchor REALLY passes the hard gate.
    assert.ok(coreClear(seed, s.x, s.y), `seed ${seed}: the seat core is flat+dry+open`);
    assert.equal(s.seawardWater, s.reason === "framed", `seed ${seed}: framing flag`);
    assert.equal(typeof s.crossingCells, "number", `seed ${seed}: crossing census`);
    assert.ok(s.crossingCells >= 0);
    assert.equal(typeof s.structMarginClear, "boolean");
  }
  // The probed seeds all frame seaward (the band holds framed candidates).
  for (const seed of [1337, 42, 7, 999]) {
    const s = findVolcanoHeadland({ theme: "VOLCANO", seed, arch: VOLCANO_ARCH });
    assert.equal(s.reason, "framed", `seed ${seed}: seaward-framed headland`);
    assert.ok(seawardWater(seed, s.x, s.y), `seed ${seed}: water in the seaward corner`);
  }
});

test("findVolcanoHeadland anchors are stable across repeated calls (no growth)", () => {
  const s1 = findVolcanoHeadland({ theme: "VOLCANO", seed: 1337, arch: VOLCANO_ARCH });
  for (let i = 0; i < 5; i++) {
    const s = findVolcanoHeadland({ theme: "VOLCANO", seed: 1337, arch: VOLCANO_ARCH });
    assert.deepEqual(s, s1, "repeat calls return the identical anchor");
  }
});

test("findVolcanoHeadland crossing census matches the terrain query", () => {
  const seed = 1337;
  const s = findVolcanoHeadland({ theme: "VOLCANO", seed, arch: VOLCANO_ARCH });
  const { hw, hh, margin } = VOLCANO_HEADLAND_FOOTPRINT;
  let n = 0;
  for (let dy = -(hh + margin); dy <= hh + margin; dy++) {
    for (let dx = -(hw + margin); dx <= hw + margin; dx++) {
      if (islandCrossing(seed, s.x + dx, s.y + dy, STRATA) !== 0) n++;
    }
  }
  assert.equal(s.crossingCells, n, "the census reports the real crossing count");
});

test("the archipelago world really holds distant framed candidates (regression)", () => {
  // Locks the band/gate satisfiability that the clearance probe measured:
  // most seeds frame seaward at the distant band with the 3x3 hard core.
  let framed = 0, ok = 0;
  const seeds = [1, 2, 3, 5, 11, 13, 77, 101, 256, 4096];
  for (const seed of seeds) {
    const s = findVolcanoHeadland({ theme: "VOLCANO", seed, arch: VOLCANO_ARCH });
    if (s.ok) ok++;
    if (s.reason === "framed") framed++;
  }
  assert.equal(ok, seeds.length, "every probed seed finds a hard-clear seat");
  assert.ok(framed >= seeds.length - 2, "most probed seeds frame seaward");
});