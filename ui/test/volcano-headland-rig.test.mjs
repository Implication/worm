// worm#194 (K5) — VOLCANO headland rig: lifecycle contract.
// The rig is the SANDBOX sibling of the Arena's curved shore (volcano-seasons
// buildShore, scoped by volcanoHeadlandShore) + the K4 coast beacon lamp
// line, rendered at ONE reproducible world anchor in the streamed window with
// separate ownership (own group/materials/batches). These tests lock the
// site-lifetime contract the issue demands:
//   * self-gating (sandbox + VOLCANO theme + archipelago style + anchor +
//     confirmed season)
//   * window binding (the group sits at the documented anchor transform —
//     ground plane reseated, never the camera / the worm)
//   * season snap on the CONFIRMED seam (URL > landmark stage > default):
//     same bounded capacity, fixed slots, no growth across season changes
//   * generation change re-places + re-snaps (never replays the old site);
//     a return to the SAME anchor + season keeps state (zero idle writes)
//   * explicit hide / reset / dispose with no references to evicted objects
//   * the cutaway fade (existing policy) ghosts STRUCTURAL mats only — foam
//     and lamps stay lit; reduced motion snaps instantly
//   * bounded counts: capacity = the max over the four frozen seasons
// Scenery only: the rig never reads the worm (the renderer passes a cut
// request) and never reads a clock (the pose is frozen art).
import { test } from "node:test";
import assert from "node:assert/strict";

import { createVolcanoHeadlandRig } from "../src/rigs/volcano-headland.js";
import {
  volcanoHeadlandTransform, VOLCANO_HEADLAND_CENTROID, VOLCANO_HEADLAND_GROUND,
  VOLCANO_HEADLAND_LAMP,
} from "../src/volcano-headland.js";
import {
  VOLCANO_SEASONS, DEFAULT_VOLCANO_SEASON, volcanoHeadlandShore,
} from "../src/volcano-seasons.js";

// ---- Stub THREE (same discipline as garden-site-rig.test.mjs) --------------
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
  InstancedMesh: class {
    constructor(geo, material, count) {
      this.material = material;
      this.count = count;
      this.visible = true;
      this.frustumCulled = true;
      this.instanceMatrix = { setUsage() {}, needsUpdate: false };
      this.instanceColor = null;
      this.written = [];   // test observation: every setMatrixAt payload
    }
    setColorAt() { if (!this.instanceColor) this.instanceColor = { needsUpdate: false }; }
    setMatrixAt(i) {
      this.written.push({
        i,
        x: dummy.position.x, y: dummy.position.y, z: dummy.position.z,
        sx: dummy.scale.x, sy: dummy.scale.y, sz: dummy.scale.z,
        yaw: dummy.rotation.y,
      });
    }
    dispose() { this.disposed = true; }
  },
  MeshStandardMaterial: class { constructor(o) { Object.assign(this, o); } dispose() { this.disposed = true; } },
  MeshBasicMaterial: class { constructor(o) { Object.assign(this, o); } dispose() { this.disposed = true; } },
};
// The dummy records the transform of every setBox call (base-Y convention).
let matrixWrites = 0;
const dummy = {
  position: vec3(),
  rotation: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
  scale: { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; }, setScalar(s) { this.x = s; this.y = s; this.z = s; } },
  updateMatrix() { matrixWrites++; },
  matrix: {},
};
const tmpColor = { set() { return this; } };

// ---- Harness ----------------------------------------------------------------
const ANCHOR_A = { x: 44, y: -52, gy: 0 };
const CX = 10, CZ = 20;

function makeCtx(gameOverrides) {
  const sceneGroups = [];
  const scene = {
    add(g) { sceneGroups.push(g); },
    remove(g) { const i = sceneGroups.indexOf(g); if (i >= 0) sceneGroups.splice(i, 1); },
  };
  const game = {
    env: { theme: "VOLCANO", weather: "CLEAR" },
    sandbox: true,
    seed: 1337,
    arch: { volcano: { style: "archipelago" } },
    ...gameOverrides,
  };
  return { scene, sceneGroups, game };
}

function makeRig(gameOverrides) {
  const { scene, sceneGroups, game } = makeCtx(gameOverrides);
  const rig = createVolcanoHeadlandRig(THREE, {
    box: {}, dummy, scene, game, tmpColor,
    reducedMotion: () => false, cx: CX, cz: CZ,
  });
  return { rig, scene, sceneGroups, game };
}

const state = (over) => ({
  anchor: ANCHOR_A,
  cut: false,
  season: DEFAULT_VOLCANO_SEASON,
  ...over,
});

// ---- self-gating -------------------------------------------------------------

test("the rig stays dark off-theme, off-style, off-sandbox, or anchorless", () => {
  const cases = [
    ["non-VOLCANO theme", { env: { theme: "GARDEN", weather: "CLEAR" } }, state()],
    ["non-archipelago style", { arch: { volcano: { style: "atoll" } } }, state()],
    ["no arch", { arch: null }, state()],
    ["not sandbox", { sandbox: false }, state()],
  ];
  for (const [name, ov, st] of cases) {
    const { rig, game } = makeRig(ov);
    rig.update(0.016, 1000, st);
    assert.equal(rig.debug().active, false, `${name}: inactive`);
    assert.equal(rig.group.visible, false, `${name}: group hidden`);
    void game;
  }
  // Anchorless (window eviction) retires even on-theme.
  const { rig } = makeRig();
  rig.update(0.016, 1000, state());
  assert.equal(rig.debug().active, true);
  rig.update(0.016, 1016, state({ anchor: null }));
  assert.equal(rig.debug().active, false, "eviction retires the rig");
  assert.equal(rig.group.visible, false);
});

test("an invalid season never activates the rig", () => {
  const { rig } = makeRig();
  rig.update(0.016, 1000, state({ season: "NOT_A_SEASON" }));
  assert.equal(rig.debug().active, false);
});

// ---- window binding ----------------------------------------------------------

test("the group sits at the documented anchor transform (never camera/worm)", () => {
  const { rig } = makeRig();
  rig.update(0.016, 1000, state());
  const t = volcanoHeadlandTransform(ANCHOR_A, CX, CZ);
  assert.equal(rig.group.position.x, t.x);
  assert.equal(rig.group.position.y, t.y);
  assert.equal(rig.group.position.z, t.z);
  // The reseat maps the art ground plane onto the anchor ground.
  assert.equal(rig.group.position.y + VOLCANO_HEADLAND_GROUND, ANCHOR_A.gy);
});

// ---- bounded batches + season snap -------------------------------------------

test("batch capacity is the max over the four frozen seasons (no growth)", () => {
  const { rig } = makeRig();
  rig.update(0.016, 1000, state());
  const d = rig.debug();
  let maxStones = 0, maxFoams = 0;
  for (const s of VOLCANO_SEASONS) {
    const p = volcanoHeadlandShore(s);
    maxStones = Math.max(maxStones, p.stones.length);
    maxFoams = Math.max(maxFoams, p.foams.length);
  }
  const lamps = volcanoHeadlandShore(DEFAULT_VOLCANO_SEASON).lamps.length;
  assert.equal(d.meshCensus.stones, maxStones + lamps, "stone capacity = max season + posts");
  assert.equal(d.meshCensus.foams, maxFoams, "foam capacity = max season");
  assert.equal(d.meshCensus.lamps, lamps, "one lamp per coast socket");
});

test("season snap rewrites the SAME slots (fixed capacity, no replay)", () => {
  const { rig } = makeRig();
  rig.update(0.016, 1000, state({ season: "SPRING_RUNOFF" }));
  const d1 = rig.debug();
  const cap = d1.meshCensus.stones;
  rig.update(0.016, 1016, state({ season: "WINTER_CRUST" }));
  const d2 = rig.debug();
  assert.equal(d2.meshCensus.stones, cap, "capacity unchanged across seasons");
  assert.equal(d2.season, "WINTER_CRUST");
  // Winter carries MORE stones than spring — the extra slots were written.
  const winter = volcanoHeadlandShore("WINTER_CRUST");
  const spring = volcanoHeadlandShore("SPRING_RUNOFF");
  assert.ok(winter.stones.length > spring.stones.length, "winter is the max season");
  // Every capacity slot was touched by the snap (none left stale from build).
  const mesh = rig.group.children.find((c) => c.name === "volcano-headland-stones");
  const touched = new Set(mesh.written.map((w) => w.i));
  for (let i = 0; i < cap; i++) assert.ok(touched.has(i), `slot ${i} written by the snap`);
});

test("the snap honors the base-Y convention (position.y = artY + sy/2)", () => {
  const { rig } = makeRig();
  rig.update(0.016, 1000, state({ season: "SPRING_RUNOFF" }));
  const pose = volcanoHeadlandShore("SPRING_RUNOFF");
  const stoneMesh = rig.group.children.find((c) => c.name === "volcano-headland-stones");
  const lampMesh = rig.group.children.find((c) => c.name === "volcano-headland-lamps");
  // Last write per slot wins (the snap rewrites the season slots).
  const lastBySlot = new Map();
  for (const w of stoneMesh.written) lastBySlot.set(w.i, w);
  // Slot 0 = the first beach stone: base-Y means the instance CENTER sits at
  // artY + sy/2 (the Arena db() convention — never the raw art y).
  const r0 = pose.stones[0];
  const w0 = lastBySlot.get(0);
  assert.ok(w0, "slot 0 written");
  assert.equal(w0.y, r0.y + r0.sy / 2, "stone center = artY + sy/2");
  assert.equal(w0.x, r0.x);
  assert.equal(w0.z, r0.z);
  assert.equal(w0.yaw, 0, "translation-only art (yaw 0)");
  // The permanent lamp line: base = socket.y + dy, center = base + sy/2.
  const lampLast = new Map();
  for (const w of lampMesh.written) lampLast.set(w.i, w);
  for (let i = 0; i < pose.lamps.length; i++) {
    const l = pose.lamps[i];
    const w = lampLast.get(i);
    assert.ok(w, `lamp ${i} written`);
    assert.equal(w.x, l.x);
    assert.equal(w.y, l.y + VOLCANO_HEADLAND_LAMP.dy + VOLCANO_HEADLAND_LAMP.sy / 2,
      `lamp ${i} base-Y`);
    assert.equal(w.sx, VOLCANO_HEADLAND_LAMP.sx);
  }
});

test("repeated season changes never grow the batches (A->B->A stability)", () => {
  const { rig } = makeRig();
  rig.update(0.016, 1000, state({ season: "SPRING_RUNOFF" }));
  const before = rig.debug().meshCensus;
  for (let i = 0; i < 6; i++) {
    const s = VOLCANO_SEASONS[i % VOLCANO_SEASONS.length];
    rig.update(0.016, 1000 + i * 16, state({ season: s }));
  }
  const after = rig.debug().meshCensus;
  assert.deepEqual(after, before, "census identical after repeated season cycling");
});

// ---- generation change + return ----------------------------------------------

test("a generation change re-places and re-snaps (never replays)", () => {
  const { rig } = makeRig();
  rig.update(0.016, 1000, state({ season: "AUTUMN_OVERFLOW" }));
  const anchorB = { x: -48, y: 41, gy: 0.32 };
  rig.update(0.016, 1016, state({ anchor: anchorB, season: "WINTER_CRUST" }));
  const t = volcanoHeadlandTransform(anchorB, CX, CZ);
  assert.equal(rig.group.position.x, t.x, "re-placed at the new anchor");
  assert.equal(rig.debug().anchoredAt.x, anchorB.x);
  assert.equal(rig.debug().season, "WINTER_CRUST", "re-snapped at the new anchor");
  // Return to A: re-placed again, no replay of B's beats (static art).
  rig.update(0.016, 1032, state({ season: "AUTUMN_OVERFLOW" }));
  const ta = volcanoHeadlandTransform(ANCHOR_A, CX, CZ);
  assert.equal(rig.group.position.x, ta.x);
  assert.equal(rig.debug().season, "AUTUMN_OVERFLOW");
});

test("a return to the SAME anchor + season writes nothing (idle frames)", () => {
  const { rig } = makeRig();
  rig.update(0.016, 1000, state({ season: "SUMMER_PRESSURE" }));
  matrixWrites = 0;
  for (let i = 0; i < 10; i++) rig.update(0.016, 1016 + i * 16, state({ season: "SUMMER_PRESSURE" }));
  assert.equal(matrixWrites, 0, "idle frames write zero matrices");
});

// ---- cutaway + reduced motion --------------------------------------------------

test("the cutaway ghosts structural mats only; foam and lamps stay lit", () => {
  const { rig } = makeRig();
  rig.update(0.016, 1000, state({ cut: true }));
  rig.update(0.5, 1016, state({ cut: true })); // ease to full
  const d = rig.debug();
  assert.ok(d.ghost > 0.9, `ghost eased toward 1 (got ${d.ghost})`);
  // Structural (stone) mats transparent; the light layer untouched.
  const stoneMesh = rig.group.children.find((c) => c.name === "volcano-headland-stones");
  const foamMesh = rig.group.children.find((c) => c.name === "volcano-headland-foams");
  const lampMesh = rig.group.children.find((c) => c.name === "volcano-headland-lamps");
  assert.equal(stoneMesh.material.transparent, true, "stones ghost");
  assert.ok(stoneMesh.material.opacity < 1);
  assert.notEqual(foamMesh.material.transparent, true, "foam stays lit");
  assert.notEqual(lampMesh.material.transparent, true, "lamps stay lit");
});

test("reduced motion snaps the cutaway instantly", () => {
  const { scene, game } = makeCtx();
  const rig = createVolcanoHeadlandRig(THREE, {
    box: {}, dummy, scene, game, tmpColor,
    reducedMotion: () => true, cx: CX, cz: CZ,
  });
  rig.update(0.016, 1000, state({ cut: true }));
  assert.ok(rig.debug().ghost > 0.99, "reduced motion snaps");
});

// ---- hide / reset / dispose ----------------------------------------------------

test("hide retires the rig and drops the visual state", () => {
  const { rig } = makeRig();
  rig.update(0.016, 1000, state());
  rig.hide();
  assert.equal(rig.debug().active, false);
  assert.equal(rig.group.visible, false);
  // A later update re-activates from scratch (no stale references).
  rig.update(0.016, 1016, state());
  assert.equal(rig.debug().active, true);
});

test("reset drops the cached anchor (generation reset)", () => {
  const { rig } = makeRig();
  rig.update(0.016, 1000, state());
  rig.reset();
  assert.equal(rig.debug().anchoredAt, null);
  assert.equal(rig.debug().active, false);
});

test("dispose frees rig-owned materials and removes the group", () => {
  const { rig, sceneGroups } = makeRig();
  rig.update(0.016, 1000, state());
  const mats = rig.mats.slice();
  assert.ok(mats.length >= 3, "the rig owns its materials");
  rig.dispose();
  for (const m of mats) assert.equal(m.disposed, true, "material disposed");
  assert.equal(sceneGroups.includes(rig.group), false, "group removed from the scene");
  const d = rig.debug();
  assert.equal(d.built, false);
  assert.equal(d.active, false);
  assert.equal(d.anchoredAt, null);
  assert.equal(d.meshCensus, null, "no references to evicted batches");
});

// ---- scenery-only ------------------------------------------------------------

test("the rig never reads the worm (game.worm is never touched)", () => {
  let wormReads = 0;
  const game = {
    env: { theme: "VOLCANO", weather: "CLEAR" },
    sandbox: true,
    seed: 1337,
    arch: { volcano: { style: "archipelago" } },
    get worm() { wormReads++; return []; },
  };
  const sceneGroups = [];
  const scene = { add(g) { sceneGroups.push(g); }, remove() {} };
  const rig = createVolcanoHeadlandRig(THREE, {
    box: {}, dummy, scene, game, tmpColor, reducedMotion: () => false, cx: CX, cz: CZ,
  });
  for (let i = 0; i < 5; i++) rig.update(0.016, 1000 + i * 16, state({ cut: i % 2 === 0 }));
  rig.hide(); rig.reset(); rig.dispose();
  assert.equal(wormReads, 0, "zero worm reads — the renderer owns the cut request");
});

test("the rig never reads a clock (frozen art, no time-based writes)", () => {
  const { rig } = makeRig();
  rig.update(0.016, 1000, state({ season: "SPRING_RUNOFF" }));
  matrixWrites = 0;
  // Far-future timestamps with the SAME state must not animate anything.
  for (const ts of [999_999, 1_000_000, 10_000_000]) rig.update(0.016, ts, state({ season: "SPRING_RUNOFF" }));
  assert.equal(matrixWrites, 0, "no time-based writes");
});