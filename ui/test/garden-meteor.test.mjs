// GARDEN theme-native meteor + real-time physical storm destruction
// (worm#220). Pure-module acceptance tests for the issue's test matrix:
//   (1) METEORS is supported in GARDEN (no RAIN-hint fallback),
//   (2) GARDEN-specific green/emerald/jade meteor visual config resolves
//       through effectiveWeather + meteorStyle, with hard theme isolation
//       (no CYBER neon or VOLCANO molten bleed in either direction),
//   (3) real-time impact damage writes: a meteor blast in a GARDEN world
//       tears chunks that collide with a GARDEN structure and the impact
//       lane writes live DAMAGE to the ledger.
// No DOM, no three.js — the debris core + impact lane are the same modules
// the voxel-debris rig binds, so this pins the wiring contract.
import test from "node:test";
import assert from "node:assert/strict";
import {
  THEME_REGISTRY, WEATHER_REGISTRY,
  isWeatherSupported, resolveThemeWeather, effectiveWeather,
  METEOR_STYLES, meteorStyle,
} from "../src/data.js";
import { createDebrisPhysics, createImpactLane, DK_CHUNK, EV_SHATTER } from "../src/debris-physics.js";
import { createWorldLedger } from "../src/world-ledger.js";
import { resolveArchitecture, placedAt } from "../src/architecture.js";
import { createWeatherCoatDriver, WEATHER_COAT_PLANS } from "../src/weather-coats.js";

const SEED = 2202;
const GARDEN = resolveArchitecture("GARDEN", null);
const DT = 1 / 60;

// ---- (1) support + resolution ------------------------------------------------

test("METEORS is a supported GARDEN weather (worm#220)", () => {
  assert.equal(isWeatherSupported("GARDEN", "METEORS"), true);
  assert.equal(resolveThemeWeather("GARDEN", "METEORS"), "METEORS",
    "GARDEN keeps METEORS outright — no fallback to the RAIN hint");
  // The registry entry itself is intact (the jade styling rides overrides,
  // not a mutated base profile).
  assert.equal(WEATHER_REGISTRY.METEORS.meteor, true);
  assert.equal(WEATHER_REGISTRY.METEORS.residue, "scorch");
});

test("GARDEN METEORS resolves theme-scoped green overrides (worm#220)", () => {
  const g = effectiveWeather("GARDEN", "METEORS");
  // Every color channel the renderer reads must be green-dominant: the GARDEN
  // override replaces the base registry's CYBER-leaning cyan/magenta.
  const greenDominant = (hex) => {
    const r = parseInt(hex.slice(1, 3), 16);
    const gg = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return gg > r && gg > b;
  };
  assert.ok(greenDominant(g.fogColor), `fog ${g.fogColor} is green`);
  assert.ok(greenDominant(g.lightTint), `light ${g.lightTint} is green`);
  assert.ok(greenDominant(g.fillTint), `fill ${g.fillTint} is green`);
  assert.ok(greenDominant(g.rainColor), `rain ${g.rainColor} is green`);
  assert.equal(g.sheenKey, "gardenMeteor", "GARDEN meteor night gets the jade sheen");
  // The base (CYBER) profile is untouched by the override merge.
  const c = effectiveWeather("CYBER", "METEORS");
  assert.equal(c.rainColor, "#22d3ee", "CYBER keeps the neon cyan base");
  assert.equal(c.fillTint, "#ec4899", "CYBER keeps the magenta base");
  assert.equal(c.sheenKey, "meteor", "CYBER keeps the neon meteor sheen");
});

// ---- (2) meteorStyle palette resolution + theme isolation ---------------------

test("meteorStyle resolves the theme-native palette with no bleed (worm#220)", () => {
  const garden = meteorStyle("GARDEN");
  const cyber = meteorStyle("CYBER");
  const volcano = meteorStyle("VOLCANO");
  const fallback = meteorStyle("MATRIX");
  assert.equal(garden.id, "garden-jade");
  assert.equal(cyber.id, "cyber-neon");
  assert.equal(volcano.id, "volcano-molten", "VOLCANO uses its natural molten style");
  assert.equal(fallback.id, "molten", "unstyled themes fall back to molten");
  // GARDEN is green: flash/spark/sheet all green-dominant.
  const greenDominant = (hex) => {
    const r = parseInt(hex.slice(1, 3), 16);
    const gg = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return gg > r && gg > b;
  };
  for (const k of ["flash", "sparkA", "sparkB", "sheet"]) {
    assert.ok(greenDominant(garden[k]), `GARDEN ${k} ${garden[k]} is green`);
  }
  // CYBER keeps neon cyan/magenta; GARDEN never carries them.
  assert.equal(cyber.flash, "#22d3ee");
  assert.ok(!greenDominant(cyber.flash), "CYBER flash is not green");
  assert.ok(!greenDominant(cyber.sparkB), "CYBER sparkB (magenta) is not green");
  for (const k of ["flash", "sparkA", "sparkB", "sheet"]) {
    assert.notEqual(garden[k], cyber[k], `GARDEN ${k} ≠ CYBER ${k} (no neon bleed)`);
  }
  // VOLCANO molten red/orange; GARDEN never carries it and vice versa.
  assert.equal(volcano.flash, "#ff3b1f");
  assert.notEqual(garden.flash, volcano.flash, "GARDEN ≠ VOLCANO molten");
  assert.equal(fallback.flash, "#ff7a2f");
  // The style table is frozen (a render loop can never mutate a palette).
  assert.ok(Object.isFrozen(METEOR_STYLES));
  assert.ok(Object.isFrozen(garden));
  assert.equal(garden.natural, true, "GARDEN uses natural craggy stone meteors + green aura");
  assert.ok(Array.isArray(garden.rockPal) && Object.isFrozen(garden.rockPal));
  assert.equal(cyber.natural, false, "CYBER keeps holographic cyber-voxel meteors");
  assert.equal(volcano.natural, true, "VOLCANO uses natural volcanic rock meteors + molten aura");
  assert.equal(fallback.natural, false);
});

// ---- (3) real-time impact damage writes in a GARDEN world ---------------------

// Recording ledger: real session-only store + full append history.
function recordingLedger(capacity = 512) {
  const inner = createWorldLedger({ storage: null, capacity });
  const appends = [];
  return {
    appends,
    append(kind, sx, sy, data, opts) {
      const m = inner.append(kind, sx, sy, data, opts);
      if (m) appends.push(m);
      return m;
    },
    list: () => inner.list(),
    slotState: (s, a, x, y) => inner.slotState(s, a, x, y),
  };
}

// First procedural GARDEN structure slot in a scan window (authored cells
// skipped — the lane never targets them).
function findGardenStructSlot(ledger, seed, lo = 8, hi = 18) {
  const S = GARDEN.slot;
  for (let sy = lo; sy <= hi; sy++) {
    for (let sx = lo; sx <= hi; sx++) {
      if (placedAt(GARDEN, sx * S + (S >> 1), sy * S + (S >> 1))) continue;
      const st = ledger.slotState(seed, GARDEN, sx, sy);
      if (st && st.structure) return { sx, sy };
    }
  }
  return null;
}

// World adapter mirroring the rig's contract: the target struct cell reports
// a structure top (ledger-damageable); everything else is flat ground.
function gardenWorld(structCell, height) {
  const key = structCell.gx + "," + structCell.gz;
  return {
    sample(x, z, out) {
      out.ground = 0;
      out.top = null;
      const k = Math.round(x) + "," + Math.round(z);
      if (k === key) { out.ground = height; out.top = height; }
    },
  };
}

test("a GARDEN meteor blast tears chunks that damage a GARDEN structure in real time", () => {
  const ledger = recordingLedger();
  const lane = createImpactLane({ ledger });
  const slot = findGardenStructSlot(ledger, SEED);
  assert.ok(slot, "GARDEN scan window must contain a procedural structure slot");
  const S = GARDEN.slot;
  const height = 3;
  // Structure occupies cell (gx, gz); blast just west of it at ground level
  // (mirrors WEATHER_PROFILES.METEORS: radius 6.5, power 9.5, spawn 5).
  const gx = slot.sx * S + 1, gz = slot.sy * S + 1;
  const world = gardenWorld({ gx, gz }, height);
  const p = createDebrisPhysics({ seed: SEED, world });

  // A settled chunk next to the structure: the blast must relaunch it
  // (meteor blast impulse reaches GARDEN debris).
  p.spawn(gx - 1.5, 0.05, gz, 0, 0, 0, { size: 0.2, life: 30 });
  p.step(DT);
  assert.equal(p.snapshot().settled, 1, "chunk settles before the blast");

  lane.beginStep();
  const r = p.blast(gx - 1.0, 0.3, gz, 6.5, 9.5, {
    spawn: 5,
    speedMin: 1.6, speedMax: 3.6, upMin: 3.0, upMax: 6.2,
    sizeMin: 0.12, sizeMax: 0.28,
    r: 0.2, g: 0.7, b: 0.45, kind: DK_CHUNK,
  });
  assert.ok(r.spawned >= 1, "the blast spawns flying chunks");
  p.step(DT);
  assert.ok(p.snapshot().flying >= 1, "blast relaunches the settled chunk into flight");

  // Now drive a chunk straight into the GARDEN structure face at shatter
  // speed and feed the resulting event through the impact lane — the exact
  // real-time damage-write path the rig runs on every collision.
  p.spawn(gx - 1.0, 1.0, gz, 8, 0, 0, { size: 0.2, life: 10, r: 0.2, g: 0.7, b: 0.45 });
  let shattered = 0, writes = 0;
  for (let k = 0; k < 120; k++) {
    const n = p.step(DT);
    lane.beginStep();
    for (let e = 0; e < n; e++) {
      const ev = p.events[e];
      if (ev.kind === EV_SHATTER) shattered++;
      const cellX = Math.round(ev.x), cellY = Math.round(ev.z);
      const res = lane.impact({ seed: SEED, arch: GARDEN, cellX, cellY, speed: ev.speed, t: 100 + k });
      if (res) writes++;
    }
    if (writes > 0) break;
  }
  assert.ok(shattered >= 1, "the chunk shatters on the GARDEN structure");
  assert.ok(writes >= 1, "the impact lane wrote live DAMAGE to the GARDEN slot");
  const damages = ledger.appends.filter((m) => m.kind === "DAMAGE");
  assert.ok(damages.length >= 1, "a DAMAGE entry exists in the ledger");
  assert.equal(damages[0].sx, slot.sx);
  assert.equal(damages[0].sy, slot.sy);
  const st = ledger.slotState(SEED, GARDEN, slot.sx, slot.sy);
  assert.equal(st.damaged, true, "the GARDEN slot fold reports the damage");
});

test("GARDEN storm onset budget matches the weather-coats peak (worm#220)", () => {
  // The voxel-debris rig tears the same bounded cluster the coat driver
  // bursts on a peak front — STORM/SNOWSTORM are GARDEN-supported, so the
  // garden world gets real-time onset breakage, not silent dimming.
  assert.ok(WEATHER_COAT_PLANS.STORM.peak, "STORM is a peak (damage-eligible) plan");
  assert.ok(WEATHER_COAT_PLANS.SNOWSTORM.peak, "SNOWSTORM is a peak plan too");
  const led = recordingLedger();
  const driver = createWeatherCoatDriver({ ledger: led });
  const r = driver.step({ seed: SEED, themeId: "GARDEN", weather: "STORM", focus: { x: 40, y: 40 }, arch: GARDEN });
  assert.ok(r.damaged >= 1, "a GARDEN storm onset chips structures in real time");
  const damages = led.appends.filter((m) => m.kind === "DAMAGE");
  assert.ok(damages.length >= 1, "the GARDEN storm onset wrote DAMAGE entries");
});
