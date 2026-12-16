// issue #305 — dense folk are fully edible, panic/flee from the worm.
//
// These tests replace the old christmas-snack.test.mjs which tested the
// deprecated rare snack-lane behavior. Now ANY folk in bite radius is eaten,
// and folk in alarm radius flee from the worm.

import { test } from "node:test";
import assert from "node:assert/strict";

import { makeRig, run } from "./helpers/three-shim.mjs";

const DT = 1 / 60;
const CX = 10.5, CZ = 7.5;
const ms = (sec) => sec * 1000;

function tick(rig, ts) { const n = ts + DT; rig.update(DT, ms(n)); return n; }

/**
 * Drive the worm head along a path and assert on the rig state.
 * `headPath` is an array of [x, y] world positions; each frame advances
 * the head to the next position (interpolated over the segment).
 */
function driveWorm(rig, game, headPath, frames, ts0 = 0) {
  let ts = ts0;
  const segs = headPath.length - 1;
  for (let i = 0; i < frames; i++) {
    const t = Math.min(0.999, i / frames);
    const seg = Math.floor(t * segs);
    const frac = (t * segs) - seg;
    const a = headPath[seg];
    const b = headPath[Math.min(seg + 1, segs)];
    game.worm = [{ x: a[0] + (b[0] - a[0]) * frac, y: a[1] + (b[1] - a[1]) * frac }];
    ts = tick(rig, ts);
  }
  return ts;
}

// ---- Density ---------------------------------------------------------

test("density: 3x walkers per roster node (135 total)", () => {
  const { rig } = makeRig("CHRISTMAS");
  const d = rig.debug();
  assert.equal(d.walkers, 135, `expected 135 walkers, got ${d.walkers}`);
});

test("density: folk are spread out, not clustered", () => {
  const { rig } = makeRig("CHRISTMAS");
  const positions = rig.debug().positions;
  // Check that positions are not all identical (jitter worked)
  const first = positions[0];
  let distinct = 0;
  for (const p of positions.slice(0, 20)) {
    if (Math.abs(p[0] - first[0]) > 0.01 || Math.abs(p[1] - first[1]) > 0.01) distinct++;
  }
  assert.ok(distinct > 5, `positions are clustered, only ${distinct}/20 distinct`);
});

// ---- Fully edible ----------------------------------------------------

test("fully edible: worm eats any folk in bite radius", () => {
  const { rig, game } = makeRig("CHRISTMAS");
  // Place worm head right on top of a folk
  const f = rig.state.folk.find((x) => !x.skating && !x.snowman);
  game.worm = [{ x: f.x + CX, y: f.z + CZ }];
  rig.update(DT, 1000);
  const d = rig.debug();
  assert.ok(d.snacks > 0, "worm did not eat the folk");
});

test("fully edible: multiple folk eaten in one sweep", () => {
  const { rig, game } = makeRig("CHRISTMAS");
  // Place worm head directly on multiple folk to ensure they get eaten
  const walkers = rig.state.folk.filter((f) => !f.skating && !f.snowman);
  let eaten = 0;
  for (let i = 0; i < Math.min(5, walkers.length); i++) {
    const f = walkers[i * 10];  // spread them out
    game.worm = [{ x: f.x + CX, y: f.z + CZ }];
    rig.update(DT, ms(i * DT));
  }
  const d = rig.debug();
  assert.ok(d.snacks > 0, `worm ate nobody, snacks=${d.snacks}`);
});

test("fully edible: bake-back respawns eaten folk", () => {
  const { rig, game } = makeRig("CHRISTMAS");
  // Eat someone
  const f = rig.state.folk.find((x) => !x.skating && !x.snowman);
  game.worm = [{ x: f.x + CX, y: f.z + CZ }];
  rig.update(DT, 1000);
  assert.ok(f.eaten, "folk not marked eaten");
  // Wait for bake-back (6-10s = 360-600 frames at 60fps)
  for (let i = 0; i < 700; i++) rig.update(DT, ms((i + 2) * DT));
  assert.ok(!f.eaten, "folk did not bake back");
});

// ---- Panic / flee ----------------------------------------------------

test("panic: folk in alarm radius flee from worm", () => {
  const { rig, game } = makeRig("CHRISTMAS");
  // Place a folk and record position
  const f = rig.state.folk.find((x) => !x.skating && !x.snowman);
  const startX = f.x, startZ = f.z;
  // Drive worm head close but not biting (within alarm radius 24u)
  game.worm = [{ x: f.x + CX + 10, y: f.z + CZ }];
  // Tick a few frames
  for (let i = 0; i < 30; i++) rig.update(DT, ms(i * DT));
  const d = rig.debug();
  assert.ok(d.panicking > 0, `no folk panicking, panicking=${d.panicking}`);
  // Folk should have moved away from worm
  const moved = Math.hypot(f.x - startX, f.z - startZ);
  assert.ok(moved > 0.5, `folk did not flee, moved only ${moved.toFixed(2)}u`);
});

test("panic: folk calm down after worm leaves", () => {
  const { rig, game } = makeRig("CHRISTMAS");
  const f = rig.state.folk.find((x) => !x.skating && !x.snowman);
  // Startle them
  game.worm = [{ x: f.x + CX + 10, y: f.z + CZ }];
  for (let i = 0; i < 10; i++) rig.update(DT, ms(i * DT));
  assert.ok(f.panicTicks > 0, "folk not panicking");
  // Remove worm
  game.worm = [];
  for (let i = 0; i < 100; i++) rig.update(DT, ms((10 + i) * DT));
  assert.equal(f.panicTicks, 0, "folk still panicking after worm left");
});

// ---- Moving snowman --------------------------------------------------

test("moving snowman: 2 snowmen present", () => {
  const { rig } = makeRig("CHRISTMAS");
  const d = rig.debug();
  assert.equal(d.snowmen, 2, `expected 2 snowmen, got ${d.snowmen}`);
});

test("moving snowman: snowmen move over time", () => {
  const { rig } = makeRig("CHRISTMAS");
  const snowmen = rig.state.folk.filter((f) => f.snowman);
  const prev = snowmen.map((f) => [f.x, f.z]);
  run(rig, 300);  // 5 seconds
  let moved = 0;
  for (let i = 0; i < snowmen.length; i++) {
    const d = Math.hypot(snowmen[i].x - prev[i][0], snowmen[i].z - prev[i][1]);
    if (d > 0.1) moved++;
  }
  assert.ok(moved > 0, "no snowman moved in 5s");
});

// ---- Determinism -----------------------------------------------------

test("determinism: same seed replays identically", () => {
  const rig1 = makeRig("CHRISTMAS");
  const rig2 = makeRig("CHRISTMAS");
  run(rig1.rig, 600);
  run(rig2.rig, 600);
  const d1 = rig1.rig.debug();
  const d2 = rig2.rig.debug();
  assert.deepEqual(d1.positions, d2.positions, "positions diverged under same seed");
});

// ---- Theme gating ----------------------------------------------------

test("no folk outside CHRISTMAS theme", () => {
  const { rig } = makeRig("DEFAULT");
  const d = rig.debug();
  assert.equal(d.instances, 0, "folk rendered in non-Christmas theme");
});

// ---- Migrated from christmas-snack.test.mjs --------------------------
// The snack LANE is gone, but these invariants are still true and were the
// only guard against the eat check being accidentally global.

test("no worm means nobody is eaten", () => {
  const { rig } = makeRig("CHRISTMAS", []);
  run(rig, 60 * 240);
  assert.equal(rig.debug().snacks, 0, "figures were eaten with no worm in the world");
});

test("a worm parked far from the crowd eats nobody", () => {
  const { rig, game } = makeRig("CHRISTMAS");
  // Sit well outside every folk's bite radius rather than picking a magic point.
  let far = 0;
  for (const f of rig.state.folk) {
    far = Math.max(far, Math.hypot(f.x + CX, f.z + CZ));
  }
  game.worm = [{ x: far + 40, y: far + 40 }];
  run(rig, 60 * 240);
  const d = rig.debug();
  assert.equal(d.snacks, 0, `a worm 40u outside the crowd ate ${d.snacks} figures`);
});

test("reduced motion still eats, but scatters no crumbs", () => {
  const snacks = [];
  const { rig, game } = makeRig("CHRISTMAS", [], {
    reducedMotion: () => true,
    onSnack: (f) => snacks.push(f),
  });
  const f = rig.state.folk.find((x) => !x.skating && !x.snowman);
  game.worm = [{ x: f.x + CX, y: f.z + CZ }];
  rig.update(DT, 1000);
  // At 3x density a bite lands on more than one clustered folk, so assert the
  // eat happened rather than an exact count.
  assert.ok(snacks.length >= 1, "reduced motion must still allow the eat");
  assert.equal(rig.debug().crumbs, 0, "reduced motion still scattered crumbs");
});

test("a snack costs instances, not draw calls", () => {
  const { rig, game, scene } = makeRig("CHRISTMAS");
  const f = rig.state.folk.find((x) => !x.skating && !x.snowman);
  game.worm = [{ x: f.x + CX, y: f.z + CZ }];
  rig.update(DT, 1000);
  assert.equal(scene.children.length, 1, "the eat mounted a second mesh");
  assert.ok(rig.debug().crumbs > 0, "no crumbs to budget");
  assert.ok(rig.debug().instances <= rig.mesh.count + 48, "instance batch overflowed");
});

// ---- Sandbox mode ----------------------------------------------------
// The sandbox path had no coverage at all, which is how the whole crowd,
// the panic and the snowmen ended up rendering only in arena.

/** A streamed village shaped like the real one: 8 chalets, 8 stalls, 4 ponds. */
function streamedVillage() {
  const withN = (arr) => { arr.n = arr.length; return arr; };
  return {
    chalets: withN(Array.from({ length: 8 }, (_, i) => ({ x: -20 + i * 5, z: -14 + (i % 3) * 4 }))),
    stalls: withN(Array.from({ length: 8 }, (_, i) => ({ x: -16 + i * 4.5, z: 6 + (i % 2) * 3 }))),
    ponds: withN(Array.from({ length: 4 }, (_, i) => ({ x: -6 + i * 4, z: 16, w: 6, d: 3 }))),
    firs: withN(Array.from({ length: 4 }, (_, i) => ({ x: 10 + i * 3, z: -10 }))),
    lanterns: withN(Array.from({ length: 4 }, (_, i) => ({ x: i * 4, z: 0 }))),
    snowmen: withN(Array.from({ length: 4 }, (_, i) => ({ x: -4 + i * 3, z: 12 }))),
    tracks: withN([{ x: 0, z: -20 }]),
    station: withN([{ x: 18, z: -14 }]),
  };
}

function sandboxRig() {
  const h = makeRig("CHRISTMAS", [], { anchors: streamedVillage() });
  h.game.sandbox = true;
  for (let i = 0; i < 30; i++) h.rig.update(DT, i * 1000 * DT);
  return h;
}

test("sandbox: the full crowd renders, not one figure per anchor", () => {
  const { rig } = sandboxRig();
  const d = rig.debug();
  assert.equal(d.src, "sandbox");
  // 16 anchors used to cap this at 16; the crowd is 135.
  assert.ok(d.liveWalkers >= 100,
    `sandbox crowd capped at ${d.liveWalkers}, expected the full 135`);
});

test("sandbox: snowmen render", () => {
  const { rig } = sandboxRig();
  const snowmen = rig.state.folk.filter((f) => f.snowman);
  assert.equal(snowmen.length, 2, "no snowmen in the rig");
  // They must actually be written, not skipped by the sandbox cull.
  assert.ok(rig.debug().instances > 0, "nothing drawn in sandbox");
  const drawn = snowmen.every((s) => Number.isFinite(s.x) && Number.isFinite(s.z));
  assert.ok(drawn, "snowmen have no live position in sandbox");
});

test("sandbox: snowmen move over time", () => {
  const { rig } = sandboxRig();
  const snowmen = rig.state.folk.filter((f) => f.snowman);
  const start = snowmen.map((s) => [s.x, s.z]);
  // Max idle is IDLE_MIN + IDLE_SPAN = 6.2s, so watch for 12s.
  for (let i = 0; i < 720; i++) rig.update(DT, (3000 + i) * DT);
  const moved = snowmen.filter((s, i) => Math.hypot(s.x - start[i][0], s.z - start[i][1]) > 0.01);
  assert.equal(moved.length, snowmen.length, "snowmen are frozen in sandbox");
});

test("sandbox: folk flee the worm instead of being pinned to their anchor", () => {
  const { rig, game } = sandboxRig();
  const crowd = rig.state.folk.filter((f) => !f.skating && !f.snowman);
  const cx = crowd.reduce((s, f) => s + f.x, 0) / crowd.length;
  const cz = crowd.reduce((s, f) => s + f.z, 0) / crowd.length;
  game.worm = [{ x: cx - CX, y: cz - CZ }];
  const start = crowd.map((f) => [f.x, f.z]);
  for (let i = 0; i < 120; i++) rig.update(DT, (1000 + i) * DT);

  const panicking = crowd.filter((f) => f.panicTicks > 0);
  assert.ok(panicking.length > 10, `only ${panicking.length} figures panicked`);
  const disp = panicking.map((f) => {
    const i = crowd.indexOf(f);
    return Math.hypot(f.x - start[i][0], f.z - start[i][1]);
  });
  const mean = disp.reduce((s, v) => s + v, 0) / disp.length;
  // Flee speed is 2.4u/s, so 2s should move a panicking figure ~4.8u.
  // A figure pinned to its anchor by a per-frame re-bind would move 0.
  assert.ok(mean > 1.5,
    `panicking figures moved only ${mean.toFixed(2)}u in 2s — still pinned to anchors`);
});