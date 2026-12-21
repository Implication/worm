// Theme cartridge contract — build-time validator (worm#151).
//
// A "cartridge" is everything a theme id owns across the world registries:
// its data.js entry (palette/atmosphere/chrome/fruits/audio plus optional
// weather, shape and capability fields) and its decor builder in
// decor/index.js. This module validates those boundaries WITHOUT running
// the app: pure functions over an explicit registry snapshot. It is
// imported only by ui/test/theme-cartridge.test.mjs — never from the app
// entry — so the shipped bundle carries none of this code.
//
// No schema library on purpose: the contract is small and stable (7 themes,
// 17 weathers), hand-rolled checks report exact theme+field issue paths
// without translating a schema library's error format, and a zero-dependency
// pure module is the strongest guarantee that runtime validation overhead
// stays at zero. When a renderer change introduces a new cartridge or
// weather-override field, add it to the field tables below in the same PR.

/**
 * @typedef {object} CartridgeIssue
 * @property {string} theme offending theme id, dream id or orphan registry key ("*" for global checks)
 * @property {string} path  dotted field locator inside the cartridge or registry (e.g. "audio.synth")
 * @property {string} message what is wrong and why it matters
 */

/**
 * The theme cartridge contract. Required fields are checked on every theme;
 * optional capabilities validate only when present — a theme may omit them
 * and ride the documented default in THEME_CARTRIDGE_DEFAULTS.
 *
 * @typedef {object} ThemeCartridge
 * @property {{bg:string,grid:string,head:string,body:string,food:string,rock:string,border:string}} palette
 * @property {{fog:number,sun:string,sunI:number,amb:string,ambI:number,fill:string,fillI:number,motes?:string,fogColor?:string}} atmosphere
 * @property {{bg:string,panel:string,inset:string,border:string,text:string,dim:string,strong:string,accent:string,accent2:string,onAccent:string,overlay:string}} chrome
 * @property {string[]} fruits fruit shape ids, each present in FRUIT_SHAPES
 * @property {{synth:string,scale:number[],base:string,fx:{rev:number,del:number},death:string}} audio
 * @property {string} [weatherHint] fallback front when the requested one is unsupported
 * @property {string[]} [weatherSupport] allowed fronts (omitted = every WEATHER_REGISTRY id)
 * @property {Record<string, object>} [weatherOverrides] per-front lighting/fog overrides
 * @property {"blocky"|"smooth"} [wormStyle] worm body style (default "blocky")
 * @property {boolean} [buildingCutaway] default true
 */

/**
 * A registry snapshot handed to the validators. Tests build it from the real
 * modules; invalid-fixture tests build tiny synthetic ones.
 *
 * @typedef {object} CartridgeWorld
 * @property {Record<string, ThemeCartridge>} themes THEME_REGISTRY
 * @property {Record<string, object>} weathers WEATHER_REGISTRY
 * @property {Record<string, any[]>} fruits FRUIT_SHAPES (part arrays: [sx, sy, sz, offX, offY, offZ, role])
 * @property {Record<string, object>} synths SYNTH_PROFILES
 * @property {Record<string, {build: function}>} builders decor BUILDERS (themeId -> {build})
 * @property {Record<string, object>} [sandboxSkins] SANDBOX_SKINS (may include DEFAULT)
 * @property {Record<string, object>} [meteorStyles] METEOR_STYLES (may include DEFAULT)
 * @property {Record<string, any>} [dreams] DREAM_REGISTRY (loose: entries are field-checked below)
 * @property {[RegExp, string, string][]} [cues] WORLD_CUES
 * @property {string[]} [speeds] SPEEDS
 * @property {string[]} [walls] WALLS
 * @property {string[]} [obstacles] OBSTACLES
 * @property {string[]} [foods] FOODS
 */

/** Stable theme ids are SCREAMING_SNAKE_CASE — they key every registry. */
export const THEME_ID_RE = /^[A-Z][A-Z0-9_]*$/;
/** Musical note roots the audio rig accepts ("C3", "G#4", "Bb2"). */
const NOTE_RE = /^[A-G](?:#|b)?\d{1,2}$/;
/** CSS hex colors (3- or 6-digit); chrome/rgba values are checked as strings only. */
const COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** Required keys of a theme palette (renderer + MOODS/dream moods share them). */
export const PALETTE_KEYS = ["bg", "grid", "head", "body", "food", "rock", "border"];
/** Required atmosphere keys; `motes` and `fogColor` are optional extras. */
const ATMOSPHERE_KEYS = ["fog", "sun", "sunI", "amb", "ambI", "fill", "fillI"];
const ATMOSPHERE_OPTIONAL = { motes: "string", fogColor: "color" };
/** The 11 chrome keys applyChrome() writes to :root — exactly these. */
const CHROME_KEYS = ["bg", "panel", "inset", "border", "text", "dim", "strong", "accent", "accent2", "onAccent", "overlay"];
/** Top-level cartridge fields; anything else is dead data (likely a typo). */
const CARTRIDGE_KEYS = ["palette", "atmosphere", "chrome", "fruits", "audio", "weatherHint", "weatherSupport", "weatherOverrides", "wormStyle", "buildingCutaway"];
export const WORM_STYLES = ["blocky", "smooth"];
/** Death-phrase vocabulary of audio.js (unknown values fall back to the CYBER sigh). */
export const DEATH_SOUNDS = ["glitch", "pluckDown", "rumble", "bellDown", "warmDown", "sub"];
/** Voxel fruit part roles (part[6]); parts are [sx, sy, sz, offX, offY, offZ, role]. */
export const FRUIT_ROLES = ["food", "lite", "stem", "leaf", "gold", "chrome"];

/**
 * Known weather-override fields and their value shape. An override key
 * outside this table is dead data — the renderer merges it into the weather
 * object but never reads it — so it is flagged as a probable typo.
 */
const OVERRIDE_FIELDS = {
  // color strings
  fogColor: "color", lightTint: "color", fillTint: "color", rainColor: "color",
  capColor: "color", capEmissive: "color", petalColor: "color", petalHiColor: "color",
  // 0..1 blends / intensities
  colorBlend: "unit", lightBlend: "unit", fillBlend: "unit", vignette: "unit",
  capEmissiveI: "unit", rain: "unit", snowCover: "unit",
  // positive multipliers
  lightMul: "positive", fogMul: "positive",
  // non-negative scalars
  wind: "nonneg", gust: "nonneg", speed: "nonneg",
  // booleans
  decorFog: "bool", strikes: "bool", brokenCity: "bool", auroraLight: "bool", dark: "bool",
  // free string / color list
  sheenKey: "string",
  petalPalette: "colorList", fireflyPalette: "colorList",
};

/** Cue attribute -> registry the value must resolve in (built per world). */
function cueVocabularies(world) {
  return {
    speed: world.speeds || [],
    theme: Object.keys(world.themes || {}),
    walls: world.walls || [],
    obstacles: world.obstacles || [],
    food: world.foods || [],
    weather: Object.keys(world.weathers || {}),
  };
}

/**
 * Documented defaults for optional cartridge capabilities. A theme that
 * omits these is an intentionally lightweight world, not an error:
 * buildThemeDecor() no-ops without a builder, resolveThemeWeather() falls
 * back hint -> weatherSupport[0] -> CLEAR, sandboxSkin()/meteorStyle() fall
 * back to their DEFAULT entries, and rigs are wired per-theme in renderer.js
 * (self-gating) so no cartridge field declares them.
 */
export const THEME_CARTRIDGE_DEFAULTS = Object.freeze({
  builder: "optional — a theme without a decor builder renders as a lightweight grid world",
  rig: "optional — rigs are created per-theme in renderer.js and self-gate; not a cartridge field",
  anchors: "optional — anchor pools are passed through the builder ctx; builders must tolerate absent/empty pools",
  weatherSupport: "omitted = every WEATHER_REGISTRY front is allowed",
  weatherHint: "omitted = no themed fallback front (resolveThemeWeather ends at CLEAR)",
  weatherOverrides: "omitted = weathers render with their base WEATHER_REGISTRY values",
  wormStyle: "omitted = 'blocky' (wormStyleOf)",
  buildingCutaway: "omitted = true (defaultCutawayOf)",
  sandboxSkin: "omitted = SANDBOX_SKINS.DEFAULT (sandboxSkin)",
  meteorStyle: "omitted = METEOR_STYLES.DEFAULT (meteorStyle)",
});

function isColor(value) {
  return typeof value === "string" && COLOR_RE.test(value);
}
function isNote(value) {
  return typeof value === "string" && NOTE_RE.test(value);
}

/**
 * Validate one theme cartridge against a world snapshot.
 * @param {string} themeId
 * @param {ThemeCartridge} cartridge
 * @param {CartridgeWorld} world
 * @returns {CartridgeIssue[]} empty when the cartridge is valid
 */
export function validateThemeCartridge(themeId, cartridge, world) {
  /** @type {CartridgeIssue[]} */
  const issues = [];
  const push = (path, message) => issues.push({ theme: themeId, path, message });

  if (!THEME_ID_RE.test(themeId)) push("(id)", `unstable theme id "${themeId}" — expected SCREAMING_SNAKE_CASE`);
  if (!cartridge || typeof cartridge !== "object" || Array.isArray(cartridge)) {
    push("", "cartridge must be a plain object");
    return issues;
  }
  for (const key of Object.keys(cartridge)) {
    if (!CARTRIDGE_KEYS.includes(key)) push(key, `unknown cartridge field "${key}" — dead data or a typo`);
  }

  // ---- palette: 7 consumed keys, hex colors -----------------------------
  const pal = cartridge.palette;
  if (!pal || typeof pal !== "object") {
    push("palette", "palette is required (renderer reads bg/grid/head/body/food/rock/border)");
  } else {
    for (const key of PALETTE_KEYS) {
      if (!isColor(pal[key])) push(`palette.${key}`, `palette.${key} must be a hex color string, got ${JSON.stringify(pal[key])}`);
    }
    for (const key of Object.keys(pal)) {
      if (!PALETTE_KEYS.includes(key)) push(`palette.${key}`, `unknown palette key "${key}" — the renderer never reads it`);
    }
  }

  // ---- atmosphere: light rig values -------------------------------------
  const atm = cartridge.atmosphere;
  if (!atm || typeof atm !== "object") {
    push("atmosphere", "atmosphere is required (fog/sun/sunI/amb/ambI/fill/fillI)");
  } else {
    if (!(typeof atm.fog === "number" && Number.isFinite(atm.fog) && atm.fog >= 0)) push("atmosphere.fog", "atmosphere.fog must be a finite number >= 0");
    for (const key of ["sun", "amb", "fill"]) {
      if (!isColor(atm[key])) push(`atmosphere.${key}`, `atmosphere.${key} must be a hex color string, got ${JSON.stringify(atm[key])}`);
    }
    for (const key of ["sunI", "ambI", "fillI"]) {
      if (!(typeof atm[key] === "number" && Number.isFinite(atm[key]) && atm[key] >= 0)) push(`atmosphere.${key}`, `atmosphere.${key} must be a finite number >= 0`);
    }
    for (const [key, kind] of Object.entries(ATMOSPHERE_OPTIONAL)) {
      if (atm[key] === undefined) continue;
      if (kind === "color" && !isColor(atm[key])) push(`atmosphere.${key}`, `atmosphere.${key} must be a hex color string`);
      if (kind === "string" && typeof atm[key] !== "string") push(`atmosphere.${key}`, `atmosphere.${key} must be a string`);
    }
    for (const key of Object.keys(atm)) {
      if (!ATMOSPHERE_KEYS.includes(key) && !(key in ATMOSPHERE_OPTIONAL)) push(`atmosphere.${key}`, `unknown atmosphere key "${key}" — the renderer never reads it`);
    }
  }

  // ---- chrome: the 11 :root CSS keys, non-empty strings ------------------
  const chrome = cartridge.chrome;
  if (!chrome || typeof chrome !== "object") {
    push("chrome", "chrome is required (applyChrome writes 11 :root CSS keys)");
  } else {
    for (const key of CHROME_KEYS) {
      if (typeof chrome[key] !== "string" || !chrome[key]) push(`chrome.${key}`, `chrome.${key} must be a non-empty CSS color string`);
    }
    for (const key of Object.keys(chrome)) {
      if (!CHROME_KEYS.includes(key)) push(`chrome.${key}`, `unknown chrome key "${key}" — applyChrome never writes it`);
    }
  }

  // ---- fruits: shape ids + voxel part contract ---------------------------
  const fruits = cartridge.fruits;
  if (!Array.isArray(fruits) || fruits.length === 0) {
    push("fruits", "fruits is required: a non-empty array of FRUIT_SHAPES ids");
  } else {
    fruits.forEach((fruitId, i) => {
      const shape = world.fruits && world.fruits[fruitId];
      if (!shape) { push(`fruits[${i}]`, `fruit "${fruitId}" is not in FRUIT_SHAPES`); return; }
      if (!Array.isArray(shape) || shape.length === 0) { push(`fruits[${i}]`, `FRUIT_SHAPES["${fruitId}"] must be a non-empty parts array`); return; }
      shape.forEach((part, j) => {
        if (!Array.isArray(part) || part.length !== 7) { push(`fruits[${i}][${j}]`, "fruit part must be [sx, sy, sz, offX, offY, offZ, role]"); return; }
        for (let k = 0; k < 6; k++) {
          if (!Number.isFinite(part[k])) push(`fruits[${i}][${j}][${k}]`, "fruit part dimensions must be finite numbers");
        }
        if (!FRUIT_ROLES.includes(part[6])) push(`fruits[${i}][${j}].role`, `unknown fruit role "${part[6]}"`);
      });
    });
  }

  // ---- audio: synth profile, scale, root note, fx, death phrase ----------
  checkAudio(cartridge.audio, world, (path, message) => push(path, message));

  // ---- optional weather capabilities --------------------------------------
  const weathers = world.weathers || {};
  if (cartridge.weatherHint !== undefined) {
    if (!weathers[cartridge.weatherHint]) push("weatherHint", `weatherHint "${cartridge.weatherHint}" is not in WEATHER_REGISTRY`);
  }
  if (cartridge.weatherSupport !== undefined) {
    const support = cartridge.weatherSupport;
    if (!Array.isArray(support) || support.length === 0) {
      push("weatherSupport", "weatherSupport must be a non-empty array of WEATHER_REGISTRY ids when present");
    } else {
      const seen = new Set();
      support.forEach((weatherId, i) => {
        if (!weathers[weatherId]) push(`weatherSupport[${i}]`, `weather "${weatherId}" is not in WEATHER_REGISTRY`);
        if (seen.has(weatherId)) push(`weatherSupport[${i}]`, `duplicate weather "${weatherId}" in weatherSupport`);
        seen.add(weatherId);
      });
    }
  }
  if (cartridge.weatherOverrides !== undefined) {
    const overrides = cartridge.weatherOverrides;
    if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) {
      push("weatherOverrides", "weatherOverrides must be an object keyed by WEATHER_REGISTRY ids");
    } else {
      for (const [weatherId, override] of Object.entries(overrides)) {
        if (!weathers[weatherId]) { push(`weatherOverrides.${weatherId}`, `override for "${weatherId}" which is not in WEATHER_REGISTRY`); continue; }
        if (Array.isArray(cartridge.weatherSupport) && !cartridge.weatherSupport.includes(weatherId)) {
          push(`weatherOverrides.${weatherId}`, `override for "${weatherId}" which weatherSupport does not allow (dead data)`);
        }
        checkOverride(weatherId, override, (path, message) => push(path, message));
      }
    }
  }

  // ---- optional shape capabilities ----------------------------------------
  if (cartridge.wormStyle !== undefined && !WORM_STYLES.includes(cartridge.wormStyle)) {
    push("wormStyle", `wormStyle "${cartridge.wormStyle}" is not one of ${WORM_STYLES.join(", ")}`);
  }
  if (cartridge.buildingCutaway !== undefined && typeof cartridge.buildingCutaway !== "boolean") {
    push("buildingCutaway", "buildingCutaway must be a boolean when present (default true)");
  }
  return issues;
}

/** Shared theme/dream audio-block validation. */
function checkAudio(audio, world, push) {
  if (!audio || typeof audio !== "object") {
    push("audio", "audio is required (synth/scale/base/fx/death)");
    return;
  }
  const synths = world.synths || {};
  if (!synths[audio.synth]) push("audio.synth", `synth profile "${audio.synth}" is not in SYNTH_PROFILES`);
  const scale = audio.scale;
  if (!Array.isArray(scale) || scale.length === 0) {
    push("audio.scale", "audio.scale must be a non-empty array of semitone offsets");
  } else {
    scale.forEach((step, i) => {
      if (!(Number.isInteger(step) && step >= 0 && step <= 12)) push(`audio.scale[${i}]`, `scale step ${step} must be an integer 0..12`);
    });
  }
  if (!isNote(audio.base)) push("audio.base", `audio.base "${audio.base}" must be a note like "C3" or "G#4"`);
  const fx = audio.fx;
  if (!fx || typeof fx !== "object") {
    push("audio.fx", "audio.fx must be an object with rev/del (0..1)");
  } else {
    for (const key of ["rev", "del"]) {
      if (!(typeof fx[key] === "number" && Number.isFinite(fx[key]) && fx[key] >= 0 && fx[key] <= 1)) push(`audio.fx.${key}`, `audio.fx.${key} must be a number 0..1`);
    }
  }
  if (!DEATH_SOUNDS.includes(audio.death)) push("audio.death", `death phrase "${audio.death}" is not one of ${DEATH_SOUNDS.join(", ")}`);
}

/** One weather-override block: known fields typed, unknown fields flagged. */
function checkOverride(weatherId, override, push) {
  if (!override || typeof override !== "object" || Array.isArray(override)) {
    push(`weatherOverrides.${weatherId}`, "override must be an object");
    return;
  }
  for (const [key, value] of Object.entries(override)) {
    const kind = OVERRIDE_FIELDS[key];
    if (!kind) { push(`weatherOverrides.${weatherId}.${key}`, `unknown override field "${key}" — dead data or a typo`); continue; }
    if (kind === "color" && !isColor(value)) push(`weatherOverrides.${weatherId}.${key}`, "override color must be a hex string");
    else if (kind === "unit" && !(typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1)) push(`weatherOverrides.${weatherId}.${key}`, "override must be a number 0..1");
    else if (kind === "positive" && !(typeof value === "number" && Number.isFinite(value) && value > 0)) push(`weatherOverrides.${weatherId}.${key}`, "override must be a number > 0");
    else if (kind === "nonneg" && !(typeof value === "number" && Number.isFinite(value) && value >= 0)) push(`weatherOverrides.${weatherId}.${key}`, "override must be a number >= 0");
    else if (kind === "bool" && typeof value !== "boolean") push(`weatherOverrides.${weatherId}.${key}`, "override must be a boolean");
    else if (kind === "string" && typeof value !== "string") push(`weatherOverrides.${weatherId}.${key}`, "override must be a string");
    else if (kind === "colorList" && (!Array.isArray(value) || value.length === 0 || !value.every(isColor))) push(`weatherOverrides.${weatherId}.${key}`, "override must be a non-empty array of hex colors");
  }
}

/**
 * Validate every theme id and the cross-registry wiring (builder/skin/
 * meteor-style ownership, dream entries, world-cue targets).
 * @param {CartridgeWorld} world
 * @returns {{ checked: {themes: string[], builders: string[], weathers: string[], synths: string[], fruits: string[], dreams: string[]}, issues: CartridgeIssue[] }}
 */
export function validateWorld(world) {
  /** @type {CartridgeIssue[]} */
  const issues = [];
  const themes = world.themes || {};
  const themeIds = Object.keys(themes);
  for (const id of themeIds) issues.push(...validateThemeCartridge(id, themes[id], world));

  // ---- decor builders: owned themes, callable shape -----------------------
  const builders = world.builders || {};
  const builderIds = Object.keys(builders);
  for (const id of builderIds) {
    const entry = builders[id];
    if (!themes[id]) {
      issues.push({ theme: id, path: "builder", message: `decor builder for unknown theme "${id}" — dead code` });
    } else if (!entry || typeof entry !== "object" || typeof entry.build !== "function") {
      issues.push({ theme: id, path: "builder.build", message: "decor builder must be an object with a build(ctx) function" });
    }
  }

  // ---- skins / meteor styles: no orphans beyond the DEFAULT entry ---------
  for (const id of Object.keys(world.sandboxSkins || {})) {
    if (!themes[id] && id !== "DEFAULT") issues.push({ theme: id, path: "sandboxSkin", message: `sandbox skin for unknown theme "${id}"` });
  }
  for (const id of Object.keys(world.meteorStyles || {})) {
    if (!themes[id] && id !== "DEFAULT") issues.push({ theme: id, path: "meteorStyle", message: `meteor style for unknown theme "${id}"` });
  }

  // ---- dreams: id parity, weather target, mood + audio blocks -------------
  const dreams = world.dreams || {};
  const dreamIds = Object.keys(dreams);
  for (const id of dreamIds) {
    const dream = dreams[id];
    const push = (path, message) => issues.push({ theme: id, path, message });
    if (!dream || typeof dream !== "object") { push("", "dream entry must be an object"); continue; }
    if (dream.id !== id) push("id", `dream id "${dream.id}" does not match registry key "${id}"`);
    if (!(world.weathers || {})[dream.weather]) push("weather", `dream weather "${dream.weather}" is not in WEATHER_REGISTRY`);
    if (!(typeof dream.durationMs === "number" && Number.isFinite(dream.durationMs) && dream.durationMs > 0)) push("durationMs", "durationMs must be a positive finite number");
    for (const key of ["label", "blurb"]) {
      if (typeof dream[key] !== "string" || !dream[key]) push(key, `${key} must be a non-empty string`);
    }
    const mood = dream.mood;
    if (!mood || typeof mood !== "object") {
      push("mood", "mood is required (palette + atmosphere blend target)");
    } else {
      const pal = mood.palette;
      if (!pal || typeof pal !== "object") push("mood.palette", "mood.palette is required");
      else for (const key of PALETTE_KEYS) {
        if (!isColor(pal[key])) push(`mood.palette.${key}`, `mood palette.${key} must be a hex color string`);
      }
      const atm = mood.atmosphere;
      if (!atm || typeof atm !== "object") push("mood.atmosphere", "mood.atmosphere is required");
      else {
        for (const key of ["sun", "amb", "fill"]) {
          if (!isColor(atm[key])) push(`mood.atmosphere.${key}`, `mood atmosphere.${key} must be a hex color string`);
        }
        for (const key of ["sunI", "ambI", "fillI"]) {
          if (!(typeof atm[key] === "number" && Number.isFinite(atm[key]) && atm[key] >= 0)) push(`mood.atmosphere.${key}`, `mood atmosphere.${key} must be a finite number >= 0`);
        }
      }
    }
    checkAudio(dream.audio, world, push);
    if (dream.fruit !== undefined) {
      if (!dream.fruit || typeof dream.fruit !== "object") push("fruit", "dream.fruit must be an object of numeric multipliers when present");
      else for (const [key, value] of Object.entries(dream.fruit)) {
        if (!(typeof value === "number" && Number.isFinite(value))) push(`fruit.${key}`, `dream fruit multiplier "${key}" must be a finite number`);
      }
    }
  }

  // ---- world cues: every target resolves in its vocabulary ----------------
  const vocabs = cueVocabularies(world);
  (world.cues || []).forEach(([pattern, attr, value], i) => {
    if (!(pattern instanceof RegExp)) issues.push({ theme: "*", path: `cues[${i}]`, message: "cue pattern must be a RegExp" });
    const vocab = vocabs[attr];
    if (!vocab) issues.push({ theme: "*", path: `cues[${i}].attr`, message: `unknown cue attribute "${attr}"` });
    else if (!vocab.includes(value)) issues.push({ theme: "*", path: `cues[${i}].${attr}`, message: `cue target "${value}" is not in the ${attr} vocabulary` });
  });

  return {
    checked: {
      themes: themeIds,
      builders: builderIds,
      weathers: Object.keys(world.weathers || {}),
      synths: Object.keys(world.synths || {}),
      fruits: Object.keys(world.fruits || {}),
      dreams: dreamIds,
    },
    issues,
  };
}

/** Human-readable one-line-per-issue rendering for test/CLI output. */
export function formatIssues(issues) {
  return issues.map((issue) => `${issue.theme}: ${issue.path} — ${issue.message}`);
}
