// worm#179 (I3) — CYBER worksite sequence rig: integration contract.
// The rig must be pose-driven only (no worm input), self-gating on theme +
// arena + a confirmed pose, and must hand the site over cleanly between the
// static I1 art and the animated sequence — exactly one span, one cable, one
// hook on screen at any time. Poses carry the REAL H3 wire shape
// (stage {index,name,work,target}; seating derived from work fraction).
// Run: node ui/test/cyber-works.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

import { createCyberWorksRig } from "../src/rigs/cyber-works.js";
import { WORKS_STAGE_NAMES } from "../src/works-sequence.js";
import { cityWorks } from "../src/decor/cyber.js";

// ---- Stub THREE (same discipline as cyber-arena.test.mjs) -----------------
const vec3 = () => ({ x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } });
class FakeGroup {
  constructor() {
    this.children = [];
    this.name = "";
    this.visible = true;
    this.position = vec3();
    this.rotation = vec3();
    this.scale = { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; }, setScalar(s) { this.x = s; this.y = s; this.z = s; } };
  }
  add(child) { this.children.push(child); return this; }
}
const THREE = {
  Group: FakeGroup,
  DynamicDrawUsage: 35048,
  AdditiveBlending: 2,
  Mesh: class {
    constructor(geo, material) {
      this.material = material;
      this.scale = { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; }, setScalar(s) { this.x = s; this.y = s; this.z = s; } };
      this.position = vec3();
      this.rotation = vec3();
      this.visible = true;
      this.frustumCulled = true;
    }
  },
  InstancedMesh: class {
    constructor(geo, material, count) {
      this.material = material;
      this.count = count;
      this.frustumCulled = true;
      this.instanceMatrix = { setUsage() {}, needsUpdate: false };
      this.instanceColor = null;
    }
    setColorAt() { if (!this.instanceColor) this.instanceColor = { needsUpdate: false }; }
    setMatrixAt() {}
  },
  MeshStandardMaterial: class { constructor(o) { Object.assign(this, o); this.color = fakeColor(o && o.color); } },
  MeshBasicMaterial: class { constructor(o) { Object.assign(this, o); this.color = fakeColor(o && o.color); } },
};

const dummy = {
  position: vec3(),
  rotation: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
  scale: { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; }, setScalar(s) { this.x = s; this.y = s; this.z = s; } },
  updateMatrix() {},
  matrix: {},
};
const tmpColor = { set() { return this; } };

// Minimal material Color behavior: `.set()` accepts a CSS string or numeric
// literal (what the real THREE.Color does). `setHex()` takes a NUMBER only —
// passing a CSS string (the bug this rig had) is rejected, so misuse fails
// tests instead of silently no-oping the way the old bare stub did.
function fakeColor(initial) {
  const c = { r: 1, g: 1, b: 1, hex: initial };
  c.set = (v) => {
    if (typeof v === "number") { c.hex = v; }
    else if (typeof v === "string") { c.hex = parseInt(v.replace("#", ""), 16); }
    else throw new Error("Color.set: unsupported value " + String(v));
    return c;
  };
  c.setHex = (h) => {
    if (typeof h !== "number") throw new Error("Color.setHex expects a numeric hex, got " + String(h));
    c.hex = h; return c;
  };
  // Initialize from the constructor argument if it is a CSS string.
  if (typeof initial === "string") c.set(initial);
  return c;
}

// ---- The art contract, exactly as decor/cyber.js exports it ----------------
const ART = Object.freeze({
  hookRest: Object.freeze({ x: 16.6, y: 6.82, z: -0.5 }),
  yard: Object.freeze({ x: 18.8, y: 0.16, z: 1.4 }),
  seat: Object.freeze({ x: 16.125, y: 4.36, z: -0.5 }),
  hoverY: 4.86,
  girderH: 0.32,
  spanLen: 4.26,
  cableTopY: 7.5,
  liftGap: 0.6,
  tiltMax: 0.055,
  coreBase: -0.5,
  coreHeights: [[2.4, 2.9], [3.2, 3.8], [5.9, 6.8]],
  glazeH: 4.75,
  deckTopY: 2.3,
  cores: [
    Object.freeze({ x: 14.1, z: -0.35, w: 1.1, d: 1.1 }),
    Object.freeze({ x: 18.15, z: -0.65, w: 1.2, d: 1.2 }),
  ],
});
cityWorks.art = ART;
cityWorks.built = true;
const staticMeshes = [];
for (let i = 0; i < 6; i++) {
  const m = { visible: true };
  staticMeshes.push(m);
  cityWorks.meshes.push(m);
}

// ---- Real H3 wire pose shape (landmark-view.js validated pose) ------------
const stage = (index, work, target) => ({ index, name: WORKS_STAGE_NAMES[index], work, target });
// The bay vocabulary the #177 wire carries (parity: src/landmark.rs cyber_profile v2).
const BAYS = ["WORK_DECK", "CORE_WEST", "CORE_EAST", "BRIDGE_SPAN", "CROWN", "GLAZING"];
const pose = (over) => ({
  version: 2,
  profile: "CYBER",
  site_id: "cyber:1337",
  phase: "WORKING",
  cycle: 1,
  stage: stage(0, 0, 1440),
  pieces: 0,
  revision: 0,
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
});
// A #176-shaped bounded outcome (the H4 actor facts the I4 arrival honors).
const outcome = (over) => ({
  id: "out:1:1", action: "STAGE_COMPLETE", detail: "sees the stage through",
  resident_id: 1, resident_name: "Wren", archetype: "HERO",
  change_id: "chg:1:1:stage", cycle: 1, revision: 1, at_ms: 1000, delay_ms: 0,
  ...over,
});

function makeCtx(gameOverrides, ctxOverrides = {}) {
  // Clean slate: the cityWorks singleton is shared across tests — restore
  // the static meshes' visibility before each rig takes the stage.
  for (const m of staticMeshes) m.visible = true;
  const sceneGroups = [];
  const game = {
    env: { theme: "CYBER" },
    sandbox: false,
    seed: 1337,
    landmarkView: null,
    ...gameOverrides,
  };
  const ctx = {
    box: {},
    dummy,
    scene: { add(g) { sceneGroups.push(g); } },
    game,
    tmpColor,
    reducedMotion: () => false,
    ...ctxOverrides,
  };
  const rig = createCyberWorksRig(THREE, ctx);
  return { rig, game, sceneGroups };
}

test("idle without a pose: rig inactive, static I1 look stays on screen", () => {
  const { rig } = makeCtx();
  rig.update(0, 1000);
  assert.equal(rig.debug().active, false);
  assert.equal(rig.group.visible, false);
  assert.equal(rig.debug().staticHidden, false);
  for (const m of staticMeshes) assert.equal(m.visible, true);
});

test("confirmed pose hands the site over: one span, one cable, one hook", () => {
  const { rig, game } = makeCtx({ landmarkView: { pose: () => pose({ stage: stage(1, 800, 1440), pieces: 2 }) } });
  rig.update(0, 1000);
  const d = rig.debug();
  assert.equal(d.active, true);
  assert.equal(d.groupVisible, true);
  assert.equal(d.staticHidden, true);
  // Every static worksite mesh (incl. the crane hook cable + light) is
  // hidden while the sequence runs — the animated parts are the only ones.
  for (const m of staticMeshes) assert.equal(m.visible, false);
  assert.ok(d.partCount > 0, "animated parts exist");
  // Exactly one cable and one hook in the animated group (the static ones
  // are hidden above — no second truss/hook can be on screen).
  const named = (n) => rig.group.children.filter((c) => c.name === n).length;
  assert.equal(named("works-cable"), 1);
  assert.equal(named("works-hook"), 1);
  assert.equal(named("works-span"), 1);
});

test("theme retirement restores the static look and drops sequence state", () => {
  const { rig, game } = makeCtx({ landmarkView: { pose: () => pose({ stage: stage(1, 800, 1440), pieces: 2 }) } });
  rig.update(0, 1000);
  rig.update(0, 1200);
  assert.equal(rig.debug().active, true);
  game.env.theme = "EERIE";
  rig.update(0, 1300);
  const d = rig.debug();
  assert.equal(d.active, false);
  assert.equal(d.staticHidden, false);
  for (const m of staticMeshes) assert.equal(m.visible, true);
  assert.equal(rig.group.visible, false);
  assert.equal(d.seq, null, "sequence state dropped on retirement");
  // Re-entry starts fresh (snaps to the first pose, no stale motion).
  game.env.theme = "CYBER";
  rig.update(0, 2000);
  const d2 = rig.debug();
  assert.equal(d2.active, true);
  assert.equal(d2.seq.phase, "WORKING");
  assert.equal(d2.seq.stageIdx, 1);
});

test("sandbox never drives the sequence even with a pose present", () => {
  const { rig } = makeCtx({
    sandbox: true,
    landmarkView: { pose: () => pose({ stage: stage(2, 400, 720), pieces: 4 }) },
  });
  rig.update(0, 1000);
  assert.equal(rig.debug().active, false);
  for (const m of staticMeshes) assert.equal(m.visible, true);
});

test("the full hoist plays through the rig: lift -> seat -> sweep, seated stays", () => {
  let p = pose();
  const { rig, game } = makeCtx({ landmarkView: { pose: () => p } });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };

  step();
  assert.equal(rig.debug().active, true);
  assert.equal(rig.debug().seq.phase, "WORKING");

  // The lift stage arrives: the crew signals, the cable pays out, the load
  // leaves the yard staging and traverses over the seats.
  p = pose({ stage: stage(2, 60, 720), pieces: 4, revision: 1 });
  for (let i = 0; i < 5; i++) step();
  let d = rig.debug();
  assert.equal(d.seq.crewMode, "lift", "crew on the hoist during the lift stage");
  p = pose({ stage: stage(2, 400, 720), pieces: 4, revision: 1 });
  for (let i = 0; i < 10; i++) step();
  d = rig.debug();
  assert.ok(d.seq.targets.span.y > ART.yard.y, `load rises off the yard staging (y=${d.seq.targets.span.y})`);
  assert.ok(d.seq.targets.span.x < ART.yard.x, "load traverses toward the gap");
  assert.ok(!d.seq.seatConfirmed, "not seated before the descent beat");

  // Descent past the seat line: the load meets both supports, the cable
  // stays taut through the lock beat, and the inspection sweep fires once.
  p = pose({ stage: stage(2, 620, 720), pieces: 4, revision: 1 });
  for (let i = 0; i < 10; i++) step();
  d = rig.debug();
  assert.equal(d.seq.seatConfirmed, true);
  assert.equal(d.seq.seatedOnBoth, true, "the load meets both supports");
  assert.equal(d.seq.sweepFired, true);
  assert.equal(d.seq.sweepMode, "travel");

  // Lock + retract: the cable slackens home to the jib rest, the sweep
  // completes, and the span stays seated.
  p = pose({ stage: stage(2, 720, 720), pieces: 4, revision: 1 });
  for (let i = 0; i < 30; i++) step();
  d = rig.debug();
  assert.ok(Math.abs(d.seq.targets.cableBottom - ART.hookRest.y) < 1e-6, `cable retracted to rest (y=${d.seq.targets.cableBottom})`);
  assert.equal(d.seq.sweepProgress, 1, "the inspection run completed");
  assert.equal(d.seq.seatedOnBoth, true, "no snap back after the cable retracts");

  // Glazing + crown grow from confirmed work; the floor above stays open.
  p = pose({ stage: stage(3, 1440, 1440), pieces: 6, revision: 2 });
  for (let i = 0; i < 10; i++) step();
  p = pose({ stage: stage(4, 720, 720), pieces: 8, revision: 3 });
  for (let i = 0; i < 10; i++) step();
  d = rig.debug();
  assert.equal(d.seq.targets.glaze, 1);
  assert.equal(d.seq.targets.crown, 1);

  // The occupied hold: crew off, deck retired, span still seated.
  p = pose({ phase: "HOLDING", stage: stage(4, 720, 720), pieces: 8, revision: 3 });
  for (let i = 0; i < 20; i++) step();
  d = rig.debug();
  assert.equal(d.seq.crewMode, "off");
  assert.equal(d.seq.targets.deck, 0);
  assert.equal(d.seq.seatedOnBoth, true);
  assert.equal(d.seq.sweepFired, true);
});

test("a duplicate pose reference costs nothing: state is stable frame to frame", () => {
  const p = pose({ stage: stage(2, 400, 720), pieces: 4 });
  const { rig } = makeCtx({ landmarkView: { pose: () => p } });
  rig.update(0, 1000);
  rig.update(0, 1016);
  const a = rig.debug().seq;
  rig.update(0, 1033);
  const b = rig.debug().seq;
  assert.equal(a.phase, b.phase);
  assert.equal(a.stageFrac, b.stageFrac);
});

// ===========================================================================
// worm#181 (I4) — the weather-bay responses on the tower rig. The rig must
// wire the PURE weather machine to the tower art: feed it the SAME frozen pose
// the sequence uses plus the ambient weather key, render the sample's
// tower-scoped surfaces (bay lighting, guide lamps, storm stays, the repair
// brace, the sign trial, the clearance arrival), and clear every temporary
// light/load on a theme switch. Scenery only — no worm input in either
// direction. (The pure response logic is locked by works-weather.test.mjs.)
// ===========================================================================
const part = (rig, name) => rig.group.children.find((c) => c.name === name);
const wdebug = (rig) => rig.debug().weather;

test("I4: a storm shutdown dims the bay, stays the exposed cladding, retreats the crew", () => {
  let p = pose({
    phase: "REPAIRING",
    repair: { work: 0, target: 360, weather: "STORM", bay: "BRIDGE_SPAN" },
    affected: { bay: "BRIDGE_SPAN", reason: "STORM", phase: "REPAIRING", seam: null },
  });
  const { rig } = makeCtx({
    landmarkView: { pose: () => p },
    env: { theme: "CYBER", weather: "STORM" },
  });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  step();
  // The weather machine installs off the SAME pose the sequence consumes.
  assert.equal(wdebug(rig).installed, true, "the weather machine installs off the pose");
  assert.equal(wdebug(rig).phase, "REPAIRING");
  for (let i = 0; i < 30; i++) step();
  const w = wdebug(rig);
  assert.ok(w.shutdown > 0.9, `the storm shuts the bay down (shutdown=${w.shutdown})`);
  assert.ok(w.bayLight < 0.1, `the bay goes dark (bayLight=${w.bayLight})`);
  assert.ok(w.stays > 0.9, `stays lash on confirmed damage (stays=${w.stays})`);
  assert.equal(w.stayBay, "BRIDGE_SPAN");
  // The rig renders the storm stays on the exposed bay.
  assert.equal(part(rig, "works-stays").visible, true, "storm stays render on the tower");
  // The crew retreats (the sequence owns the retreat; the bay is dark + stayed).
  assert.equal(rig.debug().seq.crewMode, "shelter", "the crew retreats on the shutdown");
});

test("I4: rain lights the guide lamps on the affected bay; they fade when it clears", () => {
  let p = pose({ affected: { bay: "GLAZING", reason: "RAIN", phase: "WORKING", seam: null } });
  const { rig, game } = makeCtx({
    landmarkView: { pose: () => p },
    env: { theme: "CYBER", weather: "RAIN" },
  });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  for (let i = 0; i < 20; i++) step();
  assert.ok(wdebug(rig).lamps > 0.9, "guide lamps come on for the rain");
  assert.equal(part(rig, "works-lamps").visible, true, "the guide lamps render");
  // The rain stops: the transient LOCAL surface fades and never persists.
  game.env.weather = "CLEAR";
  for (let i = 0; i < 20; i++) step();
  assert.ok(wdebug(rig).lamps < 0.1, "the lamps fade when the rain stops");
  assert.equal(part(rig, "works-lamps").visible, false, "the guide lamps hide when the rain stops");
});

test("I4: the brace survives after weather clears; local weather alone never damages", () => {
  // A scar from a PAST front under clear skies now — the no-storm control.
  let p = pose({
    phase: "WORKING", revision: 2,
    last_scar: { id: "scar:1:2", weather: "STORM", cycle: 1, revision: 2, bay: "CORE_WEST", seam: "seam:1:2" },
    affected: { bay: "CORE_WEST", reason: null, phase: "WORKING", seam: "seam:1:2" },
  });
  const { rig, game } = makeCtx({
    landmarkView: { pose: () => p },
    env: { theme: "CYBER", weather: "CLEAR" },
  });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  for (let i = 0; i < 20; i++) step();
  let w = wdebug(rig);
  assert.equal(w.shutdown, 0, "no live storm — the bay is not shut down");
  assert.ok(w.bayLight > 0.9, "the bay is lit under clear skies");
  assert.equal(part(rig, "works-brace").visible, true, "the physical aftermath (brace) shows");
  // Local weather churn alone never adds a scar / damage / shutdown.
  for (const key of ["STORM", "HURRICANE", "CLEAR"]) {
    game.env.weather = key;
    for (let i = 0; i < 15; i++) step();
  }
  w = wdebug(rig);
  assert.equal(w.shutdown, 0, "local weather never forces a server shutdown");
  assert.equal(w.phase, "WORKING", "the phase is the server's, not the local weather's");
  assert.equal(part(rig, "works-brace").visible, true, "the brace persists (server work state)");
});

test("I4: a rival diversion misroutes the sign trial; the next delivery corrects it", () => {
  let p = pose({
    affected: { bay: "BRIDGE_SPAN", reason: null, phase: "WORKING", seam: null },
    recent_outcomes: [outcome({ id: "out:1:1", action: "DIVERTED_SHIPMENT", archetype: "VILLAIN", revision: 1, delay_ms: 90_000, change_id: "chg:1:1:stage" })],
  });
  const { rig } = makeCtx({ landmarkView: { pose: () => p }, env: { theme: "CYBER", weather: "CLEAR" } });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  for (let i = 0; i < 10; i++) step();
  let st = wdebug(rig).signTrial;
  assert.equal(st.state, "misrouted", "the diversion misroutes the sign trial");
  assert.ok(st.wrongBay && st.wrongBay !== "BRIDGE_SPAN" && st.wrongBay !== "WORK_DECK",
    `a deterministic wrong bay is chosen (wrongBay=${st.wrongBay})`);
  assert.ok(st.tilt > 0.9, "the misrouted sign hangs out of level");
  assert.equal(part(rig, "works-sign").visible, true, "the sign trial renders");
  // The NEXT delivery (a stage completion) visibly corrects it.
  p = pose({
    affected: { bay: "BRIDGE_SPAN", reason: null, phase: "WORKING", seam: null },
    recent_outcomes: [
      outcome({ id: "out:1:1", action: "DIVERTED_SHIPMENT", archetype: "VILLAIN", revision: 1, delay_ms: 90_000 }),
      outcome({ id: "out:1:2", action: "STAGE_COMPLETE", archetype: "HERO", revision: 2, change_id: "chg:1:2:stage" }),
    ],
  });
  for (let i = 0; i < 30; i++) step();
  st = wdebug(rig).signTrial;
  assert.equal(st.state, "delivered", "the sign trial is delivered");
  assert.equal(st.wrongBay, null, "the misroute is cleared");
  assert.ok(st.tilt < 0.1, "the sign hangs level again");
});

test("I4: a HERO safety line arrives BEFORE the bay light returns", () => {
  let p = pose({
    phase: "REPAIRING", revision: 1,
    repair: { work: 0, target: 360, weather: "STORM", bay: "CORE_EAST" },
    affected: { bay: "CORE_EAST", reason: "STORM", phase: "REPAIRING", seam: null },
  });
  const { rig } = makeCtx({ landmarkView: { pose: () => p }, env: { theme: "CYBER", weather: "STORM" } });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  for (let i = 0; i < 15; i++) step();
  assert.ok(wdebug(rig).bayLight < 0.1, "the bay is dark during the storm");
  // Clearance: the scar is assigned and a HERO COMPLETED_REPAIR arrives.
  p = pose({
    phase: "WORKING", revision: 2,
    last_scar: { id: "scar:1:2", weather: "STORM", cycle: 1, revision: 2, bay: "CORE_EAST", seam: "seam:1:2" },
    affected: { bay: "CORE_EAST", reason: "STORM", phase: "WORKING", seam: "seam:1:2" },
    recent_outcomes: [outcome({ id: "out:1:2", action: "COMPLETED_REPAIR", archetype: "HERO", revision: 2, change_id: "chg:1:2:repair" })],
  });
  step();
  let w = wdebug(rig);
  assert.equal(w.arrival.kind, "SAFETY_LINE", "a HERO arrives with a safety line");
  assert.equal(w.arrival.outcomeId, "out:1:2", "the arrival honors the actual outcome id");
  assert.ok(!w.arrival.complete, "the arrival is still settling");
  assert.ok(w.bayLight < 0.2, "the light has NOT returned yet");
  assert.equal(part(rig, "works-arrival").visible, true, "the arrival renders walking in");
  // After the arrival settles, the light returns and the brace is placed.
  for (let i = 0; i < 40; i++) step();
  w = wdebug(rig);
  assert.ok(w.arrival.complete, "the arrival settles");
  assert.ok(w.bayLight > 0.9, "the light returns after the arrival");
  assert.equal(part(rig, "works-brace").visible, true, "the lasting repair seam is visible");
});

test("I4: a theme switch clears every temporary light/load", () => {
  const p = pose({
    phase: "REPAIRING", revision: 1,
    repair: { work: 0, target: 360, weather: "STORM", bay: "CROWN" },
    affected: { bay: "CROWN", reason: "STORM", phase: "REPAIRING", seam: null },
  });
  const { rig, game } = makeCtx({ landmarkView: { pose: () => p }, env: { theme: "CYBER", weather: "STORM" } });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  for (let i = 0; i < 20; i++) step();
  assert.ok(wdebug(rig).stays > 0.9, "the storm stays are live before the switch");
  assert.equal(part(rig, "works-stays").visible, true);
  game.env.theme = "EERIE";
  rig.update(0, ts + 100);
  assert.equal(rig.debug().active, false);
  assert.equal(rig.debug().weather, null, "the weather state is dropped on retirement");
  for (const n of ["works-lamps", "works-stays", "works-brace", "works-sign", "works-arrival"]) {
    assert.equal(part(rig, n).visible, false, `${n} is cleared on the theme switch`);
  }
});

test("I4: reduced motion settles the arrival promptly (no long ease)", () => {
  let p = pose({
    phase: "REPAIRING", revision: 1,
    repair: { work: 0, target: 360, weather: "STORM", bay: "CROWN" },
    affected: { bay: "CROWN", reason: "STORM", phase: "REPAIRING", seam: null },
  });
  const { rig } = makeCtx(
    { landmarkView: { pose: () => p }, env: { theme: "CYBER", weather: "STORM" } },
    { reducedMotion: () => true },
  );
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  for (let i = 0; i < 5; i++) step();
  p = pose({
    phase: "WORKING", revision: 2,
    last_scar: { id: "scar:1:2", weather: "STORM", cycle: 1, revision: 2, bay: "CROWN", seam: "seam:1:2" },
    affected: { bay: "CROWN", reason: "STORM", phase: "WORKING", seam: "seam:1:2" },
    recent_outcomes: [outcome({ id: "out:1:2", action: "COMPLETED_REPAIR", archetype: "HERO", revision: 2 })],
  });
  for (let i = 0; i < 10; i++) step();   // a short settle is enough
  const w = wdebug(rig);
  assert.ok(w.arrival.complete, "reduced motion: the arrival settles without a long ease");
  assert.ok(w.bayLight > 0.9, "reduced motion: the light returns promptly");
});

test("I4: a shutdown during the hoist releases cleanly on clearance", () => {
  let p = pose({
    phase: "REPAIRING", revision: 1,
    repair: { work: 50, target: 360, weather: "HURRICANE", bay: "BRIDGE_SPAN" },
    affected: { bay: "BRIDGE_SPAN", reason: "HURRICANE", phase: "REPAIRING", seam: null },
  });
  const { rig } = makeCtx({ landmarkView: { pose: () => p }, env: { theme: "CYBER", weather: "HURRICANE" } });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  for (let i = 0; i < 15; i++) step();
  assert.ok(wdebug(rig).shutdown > 0.9, "mid-lift: the storm shuts the bay down");
  // Clearance mid-lift: the shutdown releases, the brace is placed.
  p = pose({
    phase: "WORKING", revision: 2,
    last_scar: { id: "scar:1:2", weather: "HURRICANE", cycle: 1, revision: 2, bay: "BRIDGE_SPAN", seam: "seam:1:2" },
    affected: { bay: "BRIDGE_SPAN", reason: "HURRICANE", phase: "WORKING", seam: "seam:1:2" },
    recent_outcomes: [outcome({ id: "out:1:2", action: "COMPLETED_REPAIR", archetype: "KEEPER", revision: 2 })],
  });
  for (let i = 0; i < 50; i++) step();
  const w = wdebug(rig);
  assert.ok(w.shutdown < 0.1, "the shutdown releases on clearance");
  assert.ok(w.arrival.complete, "the keeper's splice arrives");
  assert.equal(part(rig, "works-brace").visible, true, "the brace survives the mid-lift exit");
});

// ===========================================================================
// RED tests: missing I4 render responses + Color API misuse
// These should FAIL until the rig implements sheeting/snowCap/hotCover/quietSweep
// and fixes the matArrival.color.setHex(CSS string) → .set(CSS) bug.
// ===========================================================================

test("I4: rain sheeting renders as a translucent anchored mesh on the bay", () => {
  const p = pose({ affected: { bay: "GLAZING", reason: "RAIN", phase: "WORKING", seam: null } });
  const { rig } = makeCtx({
    landmarkView: { pose: () => p },
    env: { theme: "CYBER", weather: "RAIN" },
  });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  for (let i = 0; i < 25; i++) step();
  const w = wdebug(rig);
  assert.ok(w.sheeting > 0.8, "the rain sheeting value eases in");
  // The rig renders a translucent, anchored mesh (not particle/precip).
  const sheet = part(rig, "works-sheeting");
  assert.ok(sheet, "works-sheeting mesh exists");
  assert.equal(sheet.visible, true, "the sheeting mesh is visible");
  // The material must be translucent (opacity < 1) — the fake THREE checks.
  // The rig creates direct meshes (not wrapped in children), so access .material directly.
  const mat = sheet.material;
  assert.ok(mat.transparent === true && mat.opacity < 0.6 && mat.opacity > 0.1,
    `sheeting material is translucent (opacity=${mat.opacity})`);
  // Position anchored to the affected bay (GLAZING position, not random).
  assert.ok(sheet.position.x !== 0 || sheet.position.y !== 0 || sheet.position.z !== 0,
    "the sheeting is anchored to the bay");
});

test("I4: snow cap renders on the bay during SNOW weather", () => {
  const p = pose({ affected: { bay: "CORE_EAST", reason: null, phase: "WORKING", seam: null } });
  const { rig } = makeCtx({
    landmarkView: { pose: () => p },
    env: { theme: "CYBER", weather: "SNOW" },
  });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  for (let i = 0; i < 30; i++) step();
  const w = wdebug(rig);
  assert.ok(w.snowCap > 0.5, "the snow cap eases in");
  const cap = part(rig, "works-snow-cap");
  assert.ok(cap, "works-snow-cap mesh exists");
  assert.equal(cap.visible, true, "the snow cap is visible");
  // Material is a solid white cap (opaque, light color).
  const mat = cap.material;
  assert.equal(mat.transparent, false, "snow cap is opaque");
  assert.ok(mat.color.hex >= 0xffffff * 0.8, `snow cap is light (hex=${mat.color.hex})`);
});

test("I4: hot shield renders visually distinct from quiet broom sweep", () => {
  // LAVARAIN lays sheeting + hot_cover.
  const p = pose({ affected: { bay: "CORE_WEST", reason: "LAVARAIN", phase: "WORKING", seam: null } });
  const { rig } = makeCtx({
    landmarkView: { pose: () => p },
    env: { theme: "CYBER", weather: "LAVARAIN" },
  });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  for (let i = 0; i < 30; i++) step();
  const w = wdebug(rig);
  assert.ok(w.hotCover > 0.7, "the hot cover eases in");
  assert.equal(w.prepKind, null, "LAVARAIN does not auto-trigger CLEAN prep");
  const shield = part(rig, "works-hot-shield");
  assert.ok(shield, "works-hot-shield mesh exists");
  assert.equal(shield.visible, true, "the hot shield is visible");
  // Visually distinct from the quiet petal sweep: hot shield is opaque,
  // warm emissive; quiet sweep is additive translucent.
  const mat = shield.material;
  assert.equal(mat.transparent, false, "hot shield is opaque");
  assert.ok(mat.emissiveIntensity > 0.8, `hot shield is emissive (intensity=${mat.emissiveIntensity})`);
});

test("I4: quiet sweep renders for PETALS and fades when weather clears", () => {
  const p = pose({ affected: { bay: "CROWN", reason: "PETALS", phase: "WORKING", seam: null } });
  const { rig, game } = makeCtx({
    landmarkView: { pose: () => p },
    env: { theme: "CYBER", weather: "PETALS" },
  });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  for (let i = 0; i < 60; i++) step();
  let w = wdebug(rig);
  assert.ok(w.quietSweep.fired, "quiet sweep fires for PETALS");
  const sweep = part(rig, "works-quiet-sweep");
  assert.ok(sweep, "works-quiet-sweep mesh exists");
  assert.equal(sweep.visible, true, "the quiet sweep is visible");
  // Fades when weather clears.
  game.env.weather = "CLEAR";
  for (let i = 0; i < 60; i++) step();
  w = wdebug(rig);
  assert.equal(w.quietSweep.fired, false, "quiet sweep clears with the weather");
  assert.equal(sweep.visible, false, "the quiet sweep hides when weather clears");
});

test("I4: shutdown stows the hook to the art rest coordinates", () => {
  const p = pose({
    phase: "REPAIRING", revision: 1,
    repair: { work: 0, target: 360, weather: "STORM", bay: "CROWN" },
    affected: { bay: "CROWN", reason: "STORM", phase: "REPAIRING", seam: null },
  });
  const { rig } = makeCtx({ landmarkView: { pose: () => p }, env: { theme: "CYBER", weather: "STORM" } });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  for (let i = 0; i < 30; i++) step();
  const w = wdebug(rig);
  assert.ok(w.shutdown > 0.9, "the storm shuts down");
  // The hook is stowed to the art's hookRest coordinates (from ART.hookRest).
  const hook = part(rig, "works-hook");
  assert.ok(hook, "works-hook mesh exists");
  assert.ok(hook.visible, "the hook is visible (stowed, not hidden)");
  assert.ok(Math.abs(hook.position.x - ART.hookRest.x) < 0.3,
    `hook stowed to hookRest.x (${hook.position.x} vs ${ART.hookRest.x})`);
  assert.ok(Math.abs(hook.position.z - ART.hookRest.z) < 0.3,
    `hook stowed to hookRest.z (${hook.position.z} vs ${ART.hookRest.z})`);
});

test("I4: BRACE_ONLY arrival does NOT draw a fake walking person", () => {
  // A VILLAIN COMPLETED_REPAIR settles as BRACE_ONLY (no role arrives).
  let p = pose({
    phase: "REPAIRING", revision: 1,
    repair: { work: 0, target: 360, weather: "STORM", bay: "GLAZING" },
    affected: { bay: "GLAZING", reason: "STORM", phase: "REPAIRING", seam: null },
  });
  const { rig } = makeCtx({ landmarkView: { pose: () => p }, env: { theme: "CYBER", weather: "STORM" } });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  for (let i = 0; i < 20; i++) step();
  // Clearance with VILLAIN outcome → BRACE_ONLY.
  p = pose({
    phase: "WORKING", revision: 2,
    last_scar: { id: "scar:1:2", weather: "STORM", cycle: 1, revision: 2, bay: "GLAZING", seam: "seam:1:2" },
    affected: { bay: "GLAZING", reason: "STORM", phase: "WORKING", seam: "seam:1:2" },
    recent_outcomes: [outcome({ id: "out:1:2", action: "COMPLETED_REPAIR", archetype: "VILLAIN", revision: 2 })],
  });
  step();
  const w = wdebug(rig);
  assert.equal(w.arrival.kind, "BRACE_ONLY", "VILLAIN settles as BRACE_ONLY");
  // The rig must NOT invent a worker for BRACE_ONLY (no visible arrival mesh).
  const arrival = part(rig, "works-arrival");
  assert.equal(arrival.visible, false, "BRACE_ONLY does not draw a fake person");
});

test("I4: matArrival.color uses .set() for CSS strings, not .setHex()", () => {
  // The bug: matArrival.color.setHex(CSS string) — the fake THREE now throws.
  // This test ensures the fix uses .set(CSS string) correctly.
  let p = pose({
    phase: "REPAIRING", revision: 1,
    repair: { work: 0, target: 360, weather: "STORM", bay: "BRIDGE_SPAN" },
    affected: { bay: "BRIDGE_SPAN", reason: "STORM", phase: "REPAIRING", seam: null },
  });
  const { rig } = makeCtx({ landmarkView: { pose: () => p }, env: { theme: "CYBER", weather: "STORM" } });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  for (let i = 0; i < 10; i++) step();
  // Clearance with HERO outcome → SAFETY_LINE arrival (color should be set).
  p = pose({
    phase: "WORKING", revision: 2,
    last_scar: { id: "scar:1:2", weather: "STORM", cycle: 1, revision: 2, bay: "BRIDGE_SPAN", seam: "seam:1:2" },
    affected: { bay: "BRIDGE_SPAN", reason: "STORM", phase: "WORKING", seam: "seam:1:2" },
    recent_outcomes: [outcome({ id: "out:1:2", action: "COMPLETED_REPAIR", archetype: "HERO", revision: 2 })],
  });
  for (let i = 0; i < 5; i++) step();
  const w = wdebug(rig);
  assert.equal(w.arrival.kind, "SAFETY_LINE", "HERO arrives with safety line");
  // If the rig still uses .setHex(CSS), the fake THREE throws and this test fails.
  // The mesh material.color.hex should be a valid parsed integer (not undefined).
  const arrival = part(rig, "works-arrival");
  assert.equal(arrival.visible, true, "arrival renders");
  const mat = arrival.children.find(c => c.name === "works-arrival-safe").material;
  assert.ok(typeof mat.color.hex === "number", "arrival color.hex is set (via .set())");
});

test("I4: durable brace is anchored to the scar bay and stable yaw at that bay", () => {
  const p = pose({
    phase: "WORKING", revision: 2,
    last_scar: { id: "scar:1:2", weather: "STORM", cycle: 1, revision: 2, bay: "CORE_EAST", seam: "seam:1:2" },
    affected: { bay: "CORE_EAST", reason: null, phase: "WORKING", seam: "seam:1:2" },
  });
  const { rig } = makeCtx({ landmarkView: { pose: () => p }, env: { theme: "CYBER", weather: "CLEAR" } });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  for (let i = 0; i < 20; i++) step();
  const brace = part(rig, "works-brace");
  assert.equal(brace.visible, true, "the brace is visible");
  // Position anchored to the scar bay (CORE_EAST glintPos, not random).
  const coreB = ART.cores[1];
  const expectedY = ART.coreBase + ART.coreHeights[2][1] * 0 + 0.15; // approximate
  assert.ok(Math.abs(brace.position.x - coreB.x) < 0.5,
    `brace anchored to CORE_EAST.x (${brace.position.x} vs ${coreB.x})`);
  assert.ok(Math.abs(brace.position.z - coreB.z) < 0.5,
    `brace anchored to CORE_EAST.z (${brace.position.z} vs ${coreB.z})`);
  // Deterministic yaw from the seam seed (stable after reload).
  assert.ok(typeof brace.rotation.y === "number" && brace.rotation.y >= 0 && brace.rotation.y <= Math.PI,
    `brace has deterministic yaw (${brace.rotation.y})`);
});

test("I4: WORK_DECK has a guide-lamp anchor but never storm stays", () => {
  const p = pose({ phase: "REPAIRING", repair: { work: 0, target: 360, weather: "STORM", bay: "WORK_DECK" },
    affected: { bay: "WORK_DECK", reason: "STORM", phase: "REPAIRING", seam: null } });
  const { rig } = makeCtx({ landmarkView: { pose: () => p }, env: { theme: "CYBER", weather: "RAIN" } });
  for (let ts = 1000; ts <= 3000; ts += 100) rig.update(0.1, ts);
  assert.equal(part(rig, "works-lamps").visible, true);
  assert.equal(part(rig, "works-stays").visible, false);
});

test("I4: debug visibility fields help verify rendered meshes", () => {
  const p = pose({ affected: { bay: "CORE_WEST", reason: "RAIN", phase: "WORKING", seam: null } });
  const { rig } = makeCtx({ landmarkView: { pose: () => p }, env: { theme: "CYBER", weather: "RAIN" } });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts); };
  for (let i = 0; i < 20; i++) step();
  const d = rig.debug();
  // Extended debug: rendered mesh census for screenshot verification.
  assert.ok(typeof d.meshCensus === "object", "debug has meshCensus");
  assert.ok(typeof d.meshCensus.visibleMeshes === "number", "meshCensus.visibleMeshes exists");
  assert.ok(d.meshCensus.visibleMeshes > 0, "at least one mesh is visible");
});