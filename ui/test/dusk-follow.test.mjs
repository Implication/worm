import { test } from "node:test";
import assert from "node:assert/strict";

import {
  createDuskFollow,
  clampArenaTarget,
  duskFollowActive,
  DUSK_FOLLOW_DEFAULTS,
} from "../src/dusk-follow.js";

// Board geometry mirrors ui/src/data.js (COLS=22, ROWS=16); the renderer
// passes its own COLS/ROWS at runtime.
const COLS = 22, ROWS = 16;

function settle(f, seconds = 5) {
  const steps = Math.ceil(seconds * 60);
  for (let i = 0; i < steps; i++) f.frame(1 / 60);
}

test("DUSK Arena defaults to the wide diorama framing (follow off)", () => {
  const f = createDuskFollow();
  assert.equal(f.enabled, false, "the diorama view must stay the default");
  assert.equal(f.mix, 0);
  assert.equal(f.animating, false);
  assert.equal(f.dist(), null, "settled diorama leaves cam.dist to the user");
  assert.equal(f.fogAmount(), 0, "the distance-driven fog curve stays untouched");
});

test("gate: only DUSK non-sandbox arena can follow the worm", () => {
  assert.equal(duskFollowActive("DUSK", false, true), true);
  assert.equal(duskFollowActive("DUSK", true, true), false, "sandbox keeps its own follow contract");
  assert.equal(duskFollowActive("CYBER", false, true), false, "other themes are never affected");
  assert.equal(duskFollowActive("GARDEN", false, true), false);
  assert.equal(duskFollowActive("DUSK", false, false), false);
});

test("enabling Follow Worm eases from the wide diorama to the playable follow distance", () => {
  const f = createDuskFollow();
  f.setEnabled(true, DUSK_FOLLOW_DEFAULTS.wideDist);
  assert.equal(f.enabled, true);
  assert.equal(f.animating, true);
  // No snap: the first read is still the toggle-time distance.
  assert.ok(Math.abs(f.dist() - DUSK_FOLLOW_DEFAULTS.wideDist) < 1e-9);
  const seen = [];
  for (let i = 0; i < 300; i++) {
    f.frame(1 / 60);
    const d = f.dist();
    if (d !== null) seen.push(d);
    assert.ok(d === null || (d >= DUSK_FOLLOW_DEFAULTS.followDist - 1e-9
      && d <= DUSK_FOLLOW_DEFAULTS.wideDist + 1e-9), "dist stays within the framing band");
  }
  assert.equal(f.animating, false, "the transition settles");
  assert.equal(f.mix, 1);
  assert.equal(f.fogAmount(), 1, "the steady follow view uses the crisp fog band");
  for (let i = 1; i < seen.length; i++) {
    assert.ok(seen[i] <= seen[i - 1] + 1e-9, "the pull-in is monotonic");
  }
  assert.ok(Math.abs(seen[seen.length - 1] - DUSK_FOLLOW_DEFAULTS.followDist) < 0.5,
    "settles at the playable follow distance");
});

test("toggling off eases back to the wide diorama distance and fog", () => {
  const f = createDuskFollow();
  f.setEnabled(true, DUSK_FOLLOW_DEFAULTS.wideDist);
  settle(f);
  assert.equal(f.mix, 1);
  f.setEnabled(false, DUSK_FOLLOW_DEFAULTS.followDist);
  assert.equal(f.animating, true);
  assert.ok(Math.abs(f.dist() - DUSK_FOLLOW_DEFAULTS.followDist) < 1e-9, "no snap on toggle-off");
  settle(f);
  assert.equal(f.animating, false);
  assert.equal(f.mix, 0);
  assert.equal(f.fogAmount(), 0, "the diorama fog curve is restored");
  assert.equal(f.dist(), null, "the settled diorama leaves dist to the user");
});

test("a user-zoomed distance transitions from where it is (no snap)", () => {
  const f = createDuskFollow();
  f.setEnabled(true, 120); // the user had zoomed out past the diorama framing
  assert.ok(Math.abs(f.dist() - 120) < 1e-9, "the transition starts at the current distance");
  for (let i = 0; i < 60; i++) f.frame(1 / 60);
  const d = f.dist();
  assert.ok(d !== null && d < 120 && d > DUSK_FOLLOW_DEFAULTS.followDist,
    "eases from the zoomed distance toward the follow distance");
});

test("retargeting mid-transition never snaps", () => {
  const f = createDuskFollow();
  f.setEnabled(true, DUSK_FOLLOW_DEFAULTS.wideDist);
  for (let i = 0; i < 30; i++) f.frame(1 / 60); // mid-flight
  const mid = f.dist();
  assert.ok(mid !== null && mid < DUSK_FOLLOW_DEFAULTS.wideDist, "mid-flight is between the endpoints");
  f.setEnabled(false, mid);
  assert.ok(Math.abs(f.dist() - mid) < 1e-9, "the reverse toggle starts from the current distance");
  settle(f);
  assert.equal(f.mix, 0);
});

test("clampArenaTarget keeps the follow target inside the board bounds", () => {
  // Same clamp the renderer uses for arena feed-focus/follow: COLS/2-5, ROWS/2-3.5.
  const inside = clampArenaTarget(3, -2, COLS, ROWS);
  assert.deepEqual(inside, { x: 3, z: -2 });
  const farNE = clampArenaTarget(100, 100, COLS, ROWS);
  assert.deepEqual(farNE, { x: COLS / 2 - 5, z: ROWS / 2 - 3.5 });
  const farSW = clampArenaTarget(-100, -100, COLS, ROWS);
  assert.deepEqual(farSW, { x: -(COLS / 2 - 5), z: -(ROWS / 2 - 3.5) });
});

test("cancel yields a running transition without snapping the pose", () => {
  const f = createDuskFollow();
  f.setEnabled(true, DUSK_FOLLOW_DEFAULTS.wideDist);
  for (let i = 0; i < 30; i++) f.frame(1 / 60);
  const mid = f.mix;
  f.cancel();
  assert.equal(f.animating, false);
  assert.equal(f.dist(), null, "the user/other owner owns dist after a cancel");
  assert.equal(f.mix, mid, "the fog blend freezes where the transition was");
  assert.equal(f.enabled, true, "the intent survives — only the transition ends");
});

test("finish settles a running transition at the intent endpoint", () => {
  const f = createDuskFollow();
  f.setEnabled(true, DUSK_FOLLOW_DEFAULTS.wideDist);
  for (let i = 0; i < 10; i++) f.frame(1 / 60);
  f.finish();
  assert.equal(f.animating, false);
  assert.equal(f.mix, 1);
  assert.equal(f.dist(), null);
});

test("reset returns to the diorama default (theme hop / sandbox toggle)", () => {
  const f = createDuskFollow();
  f.setEnabled(true, DUSK_FOLLOW_DEFAULTS.wideDist);
  for (let i = 0; i < 30; i++) f.frame(1 / 60);
  f.reset();
  assert.equal(f.enabled, false, "entering a mode never inherits a previous follow state");
  assert.equal(f.mix, 0);
  assert.equal(f.animating, false);
  assert.equal(f.dist(), null);
});

test("dist reads stay inside the DUSK free-camera band", () => {
  // Pathological config: the band clamp must hold even with bad endpoints.
  const f = createDuskFollow({ followDist: 5, wideDist: 500 });
  f.setEnabled(true, 140);
  for (let i = 0; i < 300; i++) {
    f.frame(1 / 60);
    const d = f.dist();
    if (d !== null) assert.ok(d >= 9 && d <= 160, `dist ${d} escaped the band`);
  }
});

test("snapshot exposes a frozen read-only probe", () => {
  const f = createDuskFollow();
  const snap = f.snapshot();
  assert.deepEqual({ ...snap }, { enabled: false, mix: 0, animating: false });
  f.setEnabled(true, DUSK_FOLLOW_DEFAULTS.wideDist);
  assert.equal(f.snapshot().enabled, true);
  assert.equal(snap.enabled, false, "the snapshot is a copy, not a live view");
});

test("zero or negative dt never steps the transition", () => {
  const f = createDuskFollow();
  f.setEnabled(true, DUSK_FOLLOW_DEFAULTS.wideDist);
  const before = f.mix;
  assert.equal(f.frame(0), true, "a paused frame still reports the transition as live");
  assert.equal(f.mix, before, "dt=0 does not advance the ease");
  assert.equal(f.frame(-1), true);
  assert.equal(f.mix, before);
});