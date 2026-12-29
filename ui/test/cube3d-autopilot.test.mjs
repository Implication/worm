import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createWorld, stepWorld, isLethal } from "../src/sim.js";
import {
  chooseCube3DDir, computeCube3DSensors, DIRS_3D, stepCube3DPos,
  isOppositeDir3D, CUBE3D_BOUNDS,
} from "../src/arena-3d.js";
import { runCube3DPilotStep } from "../src/cube3d-pilot.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const configFor = (walls = "SOLID") => ({
  seed: 1337, sandbox: false, walls, obstacles: "CUBE3D", food: "FEAST",
  fruits: ["berry"], aiMode: false, endless: false, arenaEffects: true, theme: "CYBER",
});

function fixture(walls = "SOLID") {
  const config = configFor(walls);
  const state = createWorld(config);
  state.worm = [{ x: 10, y: 8, z: 2 }];
  state.rocks = [];
  state.foods = [];
  state.dirIdx = 0;
  state.arena._cubeRecent = [];
  return { state, config };
}

test("CUBE3D sensors expose 18 gimbal-free f32 contract dimensions", () => {
  const { state, config } = fixture();
  state.rocks = [{ x: 11, y: 8, z: 2 }];
  state.foods = [{ x: 10, y: 8, z: 5 }];
  const sensors = computeCube3DSensors(state, config, isLethal);
  assert.equal(sensors.length, 18);
  for (let d = 0; d < 6; d++) {
    const next = stepCube3DPos(state.worm[0], d, false);
    assert.equal(sensors[d], isLethal(state, config, next) ? 1 : 0, `danger[${d}]`);
    assert.ok(sensors[6 + d] >= 0 && sensors[6 + d] <= 1, `open[${d}]`);
  }
  assert.equal(sensors[12 + 4], 1, "fruit above is +Z");
  assert.equal(sensors[12 + 5], -1, "fruit above is opposite -Z");
  assert.ok(sensors.every((v) => Number.isFinite(v) && Math.fround(v) === v));
});

test("Python and JS f32 inference are bit-identical for fixed sensor vectors", () => {
  const report = JSON.parse(execFileSync(
    "python3", [path.join(REPO, "train/build_cube3d_brain.py"), "--parity-json"],
    { cwd: REPO, encoding: "utf8" },
  ));
  assert.ok(report.vectors.length >= 4);
  for (const row of report.vectors) {
    const actual = runCube3DPilotStep(row.sensors);
    assert.deepEqual(actual.logits, row.logits, `logits for ${row.name}`);
    assert.equal(actual.action, row.action, `action for ${row.name}`);
  }
});

test("CUBE3D MLP invariant probes climb, dive, dodge, and escape pockets", () => {
  const cases = [];
  {
    const { state, config } = fixture();
    state.foods = [{ x: 10, y: 8, z: 6 }];
    cases.push(["climb", state, config, 4]);
  }
  {
    const { state, config } = fixture();
    state.worm[0].z = 7;
    state.foods = [{ x: 10, y: 8, z: 1 }];
    cases.push(["dive", state, config, 5]);
  }
  {
    const { state, config } = fixture();
    state.rocks = [{ x: 11, y: 8, z: 2 }];
    state.foods = [{ x: 14, y: 8, z: 2 }];
    cases.push(["rock", state, config, null]);
  }
  {
    const { state, config } = fixture();
    state.worm[0].z = CUBE3D_BOUNDS.zMax;
    state.dirIdx = 4;
    state.foods = [{ x: 10, y: 8, z: 8 }];
    cases.push(["ceiling", state, config, null]);
  }
  {
    const { state, config } = fixture();
    state.worm[0].z = CUBE3D_BOUNDS.zMin;
    state.dirIdx = 5;
    state.foods = [{ x: 10, y: 8, z: 1 }];
    cases.push(["floor", state, config, null]);
  }
  {
    const { state, config } = fixture();
    state.rocks = [
      { x: 11, y: 8, z: 2 }, { x: 9, y: 8, z: 2 },
      { x: 10, y: 9, z: 2 }, { x: 10, y: 7, z: 2 },
      { x: 10, y: 8, z: 1 },
    ];
    state.foods = [{ x: 10, y: 8, z: 6 }];
    cases.push(["pocket", state, config, 4]);
  }
  for (const [name, state, config, expected] of cases) {
    const sensors = computeCube3DSensors(state, config, isLethal);
    const rawDir = runCube3DPilotStep(sensors).action;
    assert.notEqual(isOppositeDir3D(state.dirIdx, rawDir), true, `${name}: raw MLP reversal`);
    assert.equal(isLethal(state, config, stepCube3DPos(state.worm[0], rawDir, config.walls === "WRAP")), false, `${name}: raw MLP lethal move`);
    if (expected !== null) assert.equal(rawDir, expected, `${name}: raw MLP expected direction`);
    const dir = chooseCube3DDir(state, config, isLethal);
    assert.ok(dir >= 0 && dir < 6, `${name}: direction`);
    assert.notEqual(isOppositeDir3D(state.dirIdx, dir), true, `${name}: reversal`);
    assert.equal(isLethal(state, config, stepCube3DPos(state.worm[0], dir, config.walls === "WRAP")), false, `${name}: lethal move`);
    if (expected !== null) assert.equal(dir, expected, `${name}: expected direction`);
  }
});

test("CUBE3D multi-seed 400-tick SOLID and WRAP rollouts eat without stalls or spins", () => {
  for (const walls of ["SOLID", "WRAP"]) {
    for (const seed of [11, 29, 47]) {
      const config = { ...configFor(walls), seed, aiMode: false };
      const state = createWorld(config);
      let eaten = 0;
      let deaths = 0;
      let stalls = 0;
      const heads = [];
      for (let tick = 0; tick < 400; tick++) {
        const dir = chooseCube3DDir(state, config, isLethal);
        assert.notEqual(isOppositeDir3D(state.dirIdx, dir), true, `${walls}/${seed}: reversal`);
        state.dirIdx = dir;
        const head = state.worm[0];
        heads.push(`${head.x},${head.y},${head.z || 0}`);
        if (heads.length > 8) heads.shift();
        const result = stepWorld(state, config, dir);
        if (result.died) { deaths++; break; }
        if (!result.moved) stalls++;
        if (result.ate) eaten++;
      }
      assert.equal(deaths, 0, `${walls}/${seed}: death`);
      assert.equal(stalls, 0, `${walls}/${seed}: stall`);
      assert.ok(eaten >= 2, `${walls}/${seed}: only ${eaten} fruits in 400 ticks`);
      if (heads.length === 8) assert.equal(new Set(heads).size, 8, `${walls}/${seed}: spin loop`);
    }
  }
});
