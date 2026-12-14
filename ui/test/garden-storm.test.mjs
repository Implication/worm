// worm#190 (J5): GARDEN storm-and-repair story — pure response-machine tests.
// No DOM, no WebGL, no clock — every timestamp is injected. These lock the
// acceptance contract from the issue: the local cedar surfaces (wet bark + bead
// lines, snow-bent sprays, petals in the rope, amber pools in fog), the
// confirmed-storm crossing furl + route dim, the role arrival that precedes the
// relight (HERO line / KEEPER splice / generic worker when no actor), the rival's
// diverted offering leaving an empty hook until a real replacement, and the
// durable lashed splice. Critically: a LOCAL storm by itself must NOT create a
// permanent server event, stale hooks and duplicate IDs never re-fire, theme
// swaps mid-repair snap cleanly, and reduced motion collapses every ease.
// Parity anchors mirror src/landmark.rs garden_profile v2, ui/src/data.js
// GARDEN weatherSupport, and the worm#176 outcome ring.
// Scenery only — nothing here reads or feeds gameplay state.
import test from "node:test";
import assert from "node:assert/strict";
import {
  createGardenStorm,
  WEATHER_RESPONSES,
  LOCAL_RESPONSE_KINDS,
  ARRIVAL_KINDS,
  EMPTY_HOOK_STATES,
  GARDEN_WEATHER_SUPPORT,
} from "../src/garden-storm.js";
import { WEATHER_REGISTRY, THEME_REGISTRY } from "../src/data.js";
import { GARDEN_BAYS, GARDEN_STAGE_NAMES } from "../src/garden-sequence.js";

// ---------------------------------------------------------------------------
// Parity anchors. The weather roster is read from its SOURCE OF TRUTH
// (ui/src/data.js THEME_REGISTRY.GARDEN.weatherSupport) so the coverage
// assertion auto-detects roster drift. BAYS / stage names mirror garden-sequence.js
// (parity: src/landmark.rs garden_profile v2).
// ---------------------------------------------------------------------------
const BAYS = [...GARDEN_BAYS];
const STAGE_NAMES = [...GARDEN_STAGE_NAMES];
const REGISTRY_KEYS = Object.keys(WEATHER_REGISTRY);
const ROSTER = THEME_REGISTRY.GARDEN.weatherSupport;
// GARDEN server fronts (parity: landmark.rs FrontWeather ∩ weatherSupport).
const GARDEN_FRONTS = ["RAIN", "SNOW", "SNOWSTORM", "STORM", "PETALS", "WETFOG"];

/** A validated-shape GARDEN landmark pose with the #177 weather-bay fields. */
function pose(over = {}) {
  return {
    version: 2, profile: "GARDEN", site_id: "garden:1337",
    phase: "WORKING", cycle: 1, revision: 0, pieces: 0,
    stage: { index: 0, name: "BOUGH", work: 0, target: 360 },
    hold: { elapsed_ms: 0, duration_ms: 900_000 },
    repair: null,
    prep: null,
    last_scar: null,
    last_change: null,
    affected: { bay: "", reason: null, phase: "WORKING", seam: null },
    bays: [...BAYS],
    renewed_module: "",
    recent_outcomes: [],
    crew_beat: 15_000,
    ...over,
  };
}

/** A #176-shaped bounded outcome. */
function outcome(over = {}) {
  return {
    id: "out:1:1", action: "STAGE_COMPLETE", detail: "sees the stage through",
    resident_id: 1, resident_name: "Wren", archetype: "HERO",
    change_id: "chg:1:1:stage", cycle: 1, revision: 1, at_ms: 1000, delay_ms: 0,
    ...over,
  };
}

/** Test harness: injected clock, bounded-step easing convergence. */
function harness(rm = false) {
  const m = createGardenStorm({ seed: 1337, reducedMotion: () => rm });
  let clock = 0;
  return {
    m,
    observe(p, ms) { if (ms !== undefined) clock = ms; return m.observePose(p, clock); },
    weather(key, ms) { if (ms !== undefined) clock = ms; return m.observeLocalWeather(key, clock); },
    at(ms) { if (ms !== undefined) clock = ms; return m.sample(clock); },
    settle(toMs) {
      while (clock < toMs) { clock = Math.min(toMs, clock + 100); m.sample(clock); }
      return m.sample(clock);
    },
    debug: () => m.debug(),
    get clock() { return clock; },
  };
}

// ---------------------------------------------------------------------------
// Work item 1 — every registry entry maps to an explicit scoped response or a
// documented neutral; the supported set matches the GARDEN roster exactly.
// ---------------------------------------------------------------------------

test("the response table maps every registry entry explicitly (scoped or neutral)", () => {
  const keys = Object.keys(WEATHER_RESPONSES);
  assert.deepEqual([...keys].sort(), [...REGISTRY_KEYS].sort(),
    "every WEATHER_REGISTRY entry must have an explicit mapping");
  for (const key of keys) {
    const entry = WEATHER_RESPONSES[key];
    assert.ok(entry && typeof entry.note === "string" && entry.note.length > 0,
      `${key} must carry a human rationale`);
    assert.ok(Array.isArray(entry.local), `${key}.local must be an array`);
    for (const k of entry.local) {
      assert.ok(LOCAL_RESPONSE_KINDS.includes(k), `${key} drives an unknown kind: ${k}`);
    }
  }
});

test("the supported set is exactly the GARDEN weatherSupport roster (parity: data.js)", () => {
  const supported = Object.keys(WEATHER_RESPONSES).filter((k) => WEATHER_RESPONSES[k].supported);
  assert.deepEqual([...supported].sort(), [...ROSTER].sort(),
    "supported responses must match THEME_REGISTRY.GARDEN.weatherSupport exactly");
  assert.deepEqual([...GARDEN_WEATHER_SUPPORT].sort(), [...ROSTER].sort(),
    "GARDEN_WEATHER_SUPPORT export must match the roster");
  // Unsupported keys never drive a local surface.
  for (const key of REGISTRY_KEYS) {
    if (!ROSTER.includes(key)) {
      assert.equal(WEATHER_RESPONSES[key].supported, false, `${key} is off-roster`);
      assert.deepEqual(WEATHER_RESPONSES[key].local, [], `${key} (off-roster) drives no local surface`);
    }
  }
});

test("GARDEN server fronts document their consequence; atmosphere-only keys never fabricate one", () => {
  for (const key of GARDEN_FRONTS) {
    assert.ok(WEATHER_RESPONSES[key].server, `${key} (a GARDEN server front) must document its server consequence`);
  }
  // Atmosphere-only + off-roster keys carry no server consequence.
  for (const key of ["CLEAR", "FOG", "FIREFLIES", "METEORS"]) {
    assert.equal(WEATHER_RESPONSES[key].server, null, `${key} is atmosphere-only — no fabricated server state`);
  }
  for (const key of ["HURRICANE", "EERIE", "LAVARAIN", "EMBERFALL", "AURORA", "ASHFALL"]) {
    assert.equal(WEATHER_RESPONSES[key].server, null, `${key} is off-roster — no fabricated server state`);
  }
});

test("the local kinds are exactly the cedar surfaces the issue names", () => {
  assert.deepEqual([...LOCAL_RESPONSE_KINDS].sort(), ["amberPools", "petalCatch", "snowBend", "wetBark"].sort(),
    "local kinds are the four cedar surfaces (no precipitation, no canopy rebuild)");
  // Each named surface is driven by the weather the issue pairs it with.
  assert.ok(WEATHER_RESPONSES.RAIN.local.includes("wetBark"), "rain wets the bark");
  assert.ok(WEATHER_RESPONSES.STORM.local.includes("wetBark"), "storm wets the bark");
  assert.ok(WEATHER_RESPONSES.SNOW.local.includes("snowBend"), "snow bends the sprays");
  assert.ok(WEATHER_RESPONSES.SNOWSTORM.local.includes("snowBend"), "snowstorm bends the sprays");
  assert.ok(WEATHER_RESPONSES.PETALS.local.includes("petalCatch"), "petals catch in the rope");
  assert.ok(WEATHER_RESPONSES.FOG.local.includes("amberPools"), "fog reveals amber pools");
  assert.ok(WEATHER_RESPONSES.WETFOG.local.includes("amberPools"), "wet fog reveals amber pools");
});

// ---------------------------------------------------------------------------
// Purity + determinism.
// ---------------------------------------------------------------------------

test("the module is pure: deterministic, no RNG, no clock drift", () => {
  const a = harness(), b = harness();
  const p = pose({
    phase: "REPAIRING", stage: { index: 3, name: "CROSSING", work: 0, target: 720 },
    repair: { work: 0, target: 360, weather: "STORM", bay: "PLANK_CROSSING" },
    affected: { bay: "PLANK_CROSSING", reason: "STORM", phase: "REPAIRING", seam: null },
    recent_outcomes: [outcome({ action: "DIVERTED_SHIPMENT", delay_ms: 60_000, id: "out:1:9" })],
  });
  a.observe(p, 0); a.weather("STORM", 0); a.settle(2000);
  b.observe(p, 0); b.weather("STORM", 0); b.settle(2000);
  assert.deepEqual(a.at(), b.at(), "identical input sequences produce identical samples");
  assert.deepEqual(a.debug(), b.debug(), "identical input sequences produce identical debug state");
});

// ---------------------------------------------------------------------------
// THE core constraint — a LOCAL storm by itself must not create a permanent
// server event. Local weather drives only the transient cedar surfaces.
// ---------------------------------------------------------------------------

test("a local storm alone never creates a scar, arrival, or empty hook", () => {
  const h = harness();
  h.observe(pose(), 0);           // install on a plain working site
  h.weather("STORM", 0);          // local storm only — no pose change, no outcome
  const s = h.settle(3000);
  assert.equal(s.active, true);
  assert.ok(s.wetBark > 0.9, "the local wet-bark surface responds");
  // Nothing persistent was created:
  assert.equal(s.brace.visible, false, "a local storm must NOT create a durable splice");
  assert.equal(s.arrival.fired, false, "a local storm must NOT fire an arrival");
  assert.equal(s.emptyHook.state, "idle", "a local storm must NOT touch the offering hooks");
  assert.equal(s.revision, 0, "a local storm must NOT advance the server revision");
  assert.equal(s.phase, "WORKING", "a local storm must NOT change the server phase");
});

test("local surfaces are transient — clearing the weather fades them back to zero", () => {
  const h = harness();
  h.observe(pose(), 0);
  h.weather("RAIN", 0);
  const wet = h.settle(2000);
  assert.ok(wet.wetBark > 0.9);
  h.weather("CLEAR", 2000);       // rain stops
  const dry = h.settle(6000);
  assert.ok(dry.wetBark < 0.05, "wet bark dries once the rain clears");
});

// ---------------------------------------------------------------------------
// Work item 1 — rain/clear, snow/thaw, storm/recovery local responses.
// ---------------------------------------------------------------------------

test("rain/clear: wet bark rises and falls with the local key", () => {
  const h = harness();
  h.observe(pose(), 0);
  h.weather("RAIN", 0);
  assert.ok(h.settle(1500).wetBark > 0.9);
  h.weather("CLEAR", 1500);
  assert.ok(h.settle(4000).wetBark < 0.05);
});

test("snow/thaw: snow loads the sprays and the bounded LOAD prep recedes the load", () => {
  const h = harness();
  h.observe(pose(), 0);
  h.weather("SNOW", 0);
  const loaded = h.settle(2000);
  assert.ok(loaded.snowBend > 0.5, "snow loads the outer sprays to the local deposit");
  // A confirmed LOAD prep (bounded clearance) recedes the load as it progresses.
  // The server charges the prep as elapsed work, so advance it in steps.
  h.observe(pose({ prep: { kind: "LOAD", ms_done: 250, target_ms: 1000 } }), 2000);
  h.weather("CLEAR", 2000);       // weather clears; the prep owns the recession now
  h.settle(2600);                 // prep ~25% charged
  h.observe(pose({ prep: { kind: "LOAD", ms_done: 1000, target_ms: 1000 } }), 2600);
  const done = h.settle(6000);    // prep complete + eased out
  assert.ok(done.snowBend < 0.05, "a completed LOAD clearance leaves no snow load");
  assert.ok(done.snowBend < loaded.snowBend, "the clearance receded the snow load");
});

test("fog/wetfog reveal amber pools; unsupported weather stays neutral", () => {
  const h = harness();
  h.observe(pose(), 0);
  h.weather("FOG", 0);
  assert.ok(h.settle(1500).amberPools > 0.9, "fog reveals the amber pools");
  h.weather("EERIE", 1500);       // off-roster for GARDEN
  const neutral = h.settle(4000);
  assert.ok(neutral.amberPools < 0.05, "an off-roster weather drives no local surface");
  h.weather("WETFOG", 4000);
  assert.ok(h.settle(6000).amberPools > 0.9, "wet fog reveals the amber pools");
});

test("petals catch in the rope and fade when they stop", () => {
  const h = harness();
  h.observe(pose(), 0);
  h.weather("PETALS", 0);
  assert.ok(h.settle(2000).petalCatch > 0.9);
  h.weather("CLEAR", 2000);
  assert.ok(h.settle(6000).petalCatch < 0.05);
});

// ---------------------------------------------------------------------------
// Work item 2 — the confirmed storm furls the crossing and dims the route;
// the role arrival precedes the relight. Match actual outcome keys.
// ---------------------------------------------------------------------------

test("a confirmed storm furls the crossing and dims the route lanterns", () => {
  const h = harness();
  h.observe(pose(), 0);
  const storm = pose({
    phase: "REPAIRING", stage: { index: 3, name: "CROSSING", work: 0, target: 720 },
    repair: { work: 0, target: 360, weather: "STORM", bay: "PLANK_CROSSING" },
    affected: { bay: "PLANK_CROSSING", reason: "STORM", phase: "REPAIRING", seam: null },
  });
  h.observe(storm, 0);
  const s = h.settle(2000);
  assert.ok(s.furl > 0.9, "the crossing folds under a confirmed storm");
  assert.ok(s.bayLight < 0.1, "the route lanterns dim");
  assert.equal(s.bay, "PLANK_CROSSING");
});

test("the crossing does not furl before it exists (stage < CROSSING)", () => {
  const h = harness();
  h.observe(pose({ stage: { index: 1, name: "CRADLE", work: 0, target: 360 } }), 0);
  h.observe(pose({
    phase: "REPAIRING", stage: { index: 1, name: "CRADLE", work: 0, target: 360 },
    repair: { work: 0, target: 360, weather: "STORM", bay: "CRADLE_FORK" },
    affected: { bay: "CRADLE_FORK", reason: "STORM", phase: "REPAIRING", seam: null },
  }), 0);
  const s = h.settle(2000);
  assert.ok(s.furl < 0.05, "no crossing to furl before the CROSSING stage");
});

test("HERO arrival secures a line, then the route relights", () => {
  const h = harness();
  h.observe(pose(), 0);
  h.observe(pose({
    phase: "REPAIRING", stage: { index: 3, name: "CROSSING", work: 0, target: 720 },
    repair: { work: 0, target: 360, weather: "STORM", bay: "PLANK_CROSSING" },
    affected: { bay: "PLANK_CROSSING", reason: "STORM", phase: "REPAIRING", seam: null },
  }), 0);
  h.settle(1000);
  // Repair completes: a scar is assigned and a HERO COMPLETED_REPAIR lands.
  h.observe(pose({
    phase: "WORKING", stage: { index: 3, name: "CROSSING", work: 720, target: 720 },
    last_scar: { id: "scar:1:7", revision: 7, weather: "STORM", bay: "PLANK_CROSSING", seam: "seam-7" },
    recent_outcomes: [outcome({ id: "out:1:7", action: "COMPLETED_REPAIR", archetype: "HERO", revision: 7 })],
  }), 1000);
  const arrived = h.at(1000);
  assert.equal(arrived.arrival.fired, true);
  assert.equal(arrived.arrival.kind, "SAFETY_LINE", "HERO secures a line");
  assert.equal(arrived.arrival.archetype, "HERO");
  // Light returns only after the arrival settles (ARRIVAL_MS=2400) AND the
  // bay-light ease (TAU_BAYLIGHT=400) has run — settle generously past both.
  const relit = h.settle(1000 + 6000);
  assert.ok(relit.bayLight > 0.9, "the route relights once the arrival settles");
  assert.ok(relit.furl < 0.1, "the crossing unfolds once the storm clears");
});

test("KEEPER arrival fits a light timber splice", () => {
  const h = harness();
  h.observe(pose(), 0);
  h.observe(pose({
    phase: "REPAIRING", stage: { index: 4, name: "ROOF", work: 0, target: 1440 },
    repair: { work: 0, target: 360, weather: "STORM", bay: "COPPER_ROOF" },
    affected: { bay: "COPPER_ROOF", reason: "STORM", phase: "REPAIRING", seam: null },
  }), 0);
  h.settle(1000);
  h.observe(pose({
    phase: "WORKING", stage: { index: 4, name: "ROOF", work: 1440, target: 1440 },
    last_scar: { id: "scar:1:8", revision: 8, weather: "STORM", bay: "COPPER_ROOF", seam: "seam-8" },
    recent_outcomes: [outcome({ id: "out:1:8", action: "COMPLETED_REPAIR", archetype: "KEEPER", revision: 8 })],
  }), 1000);
  assert.equal(h.at(1000).arrival.kind, "DIAGONAL_SPLICE", "KEEPER fits a light timber splice");
});

test("no eligible actor settles as a GENERIC_WORKER (never a fabricated named role)", () => {
  for (const archetype of ["", "VILLAIN", "ANOMALY", "WORKER"]) {
    const h = harness();
    h.observe(pose(), 0);
    h.observe(pose({
      phase: "REPAIRING", stage: { index: 3, name: "CROSSING", work: 0, target: 720 },
      repair: { work: 0, target: 360, weather: "STORM", bay: "PLANK_CROSSING" },
      affected: { bay: "PLANK_CROSSING", reason: "STORM", phase: "REPAIRING", seam: null },
    }), 0);
    h.settle(1000);
    h.observe(pose({
      phase: "WORKING", stage: { index: 3, name: "CROSSING", work: 720, target: 720 },
      last_scar: { id: "scar:1:9", revision: 9, weather: "STORM", bay: "PLANK_CROSSING", seam: "seam-9" },
      recent_outcomes: [outcome({ id: "out:1:9", action: "COMPLETED_REPAIR", archetype, revision: 9 })],
    }), 1000);
    const a = h.at(1000).arrival;
    assert.equal(a.kind, "GENERIC_WORKER", `no-actor clearance (${archetype || "empty"}) settles as a generic worker`);
    assert.ok(ARRIVAL_KINDS.includes(a.kind));
  }
});

test("a clearance with no COMPLETED_REPAIR in the ring still settles as a generic worker", () => {
  const h = harness();
  h.observe(pose(), 0);
  h.observe(pose({
    phase: "REPAIRING", stage: { index: 3, name: "CROSSING", work: 0, target: 720 },
    repair: { work: 0, target: 360, weather: "STORM", bay: "PLANK_CROSSING" },
    affected: { bay: "PLANK_CROSSING", reason: "STORM", phase: "REPAIRING", seam: null },
  }), 0);
  h.settle(1000);
  // Scar appears but the outcome ring only carries older, unrelated events.
  h.observe(pose({
    phase: "WORKING", stage: { index: 3, name: "CROSSING", work: 720, target: 720 },
    last_scar: { id: "scar:1:10", revision: 10, weather: "STORM", bay: "PLANK_CROSSING", seam: "seam-10" },
    recent_outcomes: [outcome({ id: "out:1:3", action: "STAGE_COMPLETE", revision: 3 })],
  }), 1000);
  assert.equal(h.at(1000).arrival.kind, "GENERIC_WORKER");
});

// ---------------------------------------------------------------------------
// Work item 2 — the rival's diverted offering leaves an empty hook until a real
// replacement. Stale hooks and duplicate IDs never re-fire.
// ---------------------------------------------------------------------------

test("a diverted offering empties a deterministic hook; a real delivery replaces it", () => {
  const h = harness();
  h.observe(pose(), 0);
  h.observe(pose({
    recent_outcomes: [outcome({ id: "out:1:20", action: "DIVERTED_SHIPMENT", delay_ms: 60_000, revision: 20 })],
  }), 0);
  const diverted = h.at(0);
  assert.equal(diverted.emptyHook.state, "empty");
  assert.ok(diverted.emptyHook.chochin >= 0 && diverted.emptyHook.chochin < 7,
    "the diverted offering picks a real chochin hook");
  assert.equal(diverted.emptyHook.outcomeId, "out:1:20");
  // A real delivery replaces the empty hook.
  h.observe(pose({
    recent_outcomes: [
      outcome({ id: "out:1:20", action: "DIVERTED_SHIPMENT", delay_ms: 60_000, revision: 20 }),
      outcome({ id: "out:1:21", action: "STAGE_COMPLETE", revision: 21 }),
    ],
  }), 100);
  assert.equal(h.at(100).emptyHook.state, "replacing", "the next delivery starts a visible replacement");
  const filled = h.settle(100 + 2500);
  assert.equal(filled.emptyHook.state, "filled", "the replacement completes");
});

test("the same diversion replayed (duplicate id / stale revision) never re-fires", () => {
  const h = harness();
  const divert = outcome({ id: "out:1:30", action: "DIVERTED_SHIPMENT", delay_ms: 60_000, revision: 30 });
  h.observe(pose({ recent_outcomes: [divert] }), 0);
  assert.equal(h.at(0).emptyHook.state, "empty");
  const hookAfterFirst = h.debug().emptyHook.chochin;
  // Re-poll the identical ring — the id is already processed, nothing re-fires.
  h.observe(pose({ recent_outcomes: [divert] }), 10);
  assert.equal(h.debug().emptyHook.chochin, hookAfterFirst, "a duplicate id does not re-empty a different hook");
  assert.equal(h.debug().emptyHook.state, "empty", "the hook stays empty, not re-triggered");
  // A stale outcome (revision at/below the watermark) is ignored.
  h.observe(pose({ recent_outcomes: [divert, outcome({ id: "out:1:29", action: "STAGE_COMPLETE", revision: 29 })] }), 20);
  assert.equal(h.debug().processed, 1, "a stale revision past the watermark is not processed");
});

test("a fresh diversion after a replacement empties a (possibly new) hook again", () => {
  const h = harness();
  h.observe(pose({ recent_outcomes: [outcome({ id: "out:1:40", action: "DIVERTED_SHIPMENT", delay_ms: 60_000, revision: 40 })] }), 0);
  assert.equal(h.at(0).emptyHook.state, "empty");
  h.observe(pose({ recent_outcomes: [outcome({ id: "out:1:41", action: "STAGE_COMPLETE", revision: 41 })] }), 10);
  h.settle(10 + 2500);
  assert.equal(h.debug().emptyHook.state, "filled");
  h.observe(pose({ recent_outcomes: [outcome({ id: "out:1:42", action: "DIVERTED_SHIPMENT", delay_ms: 60_000, revision: 42 })] }), 2600);
  assert.equal(h.at(2600).emptyHook.state, "empty", "a new diversion empties a hook again");
});

test("the empty hook is deterministic per world seed (same diversion, same hook, across reloads)", () => {
  const a = harness(), b = harness();
  const divert = outcome({ id: "out:1:50", action: "DIVERTED_SHIPMENT", delay_ms: 60_000, revision: 50 });
  a.observe(pose({ recent_outcomes: [divert] }), 0);
  b.observe(pose({ recent_outcomes: [divert] }), 0);
  assert.equal(a.at(0).emptyHook.chochin, b.at(0).emptyHook.chochin,
    "the same diversion + seed always empties the same hook");
});

// ---------------------------------------------------------------------------
// Work item 3 — clear transient loads smoothly; leave a specific repair visible
// after a later visit (the durable splice is deterministic from the seam id).
// ---------------------------------------------------------------------------

test("the durable splice persists across a reload and is deterministic from the seam", () => {
  const scar = { id: "scar:1:60", revision: 60, weather: "STORM", bay: "PLANK_CROSSING", seam: "seam-60" };
  const cleared = pose({ last_scar: scar, phase: "WORKING", stage: { index: 3, name: "CROSSING", work: 720, target: 720 } });
  const a = harness(), b = harness();
  // First visit: install directly on the cleared site (a returning observer).
  a.observe(cleared, 0);
  const sa = a.settle(500);
  assert.equal(sa.brace.visible, true, "the lashed splice is visible");
  assert.equal(sa.brace.seam, "seam-60");
  assert.equal(sa.arrival.complete, true, "a returning observer sees the aftermath, not a replay");
  // Second visit (a fresh machine = a reload): the SAME seam → the SAME seed.
  b.observe(cleared, 0);
  const sb = b.settle(500);
  assert.equal(sb.brace.seed, sa.brace.seed, "the splice seed is deterministic from the seam id alone");
  assert.deepEqual(sa.brace, sb.brace, "a later visit shows the identical durable repair");
});

test("a returning observer mid-clearance stays dark until the arrival settles (no load-in relight)", () => {
  const h = harness();
  // Install directly on a site whose scar exists but whose arrival has NOT settled.
  h.observe(pose({
    phase: "REPAIRING", stage: { index: 3, name: "CROSSING", work: 0, target: 720 },
    repair: { work: 0, target: 360, weather: "STORM", bay: "PLANK_CROSSING" },
    affected: { bay: "PLANK_CROSSING", reason: "STORM", phase: "REPAIRING", seam: null },
    last_scar: { id: "scar:1:70", revision: 70, weather: "STORM", bay: "PLANK_CROSSING", seam: "seam-70" },
  }), 0);
  const s = h.at(0);
  assert.equal(s.brace.visible, true);
  // The site is still a confirmed storm → furl up, light down (snapped, not eased in).
  assert.ok(s.furl > 0.9, "the furl snaps to its target on install (no load-in storm)");
  assert.ok(s.bayLight < 0.1, "the light stays down while the storm is confirmed");
});

// ---------------------------------------------------------------------------
// Theme / site swaps mid-repair, reset, and the debug contract.
// ---------------------------------------------------------------------------

test("a site swap mid-repair re-installs and snaps (no replay of the old site)", () => {
  const h = harness();
  h.observe(pose({ site_id: "garden:1337", phase: "REPAIRING", stage: { index: 3, name: "CROSSING", work: 0, target: 720 },
    repair: { work: 0, target: 360, weather: "STORM", bay: "PLANK_CROSSING" },
    affected: { bay: "PLANK_CROSSING", reason: "STORM", phase: "REPAIRING", seam: null },
    recent_outcomes: [outcome({ id: "out:1:11", action: "DIVERTED_SHIPMENT", delay_ms: 60_000, revision: 11 })] }), 0);
  assert.equal(h.at(0).emptyHook.state, "empty", "the first site's diversion empties a hook");
  // Swap to a different site that is mid-repair elsewhere.
  h.observe(pose({ site_id: "garden:9999", phase: "REPAIRING", stage: { index: 4, name: "ROOF", work: 0, target: 1440 },
    repair: { work: 0, target: 360, weather: "STORM", bay: "COPPER_ROOF" },
    affected: { bay: "COPPER_ROOF", reason: "STORM", phase: "REPAIRING", seam: null } }), 500);
  const s = h.at(500);
  assert.equal(s.siteId, "garden:9999");
  assert.equal(s.bay, "COPPER_ROOF");
  assert.equal(s.emptyHook.state, "idle", "the new site starts with clean hooks (no stale empty hook)");
  assert.equal(h.debug().processed, 0, "the new site starts with a clean outcome watermark");
});

test("reset stands the machine down; a null pose ignores and resets", () => {
  const h = harness();
  h.observe(pose(), 0);
  h.weather("STORM", 0);
  h.settle(500);
  h.m.reset();
  const s = h.at(500);
  assert.equal(s.active, false);
  assert.equal(s.furl, 0);
  assert.equal(s.wetBark, 0);
  // A null pose is ignored and resets the install.
  h.observe(pose(), 600);
  assert.equal(h.at(600).active, true);
  h.observe(null, 700);
  assert.equal(h.at(700).active, false);
});

test("an invalid pose shape is ignored (never crashes, never activates)", () => {
  const h = harness();
  const r1 = h.observe({ site_id: 42 }, 0);        // non-string site_id
  assert.equal(r1.ignored, true);
  const r2 = h.observe({ site_id: "garden:1337" }, 0); // missing everything else
  assert.equal(r2.ignored, undefined);              // a valid site_id installs
  assert.equal(h.at(0).active, true);
});

// ---------------------------------------------------------------------------
// Easing contract — DT_MAX parity + reduced motion.
// ---------------------------------------------------------------------------

test("a huge clock jump is clamped to DT_MAX (parity: garden-sequence sample dt cap)", () => {
  const h = harness();
  h.observe(pose(), 0);                     // install, furl target 0
  h.observe(pose({ phase: "REPAIRING", stage: { index: 3, name: "CROSSING", work: 0, target: 720 },
    repair: { work: 0, target: 360, weather: "STORM", bay: "PLANK_CROSSING" },
    affected: { bay: "PLANK_CROSSING", reason: "STORM", phase: "REPAIRING", seam: null } }), 0);
  // One sample after a 100s jump: dt clamps to 400, so furl advances only by
  // approach(0 → 1, dt=400, tau=320) — NOT to the target.
  const s = h.at(100_000);
  const expected = 1 - Math.exp(-400 / 320); // approach with the clamped dt
  assert.ok(Math.abs(s.furl - expected) < 1e-6,
    `furl advances by the clamped dt (got ${s.furl}, expected ${expected})`);
  assert.ok(s.furl < 0.99, "a single clamped step does not snap to the target");
});

test("reduced motion collapses every ease (no sustained animation)", () => {
  const h = harness(true);
  h.observe(pose(), 0);
  h.observe(pose({ phase: "REPAIRING", stage: { index: 3, name: "CROSSING", work: 0, target: 720 },
    repair: { work: 0, target: 360, weather: "STORM", bay: "PLANK_CROSSING" },
    affected: { bay: "PLANK_CROSSING", reason: "STORM", phase: "REPAIRING", seam: null } }), 0);
  h.weather("SNOW", 0);
  const s = h.settle(400);
  assert.ok(s.furl > 0.9, "reduced motion reaches the furl target almost immediately");
  assert.ok(s.snowBend > 0.5, "reduced motion reaches the snow load quickly");
});

test("the debug probe reports the full surface set", () => {
  const h = harness();
  h.observe(pose(), 0);
  h.weather("RAIN", 0);
  h.settle(500);
  const d = h.debug();
  for (const k of ["installed", "siteId", "phase", "stageIdx", "bay", "prepKind", "furl", "bayLight",
    "wetBark", "snowBend", "petalCatch", "amberPools", "prepProgress", "arrival", "emptyHook", "brace", "processed", "localKey"]) {
    assert.ok(k in d, `debug() must report ${k}`);
  }
  assert.equal(d.installed, true);
  assert.equal(d.localKey, "RAIN");
});