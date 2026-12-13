// worm#181 (I4): storm shutdown, rival diversion and lasting repair — pure
// weather-bay response tests. No DOM, no WebGL, no clock — every timestamp is
// injected. These lock the acceptance contract from the issue: the causal
// chain on one bay (rain sheeting → snow clearance → storm shutdown → stays on
// confirmed damage → clearance arrival → lasting brace), the rival's misrouted
// sign trial corrected on the next delivery, the two-layer separation (short-
// lived local surfaces vs persistent server work state), rapid front changes,
// old event IDs, no worker present, reduced motion and exit mid-lift. Parity
// constants mirror src/landmark.rs cyber_profile v2 + the #176 outcome ring.
// Scenery only — nothing here reads or feeds gameplay state.
import test from "node:test";
import assert from "node:assert/strict";
import {
  createWorksWeather,
  WEATHER_RESPONSES,
  LOCAL_RESPONSE_KINDS,
} from "../src/works-weather.js";
import { WEATHER_REGISTRY } from "../src/data.js";

// ---------------------------------------------------------------------------
// Parity anchors. The weather registry is read from its SOURCE OF TRUTH
// (ui/src/data.js) so the coverage assertion auto-detects future additions
// (worm#221 added no new key, but a later front would redden this test). BAYS
// mirrors src/landmark.rs cyber_profile v2; the server-front split below
// mirrors the Rust FrontWeather enum (not importable from JS — documented).
// ---------------------------------------------------------------------------
const BAYS = ["WORK_DECK", "CORE_WEST", "CORE_EAST", "BRIDGE_SPAN", "CROWN", "GLAZING"];
const REGISTRY_KEYS = Object.keys(WEATHER_REGISTRY);

/** A validated-shape landmark pose with the #177 weather-bay fields. */
function pose(over = {}) {
  return {
    version: 2, profile: "CYBER", site_id: "cyber:1337",
    phase: "WORKING", cycle: 1, revision: 0, pieces: 0,
    stage: { index: 0, name: "FOUNDATION", work: 0, target: 1440 },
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

/** Test harness: injected clock, bounded-step easing convergence (parity:
 *  works-sequence.test.mjs). sample() alone converges the easing. */
function harness(rm = false) {
  const m = createWorksWeather({ seed: 1337, reducedMotion: () => rm });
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
// documented neutral fallback. Nothing falls through implicitly.
// ---------------------------------------------------------------------------

test("the response table maps every registry entry explicitly (scoped or neutral)", () => {
  const keys = Object.keys(WEATHER_RESPONSES);
  assert.deepEqual([...keys].sort(), [...REGISTRY_KEYS].sort(),
    "every WEATHER_REGISTRY entry must have an explicit mapping");
  for (const key of keys) {
    const entry = WEATHER_RESPONSES[key];
    // Every entry carries a human rationale — the "documented neutral
    // fallback" for atmosphere-only keys lives in this note.
    assert.ok(entry && typeof entry.note === "string" && entry.note.length > 0,
      `${key} must carry a human rationale`);
    assert.ok(Array.isArray(entry.local), `${key}.local must be an array`);
    for (const k of entry.local) {
      assert.ok(LOCAL_RESPONSE_KINDS.includes(k), `${key} drives an unknown kind: ${k}`);
    }
  }
  // The 9 server fronts carry a documented server consequence; the 7
  // atmosphere-only keys never fabricate one.
  const serverFronts = ["RAIN", "SNOW", "SNOWSTORM", "STORM", "HURRICANE", "PETALS", "ASHFALL", "WETFOG", "LAVARAIN"];
  for (const key of serverFronts) {
    assert.ok(WEATHER_RESPONSES[key].server, `${key} (a server front) must document its server consequence`);
  }
  for (const key of ["CLEAR", "FOG", "EERIE", "EMBERFALL", "FIREFLIES", "AURORA", "METEORS"]) {
    assert.equal(WEATHER_RESPONSES[key].server, null, `${key} is atmosphere-only — no fabricated server state`);
  }
  // Distinct covers: hot fallout (hot_cover) vs harmless deposit (quiet_sweep).
  assert.ok(WEATHER_RESPONSES.ASHFALL.local.includes("hot_cover"), "ashfall is a hot cover");
  assert.ok(WEATHER_RESPONSES.LAVARAIN.local.includes("hot_cover"), "lava rain is a hot cover");
  assert.ok(WEATHER_RESPONSES.EMBERFALL.local.includes("hot_cover"), "emberfall is a hot cover");
  assert.ok(WEATHER_RESPONSES.PETALS.local.includes("quiet_sweep"), "petals are a quiet sweep");
  assert.ok(!WEATHER_RESPONSES.PETALS.local.includes("hot_cover"), "petals are never a hot cover");
});

test("the module is pure: deterministic, no RNG, no clock drift", () => {
  // Two machines fed the identical sequence produce byte-identical samples.
  const a = harness(), b = harness();
  const p = pose({ phase: "REPAIRING", repair: { work: 100, target: 360, weather: "STORM", bay: "CORE_WEST" },
    affected: { bay: "CORE_WEST", reason: "STORM", phase: "REPAIRING", seam: null } });
  a.observe(p, 0); a.weather("STORM", 0);
  b.observe(p, 0); b.weather("STORM", 0);
  for (let t = 100; t <= 2000; t += 100) { a.settle(t); b.settle(t); }
  assert.deepEqual(a.at(2000), b.at(2000), "identical input ⇒ identical output");
  // No Date.now / Math.random usage is reachable: sampling twice at the same
  // clock is stable (no hidden clock reads).
  const s1 = a.at(2000), s2 = a.at(2000);
  assert.equal(s1.shutdown, s2.shutdown);
});

// ---------------------------------------------------------------------------
// Work item 1 — the causal chain on one bay.
// ---------------------------------------------------------------------------

test("clear → rain sheeting and guide lamps on the affected bay", () => {
  const h = harness();
  h.observe(pose({ affected: { bay: "GLAZING", reason: "RAIN", phase: "WORKING", seam: null } }), 0);
  h.weather("RAIN", 0);
  let s = h.settle(1500);
  assert.ok(s.sheeting > 0.9, "rain sheets the bay");
  assert.ok(s.lamps > 0.9, "guide lamps come on");
  assert.equal(s.bay, "GLAZING");
  // The atmosphere clears: the local surfaces fade, never persist.
  h.weather("CLEAR", 1500);
  s = h.settle(3000);
  assert.ok(s.sheeting < 0.1, "sheeting fades when the rain stops");
  assert.ok(s.lamps < 0.1, "lamps fade when the rain stops");
});

test("snow clearance: THAW prep recedes the snow cap", () => {
  const h = harness();
  h.observe(pose({
    phase: "WORKING",
    prep: { weather: "SNOW", kind: "THAW", ms_done: 0, target_ms: 30_000 },
    affected: { bay: "CORE_EAST", reason: "SNOW", phase: "WORKING", seam: null },
  }), 0);
  h.weather("SNOW", 0);
  let s = h.settle(1000);
  assert.ok(s.snowCap > 0.5, "snow caps the exposed bay");
  assert.equal(s.prepKind, "THAW");
  // The server charges the thaw: the cap recedes with prep progress.
  h.observe(pose({
    phase: "WORKING",
    prep: { weather: "SNOW", kind: "THAW", ms_done: 30_000, target_ms: 30_000 },
    affected: { bay: "CORE_EAST", reason: "SNOW", phase: "WORKING", seam: null },
  }), 1000);
  h.weather("CLEAR", 1000);
  s = h.settle(3000);
  assert.ok(s.snowCap < 0.15, "the thaw clears the cap");
});

test("storm shutdown: hook stows, bay goes dark, crew retreats (phase REPAIRING)", () => {
  const h = harness();
  h.observe(pose({
    phase: "REPAIRING",
    repair: { work: 0, target: 360, weather: "STORM", bay: "BRIDGE_SPAN" },
    affected: { bay: "BRIDGE_SPAN", reason: "STORM", phase: "REPAIRING", seam: null },
  }), 0);
  h.weather("STORM", 0);
  let s = h.settle(2000);
  assert.ok(s.shutdown > 0.95, "the storm shuts the bay down");
  assert.ok(s.bayLight < 0.05, "the bay goes dark");
  assert.ok(s.sheeting > 0.9, "storm sheets the bay");
  // Stays lash on confirmed damage to the EXPOSED bay.
  assert.ok(s.stays > 0.9, "stays on confirmed damage");
  assert.equal(s.stayBay, "BRIDGE_SPAN");
});

test("exposed cladding goes to stays ONLY on confirmed damage (sheltered deck never stayed)", () => {
  // WORK_DECK is sheltered — never exposed, never stayed even under repair.
  const h = harness();
  h.observe(pose({
    phase: "REPAIRING",
    repair: { work: 0, target: 360, weather: "HURRICANE", bay: "WORK_DECK" },
    affected: { bay: "WORK_DECK", reason: "HURRICANE", phase: "REPAIRING", seam: null },
  }), 0);
  let s = h.settle(2000);
  assert.equal(s.stayBay, null, "the sheltered staging deck is never stayed");
  assert.ok(s.stays < 0.05, "no stays on the sheltered deck");
  // An exposed bay under confirmed repair IS stayed.
  const h2 = harness();
  h2.observe(pose({
    phase: "REPAIRING",
    repair: { work: 0, target: 360, weather: "HURRICANE", bay: "CROWN" },
    affected: { bay: "CROWN", reason: "HURRICANE", phase: "REPAIRING", seam: null },
  }), 0);
  s = h2.settle(2000);
  assert.equal(s.stayBay, "CROWN");
  assert.ok(s.stays > 0.9, "exposed cladding is stayed on confirmed damage");
});

test("hot fallout (ASHFALL) shields then CLEANs; harmless deposit (PETALS) sweeps quietly", () => {
  const h = harness();
  h.observe(pose({
    phase: "WORKING",
    prep: { weather: "ASHFALL", kind: "CLEAN", ms_done: 0, target_ms: 30_000 },
    affected: { bay: "CORE_WEST", reason: "ASHFALL", phase: "WORKING", seam: null },
  }), 0);
  h.weather("ASHFALL", 0);
  let s = h.settle(1000);
  assert.ok(s.hotCover > 0.7, "ashfall lays a hot cover");
  assert.ok(!s.quietSweep.fired, "ashfall is not a quiet petal sweep");
  // CLEAN prep charges → the cover recedes and the quiet sweep runs. The
  // local hot cover is a transient of FALLING ash: it only clears when the
  // front passes (the two layers agree on when the deposit stops).
  h.observe(pose({
    phase: "WORKING",
    prep: { weather: "ASHFALL", kind: "CLEAN", ms_done: 30_000, target_ms: 30_000 },
    affected: { bay: "CORE_WEST", reason: "ASHFALL", phase: "WORKING", seam: null },
  }), 1000);
  h.weather("CLEAR", 1000); // the ash front has passed — no more hot deposit
  s = h.settle(3000);
  assert.ok(s.hotCover < 0.15, "the clean sweep recedes the hot cover");
  assert.ok(s.cleanSweep.fired, "the CLEAN prep runs its quiet sweep");

  // PETALS: a quiet sweep settles the harmless deposit, never a hot cover.
  const h2 = harness();
  h2.observe(pose(), 0);
  h2.weather("PETALS", 0);
  s = h2.settle(2000);
  assert.ok(s.quietSweep.fired, "petals settle with a quiet sweep");
  assert.ok(s.quietSweep.progress > 0.5, "the quiet sweep progresses");
  assert.ok(s.hotCover < 0.05, "petals are never a hot cover");
  // The sweep clears when the petals stop.
  h2.weather("CLEAR", 2000);
  s = h2.settle(4000);
  assert.ok(!s.quietSweep.fired, "the quiet sweep clears with the deposit");
});

// ---------------------------------------------------------------------------
// Work item 2 — clearance arrival, rival diversion, lasting repair.
// ---------------------------------------------------------------------------

test("clearance: a HERO safety line / KEEPER splice arrives BEFORE the light returns", () => {
  // HERO → SAFETY_LINE. The scar appears at clearance; the light stays dark
  // until the arrival settles.
  const h = harness();
  // During the storm (dark, shut down).
  h.observe(pose({
    phase: "REPAIRING", revision: 1,
    repair: { work: 0, target: 360, weather: "STORM", bay: "CORE_EAST" },
    affected: { bay: "CORE_EAST", reason: "STORM", phase: "REPAIRING", seam: null },
  }), 0);
  h.settle(1500);
  // Clearance: the scar is assigned, a COMPLETED_REPAIR outcome by a HERO.
  h.observe(pose({
    phase: "WORKING", revision: 2,
    last_scar: { id: "scar:1:2", weather: "STORM", cycle: 1, revision: 2, bay: "CORE_EAST", seam: "seam:1:2" },
    affected: { bay: "CORE_EAST", reason: "STORM", phase: "WORKING", seam: "seam:1:2" },
    recent_outcomes: [outcome({ id: "out:1:2", action: "COMPLETED_REPAIR", archetype: "HERO", revision: 2, change_id: "chg:1:2:repair" })],
  }), 1500);
  let s = h.at(1500);
  assert.equal(s.arrival.kind, "SAFETY_LINE", "a HERO arrives with a safety line");
  assert.equal(s.arrival.archetype, "HERO");
  assert.equal(s.arrival.outcomeId, "out:1:2", "the arrival honors the actual outcome id");
  assert.ok(!s.arrival.complete, "the arrival is still settling");
  assert.ok(s.bayLight < 0.2, "the light has NOT returned yet");
  // After the arrival settles, the light returns.
  s = h.settle(5000);
  assert.ok(s.arrival.complete, "the arrival settles");
  assert.ok(s.bayLight > 0.9, "the light returns after the arrival");
  // The durable brace is placed and recognizable.
  assert.ok(s.brace.visible, "the lasting repair seam is visible");
  assert.equal(s.brace.seam, "seam:1:2");
  assert.equal(s.brace.bay, "CORE_EAST");
});

test("clearance: a KEEPER arrives with a diagonal splice; no cast settles as BRACE_ONLY", () => {
  const h = harness();
  h.observe(pose({ phase: "REPAIRING", revision: 1,
    repair: { work: 0, target: 360, weather: "STORM", bay: "CROWN" },
    affected: { bay: "CROWN", reason: "STORM", phase: "REPAIRING", seam: null } }), 0);
  h.settle(1500);
  h.observe(pose({ phase: "WORKING", revision: 2,
    last_scar: { id: "scar:1:2", weather: "STORM", cycle: 1, revision: 2, bay: "CROWN", seam: "seam:1:2" },
    affected: { bay: "CROWN", reason: "STORM", phase: "WORKING", seam: "seam:1:2" },
    recent_outcomes: [outcome({ id: "out:1:2", action: "COMPLETED_REPAIR", archetype: "KEEPER", revision: 2 })] }), 1500);
  let s = h.settle(5000);
  assert.equal(s.arrival.kind, "DIAGONAL_SPLICE", "a KEEPER arrives with a diagonal splice");

  // No eligible cast (empty ring) → BRACE_ONLY, never a fabricated role.
  const h2 = harness();
  h2.observe(pose({ phase: "REPAIRING", revision: 1,
    repair: { work: 0, target: 360, weather: "STORM", bay: "CROWN" },
    affected: { bay: "CROWN", reason: "STORM", phase: "REPAIRING", seam: null } }), 0);
  h2.settle(1500);
  h2.observe(pose({ phase: "WORKING", revision: 2,
    last_scar: { id: "scar:1:2", weather: "STORM", cycle: 1, revision: 2, bay: "CROWN", seam: "seam:1:2" },
    affected: { bay: "CROWN", reason: "STORM", phase: "WORKING", seam: "seam:1:2" },
    recent_outcomes: [] }), 1500);
  s = h2.settle(5000);
  assert.equal(s.arrival.kind, "BRACE_ONLY", "no cast ⇒ the brace settles alone");
  assert.equal(s.arrival.archetype, "", "no fabricated archetype");
  assert.ok(s.bayLight > 0.9, "the light still returns after a brace-only settle");
});

test("a stale COMPLETED_REPAIR from an earlier clearance is never replayed", () => {
  const h = harness();
  // First clearance (cycle 1) with a HERO.
  h.observe(pose({ phase: "REPAIRING", revision: 1,
    repair: { work: 0, target: 360, weather: "STORM", bay: "CROWN" },
    affected: { bay: "CROWN", reason: "STORM", phase: "REPAIRING", seam: null } }), 0);
  h.settle(1000);
  h.observe(pose({ phase: "WORKING", revision: 2,
    last_scar: { id: "scar:1:2", weather: "STORM", cycle: 1, revision: 2, bay: "CROWN", seam: "seam:1:2" },
    affected: { bay: "CROWN", reason: "STORM", phase: "WORKING", seam: "seam:1:2" },
    recent_outcomes: [outcome({ id: "out:1:2", action: "COMPLETED_REPAIR", archetype: "HERO", revision: 2 })] }), 1000);
  h.settle(4000);
  // A LATER revision bumps (a stage completion) but no new scar: the arrival
  // must NOT re-fire from the stale revision-2 COMPLETED_REPAIR.
  const before = h.at(4000);
  h.observe(pose({ phase: "WORKING", revision: 3,
    last_scar: { id: "scar:1:2", weather: "STORM", cycle: 1, revision: 2, bay: "CROWN", seam: "seam:1:2" },
    affected: { bay: "CROWN", reason: null, phase: "WORKING", seam: "seam:1:2" },
    recent_outcomes: [
      outcome({ id: "out:1:2", action: "COMPLETED_REPAIR", archetype: "HERO", revision: 2 }),
      outcome({ id: "out:1:3", action: "STAGE_COMPLETE", archetype: "HERO", revision: 3 }),
    ] }), 4000);
  const after = h.at(4000);
  assert.equal(after.arrival.kind, before.arrival.kind, "no new clearance ⇒ no new arrival");
  assert.equal(after.arrival.outcomeId, "out:1:2", "the arrival stays pinned to the original clearance");
});

test("rival diversion: a DIVERTED_SHIPMENT misroutes one sign trial, corrected on the next delivery", () => {
  const h = harness();
  h.observe(pose({ affected: { bay: "BRIDGE_SPAN", reason: null, phase: "WORKING", seam: null } }), 0);
  // The VILLAIN diverts one decorative shipment (Stage trigger, capped delay).
  h.observe(pose({
    affected: { bay: "BRIDGE_SPAN", reason: null, phase: "WORKING", seam: null },
    recent_outcomes: [outcome({ id: "out:1:1", action: "DIVERTED_SHIPMENT", archetype: "VILLAIN", revision: 1, delay_ms: 90_000, change_id: "chg:1:1:stage" })],
  }), 0);
  let s = h.at(0);
  assert.equal(s.signTrial.state, "misrouted", "the diversion misroutes the sign trial");
  assert.equal(s.signTrial.outcomeId, "out:1:1");
  assert.ok(s.signTrial.wrongBay, "a deterministic misroute target is chosen");
  assert.notEqual(s.signTrial.wrongBay, "BRIDGE_SPAN", "the misroute is NOT the delivery bay");
  assert.notEqual(s.signTrial.wrongBay, "WORK_DECK", "the misroute never targets the sheltered deck");
  assert.ok(BAYS.includes(s.signTrial.wrongBay), "the misroute targets a real bay");
  assert.ok(s.signTrial.tilt > 0.9, "the misrouted sign hangs out of level");
  // The misroute is deterministic (same outcome id ⇒ same wrong bay).
  const wrong1 = s.signTrial.wrongBay;
  // The NEXT delivery (a stage completion) visibly corrects it.
  h.observe(pose({
    affected: { bay: "BRIDGE_SPAN", reason: null, phase: "WORKING", seam: null },
    recent_outcomes: [
      outcome({ id: "out:1:1", action: "DIVERTED_SHIPMENT", archetype: "VILLAIN", revision: 1, delay_ms: 90_000 }),
      outcome({ id: "out:1:2", action: "STAGE_COMPLETE", archetype: "HERO", revision: 2, change_id: "chg:1:2:stage" }),
    ],
  }), 0);
  s = h.at(0);
  assert.equal(s.signTrial.state, "correcting", "the next delivery corrects the misroute");
  assert.ok(s.signTrial.correctProgress < 0.5, "the correction eases in");
  s = h.settle(3000);
  assert.equal(s.signTrial.state, "delivered", "the sign trial is delivered");
  assert.equal(s.signTrial.wrongBay, null, "the misroute is cleared");
  assert.ok(s.signTrial.tilt < 0.1, "the sign hangs level again");
  assert.equal(s.signTrial.bay, "BRIDGE_SPAN");
  void wrong1;
});

test("a re-polled ring and old event IDs never re-fire (stale + duplicate guards)", () => {
  const h = harness();
  const ring = [outcome({ id: "out:1:1", action: "DIVERTED_SHIPMENT", archetype: "VILLAIN", revision: 1, delay_ms: 90_000 })];
  const p = pose({ recent_outcomes: ring });
  h.observe(p, 0); // install: the ring is processed silently, the sign misroutes
  assert.equal(h.at(0).signTrial.state, "misrouted");
  const firstOutcomeId = h.at(0).signTrial.outcomeId;
  // Re-poll the SAME pose reference → the duplicate guard short-circuits.
  const ev = h.observe(p, 100);
  assert.equal(ev.duplicate, true, "an identical pose reference is a no-op");
  // A NEW pose object carrying the SAME (already-processed) ring → the outcome
  // id is seen; it must not re-fire or regress.
  const ev2 = h.observe(pose({ recent_outcomes: [...ring] }), 200);
  assert.ok(!ev2.diverted, "an already-processed outcome id never re-fires");
  assert.equal(h.at(200).signTrial.outcomeId, firstOutcomeId);
  // Raise the revision watermark with a high-revision outcome.
  h.observe(pose({
    revision: 5,
    recent_outcomes: [outcome({ id: "out:1:5", action: "STAGE_COMPLETE", archetype: "HERO", revision: 5 })],
  }), 300);
  // A genuinely NEW id carrying an OLD revision (2 ≤ watermark 5) is stale.
  const ev3 = h.observe(pose({
    revision: 6,
    recent_outcomes: [outcome({ id: "out:1:9", action: "STAGE_COMPLETE", archetype: "HERO", revision: 2 })],
  }), 400);
  assert.ok(!ev3.delivered, "a stale (old-revision) outcome never fires");
});

test("the seam is recognizable after reload: re-hydration snaps to the same brace", () => {
  // First visit: the storm clears, the brace is placed.
  const h1 = harness();
  h1.observe(pose({ phase: "REPAIRING", revision: 1,
    repair: { work: 0, target: 360, weather: "HURRICANE", bay: "GLAZING" },
    affected: { bay: "GLAZING", reason: "HURRICANE", phase: "REPAIRING", seam: null } }), 0);
  h1.settle(1000);
  h1.observe(pose({ phase: "WORKING", revision: 2,
    last_scar: { id: "scar:1:2", weather: "HURRICANE", cycle: 1, revision: 2, bay: "GLAZING", seam: "seam:1:2" },
    affected: { bay: "GLAZING", reason: "HURRICANE", phase: "WORKING", seam: "seam:1:2" },
    recent_outcomes: [outcome({ id: "out:1:2", action: "COMPLETED_REPAIR", archetype: "HERO", revision: 2 })] }), 1000);
  const s1 = h1.settle(5000);
  // A LATER visit (fresh machine = a reload): the brace snaps to the SAME
  // seam/seed with no replay (arrival already complete, light on).
  const h2 = harness();
  h2.observe(pose({ phase: "WORKING", revision: 2,
    last_scar: { id: "scar:1:2", weather: "HURRICANE", cycle: 1, revision: 2, bay: "GLAZING", seam: "seam:1:2" },
    affected: { bay: "GLAZING", reason: "HURRICANE", phase: "WORKING", seam: "seam:1:2" },
    recent_outcomes: [outcome({ id: "out:1:2", action: "COMPLETED_REPAIR", archetype: "HERO", revision: 2 })] }), 0);
  const s2 = h2.at(0); // snapped on install — no ease-in
  assert.ok(s2.brace.visible, "the brace is recognizable after reload");
  assert.equal(s2.brace.seam, s1.brace.seam, "the same repair seam");
  assert.equal(s2.brace.seed, s1.brace.seed, "the same deterministic placement seed");
  assert.equal(s2.brace.bay, "GLAZING");
  assert.ok(s2.arrival.complete, "the arrival is not replayed on re-hydration");
  assert.ok(s2.bayLight > 0.9, "the light is on immediately (no load-in storm)");
});

// ---------------------------------------------------------------------------
// Work item 3 — the two-layer separation + edge cases.
// ---------------------------------------------------------------------------

test("a past front's aftermath shows WITHOUT a live storm; local weather alone never damages", () => {
  const h = harness();
  // A scar from a past front, clear skies now (no live storm).
  h.observe(pose({ phase: "WORKING", revision: 2,
    last_scar: { id: "scar:1:2", weather: "STORM", cycle: 1, revision: 2, bay: "CORE_WEST", seam: "seam:1:2" },
    affected: { bay: "CORE_WEST", reason: null, phase: "WORKING", seam: "seam:1:2" } }), 0);
  h.weather("CLEAR", 0);
  const s = h.settle(2000);
  assert.ok(s.brace.visible, "the physical aftermath (brace) shows");
  assert.equal(s.shutdown, 0, "no live storm — the bay is not shut down");
  assert.ok(s.bayLight > 0.9, "the bay is lit under clear skies");
  // Local weather churn alone never creates a scar / damage.
  h.weather("STORM", 2000);
  h.settle(4000);
  h.weather("HURRICANE", 4000);
  h.settle(6000);
  h.weather("CLEAR", 6000);
  const s2 = h.settle(8000);
  assert.equal(s2.brace.id, "scar:1:2", "local weather never adds a scar");
  assert.equal(s2.shutdown, 0, "local weather never forces a server shutdown");
  assert.equal(s2.phase, "WORKING", "the phase is the server's, not the local weather's");
});

test("rapid front changes stay bounded and converge (no NaN, no stuck surface)", () => {
  const h = harness();
  const fronts = ["RAIN", "STORM", "SNOW", "SNOWSTORM", "LAVARAIN", "ASHFALL", "PETALS", "WETFOG", "HURRICANE", "CLEAR"];
  let t = 0;
  h.observe(pose(), 0);
  for (const key of fronts) {
    h.weather(key, t);
    // A pose churn interleaved (phase/repair flips) to stress the easing.
    h.observe(pose({ phase: key === "CLEAR" ? "WORKING" : "REPAIRING",
      repair: key === "CLEAR" ? null : { work: 10, target: 360, weather: key, bay: "CORE_EAST" },
      affected: { bay: "CORE_EAST", reason: key === "CLEAR" ? null : key, phase: key === "CLEAR" ? "WORKING" : "REPAIRING", seam: null } }), t);
    t += 250;
    const s = h.at(t);
    for (const v of [s.shutdown, s.bayLight, s.sheeting, s.lamps, s.snowCap, s.hotCover, s.stays, s.prepProgress]) {
      assert.ok(Number.isFinite(v) && v >= 0 && v <= 1, `${key}: surface must stay bounded [0,1], got ${v}`);
    }
  }
  // Settling on CLEAR converges every surface to its rest target.
  const rest = h.settle(t + 8000);
  assert.ok(rest.sheeting < 0.1 && rest.lamps < 0.1 && rest.snowCap < 0.1 && rest.hotCover < 0.1,
    "all local surfaces converge to rest under clear skies");
});

test("no worker present: empty ring ⇒ idle sign trial, brace-only clearance", () => {
  const h = harness();
  h.observe(pose(), 0);
  let s = h.at(0);
  assert.equal(s.signTrial.state, "idle", "no outcomes ⇒ the sign trial is idle");
  assert.equal(s.signTrial.bay, null);
  assert.ok(!s.arrival.fired, "no clearance yet ⇒ no arrival");
});

test("reduced motion collapses the eases (arrival + sweeps settle fast)", () => {
  const h = harness(true); // reduced motion
  h.observe(pose({ phase: "REPAIRING", revision: 1,
    repair: { work: 0, target: 360, weather: "STORM", bay: "CROWN" },
    affected: { bay: "CROWN", reason: "STORM", phase: "REPAIRING", seam: null } }), 0);
  h.settle(500);
  h.observe(pose({ phase: "WORKING", revision: 2,
    last_scar: { id: "scar:1:2", weather: "STORM", cycle: 1, revision: 2, bay: "CROWN", seam: "seam:1:2" },
    affected: { bay: "CROWN", reason: "STORM", phase: "WORKING", seam: "seam:1:2" },
    recent_outcomes: [outcome({ id: "out:1:2", action: "COMPLETED_REPAIR", archetype: "HERO", revision: 2 })] }), 500);
  // A short settle is enough under reduced motion.
  const s = h.settle(900);
  assert.ok(s.arrival.complete, "reduced motion: the arrival settles without a long ease");
  assert.ok(s.bayLight > 0.9, "reduced motion: the light returns promptly");
});

test("exit mid-lift: a shutdown during the hoist releases cleanly on clearance", () => {
  // The weather module is independent of the hoist (works-sequence owns
  // liftF); it must simply track shutdown and release it on clearance.
  const h = harness();
  h.observe(pose({ phase: "REPAIRING", revision: 1,
    repair: { work: 50, target: 360, weather: "HURRICANE", bay: "BRIDGE_SPAN" },
    affected: { bay: "BRIDGE_SPAN", reason: "HURRICANE", phase: "REPAIRING", seam: null } }), 0);
  let s = h.settle(1500);
  assert.ok(s.shutdown > 0.9, "mid-lift: the storm shuts the bay down");
  // Clearance mid-lift: the shutdown releases, the brace is placed.
  h.observe(pose({ phase: "WORKING", revision: 2,
    last_scar: { id: "scar:1:2", weather: "HURRICANE", cycle: 1, revision: 2, bay: "BRIDGE_SPAN", seam: "seam:1:2" },
    affected: { bay: "BRIDGE_SPAN", reason: "HURRICANE", phase: "WORKING", seam: "seam:1:2" },
    recent_outcomes: [outcome({ id: "out:1:2", action: "COMPLETED_REPAIR", archetype: "KEEPER", revision: 2 })] }), 1500);
  s = h.settle(6000);
  assert.ok(s.shutdown < 0.1, "the shutdown releases on clearance");
  assert.ok(s.arrival.complete, "the keeper's splice arrives");
  assert.ok(s.brace.visible, "the brace survives the mid-lift exit");
});

test("stand-down (null pose) and reset drop all state; a new site re-installs", () => {
  const h = harness();
  h.observe(pose({ phase: "REPAIRING", revision: 1,
    repair: { work: 0, target: 360, weather: "STORM", bay: "CROWN" },
    affected: { bay: "CROWN", reason: "STORM", phase: "REPAIRING", seam: null } }), 0);
  h.settle(1000);
  assert.ok(h.at(1000).shutdown > 0.9);
  // Stand-down: a null pose drops the install.
  h.observe(null, 1000);
  const s = h.at(1000);
  assert.equal(s.active, false, "a null pose stands the machine down");
  assert.equal(s.shutdown, 0);
  // A new site re-installs (snaps) with its own state.
  h.observe(pose({ site_id: "cyber:999", phase: "WORKING", revision: 0,
    affected: { bay: "CORE_WEST", reason: null, phase: "WORKING", seam: null } }), 1000);
  const s2 = h.at(1000);
  assert.equal(s2.active, true);
  assert.equal(s2.siteId, "cyber:999");
  assert.equal(s2.shutdown, 0, "the new site snaps to its own (calm) state");
});

test("the affected bay is validated against the wire vocabulary (never a phantom bay)", () => {
  const h = harness();
  // A bay the wire never named is rejected (bay = null), not guessed.
  h.observe(pose({ affected: { bay: "TEAPOT_DECK", reason: null, phase: "WORKING", seam: null }, bays: [...BAYS] }), 0);
  assert.equal(h.at(0).bay, null, "an un-named bay is never accepted");
  // An empty vocabulary accepts the named bay (parity: no vocabulary to check).
  const h2 = harness();
  h2.observe(pose({ affected: { bay: "CORE_WEST", reason: null, phase: "WORKING", seam: null }, bays: [] }), 0);
  assert.equal(h2.at(0).bay, "CORE_WEST");
});

test("fresh confirmed poses do not reset the surface easing clock", () => {
  const m = createWorksWeather({ seed: 1337 });
  m.observePose(pose(), 0);
  m.sample(0);
  for (let t = 50; t <= 2000; t += 50) {
    m.observePose(pose({ phase: "REPAIRING", revision: 1,
      repair: { work: t / 50, target: 360, weather: "STORM", bay: "CORE_EAST" },
      affected: { bay: "CORE_EAST", reason: "STORM", phase: "REPAIRING", seam: null } }), t);
    m.sample(t);
  }
  const s = m.sample(2000);
  assert.ok(s.shutdown > 0.99, "fresh pose references cannot freeze shutdown");
  assert.ok(s.stays > 0.99, "confirmed damage settles while polls keep arriving");
  assert.ok(s.bayLight < 0.01, "the bay goes dark");
});

test("processed outcome IDs stay bounded to the accepted ring", () => {
  const m = createWorksWeather();
  m.observePose(pose(), 0);
  for (let revision = 1; revision <= 100; revision++) {
    const ring = Array.from({ length: Math.min(4, revision) }, (_, i) => {
      const r = revision - i;
      return outcome({ id: `out:1:${r}`, revision: r });
    }).reverse();
    m.observePose(pose({ revision, recent_outcomes: ring }), revision * 100);
    m.sample(revision * 100);
  }
  assert.equal(m.debug().processed, 4);
  assert.equal(m.observePose(pose({ revision: 100,
    recent_outcomes: [outcome({ id: "out:1:1", revision: 1, action: "DIVERTED_SHIPMENT", delay_ms: 100 })] }), 11000).diverted, undefined,
  "a pruned old outcome cannot replay below the revision watermark");
});

test("the sample is a frozen read-only snapshot", () => {
  const h = harness();
  h.observe(pose({ affected: { bay: "CROWN", reason: null, phase: "WORKING", seam: null } }), 0);
  const s = h.at(0);
  assert.ok(Object.isFrozen(s));
  assert.ok(Object.isFrozen(s.brace));
  assert.ok(Object.isFrozen(s.arrival));
  assert.ok(Object.isFrozen(s.signTrial));
  assert.ok(Object.isFrozen(s.bays));
  assert.throws(() => { s.shutdown = 5; }, TypeError);
  assert.throws(() => { s.brace.seam = "x"; }, TypeError);
});