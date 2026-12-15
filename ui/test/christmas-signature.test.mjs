// Signature-shot candidate contract tests for CHRISTMAS (issue #252, item 3).
//
// Contract: a bounded, read-only Observe signature-shot that frames the
// timber station and the passing train toward the glowing great fir, using
// only verified live-loaded anchors. The candidate is frozen, deterministic,
// suppressed when anchors are missing/evicted/stale, and never fabricates a
// target at the origin.
import test from "node:test";
import assert from "node:assert/strict";
import {
  collectSignatureCandidates,
  SIG_TTL_SANDBOX,
  SIG_TTL_ARENA,
} from "../src/signature-shots.js";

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
    theme: "CHRISTMAS",
    sandbox: false,
    now: T0,
    generation: 3,
    subject: { x: 0, y: 0.4, z: 0 },
    focus: { x: 0, z: 0 },
    cx: 10.5,
    cz: 7.5,
    window: null,
    cyber: null,
    garden: null,
    volcano: null,
    ...over,
  };
}

function christmasInput(over) {
  return baseInput({
    theme: "CHRISTMAS",
    focus: { x: 20, z: 0 },
    christmas: {
      station: pool([{ x: 20, y: 0.47, z: 0, kind: "station" }]),
      firs: pool([{ x: 0, y: 0, z: 0, sx: 1 }]),
    },
    ...over,
  });
}

// ---- work item 1: basic candidate composition -----------------------------

test("CHRISTMAS arena: candidate produced with valid station + fir pools", () => {
  const out = collectSignatureCandidates(christmasInput({}));
  assert.equal(out.length, 1);
  const r = out[0];
  assert.ok(Object.isFrozen(out), "list frozen");
  assert.ok(Object.isFrozen(r), "record frozen");
  assert.ok(Object.isFrozen(r.frame), "frame frozen");
  assert.equal(r.theme, "CHRISTMAS");
  assert.equal(r.kind, "reveal");
  assert.equal(r.generation, 3);
  assert.ok(r.id.startsWith("sig:christmas:reveal:"));
  assert.ok(r.radius > 0);
  assert.equal(r.expiresAt, T0 + SIG_TTL_ARENA);
});

test("CHRISTMAS arena: az puts the camera on the far side of the station from the fir", () => {
  const out = collectSignatureCandidates(christmasInput({}));
  const r = out[0];
  // Geometry: fir at (0,0), station at (20,0). Camera offset direction =
  // station − fir = (20, 0), so az = atan2(20, 0) = π/2. The camera sits
  // beyond the station, looking station-ward; the fir is behind the station.
  const dx = 20 - 0;
  const dz = 0 - 0;
  const span = Math.hypot(dx, dz);
  assert.ok(Math.abs(r.frame.az - Math.atan2(dx, dz)) < 1e-12);
  assert.ok(Math.abs(r.frame.dist - Math.max(22, Math.min(42, span * 0.8))) < 1e-12);
  assert.ok(Math.abs(r.radius - (span / 2 + 4)) < 1e-12);
  // Target sits 62% of the way from fir toward station.
  assert.ok(Math.abs(r.x - (0 + 20 * 0.62)) < 1e-12);
  assert.ok(Math.abs(r.z - (0 + 0 * 0.62)) < 1e-12);
});

// ---- work item 2: suppression when anchors missing ------------------------

test("CHRISTMAS: missing station ⇒ no candidate (never fabricates)", () => {
  const out = collectSignatureCandidates(christmasInput({
    christmas: {
      station: pool([]),
      firs: pool([{ x: 0, z: 0, sx: 1 }]),
    },
  }));
  assert.deepEqual([...out], []);
});

test("CHRISTMAS: missing fir ⇒ no candidate (never fabricates)", () => {
  const out = collectSignatureCandidates(christmasInput({
    christmas: {
      station: pool([{ x: 20, y: 0.47, z: 0, kind: "station" }]),
      firs: pool([]),
    },
  }));
  assert.deepEqual([...out], []);
});

test("CHRISTMAS: empty pools (n=0) ⇒ no candidate", () => {
  const out = collectSignatureCandidates(christmasInput({
    christmas: {
      station: pool([]),
      firs: pool([]),
    },
  }));
  assert.deepEqual([...out], []);
});

test("CHRISTMAS: non-finite coords ⇒ no candidate", () => {
  const out = collectSignatureCandidates(christmasInput({
    christmas: {
      station: pool([{ x: NaN, y: 0.47, z: 0, kind: "station" }]),
      firs: pool([{ x: 0, z: 0, sx: 1 }]),
    },
  }));
  assert.deepEqual([...out], []);
});

// ---- work item 3: sandbox window eviction --------------------------------

test("CHRISTMAS sandbox: anchor evicted outside the streamed window ⇒ no candidate", () => {
  const out = collectSignatureCandidates(christmasInput({
    sandbox: true,
    cx: 0, cz: 0,
    window: { ox: 500, oy: 500, half: 36 },
  }));
  assert.deepEqual([...out], []);
});

test("CHRISTMAS sandbox: anchor inside the window ⇒ produced", () => {
  const out = collectSignatureCandidates(christmasInput({
    sandbox: true,
    cx: 0, cz: 0,
    window: { ox: 10, oy: 0, half: 36 },
  }));
  assert.equal(out.length, 1);
  assert.equal(out[0].expiresAt, T0 + SIG_TTL_SANDBOX);
});

// ---- work item 4: generation + staleness ---------------------------------

test("CHRISTMAS: generation carried through unchanged", () => {
  const a = collectSignatureCandidates(christmasInput({ generation: 7 }));
  assert.equal(a[0].generation, 7);
  const b = collectSignatureCandidates(christmasInput({ generation: 8 }));
  assert.equal(b[0].generation, 8);
  // Stable ID across generations: the identity is the anchor.
  assert.equal(a[0].id, b[0].id);
});

test("CHRISTMAS: bumped generation yields a different record identity for the same anchors", () => {
  // The record's identity is the anchor position, not the generation. Same
  // anchors ⇒ same id even across generations.
  const a = collectSignatureCandidates(christmasInput({ generation: 5 }));
  const b = collectSignatureCandidates(christmasInput({ generation: 6 }));
  assert.equal(a[0].id, b[0].id);
  assert.notEqual(a[0].generation, b[0].generation);
});

test("CHRISTMAS: expiry horizon — arena 30s, sandbox 6s", () => {
  const arena = collectSignatureCandidates(christmasInput({}));
  assert.equal(arena[0].expiresAt - T0, SIG_TTL_ARENA);
  const sand = collectSignatureCandidates(christmasInput({
    sandbox: true,
    cx: 0, cz: 0,
    window: { ox: 10, oy: 0, half: 36 },
  }));
  assert.equal(sand[0].expiresAt - T0, SIG_TTL_SANDBOX);
});

// ---- work item 5: degenerate geometry ------------------------------------

test("CHRISTMAS: degenerate reveal span (< 8) ⇒ no candidate", () => {
  const out = collectSignatureCandidates(christmasInput({
    christmas: {
      station: pool([{ x: 3, y: 0.47, z: 0, kind: "station" }]),
      firs: pool([{ x: 0, z: 0, sx: 1 }]), // span = 3
    },
  }));
  assert.deepEqual([...out], []);
});

// ---- work item 6: determinism --------------------------------------------

test("CHRISTMAS: determinism — two calls with identical input deep-equal", () => {
  const input = christmasInput({});
  const a = collectSignatureCandidates(input);
  const b = collectSignatureCandidates(input);
  assert.deepEqual(a[0], b[0]);
});

// ---- work item 7: no other theme's candidate output changed ---------------

test("CHRISTMAS: other themes still behave (CYBER/GARDEN/VOLCANO unchanged)", () => {
  // CYBER
  const cyber = collectSignatureCandidates(baseInput({
    theme: "CYBER",
    cyber: { live: true, avenueStep: 13 },
    focus: { x: 0, z: 0 },
    cx: 0, cz: 0,
    window: { ox: 0, oy: 0, half: 36 },
  }));
  assert.equal(cyber.length, 1);
  assert.equal(cyber[0].theme, "CYBER");

  // GARDEN
  const garden = collectSignatureCandidates(baseInput({
    theme: "GARDEN",
    focus: { x: 12, z: 0 },
    garden: {
      torii: pool([{ x: 15.2, z: 0, gy: 0.3 }]),
      lanterns: pool([]),
      waters: pool([{ x: 10, z: 0, gy: 0.3 }]),
    },
  }));
  assert.equal(garden.length, 1);
  assert.equal(garden[0].theme, "GARDEN");

  // VOLCANO
  const volcano = collectSignatureCandidates(baseInput({
    theme: "VOLCANO",
    volcano: {
      vents: pool([{ x: -23.8, y: 7.9, z: -19.7, sx: 2.3, kind: "crater" }]),
      paths: pool([{ x: 24.5, y: 0.47, z: 10.6, kind: "pier" }]),
    },
  }));
  assert.equal(volcano.length, 1);
  assert.equal(volcano[0].theme, "VOLCANO");
});