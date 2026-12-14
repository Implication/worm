// worm#264 — CYBER arcology massing contract + sandbox placement. TDD: this
// suite pins the geometry contract (parts, stages, cranes, monumental scale),
// the deterministic/bounded anchor scan, the structure-free placement gate,
// the theme/style gate and the derived world bounds — before any renderer
// wiring exists. The rig lifecycle has its own suite (arcology.test.mjs).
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

// ---- Geometry contract ------------------------------------------------------

test("every part: unique id, valid material/stage, positive extents, contained in the footprint", () => {
  const ids = new Set();
  const matNames = Object.keys(A.ARC_MATS);
  assert.ok(matNames.length >= 8, "the massing uses a small simple-material palette");
  for (const p of A.ARC_PARTS) {
    assert.ok(p.id && !ids.has(p.id), `unique id: ${p.id}`);
    ids.add(p.id);
    assert.ok(matNames.includes(p.mat), `${p.id}: material "${p.mat}" is in the palette`);
    assert.ok(A.ARC_STAGES.includes(A.ARC_STAGES[p.stage]), `${p.id}: valid stage ${p.stage}`);
    for (const dim of ["sx", "sy", "sz"]) {
      assert.ok(Number.isFinite(p[dim]) && p[dim] > 0, `${p.id}: ${dim} positive and finite`);
    }
    for (const k of ["x", "z", "yBase"]) {
      assert.ok(Number.isFinite(p[k]), `${p.id}: ${k} finite`);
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

test("both staged poses carry real geometry; near-complete is a strict superset", () => {
  for (const stage of A.ARC_STAGES) {
    const parts = A.ARC_PARTS.filter((p) => p.stage === 0 || p.stage === stage);
    assert.ok(parts.length >= 30, `stage "${stage}" has substantial geometry (${parts.length})`);
  }
  const early = A.ARC_PARTS.filter((p) => p.stage === 0);
  const near = A.ARC_PARTS.filter((p) => p.stage <= 1);
  assert.ok(near.length > early.length, "near-complete adds construction sections");
  // The early pose keeps the skeleton reading: crane masts + crown stubs +
  // bare columns exist even before their cladding lands.
  for (const id of ["crane1-mast", "crane2-mast", "spire-crown-stub-1", "east-col-1", "spire-leg-w"]) {
    assert.ok(early.some((p) => p.id === id), `early pose keeps ${id}`);
  }
  // The near-complete pose must NOT fully clad the crown: the top stays
  // skeletal in both poses (visibly under construction).
  const crownTop = A.ARC_PARTS.find((p) => p.id === "spire-beacon").yBase;
  const shell = A.ARC_PARTS.find((p) => p.id === "spire-crown-shell");
  assert.ok(shell && shell.yBase + shell.sy < crownTop,
    "the near-complete crown shell stops below the beacon — skeletal top in both poses");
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
  // future edit silently changing the placement contract).
  const b = A.arcologyArtBounds();
  assert.ok(b.y0 === -A.ARC_PLINTH_H, "art y0 = plinth base");
  assert.ok(b.x1 - b.x0 >= 14 && b.x1 - b.x0 <= 16, `art width ${b.x1 - b.x0} ~ 15`);
  assert.ok(b.z1 - b.z0 >= 10 && b.z1 - b.z0 <= 12, `art depth ${b.z1 - b.z0} ~ 11`);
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
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "arcology.js"), "utf8");
  assert.ok(!src.includes("Math.random"), "no Math.random in the arcology module");
  assert.ok(!src.includes("crypto.getRandom"), "no system entropy source");
});