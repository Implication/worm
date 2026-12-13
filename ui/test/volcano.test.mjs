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
  METEOR_STYLES,
  meteorStyle,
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
  // worm#221: METEORS joins the roster as the theme-native crimson/molten
  // volcanic bolide (see the METEORS override in data.js).
  const roster = ["CLEAR", "EMBERFALL", "ASHFALL", "LAVARAIN", "METEORS", "RAIN", "STORM", "FOG", "EERIE"];
  for (const id of Object.keys(WEATHER_REGISTRY)) assert.equal(isWeatherSupported("VOLCANO", id), roster.includes(id));
  for (const id of roster) assert.equal(resolveThemeWeather("VOLCANO", id), id);
  assert.notEqual(effectiveWeather("VOLCANO", "ASHFALL").rainColor, WEATHER_REGISTRY.ASHFALL.rainColor);
});

// ---- worm#221: theme-native VOLCANO meteor + real-time strike weather ----

test("worm#221: VOLCANO supports METEORS with a red/molten override", () => {
  assert.equal(isWeatherSupported("VOLCANO", "METEORS"), true);
  const w = effectiveWeather("VOLCANO", "METEORS");
  // Crimson/molten re-entry look: red fog wash, molten-red streaks, deep-crimson fill.
  assert.equal(w.rainColor, "#ff3b1f", "molten-red meteor streaks");
  assert.equal(w.fogColor, "#3a1410", "red re-entry fog wash");
  assert.equal(w.fillTint, "#dc2626", "deep-crimson fill light");
  assert.equal(w.meteor, true, "still the METEORS event class");
  // Distinct from the generic registry default (amber meteor), not a copy.
  assert.notEqual(w.rainColor, WEATHER_REGISTRY.METEORS.rainColor);
  assert.notEqual(w.fogColor, WEATHER_REGISTRY.METEORS.fogColor);
  // Other themes keep their own look (no VOLCANO red leak): CYBER has
  // no METEORS override, GARDEN keeps its green jade override (#220).
  assert.equal(effectiveWeather("CYBER", "METEORS").rainColor, WEATHER_REGISTRY.METEORS.rainColor);
  assert.equal(resolveThemeWeather("GARDEN", "METEORS"), "METEORS");
  assert.notEqual(effectiveWeather("GARDEN", "METEORS").rainColor, w.rainColor);
});

test("worm#221: VOLCANO meteor rendering uses natural basalt rocks + crimson aura, isolated from CYBER neon", () => {
  const v = meteorStyle("VOLCANO");
  const c = meteorStyle("CYBER");
  const d = meteorStyle("MATRIX"); // any non-pinned theme → classic amber default
  assert.equal(v, METEOR_STYLES.VOLCANO);
  assert.equal(c, METEOR_STYLES.CYBER);
  assert.equal(d, METEOR_STYLES.DEFAULT);
  assert.equal(v.natural, true, "VOLCANO uses natural craggy basalt rocks (no cyber hologram)");
  assert.ok(Array.isArray(v.rockPal) && Object.isFrozen(v.rockPal));
  assert.equal(c.natural, false, "CYBER keeps its holographic cyber-voxel meteors");
  // VOLCANO aura/wake/flash run red/crimson end-to-end.
  const redDominant = (hex) => ((hex >> 16) & 255) > ((hex >> 8) & 255) && ((hex >> 16) & 255) > (hex & 255);
  for (const k of ["rockEmissive", "holoA", "holoB", "shell",
    "trailA", "trailB", "bowA", "bowB", "wakeA", "wakeB"]) {
    assert.ok(redDominant(v[k]), `VOLCANO ${k} must be red-dominant (got 0x${v[k].toString(16)})`);
  }
  assert.equal(v.sparkA, "#ff3b1f");
  assert.equal(v.flash, "#ff3b1f");
  // CYBER keeps its neon cyan/magenta hologram — the red never swaps themes.
  assert.equal(c.holoA, 0x22d3ee);
  assert.equal(c.trailA, 0x22d3ee);
  assert.ok(!redDominant(c.holoA), "CYBER holo stays cyan, not red");
  assert.notEqual(v.trailA, d.trailA);
  assert.notEqual(v.flash, d.flash);
});

test("worm#221: VOLCANO strike weather is declared per-theme (seam isolation)", () => {
  // VOLCANO's falling projectiles physically strike through the L1 debris lane.
  assert.equal(effectiveWeather("VOLCANO", "LAVARAIN").strikes, true);
  assert.equal(effectiveWeather("VOLCANO", "EMBERFALL").strikes, true);
  // METEORS rides the blast lane (meteor flag), not the strike seam.
  assert.equal(effectiveWeather("VOLCANO", "METEORS").meteor, true);
  assert.notEqual(effectiveWeather("VOLCANO", "METEORS").strikes, true);
  // Theme isolation: the same weather ids elsewhere never strike.
  assert.notEqual(effectiveWeather("CYBER", "LAVARAIN").strikes, true);
  assert.notEqual(effectiveWeather("CYBER", "EMBERFALL").strikes, true);
  assert.notEqual(effectiveWeather("GARDEN", "RAIN").strikes, true);
  // STORM destruction rides the theme-agnostic vortex/gust fields (worm#218),
  // not the strike seam — VOLCANO STORM stays non-striking by declaration.
  assert.notEqual(effectiveWeather("VOLCANO", "STORM").strikes, true);
});
