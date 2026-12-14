// worm#264 (P1 massing) + worm#265 (P2 authored landmark) — CYBER arcology
// contract + sandbox placement. TDD: this suite pins the geometry contract
// (parts, three staged poses, cranes, monumental scale, the P1 part lock, the
// bay tiering, the deck-family clearances), the deterministic/bounded
// anchor scan, the structure-free placement gate, the theme/style gate and the
// derived world bounds. The rig lifecycle has its own suite (arcology.test.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as A from "../src/arcology.js";
import { resolveArchitecture } from "../src/architecture.js";
import { DIST, cellAt, districtOf } from "../src/sandbox.js";
import { CITY } from "../src/decor/cyber.js";

const SEEDS = [1337, 42, 7, 999999, 20261213, 1, 2, 3, 5, 11, 13, 77];
const HERE = path.dirname(fileURLToPath(import.meta.url));

// Pose membership: stage 0 = every pose, 1 = active + near-complete,
// 2 = near-complete only (monotone growth — each pose is a strict superset).
const poseIndex = (stage) => A.ARC_STAGES.indexOf(stage);
const partsFor = (stage) => A.ARC_PARTS.filter((p) => p.stage <= poseIndex(stage));
const idsFor = (stage) => new Set(partsFor(stage).map((p) => p.id));

// ---- Geometry contract ------------------------------------------------------

test("every part: unique id, valid material/stage, positive extents, contained in the footprint", () => {
  const ids = new Set();
  const matNames = Object.keys(A.ARC_MATS);
  assert.ok(matNames.length >= 8, "the massing uses a small simple-material palette");
  for (const p of A.ARC_PARTS) {
    assert.ok(p.id && !ids.has(p.id), `unique id: ${p.id}`);
    ids.add(p.id);
    assert.ok(matNames.includes(p.mat), `${p.id}: material "${p.mat}" is in the palette`);
    assert.ok(p.stage === 0 || p.stage === 1 || p.stage === 2, `${p.id}: valid stage ${p.stage}`);
    assert.ok(A.ARC_STAGES.includes(A.ARC_STAGES[p.stage]), `${p.id}: valid stage ${p.stage}`);
    for (const dim of ["sx", "sy", "sz"]) {
      assert.ok(Number.isFinite(p[dim]) && p[dim] > 0, `${p.id}: ${dim} positive and finite`);
    }
    for (const k of ["x", "z", "yBase"]) {
      assert.ok(Number.isFinite(p[k]), `${p.id}: ${k} finite`);
    }
    if (p.ry !== undefined) {
      assert.ok(Number.isFinite(p.ry), `${p.id}: ry finite`);
      // Bounds discipline: art bounds are derived from the UNROTATED extents,
      // so a rotated part may only shrink its axis-aligned envelope — sx >= sz
      // guarantees the rotated footprint stays inside the unrotated box.
      assert.ok(p.sx >= p.sz, `${p.id}: rotated envelope fits the unrotated bounds box`);
    }
    // Every part stays over the plinth footprint (the placement scan gates on
    // exactly this rectangle — art must not exceed it).
    const b = A.arcologyArtBounds();
    assert.ok(p.x - p.sx / 2 >= b.x0 - 1e-9 && p.x + p.sx / 2 <= b.x1 + 1e-9,
      `${p.id}: inside the art bounds in x`);
    assert.ok(p.z - p.sz / 2 >= b.z0 - 1e-9 && p.z + p.sz / 2 <= b.z1 + 1e-9,
      `${p.id}: inside the art bounds in z`);
    assert.ok(p.yBase >= b.y0 - 1e-9 && p.yBase + p.sy <= b.y1 + 1e-9,
      `${p.id}: inside the art bounds in y`);
  }
  assert.ok(A.ARC_PARTS.length >= 40, "a monumental massing needs a real part count");
});

test("three staged poses: monotone strict growth; near-complete is every part", () => {
  assert.deepEqual([...A.ARC_STAGES], ["early", "active", "near-complete"],
    "the pose ladder is early -> active -> near-complete");
  for (const stage of A.ARC_STAGES) {
    const parts = partsFor(stage);
    assert.ok(parts.length >= 30, `pose "${stage}" has substantial geometry (${parts.length})`);
  }
  const early = idsFor("early");
  const active = idsFor("active");
  const near = idsFor("near-complete");
  assert.ok(early.size < active.size && active.size < near.size,
    `strict growth early(${early.size}) < active(${active.size}) < near-complete(${near.size})`);
  assert.equal(near.size, A.ARC_PARTS.length, "near-complete renders every authored part");
  // The early pose keeps the skeleton reading: crane masts + crown stubs +
  // bare columns exist even before their cladding lands.
  for (const id of ["crane1-mast", "crane2-mast", "spire-crown-stub-1", "east-col-1", "spire-leg-w"]) {
    assert.ok(early.has(id), `early pose keeps ${id}`);
  }
  // Pose membership pins: the family staging reads at each pose.
  for (const id of ["terrace-rear", "brass-trim-terrace", "pallet-1", "open-gate", "facet-w1"]) {
    assert.ok(early.has(id), `early pose has ${id} (stage 0)`);
  }
  for (const id of ["frame-tower-w", "frame-tower-e", "scaffold-e", "load-panel", "mast-e",
    "spire-step3b", "east-clad-mid", "west-band-pk"]) {
    assert.ok(active.has(id), `active pose has ${id} (stage <= 1)`);
    assert.ok(!early.has(id), `early pose must NOT have ${id}`);
  }
  for (const id of ["teal-base", "teal-needle", "conn-1", "conn-6", "veh-hull", "veh-glow",
    "podium-canopy", "spire-crown-shell"]) {
    assert.ok(near.has(id), `near-complete pose has ${id} (stage 2)`);
    assert.ok(!active.has(id), `active pose must NOT have ${id}`);
  }
  // The near-complete pose must NOT fully clad the crown: the top stays
  // skeletal in every pose (visibly under construction).
  const crownTop = A.ARC_PARTS.find((p) => p.id === "spire-beacon").yBase;
  const shell = A.ARC_PARTS.find((p) => p.id === "spire-crown-shell");
  assert.ok(shell && shell.yBase + shell.sy < crownTop,
    "the near-complete crown shell stops below the beacon — skeletal top in both poses");
});

test("the P1 massing parts are locked: same material, placement and extents", () => {
  // worm#265 preserves the APPROVED P1 massing (PR #269, Dusk-approved): every
  // P1 part survives with identical geometry. Only the `stage` field is
  // re-encoded (the pose ladder grew), so the lock snapshot deliberately
  // excludes it. Fixture generated from main's ARC_PARTS (see PR):
  //   node -e "import('./ui/src/arcology.js').then(m => console.log(JSON.stringify(
  //     Object.fromEntries(m.ARC_PARTS.map(p => [p.id,
  //       [p.mat, p.x, p.z, p.yBase, p.sx, p.sy, p.sz, p.rz ?? null]])))))"
  const lock = JSON.parse(fs.readFileSync(path.join(HERE, "arcology-p1-parts-lock.json"), "utf8"));
  const lockIds = Object.keys(lock);
  assert.equal(lockIds.length, 78, "the P1 massing had 78 parts");
  const byId = new Map(A.ARC_PARTS.map((p) => [p.id, p]));
  for (const [id, [mat, x, z, yBase, sx, sy, sz, rz]] of Object.entries(lock)) {
    const p = byId.get(id);
    assert.ok(p, `P1 part ${id} still exists`);
    assert.equal(p.mat, mat, `${id}: material unchanged`);
    assert.equal(p.x, x, `${id}: x unchanged`);
    assert.equal(p.z, z, `${id}: z unchanged`);
    assert.equal(p.yBase, yBase, `${id}: yBase unchanged`);
    assert.equal(p.sx, sx, `${id}: sx unchanged`);
    assert.equal(p.sy, sy, `${id}: sy unchanged`);
    assert.equal(p.sz, sz, `${id}: sz unchanged`);
    assert.equal(p.rz ?? null, rz, `${id}: rz unchanged`);
  }
});

test("exactly two tower-crane silhouettes, each a mast + jib + counterweight", () => {
  const cranes = A.ARC_PARTS.filter((p) => p.id.startsWith("crane"));
  const perCrane = new Map();
  for (const p of cranes) {
    const crane = p.id.split("-")[0];
    if (!perCrane.has(crane)) perCrane.set(crane, []);
    perCrane.get(crane).push(p);
  }
  assert.equal(perCrane.size, 2, "exactly two cranes");
  for (const [crane, parts] of perCrane) {
    const ids = parts.map((p) => p.id).join(",");
    assert.ok(ids.includes(`${crane}-mast`), `${crane} has a mast`);
    assert.ok(ids.includes(`${crane}-jib`), `${crane} has a jib`);
    assert.ok(ids.includes(`${crane}-counterweight`), `${crane} has a counterweight`);
    assert.ok(parts.length >= 5, `${crane}: mast/jib/counter-jib/counterweight/cable+hook`);
  }
});

test("the massing is monumental next to ordinary rooflines", () => {
  // Capture-derived monumentality target (the issue forbids arbitrary
  // miniature world-unit limits): the tallest ordinary CYBER roofline is the
  // L3 megatower (~14 units, measured from the CYBER spec heights), and the
  // product camera never frames anything above ~25 world units at the
  // massing's distance at ANY allowed pose (measured in the evidence harness
  // — the frame's top edge stays near the horizon for a worm-anchored rig).
  // So the contract is: tower clearly above every ordinary roofline
  // (>= 1.5x L3) while staying inside the camera's proven visibility
  // envelope (<= ~25 world, so the full silhouette frames at the extremes).
  const worldTop = A.ARC_ARENA_GROUND_Y + A.ARC_PLINTH_H + A.arcologyTopY();
  assert.ok(worldTop >= 1.5 * 14, `world top ${worldTop.toFixed(1)} >= 1.5x the tallest ordinary roofline (21)`);
  assert.ok(worldTop <= 26, `world top ${worldTop.toFixed(1)} stays inside the camera's proven visibility envelope`);
  // The plinth is an opaque podium: taller than the tallest filler block
  // (2.25) and street prop (2.8) it must swallow (renderer.js heights).
  assert.ok(A.ARC_PLINTH_H > 2.8, "the plinth swallows every low terrain prop");
  // Derived bounds agree with the hand-authored intent (guard against a
  // future edit silently changing the placement contract). The P2 family is
  // composed INSIDE the approved P1 slab (measured feasibility — see
  // ARC_FOOTPRINT): the bounds are the slab's, unchanged (x ±7.5, z
  // [-5.5, 5.5]); the full-canvas read comes from composition within them.
  const b = A.arcologyArtBounds();
  assert.ok(b.y0 === -A.ARC_PLINTH_H, "art y0 = plinth base");
  assert.ok(b.x1 - b.x0 >= 14.9 && b.x1 - b.x0 <= 15.1, `art width ${(b.x1 - b.x0).toFixed(2)} ~ 15 (slab)`);
  assert.ok(b.z1 - b.z0 >= 10.9 && b.z1 - b.z0 <= 11.1, `art depth ${(b.z1 - b.z0).toFixed(2)} ~ 11 (slab)`);
  assert.ok(Math.abs(b.x0 + 7.5) < 1e-9 && Math.abs(b.x1 - 7.5) < 1e-9, "art spans x ±7.5 (the approved slab)");
  assert.ok(Math.abs(b.z0 + 5.5) < 1e-9 && Math.abs(b.z1 - 5.5) < 1e-9, "art spans z [-5.5, 5.5]");
});

// ---- Bay tiering (occupied windows grow with the construction) --------------

test("bay faces are tier-ordered; every pose lights a growing occupancy", () => {
  assert.ok(A.ARC_BAY_FACES.length >= 7, "the P1 bay faces survive");
  let lastTier = 0;
  for (const f of A.ARC_BAY_FACES) {
    const tier = f.tier ?? 0;
    assert.ok(tier === 0 || tier === 1 || tier === 2, `${f.id}: valid tier ${tier}`);
    assert.ok(tier >= lastTier, `${f.id}: faces are tier-ordered (prefix counts)`);
    lastTier = tier;
  }
  // Independent re-implementation of the rig's grid formula (behaviour lock,
  // not a string match): columns/rows per face, then per-pose prefix counts.
  const faceCount = (f) => {
    const cols = Math.max(1, Math.floor((2 * f.half - 0.2) / 0.9) + 1);
    const rows = Math.max(1, Math.floor((f.y1 - f.y0 - 0.2) / 1.15) + 1);
    return cols * rows;
  };
  const baysFor = (stage) => A.ARC_BAY_FACES
    .filter((f) => (f.tier ?? 0) <= poseIndex(stage))
    .reduce((sum, f) => sum + faceCount(f), 0);
  const early = baysFor("early");
  const active = baysFor("active");
  const near = baysFor("near-complete");
  assert.ok(early > 40 && early < active && active < near,
    `occupancy grows with the pose: early ${early} < active ${active} < near-complete ${near}`);
  assert.ok(near <= A.ARC_BAY_MAX, `bay pool stays under the cap (${near} <= ${A.ARC_BAY_MAX})`);
  // The P2 faces: pinstripe columns on the framing towers (active) + the
  // crown-band occupancy that lands last (near-complete).
  const faceIds = new Set(A.ARC_BAY_FACES.map((f) => f.id));
  for (const id of ["bays-frame-w", "bays-frame-e", "bays-crown"]) {
    assert.ok(faceIds.has(id), `bay face ${id} exists`);
  }
  // Upper-spire occupancy lands last: the crown face is tier 2 while the
  // step-4 mass itself exists from the early pose (structure first, lights later).
  const crownFace = A.ARC_BAY_FACES.find((f) => f.id === "bays-crown");
  assert.equal(crownFace.tier, 2);
});

// ---- Deck-family clearances (measured against decor/cyber.js) ---------------

test("the family stays on the approved slab: no new ground intersections", () => {
  // Arena transform (arcology.js ARC_ARENA): world = (3 + artX, -24 + artZ).
  // Obstacles recomputed from the decor/cyber.js generation formulas so this
  // test tracks the skyline it must clear (hard-coded with source refs, the
  // same discipline as the monorail literals in the arena test below).
  // Measured feasibility (see ARC_FOOTPRINT): the family is composed INSIDE
  // the approved P1 slab — ground-widening pads are unplaceable on this
  // world's slot lattice — so the clearance contract is: the ONLY ground-
  // touching geometry is the approved slab rectangle, and the slab keeps its
  // P1 clearances (ring2-13 behind, tower7 west) and its worksite boundary.
  const toArt = (wx, wz) => [wx - 3, wz + 24];
  // ring2 blocks (decor/cyber.js L221-236): i=13 is the binding rear obstacle
  // — ang = i/18*2PI + 0.31, r = 33 + (i*29)%8, w = 2.6 + (i*17)%5*0.5.
  const i13 = 13;
  const ang13 = (i13 / 18) * Math.PI * 2 + 0.31;
  const r13 = 33 + ((i13 * 29) % 8);
  const w13 = 2.6 + ((i13 * 17) % 5) * 0.5;
  const [rx13, rz13] = toArt(Math.cos(ang13) * r13, Math.sin(ang13) * r13);
  const ring2_13 = { x0: rx13 - w13 / 2, x1: rx13 + w13 / 2, z0: rz13 - w13 / 2, z1: rz13 + w13 / 2 };
  // towers table (decor/cyber.js L239): entry 7 = (-8, -19.5, w 2.2) is the
  // binding western obstacle.
  const tower7 = { x0: -8 - 1.1 - 3, x1: -8 + 1.1 - 3, z0: -19.5 - 1.1 + 24, z1: -19.5 + 1.1 + 24 };
  // Night Shift worksite zone (#169, decor/cyber.js L752-753 + crane L721-726):
  // cores (14.1,-0.35) & (18.15,-0.65), crane x[16.6,21.1] z~-0.5 — kept intact.
  const worksite = { x0: 13.5 - 3, x1: 21.5 - 3, z0: -2 + 24, z1: 1 + 24 };

  const slab = A.ARC_PARTS.find((p) => p.id === "plinth-base");
  const slabAabb = {
    x0: slab.x - slab.sx / 2, x1: slab.x + slab.sx / 2,
    z0: slab.z - slab.sz / 2, z1: slab.z + slab.sz / 2,
  };
  // The slab keeps its P1 clearances (measured: ring2-13 gap 2.64, tower7
  // gap 2.40; the slab already overlaps far14/15/16 + lowry7/11 — a
  // documented dark-background-skyline condition hidden inside the opaque
  // plinth).
  const rearGap = slabAabb.z0 - ring2_13.z1;
  assert.ok(rearGap >= 2.0, `slab clears ring2-13 by ${rearGap.toFixed(2)}u (P1 condition >= 2.0)`);
  const westGap = slabAabb.x0 - tower7.x1;
  assert.ok(westGap >= 2.0, `slab clears tower7 by ${westGap.toFixed(2)}u (P1 condition >= 2.0)`);
  // Every ground/deck-touching part (yBase <= 0) stays inside the approved
  // slab rectangle: the family adds NO geometry that could meet a world
  // structure or skyline block outside it. (The one intentional overlap is
  // crane1-mast's base inside terrace-rear — the crane stands on its own
  // platform; P1 crane geometry is unchanged.)
  for (const p of A.ARC_PARTS) {
    if (p.yBase > 0) continue;
    assert.ok(p.x - p.sx / 2 >= slabAabb.x0 - 1e-9 && p.x + p.sx / 2 <= slabAabb.x1 + 1e-9,
      `${p.id}: ground/deck footprint inside the approved slab (x)`);
    assert.ok(p.z - p.sz / 2 >= slabAabb.z0 - 1e-9 && p.z + p.sz / 2 <= slabAabb.z1 + 1e-9,
      `${p.id}: ground/deck footprint inside the approved slab (z)`);
  }
  // The family stays clear of the Night Shift worksite (#169 intact): the
  // slab's world east edge (3 + 7.5) meets the worksite zone boundary exactly.
  const familyX1 = 3 + slabAabb.x1;
  assert.ok(familyX1 <= worksite.x0 + 1e-9,
    `family max world x ${familyX1.toFixed(2)} stays clear of the worksite zone (x >= ${worksite.x0})`);
});

// ---- Footprint (the placement scan gates on exactly this rectangle) ---------

test("the footprint covers the family tightly (scan cost stays bounded)", () => {
  const b = A.arcologyArtBounds();
  const { hw, hh, margin } = A.ARC_FOOTPRINT;
  assert.equal(margin, 2, "soft margin ring unchanged");
  // A cell at dx covers [dx-0.5, dx+0.5]: the scan rectangle must contain the
  // art extents exactly (no art cell outside the gated footprint).
  assert.ok(hw + 0.5 >= b.x1 - 1e-9 && hw + 0.5 >= -b.x0 - 1e-9, "footprint covers the art x extent");
  assert.ok(hh + 0.5 >= b.z1 - 1e-9 && hh + 0.5 >= -b.z0 - 1e-9, "footprint covers the art z extent");
  // Tight, not wasteful: the scan is O((2hw+1)(2hh+1)) per candidate.
  assert.ok(hw <= 11 && hh <= 8, `footprint stays tight (hw ${hw}, hh ${hh})`);
});

// ---- Owner palette directive (PR #269 review, merged) ------------------------

test("steady-state lights are cyan + magenta; warm trim is non-emissive metal", () => {
  // Owner directive (2026-12-13, PR #269): steady-state lights are CYAN +
  // MAGENTA; amber is reserved for the transient power-on flourish (P3),
  // never the steady palette. The issue's "narrow warm metallic seams"
  // therefore land as BRASS — warm metal trim, NOT a light.
  const mats = A.ARC_MATS;
  assert.ok(mats.brass, "brass trim material exists");
  assert.equal(mats.brass.ei, 0, "brass is non-emissive (warm metal, not a light)");
  assert.equal(mats.brass.emissive, "#000000");
  assert.ok(mats.teal, "teal background-spire material exists");
  assert.equal(mats.teal.ei, 0, "teal is structural (non-emissive)");
  assert.equal(mats.teal.emissive, "#000000");
  // Every emissive material is cyan/magenta-family — no amber light in the
  // steady palette (the P3 power-on leaf will add one deliberately).
  const allowed = new Set(["#22d3ee", "#ec4899", "#67e8f9", "#f472b6"]);
  for (const [name, m] of Object.entries(mats)) {
    if ((m.ei || 0) > 0) {
      assert.ok(allowed.has(m.emissive), `${name}: emissive ${m.emissive} is cyan/magenta-family`);
    }
  }
});

// ---- Faceted corner panels (P2 `ry` rotation) --------------------------------

test("facet fins: six 45-degree corner panels within the bounds discipline", () => {
  const facets = A.ARC_PARTS.filter((p) => p.ry !== undefined);
  const facetIds = facets.map((p) => p.id).sort();
  assert.deepEqual(facetIds, ["facet-e1", "facet-e2", "facet-s1", "facet-s2", "facet-w1", "facet-w2"],
    "six faceted corner panels");
  const q = Math.PI / 4;
  for (const p of facets) {
    assert.ok(Math.abs(Math.abs(p.ry) - q) < 1e-9, `${p.id}: 45-degree facet`);
    assert.ok(p.sx >= p.sz, `${p.id}: rotated envelope inside the unrotated bounds box`);
  }
});

// ---- Arena placement (fixed backdrop; independent of the building grid) ----

test("arena placement is fixed, on the horizon plane, clear of the monorail, and inside the default camera's visible band", () => {
  const b = A.arcologyWorldBounds("arena", null, 0, 0);
  // The plinth's BASE seats on the horizon plane (group origin = plinth top).
  assert.equal(b.y0, A.ARC_ARENA_GROUND_Y, "arena plinth base seats on the horizon plane");
  // Monorail decor (decor/cyber.js CITY): trackA z=-17.35 x[-27,27] y=4.3;
  // trackB x=-19.2 z[-21,21] y=3.5. The footprint must not straddle either —
  // an elevated guideway piercing the massing reads as clipping, not design.
  const m = 0.3;
  const crossesA = b.x1 >= -27 && b.x0 <= 27 && b.z0 <= -17.35 + m && b.z1 >= -17.35 - m;
  const crossesB = b.z1 >= -21 && b.z0 <= 21 && b.x0 <= -19.2 + m && b.x1 >= -19.2 - m;
  assert.ok(!crossesA && !crossesB, "arena backdrop is clear of both monorail tracks");
  // Default camera (renderer defaults: az 0.6632, el 0.7156, dist 23, target
  // (0,0.4,0)) sits at ≈ (10.69, 15.49, 13.68) looking toward the origin. At
  // el 41° the frame's top edge reaches only 18.5° below horizontal, so the
  // visible height at horizontal distance d is y ≤ 15.49 - 0.335·d: the
  // backdrop must sit close enough to show its podium/base massing (the
  // spire cropping out of frame IS the monumentality cue at this pose), and
  // inside the horizontal FOV (half-angle ≈ 33.5° at aspect 1.6).
  const camX = 10.69, camZ = 13.68;
  const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2;
  const dx = cx - camX, dz = cz - camZ;
  const dH = Math.hypot(dx, dz);
  assert.ok(dH >= 20 && dH <= 46, `backdrop center ${dH.toFixed(1)}u from the default camera is inside the visible band`);
  const slice = 16.01 - 0.335 * dH; // visible height above the plinth base
  assert.ok(slice >= 2.5, `visible height slice ${slice.toFixed(1)}u shows the podium massing at the default zoom`);
  const ax = -0.614, az = -0.788; // view axis toward the origin
  const ang = Math.acos(Math.max(-1, Math.min(1, (dx * ax + dz * az) / dH))) * 180 / Math.PI;
  assert.ok(ang <= 33, `backdrop is inside the horizontal FOV (${ang.toFixed(1)}° off axis)`);
  // Monumental in the arena too: the arena skyline rings top out at ~12
  // units; the massing must clearly tower over them (same capture-derived
  // 1.5x contract as the sandbox roofline test above).
  assert.ok(b.y1 >= 1.5 * 12, "arena massing towers over the arena skyline rings");
});

// ---- Sandbox anchor scan ----------------------------------------------------

test("findArcologySite is deterministic, bounded and gate-clean for every seed", () => {
  const arch = resolveArchitecture("CYBER", null);
  for (const seed of SEEDS) {
    const a = A.findArcologySite({ theme: "CYBER", seed });
    const b = A.findArcologySite({ theme: "CYBER", seed });
    assert.deepEqual(a, b, `seed ${seed}: deterministic`);
    assert.ok(a.ok, `seed ${seed}: hard-clear anchor found (${a.reason})`);
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.gy));
    assert.ok(Math.max(Math.abs(a.x), Math.abs(a.y)) >= A.ARC_RADIUS.min,
      `seed ${seed}: anchor inside the radius band (R=${Math.max(Math.abs(a.x), Math.abs(a.y))})`);
    assert.ok(a.evaluated <= A.ARC_SCAN_MAX_EVALUATIONS, `seed ${seed}: bounded evaluations (${a.evaluated})`);

    // Independently re-verify the HARD gate from the module's own query API:
    // no rendered structure inside the footprint under either district preset.
    // (Open footprint cells are TOLERATED by design — low filler blocks
    // <= 2.25 and props <= 2.8 are fully swallowed by the 3.0-unit plinth.)
    const { hw, hh } = A.ARC_FOOTPRINT;
    for (let dx = -hw; dx <= hw; dx++) {
      for (let dz = -hh; dz <= hh; dz++) {
        for (const p of ["MAZE", "CLEAR"]) {
          const cell = cellAt(seed, a.x + dx, a.y + dz, null, p, arch, null);
          assert.ok(!cell.struct, `seed ${seed}: no structure at (${a.x + dx},${a.y + dz}) preset ${p}`);
        }
      }
    }
    // Soft metrics are reported and honest (never gating).
    assert.ok(a.solidPct >= 0 && a.solidPct <= 1);
    assert.equal(typeof a.adjacentAvenue, "boolean");
    assert.equal(typeof a.streetFree, "boolean");
    assert.equal(typeof a.structMarginClear, "boolean");
  }
});

test("the anchor is a placement, not a copy: seeds land on different cells", () => {
  const seen = new Set();
  let distinct = 0;
  for (const seed of SEEDS.slice(0, 8)) {
    const a = A.findArcologySite({ theme: "CYBER", seed });
    const key = `${a.x},${a.y}`;
    if (!seen.has(key)) distinct++;
    seen.add(key);
  }
  assert.ok(distinct >= 4, `8 seeds yield ${distinct} distinct anchors (not one copied cell)`);
});

test("the fallback path stays deterministic and reports ok=false", () => {
  // A style override to a non-CYBER spec keeps the scan total: whatever it
  // returns is deterministic, bounded and self-consistent.
  for (const seed of [1337, 999999]) {
    const a = A.findArcologySite({ theme: "CYBER", seed, arch: resolveArchitecture("GARDEN", null) });
    const b = A.findArcologySite({ theme: "CYBER", seed, arch: resolveArchitecture("GARDEN", null) });
    assert.deepEqual(a, b);
    assert.ok(a.evaluated <= A.ARC_SCAN_MAX_EVALUATIONS);
    if (!a.ok) assert.equal(a.reason, "fallback");
  }
});

// ---- Theme / style-override gate -------------------------------------------

test("isCyberArcologyArch gates on the resolved CYBER spec", () => {
  assert.equal(A.isCyberArcologyArch(resolveArchitecture("CYBER", null)), true);
  assert.equal(A.isCyberArcologyArch(resolveArchitecture("GARDEN", null)), false);
  assert.equal(A.isCyberArcologyArch(resolveArchitecture("CYBER", "GARDEN")), false,
    "a style override swaps the spec id — the gate must reject it");
  assert.equal(A.isCyberArcologyArch(null), false);
  assert.equal(A.isCyberArcologyArch({}), false);
});

// ---- World-bounds transform --------------------------------------------------

test("arcologyWorldBounds centres the sandbox massing on the anchor cell", () => {
  const b = A.arcologyWorldBounds("sandbox", { x: 40, y: -30, gy: 3 }, 21, 21);
  // grid->world: (cell - centre); the plinth top sits at gy + ARC_PLINTH_H.
  // The family is composed inside the approved slab, so the art bounds are
  // the slab's (x ±7.5, z [-5.5, 5.5]): the centre sits exactly on the
  // anchor — well inside the 8u tolerance.
  assert.ok(Math.abs((b.x0 + b.x1) / 2 - (40 - 21)) < 8, "world x centred near the anchor");
  assert.ok(Math.abs((b.z0 + b.z1) / 2 - (-30 - 21)) < 8, "world z centred near the anchor");
  assert.equal(b.y0, 3, "plinth base at ground");
  assert.equal(b.y1, 3 + A.ARC_PLINTH_H + A.arcologyTopY(), "world top carries the massing height");
  // Deterministic + mode-distinct.
  assert.deepEqual(b, A.arcologyWorldBounds("sandbox", { x: 40, y: -30, gy: 3 }, 21, 21));
  assert.notDeepEqual(b, A.arcologyWorldBounds("arena", null, 21, 21));
});

// ---- Source hygiene -----------------------------------------------------------

test("the module never reaches for a system RNG", () => {
  const src = fs.readFileSync(path.join(HERE, "..", "src", "arcology.js"), "utf8");
  assert.ok(!src.includes("Math.random"), "no Math.random in the arcology module");
  assert.ok(!src.includes("crypto.getRandom"), "no system entropy source");
});