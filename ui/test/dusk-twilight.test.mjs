import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  THEME_REGISTRY, THEME_ATMOSPHERE, WEATHER_REGISTRY, effectiveWeather,
  isWeatherSupported, resolveThemeWeather, meteorStyle,
} from "../src/data.js";

const DUSK_WEATHER = [
  "CLEAR", "FOG", "WETFOG", "RAIN", "STORM", "PETALS",
  "FIREFLIES", "SNOW", "EERIE", "METEORS",
];

test("DUSK exposes the cozy-gothic weather roster with theme-scoped looks", () => {
  const dusk = THEME_REGISTRY.DUSK;
  assert.deepEqual(dusk.weatherSupport, DUSK_WEATHER);
  assert.equal(dusk.weatherHint, "CLEAR");
  assert.equal(resolveThemeWeather("DUSK", "HURRICANE"), "CLEAR");
  assert.equal(isWeatherSupported("DUSK", "HURRICANE"), false);
  for (const weather of DUSK_WEATHER) {
    assert.ok(WEATHER_REGISTRY[weather], `missing base weather ${weather}`);
    assert.ok(dusk.weatherOverrides[weather], `missing DUSK override for ${weather}`);
    assert.equal(effectiveWeather("DUSK", weather).fogColor !== undefined, true);
    assert.ok(dusk.weatherOverrides[weather].colorBlend > 0 && dusk.weatherOverrides[weather].colorBlend <= 1,
      `${weather} must blend its fog color into the theme atmosphere`);
    assert.equal(effectiveWeather("DUSK", weather).colorBlend, dusk.weatherOverrides[weather].colorBlend);
  }
  assert.equal(effectiveWeather("DUSK", "EERIE").brokenCity, false);
});

test("DUSK CLEAR keeps the landscape readable without losing twilight contrast", () => {
  const clear = effectiveWeather("DUSK", "CLEAR");
  assert.ok(clear.lightMul >= 1.2, "the clear theme needs enough light for the planted edges");
  assert.equal(clear.fogMul, 0.8);
  assert.equal(clear.fogColor, "#b39aaa");
});

test("DUSK playable floors use weathered slate instead of a purple pool", () => {
  assert.equal(THEME_REGISTRY.DUSK.palette.grid, "#555b5c");
});

test("DUSK meteors use a natural twilight palette instead of the default molten look", () => {
  const style = meteorStyle("DUSK");
  assert.equal(style.id, "dusk-vesper");
  assert.equal(style.natural, true);
  assert.equal(style.rock, 0x3d354b);
  assert.deepEqual(style.rockPal, [0x3d354b, 0x4a3552, 0x5b3a73, 0x2c1440]);
  assert.equal(style.holoA, 0xf0abfc);
  assert.equal(style.holoB, 0xfbbf24);
  assert.equal(style.shell, 0xfda4af);
  assert.equal(style.trailA, 0xfda4af);
  assert.equal(style.trailB, 0xfbbf24);
  assert.equal(style.flash, "#fbbf24");
  assert.equal(style.sheet, "#e879f9");
});

test("DUSK uses a dedicated decor builder instead of the simple-theme stub", () => {
  const index = readFileSync(new URL("../src/decor/index.js", import.meta.url), "utf8");
  const simple = readFileSync(new URL("../src/decor/simple-themes.js", import.meta.url), "utf8");
  assert.match(index, /from ["']\.\/dusk\.js["']/);
  assert.match(index, /DUSK:\s*\{\s*build/);
  assert.doesNotMatch(simple, /function buildDusk/);
  assert.doesNotMatch(simple, /DUSK:\s*\{\s*build:\s*buildDusk/);
});

test("DUSK exposes a read-only live diorama census", () => {
  const renderer = readFileSync(new URL("../src/renderer.js", import.meta.url), "utf8");
  const main = readFileSync(new URL("../src/main.js", import.meta.url), "utf8");
  assert.match(renderer, /duskDiorama/);
  assert.match(renderer, /duskDebug:/);
  assert.match(main, /dusk:\s*voxel3D && voxel3D\.duskDebug/);
});

test("DUSK renderer owns and exposes generation-aware anchors", () => {
  const renderer = readFileSync(new URL("../src/renderer.js", import.meta.url), "utf8");
  assert.match(renderer, /makeDuskAnchors/);
  assert.match(renderer, /resetDuskAnchors\(arenaDuskAnchors\)/);
  assert.match(renderer, /duskAnchors:\s*arenaDuskAnchors/);
  assert.match(renderer, /anchors:\s*\{/);
});

test("DUSK renderer releases the outgoing diorama on every decor rebuild", () => {
  const renderer = readFileSync(new URL("../src/renderer.js", import.meta.url), "utf8");
  assert.match(renderer, /disposeDuskDiorama/);
  assert.match(renderer, /disposeDuskDiorama\(\)/);
});

test("DUSK weather keeps the wide board readable through distance fog", () => {
  for (const weather of DUSK_WEATHER) {
    const effective = effectiveWeather("DUSK", weather);
    const density = THEME_ATMOSPHERE.DUSK.fog * effective.fogMul;
    assert.ok(density >= 0.008 && density <= 0.018,
      `${weather} fog density ${density} hides the diorama`);
  }
});

test("DUSK weather overrides drive autumn leaves, fireflies, and rain", () => {
  const petals = effectiveWeather("DUSK", "PETALS");
  assert.equal(petals.petalColor, "#c2410c");
  assert.equal(petals.petalHiColor, "#fda4af");
  assert.ok(petals.petalPalette.includes("#dc2626"));
  assert.ok(petals.petalPalette.includes("#fbbf24"));
  assert.ok(effectiveWeather("DUSK", "FIREFLIES").fireflyPalette.includes("#fbbf24"));
  assert.equal(effectiveWeather("DUSK", "RAIN").rainColor, "#a5b4fc");
  assert.equal(effectiveWeather("DUSK", "STORM").rainColor, "#818cf8");

  const source = readFileSync(new URL("../src/rigs/weatherfx.js", import.meta.url), "utf8");
  for (const field of ["petalColor", "petalHiColor", "petalPalette", "fireflyPalette"]) {
    assert.ok(source.includes(`w.${field}`), `weatherfx does not consume ${field}`);
  }
});

test("DUSK excludes CYBER neon leaks and keeps calm sanctuary EERIE plus persistent valley mist", () => {
  assert.equal(THEME_ATMOSPHERE.DUSK.motes, "twilight", "DUSK must not fall through to CYBER cyan/magenta drift motes");
  const cyberHexes = new Set(["#22d3ee", "#67e8f9", "#ec4899", "#f472b6", "#f9a8d4"]);
  for (const weather of DUSK_WEATHER) {
    const eff = effectiveWeather("DUSK", weather);
    assert.equal(eff.decorFog, true, `DUSK ${weather} must keep decorFog enabled so hills keep horizon mist`);
    for (const key of ["fogColor", "lightTint", "fillTint", "rainColor", "capColor", "capEmissive"]) {
      const val = typeof eff[key] === "string" ? eff[key].toLowerCase() : null;
      assert.equal(Boolean(val && cyberHexes.has(val)), false, `DUSK ${weather} leaked CYBER color ${val} via ${key}`);
    }
    if (Array.isArray(eff.fireflyPalette)) {
      for (const col of eff.fireflyPalette) {
        assert.equal(cyberHexes.has(col.toLowerCase()), false, `DUSK ${weather} leaked CYBER firefly color ${col}`);
      }
    }
  }
  const eerie = effectiveWeather("DUSK", "EERIE");
  assert.equal(eerie.brokenCity, false);
  assert.ok(eerie.vignette <= 0.45);
  assert.ok(eerie.lightMul >= 0.5);

  const weatherfx = readFileSync(new URL("../src/rigs/weatherfx.js", import.meta.url), "utf8");
  assert.match(weatherfx, /DUSK_MIST_N/);
  assert.match(weatherfx, /updateDuskMist/);
  assert.match(weatherfx, /duskMistCount:/);
  assert.match(weatherfx, /game\.env\.theme === "DUSK" && !game\.sandbox/);
});
