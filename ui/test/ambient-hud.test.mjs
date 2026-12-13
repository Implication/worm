// Ambient HUD controller contract tests (worm#123).
//
// Issue work items under test:
//  1. "Hide nonessential chrome after a short configurable idle period only
//     in Observe. Save actual dock/tab visibility and restore it on exit. No
//     hidden focusable controls; do not hide focused dialogs or errors." —
//     the controller hides exactly once per idle window, defers while a
//     blocking condition (toast / popover / game-over / focus inside the
//     chrome) holds, and exits back to a clean off state. The dock/tab
//     snapshot itself lives in the app wiring (main.js) — the controller
//     only owns the state machine and the callback contract.
//  2. "First tap reveals controls without steering..." — activity wakes from
//     hidden (exactly one onShow) and restarts the idle window; events while
//     off are dropped (no ambient behavior outside Observe).
//  3. "Respect prefers-reduced-motion ... No ... global idle timer outside
//     Observe." — the controller is pure and timer-free: time is injected,
//     so the only timer is the DOM layer's single armed poll (asserted in
//     the browser e2e harness, scripts/ambient-hud-e2e.mjs).
//
// The module under test is pure: no DOM, no timers, no clock reads — every
// scenario runs on synthetic time and replays deterministically (same
// pattern as observe.test.mjs / shot-planner.test.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import {
  createAmbientHud,
  AMBIENT_STATE,
  AMBIENT_DEFAULT_IDLE_MS,
  AMBIENT_IDLE_MIN_MS,
  AMBIENT_IDLE_MAX_MS,
} from "../src/ambient-hud.js";

const T0 = 1000; // synthetic clock origin (ms)

function hud(overrides = {}) {
  const log = [];
  const ctl = createAmbientHud({
    idleMs: 4000,
    isBlocked: () => false,
    onHide: (now) => log.push(["hide", now]),
    onShow: (now) => log.push(["show", now]),
    ...overrides,
  });
  return { ctl, log };
}

test("starts off: no ambient behavior outside Observe", () => {
  const { ctl, log } = hud();
  const s = ctl.snapshot();
  assert.equal(s.state, AMBIENT_STATE.OFF);
  assert.equal(s.active, false);
  assert.equal(s.idleMs, AMBIENT_DEFAULT_IDLE_MS);
  // Events while off are dropped — nothing fires, nothing changes.
  assert.equal(ctl.activity(T0), false);
  assert.equal(ctl.update(T0 + 10 * 60 * 1000), AMBIENT_STATE.OFF);
  assert.deepEqual(log, []);
  assert.equal(ctl.snapshot().state, AMBIENT_STATE.OFF);
});

test("enter arms the countdown from the injected clock; re-enter is a no-op", () => {
  const { ctl, log } = hud();
  assert.equal(ctl.enter(T0), true);
  assert.equal(ctl.snapshot().state, AMBIENT_STATE.VISIBLE);
  assert.equal(ctl.snapshot().lastActivity, T0);
  assert.equal(ctl.snapshot().enterCount, 1);
  // Entry does not report a chrome show — the chrome is already visible.
  assert.deepEqual(log, []);
  // One session at a time: a second enter while visible is a no-op and must
  // not restart the countdown or double-count.
  assert.equal(ctl.enter(T0 + 3900), false);
  assert.equal(ctl.snapshot().lastActivity, T0, "re-enter must not rearm");
  assert.equal(ctl.snapshot().enterCount, 1);
});

test("chrome hides exactly once, at the idle deadline", () => {
  const { ctl, log } = hud();
  ctl.enter(T0);
  // One millisecond short of the deadline: still visible.
  assert.equal(ctl.update(T0 + AMBIENT_DEFAULT_IDLE_MS - 1), AMBIENT_STATE.VISIBLE);
  assert.equal(ctl.snapshot().state, AMBIENT_STATE.VISIBLE);
  // At the deadline: hidden, reported exactly once.
  assert.equal(ctl.update(T0 + AMBIENT_DEFAULT_IDLE_MS), AMBIENT_STATE.HIDDEN);
  assert.equal(ctl.snapshot().state, AMBIENT_STATE.HIDDEN);
  assert.deepEqual(log, [["hide", T0 + AMBIENT_DEFAULT_IDLE_MS]]);
  // While hidden, further updates are inert — no repeat hides.
  assert.equal(ctl.update(T0 + 60 * 1000), AMBIENT_STATE.HIDDEN);
  assert.equal(ctl.snapshot().hideCount, 1);
  assert.equal(log.length, 1);
});

test("blocked conditions defer the hide; unblocking hides on the next update", () => {
  let blocked = false;
  const { ctl, log } = hud({ isBlocked: () => blocked });
  ctl.enter(T0);
  blocked = true; // e.g. a toast or the game-over overlay is up
  assert.equal(ctl.update(T0 + AMBIENT_DEFAULT_IDLE_MS), "blocked");
  assert.equal(ctl.snapshot().state, AMBIENT_STATE.VISIBLE, "must not hide a blocked state");
  assert.equal(ctl.snapshot().hideCount, 0);
  assert.deepEqual(log, []);
  // Still blocked past the deadline: keeps deferring.
  assert.equal(ctl.update(T0 + 30 * 1000), "blocked");
  blocked = false;
  // The overdue deadline fires as soon as the block clears.
  assert.equal(ctl.update(T0 + 30 * 1000 + 1), AMBIENT_STATE.HIDDEN);
  assert.equal(ctl.snapshot().hideCount, 1);
  assert.deepEqual(log, [["hide", T0 + 30 * 1000 + 1]]);
});

test("activity rearms the countdown while visible", () => {
  const { ctl } = hud();
  ctl.enter(T0);
  assert.equal(ctl.activity(T0 + 3000), true); // e.g. a wheel or keypress
  assert.equal(ctl.snapshot().lastActivity, T0 + 3000);
  // The old deadline (T0+4000) no longer hides; the new one does.
  assert.equal(ctl.update(T0 + 4000), AMBIENT_STATE.VISIBLE);
  assert.equal(ctl.update(T0 + 3000 + AMBIENT_DEFAULT_IDLE_MS - 1), AMBIENT_STATE.VISIBLE);
  assert.equal(ctl.update(T0 + 3000 + AMBIENT_DEFAULT_IDLE_MS), AMBIENT_STATE.HIDDEN);
});

test("the first tap wakes from hidden with exactly one show and restarts the window", () => {
  const { ctl, log } = hud();
  ctl.enter(T0);
  ctl.update(T0 + AMBIENT_DEFAULT_IDLE_MS); // hidden
  assert.equal(ctl.snapshot().state, AMBIENT_STATE.HIDDEN);
  // Wake: state flips to visible, reports exactly one show, rearms.
  assert.equal(ctl.activity(T0 + AMBIENT_DEFAULT_IDLE_MS + 200), true);
  assert.equal(ctl.snapshot().state, AMBIENT_STATE.VISIBLE);
  assert.equal(ctl.snapshot().wakeCount, 1);
  assert.equal(ctl.snapshot().lastActivity, T0 + AMBIENT_DEFAULT_IDLE_MS + 200);
  assert.deepEqual(log, [
    ["hide", T0 + AMBIENT_DEFAULT_IDLE_MS],
    ["show", T0 + AMBIENT_DEFAULT_IDLE_MS + 200],
  ]);
  // The restarted window hides again exactly once (second ambient cycle).
  const wakeAt = T0 + AMBIENT_DEFAULT_IDLE_MS + 200;
  // Activity while visible rearms without reporting another show.
  assert.equal(ctl.activity(wakeAt + 100), true);
  assert.equal(log.filter((e) => e[0] === "show").length, 1);
  assert.equal(ctl.update(wakeAt + 100 + AMBIENT_DEFAULT_IDLE_MS - 1), AMBIENT_STATE.VISIBLE);
  assert.equal(ctl.update(wakeAt + 100 + AMBIENT_DEFAULT_IDLE_MS), AMBIENT_STATE.HIDDEN);
  assert.equal(ctl.snapshot().hideCount, 2);
  assert.equal(log.filter((e) => e[0] === "hide").length, 2);
  assert.equal(log.filter((e) => e[0] === "show").length, 1, "only the wake reported a show");
});

test("exit restores and disarms; the state machine is inert afterwards", () => {
  const { ctl, log } = hud();
  ctl.enter(T0);
  ctl.update(T0 + AMBIENT_DEFAULT_IDLE_MS); // hidden
  assert.equal(ctl.exit(T0 + AMBIENT_DEFAULT_IDLE_MS + 500), true);
  assert.equal(ctl.snapshot().state, AMBIENT_STATE.OFF);
  assert.equal(ctl.snapshot().active, false);
  assert.equal(ctl.snapshot().exitCount, 1);
  // Exit reports no controller callback — the DOM layer restores the saved
  // dock/tab chrome itself (syncObserve), so the log stays untouched.
  assert.deepEqual(log, [["hide", T0 + AMBIENT_DEFAULT_IDLE_MS]]);
  // Inert afterwards: updates and activity do nothing, no repeat reports.
  assert.equal(ctl.update(T0 + 10 * 60 * 1000), AMBIENT_STATE.OFF);
  assert.equal(ctl.activity(T0 + 10 * 60 * 1000), false);
  assert.equal(log.length, 1);
  // Exiting while already off is a no-op.
  assert.equal(ctl.exit(T0 + 11 * 60 * 1000), false);
  assert.equal(ctl.snapshot().exitCount, 1);
});

test("exit while visible (never hidden) still reports a clean off state", () => {
  const { ctl, log } = hud();
  ctl.enter(T0);
  assert.equal(ctl.exit(T0 + 100), true);
  assert.equal(ctl.snapshot().state, AMBIENT_STATE.OFF);
  assert.deepEqual(log, [], "a never-hidden session reports no chrome events");
});

test("ten enter/exit cycles keep exact counts and leak no state", () => {
  const { ctl, log } = hud();
  let now = T0;
  for (let cycle = 0; cycle < 10; cycle++) {
    assert.equal(ctl.enter(now), true, `cycle ${cycle}: enter`);
    assert.equal(ctl.update(now + AMBIENT_DEFAULT_IDLE_MS), AMBIENT_STATE.HIDDEN, `cycle ${cycle}: hide`);
    now += AMBIENT_DEFAULT_IDLE_MS;
    assert.equal(ctl.activity(now + 100), true, `cycle ${cycle}: wake`);
    now += 100;
    assert.equal(ctl.exit(now), true, `cycle ${cycle}: exit`);
    now += 1000;
    // Between cycles the machine is inert.
    assert.equal(ctl.update(now + 60 * 1000), AMBIENT_STATE.OFF);
  }
  const s = ctl.snapshot();
  assert.equal(s.enterCount, 10);
  assert.equal(s.exitCount, 10);
  assert.equal(s.hideCount, 10);
  assert.equal(s.wakeCount, 10);
  assert.equal(s.state, AMBIENT_STATE.OFF);
  // Exactly one hide + one show per cycle — no duplicate reports.
  assert.equal(log.filter((e) => e[0] === "hide").length, 10);
  assert.equal(log.filter((e) => e[0] === "show").length, 10);
  assert.equal(log.length, 20);
});

test("idleMs is clamped to the configured band and rejects invalid values", () => {
  assert.equal(createAmbientHud({ idleMs: 10 }).snapshot().idleMs, AMBIENT_IDLE_MIN_MS, "too small clamps up");
  assert.equal(createAmbientHud({ idleMs: 1e9 }).snapshot().idleMs, AMBIENT_IDLE_MAX_MS, "too large clamps down");
  assert.equal(createAmbientHud({ idleMs: NaN }).snapshot().idleMs, AMBIENT_DEFAULT_IDLE_MS);
  assert.equal(createAmbientHud({ idleMs: 0 }).snapshot().idleMs, AMBIENT_DEFAULT_IDLE_MS);
  assert.equal(createAmbientHud({ idleMs: -5 }).snapshot().idleMs, AMBIENT_DEFAULT_IDLE_MS);
  assert.equal(createAmbientHud({ idleMs: Infinity }).snapshot().idleMs, AMBIENT_DEFAULT_IDLE_MS);
  assert.equal(createAmbientHud({ idleMs: "4000" }).snapshot().idleMs, AMBIENT_DEFAULT_IDLE_MS, "non-number falls back");
  assert.equal(createAmbientHud({ idleMs: 1234 }).snapshot().idleMs, 1234, "finite numbers pass through");
});

test("configure changes the idle window live and keeps the last valid value", () => {
  const { ctl } = hud();
  ctl.configure(1000);
  assert.equal(ctl.snapshot().idleMs, 1000);
  ctl.enter(T0);
  assert.equal(ctl.update(T0 + 999), AMBIENT_STATE.VISIBLE);
  assert.equal(ctl.update(T0 + 1000), AMBIENT_STATE.HIDDEN);
  // Invalid configure keeps the previous window (no accidental reset).
  ctl.exit(T0 + 1001);
  ctl.configure("nope");
  assert.equal(ctl.snapshot().idleMs, 1000);
});

test("snapshot is a frozen read-only probe", () => {
  const { ctl } = hud();
  ctl.enter(T0);
  const s = ctl.snapshot();
  assert.ok(Object.isFrozen(s));
  assert.throws(() => { s.state = AMBIENT_STATE.HIDDEN; }, TypeError);
});