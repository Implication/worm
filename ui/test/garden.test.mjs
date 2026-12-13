// Zen GARDEN world contracts (worm#55).
// Pure-module tests: no DOM, no three.js, no game state. The garden kit is
// spec data + deterministic world functions — everything here must hold for
// any seed, any engine, any chunk-cache state.
import test from "node:test";
import assert from "node:assert/strict";
import {
  ARCH_REGISTRY, resolveArchitecture, defaultArchitecture,
  slotPlan, structureAt, propMixKind,
} from "../src/architecture.js";
import {
  SAFE_RADIUS, hashCell, cellAt, cellSolid, propAt,
  BAND, bandAt, groundYAt, bridgeAt,
} from "../src/sandbox.js";
import {
  THEME_REGISTRY, SANDBOX_SKINS, WEATHER_REGISTRY, sandboxSkin,
  isWeatherSupported, resolveThemeWeather, effectiveWeather, wormStyleOf, defaultCutawayOf,
} from "../src/data.js";

const GARDEN = resolveArchitecture("GARDEN", null);
const SEEDS = [1337, 42, -42, 11, 7, 99999, 20261211];
// The renderer's garden-kit facade vocabulary (renderer.js GARDEN_KIT facades
// + the pagoda tier kit). The spec must never emit a facade outside it.
const GARDEN_FACADES = new Set(["torii", "lantern", "bamboo", "maple", "sakura", "bonsai", "teahouse", "wall", "pagoda"]);

// ---------------------------------------------------------------------------
// 1. Spec shape — the garden kit is data, resolved like any other theme.
// ---------------------------------------------------------------------------

test("GARDEN spec resolves with the zen-garden kit", () => {
  assert.equal(GARDEN.id, "GARDEN");
  assert.equal(GARDEN.slot, 4);
  assert.ok(GARDEN.structures.length >= 7, "planting/precinct/teahouse/wall kit present");
  assert.equal(GARDEN.landmarks.length, 1);
  const pagoda = GARDEN.landmarks[0];
  assert.equal(pagoda.id, "pagoda");
  assert.deepEqual(pagoda.tiers, [5, 5], "five-tier pagoda, always");
  assert.equal(pagoda.beacon, true, "pagoda carries the gold sorin beacon");
  assert.deepEqual(pagoda.facades, ["pagoda"]);
});

test("GARDEN facades stay inside the kit vocabulary and footprints clamp to the slot", () => {
  for (const b of [...GARDEN.structures, ...GARDEN.landmarks]) {
    for (const f of b.facades) assert.ok(GARDEN_FACADES.has(f), `facade ${f} known to the renderer`);
    for (const [w, h] of b.footprints) {
      assert.ok(w >= 1 && w <= GARDEN.slot, `footprint w ${w} <= slot`);
      assert.ok(h >= 1 && h <= GARDEN.slot, `footprint h ${h} <= slot`);
    }
  }
});

test("garden layer is opt-in and theme-isolated (zero bleed, mirrors cityLife)", () => {
  assert.deepEqual(GARDEN.garden, { style: "zen" });
  assert.equal(GARDEN.cityLife, null, "garden world carries no city life");
  for (const id of ["CYBER", "MATRIX", "ARCADE", null]) {
    const a = resolveArchitecture(id, null);
    assert.equal(a.garden, null, `${id ?? "DEFAULT"} never mounts the garden layer`);
  }
  assert.equal(defaultArchitecture().garden, null);
  // A partial override can turn the layer on but never renames the vocabulary
  // into something the renderer does not know.
  const overridden = resolveArchitecture("MATRIX", { garden: { style: "zen" } });
  assert.deepEqual(overridden.garden, { style: "zen" });
});

test("GARDEN densities keep the garden lush yet navigable", () => {
  assert.ok(GARDEN.structurePct >= 60 && GARDEN.structurePct <= 80, "structures dense and lush");
  assert.ok(GARDEN.landmarkPct >= 1 && GARDEN.landmarkPct <= 5, "landmarks rare");
  assert.ok(GARDEN.basePct <= 4, "base filler stays low so ground dominates");
  assert.ok(GARDEN.props.pct >= 25, "ground vocabulary (stones/moss/lanterns) dense");
});

// ---------------------------------------------------------------------------
// 2. Determinism + placement rules — same seed + spec => same world.
// ---------------------------------------------------------------------------

test("slot plans are deterministic and structure cells agree across the footprint", () => {
  for (const seed of SEEDS) {
    for (let sx = -6; sx <= 6; sx++) {
      for (let sy = -6; sy <= 6; sy++) {
        const p1 = slotPlan(seed, sx, sy, GARDEN);
        const p2 = slotPlan(seed, sx, sy, GARDEN);
        assert.deepEqual(p1, p2, "pure: same seed+spec => same plan");
        if (!p1) continue;
        assert.ok(GARDEN_FACADES.has(p1.facade));
        // Every cell of the footprint reads the SAME profile (renderer dedup
        // + sensor solidity depend on it).
        for (let fx = p1.ax; fx < p1.ax + p1.fw; fx++) {
          for (let fy = p1.ay; fy < p1.ay + p1.fh; fy++) {
            const st = structureAt(seed, fx, fy, GARDEN);
            assert.ok(st, "footprint cell resolves the structure");
            assert.equal(st.key, p1.key);
            assert.equal(st.facade, p1.facade);
          }
        }
        // Structure cells are solid terrain (sensors agree with the renderer).
        assert.equal(cellSolid(seed, p1.ax, p1.ay, null, null, GARDEN), true);
      }
    }
  }
});

test("the spawn clearing never traps: no GARDEN plan touches the safe zone", () => {
  for (const seed of SEEDS) {
    for (let sx = -4; sx <= 4; sx++) {
      for (let sy = -4; sy <= 4; sy++) {
        const p = slotPlan(seed, sx, sy, GARDEN);
        if (!p) continue;
        const touches = p.ax <= SAFE_RADIUS && p.ax + p.fw - 1 >= -SAFE_RADIUS
          && p.ay <= SAFE_RADIUS && p.ay + p.fh - 1 >= -SAFE_RADIUS;
        assert.equal(touches, false, `plan at slot ${sx},${sy} keeps clear of spawn`);
      }
    }
    // Spawn cells themselves are open base terrain under the garden spec.
    for (let x = -SAFE_RADIUS; x <= SAFE_RADIUS; x++) {
      for (let y = -SAFE_RADIUS; y <= SAFE_RADIUS; y++) {
        assert.equal(cellSolid(seed, x, y, null, null, GARDEN), false);
      }
    }
  }
});

test("different seeds grow different gardens", () => {
  let same = 0, total = 0;
  for (let sx = -8; sx <= 8; sx++) {
    for (let sy = -8; sy <= 8; sy++) {
      const a = slotPlan(1337, sx, sy, GARDEN);
      const b = slotPlan(424242, sx, sy, GARDEN);
      total++;
      if (JSON.stringify(a) === JSON.stringify(b)) same++;
    }
  }
  assert.ok(same < total * 0.5, "seed change visibly re-plants the world");
});

test("pagoda landmarks always carry exactly five tiers", () => {
  let found = 0;
  for (const seed of SEEDS) {
    for (let sx = -10; sx <= 10; sx++) {
      for (let sy = -10; sy <= 10; sy++) {
        const p = slotPlan(seed, sx, sy, GARDEN);
        if (p && p.isLandmark) {
          found++;
          assert.equal(p.id, "pagoda");
          assert.equal(p.tiers, 5);
          assert.equal(p.facade, "pagoda");
          assert.equal(p.beacon, true);
        }
      }
    }
  }
  assert.ok(found > 0, "landmarks actually appear across the scan");
});

// ---------------------------------------------------------------------------
// 3. Strata — koi ponds + moss terraces (groundY hook, worm#55).
// ---------------------------------------------------------------------------

const STRATA = SANDBOX_SKINS.GARDEN.groundY;

test("GARDEN ships the zen strata profile; flat themes stay inert", () => {
  assert.ok(STRATA, "GARDEN skin carries groundY");
  assert.ok(STRATA.water < STRATA.base, "pond basins sit below the meadow");
  assert.ok(STRATA.terrace > STRATA.base, "moss terraces rise above it");
  assert.ok(STRATA.waterPct > 0 && STRATA.terracePct > 0);
  assert.equal(sandboxSkin("CYBER").groundY, undefined, "no strata bleed into CYBER");
  assert.equal(groundYAt(1337, 5, 5, null), 0);
  assert.equal(bandAt(1337, 5, 5, null), BAND.BASE);
  assert.equal(bridgeAt(1337, 5, 5, null), false);
});

test("bandAt/groundYAt: deterministic, banded, safe zone flat", () => {
  for (const seed of SEEDS) {
    for (let x = -40; x <= 40; x += 3) {
      for (let y = -40; y <= 40; y += 3) {
        const b = bandAt(seed, x, y, STRATA);
        assert.ok(b === BAND.BASE || b === BAND.WATER || b === BAND.TERRACE);
        assert.equal(bandAt(seed, x, y, STRATA), b, "pure");
        const gy = groundYAt(seed, x, y, STRATA);
        if (b === BAND.WATER) assert.equal(gy, STRATA.water);
        else if (b === BAND.TERRACE) assert.equal(gy, STRATA.terrace);
        else assert.equal(gy, STRATA.base);
      }
    }
    // Spawn clearing: always flat base ground, never a pond or a step.
    for (let x = -SAFE_RADIUS; x <= SAFE_RADIUS; x++) {
      for (let y = -SAFE_RADIUS; y <= SAFE_RADIUS; y++) {
        assert.equal(bandAt(seed, x, y, STRATA), BAND.BASE);
        assert.equal(groundYAt(seed, x, y, STRATA), STRATA.base);
        assert.equal(bridgeAt(seed, x, y, STRATA), false);
      }
    }
  }
});

test("band shares track the profile percents (statistical, seeded)", () => {
  let water = 0, terrace = 0, total = 0;
  for (const seed of SEEDS) {
    for (let x = -60; x <= 60; x++) {
      for (let y = -60; y <= 60; y++) {
        if (Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS) continue;
        total++;
        const b = bandAt(seed, x, y, STRATA);
        if (b === BAND.WATER) water++;
        else if (b === BAND.TERRACE) terrace++;
      }
    }
  }
  const wp = water / total, tp = terrace / total;
  assert.ok(Math.abs(wp - STRATA.waterPct / 100) < 0.02, `water share ${wp} ~ ${STRATA.waterPct}%`);
  assert.ok(Math.abs(tp - STRATA.terracePct / 100) < 0.02, `terrace share ${tp} ~ ${STRATA.terracePct}%`);
});

test("bridgeAt: sparse, water-only, deterministic", () => {
  for (const seed of SEEDS) {
    let water = 0, bridges = 0;
    for (let x = -50; x <= 50; x++) {
      for (let y = -50; y <= 50; y++) {
        const b = bridgeAt(seed, x, y, STRATA);
        assert.equal(b, bridgeAt(seed, x, y, STRATA), "pure");
        if (b) {
          assert.equal(bandAt(seed, x, y, STRATA), BAND.WATER, "bridges only cross water");
          bridges++;
        }
        if (bandAt(seed, x, y, STRATA) === BAND.WATER) water++;
      }
    }
    assert.ok(bridges > 0, "ponds actually get crossings");
    assert.ok(bridges < water * 0.25, `bridge density sparse (${bridges}/${water})`);
  }
});

// ---------------------------------------------------------------------------
// 4. Ground vocabulary — props resolve inside the garden mix.
// ---------------------------------------------------------------------------

test("propMixKind honors the garden mix (stepping stones / moss mounds / lantern posts)", () => {
  const mix = GARDEN.props.mix;
  assert.equal(propMixKind(0, mix), 2);   // first band: saiseki stepping stones
  assert.equal(propMixKind(15, mix), 3);  // moss mounds
  assert.equal(propMixKind(26, mix), 1);  // lantern posts
  assert.equal(propMixKind(40, mix), 0);  // past the mix: bare ground
});

test("GARDEN props only emit kinds the mix defines", () => {
  const allowed = new Set(GARDEN.props.mix.map(([k]) => k));
  allowed.add(0);
  for (const seed of SEEDS) {
    for (let x = -30; x <= 30; x += 2) {
      for (let y = -30; y <= 30; y += 2) {
        const p = propAt(seed, x, y, null, null, GARDEN);
        assert.ok(allowed.has(p.kind), `kind ${p.kind} in garden mix`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// 5. Theme identity + weather contract — the re-skin rides existing mechanics.
// ---------------------------------------------------------------------------

test("GARDEN theme identity: rainy-garden feel target, sakura signature, smooth worm, lofi koto", () => {
  const g = THEME_REGISTRY.GARDEN;
  assert.equal(g.weatherHint, "RAIN", "rainy garden solitude is the default mood");
  assert.equal(g.atmosphere.motes, "petals", "sakura drift is the signature particle");
  assert.ok(g.palette.border, "torii vermillion border present");
  assert.equal(g.audio.synth, "lofiKoto", "lofi koto audio profile active");
  assert.equal(wormStyleOf("GARDEN"), "smooth", "GARDEN uses the smooth rounded worm");
  assert.equal(wormStyleOf("CYBER"), "blocky", "CYBER keeps the classic blocky worm");
  assert.equal(defaultCutawayOf("GARDEN"), false, "GARDEN defaults building cutaway off");
  assert.equal(defaultCutawayOf("CYBER"), true, "CYBER keeps building cutaway on by default");
});

test("weather feature flags gate cyber/apocalyptic weathers out of GARDEN while keeping CYBER unrestricted", () => {
  for (const w of ["RAIN", "PETALS", "CLEAR", "FOG", "WETFOG", "STORM", "SNOW", "SNOWSTORM", "FIREFLIES"]) {
    assert.equal(isWeatherSupported("GARDEN", w), true, `${w} enabled in GARDEN`);
    assert.equal(resolveThemeWeather("GARDEN", w), w);
  }
  // worm#220: METEORS is now a theme-native GARDEN event (jade styling) —
  // supported outright, no fallback to the RAIN hint.
  assert.equal(isWeatherSupported("GARDEN", "METEORS"), true, "METEORS enabled in GARDEN (worm#220)");
  assert.equal(resolveThemeWeather("GARDEN", "METEORS"), "METEORS");
  for (const w of ["EERIE", "AURORA", "EMBERFALL", "LAVARAIN", "ASHFALL", "HURRICANE"]) {
    assert.equal(isWeatherSupported("GARDEN", w), false, `${w} gated off in GARDEN`);
    assert.equal(resolveThemeWeather("GARDEN", w), "RAIN", `${w} falls back to GARDEN primary weather`);
    assert.equal(isWeatherSupported("CYBER", w), true, `CYBER keeps ${w} intact`);
  }
  // Theme-scoped weather overrides eliminate CYBER cyan/magenta bleed in GARDEN
  const gf = effectiveWeather("GARDEN", "FIREFLIES");
  const cf = effectiveWeather("CYBER", "FIREFLIES");
  assert.equal(gf.rainColor, "#fde68a", "GARDEN fireflies are warm lantern gold");
  assert.equal(cf.rainColor, "#22d3ee", "CYBER fireflies keep cyan");
});

test("koi ponds are spatially contiguous clusters (not white-noise speckles)", () => {
  let waterCells = 0, withWaterNeighbor = 0;
  for (let x = -40; x <= 40; x++) {
    for (let y = -40; y <= 40; y++) {
      if (bandAt(1337, x, y, STRATA) !== BAND.WATER) continue;
      waterCells++;
      if (
        bandAt(1337, x + 1, y, STRATA) === BAND.WATER ||
        bandAt(1337, x - 1, y, STRATA) === BAND.WATER ||
        bandAt(1337, x, y + 1, STRATA) === BAND.WATER ||
        bandAt(1337, x, y - 1, STRATA) === BAND.WATER
      ) {
        withWaterNeighbor++;
      }
    }
  }
  assert.ok(waterCells > 100, "ponds present");
  assert.ok(withWaterNeighbor / waterCells > 0.85, `ponds form contiguous bodies (${withWaterNeighbor}/${waterCells})`);
});

test("every weather profile the garden re-skin reads still exists", () => {
  // Same mechanics, themed look: the registry keys the garden rig branches on
  // must never disappear.
  for (const k of ["CLEAR", "RAIN", "STORM", "FOG", "WETFOG", "SNOW", "SNOWSTORM", "PETALS", "FIREFLIES"]) {
    assert.ok(WEATHER_REGISTRY[k], `weather ${k} present`);
  }
  assert.equal(WEATHER_REGISTRY.RAIN.residue, "wet");
  assert.equal(WEATHER_REGISTRY.SNOW.residue, "snow");
  assert.equal(WEATHER_REGISTRY.PETALS.residue, "petals");
  assert.ok(WEATHER_REGISTRY.FIREFLIES.glow, "fireflies stay a glow profile");
});

test("adding GARDEN never mutates the legacy DEFAULT world", () => {
  const d = resolveArchitecture(null, null);
  assert.equal(d.id, "DEFAULT");
  assert.equal(d.garden, null);
  assert.equal(d.structures.length, 0);
  assert.equal(d.landmarks.length, 0);
  assert.equal(d.basePct, 6);
  assert.deepEqual(d.props.mix, [[1, 4], [2, 7], [3, 10]]);
  assert.ok(ARCH_REGISTRY.GARDEN, "registry entry present");
});