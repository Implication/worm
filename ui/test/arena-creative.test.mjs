import test from "node:test";
import assert from "node:assert/strict";
import {
  layoutRocks, createArenaState, applyFruitEffect, speedMultiplier, scoreMultiplier,
  magnetStep, advanceRockfall, ROCKFALL_CADENCE, ROCKFALL_WARN_TICKS, ROCKFALL_MAX,
} from "../src/arena.js";
import { isCube3D, chooseCube3DDir, CUBE3D_BOUNDS, isOppositeDir3D } from "../src/arena-3d.js";
import { activeWormFx, wormFxSegmentStyle } from "../src/arena-fx.js";
import { createWorld, stepWorld, isLethal } from "../src/sim.js";
import { OBSTACLES, FRUIT_SHAPES, FRUIT_EFFECTS } from "../src/data.js";

const worm = [{ x: 10, y: 8 }, { x: 9, y: 8 }, { x: 8, y: 8 }, { x: 7, y: 8 }];

const arenaConfig = (overrides = {}) => ({
  seed: 1337, sandbox: false, walls: "SOLID", obstacles: "CLEAR", food: "SINGLE",
  fruits: ["berry"], aiMode: false, endless: false, arenaEffects: true, theme: "CYBER",
  ...overrides,
});

test("new layouts extend the vocabulary without moving pilot indices", () => {
  assert.deepEqual(OBSTACLES.slice(0, 2), ["CLEAR", "MAZE"]);
  for (const layout of ["RINGS", "CROSS", "ROCKFALL", "CUBE3D"]) {
    assert.ok(OBSTACLES.includes(layout), `missing layout ${layout}`);
  }
  for (const shape of Object.keys(FRUIT_SHAPES)) {
    assert.ok(FRUIT_EFFECTS[shape], `missing effect for ${shape}`);
    assert.ok(FRUIT_EFFECTS[shape].wormFx, `missing wormFx for ${shape}`);
  }
});

test("sim creates the selected sculpted layout", () => {
  const state = createWorld(arenaConfig({ obstacles: "RINGS" }));
  assert.deepEqual(state.rocks, layoutRocks("RINGS", state.worm));
});

test("non-sandbox arena obstacles are ALWAYS solid (no rock phasing after datacore or iceCrystal)", () => {
  for (const fruit of ["datacore", "iceCrystal"]) {
    const config = arenaConfig({ fruits: [fruit] });
    const state = createWorld(config);
    let head = state.worm[0];
    state.foods = [{ x: head.x + 1, y: head.y, phase: 0, shape: fruit }];
    const eatOutcome = stepWorld(state, config, 0);
    assert.equal(eatOutcome.ate, true);
    head = state.worm[0];
    state.foods = [];
    state.rocks = [{ x: head.x + 1, y: head.y }];
    assert.equal(isLethal(state, config, { x: head.x + 1, y: head.y }), true);
    const crashOutcome = stepWorld(state, config, 0);
    assert.equal(crashOutcome.died, true, `${fruit} must not let worm phase through arena rocks`);
  }
});

test("eating fruits activates speed, cryo slow, overclock, score, palette shift, and worm FX", () => {
  const config = arenaConfig();
  const state = createWorld(config);
  const head = state.worm[0];
  state.foods = [{ x: head.x + 1, y: head.y, phase: 0, shape: "berry" }];
  const outcome = stepWorld(state, config, 0);
  assert.equal(outcome.ate, true);
  assert.equal(outcome.effect.kind, "speed");
  assert.ok(speedMultiplier(state) > 1);
  assert.equal(activeWormFx(state.arena, state.tick).kind, "turbo");

  // Cryo slow + 2x score + frost FX
  const cryo = applyFruitEffect(state, config, "iceCrystal");
  assert.equal(cryo.kind, "slow");
  assert.ok(speedMultiplier(state) < 1);
  assert.equal(scoreMultiplier(state), 2);
  assert.equal(activeWormFx(state.arena, state.tick).kind, "frost");

  // Cyber overclock + neon FX
  const oc = applyFruitEffect(state, config, "datacore");
  assert.equal(oc.kind, "overclock");
  assert.ok(speedMultiplier(state) > 1);
  assert.equal(activeWormFx(state.arena, state.tick).kind, "neon");

  // Cherry chroma shift changes worm palette to another theme
  const chroma = applyFruitEffect(state, config, "cherry");
  assert.equal(chroma.kind, "palette");
  assert.ok(chroma.paletteTheme && chroma.paletteTheme !== config.theme);
  assert.equal(activeWormFx(state.arena, state.tick).paletteTheme, chroma.paletteTheme);

  // Every wormFx style computes a valid hex color
  for (const kind of ["rainbow", "gold", "frost", "neon", "turbo", "magnet", "ember", "palette"]) {
    const style = wormFxSegmentStyle(
      { kind, label: kind, remaining: 10, progress: 0.8, paletteTheme: "VOLCANO", sparkColor: null, auraColor: null },
      2, 8, 12345, "#22d3ee", "#06b6d4",
    );
    assert.match(style.color, /^#[0-9a-f]{6}$/i, `invalid hex for ${kind}: ${style.color}`);
  }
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

test("ROCKFALL telegraphs incoming blocks then drops them top-down with a cap", () => {
  const config = arenaConfig({ obstacles: "ROCKFALL" });
  const state = createWorld(config);
  const initialCount = state.rocks.length;
  assert.equal(initialCount, 4);
  assert.equal(state.arena.pendingDrops.length, 0);

  // Advance to cadence tick: a pending drop should appear with warnTicks.
  state.tick = ROCKFALL_CADENCE;
  advanceRockfall(state, config);
  assert.equal(state.arena.pendingDrops.length, 1);
  assert.equal(state.arena.pendingDrops[0].warnTicks, ROCKFALL_WARN_TICKS);

  // Tick down warning ticks until it lands.
  for (let i = 0; i < ROCKFALL_WARN_TICKS; i++) {
    state.tick += 1;
    advanceRockfall(state, config);
  }
  assert.equal(state.rocks.length, initialCount + 1);
  assert.equal(typeof state.rocks[state.rocks.length - 1].spawnTick, "number");

  // Run many cycles and verify rock count stays bounded at ROCKFALL_MAX.
  for (let t = 0; t < 200; t++) {
    state.tick += 1;
    advanceRockfall(state, config);
  }
  assert.ok(state.rocks.length <= ROCKFALL_MAX);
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

test("CUBE3D supports vertical movement, 3D rock collision, 3D fruit, and 3D AI pilot", () => {
  const config = arenaConfig({ obstacles: "CUBE3D", walls: "SOLID" });
  assert.equal(isCube3D(config), true);
  const state = createWorld(config);
  assert.equal(state.worm[0].z, 1);
  assert.ok(state.rocks.some((r) => r.z > 1));

  // Climb UP (+Z, dir 4) and dive DOWN (-Z, dir 5)
  state.foods = [];
  const up = stepWorld(state, config, 4);
  assert.equal(up.moved, true);
  assert.equal(state.worm[0].z, 2);

  // Place a rock at same (x, y) but different z: passing over/under is safe!
  const h = state.worm[0];
  state.rocks = [{ x: h.x + 1, y: h.y, z: 5 }];
  assert.equal(isLethal(state, config, { x: h.x + 1, y: h.y, z: 2 }), false);
  // Same (x, y, z) IS lethal!
  assert.equal(isLethal(state, config, { x: h.x + 1, y: h.y, z: 5 }), true);

  // Out of vertical bounds (z < 0 or z > zMax) is lethal in SOLID mode
  assert.equal(isLethal(state, config, { x: h.x, y: h.y, z: -1 }), true);
  assert.equal(isLethal(state, config, { x: h.x, y: h.y, z: CUBE3D_BOUNDS.zMax + 1 }), true);

  // 3D AI pilot chooses a valid non-reversing, non-lethal direction
  state.foods = [{ x: h.x, y: h.y, z: 4, phase: 0, shape: "gem" }];
  const aiDir = chooseCube3DDir(state, config, isLethal);
  assert.ok(aiDir >= 0 && aiDir < 6);
  assert.equal(isOppositeDir3D(state.dirIdx, aiDir), false);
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
