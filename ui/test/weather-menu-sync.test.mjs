// worm#201 contract: the weather menu must never drift from the active
// weather. A director WEATHER_FRONT transition updates BOTH game.env.weather
// AND the weather-menu selection (the wc-on button) — not just #pill-weather;
// a resolving front restores its baseline everywhere; a manual player pick is
// never clobbered by the front resolving; per-theme gating stays intact.
import test from "node:test";
import assert from "node:assert/strict";

// ---- Minimal DOM stubs with a STABLE element registry -----------------------
// (species-dreams-decouple.test.mjs hands out fresh stub elements per
// getElementById; this contract must read back what the sync wrote, so ids
// map to persistent elements. The weather row mirrors index.html +
// buildWorldControls: one .wc-btn per WEATHER_REGISTRY key.)
function makeClassList() {
  const set = new Set();
  return {
    add: (c) => set.add(c),
    remove: (c) => set.delete(c),
    contains: (c) => set.has(c),
    toggle: (c, on) => {
      const want = on === undefined ? !set.has(c) : !!on;
      if (want) set.add(c);
      else set.delete(c);
      return want;
    },
  };
}
function makeEl(id) {
  return {
    id,
    textContent: "", innerHTML: "", className: "", value: "",
    style: {}, dataset: {}, title: "", disabled: false,
    classList: makeClassList(),
    appendChild() {}, remove() {}, addEventListener() {}, removeEventListener() {},
    getContext: () => new Proxy({}, { get: (t, p) => (p === "canvas" ? {} : () => {}) }),
    width: 0, height: 0, clientWidth: 600,
    querySelector: () => null, querySelectorAll: () => [],
  };
}
const els = new Map();
const getEl = (id) => {
  if (!els.has(id)) els.set(id, makeEl(id));
  return els.get(id);
};

const weatherButtons = [];
const weatherRow = {
  dataset: { attr: "weather" },
  querySelectorAll: (sel) => (sel === ".wc-btn" ? weatherButtons : []),
};

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => { store.clear(); },
  key: (i) => Array.from(store.keys())[i] ?? null,
  get length() { return store.size; },
};
globalThis.document = {
  getElementById: getEl,
  createElement: (tag) => makeEl(tag),
  querySelector: (sel) => (sel === '.wc-row[data-attr="weather"]' ? weatherRow : null),
  querySelectorAll: () => [],
  addEventListener() {},
  body: makeEl("body"),
  head: makeEl("head"),
};
globalThis.window = globalThis;
globalThis.location = { search: "", href: "http://localhost/", protocol: "http:" };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};

const { WEATHER_REGISTRY, isWeatherSupported } = await import("../src/data.js");
for (const val of Object.keys(WEATHER_REGISTRY)) {
  const b = makeEl("wc-btn-" + val);
  b.dataset.val = val;
  weatherButtons.push(b);
}

const { game, setSandbox, forceDirector, resetDirector } =
  await import("../src/game.js");
const { syncWeatherHud } = await import("../src/weather-hud.js");

// ---- read-back helpers ------------------------------------------------------
const pillWeather = () => getEl("pill-weather").textContent;
const btn = (val) => weatherButtons.find((b) => b.dataset.val === val);
const selectedWeathers = () =>
  weatherButtons.filter((b) => b.classList.contains("wc-on")).map((b) => b.dataset.val);
const selectedWeather = () => {
  const on = selectedWeathers();
  assert.ok(on.length <= 1, `at most one weather button may be selected, got ${on}`);
  return on.length ? on[0] : null;
};

// Each test gets a fresh seeded sandbox world (the director resyncs per seed),
// an explicit presentation baseline, and no dream scheduler (endless-probe
// pattern — keeps the RNG stream clean).
function scenario(seed, theme, weather) {
  game.aiMode = false; // sim-config key: set BEFORE the reset setSandbox stamps
  setSandbox(true, seed);
  game.dreamScheduler = null;
  game.env.theme = theme;
  game.env.weather = weather;
}

test("director WEATHER_FRONT apply syncs state, pill AND menu selection", () => {
  scenario(2011, "CYBER", "CLEAR");
  const r = forceDirector("WEATHER_FRONT");
  assert.equal(r.ok, true);
  assert.ok(r.fired && r.fired.lane === "WEATHER_FRONT", "the front fired");
  const w = r.fired.weather;
  assert.notEqual(w, "CLEAR", "the front rolled a different weather");
  // State, pill AND menu all carry the new weather — the menu is not stale.
  assert.equal(game.env.weather, w);
  assert.equal(pillWeather(), w);
  assert.equal(selectedWeather(), w);
  // Theme-weather gating is intact: what rolled is supported by the theme.
  assert.ok(isWeatherSupported(game.env.theme, w));
});

test("a resolving front restores its baseline in state, pill AND menu", () => {
  scenario(2012, "CYBER", "CLEAR");
  const r = forceDirector("WEATHER_FRONT");
  const w = r.fired.weather;
  assert.equal(game.env.weather, w);
  // resetDirector resolves an active front through the SAME match-guarded
  // resolveDirectorFront seam the world tick calls on expiry.
  resetDirector();
  assert.equal(game.env.weather, "CLEAR");
  assert.equal(pillWeather(), "CLEAR");
  assert.equal(selectedWeather(), "CLEAR");
});

test("a resolving front never clobbers a manual player pick", () => {
  scenario(2013, "GARDEN", "RAIN");
  const r = forceDirector("WEATHER_FRONT");
  const w = r.fired.weather;
  assert.notEqual(w, "RAIN");
  assert.equal(game.env.weather, w, "the front is live");
  // Manual selection: the applyWorld path ends in syncWorldUI ->
  // syncWeatherHud; exercise that HUD seam with the player's pick. The pick
  // must differ from BOTH the front weather and the captured baseline, or
  // the resolve's match guard legitimately treats it as the front itself.
  const manual = Object.keys(WEATHER_REGISTRY).find(
    (x) => x !== w && x !== "RAIN" && isWeatherSupported("GARDEN", x),
  );
  assert.ok(manual, "GARDEN offers a supported weather distinct from the front");
  game.env.weather = manual;
  syncWeatherHud(manual, "GARDEN");
  assert.equal(selectedWeather(), manual);
  // The front resolves now — its match guard must skip, keeping the pick.
  resetDirector();
  assert.equal(game.env.weather, manual, "the manual pick survives the resolve");
  assert.equal(pillWeather(), manual);
  assert.equal(selectedWeather(), manual);
});

test("per-theme gating survives director sync", () => {
  scenario(2014, "GARDEN", "RAIN");
  const r = forceDirector("WEATHER_FRONT");
  const w = r.fired.weather;
  assert.ok(isWeatherSupported("GARDEN", w));
  // The rolled (supported) weather is selectable and enabled …
  assert.equal(selectedWeather(), w);
  assert.equal(btn(w).disabled, false);
  // … while a weather GARDEN does not support stays disabled + gated.
  const unsupported = Object.keys(WEATHER_REGISTRY).find((x) => !isWeatherSupported("GARDEN", x));
  assert.ok(unsupported, "GARDEN gates at least one weather");
  assert.equal(btn(unsupported).disabled, true);
  assert.ok(btn(unsupported).classList.contains("wc-disabled"));
  assert.match(btn(unsupported).title, /not enabled for GARDEN/);
  // A later manual sync keeps gating AND moves the selection.
  syncWeatherHud("RAIN", "GARDEN");
  assert.equal(selectedWeather(), "RAIN");
  assert.equal(btn("RAIN").disabled, false);
  assert.equal(btn(unsupported).disabled, true);
});

test("syncWeatherHud keeps the menu responsive to repeated manual writes", () => {
  scenario(2015, "CYBER", "CLEAR");
  // CYBER accepts every weather — no gating noise here; the contract is the
  // selection follows each write exactly once (no latch, no duplicates).
  for (const v of ["CLEAR", "FOG", "SNOW", "AURORA", "CLEAR"]) {
    game.env.weather = v;
    syncWeatherHud(v, "CYBER");
    assert.equal(pillWeather(), v);
    assert.equal(selectedWeather(), v);
    assert.equal(selectedWeathers().length, 1);
  }
  for (const b of weatherButtons) assert.equal(b.disabled, false);
});