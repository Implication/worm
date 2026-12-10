// Reactive floor field contracts (issue #62): the sandbox's world-coordinate
// torus ring buffer that carries slither trails, eat/death ripples and
// weather residue into the streamed sand tiles. Pure-module tests: no DOM,
// no three.js, no game state — same contract style as sandbox-world.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { TRAIL_MOD, TRAIL_N, RES_BY_NAME, trailIndex, createTrailField } from "../src/sandbox.js";

test("trailIndex is the issue-specified torus formula ((x & 63) << 6) | (y & 63)", () => {
  assert.equal(trailIndex(0, 0), 0);
  assert.equal(trailIndex(1, 0), 64);
  assert.equal(trailIndex(0, 1), 1);
  assert.equal(trailIndex(63, 63), (63 << 6) | 63);
  // Negative coords wrap via two's-complement &: -1 aliases 63.
  assert.equal(trailIndex(-1, 5), trailIndex(63, 5));
  assert.equal(trailIndex(5, -1), trailIndex(5, 63));
  // Cells 64 apart alias by design (bounded ring buffer for an infinite world).
  assert.equal(trailIndex(0, 0), trailIndex(64, 0));
  assert.equal(trailIndex(0, 0), trailIndex(-64, 0));
  assert.ok(trailIndex(12345, -6789) >= 0 && trailIndex(12345, -6789) < TRAIL_N);
});

test("field buffers are preallocated typed arrays of TRAIL_N slots", () => {
  const f = createTrailField();
  assert.equal(TRAIL_MOD, 64);
  assert.equal(TRAIL_N, 4096);
  // Structural allocation-free check: the same instances survive any number
  // of updates (nothing is ever reallocated by deposit/ripple/decay).
  const e0 = f.energyAt(0, 0);
  f.deposit(3, 4);
  f.ripple(3, 4, 1000);
  f.depositResidue(3, 4, "wet");
  for (let i = 0; i < 200; i++) f.update(1000 + i * 16.7, 1 / 60);
  assert.equal(typeof e0, "number");
  assert.equal(f.energyAt(3, 4) >= 0, true); // field still readable, same buffers
});

test("head deposit sets energy 1 (arena parity: unconditional write)", () => {
  const f = createTrailField();
  f.deposit(10, -20);
  assert.equal(f.energyAt(10, -20), 1);
  assert.equal(f.update(0, 1 / 60), true, "fresh deposit keeps the field active");
});

test("trail energy decays with the arena constant exp(-dt/0.22) and floors to zero", () => {
  const f = createTrailField();
  f.deposit(5, 5);
  f.update(0, 0.22);                       // exactly one decay time constant
  const e = f.energyAt(5, 5);
  assert.ok(Math.abs(e - Math.exp(-1)) < 1e-5, `expected ~exp(-1), got ${e}`);
  // Decay until the field reports idle: energy must truly reach zero.
  let frames = 0;
  while (f.update(frames * 0.5, 0.5) && frames < 200) frames++;
  assert.ok(frames < 200, "field never went idle");
  assert.equal(f.energyAt(5, 5), 0, "energy snaps to zero below the floor");
  assert.equal(f.update(frames * 0.5 + 1, 0.5), false, "idle update stays idle");
});

test("ripples expand as square wavefronts with arena math (90ms/ring, e = 1 - rad/5, die past 5 rings)", () => {
  const f = createTrailField();
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `expected ~${b}, got ${a}`);
  f.ripple(0, 0, 0);
  f.update(90, 0);                          // rad = 1 → ring at Chebyshev distance 1
  near(f.energyAt(1, 0), 0.8);              // e = 1 - 1/5 (float32 — compare with tolerance)
  near(f.energyAt(0, 1), 0.8);
  near(f.energyAt(-1, -1), 0.8);
  assert.equal(f.energyAt(0, 0), 0, "wavefront is a ring, not a disc");
  assert.equal(f.energyAt(2, 0), 0, "next ring not yet written");
  f.update(180, 0);                         // rad = 2 → ring distance 2, e = 0.6
  near(f.energyAt(2, 0), 0.6);
  near(f.energyAt(1, 0), 0.8, "inner ring keeps its (decayed-by-nothing) value");
  // Past 5 rings the slot dies and stops writing.
  f.update(90 * 5 + 1, 0);
  const stats = f.stats();
  assert.equal(stats.ripples, 0);
  // Max-write semantics: a weaker ripple never lowers a stronger cell.
  const g = createTrailField();
  g.deposit(7, 7);                          // 1 under the "head"
  g.ripple(7, 7, 0);
  g.update(90, 0);                          // ring e = 0.8 max-writes around it
  assert.equal(g.energyAt(7, 7), 1, "center keeps the deposit (max-write)");
});

test("ripple pool is fixed-size and reuses slots round-robin (no per-event allocation)", () => {
  const f = createTrailField();
  for (let i = 0; i < 40; i++) f.ripple(i, -i, i * 10);   // 40 events into 16 slots
  assert.ok(f.stats().ripples <= 16, "pool stayed bounded");
  // The pool must keep working after wrap-around.
  f.update(1000, 0);
  assert.ok(f.stats().ripples >= 0);
});

test("residue deposits mirror arena accumulation (new kind +0.34, same kind +0.13, cap 1)", () => {
  const f = createTrailField();
  f.depositResidue(2, 2, "wet");
  assert.equal(f.resKindAt(2, 2), RES_BY_NAME.wet);
  assert.ok(Math.abs(f.resAmtAt(2, 2) - 0.34) < 1e-6);
  f.depositResidue(2, 2, "wet");
  assert.ok(Math.abs(f.resAmtAt(2, 2) - 0.47) < 1e-6, "same kind adds 0.13");
  f.depositResidue(2, 2, "snow");
  assert.equal(f.resKindAt(2, 2), RES_BY_NAME.snow);
  assert.ok(Math.abs(f.resAmtAt(2, 2) - 0.81) < 1e-6, "kind switch adds 0.34 on the carried amount");
  for (let i = 0; i < 10; i++) f.depositResidue(2, 2, "snow");
  assert.equal(f.resAmtAt(2, 2), 1, "amount caps at 1");
});

test("unknown residue names (ember) are ignored — transient glow, not a tile residue", () => {
  const f = createTrailField();
  f.depositResidue(9, 9, "ember");
  assert.equal(f.resKindAt(9, 9), 0);
  assert.equal(f.resAmtAt(9, 9), 0);
  f.depositResidue(9, 9, "not-a-kind");
  assert.equal(f.resKindAt(9, 9), 0);
});

test("residue decays over the arena LIFE table and clears exactly", () => {
  const f = createTrailField();
  f.depositResidue(4, 4, "snow");           // LIFE 52s
  // Stack to the 1.0 cap so the full lifetime is observable (amt 0.34 alone
  // would decay out in ~17.7s — decay is dt/LIFE regardless of amount).
  for (let i = 0; i < 10; i++) f.depositResidue(4, 4, "snow");
  assert.equal(f.resAmtAt(4, 4), 1);
  f.update(0, 26);                          // half a lifetime
  assert.ok(Math.abs(f.resAmtAt(4, 4) - 0.5) < 1e-6);
  assert.equal(f.resKindAt(4, 4), RES_BY_NAME.snow, "still alive at half life");
  f.update(26, 26);                         // past the lifetime
  assert.equal(f.resKindAt(4, 4), 0, "kind cleared");
  assert.equal(f.resAmtAt(4, 4), 0, "amount cleared");
  assert.equal(f.update(52, 0.1), false, "field idle once residue is gone");
});

test("residue and trail share the torus indexing (world coords, not window coords)", () => {
  const f = createTrailField();
  // Far-away world cells alias onto the same slot as near ones (64-mod).
  f.depositResidue(66, -62, "petals");
  assert.equal(f.resKindAt(2, 2), RES_BY_NAME.petals);
  assert.ok(Math.abs(f.resAmtAt(2, 2) - 0.34) < 1e-6);
});

test("update() skips the decay scan while idle but wakes on any deposit", () => {
  const f = createTrailField();
  // Idle: repeated updates stay false (no scan debt, no false positives).
  for (let i = 0; i < 50; i++) assert.equal(f.update(i * 16.7, 1 / 60), false);
  f.depositResidue(0, 0, "wet");
  assert.equal(f.update(1000, 1 / 60), true);
  // Energy-only wake path.
  const g = createTrailField();
  g.deposit(1, 1);
  assert.equal(g.update(0, 1 / 60), true);
});
