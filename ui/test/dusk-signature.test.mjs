import test from "node:test";
import assert from "node:assert/strict";
import {
  collectSignatureCandidates,
  SIG_TTL_SANDBOX,
  SIG_TTL_ARENA,
} from "../src/signature-shots.js";
import { makeDuskAnchors, writeDuskAnchors } from "../src/decor/dusk-anchors.js";

const T0 = 1000;

function pool(records, cap = 8) {
  const arr = Array.from({ length: cap }, () => ({ id: "", kind: "", x: 0, y: 0, z: 0 }));
  records.forEach((record, i) => Object.assign(arr[i], record));
  arr.n = records.length;
  return arr;
}

function duskInput(over = {}) {
  return {
    theme: "DUSK",
    sandbox: true,
    now: T0,
    generation: 4,
    subject: { x: 0, y: 0.4, z: 0 },
    focus: { x: 0, z: 0 },
    cx: 0,
    cz: 0,
    window: { ox: 0, oy: 0, half: 40 },
    dusk: {
      gen: 4,
      gate: pool([{ id: "gate", kind: "arch", x: -12, y: 1, z: 0, gen: 4 }]),
      chapel: pool([{ id: "chapel", kind: "belltower", x: 12, y: 3, z: 0, gen: 4, towerY: 12 }]),
    },
    ...over,
  };
}

test("DUSK sandbox: live gate-to-belltower reveal is bounded and frozen", () => {
  const out = collectSignatureCandidates(duskInput());
  assert.equal(out.length, 1);
  const r = out[0];
  assert.ok(Object.isFrozen(out) && Object.isFrozen(r) && Object.isFrozen(r.frame));
  assert.equal(r.theme, "DUSK");
  assert.equal(r.kind, "reveal");
  assert.equal(r.generation, 4);
  assert.equal(r.expiresAt, T0 + SIG_TTL_SANDBOX);
  assert.ok(r.id.startsWith("sig:dusk:reveal:"));
  assert.ok(r.x > -12 && r.x < 12, "target stays on the gate-to-chapel axis");
  assert.ok(Math.abs(r.frame.az - Math.atan2(-24, 0)) < 1e-12);
  assert.ok(r.frame.dist >= 20 && r.frame.dist <= 40);
  assert.ok(r.radius > 12);
});

test("DUSK arena: authored gate and belltower produce a reveal with arena expiry", () => {
  const anchors = makeDuskAnchors();
  writeDuskAnchors(anchors);
  const input = duskInput({ sandbox: false, window: null, generation: anchors.gen });
  input.dusk = { gen: anchors.gen, gate: anchors.gate, chapel: anchors.chapel };
  const out = collectSignatureCandidates(input);
  assert.equal(out.length, 1);
  assert.equal(out[0].expiresAt, T0 + SIG_TTL_ARENA);
  const gate = anchors.gate[0];
  const chapel = anchors.chapel.find((r) => r.kind === "belltower");
  assert.ok(Math.hypot(gate.x - chapel.x, gate.z - chapel.z) >= 6);
});

test("DUSK: missing gate, missing belltower, or stained glass only yields no candidate", () => {
  const missingGate = duskInput();
  missingGate.dusk.gate = pool([]);
  assert.deepEqual([...collectSignatureCandidates(missingGate)], []);

  const missingChapel = duskInput();
  missingChapel.dusk.chapel = pool([]);
  assert.deepEqual([...collectSignatureCandidates(missingChapel)], []);

  const wrongChapel = duskInput();
  wrongChapel.dusk.chapel = pool([{ id: "glass", kind: "stainedGlass", x: 12, z: 0, gen: 4 }]);
  assert.deepEqual([...collectSignatureCandidates(wrongChapel)], []);

  const unkindedGate = duskInput();
  unkindedGate.dusk.gate[0].kind = "";
  assert.deepEqual([...collectSignatureCandidates(unkindedGate)], []);
});

test("DUSK: stale pool or record generations yield no candidate", () => {
  const stalePool = duskInput({ generation: 5 });
  stalePool.dusk.gen = 5;
  assert.deepEqual([...collectSignatureCandidates(stalePool)], []);

  const staleRecord = duskInput();
  staleRecord.dusk.chapel[0].gen = 3;
  assert.deepEqual([...collectSignatureCandidates(staleRecord)], []);
});

test("DUSK: renderer-wide generation stamp does not invalidate a current pool", () => {
  const input = duskInput({ generation: 5 });
  const out = collectSignatureCandidates(input);
  assert.equal(out.length, 1);
  assert.equal(out[0].generation, 5);
});

test("DUSK: either anchor outside the loaded window yields no candidate", () => {
  const input = duskInput();
  input.window = { ox: -12, oy: 0, half: 1 };
  assert.deepEqual([...collectSignatureCandidates(input)], []);
});

test("DUSK: degenerate or non-finite anchor geometry yields no candidate", () => {
  const close = duskInput();
  close.dusk.gate[0].x = 2;
  close.dusk.chapel[0].x = 5;
  assert.deepEqual([...collectSignatureCandidates(close)], []);

  const invalid = duskInput();
  invalid.dusk.gate[0].x = NaN;
  assert.deepEqual([...collectSignatureCandidates(invalid)], []);
});

test("DUSK: emitted records are value copies and never expose anchor pools", () => {
  const input = duskInput();
  const out = collectSignatureCandidates(input);
  const r = out[0];
  const x = r.x;
  input.dusk.gate[0].x = 99;
  assert.equal(r.x, x);
  assert.equal(r.dusk, undefined);
  assert.equal(r.gate, undefined);
  assert.equal(r.chapel, undefined);
});
