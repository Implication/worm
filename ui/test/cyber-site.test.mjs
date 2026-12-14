// worm#182 (I5) — CYBER Sandbox landmark-site rig: lifecycle contract.
// The rig is the SANDBOX sibling of rigs/cyber-works.js: the same pose-driven
// worksite sequence, rendered at ONE reproducible world anchor in the streamed
// window, with separate ownership (own group/materials/sequence/weather). These
// tests lock the lifecycle the issue demands:
//   * self-gating (sandbox + CYBER theme + CYBER arch + anchor + confirmed pose)
//   * window binding (the group sits at the anchor, never the camera / the worm)
//   * return at the CURRENT revision with NO installation replay
//   * generation change re-places + re-snaps (never replays the old site)
//   * explicit hide / reset / dispose with no references to evicted objects
//   * the cutaway fade (existing policy) and reduced motion
//   * exactly one span / cable / hook + the site's own static crane
//   * runs off SITE_ART alone — Arena decor is never built in Sandbox
// Scenery only: the rig never reads the worm (the renderer passes a cut request).
import { test } from "node:test";
import assert from "node:assert/strict";

import { createCyberSiteRig } from "../src/rigs/cyber-site.js";
import { SITE_CENTROID } from "../src/landmark-site.js";
import { WORKS_STAGE_NAMES } from "../src/works-sequence.js";
import { cityWorks } from "../src/decor/cyber.js";

// ---- Stub THREE (same discipline as cyber-works.test.mjs) -----------------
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

// ---- The real H3 wire pose shape (same as cyber-works.test.mjs) -----------
const stage = (index, work, target) => ({ index, name: WORKS_STAGE_NAMES[index], work, target });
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

// ---- Harness ---------------------------------------------------------------
const ANCHOR_A = { x: 40, y: 50, gy: 3 };
const CX = 10, CZ = 20;

function makeCtx(gameOverrides, ctxOverrides) {
  const sceneGroups = [];
  const scene = {
    add(g) { sceneGroups.push(g); },
    remove(g) { const i = sceneGroups.indexOf(g); if (i >= 0) sceneGroups.splice(i, 1); },
  };
  const game = {
    env: { theme: "CYBER", weather: "CLEAR" },
    sandbox: true,
    seed: 1337,
    arch: { id: "CYBER" },
    landmarkView: null,
    ...gameOverrides,
  };
  const ctx = {
    box: {}, dummy, scene, game, tmpColor,
    reducedMotion: () => false,
    cx: CX, cz: CZ,
    ...ctxOverrides,
  };
  const rig = createCyberSiteRig(THREE, ctx);
  return { rig, game, sceneGroups };
}
const part = (rig, name) => rig.group.children.find((c) => c.name === name);
const named = (rig, n) => rig.group.children.filter((c) => c.name === n).length;
const activeState = (anchor = ANCHOR_A, cut = false) => ({ anchor, cut });

test("gating: the site is inactive until sandbox + CYBER theme + CYBER arch + anchor + pose all hold", () => {
  const p = pose({ stage: stage(1, 300, 1440), pieces: 2 });
  // every gate present -> active
  const base = { landmarkView: { pose: () => p } };
  {
    const { rig } = makeCtx(base);
    rig.update(0.016, 1000, activeState());
    assert.equal(rig.debug().active, true, "active with all gates open");
    assert.equal(rig.group.visible, true);
  }
  // each single gate closed -> inactive
  const cases = [
    ["sandbox off", { ...base, sandbox: false }],
    ["theme retired", { ...base, env: { theme: "EERIE", weather: "CLEAR" } }],
    ["arch overridden", { ...base, arch: { id: "GARDEN" } }],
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

test("window binding: the group sits at the anchor transform, not the camera or the worm", () => {
  const p = pose({ stage: stage(1, 300, 1440), pieces: 2 });
  const { rig } = makeCtx({ landmarkView: { pose: () => p } });
  rig.update(0.016, 1000, activeState(ANCHOR_A));
  const ex = ANCHOR_A.x - CX - SITE_CENTROID.x;
  const ez = ANCHOR_A.y - CZ - SITE_CENTROID.z;
  assert.ok(Math.abs(rig.group.position.x - ex) < 1e-9, `group x = anchor - cx - centroid (${rig.group.position.x} vs ${ex})`);
  assert.equal(rig.group.position.y, ANCHOR_A.gy, "group y = anchor ground height");
  assert.ok(Math.abs(rig.group.position.z - ez) < 1e-9, `group z = anchor - cz - centroid (${rig.group.position.z} vs ${ez})`);
  // The placement is a fixed world transform — it does not move frame to frame.
  const before = { x: rig.group.position.x, z: rig.group.position.z };
  for (let i = 0; i < 10; i++) rig.update(0.016, 1000 + i * 16, activeState(ANCHOR_A));
  assert.equal(rig.group.position.x, before.x, "the site never camera-follows");
  assert.equal(rig.group.position.z, before.z, "the site never camera-follows");
});

test("return at the current revision: a re-entry snaps to the confirmed stage with NO sweep replay", () => {
  let currentPose = pose({ stage: stage(1, 300, 1440), pieces: 2 });   // CORES, not seated
  const { rig } = makeCtx({ landmarkView: { pose: () => currentPose } });
  let ts = 1000;
  const step = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts, activeState()); };
  step();
  assert.equal(rig.debug().seq.stageIdx, 1, "starts at the confirmed cores stage");

  // Watch the span seat LIVE (a non-snap observe fires the one-shot sweep).
  currentPose = pose({ stage: stage(3, 1440, 1440), pieces: 6, revision: 2 });
  for (let i = 0; i < 5; i++) step();
  let d = rig.debug();
  assert.equal(d.seq.stageIdx, 3, "live: advanced to the glazing stage");
  assert.equal(d.seq.seatConfirmed, true, "live: the span seated");
  assert.equal(d.seq.sweepFired, true, "live: the inspection sweep fired once");

  // Roam away (the anchor leaves the window) -> explicit retire drops all state.
  rig.update(0.016, ts + 16, { anchor: null, cut: false });
  d = rig.debug();
  assert.equal(d.active, false, "roamed away: inactive");
  assert.equal(d.seq, null, "roamed away: sequence state dropped");
  assert.equal(rig.group.visible, false, "roamed away: group hidden");

  // Return to the SAME anchor at the SAME confirmed revision -> fresh snap.
  rig.update(0.016, ts + 32, activeState());
  d = rig.debug();
  assert.equal(d.active, true, "returned: active again");
  assert.equal(d.seq.stageIdx, 3, "returned: at the confirmed stage immediately");
  assert.equal(d.seq.seatConfirmed, true, "returned: the seated result shows at once");
  assert.equal(d.seq.sweepFired, false, "returned: the one-shot sweep is NOT replayed");
  assert.equal(d.anchoredAt.x, ANCHOR_A.x, "returned: re-bound to the same anchor");
});

test("generation change: a new anchor re-places the site and re-snaps (never replays the old one)", () => {
  const p = pose({ stage: stage(3, 1440, 1440), pieces: 6, revision: 2 });
  const { rig } = makeCtx({ landmarkView: { pose: () => p } });
  let ts = 1000;
  const stepA = (ms = 100) => { ts += ms; rig.update(ms / 1000, ts, activeState(ANCHOR_A)); };
  stepA();
  stepA();
  assert.equal(rig.debug().anchoredAt.x, ANCHOR_A.x);
  const posA = { x: rig.group.position.x, z: rig.group.position.z };

  // Seed/window generation change -> the anchor moves.
  const anchorB = { x: 55, y: 60, gy: 5 };
  ts += 100;
  rig.update(0.1, ts, activeState(anchorB));
  const d = rig.debug();
  assert.equal(d.anchoredAt.x, anchorB.x, "re-bound to the new anchor");
  const ex = anchorB.x - CX - SITE_CENTROID.x, ez = anchorB.y - CZ - SITE_CENTROID.z;
  assert.ok(Math.abs(rig.group.position.x - ex) < 1e-9 && Math.abs(rig.group.position.z - ez) < 1e-9,
    "the group moved to the new anchor transform");
  assert.notEqual(rig.group.position.x, posA.x, "placement actually changed");
  assert.equal(d.active, true, "still active at the new anchor");
  assert.equal(d.seq.stageIdx, 3, "the new site snapped to the confirmed stage");
  assert.equal(d.seq.seatConfirmed, true, "the new site shows the seated result at once");
});

test("cutaway: the structure fades under the existing policy and restores when clear", () => {
  const p = pose({ stage: stage(1, 300, 1440), pieces: 2 });
  const { rig } = makeCtx({ landmarkView: { pose: () => p } });
  let ts = 1000;
  const step = (cut) => { ts += 100; rig.update(0.1, ts, activeState(ANCHOR_A, cut)); };
  step(false);
  const steel = rig.mats[0];                 // matSteel — first structural material
  assert.ok(steel, "structural material exists");
  assert.equal(steel.transparent, false, "opaque at rest");
  assert.equal(steel.opacity, 1, "full opacity at rest");
  // Worm under / sightline through -> fade.
  for (let i = 0; i < 15; i++) step(true);
  assert.ok(rig.debug().ghost > 0.9, `the cutaway eases in (ghost=${rig.debug().ghost})`);
  assert.equal(steel.transparent, true, "the structure turns translucent");
  assert.ok(steel.opacity < 0.5 && steel.opacity > 0, `the structure fades (opacity=${steel.opacity})`);
  // Clear -> restore.
  for (let i = 0; i < 20; i++) step(false);
  assert.ok(rig.debug().ghost < 0.1, `the cutaway eases out (ghost=${rig.debug().ghost})`);
  assert.equal(steel.transparent, false, "the structure is opaque again");
  assert.equal(steel.opacity, 1, "full opacity restored");
});

test("reduced motion: the cutaway fade snaps instead of easing", () => {
  const p = pose({ stage: stage(1, 300, 1440), pieces: 2 });
  const { rig } = makeCtx({ landmarkView: { pose: () => p } }, { reducedMotion: () => true });
  rig.update(0.016, 1000, activeState(ANCHOR_A, true));
  assert.ok(rig.debug().ghost > 0.99, "reduced motion: the fade snaps in one frame");
  assert.equal(rig.mats[0].transparent, true, "reduced motion: the structure is translucent at once");
});

test("dispose: the group leaves the scene and the rig frees its own materials", () => {
  const p = pose({ stage: stage(1, 300, 1440), pieces: 2 });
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
  const p = pose({ stage: stage(1, 300, 1440), pieces: 2 });
  const { rig } = makeCtx({ landmarkView: { pose: () => p } });
  rig.update(0.016, 1000, activeState());
  assert.equal(rig.debug().active, true);
  rig.reset();
  const d = rig.debug();
  assert.equal(d.active, false, "reset deactivates");
  assert.equal(d.anchoredAt, null, "reset clears the cached anchor");
  assert.equal(d.seq, null, "reset drops the sequence");
  assert.equal(d.built, true, "reset preserves the built art (fixed SITE_ART, reusable across a world switch)");
  // A subsequent update re-binds from scratch.
  rig.update(0.016, 1100, activeState());
  assert.equal(rig.debug().active, true, "re-binds after reset");
  assert.equal(rig.debug().anchoredAt.x, ANCHOR_A.x, "re-bound to the anchor after reset");
});

test("exactly one span, one cable, one hook — plus the site's own static crane", () => {
  const p = pose({ stage: stage(2, 400, 720), pieces: 4 });
  const { rig } = makeCtx({ landmarkView: { pose: () => p } });
  rig.update(0.016, 1000, activeState());
  assert.equal(named(rig, "works-span"), 1, "one span");
  assert.equal(named(rig, "works-cable"), 1, "one cable");
  assert.equal(named(rig, "works-hook"), 1, "one hook");
  // The crane the site owns (Arena's static crane is never built in Sandbox).
  for (const n of ["site-crane-mast", "site-crane-jib", "site-crane-counter-jib", "site-crane-counterweight", "site-crane-cab"]) {
    assert.equal(named(rig, n), 1, `the crane part ${n} is built once`);
    assert.equal(part(rig, n).visible, true, `${n} is visible with the site`);
  }
});

test("the site runs off SITE_ART alone — Arena decor is never built in Sandbox", () => {
  // cityWorks.art stays null because Sandbox never builds the Arena city; the
  // site rig must still run (it reads the mirrored SITE_ART contract).
  assert.equal(cityWorks.art, null, "Arena decor was never built in this lane");
  const p = pose({ stage: stage(1, 300, 1440), pieces: 2 });
  const { rig } = makeCtx({ landmarkView: { pose: () => p } });
  rig.update(0.016, 1000, activeState());
  assert.equal(rig.debug().active, true, "the site animates without any Arena decor");
  assert.equal(rig.debug().built, true, "the site built its own art from SITE_ART");
});