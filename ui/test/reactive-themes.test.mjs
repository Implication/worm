// worm#348: Reactive Pulse across every active theme. Contracts under test:
//  - THEME_REACTIONS covers all 7 active themes; every reaction's weather sits
//    inside the theme's weatherSupport roster (issue non-goal: never trigger
//    an unsupported weather), with valid mood/flash/fog/burst shapes.
//  - The CYBER gate is gone: events fire on every theme when enabled, and are
//    ignored when disabled or while a dream sweep owns the morph.
//  - Baseline hygiene: restore is clean after hold, on disable, and never
//    crosses a theme switch (no stale weather/fog/mood left behind).
//  - Severity scaling: bursts grow head → head+mid → head+mid+tail, camera
//    recoil only on warn/critical, ground pulse grows with severity.
// Pure unit tests: reactive.js is driven through initReactive({ game, bus,
// voxel3D }) — the same injection seam the browser boot path uses.
import test from "node:test";
import assert from "node:assert/strict";
import { mock } from "node:test";

// ---- DOM stubs (reactive.js touches document via flash/toast/HUD sync) -----
const docEls = new Map();
const stubEl = () => ({
  id: "", textContent: "", innerHTML: "", className: "", value: "", title: "",
  disabled: false, style: {}, dataset: {},
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  appendChild() {}, remove() {}, addEventListener() {}, removeEventListener() {},
  animate() { return { finished: Promise.resolve(), cancel() {} }; },
  getContext: () => new Proxy({}, { get: (t, p) => (p === "canvas" ? {} : () => {}) }),
  querySelector: () => null, querySelectorAll: () => [],
  offsetWidth: 0, width: 0, height: 0, clientWidth: 600,
});
globalThis.document = {
  getElementById: (id) => { if (!docEls.has(id)) docEls.set(id, stubEl()); return docEls.get(id); },
  createElement: () => stubEl(),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {}, removeEventListener() {},
  body: stubEl(),
  head: stubEl(),
};
globalThis.window = globalThis;
globalThis.location = { href: "http://localhost/", search: "", hash: "" };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {}, clear() {} };
let simNow = 0;
globalThis.performance = { now: () => simNow };
globalThis.requestAnimationFrame = () => 0; // never ticks; syncFrame is explicit
globalThis.cancelAnimationFrame = () => {};

// Virtual timers: mood holds (7/11/15 s) must be tickable, and pending virtual
// timers never keep the test process alive. setup() arms them per test.

// Pure modules under test (imported AFTER stubs — module side effects inert).
const { THEME_REACTIONS, initReactive } = await import("../src/reactive.js");
const { THEME_REGISTRY, MOODS, isWeatherSupported, resolveThemeWeather } = await import("../src/data.js");
const { createEventBus } = await import("../src/eventbus.js");
const { createClusterSource } = await import("../src/cluster-source.js");
const { SHAKE } = await import("../src/camera-shake.js");

const ACTIVE = ["CYBER", "GARDEN", "VOLCANO", "ARCTIC", "DESERT", "DUSK", "CHRISTMAS"];
const SEVERITIES = ["info", "warn", "critical"];

/** Fresh injectable world + renderer mock + bus. */
function setup(theme = "CYBER", weather = "CLEAR") {
  // Timer hygiene (node MockTimers hazard): enable() mocks setTimeout but NOT
  // clearTimeout, and toast.js keeps a module-level toastTimer across tests.
  // A REAL clearTimeout on a STALE mock timer collides with live mock timers
  // in the real registry and kills them. So track live mock timers per cycle
  // and swallow clears of anything else (stale/foreign handles).
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout"] });
  const mockST = globalThis.setTimeout, mockCT = globalThis.clearTimeout;
  const live = new Set();
  globalThis.setTimeout = (fn, ms, ...args) => {
    const t = mockST(fn, ms, ...args);
    live.add(t);
    return t;
  };
  globalThis.clearTimeout = (t) => {
    if (live.has(t)) { live.delete(t); mockCT(t); }
  };
  const calls = { bursts: [], pulses: [], kicks: [], moods: [], fogSets: [], rigs: [], renders: 0 };
  const vox = {
    scene: {
      fog: {
        color: {
          _hex: "#123456",
          set(h) { this._hex = h; calls.fogSets.push(h); },
          getHexString() { return this._hex.slice(1); },
        },
      },
    },
    setMood(id) { calls.moods.push(id); vox._mood = id ? { id, k: 1 } : null; return true; },
    get mood() { return vox._mood; },
    burst(x, y, color, n, power) { calls.bursts.push({ x, y, color, n, power }); },
    pulseGround(x, y, power) { calls.pulses.push({ x, y, power }); },
    kick(s) { calls.kicks.push(s); return s; },
    reactRig(theme, profile) { calls.rigs.push({ theme, ...profile }); },
    render() { calls.renders++; },
    _mood: null,
  };
  const g = {
    env: { theme, weather },
    dream: null,
    sandbox: false,
    worm: [{ x: 10, y: 12 }, { x: 9, y: 12 }, { x: 8, y: 12 }],
  };
  const bus = createEventBus();
  return { g, vox, bus, calls };
}

function enable() { return window.__reactiveToggle(true); }

// ---------------------------------------------------------------------------
// 1. The table: full coverage, roster-safe weathers, valid shapes.
// ---------------------------------------------------------------------------
test("THEME_REACTIONS covers exactly the 7 active themes, all roster-safe", () => {
  assert.deepEqual(Object.keys(THEME_REACTIONS).sort(), [...ACTIVE].sort());
  for (const theme of ACTIVE) {
    assert.ok(THEME_REGISTRY[theme], `${theme} missing from THEME_REGISTRY`);
    for (const sev of SEVERITIES) {
      const r = THEME_REACTIONS[theme][sev];
      assert.ok(r, `${theme}/${sev} missing`);
      // The issue's hard non-goal: a reaction may never trigger a weather
      // outside the theme's weatherSupport roster.
      assert.ok(isWeatherSupported(theme, r.weather),
        `${theme}/${sev}: weather ${r.weather} is outside weatherSupport`);
      assert.ok(MOODS[r.mood], `${theme}/${sev}: unknown mood ${r.mood}`);
      assert.match(r.flash, /^#[0-9a-fA-F]{6}$/, `${theme}/${sev}: bad flash`);
      assert.match(r.fog, /^#[0-9a-fA-F]{6}$/, `${theme}/${sev}: bad fog`);
      assert.equal(typeof r.toast, "string");
      assert.ok(r.toast.length > 0, `${theme}/${sev}: empty toast`);
      assert.ok(r.holdMs > 0, `${theme}/${sev}: bad holdMs`);
      assert.ok(r.pulse > 0 && r.pulse <= 1.5, `${theme}/${sev}: bad pulse`);
      if (r.shake !== undefined) {
        assert.ok(r.shake > 0 && r.shake <= SHAKE.MAX_AMPLITUDE,
          `${theme}/${sev}: shake ${r.shake} outside the camera envelope`);
      }
      assert.ok(Array.isArray(r.bursts) && r.bursts.length > 0, `${theme}/${sev}: no bursts`);
      for (const b of r.bursts) {
        assert.ok(["head", "mid", "tail"].includes(b.part), `${theme}/${sev}: bad burst part`);
        assert.match(b.color, /^#[0-9a-fA-F]{6}$/, `${theme}/${sev}: bad burst color`);
        assert.ok(b.n > 0 && b.power > 0, `${theme}/${sev}: bad burst scale`);
      }
    }
  }
});

test("severity scaling: bursts grow head → +mid → +mid+tail, recoil only on warn/critical", () => {
  for (const theme of ACTIVE) {
    const t = THEME_REACTIONS[theme];
    assert.ok(t.info.bursts.length <= t.warn.bursts.length, `${theme}: info bursts > warn`);
    assert.ok(t.warn.bursts.length <= t.critical.bursts.length, `${theme}: warn bursts > critical`);
    const cparts = new Set(t.critical.bursts.map((b) => b.part));
    assert.deepEqual([...cparts].sort(), ["head", "mid", "tail"],
      `${theme}: critical must span all three segments`);
    assert.ok(t.warn.bursts.some((b) => b.part === "head"), `${theme}: warn misses the head`);
    // Damped camera recoil is a warn/critical-only affordance.
    assert.equal(t.info.shake, undefined, `${theme}: info must not shake`);
    assert.ok(t.warn.shake > 0 && t.critical.shake > 0, `${theme}: warn/critical must shake`);
    assert.ok(t.critical.shake >= t.warn.shake, `${theme}: critical recoil < warn recoil`);
    // Ground pulse grows with severity.
    assert.ok(t.info.pulse <= t.warn.pulse && t.warn.pulse <= t.critical.pulse,
      `${theme}: pulse must scale with severity`);
  }
});

// ---------------------------------------------------------------------------
// 2. The CYBER gate is gone — every theme reacts when enabled.
// ---------------------------------------------------------------------------
test("non-CYBER themes react natively when enabled (GARDEN info, VOLCANO critical)", () => {
  {
    const { g, vox, bus, calls } = setup("GARDEN", "CLEAR");
    initReactive({ game: g, bus, voxel3D: vox });
    enable();
    bus.emit({ source: "demo", severity: "info" });
    assert.equal(g.env.weather, "PETALS");
    assert.ok(calls.fogSets.includes("#241d22"), "GARDEN info fog not applied");
    assert.equal(vox.mood.id, THEME_REACTIONS.GARDEN.info.mood);
    assert.ok(calls.bursts.some((b) => b.x === 10 && b.y === 12), "head burst missing");
    assert.deepEqual(calls.pulses, [{ x: 10, y: 12, power: THEME_REACTIONS.GARDEN.info.pulse }]);
    assert.equal(calls.kicks.length, 0, "info must not shake");
    assert.equal(window.__reactiveState().reactions, 1);
    assert.equal(window.__reactiveState().theme, "GARDEN");
  }
  {
    const { g, vox, bus, calls } = setup("VOLCANO", "CLEAR");
    initReactive({ game: g, bus, voxel3D: vox });
    enable();
    bus.emit({ source: "demo", severity: "critical" });
    assert.equal(g.env.weather, "LAVARAIN");
    assert.equal(vox.mood.id, THEME_REACTIONS.VOLCANO.critical.mood);
    assert.equal(calls.kicks.length, 1);
    assert.ok(calls.kicks[0] > 0 && calls.kicks[0] <= SHAKE.MAX_AMPLITUDE);
    assert.deepEqual(calls.pulses, [{ x: 10, y: 12, power: THEME_REACTIONS.VOLCANO.critical.pulse }]);
    // Multi-segment bursts: head (10,12), mid (9,12), tail (8,12).
    const at = (x, y) => calls.bursts.filter((b) => b.x === x && b.y === y).length;
    assert.ok(at(10, 12) >= 1 && at(9, 12) >= 1 && at(8, 12) >= 1,
      "critical bursts must span head/mid/tail");
  }
  // Every theme fires its own weather — the gate removal is total.
  for (const theme of ACTIVE) {
    const { g, vox, bus } = setup(theme, "CLEAR");
    initReactive({ game: g, bus, voxel3D: vox });
    enable();
    bus.emit({ source: "demo", severity: "warn" });
    const want = THEME_REACTIONS[theme].warn.weather;
    assert.equal(g.env.weather, want, `${theme}: warn reaction did not apply`);
    assert.ok(isWeatherSupported(theme, g.env.weather), `${theme}: unsupported weather left behind`);
    assert.equal(window.__reactiveState().reactions, 1);
  }
});

test("signal kind selects the reaction instead of a flat severity", () => {
  {
    const { g, vox, bus, calls } = setup("CYBER", "CLEAR");
    initReactive({ game: g, bus, voxel3D: vox });
    enable();
    bus.emit({
      source: "llm", severity: "critical",
      payload: { category: "workload", signal: "throughput" },
    });
    assert.equal(g.env.weather, "AURORA", "workload must not trigger critical fire weather");
    assert.equal(vox.mood.id, "THINKING");
    assert.equal(calls.kicks.length, 0);
  }
  {
    const { g, vox, bus, calls } = setup("GARDEN", "CLEAR");
    initReactive({ game: g, bus, voxel3D: vox });
    enable();
    bus.emit({
      source: "llm", severity: "info",
      payload: { category: "fault", signal: "alertmanager" },
    });
    assert.equal(g.env.weather, THEME_REACTIONS.GARDEN.critical.weather, "fault must use the theme's critical reaction");
    assert.equal(vox.mood.id, "INFERNO");
    assert.equal(calls.kicks.length, 1);
  }
});

test("disabled: events are logged but the world ignores them", () => {
  const { g, vox, bus, calls } = setup("GARDEN", "RAIN");
  initReactive({ game: g, bus, voxel3D: vox });
  window.__reactiveToggle(false); // default OFF, asserted explicitly
  bus.emit({ source: "demo", severity: "critical" });
  assert.equal(g.env.weather, "RAIN");
  assert.equal(calls.bursts.length, 0);
  assert.equal(calls.pulses.length, 0);
  assert.equal(calls.moods.length, 0);
  assert.equal(calls.fogSets.length, 0);
  assert.equal(window.__reactiveState().reactions, 0);
  assert.equal(window.__reactiveState().enabled, false);
  assert.equal(bus.recent().length, 1, "the bus must still log ignored events");
});

test("dream sweeps own the morph: dream-source events and active sweeps stand down", () => {
  const { g, vox, bus, calls } = setup("GARDEN", "RAIN");
  initReactive({ game: g, bus, voxel3D: vox });
  enable();
  bus.emit({ source: "dream", severity: "critical" }); // dream lane's own events
  assert.equal(g.env.weather, "RAIN");
  assert.equal(calls.bursts.length, 0);
  g.dream = { id: "sweep-x" }; // an active sweep owns the blend
  bus.emit({ source: "demo", severity: "info" });
  assert.equal(g.env.weather, "RAIN");
  assert.equal(calls.pulses.length, 0);
  assert.equal(window.__reactiveState().reactions, 0);
});

// ---------------------------------------------------------------------------
// 3. Runtime roster guard: a drifted table entry can never leave the theme.
// ---------------------------------------------------------------------------
test("weather guard resolves a drifted table entry back into the roster", () => {
  const saved = THEME_REACTIONS.ARCTIC.info.weather;
  try {
    THEME_REACTIONS.ARCTIC.info.weather = "LAVARAIN"; // deliberately drift the table
    const { g, vox, bus } = setup("ARCTIC", "CLEAR");
    initReactive({ game: g, bus, voxel3D: vox });
    enable();
    bus.emit({ source: "demo", severity: "info" });
    assert.notEqual(g.env.weather, "LAVARAIN", "unsupported weather must never be applied");
    assert.ok(isWeatherSupported("ARCTIC", g.env.weather));
    assert.equal(g.env.weather, resolveThemeWeather("ARCTIC", "LAVARAIN"));
  } finally {
    THEME_REACTIONS.ARCTIC.info.weather = saved;
  }
});

// ---------------------------------------------------------------------------
// 4. Baseline hygiene.
// ---------------------------------------------------------------------------
test("baseline restores cleanly on disable (weather, fog, mood)", () => {
  const { g, vox, bus, calls } = setup("CYBER", "CLEAR");
  initReactive({ game: g, bus, voxel3D: vox });
  enable(); // captures { theme: CYBER, weather: CLEAR, fog: #123456 }
  bus.emit({ source: "demo", severity: "warn" });
  assert.equal(g.env.weather, THEME_REACTIONS.CYBER.warn.weather);
  assert.equal(vox.mood.id, THEME_REACTIONS.CYBER.warn.mood);
  window.__reactiveToggle(false);
  assert.equal(g.env.weather, "CLEAR");
  assert.equal("#" + vox.scene.fog.color.getHexString(), "#123456");
  assert.equal(calls.moods[calls.moods.length - 1], null, "held mood must fade on disable");
});

test("mood hold fades back after holdMs and never double-clears", () => {
  const { g, vox, bus, calls } = setup("CYBER", "CLEAR");
  initReactive({ game: g, bus, voxel3D: vox });
  enable();
  bus.emit({ source: "demo", severity: "info" });
  const holdMs = THEME_REACTIONS.CYBER.info.holdMs;
  assert.equal(vox.mood.id, THEME_REACTIONS.CYBER.info.mood);
  mock.timers.tick(holdMs - 1);
  assert.equal(vox.mood.id, THEME_REACTIONS.CYBER.info.mood, "mood must hold for the full window");
  mock.timers.tick(1);
  assert.equal(vox.mood, null, "mood must fade back at holdMs");
  assert.equal(calls.moods[calls.moods.length - 1], null);
  const n = calls.moods.length;
  mock.timers.tick(30000);
  assert.equal(calls.moods.length, n, "no double-clear after the hold");
});

test("theme switch mid-reaction: no stale weather, fog, or mood left behind", () => {
  const { g, vox, bus, calls } = setup("CYBER", "CLEAR");
  initReactive({ game: g, bus, voxel3D: vox });
  enable(); // captures the CYBER baseline
  bus.emit({ source: "demo", severity: "critical" });
  assert.equal(g.env.weather, THEME_REACTIONS.CYBER.critical.weather);
  assert.equal(vox.mood.id, THEME_REACTIONS.CYBER.critical.mood);
  // Theme hop while the reaction holds (the world-control lane's path).
  g.env = { ...g.env, theme: "GARDEN", weather: "RAIN" };
  window.__reactiveToggle(false);
  // No stale LAVARAIN (unsupported on GARDEN) — the old theme's weather is
  // NOT restored across the hop.
  assert.equal(g.env.weather, "RAIN");
  assert.ok(isWeatherSupported("GARDEN", g.env.weather));
  // The stale captured fog is not re-applied either (the renderer owns
  // theme fog on hop); the last fog write stays the reaction's own tint.
  assert.notEqual("#" + vox.scene.fog.color.getHexString(), "#123456");
  // The held mood is still ours to clear, even across the hop.
  assert.equal(calls.moods[calls.moods.length - 1], null);
  // A fresh cycle on the new theme recaptures its own baseline.
  window.__reactiveToggle(true);
  bus.emit({ source: "demo", severity: "info" });
  assert.equal(g.env.weather, "PETALS");
  window.__reactiveToggle(false);
  assert.equal(g.env.weather, "RAIN", "restore must use the NEW theme's baseline");
});

test("restore never clobbers a mood it does not own", () => {
  const { g, vox, bus } = setup("CYBER", "CLEAR");
  initReactive({ game: g, bus, voxel3D: vox });
  enable();
  bus.emit({ source: "demo", severity: "info" }); // sets THINKING
  // Something else takes the blend over (e.g. a newer reaction or sweep).
  vox.setMood("STRAINED");
  window.__reactiveToggle(false);
  assert.equal(vox.mood.id, "STRAINED", "a mood not set by this reaction must survive");
});

test("invested themes use bespoke palettes, cadence, weather and rig profiles", () => {
  const invested = ["CYBER", "GARDEN", "VOLCANO", "ARCTIC", "DUSK", "CHRISTMAS"];
  const expectedWeather = {
    CYBER: ["AURORA", "METEORS", "STORM"],
    GARDEN: ["PETALS", "RAIN", "METEORS"],
    VOLCANO: ["EMBERFALL", "ASHFALL", "LAVARAIN"],
    ARCTIC: ["AURORA", "SNOW", "SNOWSTORM"],
    DUSK: ["FIREFLIES", "WETFOG", "EERIE"],
    CHRISTMAS: ["AURORA", "NIGHT", "SNOWSTORM"],
  };
  const globalMoods = new Set(["THINKING", "STRAINED", "INFERNO"]);
  const moods = new Set();
  const rigKinds = new Set();
  const infoHolds = new Set();
  for (const theme of invested) {
    for (const [index, severity] of SEVERITIES.entries()) {
      const r = THEME_REACTIONS[theme][severity];
      assert.ok(!globalMoods.has(r.mood), `${theme}/${severity} reused a global mood`);
      assert.ok(MOODS[r.mood], `${theme}/${severity} mood ${r.mood} is not registered`);
      assert.equal(r.weather, expectedWeather[theme][index], `${theme}/${severity} weather drifted`);
      assert.ok(r.rig && typeof r.rig.kind === "string", `${theme}/${severity} missing rig profile`);
      assert.ok(r.rig.power > 0 && r.rig.durationMs > 0, `${theme}/${severity} invalid rig profile`);
      assert.ok(r.rig.durationMs <= r.holdMs, `${theme}/${severity} rig outlives its mood`);
      moods.add(r.mood);
      rigKinds.add(r.rig.kind);
      if (severity === "info") infoHolds.add(r.holdMs);
    }
  }
  assert.equal(moods.size, 18, "each invested theme/severity needs its own mood");
  assert.equal(rigKinds.size, 18, "each invested theme/severity needs a distinct rig response");
  assert.equal(infoHolds.size, 6, "info hold cadence must differ by theme");
});

test("reactions dispatch the matching native rig profile", () => {
  const { g, vox, bus, calls } = setup("GARDEN", "CLEAR");
  initReactive({ game: g, bus, voxel3D: vox });
  enable();
  bus.emit({ source: "demo", severity: "info" });
  assert.deepEqual(calls.rigs, [{ theme: "GARDEN", ...THEME_REACTIONS.GARDEN.info.rig }]);
});

test("multi-event priority keeps highest severity driving the scene while queuing lower signals", () => {
  const { g, vox, bus } = setup("CYBER", "CLEAR");
  const r = initReactive({ game: g, bus, voxel3D: vox });
  enable();

  // Fire critical OOM fault
  bus.emit({ source: "cluster", severity: "critical", payload: { signal: "oom", detail: "pod worker-1 OOMKilled" } });
  assert.equal(g.env.weather, THEME_REACTIONS.CYBER.critical.weather);
  assert.equal(r.state().driving.signal, "oom");
  assert.equal(r.state().active.length, 1);

  // Concurrent lower-priority info throughput arrives: must NOT downgrade the scene!
  bus.emit({ source: "llm", severity: "info", payload: { signal: "throughput", detail: "strix: 4 workers" } });
  assert.equal(g.env.weather, THEME_REACTIONS.CYBER.critical.weather);
  const st = r.state();
  assert.equal(st.active.length, 2);
  assert.equal(st.active[0].signal, "oom");
  assert.equal(st.active[0].driving, true);
  assert.equal(st.active[1].signal, "throughput");
  assert.equal(st.active[1].driving, false);
  assert.equal(st.history.length, 2);

  // Clear restores baseline and empties both active queue and history
  r.clear();
  assert.equal(r.state().active.length, 0);
  assert.equal(r.state().history.length, 0);
  assert.equal(r.state().lastEvent, null);
  assert.equal(g.env.weather, "CLEAR");
});

test("cluster fault keys preserve concurrent faults and resolve only recovered entries", () => {
  const { g, bus, vox } = setup("CYBER", "CLEAR");
  const reactive = initReactive({ game: g, bus, voxel3D: vox });
  enable();
  const source = createClusterSource({ emit: (event) => bus.emit(event) });
  source.onSnapshot({
    ok: true,
    alertmanager: [{ key: "alert:HighMemoryPressure", detail: "HighMemoryPressure: memory pressure" }],
    oom: [
      { key: "oom:worm/api", detail: "worm/api OOMKilled" },
      { key: "oom:worm/worker", detail: "worm/worker OOMKilled" },
    ],
  });
  bus.emit({ source: "llm", severity: "info", payload: { signal: "throughput", detail: "strix: 4 workers" } });

  let state = reactive.state();
  assert.equal(state.active.length, 4);
  assert.equal(state.driving.severity, "critical");
  assert.equal(state.active.at(-1).signal, "throughput");
  assert.equal(state.active.at(-1).driving, false);

  source.onSnapshot({
    ok: true,
    oom: [{ key: "oom:worm/worker", detail: "worm/worker OOMKilled" }],
  });
  state = reactive.state();
  assert.equal(state.active.filter((entry) => entry.signal === "oom").length, 1);
  assert.equal(state.active.some((entry) => entry.signal === "alertmanager"), false);
  assert.equal(state.active.some((entry) => entry.signal === "throughput"), true);
});
