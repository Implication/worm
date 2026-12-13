// Weather-driven surface persistence (worm#107): the weather lane of the
// World Mutation Ledger. Acceptance criteria under test: (1) sustained weather
// writes bounded COAT entries (and rare DAMAGE) to the ledger, (2) returning
// to CLEAR gradually clears coatings via depth-0 removal markers, (3) theme
// weather gating works across themes with no per-theme hacks, (4) the lane is
// deterministic — same seed + same step sequence => identical mutation log.
import test from "node:test";
import assert from "node:assert/strict";
import {
  createWeatherCoatDriver, WEATHER_COAT_PLANS,
  COAT_SUSTAIN_TICKS, MAX_COAT_APPENDS, STORM_DAMAGE_COOLDOWN,
  PEAK_IMPACT_HURRICANE, PEAK_IMPACT_SNOWSTORM, PEAK_IMPACT_STORM,
} from "../src/weather-coats.js";
import {
  createWorldLedger, makeMutation, resolveSlotState,
} from "../src/world-ledger.js";
import { resolveArchitecture } from "../src/architecture.js";

const CYBER = resolveArchitecture("CYBER", null);
const SEED = 4242;
const FOCUS = { x: 40, y: 40 }; // slot (10, 10) — away from the spawn safe zone

// Recording ledger: a real session-only store plus the full append history
// (the store evicts past capacity; tests assert on everything ever written).
function recordingLedger(capacity = 512) {
  const inner = createWorldLedger({ storage: null, capacity });
  const appends = [];
  return {
    appends,
    inner,
    append(kind, sx, sy, data, opts) {
      const m = inner.append(kind, sx, sy, data, opts);
      if (m) appends.push(m);
      return m;
    },
    list: () => inner.list(),
    slotState: (s, a, x, y) => inner.slotState(s, a, x, y),
    coatAt: (s, a, x, y) => inner.coatAt(s, a, x, y),
  };
}

// Run the driver for `n` ticks of one weather and return per-step results.
function run(driver, weather, n, over = {}) {
  const results = [];
  for (let i = 0; i < n; i++) {
    results.push(driver.step({
      seed: SEED, themeId: "CYBER", weather,
      focus: FOCUS, arch: CYBER, ...over,
    }));
  }
  return results;
}

const coatsOf = (led) => led.appends.filter((m) => m.kind === "COAT");
const damagesOf = (led) => led.appends.filter((m) => m.kind === "DAMAGE");

test("plan vocabulary covers the issue's weather → surface mapping", () => {
  assert.equal(WEATHER_COAT_PLANS.RAIN.surface, "water");
  assert.equal(WEATHER_COAT_PLANS.STORM.surface, "water");
  assert.equal(WEATHER_COAT_PLANS.HURRICANE.surface, "water");
  assert.equal(WEATHER_COAT_PLANS.SNOW.surface, "snow");
  assert.equal(WEATHER_COAT_PLANS.SNOWSTORM.surface, "snow");
  assert.equal(WEATHER_COAT_PLANS.PETALS.surface, "petals");
  assert.equal(WEATHER_COAT_PLANS.ASHFALL.surface, "ash");
  assert.equal(WEATHER_COAT_PLANS.LAVARAIN.surface, "scorch");
  // Storm-damage eligibility: HURRICANE/SNOWSTORM always, STORM at peak
  // (worm#202: blizzards are major weather and chip structures too).
  assert.ok(WEATHER_COAT_PLANS.HURRICANE.peak);
  assert.ok(WEATHER_COAT_PLANS.STORM.peak);
  assert.ok(WEATHER_COAT_PLANS.SNOWSTORM.peak);
  // Fair/masked weather leaves no plan → the decay lane owns them.
  assert.equal(WEATHER_COAT_PLANS.CLEAR, undefined);
  assert.equal(WEATHER_COAT_PLANS.FOG, undefined);
});

test("sustained RAIN writes bounded water COAT entries within the step budget", () => {
  const led = recordingLedger();
  const driver = createWeatherCoatDriver({ ledger: led });
  const results = run(driver, "RAIN", 300);
  const coats = coatsOf(led);
  assert.ok(coats.length > 0, "sustained rain must deposit coats");
  for (const m of coats) {
    assert.equal(m.data.surface, "water");
    assert.ok(m.data.depth > 0 && m.data.depth <= 1, `depth bounded (got ${m.data.depth})`);
  }
  // Writes stay bounded per tick (accumulation budget, +1 for a rare damage).
  for (const r of results) assert.ok(r.appended <= MAX_COAT_APPENDS + 1);
  // Depth actually grows while the rain is sustained (quantized writes).
  const bySlot = new Map();
  for (const m of coats) bySlot.set(m.sx + "," + m.sy, m.data.depth);
  const maxDepth = Math.max(...bySlot.values());
  assert.ok(maxDepth > 0.2, `coats accumulate past the first step (max ${maxDepth})`);
});

test("a one-tick blip writes nothing (sustain gate)", () => {
  const led = recordingLedger();
  const driver = createWeatherCoatDriver({ ledger: led });
  const r1 = driver.step({ seed: SEED, themeId: "CYBER", weather: "RAIN", focus: FOCUS, arch: CYBER });
  assert.equal(r1.appended, 0, "sustain gate: tick 1 of RAIN deposits nothing");
  const r2 = driver.step({ seed: SEED, themeId: "CYBER", weather: "RAIN", focus: FOCUS, arch: CYBER });
  assert.ok(r2.appended > 0, `tick ${COAT_SUSTAIN_TICKS} starts depositing`);
});

test("CLEAR weather decays coatings to depth-0 removal markers", () => {
  const led = recordingLedger();
  const driver = createWeatherCoatDriver({ ledger: led });
  run(driver, "RAIN", 200);
  // Pick a slot the rain actually coated (last positive write wins).
  const lastWrite = new Map();
  for (const m of coatsOf(led)) {
    if (m.data.depth > 0) lastWrite.set(m.sx + "," + m.sy, m);
  }
  assert.ok(lastWrite.size > 0);
  const [, target] = [...lastWrite.entries()][0];
  const cellX = target.sx * CYBER.slot, cellY = target.sy * CYBER.slot;
  assert.ok(led.coatAt(SEED, CYBER, cellX, cellY), "slot is coated before decay");

  run(driver, "CLEAR", 300);
  // Gradual clear: the fold resolves the slot back to no-coat, and the log
  // carries the depth-0 removal marker that did it.
  assert.equal(led.coatAt(SEED, CYBER, cellX, cellY), null, "coat cleared under CLEAR");
  const tomb = coatsOf(led).find((m) =>
    m.sx === target.sx && m.sy === target.sy && m.data.depth === 0);
  assert.ok(tomb, "a depth-0 removal marker was appended for the slot");
});

test("depth-0 COAT is the removal marker in the fold and the store", () => {
  const S = CYBER.slot;
  const grown = resolveSlotState(SEED, CYBER, 3, 3,
    [makeMutation("COAT", 3, 3, { surface: "snow", depth: 0.6 })]);
  assert.deepEqual(grown.coat, { surface: "snow", depth: 0.6 });
  const cleared = resolveSlotState(SEED, CYBER, 3, 3, [
    makeMutation("COAT", 3, 3, { surface: "snow", depth: 0.6 }),
    makeMutation("COAT", 3, 3, { surface: "snow", depth: 0 }),
  ]);
  assert.equal(cleared.coat, null, "tombstone folds back to no-coat");
  assert.equal(resolveSlotState(SEED, CYBER, 3, 3,
    [makeMutation("COAT", 3, 3, { surface: "snow", depth: 0 })]).coat, null);

  const led = createWorldLedger({ storage: null });
  led.append("COAT", 3, 3, { surface: "snow", depth: 0.6 }, { seed: SEED });
  assert.ok(led.coatAt(SEED, CYBER, 3 * S + 1, 3 * S + 1));
  led.append("COAT", 3, 3, { surface: "snow", depth: 0 }, { seed: SEED });
  assert.equal(led.coatAt(SEED, CYBER, 3 * S + 1, 3 * S + 1), null);
});

test("determinism: same seed + same step sequence => identical log and fold", () => {
  const script = [
    ["RAIN", 80], ["CLEAR", 40], ["SNOW", 80],
    ["HURRICANE", 200], ["PETALS", 60], ["CLEAR", 60],
  ];
  const build = () => {
    const led = recordingLedger();
    const driver = createWeatherCoatDriver({ ledger: led });
    for (const [w, n] of script) run(driver, w, n);
    return led;
  };
  const a = build(), b = build();
  const shape = (led) => led.appends.map((m) => ({
    kind: m.kind, sx: m.sx, sy: m.sy, t: m.t, seq: m.seq,
    surface: m.data.surface, depth: m.data.depth, amount: m.data.amount,
  }));
  assert.deepEqual(shape(a), shape(b), "append sequences match byte-for-byte (ids excluded)");
  // The ledger contract that matters: identical resolved world state.
  const R = 3, S = CYBER.slot;
  const fsx = Math.floor(FOCUS.x / S), fsy = Math.floor(FOCUS.y / S);
  for (let sy = fsy - R; sy <= fsy + R; sy++) {
    for (let sx = fsx - R; sx <= fsx + R; sx++) {
      assert.deepEqual(
        resolveSlotState(SEED, CYBER, sx, sy, a.appends),
        resolveSlotState(SEED, CYBER, sx, sy, b.appends),
        `slot ${sx},${sy} resolves identically`);
    }
  }
});

test("HURRICANE chips rare bounded DAMAGE with per-slot cooldown", () => {
  const led = recordingLedger(64); // small capacity keeps eviction cheap
  const driver = createWeatherCoatDriver({ ledger: led });
  const results = run(driver, "HURRICANE", 6000);
  const damages = damagesOf(led);
  assert.ok(damages.length >= 1, "a sustained hurricane eventually damages a structure");
  assert.ok(damages.length <= 40, `damage stays rare (got ${damages.length} in 6000 ticks)`);
  for (const m of damages) {
    assert.equal(m.data.amount, 1, "storm damage costs one tier point");
  }
  // Per-slot cooldown: no two damages on the same slot within the window.
  const bySlot = new Map();
  for (const m of damages) {
    const k = m.sx + "," + m.sy;
    const prev = bySlot.get(k);
    if (prev !== undefined) {
      assert.ok(m.t - prev >= STORM_DAMAGE_COOLDOWN,
        `slot ${k} damaged twice within the cooldown (${m.t - prev} ticks)`);
    }
    bySlot.set(k, m.t);
  }
  assert.ok(results.some((r) => r.damaged === 1));
});

test("major-weather onset (worm#202): a peak front chips a bounded cluster at once", () => {
  const led = recordingLedger();
  const driver = createWeatherCoatDriver({ ledger: led });
  const r1 = driver.step({ seed: SEED, themeId: "CYBER", weather: "HURRICANE", focus: FOCUS, arch: CYBER });
  assert.ok(r1.damaged >= 1, "the onset burst chips structures on the first peak tick");
  assert.ok(r1.damaged <= PEAK_IMPACT_HURRICANE, `burst stays bounded (got ${r1.damaged})`);
  const damages = damagesOf(led);
  assert.equal(damages.length, r1.damaged, "one DAMAGE write per chipped slot");
  const slots = new Set(damages.map((m) => m.sx + "," + m.sy));
  assert.equal(slots.size, damages.length, "the burst never re-chips a slot");
  for (const m of damages) assert.equal(m.data.amount, 1);
  // The burst fires once: sustained ticks only trickle (no second burst).
  const r2 = driver.step({ seed: SEED, themeId: "CYBER", weather: "HURRICANE", focus: FOCUS, arch: CYBER });
  assert.ok(r2.damaged <= 1, "sustained ticks only trickle (no second burst)");
});

test("SNOWSTORM is major weather (worm#202): snow coats plus an onset burst", () => {
  const led = recordingLedger();
  const driver = createWeatherCoatDriver({ ledger: led });
  const r1 = driver.step({ seed: SEED, themeId: "CYBER", weather: "SNOWSTORM", focus: FOCUS, arch: CYBER });
  assert.ok(r1.damaged >= 1, "a blizzard onset chips structures");
  assert.ok(r1.damaged <= PEAK_IMPACT_SNOWSTORM, "blizzard burst stays bounded");
  // Snow coats accumulate under the sustained blizzard.
  run(driver, "SNOWSTORM", 60);
  const coats = coatsOf(led);
  assert.ok(coats.length > 0, "sustained blizzards deposit coats");
  assert.ok(coats.every((m) => m.data.surface === "snow"));
  // Calm weather never bursts: RAIN onsets chip nothing.
  const cLed = recordingLedger();
  const cDriver = createWeatherCoatDriver({ ledger: cLed });
  const c1 = cDriver.step({ seed: SEED, themeId: "CYBER", weather: "RAIN", focus: FOCUS, arch: CYBER });
  assert.equal(c1.damaged, 0, "calm weather never chips structures");
});

test("flood plans rate WATER-band (low) cells above dry cells", () => {
  const strata = { water: -0.2, base: 0, terrace: 0.3, waterPct: 100, terracePct: 0 };
  const dry = { water: -0.2, base: 0, terrace: 0.3, waterPct: 0, terracePct: 0 };
  const maxDepth = (s) => {
    const led = recordingLedger();
    const driver = createWeatherCoatDriver({ ledger: led });
    run(driver, "RAIN", 15, { strata: s });
    let max = 0;
    for (const m of coatsOf(led)) max = Math.max(max, m.data.depth);
    return max;
  };
  const flooded = maxDepth(strata); // all cells read WATER band
  const arid = maxDepth(dry);       // all cells read BASE band
  assert.ok(flooded > arid, `flooded low cells grow faster (${flooded} vs ${arid})`);
  assert.ok(flooded <= 1 && arid <= 1, "depth stays bounded");
});

test("theme gating: unsupported weather resolves through the theme roster", () => {
  // VOLCANO has no SNOW support — its hint (EMBERFALL) carries no coat plan,
  // so a snow request on the volcano world deposits nothing.
  const vLed = recordingLedger();
  const vDriver = createWeatherCoatDriver({ ledger: vLed });
  const vResults = run(vDriver, "SNOW", 50, { themeId: "VOLCANO" });
  assert.equal(vResults[0].weather, "EMBERFALL", "SNOW resolves to the VOLCANO hint");
  assert.equal(coatsOf(vLed).length, 0, "unsupported weather never coats");

  // GARDEN gates HURRICANE off to its RAIN hint — water coats, but the
  // hurricane's structural damage never fires.
  const gLed = recordingLedger();
  const gDriver = createWeatherCoatDriver({ ledger: gLed });
  const gResults = run(gDriver, "HURRICANE", 120, { themeId: "GARDEN" });
  assert.equal(gResults[0].weather, "RAIN", "HURRICANE resolves to the GARDEN hint");
  assert.ok(coatsOf(gLed).every((m) => m.data.surface === "water"));
  assert.ok(gResults.every((r) => r.damaged === 0), "resolved-away storm never damages");

  // GARDEN supports SNOW outright — snow accumulates on the garden world.
  const sLed = recordingLedger();
  const sDriver = createWeatherCoatDriver({ ledger: sLed });
  run(sDriver, "SNOW", 50, { themeId: "GARDEN" });
  assert.ok(coatsOf(sLed).length > 0);
  assert.ok(coatsOf(sLed).every((m) => m.data.surface === "snow"));
});

test("fail-soft: a missing ledger degrades to a no-op", () => {
  const driver = createWeatherCoatDriver({});
  const r = driver.step({ seed: SEED, themeId: "CYBER", weather: "RAIN", focus: FOCUS });
  assert.deepEqual(
    { appended: r.appended, cleared: r.cleared, damaged: r.damaged },
    { appended: 0, cleared: 0, damaged: 0 });
  assert.doesNotThrow(() => driver.step(undefined));
});
