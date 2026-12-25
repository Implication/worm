import test from "node:test";
import assert from "node:assert/strict";
import * as species from "../src/species.js";
import { chooseDir, createEcosystem, stepEcosystem } from "../src/ecosystem.js";

const probs = [0.4, 0.3, 0.3];
const safe = [0, 0, 0];

test("cautious profile probes sideways and takes a recovery pause", () => {
  const sp = species.SPECIES_BY_ID.CAUTIOUS;
  assert.equal(sp.behavior, "probe");
  assert.equal(species.shapeBehaviorAction(sp, probs, { tick: 0, danger: safe }), 0);
  assert.equal(species.shapeBehaviorAction(sp, probs, { tick: 1, danger: safe }), 1);
  assert.equal(species.shapeBehaviorAction(sp, probs, { tick: 3, danger: safe }), 2);
  assert.equal(species.movementUnits(sp, 4), 0);
  assert.ok(species.speciesStepInterval(100, sp, 4) > 100);
});

test("sprinter profile burst-dashes straight and rests between bursts", () => {
  const sp = species.SPECIES_BY_ID.SPRINT;
  assert.equal(sp.behavior, "dash");
  for (const tick of [0, 1, 2, 3]) {
    assert.equal(species.shapeBehaviorAction(sp, probs, { tick, danger: safe }), 0);
  }
  assert.equal(species.shapeBehaviorAction(sp, probs, { tick: 0, danger: [1, 0, 0] }), 1);
  assert.equal(species.movementUnits(sp, 0), 2);
  assert.equal(species.movementUnits(sp, 4), 0);
  assert.equal(species.speciesStepInterval(100, sp, 0), 50);
  assert.equal(species.speciesStepInterval(100, sp, 4), 200);
});

test("scavenger profile sweeps wide arcs until food is nearby", () => {
  const sp = species.SPECIES_BY_ID.SCAVENGER;
  assert.equal(sp.behavior, "sweep");
  assert.equal(species.shapeBehaviorAction(sp, probs, { tick: 0, danger: safe, foodNear: false }), 1);
  assert.equal(species.shapeBehaviorAction(sp, probs, { tick: 6, danger: safe, foodNear: false }), 2);
  assert.equal(species.shapeBehaviorAction(sp, [0.8, 0.1, 0.1], { tick: 0, danger: safe, foodNear: true }), 0);
  assert.equal(species.movementUnits(sp, 0), sp.speedMul);
  assert.ok(Math.abs(species.speciesStepInterval(100, sp, 0) - 100 / sp.speedMul) < 1e-9);
});

test("Forager and Apex retain their existing action shaping", () => {
  for (const id of ["FORAGER", "APEX"]) {
    const sp = species.SPECIES_BY_ID[id];
    for (const tick of [0, 1, 4, 6]) {
      assert.equal(
        species.shapeBehaviorAction(sp, probs, { tick, danger: safe }),
        species.shapeAction(sp, probs),
      );
    }
    assert.equal(species.movementUnits(sp, 0), sp.speedMul);
  }
});

function ecoWorm(id) {
  const eco = createEcosystem({ speciesIds: [id], rng: () => 0 });
  const worm = eco.worms[0];
  worm.segments = [{ x: 0, y: 0 }, { x: -1, y: 0 }, { x: -2, y: 0 }, { x: -3, y: 0 }];
  worm.dirIdx = 0;
  worm.acc = 0;
  return { eco, worm };
}

const ecoCtx = (tick, foods = []) => ({
  foods, focus: { x: 0, y: 0 }, blocked: () => false, rng: () => 0, tick,
});

test("ecosystem cautious worms probe left and right instead of holding a heading", () => {
  const { worm } = ecoWorm("CAUTIOUS");
  assert.equal(chooseDir(worm, ecoCtx(1)), 3);
  assert.equal(chooseDir(worm, ecoCtx(3)), 1);
});

test("ecosystem cautious worms really skip a movement tick", () => {
  const { eco, worm } = ecoWorm("CAUTIOUS");
  eco.tick = 3;
  worm.acc = 0.5;
  stepEcosystem(eco, { foods: [], focus: { x: 0, y: 0 }, blocked: () => false, nowMs: 100 });
  assert.deepEqual(worm.segments[0], { x: 0, y: 0 });
});

test("ecosystem sprinters dash straight and move in bursts", () => {
  const { eco, worm } = ecoWorm("SPRINT");
  assert.equal(chooseDir(worm, ecoCtx(0, [{ x: 0, y: -5 }])), 0);
  stepEcosystem(eco, { foods: [], focus: { x: 0, y: 0 }, blocked: () => false, nowMs: 100 });
  assert.deepEqual(worm.segments[0], { x: 2, y: 0 });
});

test("ecosystem scavengers sweep instead of immediately following the pilot heading", () => {
  const { worm } = ecoWorm("SCAVENGER");
  assert.equal(chooseDir(worm, ecoCtx(0)), 3);
  assert.equal(chooseDir(worm, ecoCtx(6)), 1);
});
