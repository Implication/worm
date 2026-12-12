import { isLethal } from "../src/sim.js";
import test from "node:test";
import assert from "node:assert/strict";
import { ARCH_REGISTRY, resolveArchitecture, SAFE_RADIUS } from "../src/architecture.js";
import { archStructureAt, bandAt, BAND, bridgeAt, cellAt, cellBlocked, cellSolid, groundYAt } from "../src/sandbox.js";
import {
  sandboxSkin,
  defaultCutawayOf,
  effectiveWeather,
  isWeatherSupported,
  resolveThemeWeather,
  WEATHER_REGISTRY,
} from "../src/data.js";

test("bounded anchor storage reuses records and restores terrain before a cutaway rewrite", async () => {
  const { makeVolcanoAnchors } = await import("../src/volcano-kit.js");
  const a = makeVolcanoAnchors();
  a.add("vents", 1, 2, 3);
  const first = a.vents[0];
  a.saveTerrain();
  for (let i = 0; i < 10000; i++) a.add("vents", i, 0, 0);
  assert.equal(a.vents.n, a.vents.length);
  a.restoreTerrain();
  assert.equal(a.vents.n, 1);
  const gen = a.gen;
  a.reset();
  a.add("vents", 3, 4, 5);
  assert.ok(a.gen > gen);
  assert.equal(a.vents[0], first);
  assert.equal(first.x, 3);
});

const arch = resolveArchitecture("VOLCANO");
const strata = sandboxSkin("VOLCANO").groundY;
const seeds = [0, 17, -931, 0x7fffffff];

test("archipelago has a complete, isolated voxel vocabulary", () => {
  assert.equal(arch.volcano?.style, "archipelago");
  assert.equal(defaultCutawayOf("VOLCANO"), true);
  const plans = [...arch.structures, ...arch.landmarks];
  assert.deepEqual(
    new Set(plans.flatMap((b) => b.facades)),
    new Set([
      "basalt-stack",
      "fumarole",
      "stilt-hut",
      "onsen-hut",
      "lookout",
      "lava-arch",
      "palm-grove",
      "torch-post",
      "caldera-cone",
      "lighthouse",
    ]),
  );
  for (const b of plans) {
    assert.ok(b.hMax >= b.hMin && b.hMin > 0 && b.weight > 0);
    for (const fp of b.footprints) assert.ok(fp.every((n) => n >= 1 && n <= arch.slot));
  }
  for (const id of [...Object.keys(ARCH_REGISTRY), "ARCADE"])
    if (id !== "VOLCANO") {
      assert.ok(!resolveArchitecture(id).volcano);
      assert.ok(!resolveArchitecture(id, "VOLCANO").volcano);
      assert.ok(!resolveArchitecture(id, { volcano: arch.volcano }).volcano);
      assert.notEqual(sandboxSkin(id).groundY?.style, "archipelago");
    }
});

test("home landmarks survive carving; their full footprints are phaseable outside spawn", () => {
  assert.ok(arch.placements.length >= 3);
  for (const seed of seeds) {
    for (let x = -SAFE_RADIUS; x <= SAFE_RADIUS; x++)
      for (let y = -SAFE_RADIUS; y <= SAFE_RADIUS; y++) {
        assert.equal(cellBlocked(seed, x, y, null, "MAZE", arch), false);
        assert.equal(bandAt(seed, x, y, strata), BAND.BASE);
      }
    for (const p of arch.placements) {
      const s = archStructureAt(seed, p.ax, p.ay, "CLEAR", arch);
      assert.equal(s.id, p.bp);
      assert.ok(s.placed);
      for (let x = p.ax; x < p.ax + s.fw; x++)
        for (let y = p.ay; y < p.ay + s.fh; y++) {
          assert.ok(Math.max(Math.abs(x), Math.abs(y)) > SAFE_RADIUS);
          assert.equal(cellAt(seed, x, y, null, "MAZE", arch).struct.key, s.key);
          assert.equal(isLethal({ worm: [{ x: 0, y: 0 }] }, { sandbox: true }, { x, y }), false);
          assert.ok(cellSolid(seed, x, y, null, "CLEAR", arch) && cellBlocked(seed, x, y, null, "MAZE", arch));
        }
    }
  }
});

test("seeded coasts, channels, terraces and crossings survive re-streaming", () => {
  const maps = new Set();
  for (const seed of seeds) {
    const bands = new Set();
    let crossings = 0,
      map = "";
    for (let x = -40; x <= 40; x++)
      for (let y = -40; y <= 40; y++) {
        const b = bandAt(seed, x, y, strata);
        bands.add(b);
        map += b;
        assert.equal(groundYAt(seed, x, y, strata), [strata.base, strata.water, strata.terrace, strata.magma][b]);
        if (bridgeAt(seed, x, y, strata)) {
          crossings++;
          assert.ok(b === BAND.WATER || b === BAND.MAGMA);
        }
        const s = archStructureAt(seed, x, y, "CLEAR", arch);
        assert.deepEqual(s, archStructureAt(seed, x, y, "MAZE", arch));
        if (s) assert.equal(cellAt(seed, x, y, null, "CLEAR", arch).struct.key, s.key);
      }
    assert.equal(bands.size, 4);
    assert.ok(crossings > 0);
    maps.add(map);
  }
  assert.equal(maps.size, seeds.length);
});

test("only volcanic weather is selectable and ash tint is local", () => {
  const roster = ["CLEAR", "EMBERFALL", "LAVARAIN", "ASHFALL", "RAIN", "STORM", "FOG", "EERIE"];
  for (const id of Object.keys(WEATHER_REGISTRY)) assert.equal(isWeatherSupported("VOLCANO", id), roster.includes(id));
  for (const id of roster) assert.equal(resolveThemeWeather("VOLCANO", id), id);
  assert.notEqual(effectiveWeather("VOLCANO", "ASHFALL").rainColor, WEATHER_REGISTRY.ASHFALL.rainColor);
});
