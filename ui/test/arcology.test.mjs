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
  for (const [theme, arch] of [["GARDEN", { id: "GARDEN" }], ["CYBER", { id: "GARDEN" }], ["MATRIX", null]]) {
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