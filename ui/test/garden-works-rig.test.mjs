// worm#188 (J4): geometry linters for the GARDEN lantern-walk rig.
//
// The sequence contract (garden-sequence.test.mjs) drives synthetic geometry;
// THIS file pins the real art: the side-bough growth must not pierce any
// frozen J1 cedar or J2 works box (all poses — the structure does not move),
// and every keeper waypoint must stand on a REAL top surface with headroom —
// never walking into empty space, never inside a post. Pure node: no THREE,
// no DOM (the rig module is import-safe; createGardenWorksRig is never called).
import { test } from "node:test";
import assert from "node:assert/strict";

import { GROWTH_ART, KEEPER_ROUTE, CHOCHIN_HOOK, STORM_ART, BAY_ANCHORS } from "../src/rigs/garden-works.js";
import { CEDAR_ART } from "../src/decor/garden-cedar.js";
import { WORKS_ART } from "../src/decor/garden-works.js";
import { flattenGardenPlan } from "../src/garden-sequence.js";

// ---- box universe (B() semantics: x/z center, yBase bottom) ----------------
const allCedarBoxes = [];
for (const m of CEDAR_ART.members) {
  for (const b of m.boxes) allCedarBoxes.push({ ...b, where: `cedar:${m.id}` });
}
const allWorksBoxes = [];
for (const inst of WORKS_ART.installations) {
  for (let i = 0; i < inst.boxes.length; i++) {
    allWorksBoxes.push({ ...inst.boxes[i], where: `works:${inst.id}[${i}]` });
  }
}
const growthBoxes = [];
for (const sec of GROWTH_ART.sections) {
  for (const b of sec.boxes) growthBoxes.push({ ...b, where: `growth:${sec.name}` });
}
// worm#190 (J5): the storm-and-repair LOCAL cedar surfaces. Same frozen-art
// universe as the growth — they must touch, never pierce, the J1 cedar / J2 works.
const stormSurfaces = [];
for (const kind of ["beads", "snowCaps", "petals", "amberPools"]) {
  for (const b of STORM_ART[kind]) stormSurfaces.push({ ...b, where: `storm:${kind}` });
}

/** Strict AABB intersection — face contact (equal edges) is NOT overlap. */
function overlaps(a, b) {
  const EPS = 1e-6;
  return (
    a.x - a.sx / 2 < b.x + b.sx / 2 - EPS && b.x - b.sx / 2 < a.x + a.sx / 2 - EPS &&
    a.yBase < b.yBase + b.sy - EPS && b.yBase < a.yBase + a.sy - EPS &&
    a.z - a.sz / 2 < b.z + b.sz / 2 - EPS && b.z - b.sz / 2 < a.z + a.sz / 2 - EPS
  );
}
/** Point strictly inside a box (feet/headroom probes). */
function inside(p, b) {
  const EPS = 1e-6;
  return (
    p.x > b.x - b.sx / 2 + EPS && p.x < b.x + b.sx / 2 - EPS &&
    p.y > b.yBase + EPS && p.y < b.yBase + b.sy - EPS &&
    p.z > b.z - b.sz / 2 + EPS && p.z < b.z + b.sz / 2 - EPS
  );
}

// ---- 1. growth never pierces the frozen cedar (all poses) --------------------
test("side-bough growth does not pierce any cedar box (all poses)", () => {
  for (const g of growthBoxes) {
    for (const c of allCedarBoxes) {
      assert.ok(!overlaps(g, c), `growth ${g.where} pierces ${c.where}`);
    }
  }
});

// ---- 2. growth never pierces the frozen J2 works -----------------------------
test("side-bough growth does not pierce any J2 works box", () => {
  for (const g of growthBoxes) {
    for (const w of allWorksBoxes) {
      assert.ok(!overlaps(g, w), `growth ${g.where} pierces ${w.where}`);
    }
  }
});

// ---- 3. growth hugs the w9 tip (graft contact, over water) --------------------
test("graft collar contacts the water-bough tip west face and stays over the pond", () => {
  const collar = GROWTH_ART.sections[0].boxes[0];
  // w9 tip: x 4.538..4.938 (spray-bough-tip segment); collar east face touches it.
  assert.ok(Math.abs((collar.x + collar.sx / 2) - 4.538) < 1e-6, "collar must touch the w9 west face");
  // The whole growth stays over the koi pond water (x -2.5..10.1, z 9.9..15.3)
  // and below the tip spray pad (y >= 2.70) / droop lobe (y >= 2.62).
  for (const g of growthBoxes) {
    assert.ok(g.x - g.sx / 2 > -2.5 && g.x + g.sx / 2 < 10.1, `${g.where} off the pond in x`);
    assert.ok(g.z - g.sz / 2 > 9.9 && g.z + g.sz / 2 < 15.3, `${g.where} off the pond in z`);
    assert.ok(g.yBase + g.sy <= 2.62 + 1e-6, `${g.where} rises into the droop lobe clearance`);
  }
});

// ---- 4. tapered sections: box order = growth order, sizes taper --------------
test("growth sections taper along the growth order", () => {
  assert.equal(GROWTH_ART.sections.length, 3);
  const counts = GROWTH_ART.sections.map((s) => s.boxes.length);
  assert.deepEqual(counts, [6, 7, 6], "section box counts");
  for (const sec of GROWTH_ART.sections) {
    let prev = Infinity;
    for (const b of sec.boxes) {
      const size = Math.max(b.sx, b.sy, b.sz);
      assert.ok(size <= prev + 1e-6, `${sec.name}: section must taper (got ${size} after ${prev})`);
      prev = size;
    }
  }
});

// ---- 5. every keeper waypoint stands on a REAL top ----------------------------
test("keeper route: every waypoint is a verified support surface", () => {
  const TOL = 0.02;
  for (let i = 0; i < KEEPER_ROUTE.length; i++) {
    const w = KEEPER_ROUTE[i];
    let supported = null;
    for (const b of allWorksBoxes) {
      const top = b.yBase + b.sy;
      if (
        Math.abs(top - w.y) <= TOL &&
        w.x >= b.x - b.sx / 2 - TOL && w.x <= b.x + b.sx / 2 + TOL &&
        w.z >= b.z - b.sz / 2 - TOL && w.z <= b.z + b.sz / 2 + TOL
      ) { supported = b; break; }
    }
    assert.ok(supported, `waypoint ${i} (${w.x}, ${w.y}, ${w.z}) has no support surface`);
  }
});

// ---- 6. body clearance: the WHOLE figure clears, not just the head point ------
// The old head-point probe missed the veranda deck overhanging flight-2's upper
// treads (0.39/0.05 clearance at t5/t6) — the figure's BODY intersects the deck
// even though the head point is below it. This checks the full body volume
// (0.14 x 0.14 footprint, y w+0.02 .. w+0.46) against every frozen box: the
// keeper never walks into empty space and never clips a post, brace or deck.
// The support box itself is auto-excluded (its top == w.y < w.y + 0.02).
test("keeper route: full body volume clears every frozen box", () => {
  const HALF = 0.07;          // figure half-width (0.14 box)
  const Y0 = 0.02, Y1 = 0.46; // body span above the support top
  for (let i = 0; i < KEEPER_ROUTE.length; i++) {
    const w = KEEPER_ROUTE[i];
    const body = {
      x: w.x, sx: HALF * 2,
      yBase: w.y + Y0, sy: Y1 - Y0,
      z: w.z, sz: HALF * 2,
    };
    for (const b of allWorksBoxes) {
      assert.ok(!overlaps(body, b), `waypoint ${i} body clips ${b.where}`);
    }
    for (const g of growthBoxes) {
      assert.ok(!overlaps(body, g), `waypoint ${i} body clips ${g.where}`);
    }
  }
});

// ---- 7. waypoint never inside a box volume (feet on top, body clear) ----------
test("keeper route: waypoints are never inside a box volume", () => {
  for (let i = 0; i < KEEPER_ROUTE.length; i++) {
    const w = KEEPER_ROUTE[i];
    for (const b of allWorksBoxes) {
      assert.ok(!inside(w, b), `waypoint ${i} is inside ${b.where}`);
    }
  }
});

// ---- 8. hook adjacency: each transfer hook stands beside its chochin -----------
// Only the four reachable hooks (threshold pair + mid-landing pair) carry a
// route transfer; the three canopy chochin (veranda pair + bough-end) are
// reveal-lit (CHOCHIN_HOOK -1) — the frozen J2 art seals them behind the
// veranda deck, so no on-foot route can reach them (documented in the PR).
test("transfer hooks are adjacent to their chochin lanterns", () => {
  const lantern = WORKS_ART.installations.find((i) => i.id === "lantern-light");
  assert.ok(lantern, "lantern-light installation exists");
  assert.equal(lantern.boxes.length, 7, "seven chochin bodies");
  // hook h's chochin = the lantern body mapped to hook h (h >= 0 only).
  const chochinOfHook = new Map();
  for (let i = 0; i < 7; i++) {
    const h = CHOCHIN_HOOK[i];
    assert.ok(h === -1 || (h >= 0 && h < 4), `chochin ${i} maps to hook ${h} (reachable set is 0..3 or -1)`);
    if (h >= 0) chochinOfHook.set(h, lantern.boxes[i]);
  }
  assert.equal(chochinOfHook.size, 4, "four transfer hooks mapped");
  const hookWpts = KEEPER_ROUTE.filter((w) => w.hook != null);
  assert.equal(hookWpts.length, 4, "exactly four transfer points on the route");
  for (const w of hookWpts) {
    const c = chochinOfHook.get(w.hook);
    assert.ok(c, `hook ${w.hook} has a chochin`);
    const d = Math.hypot(c.x - w.x, c.z - w.z);
    assert.ok(d <= 0.45, `hook ${w.hook} waypoint is ${d.toFixed(2)} from its lantern (max 0.45)`);
  }
});

// ---- 9. CHOCHIN_HOOK: four transfers + three reveal-lit canopy lanterns ---------
test("CHOCHIN_HOOK maps the four transfers and marks the canopy lanterns", () => {
  assert.equal(CHOCHIN_HOOK.length, 7);
  const seen = new Set();
  for (let i = 0; i < 4; i++) {
    assert.ok(CHOCHIN_HOOK[i] >= 0 && CHOCHIN_HOOK[i] < 4, `chochin ${i} is a transfer lantern`);
    seen.add(CHOCHIN_HOOK[i]);
  }
  assert.equal(seen.size, 4, "the four transfers are a permutation of hooks 0..3");
  for (let i = 4; i < 7; i++) {
    assert.equal(CHOCHIN_HOOK[i], -1, `canopy lantern ${i} is reveal-lit, not transferred`);
  }
});

// ---- 10. route shape: hooks ascend, steps stay walkable, walk stays reachable ---
test("keeper route: hooks ascend, steps stay walkable, finish at the high point", () => {
  let lastHook = -1;
  let maxStep = 0;
  for (let i = 0; i < KEEPER_ROUTE.length; i++) {
    const w = KEEPER_ROUTE[i];
    if (w.hook != null) {
      assert.ok(w.hook > lastHook, `hook ${w.hook} out of order at waypoint ${i}`);
      lastHook = w.hook;
    }
    if (i > 0) {
      const p = KEEPER_ROUTE[i - 1];
      const step = Math.hypot(w.x - p.x, w.y - p.y, w.z - p.z);
      maxStep = Math.max(maxStep, step);
    }
  }
  assert.equal(lastHook, 3, "four hooks, in order");
  assert.ok(maxStep <= 1.2, `longest step ${maxStep.toFixed(2)} exceeds a walkable stride`);
  // The walk starts at the root (waterline stone) and climbs to the highest
  // passable tread under the veranda (flight-2 t4, top y 3.56) — the frozen
  // art seals everything above it, so the last light is raised HERE.
  const first = KEEPER_ROUTE[0], last = KEEPER_ROUTE[KEEPER_ROUTE.length - 1];
  assert.ok(Math.abs(first.y - 0.02) < 1e-6, "root start on the waterline stone");
  assert.ok(Math.abs(last.y - 3.56) < 1e-6 && Math.abs(last.x - 4.23) < 1e-6, "finish at the t4 high point");
  // The walk never claims a surface in the sealed upper cluster: every
  // waypoint stays below the veranda deck underside (y 4.25).
  for (let i = 0; i < KEEPER_ROUTE.length; i++) {
    assert.ok(KEEPER_ROUTE[i].y < 4.25, `waypoint ${i} enters the sealed upper cluster`);
  }
});

// ---- 11. build plan pins the frozen contract (ranges + light-driven gaps) -----
test("build plan: box indices in range, light-driven boxes excluded exactly", () => {
  const plan = flattenGardenPlan();
  assert.equal(plan.length, 89, "89 structural boxes");
  const byInst = new Map();
  for (const inst of WORKS_ART.installations) byInst.set(inst.id, inst);
  const seen = new Map(); // "inst:box" -> stage
  for (const e of plan) {
    const inst = byInst.get(e.inst);
    assert.ok(inst, `plan references unknown installation ${e.inst}`);
    assert.ok(e.box >= 0 && e.box < inst.boxes.length, `${e.inst}[${e.box}] out of range`);
    const key = `${e.inst}:${e.box}`;
    assert.ok(!seen.has(key), `${key} revealed twice`);
    seen.set(key, e.stage);
  }
  // The ONLY excluded boxes are the light-driven ones: 7 chochin + shoji.
  const lightDriven = new Set(["lantern-light:0", "lantern-light:1", "lantern-light:2",
    "lantern-light:3", "lantern-light:4", "lantern-light:5", "lantern-light:6",
    "sanctuary:7"]);
  let total = 0;
  for (const inst of WORKS_ART.installations) {
    for (let i = 0; i < inst.boxes.length; i++) {
      total++;
      const key = `${inst.id}:${i}`;
      if (lightDriven.has(key)) {
        assert.ok(!seen.has(key), `${key} must stay light-driven`);
      } else {
        assert.ok(seen.has(key), `${key} missing from the build plan`);
      }
    }
  }
  assert.equal(total, plan.length + lightDriven.size, "plan + light-driven = full contract");
});

// ---- 12. reveal order respects the J2 predecessor chain -----------------------
test("build plan: every installation seats after its predecessor", () => {
  const plan = flattenGardenPlan();
  const firstIdx = new Map(); // inst -> first plan index
  const lastIdx = new Map();  // inst -> last plan index
  plan.forEach((e, i) => {
    if (!firstIdx.has(e.inst)) firstIdx.set(e.inst, i);
    lastIdx.set(e.inst, i);
  });
  for (const inst of WORKS_ART.installations) {
    const pred = inst.predecessor;
    if (!pred || !firstIdx.has(inst.id) || !firstIdx.has(pred)) continue;
    assert.ok(
      firstIdx.get(inst.id) > lastIdx.get(pred),
      `${inst.id} seats before its predecessor ${pred} finishes`,
    );
  }
});

// ============================================================================
// worm#190 (J5): storm-and-repair geometry linters.
// The LOCAL cedar responses are bounded surfaces that must TOUCH the frozen
// art, never pierce it (the issue: "Do not duplicate global rain or rebuild
// the canopy every frame"). The SERVER-layer splice anchors must seat on REAL
// wood so the SAME branch and sockets read before and after.
// ============================================================================

// ---- 13. storm surfaces never pierce the frozen cedar ------------------------
test("storm cedar surfaces do not pierce any cedar box", () => {
  for (const s of stormSurfaces) {
    for (const c of allCedarBoxes) {
      assert.ok(!overlaps(s, c), `${s.where} pierces ${c.where}`);
    }
  }
});

// ---- 14. storm surfaces never pierce the frozen J2 works ---------------------
test("storm cedar surfaces do not pierce any J2 works box", () => {
  for (const s of stormSurfaces) {
    for (const w of allWorksBoxes) {
      assert.ok(!overlaps(s, w), `${s.where} pierces ${w.where}`);
    }
  }
});

// ---- 15. every bay anchor seats on a REAL top surface ------------------------
// The durable lashed splice + arriving role anchor to the confirmed scar bay.
// Each anchor must be a verified support surface of the frozen J1/J2 art — the
// splice ALWAYS seats on real wood (same branch, same sockets, before/after).
test("bay anchors seat on real frozen-art top surfaces", () => {
  const TOL = 0.02;
  for (const [bay, a] of Object.entries(BAY_ANCHORS)) {
    let seated = null;
    for (const b of [...allWorksBoxes, ...allCedarBoxes]) {
      const top = b.yBase + b.sy;
      if (
        Math.abs(top - a.y) <= TOL &&
        a.x >= b.x - b.sx / 2 - TOL && a.x <= b.x + b.sx / 2 + TOL &&
        a.z >= b.z - b.sz / 2 - TOL && a.z <= b.z + b.sz / 2 + TOL
      ) { seated = b; break; }
    }
    assert.ok(seated, `bay anchor ${bay} (${a.x}, ${a.y}, ${a.z}) does not seat on any frozen top surface`);
  }
  // The fallback bay (unknown scar bay) must be the crossing span — real wood.
  assert.ok(BAY_ANCHORS.PLANK_CROSSING, "PLANK_CROSSING fallback anchor exists");
});

// ---- 16. snow caps + petals CONTACT their support (sit, never float) ---------
test("snow caps sit on a spray top and petals rest on the rope top", () => {
  const TOL = 0.02;
  const contact = (s) => {
    for (const b of [...allWorksBoxes, ...allCedarBoxes]) {
      const top = b.yBase + b.sy;
      if (
        Math.abs(top - s.yBase) <= TOL &&
        s.x >= b.x - b.sx / 2 - TOL && s.x <= b.x + b.sx / 2 + TOL &&
        s.z >= b.z - b.sz / 2 - TOL && s.z <= b.z + b.sz / 2 + TOL
      ) return true;
    }
    return false;
  };
  for (const s of STORM_ART.snowCaps) assert.ok(contact(s), `snowCap (${s.x}, ${s.yBase}, ${s.z}) floats — no spray top beneath`);
  for (const s of STORM_ART.petals) assert.ok(contact(s), `petal (${s.x}, ${s.yBase}, ${s.z}) floats — no rope top beneath`);
});

// ---- 17. STORM_ART shape pins the rig slot map (regression guard) ------------
// The rig writes fixed slots: beads 0..4, snow 5..8, petals 9..13, splice
// 14..16, arrival 17..19 (20 stormLocal) + amber pools ride glow 9..12 (13).
// Changing a surface count without the slot map would mis-index the batches.
test("STORM_ART surface counts pin the rig slot map", () => {
  assert.equal(STORM_ART.beads.length, 5, "bead count (stormLocal slots 0..4)");
  assert.equal(STORM_ART.snowCaps.length, 4, "snow cap count (slots 5..8)");
  assert.equal(STORM_ART.petals.length, 5, "petal count (slots 9..13)");
  assert.equal(STORM_ART.amberPools.length, 4, "amber pool count (glow slots 9..12)");
  for (const kind of ["beads", "snowCaps", "petals", "amberPools"]) {
    assert.ok(Object.isFrozen(STORM_ART[kind]), `${kind} must be frozen`);
    for (const b of STORM_ART[kind]) {
      assert.ok(b.sx > 0 && b.sy > 0 && b.sz > 0, `${kind} surface must have positive size`);
      assert.ok(typeof b.c === "string" && b.c.length > 0, `${kind} surface needs a palette color`);
    }
  }
});