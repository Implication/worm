// worm#193 (J6) — GARDEN cedar-site rig: lifecycle contract.
// The rig is the SANDBOX sibling of rigs/garden-works.js: the same cedar +
// lantern-walk assembly Arena shows, rendered at ONE reproducible world anchor
// in the streamed window, with separate ownership (own group/materials/
// sequence/storm machines). These tests lock the I5 site-lifetime contract
// the issue demands, with GARDEN art (not CYBER styling):
//   * self-gating (sandbox + GARDEN theme + GARDEN arch + anchor + confirmed pose)
//   * window binding (the group sits at the documented anchor transform —
//     ground plane reseated, never the camera / the worm)
//   * return at the CURRENT revision with NO installation replay
//   * generation change re-places + re-snaps (never replays the old site)
//   * explicit hide / reset / dispose with no references to evicted objects
//   * the cutaway fade (existing policy) and reduced motion
//   * the cedar (J1) + works (J2) + growth (J4) + storm (J5) batches built once
//   * runs off the frozen contracts alone — Arena decor is never built in Sandbox
// Scenery only: the rig never reads the worm (the renderer passes a cut request).
import { test } from "node:test";
import assert from "node:assert/strict";

import { createGardenSiteRig } from "../src/rigs/garden-site.js";
import { gardenSiteTransform, GARDEN_SITE_CENTROID, GARDEN_SITE_GROUND } from "../src/garden-site.js";
import { GARDEN_STAGE_NAMES, GARDEN_BAYS } from "../src/garden-sequence.js";
import { gardenCedar } from "../src/decor/garden-cedar.js";
import { gardenWorks } from "../src/decor/garden-works.js";

// ---- Stub THREE (same discipline as cyber-site.test.mjs) -----------------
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
    dispose() { this.disposed = true; }
  },
  InstancedMesh: class {
    constructor(geo, material, count) {
      this.material = material;
      this.count = count;
      this.visible = true;
      this.frustumCulled = true;
      this.instanceMatrix = { setUsage() {}, needsUpdate: false };
      this.instanceColor = null;
    }
    setColorAt() { if (!this.instanceColor) this.instanceColor = { needsUpdate: false }; }
    setMatrixAt() {}
    dispose() { this.disposed = true; }
  },
  MeshStandardMaterial: class { constructor(o) { Object.assign(this, o); this.color = fakeColor(o && o.color); } dispose() { this.disposed = true; } },
  MeshBasicMaterial: class { constructor(o) { Object.assign(this, o); this.color = fakeColor(o && o.color); } dispose() { this.disposed = true; } },
};
function fakeColor(initial) {
  const c = { r: 1, g: 1, b: 1, hex: initial };
  c.set = (v) => {
    if (typeof v === "number") { c.hex = v; }
    else if (typeof v === "string") { c.hex = parseInt(v.replace("#", ""), 16); }
    else throw new Error("Color.set: unsupported value " + String(v));
    return c;
  };
  if (typeof initial === "string") c.set(initial);
  return c;
}
const dummy = {
  position: vec3(),
  rotation: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
  scale: { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; }, setScalar(s) { this.x = s; this.y = s; this.z = s; } },
  updateMatrix() {},
  matrix: {},
};
const tmpColor = { set() { return this; } };

// ---- The real H3 wire pose shape for the GARDEN profile -------------------
const stage = (index, work, target) => ({ index, name: GARDEN_STAGE_NAMES[index], work, target });
const pose = (over) => ({
  version: 2,
  profile: "GARDEN",
  site_id: "garden:1337",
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
  bays: [...GARDEN_BAYS],
  renewed_module: "",
  recent_outcomes: [],
  crew_beat: 15_000,
  dedication_marked: false,
  ...over,
});

// ---- Harness ---------------------------------------------------------------
const ANCHOR_A = { x: 40, y: 50, gy: 0 };
const CX = 10, CZ = 20;

function makeCtx(gameOverrides, ctxOverrides) {
  const sceneGroups = [];
  const scene = {
    add(g) { sceneGroups.push(g); },
    remove(g) { const i = sceneGroups.indexOf(g); if (i >= 0) sceneGroups.splice(i, 1); },
  };
  const game = {
    env: { theme: "GARDEN", weather: "CLEAR" },
    sandbox: true,
    seed: 1337,
    arch: { id: "GARDEN" },
    landmarkView: null,
    ...gameOverrides,
  };
  const ctx = {
    box: {}, dummy, scene, game, tmpColor,
    reducedMotion: () => false,
    cx: CX, cz: CZ,
    ...ctxOverrides,
  };
  const rig = createGardenSiteRig(THREE, ctx);
  return { rig, game, sceneGroups };
}
const named = (rig, n) => rig.group.children.filter((c) => c.name === n).length;
const activeState = (anchor = ANCHOR_A, cut = false) => ({ anchor, cut });

test("gating: the site is inactive until sandbox + GARDEN theme + GARDEN arch + anchor + pose all hold", () => {
  const p = pose({ stage: stage(1, 300, 720), pieces: 2 });
  const base = { landmarkView: { pose: () => p } };
  {
    const { rig } = makeCtx(base);
    rig.update(0.016, 1000, activeState());
    assert.equal(rig.debug().active, true, "active with all gates open");
    assert.equal(rig.group.visible, true);
  }
  const cases = [
    ["sandbox off", { ...base, sandbox: false }],
    ["theme retired", { ...base, env: { theme: "CYBER", weather: "CLEAR" } }],
    ["arch overridden", { ...base, arch: { id: "CYBER" } }],
    ["no anchor", base],
    ["no pose", {}],
  ];
  for (const [label, over] of cases) {
    const { rig } = makeCtx(over);
    const st = label === "no anchor" ? { anchor: null, cut: false } : activeState();
    rig.update(0.016, 1000, st);
    assert.equal(rig.debug().active, false, `inactive when ${label}`);
    assert.equal(rig.group.visible, false, `group hidden when ${label}`);
  }
});

test("window binding: the group sits at the documented anchor transform, not the camera or the worm", () => {
  const p = pose({ stage: stage(1, 300, 720), pieces: 2 });
  const { rig } = makeCtx({ landmarkView: { pose: () => p } });
  rig.update(0.016, 1000, activeState(ANCHOR_A));
  const t = gardenSiteTransform(ANCHOR_A, CX, CZ);
  assert.ok(Math.abs(rig.group.position.x - t.x) < 1e-9, `group x = ${t.x} (got ${rig.group.position.x})`);
  assert.ok(Math.abs(rig.group.position.y - t.y) < 1e-9, `group y = ${t.y} (got ${rig.group.position.y})`);
  assert.ok(Math.abs(rig.group.position.z - t.z) < 1e-9, `group z = ${t.z} (got ${rig.group.position.z})`);
  // The art ground plane lands exactly on the anchor ground (no floating base).
  assert.ok(Math.abs(rig.group.position.y + GARDEN_SITE_GROUND - ANCHOR_A.gy) < 1e-9,
    "the arena-authored ground plane reseats onto the sandbox ground");
  // The placement is a fixed world transform — it does not move frame to frame.
  const before = { x: rig.group.position.x, z: rig.group.position.z };
  for (let i = 0; i < 10; i++) rig.update(0.016, 1000 + i * 16, activeState(ANCHOR_A));
  assert.equal(rig.group.position.x, before.x, "the site never camera-follows");
  assert.equal(rig.group.position.z, before.z, "the site never camera-follows");
  // The centroid maps onto the anchor cell (translation-only transform).
  assert.ok(Math.abs((rig.group.position.x + CX + GARDEN_SITE_CENTROID.x) - ANCHOR_A.x) < 1e-9,
    "the art centroid lands on the anchor column");
});

test("return at the current revision: a re-entry snaps to the confirmed stage with NO replay", () => {
  let currentPose = pose({ stage: stage(3, 360, 720), pieces: 4, revision: 1 });   // CROSSING, mid
  const { rig } = makeCtx({ landmarkView: { pose: () => currentPose } });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts, activeState()); };
  step();
  let d = rig.debug().seq;
  assert.equal(d.stageIdx, 3, "starts at the confirmed crossing stage");
  assert.deepEqual(d.builtFrac, [1, 1, 1, 0.5, 0, 0], "the confirmed envelope shows at once");

  // Watch the roof stage advance LIVE (a non-snap observe advances the machine).
  currentPose = pose({ stage: stage(4, 360, 1440), pieces: 6, revision: 2 });
  for (let i = 0; i < 5; i++) step();
  d = rig.debug().seq;
  assert.equal(d.stageIdx, 4, "live: advanced to the roof stage");
  assert.ok(d.builtFrac[3] === 1, "live: the crossing completed");

  // Roam away (the anchor leaves the window) -> explicit retire drops all state.
  rig.update(0.016, ts + 16, { anchor: null, cut: false });
  d = rig.debug();
  assert.equal(d.active, false, "roamed away: inactive");
  assert.equal(d.seq, null, "roamed away: sequence state dropped");
  assert.equal(d.storm, null, "roamed away: storm state dropped");
  assert.equal(rig.group.visible, false, "roamed away: group hidden");

  // Return to the SAME anchor at the SAME confirmed revision -> fresh snap.
  rig.update(0.016, ts + 32, activeState());
  d = rig.debug().seq;
  assert.equal(d.stageIdx, 4, "returned: at the confirmed stage immediately");
  assert.deepEqual(d.builtFrac, [1, 1, 1, 1, 0.25, 0],
    "returned: the confirmed envelope shows at once — no installation replay");
  assert.equal(rig.debug().anchoredAt.x, ANCHOR_A.x, "returned: re-bound to the same anchor");
});

test("generation change: a new anchor re-places the site and re-snaps (never replays the old one)", () => {
  const p = pose({ stage: stage(4, 360, 1440), pieces: 6, revision: 2 });
  const { rig } = makeCtx({ landmarkView: { pose: () => p } });
  let ts = 1000;
  const stepA = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts, activeState(ANCHOR_A)); };
  stepA();
  stepA();
  assert.equal(rig.debug().anchoredAt.x, ANCHOR_A.x);
  const posA = { x: rig.group.position.x, z: rig.group.position.z };

  // Seed/window generation change -> the anchor moves.
  const anchorB = { x: 55, y: 60, gy: 0.28 };
  ts += 100;
  rig.update(0.1, ts, activeState(anchorB));
  const d = rig.debug();
  assert.equal(d.anchoredAt.x, anchorB.x, "re-bound to the new anchor");
  const t = gardenSiteTransform(anchorB, CX, CZ);
  assert.ok(Math.abs(rig.group.position.x - t.x) < 1e-9 && Math.abs(rig.group.position.z - t.z) < 1e-9,
    "the group moved to the new anchor transform");
  assert.ok(Math.abs(rig.group.position.y - t.y) < 1e-9, "the ground plane reseated at the new anchor");
  assert.notEqual(rig.group.position.x, posA.x, "placement actually changed");
  assert.equal(d.active, true, "still active at the new anchor");
  assert.equal(d.seq.stageIdx, 4, "the new site snapped to the confirmed stage");
  assert.deepEqual(d.seq.builtFrac, [1, 1, 1, 1, 0.25, 0], "the new site shows the confirmed result at once");
});

test("cutaway: the structure fades under the existing policy and restores when clear", () => {
  const p = pose({ stage: stage(1, 300, 720), pieces: 2 });
  const { rig } = makeCtx({ landmarkView: { pose: () => p } });
  let ts = 1000;
  const step = (cut) => { ts += 100; rig.update(0.1, ts, activeState(ANCHOR_A, cut)); };
  step(false);
  const bark = rig.mats[0];                // matCedarBark — first structural material
  assert.ok(bark, "structural material exists");
  assert.equal(bark.transparent, false, "opaque at rest");
  assert.equal(bark.opacity, 1, "full opacity at rest");
  // Worm under / sightline through -> fade.
  for (let i = 0; i < 15; i++) step(true);
  assert.ok(rig.debug().ghost > 0.9, `the cutaway eases in (ghost=${rig.debug().ghost})`);
  assert.equal(bark.transparent, true, "the structure turns translucent");
  assert.ok(bark.opacity < 0.5 && bark.opacity > 0, `the structure fades (opacity=${bark.opacity})`);
  // Clear -> restore.
  for (let i = 0; i < 20; i++) step(false);
  assert.ok(rig.debug().ghost < 0.1, `the cutaway eases out (ghost=${rig.debug().ghost})`);
  assert.equal(bark.transparent, false, "the structure is opaque again");
  assert.equal(bark.opacity, 1, "full opacity restored");
});

test("reduced motion: the cutaway fade snaps instead of easing", () => {
  const p = pose({ stage: stage(1, 300, 720), pieces: 2 });
  const { rig } = makeCtx({ landmarkView: { pose: () => p } }, { reducedMotion: () => true });
  rig.update(0.016, 1000, activeState(ANCHOR_A, true));
  assert.ok(rig.debug().ghost > 0.99, "reduced motion: the fade snaps in one frame");
  assert.equal(rig.mats[0].transparent, true, "reduced motion: the structure is translucent at once");
});

test("dispose: the group leaves the scene and the rig frees its own materials", () => {
  const p = pose({ stage: stage(1, 300, 720), pieces: 2 });
  const { rig, sceneGroups } = makeCtx({ landmarkView: { pose: () => p } });
  rig.update(0.016, 1000, activeState());
  assert.ok(sceneGroups.includes(rig.group), "the group is in the scene while active");
  const owned = [...rig.mats];
  assert.ok(owned.length > 0, "the rig owns materials");
  rig.dispose();
  assert.ok(!sceneGroups.includes(rig.group), "dispose removed the group from the scene");
  assert.ok(owned.every((m) => m.disposed === true), "every owned material was disposed");
  assert.equal(rig.mats.length, 0, "the material list is cleared (no orphan references)");
  assert.equal(rig.debug().active, false, "dispose drops the active state");
  assert.equal(rig.debug().built, false, "dispose drops the built flag");
});

test("reset: drops the cached anchor and all state for a clean world switch", () => {
  const p = pose({ stage: stage(1, 300, 720), pieces: 2 });
  const { rig } = makeCtx({ landmarkView: { pose: () => p } });
  rig.update(0.016, 1000, activeState());
  assert.equal(rig.debug().active, true);
  rig.reset();
  const d = rig.debug();
  assert.equal(d.active, false, "reset deactivates");
  assert.equal(d.anchoredAt, null, "reset clears the cached anchor");
  assert.equal(d.seq, null, "reset drops the sequence");
  assert.equal(d.built, true, "reset preserves the built art (frozen contracts, reusable across a world switch)");
  rig.update(0.016, 1100, activeState());
  assert.equal(rig.debug().active, true, "re-binds after reset");
  assert.equal(rig.debug().anchoredAt.x, ANCHOR_A.x, "re-bound to the anchor after reset");
});

test("the cedar + works + growth + storm batches are each built exactly once", () => {
  const p = pose({ stage: stage(2, 400, 720), pieces: 4 });
  const { rig } = makeCtx({ landmarkView: { pose: () => p } });
  rig.update(0.016, 1000, activeState());
  // The permanent J1 cedar: two instanced batches (bark + needles), +2 draws.
  assert.equal(named(rig, "garden-site-cedar-bark"), 1, "one cedar bark batch");
  assert.equal(named(rig, "garden-site-cedar-needles"), 1, "one cedar needles batch");
  // The staged J2 works: one batch per frozen material.
  for (const m of ["timber", "stone", "copper", "fiber"]) {
    assert.equal(named(rig, `garden-site-works-${m}`), 1, `one works ${m} batch`);
  }
  // The J4 growth + J5 storm + light/figure batches.
  for (const n of ["garden-site-growth", "garden-site-glow", "garden-site-figures", "garden-site-storm"]) {
    assert.equal(named(rig, n), 1, `the ${n} batch is built once`);
  }
  // Reactivation does not duplicate anything (return at the current revision).
  rig.update(0.016, 1016, { anchor: null, cut: false });
  rig.update(0.016, 1032, activeState());
  assert.equal(named(rig, "garden-site-cedar-bark"), 1, "still one cedar bark batch after a return");
  assert.equal(named(rig, "garden-site-works-timber"), 1, "still one works batch after a return");
});

test("storm & repair: a confirmed scar seats the durable splice at the named bay", () => {
  const p = pose({
    phase: "REPAIRING",
    stage: stage(3, 360, 720), pieces: 4, revision: 3,
    affected: { bay: "PLANK_CROSSING", reason: "storm", phase: "REPAIRING", seam: "seam-a" },
    last_scar: { id: "scar-1", bay: "PLANK_CROSSING", seam: "seam-a", revision: 3, weather: "RAIN" },
  });
  const { rig } = makeCtx({ landmarkView: { pose: () => p } });
  let ts = 1000;
  for (let i = 0; i < 10; i++) { ts += 100; rig.update(0.1, ts, activeState()); }
  const storm = rig.debug().storm;
  assert.ok(storm, "the storm machine runs with the site");
  assert.equal(storm.brace.visible, true, "the durable lashed splice is placed");
  assert.equal(storm.brace.bay, "PLANK_CROSSING", "the splice seats on the confirmed scar bay");
  assert.ok(storm.furl > 0.5, `the exposed crossing furls under the confirmed storm (furl=${storm.furl})`);
});

test("the site runs off the frozen contracts alone — Arena decor is never built in Sandbox", () => {
  // gardenCedar/gardenWorks stay untouched because Sandbox never mounts the
  // Arena decor; the site rig must still run (it reads the frozen contracts).
  assert.equal(gardenCedar.built, false, "Arena cedar decor was never built in this lane");
  assert.equal(gardenWorks.meshes.length, 0, "Arena works statics were never built in this lane");
  const p = pose({ stage: stage(1, 300, 720), pieces: 2 });
  const { rig } = makeCtx({ landmarkView: { pose: () => p } });
  rig.update(0.016, 1000, activeState());
  assert.equal(rig.debug().active, true, "the site animates without any Arena decor");
  assert.equal(rig.debug().built, true, "the site built its own art from the frozen contracts");
  // Scenery only: the rig adds ONE group to the scene — it never touches the
  // kit anchor pools (no streamed tree becomes a shrine).
  const census = rig.debug().meshCensus;
  assert.ok(census && census.visibleMeshes >= 10, "the site carries its own bounded batch census");
});