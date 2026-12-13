// Signature-shot candidate contract tests (worm#124, A5).
//
// Issue work items under test:
//  1. "Expose bounded read-only candidates with stable ID, generation,
//     coordinates, radius and expiry. Copy values, not mesh references. Only
//     emit live, loaded targets. No full scene traversal per frame."
//  2. "Compose CYBER train crossing with skyline depth, GARDEN pond drift
//     toward a lantern or torii, VOLCANO harbor reveal toward the caldera.
//     Verify actual anchors before choosing framing; never fabricate a target
//     at origin."
//  3. "Frame subject with lead room, horizon and foreground; suppress occluded
//     or stale shots. Use generic fallback in other themes and outside authored
//     areas."
//
// The module under test is pure and DOM-free: every scenario is a synthetic
// input bag with fake anchor pools, so the contracts below replay exactly.
// Anchor coordinates mirror the authored layouts verified during discovery
// (arena CITY chords, the vermillion torii at (15.2, 0), the volcano pier
// promenade at (24.5, 10.6) and the summit crater vents) — see
// ui/src/signature-shots.js for the composition constants' provenance.
import test from "node:test";
import assert from "node:assert/strict";
import {
  collectSignatureCandidates,
  SIG_TTL_SANDBOX,
  SIG_TTL_ARENA,
} from "../src/signature-shots.js";
import { CITY } from "../src/decor/cyber.js";

const T0 = 1000; // fake clock origin (seconds)

// ---- harness ---------------------------------------------------------------

/** A fake anchor pool shaped like the renderer's real ones (n + slots). */
function pool(records, cap = 8) {
  const arr = Array.from({ length: cap }, () => ({
    x: 0, y: 0, z: 0, sx: 1, sy: 1, sz: 1, kind: "", color: 0xffffff, yaw: 0, phase: 0,
  }));
  records.forEach((r, i) => Object.assign(arr[i], r));
  arr.n = records.length;
  return arr;
}

function baseInput(over) {
  return {
    theme: "CYBER",
    sandbox: false,
    now: T0,
    generation: 3,
    subject: { x: 0, y: 0.4, z: 0 },
    focus: { x: 0, z: 0 },
    cx: 10.5,
    cz: 7.5,
    window: null,
    cyber: { live: true, avenueStep: 0 },
    garden: null,
    volcano: null,
    ...over,
  };
}

// Arena CYBER: the authored CITY chords cross at (trackB.x, ·, trackA.z).
const CROSS_X = CITY.trackB.x + 4; // lead room along the x-running chord
const CROSS_Y = (CITY.trackA.y + CITY.trackB.y) / 2;
const CROSS_Z = CITY.trackA.z;

// ---- work item 2: CYBER — train crossing with skyline depth ----------------

test("CYBER arena: the authored crossing, framed with lead room and frozen", () => {
  const out = collectSignatureCandidates(baseInput({}));
  assert.equal(out.length, 1);
  const r = out[0];
  assert.equal(r.id, "sig:cyber:crossing");
  assert.equal(r.generation, 3);
  assert.equal(r.theme, "CYBER");
  assert.equal(r.kind, "crossing");
  // The composed target: crossing + 4 units of lead room along the longer
  // (x-running) chord, at mid-track height. Never the origin.
  assert.ok(Math.abs(r.x - CROSS_X) < 1e-12, `x ${r.x} != ${CROSS_X}`);
  assert.ok(Math.abs(r.y - CROSS_Y) < 1e-12);
  assert.ok(Math.abs(r.z - CROSS_Z) < 1e-12);
  assert.ok(r.radius > 0);
  assert.equal(r.expiresAt, T0 + SIG_TTL_ARENA);
  // Framing hint present: the camera looks north-east so the skyline reads
  // with depth behind the crossing (verified azimuth convention: camera =
  // target + (sin az, ·, cos az)·d, so az = -3π/4 puts it south-west).
  assert.ok(Math.abs(r.frame.az - (-3 * Math.PI / 4)) < 1e-12);
  assert.ok(r.frame.el > 0 && r.frame.el < 0.6, "horizon-keeping elevation");
  assert.ok(r.frame.dist > 0);
});

test("CYBER arena: train liveness off ⇒ no candidate (generic fallback)", () => {
  const out = collectSignatureCandidates(baseInput({ cyber: { live: false, avenueStep: 0 } }));
  assert.deepEqual([...out], []);
});

test("CYBER sandbox: avenue-grid crossing near focus, stable id per line pair", () => {
  // focus (scene 60, 65) with cx=cz=0 ⇒ world (60, 65); avenueStep 13.
  // z-running lines sit at world x = k·13 (k%3==2) ⇒ k=5 (x=65);
  // x-running lines at world z = k·13 (k%3==1) ⇒ k=4 (z=52).
  const input = baseInput({
    sandbox: true,
    cyber: { live: true, avenueStep: 13 },
    focus: { x: 60, z: 65 },
    cx: 0,
    cz: 0,
    window: { ox: 60, oy: 65, half: 36 },
  });
  const out = collectSignatureCandidates(input);
  assert.equal(out.length, 1);
  const r = out[0];
  assert.equal(r.id, "sig:cyber:xline4:zline5");
  assert.equal(r.kind, "crossing");
  assert.equal(r.y, 3.4); // streamed monorail deck height
  assert.ok(Math.abs(r.x - 69) < 1e-12); // 65 + lead room
  assert.ok(Math.abs(r.z - 52) < 1e-12);
  assert.equal(r.expiresAt, T0 + SIG_TTL_SANDBOX);
});

test("CYBER sandbox: evicted window (occlusion gate) ⇒ no candidate", () => {
  const out = collectSignatureCandidates(baseInput({
    sandbox: true,
    cyber: { live: true, avenueStep: 13 },
    focus: { x: 60, z: 65 },
    cx: 0,
    cz: 0,
    window: { ox: -100, oy: -100, half: 36 }, // crossing no longer streamed
  }));
  assert.deepEqual([...out], []);
});

test("CYBER sandbox: district/train gate off ⇒ no candidate", () => {
  // updateSandTrains streams nothing without the cyber-tokyo arch + district.
  const out = collectSignatureCandidates(baseInput({
    sandbox: true,
    cyber: { live: false, avenueStep: 0 },
    focus: { x: 60, z: 65 },
    cx: 0, cz: 0,
    window: { ox: 60, oy: 65, half: 36 },
  }));
  assert.deepEqual([...out], []);
});

// ---- work item 2: GARDEN — pond drift toward a lantern or torii ------------

function gardenInput(over) {
  return baseInput({
    theme: "GARDEN",
    focus: { x: 12, z: 0 },
    garden: {
      torii: pool([{ x: 15.2, z: 0, gy: 0.3 }]),
      lanterns: pool([]),
      waters: pool([{ x: 10, z: 0, gy: 0.3 }, { x: 40, z: 30, gy: 0.3 }]),
    },
    ...over,
  });
}

test("GARDEN arena: pond drift composed gate-ward with lead room", () => {
  const out = collectSignatureCandidates(gardenInput({}));
  assert.equal(out.length, 1);
  const r = out[0];
  assert.equal(r.id, "sig:garden:torii:15.2:0");
  assert.equal(r.theme, "GARDEN");
  assert.equal(r.kind, "drift");
  // Pond (10, 0) → gate (15.2, 0): target at 55% of the axis (lead room),
  // lifted above the water; camera az looks gate-ward (−dx, −dz offset).
  assert.ok(Math.abs(r.x - (10 + 5.2 * 0.55)) < 1e-12);
  assert.ok(Math.abs(r.z - 0) < 1e-12);
  assert.ok(Math.abs(r.y - (0.3 + 1.2)) < 1e-12);
  assert.ok(Math.abs(r.frame.az - Math.atan2(-5.2, 0)) < 1e-12);
  // dist scales with the axis span, clamped to the authored band.
  assert.ok(Math.abs(r.frame.dist - Math.max(16, Math.min(34, 5.2 * 1.6))) < 1e-12);
  assert.ok(Math.abs(r.radius - (5.2 / 2 + 3)) < 1e-12);
  assert.equal(r.expiresAt, T0 + SIG_TTL_ARENA);
});

test("GARDEN arena: no torii ⇒ nearest lantern is the gate", () => {
  const out = collectSignatureCandidates(gardenInput({
    garden: {
      torii: pool([]),
      lanterns: pool([{ x: 14, z: 1, gy: 0.3 }]),
      waters: pool([{ x: 10, z: 0, gy: 0.3 }]),
    },
  }));
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "sig:garden:lantern:14:1");
});

test("GARDEN: missing gate or pond ⇒ no candidate (never fabricates)", () => {
  const noGate = collectSignatureCandidates(gardenInput({
    garden: { torii: pool([]), lanterns: pool([]), waters: pool([{ x: 10, z: 0, gy: 0.3 }]) },
  }));
  assert.deepEqual([...noGate], []);
  const noPond = collectSignatureCandidates(gardenInput({
    garden: { torii: pool([{ x: 15.2, z: 0 }]), lanterns: pool([]), waters: pool([]) },
  }));
  assert.deepEqual([...noPond], []);
});

test("GARDEN: degenerate gate standing on the pond cell ⇒ no candidate", () => {
  const out = collectSignatureCandidates(gardenInput({
    garden: {
      torii: pool([{ x: 10, z: 0 }]),
      lanterns: pool([]),
      waters: pool([{ x: 10, z: 0, gy: 0.3 }]),
    },
  }));
  assert.deepEqual([...out], []);
});

test("GARDEN sandbox: gate evicted outside the streamed window ⇒ no candidate", () => {
  const out = collectSignatureCandidates(gardenInput({
    sandbox: true,
    cx: 0, cz: 0,
    window: { ox: 100, oy: 100, half: 36 },
  }));
  assert.deepEqual([...out], []);
});

// ---- work item 2: VOLCANO — harbor reveal toward the caldera ---------------

function volcanoInput(over) {
  return baseInput({
    theme: "VOLCANO",
    volcano: {
      vents: pool([
        { x: -23.8, y: 7.9, z: -19.7, sx: 2.3, kind: "crater" }, // summit
        { x: -19.6, y: 3.6, z: -15.8, sx: 1.1, kind: "crater" }, // flank
        { x: 5, y: 1, z: 5, sx: 3, kind: "geyser" }, // not a crater
      ]),
      paths: pool([{ x: 24.5, y: 0.47, z: 10.6, kind: "pier" }]),
    },
    ...over,
  });
}

test("VOLCANO arena: harbor reveal — pier subject, dominant crater, caldera-ward axis", () => {
  const out = collectSignatureCandidates(volcanoInput({}));
  assert.equal(out.length, 1);
  const r = out[0];
  assert.equal(r.id, "sig:volcano:reveal:-23.8:-19.7");
  assert.equal(r.theme, "VOLCANO");
  assert.equal(r.kind, "reveal");
  // Subject is the harbor (pier), lifted just above the deck.
  assert.ok(Math.abs(r.x - 24.5) < 1e-12);
  assert.ok(Math.abs(r.z - 10.6) < 1e-12);
  assert.ok(Math.abs(r.y - (0.47 + 1.2)) < 1e-12);
  // The reveal axis: camera sits beyond the pier, away from the caldera, so
  // the cone rises behind the harbor (az offset direction = pier − caldera).
  const dx = 24.5 - -23.8;
  const dz = 10.6 - -19.7;
  const span = Math.hypot(dx, dz);
  assert.ok(Math.abs(r.frame.az - Math.atan2(dx, dz)) < 1e-12);
  assert.ok(Math.abs(r.frame.dist - Math.max(28, Math.min(48, span * 0.7))) < 1e-12);
  assert.ok(Math.abs(r.radius - (span / 2 + 4)) < 1e-12);
  assert.ok(span > r.radius * 0 && span / 2 > 8, "reveal axis has real separation");
});

test("VOLCANO: untagged pier paths ⇒ no candidate (the kind tag is the anchor)", () => {
  const out = collectSignatureCandidates(volcanoInput({
    volcano: {
      vents: pool([{ x: -23.8, y: 7.9, z: -19.7, sx: 2.3, kind: "crater" }]),
      paths: pool([{ x: 24.5, y: 0.47, z: 10.6, kind: "" }]), // untagged
    },
  }));
  assert.deepEqual([...out], []);
});

test("VOLCANO: no crater vent ⇒ no candidate", () => {
  const out = collectSignatureCandidates(volcanoInput({
    volcano: {
      vents: pool([{ x: 5, y: 1, z: 5, sx: 3, kind: "geyser" }]),
      paths: pool([{ x: 24.5, y: 0.47, z: 10.6, kind: "pier" }]),
    },
  }));
  assert.deepEqual([...out], []);
});

test("VOLCANO: degenerate reveal span (< 8) ⇒ no candidate", () => {
  const out = collectSignatureCandidates(volcanoInput({
    volcano: {
      vents: pool([{ x: -23.8, y: 7.9, z: -19.7, sx: 2.3, kind: "crater" }]),
      paths: pool([{ x: -20, y: 0.47, z: -16, kind: "pier" }]), // span ≈ 5.3
    },
  }));
  assert.deepEqual([...out], []);
});

test("VOLCANO sandbox: harbor evicted outside the streamed window ⇒ no candidate", () => {
  const out = collectSignatureCandidates(volcanoInput({
    sandbox: true,
    cx: 0, cz: 0,
    window: { ox: 500, oy: 500, half: 36 },
  }));
  assert.deepEqual([...out], []);
});

// ---- work item 3: generic fallback, staleness, value copies ----------------

test("generic themes fall back to the base candidates (no signature)", () => {
  for (const theme of ["EERIE", "DESSERT", "FOREST", "MYSTIC", "something-new"]) {
    const out = collectSignatureCandidates(baseInput({ theme }));
    assert.deepEqual([...out], [], theme);
  }
});

test("non-object input ⇒ empty frozen list", () => {
  for (const bad of [null, undefined, 42, "CYBER", []]) {
    const out = collectSignatureCandidates(bad);
    assert.ok(Array.isArray(out));
    assert.equal(out.length, 0);
    assert.ok(Object.isFrozen(out));
  }
});

test("records are frozen value copies — pool mutation never reaches them", () => {
  const input = gardenInput({});
  const out = collectSignatureCandidates(input);
  const r = out[0];
  assert.ok(Object.isFrozen(out), "list frozen");
  assert.ok(Object.isFrozen(r), "record frozen");
  assert.ok(Object.isFrozen(r.frame), "frame frozen");
  // Plain data only: no mesh/pool references survive into the record.
  assert.equal(r.waters, undefined);
  assert.equal(r.garden, undefined);
  const before = { x: r.x, z: r.z };
  // Mutate the authored pool after collection (a streamed rebuild would).
  input.garden.torii[0].x = 99;
  input.garden.torii[0].z = -99;
  assert.equal(r.x, before.x, "emitted record unchanged");
  assert.equal(r.z, before.z, "emitted record unchanged");
  // Re-collection sees the new pool contents (values are re-copied).
  const out2 = collectSignatureCandidates(input);
  assert.notEqual(out2[0].id, r.id, "id follows the pool");
});

test("expiry horizon: arena 30 s, sandbox 6 s (revalidated every frame)", () => {
  const arena = collectSignatureCandidates(baseInput({}));
  assert.equal(arena[0].expiresAt - T0, SIG_TTL_ARENA);
  const sand = collectSignatureCandidates(baseInput({
    sandbox: true,
    cyber: { live: true, avenueStep: 13 },
    focus: { x: 0, z: 0 },
    cx: 0, cz: 0,
    window: { ox: 0, oy: 0, half: 36 },
  }));
  assert.equal(sand.length, 1);
  assert.equal(sand[0].expiresAt - T0, SIG_TTL_SANDBOX);
});

test("generation stamp: records carry the renderer's anchor generation", () => {
  const a = collectSignatureCandidates(baseInput({ generation: 7 }));
  assert.equal(a[0].generation, 7);
  const b = collectSignatureCandidates(baseInput({ generation: 8 }));
  assert.equal(b[0].generation, 8);
  // Stable ID across generations: the identity is the anchor, so evidence can
  // correlate a record with its predecessors across a rebuild.
  assert.equal(a[0].id, b[0].id);
});

test("bounded: at most one candidate, pool scans stay within caps", () => {
  // A full-capacity volcano pool (128 vents + 64 paths) still yields ≤ 1 and
  // the scan is over the authored pool — the module never sees the scene.
  const vents = pool(Array.from({ length: 128 }, (_, i) => ({
    x: (i % 16) - 8, y: 1, z: Math.floor(i / 16) - 4, sx: 1 + (i % 5) * 0.2, kind: "crater",
  })), 128);
  const paths = pool(Array.from({ length: 64 }, (_, i) => ({
    x: i - 32, y: 0.5, z: 12, kind: i === 40 ? "pier" : "",
  })), 64);
  const out = collectSignatureCandidates(baseInput({
    theme: "VOLCANO",
    volcano: { vents, paths },
  }));
  assert.ok(out.length <= 1);
  assert.equal(out.length, 1);
  // Largest sx wins the crater pick: sx = 1 + 4*0.2 = 1.8 at i%5==4.
  assert.equal(out[0].id.startsWith("sig:volcano:reveal:"), true);
});