// Theme cartridge contract tests (worm#151). The validator under test is a
// pure, test-only module: these tests are its only importer (asserted below),
// so the shipped runtime bundle carries zero validation code.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  SPEEDS, WALLS, OBSTACLES, FOODS, THEME_REGISTRY, FRUIT_SHAPES, WEATHER_REGISTRY,
  ALL_THEMES, SANDBOX_SKINS, DREAM_REGISTRY, WORLD_CUES, METEOR_STYLES,
  isWeatherSupported, resolveThemeWeather, effectiveWeather,
} from "../src/data.js";
import { SYNTH_PROFILES } from "../src/audio-profiles.js";
import { THEME_DECOR_BUILDERS, buildThemeDecor } from "../src/decor/index.js";
import {
  validateThemeCartridge, validateWorld, formatIssues,
  THEME_CARTRIDGE_DEFAULTS, PALETTE_KEYS, WORM_STYLES, DEATH_SOUNDS, FRUIT_ROLES,
} from "../src/theme-cartridge.js";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SRC_DIR = join(HERE, "..", "src");
const TEST_DIR = HERE;

/** Registry snapshot wired from the real modules — what CI validates. */
function liveWorld() {
  return {
    themes: THEME_REGISTRY,
    weathers: WEATHER_REGISTRY,
    fruits: FRUIT_SHAPES,
    synths: SYNTH_PROFILES,
    builders: THEME_DECOR_BUILDERS,
    sandboxSkins: SANDBOX_SKINS,
    meteorStyles: METEOR_STYLES,
    dreams: DREAM_REGISTRY,
    cues: WORLD_CUES,
    speeds: SPEEDS,
    walls: WALLS,
    obstacles: OBSTACLES,
    foods: FOODS,
  };
}

// ---- minimal valid fixture + tiny synthetic world --------------------------

/** The smallest cartridge that satisfies the contract: required fields only. */
function minimalCartridge() {
  return {
    palette: { bg: "#101010", grid: "#202020", head: "#303030", body: "#404040", food: "#505050", rock: "#606060", border: "#707070" },
    atmosphere: { fog: 0.01, sun: "#ffffff", sunI: 1.0, amb: "#223344", ambI: 0.5, fill: "#556677", fillI: 0.3 },
    chrome: { bg: "#101010", panel: "#202020", inset: "#181818", border: "#282828", text: "#f0f0f0", dim: "#909090", strong: "#ffffff", accent: "#33aaff", accent2: "#ff6688", onAccent: "#000000", overlay: "#000000" },
    fruits: ["testFruit"],
    audio: { synth: "testSynth", scale: [0, 2, 4, 7, 9], base: "C3", fx: { rev: 0.2, del: 0.1 }, death: "sub" },
  };
}

function fixtureWorld() {
  return {
    themes: { TESTBED: minimalCartridge() },
    weathers: { CLEAR: { rain: 0, fogMul: 1.0 }, RAIN: { rain: 0.5, fogMul: 1.4 } },
    fruits: { testFruit: [[0.5, 0.5, 0.5, 0, 0.3, 0, "food"]] },
    synths: { testSynth: { class: "Synth" } },
    builders: { TESTBED: { build() {} } },
    sandboxSkins: { DEFAULT: {} },
    meteorStyles: { DEFAULT: {} },
    dreams: {},
    cues: [],
    speeds: ["SLOW"],
    walls: ["SOLID"],
    obstacles: ["CLEAR"],
    foods: ["SINGLE"],
  };
}

/** Assert exactly one issue, at the exact theme+field the case targets. */
function assertSingleIssue(issues, theme, path) {
  assert.equal(issues.length, 1, `expected exactly one issue, got: ${formatIssues(issues).join(" | ")}`);
  assert.equal(issues[0].theme, theme);
  assert.equal(issues[0].path, path);
  assert.ok(issues[0].message.length > 0, "issue must carry an explanation");
}

// ---- 1. the real registry sweep --------------------------------------------

test("every active theme cartridge passes validation", () => {
  const { checked, issues } = validateWorld(liveWorld());
  assert.deepEqual(issues, [], `live registry issues:\n${formatIssues(issues).join("\n")}`);
  // The validator ran across every existing theme id — no silent skips.
  assert.deepEqual([...checked.themes].sort(), [...ALL_THEMES].sort());
  assert.equal(checked.themes.length, 7);
  // Inventory: all 17 weathers, 11 synth profiles and 4 dreams were covered.
  assert.equal(checked.weathers.length, Object.keys(WEATHER_REGISTRY).length);
  assert.equal(checked.synths.length, Object.keys(SYNTH_PROFILES).length);
  assert.equal(checked.dreams.length, Object.keys(DREAM_REGISTRY).length);
});

test("inventory: every active theme currently owns a decor builder", () => {
  // Contract fact: builders are OPTIONAL (lightweight worlds are valid).
  // This pins the current inventory so a theme silently losing its builder
  // shows up as a test failure, not a bare-grid surprise.
  for (const id of ALL_THEMES) {
    assert.equal(typeof THEME_DECOR_BUILDERS[id]?.build, "function", `${id} lost its decor builder`);
  }
});

test("fallback weather chain resolves for every theme x weather pair", () => {
  for (const themeId of ALL_THEMES) {
    for (const weatherId of Object.keys(WEATHER_REGISTRY)) {
      const resolved = resolveThemeWeather(themeId, weatherId);
      assert.ok(WEATHER_REGISTRY[resolved], `${themeId} x ${weatherId} resolved to unknown "${resolved}"`);
      assert.ok(isWeatherSupported(themeId, resolved), `${themeId} resolved to unsupported "${resolved}"`);
      const w = effectiveWeather(themeId, weatherId);
      assert.ok(w && typeof w === "object", `${themeId} x ${weatherId} produced no weather object`);
      // The merge keeps every base field of the resolved weather.
      for (const key of Object.keys(WEATHER_REGISTRY[resolved])) {
        assert.ok(key in w, `${themeId} x ${weatherId}: effective weather lost base field "${key}"`);
      }
    }
  }
});

test("rostered themes fall back to their weatherHint for unsupported fronts", () => {
  let rosters = 0;
  for (const themeId of ALL_THEMES) {
    const t = THEME_REGISTRY[themeId];
    if (!Array.isArray(t.weatherSupport) || !t.weatherHint) continue;
    rosters++;
    assert.ok(t.weatherSupport.includes(t.weatherHint), `${themeId}: weatherHint not in its own roster`);
    // LAVARAIN is in no roster except VOLCANO's; pick any unsupported front.
    const unsupported = Object.keys(WEATHER_REGISTRY).find((w) => !t.weatherSupport.includes(w));
    if (unsupported) assert.equal(resolveThemeWeather(themeId, unsupported), t.weatherHint);
  }
  assert.ok(rosters >= 5, `expected at least 5 rostered themes, found ${rosters}`);
});

// ---- 2. minimal valid fixture + supported omissions -------------------------

test("minimal valid fixture passes with zero issues", () => {
  assert.deepEqual(validateThemeCartridge("TESTBED", minimalCartridge(), fixtureWorld()), []);
  assert.deepEqual(validateWorld(fixtureWorld()).issues, []);
});

test("supported omissions pass: lightweight worlds keep documented defaults", () => {
  // No builder at all — buildThemeDecor no-ops, the world stays a clean grid.
  const lightweight = fixtureWorld();
  lightweight.builders = {};
  assert.deepEqual(validateWorld(lightweight).issues, []);
  assert.doesNotThrow(() => buildThemeDecor("NO_SUCH_THEME", {}), "runtime must accept a builder-less world");

  // No weather roster/hint/overrides — every front allowed, base values ride.
  const plain = minimalCartridge();
  assert.deepEqual(validateThemeCartridge("TESTBED", plain, fixtureWorld()), []);

  // No wormStyle/buildingCutaway — blocky + cutaway defaults apply.
  assert.equal(typeof THEME_CARTRIDGE_DEFAULTS.wormStyle, "string");
  assert.equal(typeof THEME_CARTRIDGE_DEFAULTS.buildingCutaway, "string");
});

test("documented defaults cover every optional capability", () => {
  for (const key of ["builder", "rig", "anchors", "weatherSupport", "weatherHint", "weatherOverrides", "wormStyle", "buildingCutaway", "sandboxSkin", "meteorStyle"]) {
    assert.ok(typeof THEME_CARTRIDGE_DEFAULTS[key] === "string" && THEME_CARTRIDGE_DEFAULTS[key].length > 0, `missing default doc: ${key}`);
  }
});

// ---- 3. targeted invalid fixtures: exact theme + field ----------------------

const INVALID_CASES = [
  ["missing palette", (c) => { delete c.palette; }, "palette"],
  ["palette missing a consumed key", (c) => { delete c.palette.border; }, "palette.border"],
  ["palette value not a hex color", (c) => { c.palette.bg = "red"; }, "palette.bg"],
  ["unknown palette key", (c) => { c.palette.glow = "#ffffff"; }, "palette.glow"],
  ["missing atmosphere", (c) => { delete c.atmosphere; }, "atmosphere"],
  ["negative fog density", (c) => { c.atmosphere.fog = -0.01; }, "atmosphere.fog"],
  ["chrome missing a :root key", (c) => { delete c.chrome.overlay; }, "chrome.overlay"],
  ["unknown chrome key", (c) => { c.chrome.shadow = "#000000"; }, "chrome.shadow"],
  ["fruit id not in FRUIT_SHAPES", (c) => { c.fruits = ["notAfruit"]; }, "fruits[0]"],
  ["fruit part with unknown role", null, "fruits[0][0].role", (w) => { w.fruits.testFruit = [[0.5, 0.5, 0.5, 0, 0.3, 0, "sparkle"]]; }],
  ["fruit part with non-finite dimension", null, "fruits[0][0][4]", (w) => { w.fruits.testFruit = [[0.5, 0.5, 0.5, 0, "x", 0, "food"]]; }],
  ["synth profile not in SYNTH_PROFILES", (c) => { c.audio.synth = "nopeSynth"; }, "audio.synth"],
  ["scale step out of 0..12", (c) => { c.audio.scale = [0, 13]; }, "audio.scale[1]"],
  ["base note not musical", (c) => { c.audio.base = "H3"; }, "audio.base"],
  ["fx value out of 0..1", (c) => { c.audio.fx.rev = 1.5; }, "audio.fx.rev"],
  ["death phrase outside the vocabulary", (c) => { c.audio.death = "scream"; }, "audio.death"],
  ["weatherHint not in WEATHER_REGISTRY", (c) => { c.weatherHint = "TSUNAMI"; }, "weatherHint"],
  ["weatherSupport entry not a weather", (c) => { c.weatherSupport = ["CLEAR", "TSUNAMI"]; }, "weatherSupport[1]"],
  ["duplicate weatherSupport entry", (c) => { c.weatherSupport = ["CLEAR", "CLEAR"]; }, "weatherSupport[1]"],
  ["override for a front the roster disallows", (c) => { c.weatherSupport = ["CLEAR"]; c.weatherOverrides = { RAIN: { fogMul: 1.1 } }; }, "weatherOverrides.RAIN"],
  ["unknown weather-override field", (c) => { c.weatherOverrides = { RAIN: { foggyMode: true } }; }, "weatherOverrides.RAIN.foggyMode"],
  ["weather-override value out of range", (c) => { c.weatherOverrides = { RAIN: { lightMul: -1 } }; }, "weatherOverrides.RAIN.lightMul"],
  ["weather-override color not hex", (c) => { c.weatherOverrides = { RAIN: { fogColor: "fog" } }; }, "weatherOverrides.RAIN.fogColor"],
  ["unknown wormStyle", (c) => { c.wormStyle = "glossy"; }, "wormStyle"],
  ["buildingCutaway not boolean", (c) => { c.buildingCutaway = "yes"; }, "buildingCutaway"],
  ["typo'd top-level cartridge field", (c) => { c.weatheHint = "RAIN"; }, "weatheHint"],
];

for (const [name, mutateCartridge, path, mutateWorld] of INVALID_CASES) {
  test(`invalid fixture: ${name} -> TESTBED:${path}`, () => {
    const world = fixtureWorld();
    const cartridge = minimalCartridge();
    if (mutateCartridge) mutateCartridge(cartridge, world);
    if (mutateWorld) mutateWorld(world, cartridge);
    const issues = validateThemeCartridge("TESTBED", cartridge, world);
    assertSingleIssue(issues, "TESTBED", path);
  });
}

test("invalid fixture: empty cartridge and unstable theme id", () => {
  assertSingleIssue(validateThemeCartridge("TESTBED", undefined, fixtureWorld()), "TESTBED", "");
  assertSingleIssue(validateThemeCartridge("halloween", minimalCartridge(), fixtureWorld()), "halloween", "(id)");
});

// ---- 4. cross-registry invalid fixtures -------------------------------------

const CROSS_CASES = [
  ["builder without a build function", (w) => { w.builders.TESTBED = { build: "nope" }; }, "TESTBED", "builder.build"],
  ["decor builder for an orphan theme", (w) => { w.builders.HALLOWEEN = { build() {} }; }, "HALLOWEEN", "builder"],
  ["sandbox skin for an orphan theme", (w) => { w.sandboxSkins.HALLOWEEN = {}; }, "HALLOWEEN", "sandboxSkin"],
  ["meteor style for an orphan theme", (w) => { w.meteorStyles.HALLOWEEN = {}; }, "HALLOWEEN", "meteorStyle"],
  ["dream pointing at an unknown weather", (w) => { w.dreams.TESTDREAM = validDream({ weather: "TSUNAMI" }); }, "TESTDREAM", "weather"],
  ["dream id not matching its registry key", (w) => { w.dreams.TESTDREAM = validDream({ id: "OTHER" }); }, "TESTDREAM", "id"],
  ["dream synth outside SYNTH_PROFILES", (w) => { const d = validDream(); d.audio.synth = "nope"; w.dreams.TESTDREAM = d; }, "TESTDREAM", "audio.synth"],
  ["world cue targeting an unknown theme", (w) => { w.cues = [[/spooky/i, "theme", "HALLOWEEN"]]; }, "*", "cues[0].theme"],
  ["world cue with an unknown attribute", (w) => { w.cues = [[/red/i, "colour", "RED"]]; }, "*", "cues[0].attr"],
];

function validDream(patch = {}) {
  return {
    id: "TESTDREAM", label: "Test Dream", blurb: "A fixture dream.",
    durationMs: 30000, weather: "RAIN",
    mood: {
      palette: { bg: "#000000", grid: "#111111", head: "#222222", body: "#333333", food: "#444444", rock: "#555555", border: "#666666" },
      atmosphere: { sun: "#ffffff", sunI: 1, amb: "#223344", ambI: 0.5, fill: "#556677", fillI: 0.3 },
    },
    audio: { synth: "testSynth", scale: [0, 3, 7], base: "A2", fx: { rev: 0.3, del: 0.2 }, death: "glitch" },
    ...patch,
  };
}

for (const [name, mutate, theme, path] of CROSS_CASES) {
  test(`invalid fixture: ${name} -> ${theme}:${path}`, () => {
    const world = fixtureWorld();
    mutate(world);
    const { issues } = validateWorld(world);
    // Exactly the targeted issue — no collateral damage, exact locator.
    assertSingleIssue(issues, theme, path);
  });
}

// ---- 5. no runtime validation overhead --------------------------------------

/** Files under dir ending in .js/.mjs, recursively. */
function sourceFiles(dir) {
  const out = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(js|mjs)$/.test(ent.name)) out.push(p);
  }
  return out;
}

const IMPORTS_VALIDATOR = /(?:\bfrom|\bimport)\s*\(?\s*["'][^"']*theme-cartridge/;

test("the validator is test-only: no src importer, nothing in the bundle", () => {
  // Static graph guarantee: nothing under ui/src can pull the validator into
  // the esbuild bundle (entry src/main.js), so runtime cost is zero by
  // construction — not by tree-shaking luck.
  const srcImporters = sourceFiles(SRC_DIR).filter((f) => IMPORTS_VALIDATOR.test(readFileSync(f, "utf8")));
  assert.deepEqual(srcImporters, [], `src files must not import the validator: ${srcImporters.join(", ")}`);

  // Only this test file imports it.
  const testImporters = sourceFiles(TEST_DIR).filter((f) => IMPORTS_VALIDATOR.test(readFileSync(f, "utf8")));
  assert.deepEqual(testImporters.map((f) => f.split("/").pop()), ["theme-cartridge.test.mjs"]);

  // Artifact guarantee (runs whenever the bundle exists — `npm run check`
  // builds before testing): the validator's distinctive strings are absent.
  const bundlePath = join(HERE, "..", "dist", "bundle.js");
  let bundle;
  try { bundle = readFileSync(bundlePath, "utf8"); } catch { bundle = null; }
  if (bundle) {
    for (const marker of ["unstable theme id", "THEME_CARTRIDGE_DEFAULTS", "theme-cartridge"]) {
      assert.ok(!bundle.includes(marker), `runtime bundle must not contain validator marker "${marker}"`);
    }
  }
});

// ---- 6. vocabulary sanity (contract tables stay in sync with the data) ------

test("contract vocabularies cover every value the live registries use", () => {
  const deaths = new Set([...Object.values(THEME_REGISTRY).map((t) => t.audio.death), ...Object.values(DREAM_REGISTRY).map((d) => d.audio.death)]);
  for (const death of deaths) assert.ok(DEATH_SOUNDS.includes(death), `theme/dream uses unknown death phrase "${death}"`);
  const styles = new Set(Object.values(THEME_REGISTRY).map((t) => t.wormStyle).filter(Boolean));
  for (const style of styles) assert.ok(WORM_STYLES.includes(style), `theme uses unknown wormStyle "${style}"`);
  const roles = new Set(Object.values(FRUIT_SHAPES).flat().map((part) => part[6]));
  for (const role of roles) assert.ok(FRUIT_ROLES.includes(role), `fruit shape uses unknown role "${role}"`);
  for (const key of PALETTE_KEYS) {
    for (const t of Object.values(THEME_REGISTRY)) assert.ok(t.palette[key], `theme missing palette.${key}`);
  }
});
