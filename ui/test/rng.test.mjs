// rng.js — deterministic seeded PRNG contracts (worm#68 world chronicle).
// The reference vectors below are the splitmix64 stream for seed 42, captured
// from the Rust renderer's Rng (renderer/src/game.rs) so the JS client stays
// bit-identical to the Rust client and to any earlier run.
import test from "node:test";
import assert from "node:assert/strict";
import { createRng, randomSeed } from "../src/rng.js";

// splitmix64 stream for seed 42 (Rust Rng::seeded(42)), first 5 draws.
const REF_FLOATS = [0.7281787395477295, 0.6127715110778809, 0.4327108860015869, 0.8305662870407104, 0.0017085075378417969];
const REF_INTS_0_21 = [18, 5, 11, 3, 5];

test("same seed reproduces the exact same stream (determinism)", () => {
  const a = createRng(1337), b = createRng(1337);
  for (let i = 0; i < 500; i++) {
    assert.equal(a.next(), b.next(), `draw ${i} diverged`);
    assert.equal(a.nextInt(0, 999), b.nextInt(0, 999));
  }
});

test("matches the Rust Rng reference stream bit-for-bit", () => {
  const r = createRng(42);
  for (let i = 0; i < REF_FLOATS.length; i++) {
    assert.ok(Math.abs(r.next() - REF_FLOATS[i]) < 1e-15, `float ${i} != rust reference`);
  }
  const r2 = createRng(42);
  for (let i = 0; i < REF_INTS_0_21.length; i++) {
    assert.equal(r2.nextInt(0, 21), REF_INTS_0_21[i], `int ${i} != rust reference`);
  }
});

test("different seeds diverge", () => {
  const a = createRng(1), b = createRng(2);
  let same = 0;
  for (let i = 0; i < 50; i++) if (a.next() === b.next()) same++;
  assert.ok(same < 5, "distinct seeds should not collide repeatedly");
});

test("next() is uniform in [0, 1)", () => {
  const r = createRng(7);
  let min = 1, max = 0;
  for (let i = 0; i < 5000; i++) {
    const v = r.next();
    assert.ok(v >= 0 && v < 1, `out of range: ${v}`);
    if (v < min) min = v;
    if (v > max) max = v;
  }
  assert.ok(min < 0.05 && max > 0.95, "stream should span the unit interval");
});

test("nextInt(lo, hi) is inclusive and clamps hi <= lo to lo", () => {
  const r = createRng(99);
  for (let i = 0; i < 2000; i++) {
    const v = r.nextInt(3, 9);
    assert.ok(v >= 3 && v <= 9, `out of range: ${v}`);
  }
  assert.equal(r.nextInt(5, 5), 5);
  assert.equal(r.nextInt(9, 2), 9); // hi <= lo -> lo (Rust parity)
});

test("pick(n) lands in [0, n)", () => {
  const r = createRng(5);
  for (let i = 0; i < 2000; i++) {
    const v = r.pick(6);
    assert.ok(v >= 0 && v < 6, `out of range: ${v}`);
  }
  assert.equal(r.pick(1), 0);
});

test("state()/restore() roundtrips the stream exactly", () => {
  const r = createRng(2024);
  for (let i = 0; i < 100; i++) r.next();
  const snap = r.state();
  const forward = [];
  for (let i = 0; i < 25; i++) forward.push(r.nextInt(0, 1000));
  r.restore(snap);
  for (let i = 0; i < 25; i++) {
    assert.equal(r.nextInt(0, 1000), forward[i], "restore must rewind the stream exactly");
  }
});

test("seed 0 still produces a full stream (forced odd)", () => {
  const r = createRng(0);
  const seen = new Set();
  for (let i = 0; i < 100; i++) seen.add(r.next());
  assert.ok(seen.size > 90, "seed 0 must not degenerate to a constant");
});

// ---- randomSeed (worm#365): world-identity rolls ---------------------------

test("randomSeed() yields positive 31-bit integers with real variance", () => {
  const seen = new Set();
  for (let i = 0; i < 500; i++) {
    const s = randomSeed();
    assert.ok(Number.isInteger(s), `not an integer: ${s}`);
    assert.ok(s >= 1 && s <= 0x7fffffff, `out of positive 31-bit range: ${s}`);
    seen.add(s);
  }
  assert.ok(seen.size > 450, `rolls must vary (got ${seen.size} distinct of 500)`);
});

test("randomSeed() falls back to Math.random without crypto.getRandomValues", () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  const restore = (desc) => {
    if (desc) Object.defineProperty(globalThis, "crypto", desc);
    else delete globalThis.crypto;
  };
  try {
    // Exercise the no-webcrypto branch (older engines / restricted contexts).
    // Node's crypto global is getter-only — defineProperty is the only stub.
    Object.defineProperty(globalThis, "crypto", {
      configurable: true, value: { getRandomValues: undefined },
    });
    for (let i = 0; i < 50; i++) {
      const s = randomSeed();
      assert.ok(Number.isInteger(s) && s >= 1 && s <= 0x7fffffff,
        `fallback seed out of range: ${s}`);
    }
  } finally {
    restore(saved);
  }
});