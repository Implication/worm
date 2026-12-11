// Species registry tests (worm#67, bridging #8 and #9): the warp surfaces are
// behavior-compatible at neutral settings, bounded everywhere, and the five
// species are pairwise distinct in exactly the ways the issue describes.
// Pure module ⇒ node --test.
import test from "node:test";
import assert from "node:assert/strict";
import {
  SPECIES_REGISTRY, SPECIES_IDS, SPECIES_BY_ID,
  residentSpeciesFor, warpSensors, shapeAction,
} from "../src/species.js";

const REQUIRED_SPECIES = ["Forager", "Cautious", "Greedy Sprinter", "Scavenger", "Apex Glitch-Eater"];

test("registry holds the five species from the issue, ids unique", () => {
  assert.equal(SPECIES_IDS.length, 5);
  assert.equal(new Set(SPECIES_IDS).size, 5);
  const labels = SPECIES_IDS.map((id) => SPECIES_BY_ID[id].label);
  for (const name of REQUIRED_SPECIES) assert.ok(labels.includes(name), `missing species ${name}`);
  for (const id of SPECIES_IDS) {
    const sp = SPECIES_BY_ID[id];
    assert.equal(sp.id, id);
    assert.ok(sp.color.startsWith("#"), `${id} needs a color`);
    assert.ok(["pilot-v1", "policy-v1"].includes(sp.brainVariant), `${id} needs a brainVariant tag (#9)`);
    assert.ok(sp.speedMul > 0 && sp.maxLen >= 4);
  }
});

test("resident species: sandbox is deterministic per seed, arena stays Forager", () => {
  assert.equal(residentSpeciesFor(false, 12345), "FORAGER");
  assert.equal(residentSpeciesFor(true, 0), SPECIES_IDS[0]);
  // Same seed ⇒ same resident, across call shapes (reproducible worlds).
  for (const seed of [1, -7, 42, 99999, 2 ** 31]) {
    const a = residentSpeciesFor(true, seed);
    const b = residentSpeciesFor(true, seed);
    assert.equal(a, b);
    assert.ok(SPECIES_IDS.includes(a));
  }
  // Seed 0..4 covers every species exactly once (all five coexist as options).
  const seen = new Set([0, 1, 2, 3, 4].map((s) => residentSpeciesFor(true, s)));
  assert.equal(seen.size, 5);
});

test("warpSensors: identity at neutral gains, group-wise scaling otherwise", () => {
  const neutral = SPECIES_BY_ID.FORAGER;
  // v2 12-dim contract (worm#64): danger 0-2, phase 3-5, food 6-9, drought
  // 10, coil 11. Values chosen so every group is individually distinguishable.
  const raw = [0, 1, 0, 0.5, 0.5, 0.5, 1, 1, 1, 1, 0.25, 0.75];
  assert.deepEqual(warpSensors(neutral, raw), raw, "Forager is the neutral baseline warp");

  const cautious = SPECIES_BY_ID.CAUTIOUS;
  const warped = warpSensors(cautious, raw);
  assert.equal(warped[1], 2.1, "danger dim scales by danger gain");
  assert.equal(warped[7], 0.6, "food dim scales by food gain");
  assert.equal(warped[3], 0.5, "phase dims carry no warp group (pass through)");
  assert.equal(warped[10], 0.25, "drought passes through");
  assert.equal(warped[11], 0.75, "coil passes through");
  assert.notEqual(warped, raw, "warp returns a fresh array");
  assert.deepEqual(raw, [0, 1, 0, 0.5, 0.5, 0.5, 1, 1, 1, 1, 0.25, 0.75], "input never mutated");
});

test("warpSensors: gains floored — a dim can never fully mute or invert", () => {
  const zeroGain = { sensorGain: { danger: 0, food: -3 } };
  const out = warpSensors(zeroGain, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  for (const v of out) {
    assert.ok(v >= 0.05, `gained value ${v} below floor`);
    assert.ok(Number.isFinite(v));
  }
});

test("shapeAction: zero bias is byte-identical to raw argmax (compat guarantee)", () => {
  const neutral = SPECIES_BY_ID.FORAGER;
  const cases = [
    [0.7, 0.2, 0.1],
    [0.1, 0.7, 0.2],
    [0.2, 0.1, 0.7],
    [1 / 3, 1 / 3, 1 / 3], // exact tie ⇒ lowest index (wasm argmax tie order)
  ];
  for (const probs of cases) {
    const rawArgmax = probs.indexOf(Math.max(...probs));
    assert.equal(shapeAction(neutral, probs), rawArgmax);
  }
});

test("shapeAction: bounded bias reshapes toward biased action, stays normalized", () => {
  const sp = { actionBias: [0, 1.2, 0] }; // left-committing bias
  // Raw argmax is straight, bias flips it to left.
  assert.equal(shapeAction(sp, [0.5, 0.3, 0.2]), 1);
  // Tiny raw edge survives a small bias.
  assert.equal(shapeAction({ actionBias: [0, 0.02, 0] }, [0.34, 0.33, 0.33]), 0);
  // Every species' bias stays bounded (|b| <= 0.3): shaping nudges, never dictates.
  for (const id of SPECIES_IDS) {
    for (const b of SPECIES_BY_ID[id].actionBias) {
      assert.ok(Math.abs(b) <= 0.3, `${id} bias ${b} out of bounded range`);
    }
  }
});

test("species behave distinctly: policy signatures differ per the issue's archetypes", () => {
  const f = SPECIES_BY_ID.FORAGER, c = SPECIES_BY_ID.CAUTIOUS,
        s = SPECIES_BY_ID.SPRINT, sc = SPECIES_BY_ID.SCAVENGER, a = SPECIES_BY_ID.APEX;
  // Greedy Sprinter: fastest, food-greedy, danger-blind.
  assert.ok(s.speedMul > f.speedMul && s.speedMul > 1);
  assert.ok(s.policy.food > f.policy.food);
  assert.ok(s.sensorGain.danger < f.sensorGain.danger);
  // Cautious: slowest, safety-maximizing, danger-hypersensitive.
  assert.ok(c.speedMul < f.speedMul);
  assert.ok(c.policy.safe > f.policy.safe && c.policy.safe >= Math.max(...SPECIES_IDS.map((id) => SPECIES_BY_ID[id].policy.safe)));
  assert.ok(c.sensorGain.danger > f.sensorGain.danger * 1.5);
  // Scavenger: the only farthest-target hunter.
  assert.equal(sc.policy.target, "farthest");
  assert.notEqual(f.policy.target, "farthest");
  // Apex Glitch-Eater: the only glitch hunter, with phase-zone appetite.
  assert.ok(a.policy.glitch > 0);
  for (const id of SPECIES_IDS) if (id !== "APEX") assert.equal(SPECIES_BY_ID[id].policy.glitch, 0);
  // Forager is the mid-pack baseline: no extreme on any axis.
  assert.ok(c.policy.food < f.policy.food && f.policy.food < s.policy.food);
});

test("pairwise distinctness: no two species share the full behavior signature", () => {
  const sig = (sp) => JSON.stringify([sp.sensorGain, sp.actionBias, sp.speedMul, sp.policy]);
  const sigs = SPECIES_IDS.map((id) => sig(SPECIES_BY_ID[id]));
  assert.equal(new Set(sigs).size, 5, "all five species are pairwise distinct");
});