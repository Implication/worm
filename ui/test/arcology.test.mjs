// worm#264 (P1 massing study) + worm#265 (P2 authored landmark) — CYBER
// arcology rig: lifecycle contract. The rig is the scenic massing landmark:
// separate ownership (own group / materials / instanced bays), self-gating
// (theme + arch + mode consistency + sandbox anchor), fixed Arena backdrop vs
// reproducible Sandbox world anchor, staged poses (early / active /
// near-complete), the cutaway fade and reduced motion, and explicit hide /
// reset / dispose. Scenery only: the rig never reads the worm (the renderer
// passes a cut request) — locked here with a throwing worm proxy.
import { test } from "node:test";
import assert from "node:assert/strict";

import { createArcologyRig } from "../src/rigs/arcology.js";
import {
  ARC_PARTS, ARC_BAY_FACES, ARC_BAY_MAX, ARC_STAGES, ARC_PLINTH_H, ARC_ARENA, ARC_ARENA_GROUND_Y,
  arcologyArtBounds,
} from "../src/arcology.js";
import { WORKS_STAGE_NAMES } from "../src/works-sequence.js";

// ---- Stub THREE (same discipline as cyber-site.test.mjs) --------------------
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
      this.visible = true;   // real THREE: InstancedMesh is an Object3D (visible by default)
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

// ---- Harness ---------------------------------------------------------------
const ANCHOR = { x: 40, y: -30, gy: 3 };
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
    ...gameOverrides,
  };
  const ctx = {
    box: {}, dummy, scene, game, tmpColor,
    reducedMotion: () => false,
    cx: CX, cz: CZ,
    ...ctxOverrides,
  };
  const rig = createArcologyRig(THREE, ctx);
  return { rig, scene, sceneGroups, game, ctx };
}

const sandboxState = (over) => ({ mode: "sandbox", anchor: ANCHOR, cut: false, stage: "near-complete", ...over });
const arenaState = (over) => ({ mode: "arena", anchor: null, cut: false, stage: "near-complete", ...over });

// ---- Gating -----------------------------------------------------------------

test("inactive for unrelated themes and non-CYBER arch (isolation)", () => {
  for (const [theme, arch] of [["GARDEN", { id: "GARDEN" }], ["CYBER", { id: "GARDEN" }], ["ARCTIC", null]]) {
    const { rig, game } = makeCtx({ env: { theme, weather: "CLEAR" }, arch });
    rig.update(0.016, 100, sandboxState());
    const d = rig.debug();
    assert.equal(d.active, false, `${theme}/${arch && arch.id}: never activates`);
    assert.equal(d.groupVisible, false);
    assert.equal(d.built, false, `${theme}/${arch && arch.id}: never builds`);
    assert.equal(game.worm, undefined);
  }
});

test("mode consistency: arena needs !sandbox, sandbox needs sandbox + anchor", () => {
  // Arena state while the world is sandboxed -> retired (no leak).
  let h = makeCtx({ sandbox: true });
  h.rig.update(0.016, 100, arenaState());
  assert.equal(h.rig.debug().active, false, "arena state in a sandbox world never activates");
  // Sandbox state without an anchor -> retired.
  h = makeCtx({ sandbox: true });
  h.rig.update(0.016, 100, sandboxState({ anchor: null }));
  assert.equal(h.rig.debug().active, false);
  // Arena state in the arena world -> active.
  h = makeCtx({ sandbox: false });
  h.rig.update(0.016, 100, arenaState());
  assert.equal(h.rig.debug().active, true);
  // Sandbox state in a sandbox world with an anchor -> active.
  h = makeCtx({ sandbox: true });
  h.rig.update(0.016, 100, sandboxState());
  assert.equal(h.rig.debug().active, true);
});

// ---- Construction + placement ------------------------------------------------

test("lazy build: first active frame constructs the massing, then places it", () => {
  const { rig } = makeCtx();
  assert.equal(rig.debug().built, false, "nothing is built before activation");
  rig.update(0.016, 100, sandboxState());
  const d = rig.debug();
  assert.equal(d.built, true);
  assert.equal(d.active, true);
  assert.equal(d.groupVisible, true);
  // Bounded creation: stage-0 meshes + the active group + the near group +
  // the bay pool.
  const stage0 = ARC_PARTS.filter((p) => p.stage === 0).length;
  assert.equal(d.partCount, stage0 + 3, "group children = stage-0 meshes + active group + near group + bays");
  assert.ok(d.bayCount > 100 && d.bayCount <= ARC_BAY_MAX,
    `bay pool bounded and populated (${d.bayCount} <= ${ARC_BAY_MAX})`);
});

test("sandbox placement keys off the anchor cell, never the camera or worm", () => {
  const { rig } = makeCtx();
  rig.update(0.016, 100, sandboxState());
  const g = rig.group;
  assert.equal(g.position.x, ANCHOR.x - CX);
  assert.equal(g.position.y, ANCHOR.gy + ARC_PLINTH_H, "group origin = plinth top at ground");
  assert.equal(g.position.z, ANCHOR.y - CZ);
  assert.equal(g.rotation.y, 0, "sandbox massing is axis-aligned");
  const d = rig.debug();
  assert.deepEqual(d.anchoredAt, { x: ANCHOR.x, y: ANCHOR.y, gy: ANCHOR.gy });
  assert.equal(d.mode, "sandbox");
});

test("arena placement is the fixed backdrop transform (never follows anything)", () => {
  const { rig } = makeCtx({ sandbox: false });
  rig.update(0.016, 100, arenaState());
  const g = rig.group;
  assert.equal(g.position.x, ARC_ARENA.x);
  assert.equal(g.position.y, ARC_ARENA_GROUND_Y + ARC_PLINTH_H);
  assert.equal(g.position.z, ARC_ARENA.z);
  assert.equal(g.rotation.y, ARC_ARENA.rotY);
  const d = rig.debug();
  assert.equal(d.mode, "arena");
  assert.equal(d.anchoredAt, null, "arena has no world anchor");
  // Moving the "camera" (simulated by a second update with a different state
  // object) must NOT move the group — the placement is fixed.
  const px = g.position.x, pz = g.position.z;
  rig.update(0.016, 200, arenaState());
  assert.equal(g.position.x, px);
  assert.equal(g.position.z, pz);
});

test("generation change re-places at the new anchor (no stale placement)", () => {
  const { rig } = makeCtx();
  rig.update(0.016, 100, sandboxState());
  const anchor2 = { x: -45, y: 33, gy: 0 };
  rig.update(0.016, 200, sandboxState({ anchor: anchor2 }));
  assert.equal(rig.group.position.x, anchor2.x - CX);
  assert.equal(rig.group.position.z, anchor2.y - CZ);
  assert.deepEqual(rig.debug().anchoredAt, { x: anchor2.x, y: anchor2.y, gy: anchor2.gy });
});

// ---- Staging -----------------------------------------------------------------

test("stage toggles the active + near-complete groups; bays tier with the pose; unknown stage defaults", () => {
  // Independent bay-count formula (same discipline as arcology-site.test.mjs):
  // prefix counts over the tier-ordered faces.
  const faceCount = (f) => {
    const cols = Math.max(1, Math.floor((2 * f.half - 0.2) / 0.9) + 1);
    const rows = Math.max(1, Math.floor((f.y1 - f.y0 - 0.2) / 1.15) + 1);
    return cols * rows;
  };
  const baysFor = (stage) => ARC_BAY_FACES
    .filter((f) => (f.tier ?? 0) <= ARC_STAGES.indexOf(stage))
    .reduce((sum, f) => sum + faceCount(f), 0);

  const { rig } = makeCtx();
  const groupOf = (name) => rig.group.children.find((c) => c.name === name);

  rig.update(0.016, 100, sandboxState({ stage: "near-complete" }));
  const active = groupOf("arcology-active");
  const near = groupOf("arcology-near");
  assert.ok(active, "active group exists");
  assert.ok(near, "near-complete group exists");
  assert.equal(active.visible, true);
  assert.equal(near.visible, true);
  assert.equal(rig.debug().bayCount, baysFor("near-complete"));
  // Census = EVERY visible node under the rig group (the recursive count):
  // root group + every part mesh (all visible at near-complete) + the two
  // staged groups + the bay pool = ARC_PARTS.length + 4.
  assert.equal(rig.debug().meshCensus.visibleMeshes,
    ARC_PARTS.length + 4, "census counts every visible node");

  rig.update(0.016, 200, sandboxState({ stage: "active" }));
  assert.equal(active.visible, true, "active pose shows the active additions");
  assert.equal(near.visible, false, "active pose hides the near-complete-only parts");
  assert.equal(rig.debug().bayCount, baysFor("active"), "bays tier with the pose");
  assert.equal(rig.debug().stage, "active");

  rig.update(0.016, 300, sandboxState({ stage: "early" }));
  assert.equal(active.visible, false, "early pose hides both staged groups");
  assert.equal(near.visible, false);
  assert.equal(rig.debug().bayCount, baysFor("early"), "early pose lights only ground-floor occupancy");
  assert.ok(baysFor("early") < baysFor("active") && baysFor("active") < baysFor("near-complete"),
    "occupancy grows monotonically across the pose ladder");

  rig.update(0.016, 400, sandboxState({ stage: "not-a-stage" }));
  assert.equal(near.visible, true, "unknown stage falls back to near-complete");
  assert.ok(ARC_STAGES.includes("early") && ARC_STAGES.includes("active")
    && ARC_STAGES.includes("near-complete"));
});

test("re-activation after hide restores the stage visibility at the same placement", () => {
  const { rig } = makeCtx();
  rig.update(0.016, 100, sandboxState());
  rig.hide();
  assert.equal(rig.debug().groupVisible, false);
  rig.update(0.016, 200, sandboxState());
  const active = rig.group.children.find((c) => c.name === "arcology-active");
  const near = rig.group.children.find((c) => c.name === "arcology-near");
  assert.equal(rig.debug().groupVisible, true);
  assert.equal(active.visible, true, "re-activation re-applies the stage (no stale hide)");
  assert.equal(near.visible, true, "re-activation re-applies the stage (no stale hide)");
});

// ---- Cutaway fade --------------------------------------------------------------

test("cutaway fade: structural mats fade, emissive accents stay lit", () => {
  const { rig } = makeCtx();
  rig.update(0.016, 100, sandboxState());
  // Drive the ghost to full cut over several frames.
  for (let i = 0; i < 60; i++) rig.update(0.016, 100 + i * 16, sandboxState({ cut: true }));
  const d = rig.debug();
  assert.ok(d.ghost > 0.9, `ghost eases toward 1 (${d.ghost})`);
  // Structural materials faded; the bay material (unlit windows) untouched.
  const std = rig.mats.filter((m) => m.roughness !== undefined && m.emissiveIntensity === 0);
  assert.ok(std.length >= 4, "structural standard materials exist");
  for (const m of std) {
    assert.equal(m.transparent, true, "structural mat transparent under full cut");
    assert.ok(m.opacity < 0.3, `structural mat faded (opacity ${m.opacity})`);
    assert.equal(m.depthWrite, false);
  }
  // Emissive accents keep their opacity (never touched by the fade).
  const emissive = rig.mats.filter((m) => m.emissiveIntensity > 0);
  assert.ok(emissive.length >= 4, "emissive accent materials exist");
  for (const m of emissive) {
    assert.ok(m.transparent !== true, "emissive accent never made transparent");
    assert.ok(m.opacity === undefined || m.opacity === 1, "emissive accent opacity untouched");
  }
  // Release the cut: structural mats restore.
  for (let i = 0; i < 60; i++) rig.update(0.016, 2000 + i * 16, sandboxState({ cut: false }));
  assert.ok(rig.debug().ghost < 0.1);
  for (const m of std) assert.equal(m.transparent, false, "structural mat restored");
});

test("reduced motion snaps the cutaway instantly", () => {
  const { rig } = makeCtx(null, { reducedMotion: () => true });
  rig.update(0.016, 100, sandboxState({ cut: true }));
  assert.ok(rig.debug().ghost >= 0.99, "reduced motion snaps the ghost");
});

// ---- Lifecycle: hide / reset / dispose ------------------------------------------

test("hide drops activation; reset drops the cached placement; dispose frees everything", () => {
  const { rig, sceneGroups } = makeCtx();
  rig.update(0.016, 100, sandboxState());
  assert.ok(sceneGroups.includes(rig.group));

  rig.hide();
  let d = rig.debug();
  assert.equal(d.active, false);
  assert.equal(d.groupVisible, false);
  assert.equal(d.built, true, "hide keeps the built art (cheap re-activation)");

  rig.reset();
  d = rig.debug();
  assert.equal(d.anchoredAt, null, "reset drops the cached placement");
  assert.equal(d.active, false);

  // Rebuild + dispose.
  rig.update(0.016, 200, sandboxState());
  assert.equal(rig.debug().built, true);
  const mats = [...rig.mats];
  assert.ok(mats.length >= 12, "rig owns a material pool");
  rig.dispose();
  assert.equal(sceneGroups.includes(rig.group), false, "dispose removes the group from the scene");
  for (const m of mats) assert.equal(m.disposed, true, "every rig material disposed");
  assert.equal(rig.mats.length, 0);
  d = rig.debug();
  assert.equal(d.built, false);
  assert.equal(d.active, false);
});

// ---- Departure content contract (worm#368) ------------------------------------
// The bay pool is scene-permanent BY DESIGN (membership never leaves the scene —
// the perf contract), but the CONTENT must drop with the activation: after a
// theme departure a non-CYBER theme must never render frozen CYBER geometry, and
// re-activation must restore every pool from built state (never resurrect a stale
// transform). The scene/decorBatches probes key on content (count), not scene
// membership — the same discipline as the visual-smoke departure guards.

/** Independent bay-count formula (same discipline as the staging test above). */
function baysForStage(stage) {
  const faceCount = (f) => {
    const cols = Math.max(1, Math.floor((2 * f.half - 0.2) / 0.9) + 1);
    const rows = Math.max(1, Math.floor((f.y1 - f.y0 - 0.2) / 1.15) + 1);
    return cols * rows;
  };
  return ARC_BAY_FACES
    .filter((f) => (f.tier ?? 0) <= ARC_STAGES.indexOf(stage))
    .reduce((sum, f) => sum + faceCount(f), 0);
}

test("boot-in-CYBER holds zero arcology content until the activation trigger fires", () => {
  const { rig } = makeCtx();   // CYBER theme + arch from boot, no phase history
  const d0 = rig.debug();
  assert.equal(d0.built, false, "nothing is constructed before the first active frame");
  assert.equal(d0.bayCount, 0, "no bay instances exist before activation");
  assert.equal(d0.partCount, 0, "no pool meshes exist before activation");
  rig.update(0.016, 100, sandboxState());   // the trigger: the first gated frame
  assert.ok(rig.debug().bayCount > 0, "the first active frame lights the pool");
});

test("theme departure zeroes the bay pool content (no frozen CYBER instances)", () => {
  const { rig, game } = makeCtx();   // CYBER theme + CYBER arch, sandbox world
  rig.update(0.016, 100, sandboxState());
  const partCountBefore = rig.debug().partCount;
  assert.ok(rig.debug().bayCount > 0, "the active rig lights its bay pool");

  // Production theme departure: the self-gate drops on the next frame.
  game.env.theme = "CHRISTMAS";
  rig.update(0.016, 200, sandboxState());
  const d = rig.debug();
  assert.equal(d.active, false, "departure drops the activation state");
  assert.equal(d.groupVisible, false);
  assert.equal(d.bayCount, 0,
    "departure zeroes the bay pool instances — a non-CYBER theme renders no frozen CYBER geometry (worm#368)");
  assert.equal(d.partCount, partCountBefore, "the pool stays scene-permanent (membership unchanged)");
});

test("explicit hide() and reset() take the same zeroed-content path", () => {
  const { rig } = makeCtx();
  rig.update(0.016, 100, sandboxState());
  rig.hide();
  assert.equal(rig.debug().bayCount, 0, "hide() zeroes the pool content (window eviction / theme retire)");
  rig.update(0.016, 200, sandboxState());
  assert.ok(rig.debug().bayCount > 0, "re-activation restores the pool from built state");
  rig.reset();
  assert.equal(rig.debug().bayCount, 0, "reset() zeroes the pool content");
});

test("CYBER→X→CYBER re-activates with fresh growth state (no stale-transform resurrection)", () => {
  const { rig, game } = makeCtx();
  rig.update(0.016, 100, sandboxState({ stage: "active" }));
  const before = rig.debug().bayCount;
  assert.equal(before, baysForStage("active"));

  game.env.theme = "GARDEN";
  rig.update(0.016, 200, sandboxState({ stage: "active" }));
  assert.equal(rig.debug().bayCount, 0, "the departed theme renders no arcology instances");

  // Return leg at a DIFFERENT stage + anchor: the count re-tiers from the
  // requested pose — it never resurrects the frozen pre-departure value.
  game.env.theme = "CYBER";
  const anchor2 = { x: -12, y: 44, gy: 1 };
  rig.update(0.016, 300, sandboxState({ stage: "early", anchor: anchor2 }));
  const d = rig.debug();
  assert.equal(d.active, true);
  assert.equal(d.bayCount, baysForStage("early"),
    "re-activation re-tiers the pool for the new pose (fresh growth state)");
  assert.ok(d.bayCount < before, "the early pose lights fewer bays than the frozen active count");
  assert.deepEqual(d.anchoredAt, { x: anchor2.x, y: anchor2.y, gy: anchor2.gy });
});

test("the story lane departs dark too: story group hidden + occupy pool zeroed, restored on re-activation", () => {
  const { rig, game } = makeCtx({ landmarkView: { pose: () => poseAt(2, 0.6) } });
  rig.update(0.016, 100, sandboxState());
  assert.equal(rig.debug().story.visible, true, "the live story lane is visible while CYBER");
  const occupy = storyMesh(rig, "arcology-occupy");
  assert.ok(occupy && occupy.count > 0, "the occupy pool is populated while active");
  const activeBays = rig.debug().bayCount;

  game.env.theme = "CHRISTMAS";
  rig.update(0.016, 200, sandboxState());
  const d = rig.debug();
  assert.equal(d.story.visible, false, "departure hides the story group (no frozen hoist/occupancy)");
  assert.equal(occupy.count, 0, "departure zeroes the occupy pool content");
  assert.equal(d.bayCount, 0);

  game.env.theme = "CYBER";
  rig.update(0.016, 300, sandboxState());
  const d2 = rig.debug();
  assert.equal(d2.story.visible, true, "re-activation re-shows the story lane");
  assert.ok(occupy.count > 0, "re-activation restores the occupy pool from built state");
  assert.ok(d2.bayCount > 0 && d2.bayCount <= activeBays,
    "the story lane re-tiers to the confirmed pose after re-activation");
});

// ---- Scenery-only contract --------------------------------------------------------

test("the rig never reads the worm (throwing proxy proves it)", () => {
  const boom = new Proxy({}, {
    get() { throw new Error("rig touched game.worm"); },
    set() { throw new Error("rig wrote game.worm"); },
  });
  const { rig } = makeCtx({ worm: boom });
  // Every state shape must run without touching the worm.
  rig.update(0.016, 100, sandboxState());
  rig.update(0.016, 200, sandboxState({ cut: true }));
  rig.update(0.016, 300, arenaState());
  rig.update(0.016, 350, sandboxState({ stage: "active" }));
  rig.update(0.016, 400, sandboxState({ stage: "early" }));
  rig.hide();
  rig.reset();
  rig.dispose();
});

// ---- Deterministic identity ----------------------------------------------------------

test("identical inputs produce identical builds (deterministic bay pool)", () => {
  const a = makeCtx();
  const b = makeCtx();
  a.rig.update(0.016, 100, sandboxState());
  b.rig.update(0.016, 100, sandboxState());
  const da = a.rig.debug(), db = b.rig.debug();
  assert.equal(da.bayCount, db.bayCount);
  assert.equal(da.partCount, db.partCount);
  assert.deepEqual(da.meshCensus, db.meshCensus);
  assert.equal(da.topY, db.topY);
  assert.equal(da.topY, arcologyArtBounds().y1, "debug top matches the derived contract");
});

// =============================================================================
// worm#266 (P3): the confirmed construction story lane. The rig consumes
// game.landmarkView.pose() — the SAME confirmed server project the Night Shift
// worksite consumes — as an ADDITIONAL visual presentation. With no confirmed
// pose the P2 presentation seam stays byte-for-byte intact. These assert the
// wiring AND the rendered result (named story meshes), not just counters (the
// issue's acceptance criterion: a pose counter alone is insufficient).
// =============================================================================

/** A valid confirmed landmark pose at a given stage index / work fraction. */
function poseAt(stageIdx, workFrac, over = {}) {
  const target = 8;
  return {
    site_id: "cyber:1337",
    stage: { index: stageIdx, name: WORKS_STAGE_NAMES[stageIdx], target, work: workFrac * target },
    phase: "WORKING",
    revision: 1,
    pieces: 0,
    cycle: 1,
    ...over,
  };
}

/** The named story mesh inside the rig's group (stub THREE records .visible). */
function storyMesh(rig, name) {
  const sg = rig.group.children.find((c) => c.name === "arcology-story");
  return sg ? sg.children.find((c) => c.name === name) || null : null;
}
function storyVisible(rig, name) {
  const m = storyMesh(rig, name);
  return m ? m.visible : undefined;
}

test("the story lane builds only when a confirmed pose exists; else the seam lane stays intact", () => {
  // No landmarkView at all (legacy P2 world) -> seam lane, story never built.
  const seam = makeCtx();
  seam.rig.update(0.016, 100, sandboxState({ stage: "active" }));
  const ds = seam.rig.debug();
  assert.equal(ds.story.built, false, "no pose source -> the story rig is never built");
  assert.equal(ds.stage, "active", "the seam lane still drives the discrete stage");
  const stage0 = ARC_PARTS.filter((p) => p.stage === 0).length;
  assert.equal(ds.partCount, stage0 + 3, "seam-lane partCount is unchanged (no story group)");

  // A pose source that returns null -> seam lane.
  const nullPose = makeCtx({ landmarkView: { pose: () => null } });
  nullPose.rig.update(0.016, 100, sandboxState({ stage: "early" }));
  assert.equal(nullPose.rig.debug().story.built, false);
  assert.equal(nullPose.rig.debug().stage, "early");

  // A confirmed pose -> story lane built (bounded: exactly +1 story-group child).
  const live = makeCtx({ landmarkView: { pose: () => poseAt(2, 0.6) } });
  live.rig.update(0.016, 100, sandboxState());
  const d = live.rig.debug();
  assert.equal(d.story.built, true, "a confirmed pose builds the story rig");
  assert.equal(d.story.visible, true);
  assert.ok(d.story.meshCount >= 9, `story meshes are bounded but present (got ${d.story.meshCount})`);
  assert.equal(d.partCount, stage0 + 4, "the story lane adds exactly one story group child");
  assert.equal(d.story.active, true);
  assert.equal(d.story.siteId, "cyber:1337");
});

test("bay lighting grows CONTINUOUSLY with the confirmed fraction, monotonic and finer than the 3 seams", () => {
  // Total lit bays at full completion (tierF=5 -> bayFrac=1).
  const full = makeCtx({ landmarkView: { pose: () => poseAt(4, 1) } });
  full.rig.update(0.016, 100, sandboxState());
  const T = full.rig.debug().bayCount;
  assert.ok(T > 100 && T <= ARC_BAY_MAX, `total bays ~145 (got ${T})`);

  // Each fresh rig observes exactly one confirmed fraction; the rig maps
  // round(bayFrac * T) onto its instanced-bay pool.
  const bayAt = (stageIdx, workFrac) => {
    const h = makeCtx({ landmarkView: { pose: () => poseAt(stageIdx, workFrac) } });
    h.rig.update(0.016, 100, sandboxState());
    return h.rig.debug().bayCount;
  };
  const b0 = bayAt(0, 0);      // tierF 0.0
  const b05 = bayAt(0, 0.5);   // tierF 0.5 (SAME discrete stage as b0)
  const b1 = bayAt(0, 1);      // tierF 1.0 (SAME discrete stage)
  const b2 = bayAt(1, 1);      // tierF 2.0
  const b3 = bayAt(3, 0);      // tierF 3.0
  const b5 = bayAt(4, 1);      // tierF 5.0
  assert.equal(b0, 0, "an empty early site lights zero bays");
  assert.equal(b5, T, "full completion lights every bay");
  // Monotonic + CONTINUOUS: two poses in the SAME discrete stage light different
  // counts (the seam lane could only ever give one discrete prefix per stage).
  assert.ok(b0 < b05 && b05 < b1, `continuous growth within one stage (${b0} < ${b05} < ${b1})`);
  assert.ok(b1 < b2 && b2 < b3 && b3 < b5, "monotonic across stages");
  // Finer than the 3 discrete seams: many distinct counts, not 3.
  const distinct = new Set([b0, b05, b1, b2, b3, b5]).size;
  assert.ok(distinct >= 5, `the continuous lane yields many distinct bay counts (got ${distinct})`);
  // Front-loaded / "sooner": the sparse early site is already visibly active.
  assert.ok(b1 > 0, "the early tier lights bays as soon as confirmed work lands");
});

test("a live mid-lift pose renders the hoist load + work light; a held site goes dark", () => {
  // BRIDGE_LIFT mid-travel (unseated): the slung load + cable + work light show.
  const lift = makeCtx({ landmarkView: { pose: () => poseAt(2, 0.6) } });
  lift.rig.update(0.016, 100, sandboxState());
  assert.equal(storyVisible(lift.rig, "arc-story-load"), true, "mid-lift renders the slung load");
  assert.equal(storyVisible(lift.rig, "arc-story-cable"), true);
  assert.equal(storyVisible(lift.rig, "arc-story-worklight"), true, "WORKING lights the work face");
  assert.equal(lift.rig.debug().story.seatConfirmed, false, "0.6 < descentEnd(0.82): not seated");

  // HOLDING (occupied): the work face goes dark (a held site is not under construction).
  const held = makeCtx({ landmarkView: { pose: () => poseAt(4, 1, { phase: "HOLDING" }) } });
  held.rig.update(0.016, 100, sandboxState());
  assert.equal(storyVisible(held.rig, "arc-story-worklight"), false, "HOLDING darkens the work face");
  assert.equal(held.rig.debug().story.occupied, true);
});

test("a confirmed repair brace + durable scar render from the pose, never from local weather", () => {
  // REPAIRING with a named bay + progress -> the brace shows on that bay.
  const repair = makeCtx({ landmarkView: { pose: () => poseAt(3, 0.5, {
    phase: "REPAIRING", revision: 2, pieces: 10,
    repair: { bay: "CORE_WEST", work: 4, target: 8 },
  }) } });
  repair.rig.update(0.016, 100, sandboxState());
  assert.equal(storyVisible(repair.rig, "arc-story-brace-a"), true, "confirmed REPAIRING renders the brace");
  assert.equal(storyVisible(repair.rig, "arc-story-brace-b"), true);
  assert.equal(repair.rig.debug().story.repairBay, "CORE_WEST");

  // A durable last_scar renders the scar seam.
  const scarred = makeCtx({ landmarkView: { pose: () => poseAt(3, 1, {
    revision: 3, pieces: 12, last_scar: { id: "scar-1", bay: "CORE_EAST", seam: "weld" },
  }) } });
  scarred.rig.update(0.016, 100, sandboxState());
  assert.equal(storyVisible(scarred.rig, "arc-story-scar"), true, "a durable scar renders");
  assert.equal(scarred.rig.debug().story.scarId, "scar-1");

  // Same RAIN weather, but a WORKING pose with no repair/scar facts -> no brace/scar.
  // (The story lane reads ONLY the confirmed pose, never game.env.weather.)
  const rainy = makeCtx({ env: { theme: "CYBER", weather: "RAIN" }, landmarkView: { pose: () => poseAt(3, 1) } });
  rainy.rig.update(0.016, 100, sandboxState());
  assert.equal(storyVisible(rainy.rig, "arc-story-brace-a"), false, "weather never fabricates a brace");
  assert.equal(storyVisible(rainy.rig, "arc-story-scar"), false, "weather never fabricates a scar");
});

test("a world/seed change (site_id) resets the story and snaps to the new site", () => {
  let cur = poseAt(4, 1);  // fully built site A
  const h = makeCtx({ landmarkView: { pose: () => cur } });
  h.rig.update(0.016, 100, sandboxState());
  assert.equal(h.rig.debug().story.siteId, "cyber:1337");
  const fullA = h.rig.debug().bayCount;
  assert.ok(fullA > 100);
  // Switch to a DIFFERENT mid-lift site B (different site_id): the machine
  // resets and snaps to B's own confirmed construction — never a replay of A.
  cur = { ...poseAt(2, 0.6), site_id: "cyber:9999" };
  h.rig.update(0.016, 200, sandboxState());
  const d = h.rig.debug();
  assert.equal(d.story.siteId, "cyber:9999", "site_id change resets the story");
  assert.equal(d.story.active, true);
  assert.ok(d.bayCount > 0 && d.bayCount < fullA, `site B snaps to its own earlier construction (${d.bayCount} < ${fullA})`);
  assert.equal(storyVisible(h.rig, "arc-story-load"), true, "site B's live hoist shows");
  assert.ok(d.story.counters.siteChanges >= 1);
});

test("a return / late hydration snaps to the current construction without replaying", () => {
  // A fresh rig whose FIRST pose is already a late, mid-construction site shows
  // that result immediately (needSnap), never an arrival ease from empty.
  const late = makeCtx({ landmarkView: { pose: () => poseAt(2, 0.6) } });
  late.rig.update(0.016, 100, sandboxState());
  const d = late.rig.debug();
  assert.ok(d.story.counters.snaps >= 1, "first hydration snaps");
  assert.ok(d.bayCount > 0, "the late site shows its confirmed construction at once");
});

test("the story lane is deterministic (identical poses -> identical bay counts)", () => {
  const a = makeCtx({ landmarkView: { pose: () => poseAt(2, 0.6) } });
  const b = makeCtx({ landmarkView: { pose: () => poseAt(2, 0.6) } });
  a.rig.update(0.016, 100, sandboxState());
  b.rig.update(0.016, 100, sandboxState());
  assert.equal(a.rig.debug().bayCount, b.rig.debug().bayCount);
  assert.equal(a.rig.debug().story.tierF, b.rig.debug().story.tierF);
});