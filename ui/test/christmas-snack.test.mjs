// issue #289 — the gingerbread folk step onto the worm's platform, and the
// worm occasionally eats them.
//
// The lane is scenery-only by contract: it must not touch score, sensors,
// collision or terrain, so everything assertable about it lives in the rig's
// own state. These tests drive the rig with a scripted worm and check the
// beats: somebody strays out, the bite lands, the crowd bakes back, and
// none of it happens in a theme or a mode that did not ask for it.

import { test } from "node:test";
import assert from "node:assert/strict";

import { wormPlatform, platformTrespassSpots } from "../src/decor/christmas.js";
import { makeRig } from "./helpers/three-shim.mjs";

const DT = 1 / 60;
const CX = 10.5, CZ = 7.5;   // the rig's default grid->world centring

// The renderer hands the rig wall-clock MILLISECONDS while these tests think
// in seconds, so every call converts. Keeping the test clock in seconds is
// what makes "the first stray came after 10s" readable.
const ms = (sec) => sec * 1000;

/** Advance one frame and return the new clock (seconds). */
function tick(rig, ts) { const n = ts + DT; rig.update(DT, ms(n)); return n; }

/** run() against the rig's ms clock. */
function runMs(rig, frames, dt = DT, ts0 = 0) {
  for (let i = 0; i < frames; i++) rig.update(dt, ms(ts0 + i * dt));
}

/** Run until `pred` is true, or give up after `seconds`. */
function until(rig, seconds, pred, ts0 = 0) {
  let ts = ts0;
  const limit = ts0 + seconds;
  while (ts < limit) {
    ts = tick(rig, ts);
    const hit = pred(rig, ts);
    if (hit) return { ts, hit };
  }
  return null;
}

const onPlatform = (f, plat) => Math.abs(f.x) <= plat.hx && Math.abs(f.z) <= plat.hz;

// ---- The trespass ------------------------------------------------------

test("a figure wanders onto the worm's platform", () => {
  const { rig } = makeRig();
  const plat = wormPlatform();
  const seen = until(rig, 90, (r) => r.state.folk.find((f) => f.spot && f.phase === "onPlatform"));
  assert.ok(seen, "nobody stepped onto the playfield in 90 seconds");
  assert.ok(onPlatform(seen.hit, plat),
    `trespasser at (${seen.hit.x}, ${seen.hit.z}) is not on the platform`);
  assert.ok(seen.ts >= 10, `the first stray came at ${seen.ts.toFixed(1)}s — too eager to read as an accident`);
});

test("trespassers use an authored spot and walk back out on their own", () => {
  const { rig } = makeRig();
  const spots = platformTrespassSpots();
  const seen = until(rig, 90, (r) => r.state.folk.find((f) => f.phase === "backOff"));
  assert.ok(seen, "nobody ever walked back off the platform");
  const f = seen.hit;
  assert.ok(spots.some((s) => Math.abs(s.x - f.spot.x) < 1e-9 && Math.abs(s.z - f.spot.z) < 1e-9),
    "the trespass target did not come from the authored spot table");
  assert.ok(f.spot.fromX !== undefined, "the spot lost the village node it is walked back to");
});

test("at most two figures are out on the worm's ground at once", () => {
  const { rig } = makeRig();
  let ts = 0;
  for (let i = 0; i < 60 * 180; i++) {
    ts = tick(rig, ts);
    const live = rig.state.folk.filter((f) => !f.eaten && f.spot).length;
    assert.ok(live <= 2, `${live} figures out on the platform at t=${ts.toFixed(1)}s`);
  }
});

test("skaters never leave the pond for the platform", () => {
  const { rig } = makeRig();
  runMs(rig, 60 * 180, DT);
  for (const f of rig.state.folk) {
    if (!f.skating) continue;
    assert.equal(f.spot, undefined, "a skater was drafted into the snack lane");
  }
});

// ---- The bite --------------------------------------------------------

test("the worm eats a trespassing figure, with crumbs and a chew", () => {
  const snacks = [];
  const { rig, game } = makeRig("CHRISTMAS", [], { onSnack: (f) => snacks.push({ x: f.x, z: f.z }) });
  const seen = until(rig, 120, (r) => r.state.folk.find((f) => f.spot && f.phase === "onPlatform"));
  assert.ok(seen, "nobody ever got far enough to be eaten");
  const victim = seen.hit;
  let ts = seen.ts;
  // Put the head on them: world = cell - centre, so cell = world + centre.
  game.worm = [{ x: Math.round(victim.x + CX), y: Math.round(victim.z + CZ) }];
  ts = tick(rig, ts);
  assert.equal(snacks.length, 1, "the head passed over a trespasser and nothing was announced");
  assert.equal(rig.debug().eaten, 1);
  assert.ok(rig.debug().crumbs > 0, "the snack left no crumbs");
  assert.equal(victim.phase, "eaten");
  assert.equal(victim.spot, null, "an eaten figure kept its platform claim");
});

test("no worm means no snacks", () => {
  const { rig } = makeRig("CHRISTMAS", []);
  runMs(rig, 60 * 240, DT);
  assert.equal(rig.debug().snacks, 0, "figures were eaten with no worm in the world");
});

test("a worm parked off the trespass ring eats nobody", () => {
  const { rig, game } = makeRig();
  // Dead centre of the playfield: every authored spot is well outside bite range.
  game.worm = [{ x: Math.round(CX), y: Math.round(CZ) }];
  runMs(rig, 60 * 240, DT);
  const d = rig.debug();
  assert.equal(d.snacks, 0, `centre-parked worm ate ${d.snacks} figures`);
});

test("the crowd bakes back after a snack", () => {
  const { rig, game } = makeRig();
  const seen = until(rig, 120, (r) => r.state.folk.find((f) => f.spot && f.phase === "onPlatform"));
  assert.ok(seen);
  let ts = seen.ts;
  game.worm = [{ x: Math.round(seen.hit.x + CX), y: Math.round(seen.hit.z + CZ) }];
  ts = tick(rig, ts);
  assert.equal(rig.debug().eaten, 1);
  // BAKE_MIN 26s + BAKE_SPAN 20s, plus slack for the walk off a door step.
  runMs(rig, 60 * 60, DT, ts);
  const d = rig.debug();
  assert.equal(d.eaten, 0, "a taken figure never came back");
  assert.equal(d.walkers, 45, "the walker roster changed size");
});

test("a snack costs instances, not draw calls", () => {
  const { rig, game, scene } = makeRig();
  const seen = until(rig, 120, (r) => r.state.folk.find((f) => f.spot && f.phase === "onPlatform"));
  let ts = seen.ts;
  game.worm = [{ x: Math.round(seen.hit.x + CX), y: Math.round(seen.hit.z + CZ) }];
  ts = tick(rig, ts);
  assert.equal(scene.children.length, 1, "the lane mounted a second mesh");
  const d = rig.debug();
  assert.ok(d.crumbs > 0);
  // The batch was sized for this; the fake mesh throws past the cap, so
  // reaching here at all is the overflow assertion.
  assert.ok(d.instances <= rig.mesh.count + 48);
});

test("reduced motion eats quietly", () => {
  const snacks = [];
  const { rig, game } = makeRig("CHRISTMAS", [], {
    reducedMotion: () => true,
    onSnack: (f) => snacks.push(f),
  });
  const seen = until(rig, 120, (r) => r.state.folk.find((f) => f.spot && f.phase === "onPlatform"));
  assert.ok(seen, "reduced motion must still run the lane, just without the burst");
  let ts = seen.ts;
  game.worm = [{ x: Math.round(seen.hit.x + CX), y: Math.round(seen.hit.z + CZ) }];
  ts = tick(rig, ts);
  assert.equal(snacks.length, 1);
  assert.equal(rig.debug().crumbs, 0, "reduced motion still scattered crumbs");
});

// ---- Gating ----------------------------------------------------------

test("no trespass outside CHRISTMAS", () => {
  for (const theme of ["CYBER", "GARDEN", "VOLCANO", "ARCTIC"]) {
    const { rig } = makeRig(theme);
    runMs(rig, 60 * 120, DT);
    const live = rig.state.folk.filter((f) => f.spot).length;
    assert.equal(live, 0, `${theme} ran the Christmas snack lane`);
  }
});

test("no trespass in Sandbox, where the village is not drawn", () => {
  const { rig, game } = makeRig();
  game.sandbox = true;
  runMs(rig, 60 * 180, DT);
  assert.equal(rig.state.folk.filter((f) => f.spot).length, 0, "sandbox ran the snack lane");
});

// ---- Determinism -----------------------------------------------------

/** A worm that sweeps the playfield width every 20s — the lane's bite input. */
function scriptedWorm(ts) {
  const t = (ts % 20) / 20;
  const gx = Math.round(t * 21);
  return [{ x: gx, y: 8 }, { x: gx, y: 9 }];
}

test("a seeded run replays the lane identically", () => {
  const a = makeRig(), b = makeRig();
  let ts = 0;
  for (let i = 0; i < 60 * 300; i++) {
    ts += DT;
    a.game.worm = scriptedWorm(ts);
    b.game.worm = scriptedWorm(ts);
    a.rig.update(DT, ms(ts));
    b.rig.update(DT, ms(ts));
  }
  assert.deepEqual(a.rig.debug(), b.rig.debug());
});

test("the scripted worm actually bites, and the crowd survives it", () => {
  const { rig, game } = makeRig();
  let ts = 0;
  for (let i = 0; i < 60 * 300; i++) {
    ts += DT;
    game.worm = scriptedWorm(ts);
    rig.update(DT, ms(ts));
  }
  const d = rig.debug();
  assert.ok(d.snacks >= 1, `five minutes of sweeping worm and not one snack (snacks=${d.snacks})`);
  assert.ok(d.eaten <= 2, `the lane is culling the crowd, not snacking: ${d.eaten} outstanding`);
  assert.equal(d.walkers, 45);
});
