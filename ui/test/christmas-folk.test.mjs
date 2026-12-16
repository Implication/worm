// issue #305 — dense folk are fully edible.
//
// These tests replace the old christmas-snack.test.mjs which tested the
// deprecated rare snack-lane behavior. Now ANY folk in bite radius is
// eaten. The folk do not flee: the owner dropped the panic response because
// the crowd sits too far from the worm for it to read as interaction.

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

// ---- No panic / flee (removed by owner request) ----------------------
// The folk stood too far from the worm for fleeing to read as interaction,
// so the alarm response was dropped. They walk, and the worm eats them.

test("no panic: folk have no alarm response to the worm", () => {
  const { rig, game } = makeRig("CHRISTMAS");
  const f = rig.state.folk.find((x) => !x.skating && !x.snowman);
  // Park the worm nearby but outside bite radius: nothing should startle.
  game.worm = [{ x: f.x + CX + 10, y: f.z + CZ }];
  for (let i = 0; i < 60; i++) rig.update(DT, ms(i * DT));
  assert.equal(f.panicTicks, undefined, "folk still carry panic state");
  assert.equal(rig.debug().panicking, undefined, "debug still reports a panicking counter");
});

test("no panic: a nearby worm does not eat, folk just carry on", () => {
  const { rig, game } = makeRig("CHRISTMAS");
  const f = rig.state.folk.find((x) => !x.skating && !x.snowman);
  game.worm = [{ x: f.x + CX + 10, y: f.z + CZ }];
  for (let i = 0; i < 60; i++) rig.update(DT, ms(i * DT));
  assert.equal(rig.debug().eaten, 0, "out-of-reach worm ate someone");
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
  const anchors = streamedVillage();
  const h = makeRig("CHRISTMAS", [], { anchors });
  h.game.sandbox = true;
  for (let i = 0; i < 30; i++) h.rig.update(DT, i * 1000 * DT);
  // The rig reads the pools fresh each frame, so tests re-shape the stream
  // by replacing the pools on this same object.
  h.anchors = anchors;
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

test("sandbox: folk roam freely rather than being pinned to their anchor", () => {
  const { rig, game } = sandboxRig();
  const crowd = rig.state.folk.filter((f) => !f.skating && !f.snowman);
  const cx = crowd.reduce((s, f) => s + f.x, 0) / crowd.length;
  const cz = crowd.reduce((s, f) => s + f.z, 0) / crowd.length;
  // Worm parked far from the crowd: no eating, and no flee response either.
  game.worm = [{ x: cx - CX + 60, y: cz - CZ + 60 }];
  const start = crowd.map((f) => [f.x, f.z]);
  for (let i = 0; i < 240; i++) rig.update(DT, (1000 + i) * DT);

  assert.equal(rig.debug().eaten, 0, "a far-away worm ate someone");
  // A figure hard-snapped to its anchor every frame by bindLiveAnchors would
  // never move; the crowd must roam on its own walk schedule.
  const roamers = crowd.filter((f, i) => Math.hypot(f.x - start[i][0], f.z - start[i][1]) > 0.25);
  assert.ok(roamers.length > crowd.length * 0.3,
    `only ${roamers.length}/${crowd.length} figures roamed — pinned to anchors`);
  assert.ok(crowd.every((f) => f.panicTicks === undefined),
    "folk still carry panic state in sandbox");
});

// ---- Independence from the worm (issue #305) -------------------------
// Dying resets the world, which rebuilds the streamed window. The crowd used
// to be re-homed wholesale on that rebuild, so 118/141 figures teleported
// an average of 14u — the village visibly blinked. A window that briefly
// held no village dropped everyone to zero, and the crowd was placed at
// `anchor + jitter`, which glued all 135 residents to buildings and left
// none of them able to reach the worm.

function nearestAnchorDist(f, anchors) {
  let best = Infinity;
  for (const key of ["chalets", "stalls"]) {
    const pool = anchors[key];
    if (!pool) continue;
    for (let i = 0; i < pool.n; i++) {
      const d = Math.hypot(f.x - pool[i].x, f.z - pool[i].z);
      if (d < best) best = d;
    }
  }
  return best;
}

/** Replace the streamed pools in place, as a window rebuild would. */
function restream(anchors, src) {
  for (const key of Object.keys(anchors)) anchors[key] = src[key];
}

const reversedVillage = () => {
  const v = streamedVillage();
  return {
    chalets: Object.assign([...v.chalets].reverse(), { n: v.chalets.n }),
    stalls: Object.assign([...v.stalls].reverse(), { n: v.stalls.n }),
    ponds: Object.assign([...v.ponds].reverse(), { n: v.ponds.n }),
    firs: v.firs, lanterns: v.lanterns, snowmen: v.snowmen,
    tracks: v.tracks, station: v.station,
  };
};

const emptyWindow = () => {
  const w = {};
  for (const k of ["chalets", "stalls", "ponds", "firs", "lanterns", "snowmen", "tracks", "station"]) {
    w[k] = Object.assign([], { n: 0 });
  }
  return w;
};

test("independence: re-ordering the streamed village does not teleport the crowd", () => {
  const { rig, anchors } = sandboxRig();
  const crowd = rig.state.folk.filter((f) => !f.skating && !f.snowman);
  const before = crowd.map((f) => [f.x, f.z]);

  // Same village, collected in the opposite order by the streamer.
  restream(anchors, reversedVillage());
  for (let i = 0; i < 4; i++) rig.update(DT, (5000 + i) * DT);

  let maxJump = 0;
  crowd.forEach((f, i) => {
    const d = Math.hypot(f.x - before[i][0], f.z - before[i][1]);
    if (d > maxJump) maxJump = d;
  });
  // Four frames of walking is well under 1u; anything larger is a re-home.
  assert.ok(maxJump < 1.0,
    `crowd teleported on a cosmetic anchor re-order: max jump ${maxJump.toFixed(2)}u`);
});

test("independence: a window with no village in it does not blank the crowd", () => {
  const { rig, anchors } = sandboxRig();
  restream(anchors, emptyWindow());
  for (let i = 0; i < 4; i++) rig.update(DT, (6000 + i) * DT);
  const d = rig.debug();
  assert.ok(d.liveWalkers >= 100,
    `transient empty window blanked the crowd: liveWalkers=${d.liveWalkers}`);
});

test("independence: the crowd occupies the square, not the walls", () => {
  const { rig, anchors } = sandboxRig();
  const crowd = rig.state.folk.filter((f) => !f.skating && !f.snowman);
  // Glued-to-a-wall placement keeps everyone within ~1u of a building.
  const inSquare = crowd.filter((f) => nearestAnchorDist(f, anchors) > 2.5);
  assert.ok(inSquare.length > crowd.length * 0.3,
    `only ${inSquare.length}/${crowd.length} figures out in the open — still tethered to buildings`);
});

test("independence: snowmen survive a world reset without popping", () => {
  const { rig, anchors } = sandboxRig();
  const snowmen = rig.state.folk.filter((f) => f.snowman);
  const before = snowmen.map((s) => [s.x, s.z]);
  restream(anchors, reversedVillage());
  for (let i = 0; i < 4; i++) rig.update(DT, (7000 + i) * DT);
  snowmen.forEach((s, i) => {
    const d = Math.hypot(s.x - before[i][0], s.z - before[i][1]);
    assert.ok(d < 1.0, `snowman teleported ${d.toFixed(2)}u on a reset`);
  });
});

test("sandbox: camera locked on moving worm never teleports on-screen folk or snowmen", () => {
  const cam = { target: { x: 60, z: -40 } };
  const anchors = streamedVillage();
  const { rig, game } = makeRig("CHRISTMAS", [{ x: 60 + CX, y: -40 + CZ }], { anchors, cam });
  game.sandbox = true;
  rig.update(DT, 0);

  // Move the camera + worm 18 units across the world, rebuilding anchors every
  // 3 cells (shifting the NW-corner pool just like rebuildSandWindow does).
  let maxOnScreenJump = 0;
  for (let step = 1; step <= 180; step++) {
    cam.target.x = 60 + step * 0.1;
    cam.target.z = -40 + step * 0.05;
    game.worm = [{ x: cam.target.x + CX, y: cam.target.z + CZ }];
    if (step % 30 === 0) {
      // Simulate rebuildSandWindow replacing the NW-corner chalets/stalls.
      const ox = cam.target.x - 30;
      const oz = cam.target.z - 30;
      restream(anchors, {
        ...streamedVillage(),
        chalets: Object.assign(
          Array.from({ length: 8 }, (_, i) => ({ x: ox + i * 2, z: oz + (i % 2) * 3 })),
          { n: 8 },
        ),
        stalls: Object.assign(
          Array.from({ length: 8 }, (_, i) => ({ x: ox + i * 2 + 1, z: oz + 6 })),
          { n: 8 },
        ),
      });
    }
    const prev = rig.state.folk.map((f) => [f.x, f.z, f.eaten]);
    rig.update(DT, ms(step * DT));
    for (let i = 0; i < rig.state.folk.length; i++) {
      const f = rig.state.folk[i];
      if (f.skating || f.eaten || prev[i][2]) continue;
      // Only check figures that were on-screen before the step (well inside the
      // 34u off-screen recycle boundary).
      if (Math.abs(prev[i][0] - cam.target.x) <= 26 && Math.abs(prev[i][1] - cam.target.z) <= 26) {
        const d = Math.hypot(f.x - prev[i][0], f.z - prev[i][1]);
        if (d > maxOnScreenJump) maxOnScreenJump = d;
      }
    }
  }
  assert.ok(maxOnScreenJump < 0.5,
    `on-screen figure clipped/teleported ${maxOnScreenJump.toFixed(2)}u while camera followed worm`);
});

test("sandbox: folk spawn near the worm/focus and bake back locally, not at arena origin", () => {
  const cam = { target: { x: 80, z: 60 } };
  const anchors = streamedVillage();
  const { rig, game } = makeRig("CHRISTMAS", [{ x: 80 + CX, y: 60 + CZ }], { anchors, cam });
  game.sandbox = true;
  rig.update(DT, 1000);

  const walkers = rig.state.folk.filter((f) => !f.skating && !f.snowman);
  const nearby = walkers.filter((f) => Math.hypot(f.x - 80, f.z - 60) <= 12);
  assert.ok(nearby.length >= 20,
    `only ${nearby.length} folk within 12u of worm/focus — spawned too far away`);

  // Eat one of the nearby folk and let it bake back; it must respawn near
  // (80, 60) in the sandbox village, NOT at arena origin (0, 0).
  const victim = nearby[0];
  game.worm = [{ x: victim.x + CX, y: victim.z + CZ }];
  rig.update(DT, 2000);
  assert.ok(victim.eaten, "nearby sandbox folk was not eaten");

  // Park worm slightly aside while waiting for bake-back (max 10s).
  game.worm = [{ x: 80 + CX, y: 60 + CZ }];
  for (let i = 0; i < 700; i++) rig.update(DT, 2000 + ms((i + 1) * DT));
  assert.ok(!victim.eaten, "sandbox folk did not bake back");
  const distFromFocus = Math.hypot(victim.x - 80, victim.z - 60);
  assert.ok(distFromFocus <= 24,
    `revived sandbox folk teleported ${distFromFocus.toFixed(1)}u from focus (likely arena origin)`);
});

test("sandbox: folk wander naturally in all directions rather than marching toward origin", () => {
  const cam = { target: { x: 80, z: 60 } };
  const anchors = streamedVillage();
  const { rig, game } = makeRig("CHRISTMAS", [], { anchors, cam });
  game.sandbox = true;
  rig.update(DT, 0);

  const walkers = rig.state.folk.filter((f) => !f.skating && !f.snowman);
  const start = walkers.map((f) => [f.x, f.z]);
  const startMeanX = start.reduce((s, p) => s + p[0], 0) / start.length;
  const startMeanZ = start.reduce((s, p) => s + p[1], 0) / start.length;

  for (let i = 1; i <= 600; i++) rig.update(DT, ms(i * DT));

  let posX = 0, negX = 0, posZ = 0, negZ = 0;
  walkers.forEach((f, i) => {
    const dx = f.x - start[i][0];
    const dz = f.z - start[i][1];
    if (dx > 0.3) posX++;
    if (dx < -0.3) negX++;
    if (dz > 0.3) posZ++;
    if (dz < -0.3) negZ++;
  });
  // Before the fix, every single walker marched in -x, -z toward arena (0,0),
  // giving posX === 0 and posZ === 0.
  assert.ok(posX > 15 && negX > 15, `walkers biased in X: +x=${posX}, -x=${negX}`);
  assert.ok(posZ > 15 && negZ > 15, `walkers biased in Z: +z=${posZ}, -z=${negZ}`);

  const endMeanX = walkers.reduce((s, f) => s + f.x, 0) / walkers.length;
  const endMeanZ = walkers.reduce((s, f) => s + f.z, 0) / walkers.length;
  const drift = Math.hypot(endMeanX - startMeanX, endMeanZ - startMeanZ);
  assert.ok(drift < 4.0,
    `crowd drifted ${drift.toFixed(2)}u in unison toward a single direction`);
});