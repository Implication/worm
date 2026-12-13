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
const { resolveThemeHopWeather } = await import("../src/world-director.js");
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

// ---- worm#217: Director fronts persist across theme hops and ledger switches

// Mirror the shell's applyWorld theme-hop: resolve the hop weather through
// the shared precedence (live front > manual pick > support > hint), then
// sync the HUD exactly as syncWorldUI does.
function themeHop(theme, weatherTouched = false) {
  const front = game.director ? game.director.snapshot().activeFront : null;
  const next = resolveThemeHopWeather(theme, game.env.weather, front, weatherTouched);
  game.env.theme = theme;
  game.env.weather = next;
  syncWeatherHud(next, theme);
  return next;
}

test("worm#217: METEORS front survives CYBER→GARDEN→VOLCANO→CYBER with HUD in sync", () => {
  // Seed 2120 deterministically rolls METEORS in CYBER (VOLCANO gates it;
  // worm#220 made GARDEN a native supporter). resetDirector gives a clean
  // front store so the test is order-independent.
  resetDirector();
  scenario(2120, "CYBER", "CLEAR");
  const r = forceDirector("WEATHER_FRONT");
  assert.equal(r.ok, true);
  assert.equal(r.fired.weather, "METEORS", "the front rolled METEORS as pinned");
  assert.equal(game.env.weather, "METEORS");
  // worm#220: GARDEN now supports METEORS natively (jade styling) — the
  // front stays METEORS across the hop, no RAIN fallback.
  assert.equal(themeHop("GARDEN"), "METEORS");
  assert.ok(game.director.snapshot().activeFront, "the front survives the hop");
  assert.equal(pillWeather(), "METEORS");
  assert.equal(selectedWeather(), "METEORS");
  // worm#221: VOLCANO now SUPPORTS METEORS (theme-native crimson bolide) —
  // the front stays METEORS across the hop instead of falling back.
  assert.equal(themeHop("VOLCANO"), "METEORS");
  assert.ok(game.director.snapshot().activeFront, "still live");
  // Back to CYBER while the front is active → METEORS restored everywhere.
  assert.equal(themeHop("CYBER"), "METEORS");
  assert.equal(game.env.weather, "METEORS");
  assert.equal(pillWeather(), "METEORS");
  assert.equal(selectedWeather(), "METEORS");
});

test("worm#217: two ledgers keep independent fronts; returning restores each", () => {
  resetDirector();
  // Ledger A (seed 2120) fires METEORS.
  scenario(2120, "CYBER", "CLEAR");
  const a = forceDirector("WEATHER_FRONT");
  assert.equal(a.fired.weather, "METEORS");
  // Switch to ledger B (seed 2114, rolls AURORA): A's front is remembered
  // for A; B fires its own front.
  scenario(2114, "CYBER", "CLEAR");
  const b = forceDirector("WEATHER_FRONT");
  assert.equal(b.fired.weather, "AURORA");
  assert.equal(game.env.weather, "AURORA");
  // Return to ledger A while its front is still live: the resync restores
  // METEORS, and the force seam finds the front already active (no
  // double-fire).
  scenario(2120, "CYBER", "AURORA");
  const back = forceDirector("WEATHER_FRONT");
  assert.ok(back.restored && back.restored.weather === "METEORS", "A's front restored");
  assert.equal(back.fired, null, "no second front over the restored one");
  assert.match(String(back.skipped), /already active/);
  assert.equal(game.env.weather, "METEORS");
  assert.equal(pillWeather(), "METEORS");
  assert.equal(selectedWeather(), "METEORS");
});

test("worm#217: a manual pick survives a ledger switch to a memoryless world", () => {
  resetDirector();
  scenario(2120, "CYBER", "CLEAR");
  const a = forceDirector("WEATHER_FRONT");
  assert.equal(a.fired.weather, "METEORS");
  // Manual pick on ledger A while the front is live.
  game.env.weather = "SNOW";
  syncWeatherHud("SNOW", "CYBER");
  // Switch to ledger B (no memory of its own). The leaving resolution
  // belongs to ledger A and keeps the match guard: SNOW !== METEORS, so
  // the player's pick survives instead of being clobbered by A's baseline.
  // A non-weather lane is forced so B's own front draw cannot move the
  // weather inside this same step.
  scenario(2114, "CYBER", "SNOW");
  const hop = forceDirector("CONSTRUCT");
  assert.ok(hop.resolved, "leaving A resolves A's front on B");
  assert.ok(!hop.resolved.resync, "the leaving resolution is guard-owned, not resync-owned");
  assert.equal(game.env.weather, "SNOW", "the manual pick survives the ledger switch");
  assert.equal(pillWeather(), "SNOW");
  assert.equal(selectedWeather(), "SNOW");
});