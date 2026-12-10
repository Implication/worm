// Ecosystem tests (worm#67): the five species coexist in one world and behave
// DISTINCTLY — proven behaviorally (cadence ordering, target-mode divergence,
// glitch-hunting), not just by registry shape. Deterministic under a seeded
// RNG; the shared fruit field makes them compete. Pure module ⇒ node --test.
//
// Direction-choice scenarios pin the eco RNG to zero (zero wander) so the
// policy terms alone decide — margins that depend on rng draws would be
// brittle. The determinism test is the one that exercises the seeded RNG.
import test from "node:test";
import assert from "node:assert/strict";
import { DIRS } from "../src/data.js";
import { SPECIES_BY_ID, SPECIES_IDS } from "../src/species.js";
import { createEcosystem, stepEcosystem, ecosystemTelemetry, ecosystemSummary, START_LEN, BAND } from "../src/ecosystem.js";

const openWorld = () => false;
const zeroRng = () => 0;

/** Straight 4-segment worm on the x axis, heading RIGHT. */
function eastWorm(overrides = {}) {
  return {
    id: 99, species: "FORAGER", color: SPECIES_BY_ID.FORAGER.color,
    brainVariant: SPECIES_BY_ID.FORAGER.brainVariant,
    segments: [{ x: 0, y: 0 }, { x: -1, y: 0 }, { x: -2, y: 0 }, { x: -3, y: 0 }],
    dirIdx: 0, acc: 0, alive: true, eaten: 0, deaths: 0,
    ...overrides,
  };
}

function singleEco(species, seed = 5) {
  const eco = createEcosystem({ seed, focus: { x: 0, y: 0 }, speciesIds: [species], rng: zeroRng });
  eco.worms[0] = eastWorm({ species, color: SPECIES_BY_ID[species].color, brainVariant: SPECIES_BY_ID[species].brainVariant });
  return eco;
}

test("population: one worm per species, all alive, spawned near the focus", () => {
  const eco = createEcosystem({ seed: 3, focus: { x: 0, y: 0 } });
  assert.equal(eco.worms.length, SPECIES_IDS.length);
  const seen = eco.worms.map((w) => w.species).sort();
  assert.deepEqual(seen, [...SPECIES_IDS].sort(), "exactly one worm per species");
  for (const w of eco.worms) {
    assert.ok(w.alive);
    assert.equal(w.segments.length, START_LEN);
    const head = w.segments[0];
    const cheb = Math.max(Math.abs(head.x), Math.abs(head.y));
    assert.ok(cheb <= 20, `spawn ${head.x},${head.y} too far from focus`);
    assert.equal(w.brainVariant, SPECIES_BY_ID[w.species].brainVariant);
    assert.equal(w.color, SPECIES_BY_ID[w.species].color);
  }
});

test("determinism: same seed + same ctx ⇒ identical trajectories and meals", () => {
  const run = (seed) => {
    const eco = createEcosystem({ seed, focus: { x: 0, y: 0 } });
    const foods = [{ x: 4, y: 0 }, { x: -3, y: 5 }, { x: 7, y: -6 }, { x: 0, y: 8 }];
    const trail = [];
    for (let t = 1; t <= 200; t++) {
      stepEcosystem(eco, {
        foods, focus: { x: 0, y: 0 }, blocked: openWorld,
        onEat: (worm, idx) => { foods.splice(idx, 1); },
        nowMs: t * 100,
      });
      trail.push(eco.worms.map((w) => `${w.species}:${w.alive ? 1 : 0}:${w.segments[0].x},${w.segments[0].y}:${w.eaten}`).join("|"));
    }
    return { trail, foods: foods.length, eaten: eco.worms.reduce((s, w) => s + w.eaten, 0) };
  };
  const a = run(77), b = run(77), c = run(78);
  assert.deepEqual(a.trail, b.trail, "same seed must replay identically");
  assert.deepEqual(a.foods, b.foods);
  assert.equal(a.eaten, b.eaten);
  assert.notDeepEqual(a.trail, c.trail, "different seeds diverge");
});

test("cadence: Greedy Sprinter covers more cells per tick than Forager > Cautious", () => {
  // Corridor world: only the y=0 row is open, food straight ahead. Every
  // species is forced to run east; the only difference is movement cadence.
  // (Direction margins in this corridor are wide enough that the seeded
  // wander jitter cannot flip the choice — everyone runs RIGHT when they move.)
  const corridor = (x, y) => y !== 0;
  const finalX = {};
  for (const species of ["FORAGER", "CAUTIOUS", "SPRINT"]) {
    const eco = singleEco(species, 1);
    const w = eco.worms[0];
    const foods = [{ x: 8, y: 0 }];
    for (let t = 1; t <= 20; t++) {
      stepEcosystem(eco, {
        foods, focus: { x: 0, y: 0 }, blocked: corridor,
        onEat: (worm, idx) => { foods.splice(idx, 1); },
        nowMs: t * 100,
      });
    }
    finalX[species] = w.segments[0].x;
  }
  // 20 ticks × speedMul, floored: SPRINT 27 cells, FORAGER 20, CAUTIOUS 12.
  assert.ok(finalX.SPRINT > finalX.FORAGER, `SPRINT x=${finalX.SPRINT} should outrun FORAGER x=${finalX.FORAGER}`);
  assert.ok(finalX.FORAGER > finalX.CAUTIOUS, `FORAGER x=${finalX.FORAGER} should outrun CAUTIOUS x=${finalX.CAUTIOUS}`);
  for (const x of Object.values(finalX)) assert.ok(x > 0, "corridor run must actually move");
});

test("target modes diverge: Scavenger hunts the far scrap, Forager takes the nearest", () => {
  // Open field, head at origin heading RIGHT (LEFT excluded as reversal).
  // Near fruit at (1,0); far fruit at (0,-6) (within the scavenger's reach).
  const foods = [{ x: 1, y: 0 }, { x: 0, y: -6 }];
  const pick = (species) => {
    const eco = singleEco(species);
    const w = eco.worms[0];
    w.acc = 0.5; // + speedMul (0.6-1.35) ⇒ exactly one move for every species
    const field = foods.map((f) => ({ ...f }));
    stepEcosystem(eco, { foods: field, focus: { x: 0, y: 0 }, blocked: openWorld, onEat: () => {}, nowMs: 100 });
    return { x: w.segments[0].x, y: w.segments[0].y };
  };
  const scav = pick("SCAVENGER");
  const forage = pick("FORAGER");
  // Scavenger: farthest-in-reach target (0,-6) ⇒ heads UP toward (0,-1).
  assert.deepEqual(scav, { x: 0, y: -1 }, "scavenger should hunt the distant scrap");
  // Forager: nearest target (1,0) ⇒ heads RIGHT.
  assert.deepEqual(forage, { x: 1, y: 0 }, "forager should take the nearest fruit");
  assert.notDeepEqual(scav, forage, "the two species must behave differently on the same world");
});

test("Apex Glitch-Eater hunts phase-zone matter; Forager does not", () => {
  // Open field with ONE blocked (phase) cell to the north, no food anywhere.
  const blocked = (x, y) => x === 0 && y === -1;
  const pick = (species) => {
    const eco = singleEco(species);
    const w = eco.worms[0];
    // Heading LEFT (segments trail east); reversal RIGHT excluded, UP is the
    // phase cell, DOWN is open ground.
    w.segments = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }];
    w.dirIdx = 2; w.acc = 0.5;
    stepEcosystem(eco, { foods: [], focus: { x: 0, y: 0 }, blocked, onEat: () => {}, nowMs: 100 });
    return { x: w.segments[0].x, y: w.segments[0].y };
  };
  const apex = pick("APEX");
  const forage = pick("FORAGER");
  // Apex: the blocked cell is a pantry (glitch 1.8 ≫ safe 0.3) ⇒ steps INTO it.
  assert.deepEqual(apex, { x: 0, y: -1 }, "apex should hunt the phase cell");
  // Forager: no food, mild caution ⇒ never steps into matter.
  assert.notDeepEqual(forage, { x: 0, y: -1 }, "forager should avoid the phase cell");
});

test("eating: shared fruit field, onEat contract, growth up to the species cap", () => {
  const eco = singleEco("FORAGER", 2);
  const w = eco.worms[0];
  w.acc = 1;
  const foods = [{ x: 1, y: 0 }];
  const eatenIdx = [];
  stepEcosystem(eco, {
    foods, focus: { x: 0, y: 0 }, blocked: openWorld,
    onEat: (worm, idx) => { eatenIdx.push(idx); foods.splice(idx, 1); },
    nowMs: 100,
  });
  assert.deepEqual(eatenIdx, [0], "onEat fired with the fruit index");
  assert.equal(foods.length, 0, "fruit consumed from the shared field");
  assert.equal(w.eaten, 1);
  assert.equal(w.segments.length, START_LEN + 1, "eating grows the worm by one");
  // Cap: a worm at maxLen that eats must NOT grow past it.
  const sp = SPECIES_BY_ID.FORAGER;
  w.segments = Array.from({ length: sp.maxLen }, (_, i) => ({ x: -i, y: 0 }));
  w.dirIdx = 0; w.acc = 1;
  const foods2 = [{ x: 1, y: 0 }];
  stepEcosystem(eco, { foods: foods2, focus: { x: 0, y: 0 }, blocked: openWorld, onEat: (worm, idx) => { foods2.splice(idx, 1); }, nowMs: 200 });
  assert.ok(w.segments.length <= sp.maxLen, `length ${w.segments.length} exceeded cap ${sp.maxLen}`);
});

test("mortality: self-collision kills, next tick respawns at START_LEN", () => {
  const eco = singleEco("FORAGER", 2);
  const w = eco.worms[0];
  // Coiled 5-segment worm heading DOWN; reversal (UP) excluded, and the best
  // remaining option RIGHT runs straight into its own body at (1,0).
  w.segments = [{ x: 0, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 0 }, { x: 2, y: 0 }];
  w.dirIdx = 1; w.acc = 0.5;
  stepEcosystem(eco, { foods: [], focus: { x: 0, y: 0 }, blocked: openWorld, onEat: () => {}, nowMs: 100 });
  assert.equal(w.alive, false, "head-into-own-body must kill");
  assert.equal(w.deaths, 1);
  // Next tick: respawned, healthy, back to starting length, near the focus.
  stepEcosystem(eco, { foods: [], focus: { x: 0, y: 0 }, blocked: openWorld, onEat: () => {}, nowMs: 200 });
  assert.equal(w.alive, true, "dead worms respawn");
  assert.equal(w.segments.length, START_LEN);
  assert.ok(Math.max(Math.abs(w.segments[0].x), Math.abs(w.segments[0].y)) <= BAND, "respawn near the focus");
});

test("containment: strays re-home inside the band around the focus", () => {
  const eco = singleEco("FORAGER", 2);
  const w = eco.worms[0];
  w.segments = [{ x: 200, y: -150 }, { x: 199, y: -150 }, { x: 198, y: -150 }, { x: 197, y: -150 }];
  stepEcosystem(eco, { foods: [], focus: { x: 0, y: 0 }, blocked: openWorld, onEat: () => {}, nowMs: 100 });
  const head = w.segments[0];
  assert.ok(Math.max(Math.abs(head.x), Math.abs(head.y)) <= BAND, `stray head ${head.x},${head.y} not re-homed`);
  assert.equal(w.segments.length, START_LEN, "re-home resets length");
});

test("telemetry: per-species apples/sec + brainVariant tags for the #9 bridge", () => {
  const eco = singleEco("FORAGER", 4);
  const tel0 = ecosystemTelemetry(eco);
  assert.deepEqual(Object.keys(tel0), ["FORAGER"], "telemetry keyed by species");
  assert.equal(tel0.FORAGER.brainVariant, "policy-v1");
  // Deterministic meal: fruit directly in the worm's path.
  eco.startedAt = 0;
  const w = eco.worms[0];
  w.acc = 1;
  const foods = [{ x: 1, y: 0 }];
  stepEcosystem(eco, { foods, focus: { x: 0, y: 0 }, blocked: openWorld, onEat: (worm, idx) => { foods.splice(idx, 1); }, nowMs: 1000 });
  const tel = ecosystemTelemetry(eco);
  assert.equal(tel.FORAGER.eaten, 1);
  assert.ok(tel.FORAGER.applesPerSec > 0, "apples/sec must be positive after a meal");
  assert.equal(tel.FORAGER.population, 1);
  // Full-population telemetry shape: every species present after a live run.
  const full = createEcosystem({ seed: 4, focus: { x: 0, y: 0 } });
  full.startedAt = 0;
  for (let t = 1; t <= 5; t++) {
    stepEcosystem(full, { foods: [], focus: { x: 0, y: 0 }, blocked: openWorld, onEat: () => {}, nowMs: t * 100 });
  }
  const telFull = ecosystemTelemetry(full);
  assert.deepEqual(Object.keys(telFull).sort(), [...SPECIES_IDS].sort(), "telemetry covers every species");
  for (const [id, row] of Object.entries(telFull)) {
    assert.equal(row.population, 1);
    assert.equal(row.brainVariant, SPECIES_BY_ID[id].brainVariant);
    assert.ok(Number.isFinite(row.applesPerSec));
  }
});

test("summary probe exposes the population for HUD/debug hooks", () => {
  const eco = createEcosystem({ seed: 6, focus: { x: 1, y: 1 } });
  stepEcosystem(eco, { foods: [], focus: { x: 1, y: 1 }, blocked: openWorld, onEat: () => {}, nowMs: 100 });
  const s = ecosystemSummary(eco);
  assert.equal(s.seed, 6);
  assert.equal(s.tick, 1);
  assert.equal(s.worms.length, SPECIES_IDS.length);
  for (const row of s.worms) {
    assert.ok(SPECIES_IDS.includes(row.species));
    assert.equal(typeof row.alive, "boolean");
    assert.ok(row.len >= START_LEN);
    assert.ok(Number.isFinite(row.head.x) && Number.isFinite(row.head.y));
  }
});

test("DIRS sanity: reversal is always (d+2)%4 (the no-reversal rule depends on it)", () => {
  assert.equal(DIRS.length, 4);
  for (let d = 0; d < 4; d++) {
    const rev = DIRS[(d + 2) % 4];
    // Sum checks (not Object.is-style equality) so ±0 literals can't trip it.
    assert.ok(rev.x + DIRS[d].x === 0 && rev.y + DIRS[d].y === 0,
      `DIRS[${d}] and DIRS[${(d + 2) % 4}] are not opposites`);
  }
});