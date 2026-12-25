import test from "node:test";
import assert from "node:assert/strict";
import { layoutRocks, shiftLayoutRocks, createArenaState, applyFruitEffect, speedMultiplier, phaseActive, scoreMultiplier, magnetStep } from "../src/arena.js";
import { createWorld, stepWorld } from "../src/sim.js";
import { OBSTACLES, FRUIT_SHAPES, FRUIT_EFFECTS } from "../src/data.js";

const worm = [{ x: 10, y: 8 }, { x: 9, y: 8 }, { x: 8, y: 8 }, { x: 7, y: 8 }];

const arenaConfig = (overrides = {}) => ({
  seed: 1337, sandbox: false, walls: "SOLID", obstacles: "CLEAR", food: "SINGLE",
  fruits: ["berry"], aiMode: false, endless: false, arenaEffects: true, theme: "CYBER",
  ...overrides,
});

test("new layouts extend the vocabulary without moving pilot indices", () => {
  assert.deepEqual(OBSTACLES.slice(0, 2), ["CLEAR", "MAZE"]);
  for (const layout of ["RINGS", "CROSS", "SHIFTING"]) assert.ok(OBSTACLES.includes(layout));
  for (const shape of Object.keys(FRUIT_SHAPES)) assert.ok(FRUIT_EFFECTS[shape], `missing effect for ${shape}`);
});

test("sim creates the selected sculpted layout", () => {
  const state = createWorld(arenaConfig({ obstacles: "RINGS" }));
  assert.deepEqual(state.rocks, layoutRocks("RINGS", state.worm));
});

test("eating a berry returns and activates its speed effect", () => {
  const config = arenaConfig();
  const state = createWorld(config);
  const head = state.worm[0];
  state.foods = [{ x: head.x + 1, y: head.y, phase: 0, shape: "berry" }];
  const outcome = stepWorld(state, config, 0);
  assert.equal(outcome.ate, true);
  assert.equal(outcome.effect.kind, "speed");
  assert.ok(speedMultiplier(state) > 1);
});

test("phase fruit lets the next step cross a rock", () => {
  const config = arenaConfig({ fruits: ["datacore"] });
  const state = createWorld(config);
  let head = state.worm[0];
  state.foods = [{ x: head.x + 1, y: head.y, phase: 0, shape: "datacore" }];
  stepWorld(state, config, 0);
  head = state.worm[0];
  state.foods = [];
  state.rocks = [{ x: head.x + 1, y: head.y }];
  const outcome = stepWorld(state, config, 0);
  assert.equal(outcome.died, false);
  assert.equal(outcome.moved, true);
});

test("score fruit multiplies subsequent pickups", () => {
  const config = arenaConfig({ fruits: ["gem"] });
  const state = createWorld(config);
  let head = state.worm[0];
  state.foods = [{ x: head.x + 1, y: head.y, phase: 0, shape: "gem" }];
  stepWorld(state, config, 0);
  head = state.worm[0];
  state.foods = [{ x: head.x + 1, y: head.y, phase: 0, shape: "gem" }];
  stepWorld(state, config, 0);
  assert.equal(state.score, 40);
});

test("SHIFTING advances its layout during simulation", () => {
  const config = arenaConfig({ obstacles: "SHIFTING" });
  const state = createWorld(config);
  const before = state.rocks.map((r) => ({ ...r }));
  state.tick = 7;
  state.foods = [];
  stepWorld(state, config, 0);
  assert.notDeepEqual(state.rocks, before);
});

test("star pulls nearby fruit one cell toward the worm", () => {
  const state = {
    tick: 1, worm: worm.map((p) => ({ ...p })), rocks: [],
    foods: [{ x: 14, y: 8, phase: 0, shape: "star" }], arena: createArenaState(),
  };
  const config = { sandbox: false, arenaEffects: true, theme: "DUSK" };
  applyFruitEffect(state, config, "star");
  assert.equal(magnetStep(state, config), true);
  assert.deepEqual(state.foods[0], { x: 13, y: 8, phase: 0, shape: "star" });
});

test("score, growth and shrink effects have distinct bounded behavior", () => {
  const state = { tick: 0, worm: worm.map((p) => ({ ...p })), arena: createArenaState() };
  applyFruitEffect(state, { arenaEffects: true, theme: "DESERT" }, "gem");
  assert.equal(scoreMultiplier(state), 4);
  applyFruitEffect(state, { arenaEffects: true, theme: "GARDEN" }, "amberFig");
  assert.equal(state.arena.growthBonus, 3);
  applyFruitEffect(state, { arenaEffects: true, theme: "VOLCANO" }, "apple");
  assert.equal(state.worm.length, 4);
});

test("berry grants a timed speed burst", () => {
  const state = { tick: 4, arena: createArenaState() };
  const effect = applyFruitEffect(state, { theme: "CYBER", arenaEffects: true }, "berry");
  assert.equal(effect.kind, "speed");
  assert.ok(speedMultiplier(state) > 1);
  state.tick = 100;
  assert.equal(speedMultiplier(state), 1);
});

test("datacore grants a timed phase through rocks", () => {
  const state = { tick: 2, arena: createArenaState() };
  const effect = applyFruitEffect(state, { theme: "CYBER", arenaEffects: true }, "datacore");
  assert.equal(effect.kind, "phase");
  assert.equal(phaseActive(state), true);
  state.tick = 100;
  assert.equal(phaseActive(state), false);
});

test("SHIFTING moves rocks on a deterministic cadence and protects occupied cells", () => {
  const rocks = layoutRocks("SHIFTING", worm);
  assert.ok(rocks.length > 0);
  assert.deepEqual(shiftLayoutRocks(rocks, 7, worm), rocks);
  const shifted = shiftLayoutRocks(rocks, 8, worm);
  assert.notDeepEqual(shifted, rocks);
  for (const rock of shifted) {
    assert.ok(!worm.some((s) => s.x === rock.x && s.y === rock.y));
  }
});

test("CROSS leaves a readable cross-shaped route with a safe centre", () => {
  const rocks = layoutRocks("CROSS", worm);
  assert.ok(rocks.some((r) => r.x === 10 && r.y === 2));
  assert.ok(rocks.some((r) => r.x === 2 && r.y === 7));
  assert.ok(!rocks.some((r) => r.x === 10 && r.y === 8));
});

test("RINGS creates a sculpted arena without blocking the spawn", () => {
  const rocks = layoutRocks("RINGS", worm);
  assert.ok(rocks.length >= 20);
  assert.ok(rocks.some((r) => r.y === 3));
  assert.ok(rocks.some((r) => r.x === 4));
  for (const segment of worm) {
    assert.ok(!rocks.some((r) => r.x === segment.x && r.y === segment.y));
  }
});
