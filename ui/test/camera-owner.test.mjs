// Camera-ownership transition tests (worm#120).
//
// Work item 2: "Extract a DOM-free transition function with explicit owner,
// previous owner and cancellation reason. User drag/zoom/reset wins
// immediately; explicit feed focus suspends automatic framing until expiry
// unless cancelled. Never restore a stale target after a hop."
// Work item 3: read-only owner/pose probes, one final pose application, no
// pilot-state change.
//
// The module under test is pure: callers inject the clock, so every scenario
// below runs on synthetic time and replays deterministically.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createCameraOwner, CAMERA_OWNER, CAMERA_REASON, cameraDistanceLimit } from "../src/camera-owner.js";

const T0 = 1000; // synthetic clock origin

test("DUSK can frame its authored landscape without widening other themes", () => {
  assert.equal(cameraDistanceLimit("DUSK"), 160);
  assert.equal(cameraDistanceLimit("CYBER"), 60);
  assert.equal(cameraDistanceLimit(undefined), 60);
});

test("owner and reason vocabularies are frozen and complete", () => {
  assert.ok(Object.isFrozen(CAMERA_OWNER));
  assert.ok(Object.isFrozen(CAMERA_REASON));
  assert.deepEqual(Object.values(CAMERA_OWNER).sort(), ["focus", "follow", "free", "observe"]);
  assert.deepEqual(Object.values(CAMERA_REASON).sort(), [
    "expired", "feed-focus", "free-cam", "observe", "reset", "theme-hop", "user-pointer", "user-zoom",
  ]);
});

test("initial state is head-follow with no focus and no events", () => {
  const c = createCameraOwner();
  assert.equal(c.owner, CAMERA_OWNER.FOLLOW);
  assert.equal(c.prevOwner, null);
  assert.equal(c.free, false);
  assert.equal(c.observe, false);
  assert.equal(c.focus, null);
  assert.equal(c.lastEvent, null);
  assert.equal(c.version, 0);
  assert.equal(c.focusActive(T0), false);
});

test("follow → focus → expiry: focus suspends auto-framing until TTL, then follow resumes and the stale target is dropped", () => {
  const c = createCameraOwner();
  assert.equal(c.focusCell(10, -4, 500, T0), true);
  assert.equal(c.owner, CAMERA_OWNER.FOCUS);
  assert.equal(c.prevOwner, CAMERA_OWNER.FOLLOW);
  assert.deepEqual(c.lastEvent, { owner: "focus", prevOwner: "follow", reason: "feed-focus", t: T0 });
  assert.equal(c.version, 1);
  assert.deepEqual(c.focus, { x: 10, z: -4, until: T0 + 500 });
  assert.equal(c.focusActive(T0 + 499), true);
  assert.equal(c.focusActive(T0 + 500), false);
  // inside the TTL the focus owns the frame (auto-framing suspended)
  assert.equal(c.frame(T0 + 400), CAMERA_OWNER.FOCUS);
  // expiry: exactly one transition, reason "expired", slot cleared
  assert.equal(c.frame(T0 + 500), CAMERA_OWNER.FOLLOW);
  assert.equal(c.prevOwner, CAMERA_OWNER.FOCUS);
  assert.equal(c.lastEvent.reason, CAMERA_REASON.EXPIRED);
  assert.equal(c.lastEvent.prevOwner, CAMERA_OWNER.FOCUS);
  assert.equal(c.focus, null, "stale focus is never kept around to be restored");
  const v = c.version;
  // later frames never resurrect the dead focus and record nothing
  assert.equal(c.frame(T0 + 5000), CAMERA_OWNER.FOLLOW);
  assert.equal(c.version, v);
});

test("focus → drag → expiry: user drag wins immediately; the later expiry is silent", () => {
  const c = createCameraOwner();
  c.focusCell(3, 3, 5000, T0);
  assert.equal(c.userInput(CAMERA_REASON.USER_POINTER, T0 + 10), true);
  assert.equal(c.owner, CAMERA_OWNER.FOLLOW);
  assert.equal(c.prevOwner, CAMERA_OWNER.FOCUS);
  assert.equal(c.lastEvent.reason, CAMERA_REASON.USER_POINTER);
  assert.equal(c.focus, null);
  const v = c.version;
  // past the original TTL: no expiry event fires for an already-cancelled focus
  assert.equal(c.frame(T0 + 9000), CAMERA_OWNER.FOLLOW);
  assert.equal(c.version, v);
});

test("wheel zoom and dblclick reset also win immediately over a live focus", () => {
  for (const reason of [CAMERA_REASON.USER_ZOOM, CAMERA_REASON.RESET]) {
    const c = createCameraOwner();
    c.focusCell(0, 0, 5000, T0);
    assert.equal(c.userInput(reason, T0 + 5), true, reason);
    assert.equal(c.owner, CAMERA_OWNER.FOLLOW);
    assert.equal(c.prevOwner, CAMERA_OWNER.FOCUS);
    assert.equal(c.lastEvent.reason, reason);
    assert.equal(c.focus, null);
    // and the cancelled focus never comes back on a later frame
    assert.equal(c.frame(T0 + 9000), CAMERA_OWNER.FOLLOW);
  }
});

test("user input without a live focus is a silent no-op", () => {
  const c = createCameraOwner();
  assert.equal(c.userInput(CAMERA_REASON.USER_POINTER, T0), false);
  assert.equal(c.version, 0);
  assert.equal(c.lastEvent, null);
  assert.equal(c.owner, CAMERA_OWNER.FOLLOW);
});

test("user input after the TTL lapsed records expired, not the input reason", () => {
  const c = createCameraOwner();
  c.focusCell(3, 3, 100, T0);
  // No frame() between T0+100 and the drag (throttled rAF / paused loop):
  // the focus lapsed on its own and must not be blamed on the user.
  assert.equal(c.userInput(CAMERA_REASON.USER_POINTER, T0 + 500), false);
  assert.equal(c.lastEvent.reason, CAMERA_REASON.EXPIRED);
  assert.equal(c.prevOwner, CAMERA_OWNER.FOCUS);
  assert.equal(c.owner, CAMERA_OWNER.FOLLOW);
  assert.equal(c.focus, null);
});

test("repeated focusCell replaces the slot — single focus, one owner at a time", () => {
  const c = createCameraOwner();
  c.focusCell(1, 1, 100, T0);
  c.focusCell(2, 2, 200, T0 + 50);
  assert.deepEqual(c.focus, { x: 2, z: 2, until: T0 + 250 });
  assert.equal(c.owner, CAMERA_OWNER.FOCUS);
  assert.equal(c.lastEvent.reason, CAMERA_REASON.FEED_FOCUS);
  assert.equal(c.lastEvent.prevOwner, CAMERA_OWNER.FOCUS);
});

test("zero-ms focus self-expires on the next frame without resurrecting", () => {
  const c = createCameraOwner();
  c.focusCell(5, 5, 0, T0);
  assert.equal(c.focusActive(T0), false);
  assert.equal(c.frame(T0), CAMERA_OWNER.FOLLOW);
  assert.equal(c.focus, null);
  assert.equal(c.lastEvent.reason, CAMERA_REASON.EXPIRED);
});

test("non-finite ms collapses to zero — a focus can never become immortal", () => {
  const c = createCameraOwner();
  c.focusCell(1, 1, NaN, T0);
  assert.deepEqual(c.focus, { x: 1, z: 1, until: T0 });
  assert.equal(c.focusActive(T0), false);
  assert.equal(c.frame(T0), CAMERA_OWNER.FOLLOW);
  assert.equal(c.lastEvent.reason, CAMERA_REASON.EXPIRED);
  assert.equal(c.focus, null);
  const d = createCameraOwner();
  d.focusCell(2, 2, Infinity, T0);
  assert.deepEqual(d.focus, { x: 2, z: 2, until: T0 }, "Infinity is not a finite duration");
});

test("free-cam toggles: enter detaches (cancels focus), exit reattaches follow; same-value toggle is a no-op", () => {
  const c = createCameraOwner();
  c.focusCell(7, 7, 5000, T0);
  assert.equal(c.setFree(true, T0 + 1), CAMERA_OWNER.FREE);
  assert.equal(c.free, true);
  assert.equal(c.focus, null, "entering free cam cancels any feed focus");
  assert.equal(c.prevOwner, CAMERA_OWNER.FOCUS);
  assert.equal(c.lastEvent.reason, CAMERA_REASON.FREE_CAM);
  assert.equal(c.frame(T0 + 2), CAMERA_OWNER.FREE, "free cam suspends automatic framing");
  const v = c.version;
  assert.equal(c.setFree(true, T0 + 3), CAMERA_OWNER.FREE);
  assert.equal(c.version, v, "same-value toggle records nothing");
  assert.equal(c.setFree(false, T0 + 4), CAMERA_OWNER.FOLLOW);
  assert.equal(c.free, false);
  assert.equal(c.lastEvent.reason, CAMERA_REASON.FREE_CAM);
  assert.equal(c.frame(T0 + 5), CAMERA_OWNER.FOLLOW);
});

test("re-asserting Free Cam while a feed focus is live cancels the focus and reclaims free", () => {
  const c = createCameraOwner();
  c.setFree(true, T0);
  c.focusCell(5, 5, 5000, T0 + 1); // focus outranks free while live
  assert.equal(c.owner, CAMERA_OWNER.FOCUS);
  assert.equal(c.free, true);
  assert.equal(c.setFree(true, T0 + 2), CAMERA_OWNER.FREE);
  assert.equal(c.focus, null, "re-toggling Free Cam wins over a transient focus");
  assert.equal(c.prevOwner, CAMERA_OWNER.FOCUS);
  assert.equal(c.lastEvent.reason, CAMERA_REASON.FREE_CAM);
  assert.equal(c.frame(T0 + 3), CAMERA_OWNER.FREE);
});

// ---- Observe (worm#122): the fourth owner, mutually exclusive with Free Cam

test("observe enter/exit: hand-off from follow, reason recorded, exit reattaches follow", () => {
  const c = createCameraOwner();
  assert.equal(c.setObserve(true, T0), CAMERA_OWNER.OBSERVE);
  assert.equal(c.observe, true);
  assert.equal(c.prevOwner, CAMERA_OWNER.FOLLOW);
  assert.deepEqual(c.lastEvent, { owner: "observe", prevOwner: "follow", reason: "observe", t: T0 });
  assert.equal(c.version, 1);
  assert.equal(c.frame(T0 + 1), CAMERA_OWNER.OBSERVE, "observe owns the frame");
  assert.equal(c.setObserve(false, T0 + 2), CAMERA_OWNER.FOLLOW);
  assert.equal(c.observe, false);
  assert.equal(c.lastEvent.reason, CAMERA_REASON.OBSERVE);
  assert.equal(c.frame(T0 + 3), CAMERA_OWNER.FOLLOW);
});

test("observe enter clears Free Cam; Free Cam enter clears Observe — one camera state at a time", () => {
  const c = createCameraOwner();
  c.setFree(true, T0);
  assert.equal(c.owner, CAMERA_OWNER.FREE);
  assert.equal(c.setObserve(true, T0 + 1), CAMERA_OWNER.OBSERVE);
  assert.equal(c.free, false, "entering Observe retires Free Cam");
  assert.equal(c.observe, true);
  assert.equal(c.prevOwner, CAMERA_OWNER.FREE);
  assert.equal(c.lastEvent.reason, CAMERA_REASON.OBSERVE);
  // and the other direction: taking Free Cam during Observe wins (user asked
  // for manual control), reason free-cam — the session follows via the renderer
  assert.equal(c.setFree(true, T0 + 2), CAMERA_OWNER.FREE);
  assert.equal(c.observe, false, "Free Cam retires Observe");
  assert.equal(c.free, true);
  assert.equal(c.lastEvent.reason, CAMERA_REASON.FREE_CAM);
  assert.equal(c.frame(T0 + 3), CAMERA_OWNER.FREE);
});

test("a live feed focus outranks observe; expiry or cancel returns to observe, not follow", () => {
  const c = createCameraOwner();
  c.setObserve(true, T0);
  c.focusCell(9, 9, 1000, T0 + 1);
  assert.equal(c.owner, CAMERA_OWNER.FOCUS);
  assert.equal(c.observe, true, "observe stays armed under a transient focus");
  assert.equal(c.frame(T0 + 2), CAMERA_OWNER.FOCUS, "live focus owns the frame even in observe");
  // user input cancels the focus → the cinematic resumes
  assert.equal(c.userInput(CAMERA_REASON.USER_POINTER, T0 + 3), true);
  assert.equal(c.owner, CAMERA_OWNER.OBSERVE, "cancel under observe returns to observe");
  assert.equal(c.focus, null);
  assert.equal(c.frame(T0 + 4), CAMERA_OWNER.OBSERVE);
  // TTL expiry takes the same path
  c.focusCell(1, 1, 100, T0 + 5);
  assert.equal(c.owner, CAMERA_OWNER.FOCUS);
  assert.equal(c.frame(T0 + 200), CAMERA_OWNER.OBSERVE, "expiry under observe returns to observe");
  assert.equal(c.lastEvent.reason, CAMERA_REASON.EXPIRED);
});

test("observe enter cancels a live feed focus (single camera state)", () => {
  const c = createCameraOwner();
  c.focusCell(3, 3, 5000, T0);
  assert.equal(c.owner, CAMERA_OWNER.FOCUS);
  assert.equal(c.setObserve(true, T0 + 1), CAMERA_OWNER.OBSERVE);
  assert.equal(c.focus, null, "entering Observe cancels any feed focus");
  assert.equal(c.prevOwner, CAMERA_OWNER.FOCUS);
  assert.equal(c.lastEvent.reason, CAMERA_REASON.OBSERVE);
});

test("observe off while already off is a silent no-op — it never touches a live focus", () => {
  const c = createCameraOwner();
  assert.equal(c.setObserve(false, T0), CAMERA_OWNER.FOLLOW);
  assert.equal(c.version, 0);
  c.focusCell(2, 2, 5000, T0 + 1);
  assert.equal(c.setObserve(false, T0 + 2), CAMERA_OWNER.FOCUS, "focus untouched by an off-while-off call");
  assert.deepEqual(c.focus, { x: 2, z: 2, until: T0 + 5001 });
  const v = c.version;
  assert.equal(c.setObserve(false, T0 + 3), CAMERA_OWNER.FOCUS);
  assert.equal(c.version, v, "no phantom transition");
});

test("re-asserting Observe over a live feed focus reclaims ownership (mirrors Free Cam)", () => {
  const c = createCameraOwner();
  c.setObserve(true, T0);
  c.focusCell(5, 5, 5000, T0 + 1);
  assert.equal(c.owner, CAMERA_OWNER.FOCUS);
  assert.equal(c.observe, true);
  assert.equal(c.setObserve(true, T0 + 2), CAMERA_OWNER.OBSERVE);
  assert.equal(c.focus, null, "re-toggling Observe wins over a transient focus");
  assert.equal(c.prevOwner, CAMERA_OWNER.FOCUS);
  assert.equal(c.lastEvent.reason, CAMERA_REASON.OBSERVE);
  assert.equal(c.frame(T0 + 3), CAMERA_OWNER.OBSERVE);
});

test("theme hop under observe drops a stale focus and the cinematic resumes", () => {
  const c = createCameraOwner();
  c.setObserve(true, T0);
  c.focusCell(12, -8, 60000, T0 + 1);
  assert.equal(c.owner, CAMERA_OWNER.FOCUS);
  assert.equal(c.themeHop(T0 + 2), true);
  assert.equal(c.owner, CAMERA_OWNER.OBSERVE, "the hop drops the focus; observe resumes");
  assert.equal(c.lastEvent.reason, CAMERA_REASON.THEME_HOP);
  assert.equal(c.focus, null);
  // a hop without a live focus is a silent no-op — observe keeps owning
  const v = c.version;
  assert.equal(c.themeHop(T0 + 3), false);
  assert.equal(c.version, v);
  assert.equal(c.owner, CAMERA_OWNER.OBSERVE);
});

test("user input without a focus under observe is a silent no-op — observe keeps owning", () => {
  const c = createCameraOwner();
  c.setObserve(true, T0);
  const v = c.version;
  assert.equal(c.userInput(CAMERA_REASON.USER_POINTER, T0 + 1), false);
  assert.equal(c.version, v, "no focus to cancel — no transition recorded");
  assert.equal(c.owner, CAMERA_OWNER.OBSERVE);
  assert.equal(c.frame(T0 + 2), CAMERA_OWNER.OBSERVE);
});

test("snapshot exposes the observe flag alongside owner/free/focus", () => {
  const c = createCameraOwner();
  c.setObserve(true, T0);
  const snap = c.snapshot();
  assert.equal(snap.owner, "observe");
  assert.equal(snap.observe, true);
  assert.equal(snap.free, false);
  assert.ok(Object.isFrozen(snap));
  c.setFree(true, T0 + 1);
  const snap2 = c.snapshot();
  assert.equal(snap2.observe, false);
  assert.equal(snap2.free, true);
});

test("feed focus outranks free cam while live; cancelling it returns to free, not follow", () => {
  const c = createCameraOwner();
  c.setFree(true, T0);
  assert.equal(c.frame(T0), CAMERA_OWNER.FREE);
  c.focusCell(9, 9, 1000, T0 + 1);
  assert.equal(c.owner, CAMERA_OWNER.FOCUS);
  assert.equal(c.frame(T0 + 2), CAMERA_OWNER.FOCUS, "live focus owns the frame even in free cam");
  assert.equal(c.userInput(CAMERA_REASON.USER_POINTER, T0 + 3), true);
  assert.equal(c.owner, CAMERA_OWNER.FREE, "cancel under free cam returns to free");
  assert.equal(c.focus, null);
  assert.equal(c.frame(T0 + 4), CAMERA_OWNER.FREE);
});

test("theme hop drops a live focus with reason theme-hop and never restores it", () => {
  const c = createCameraOwner();
  c.focusCell(12, -8, 60000, T0);
  assert.equal(c.themeHop(T0 + 1), true);
  assert.equal(c.owner, CAMERA_OWNER.FOLLOW);
  assert.equal(c.prevOwner, CAMERA_OWNER.FOCUS);
  assert.equal(c.lastEvent.reason, CAMERA_REASON.THEME_HOP);
  assert.equal(c.focus, null);
  // long past the original TTL: the stale target never comes back
  assert.equal(c.frame(T0 + 120000), CAMERA_OWNER.FOLLOW);
  assert.equal(c.focus, null);
});

test("theme hop without a live focus is a silent no-op; hop under free cam keeps free", () => {
  const c = createCameraOwner();
  assert.equal(c.themeHop(T0), false);
  assert.equal(c.version, 0);
  c.setFree(true, T0 + 1);
  assert.equal(c.themeHop(T0 + 2), false);
  assert.equal(c.owner, CAMERA_OWNER.FREE);
  assert.equal(c.version, 1);
});

test("theme hop after the TTL lapsed records expired, not theme-hop", () => {
  const c = createCameraOwner();
  c.focusCell(4, 4, 100, T0);
  // The hop lands after the focus lapsed with no frame() in between:
  // expiry owns the transition record, the hop stays a no-op.
  assert.equal(c.themeHop(T0 + 500), false);
  assert.equal(c.lastEvent.reason, CAMERA_REASON.EXPIRED);
  assert.equal(c.owner, CAMERA_OWNER.FOLLOW);
  assert.equal(c.focus, null);
});

test("every recorded transition carries owner, prevOwner, reason and timestamp", () => {
  const c = createCameraOwner();
  const seen = [];
  const step = (fn) => { fn(); seen.push(c.lastEvent); };
  step(() => c.focusCell(1, 1, 100, T0));
  step(() => c.userInput(CAMERA_REASON.RESET, T0 + 1));
  step(() => c.focusCell(2, 2, 100, T0 + 2));
  step(() => c.themeHop(T0 + 3));
  step(() => c.setFree(true, T0 + 4));
  for (const ev of seen) {
    assert.ok(ev, "a transition was recorded");
    assert.equal(typeof ev.owner, "string");
    assert.ok(ev.prevOwner === null || typeof ev.prevOwner === "string");
    assert.equal(typeof ev.reason, "string");
    assert.equal(typeof ev.t, "number");
  }
});

test("owner/pose probes are read-only: frozen snapshots, mutation cannot corrupt state", () => {
  const c = createCameraOwner();
  c.focusCell(4, 4, 1000, T0);
  const snap = c.snapshot();
  assert.ok(Object.isFrozen(snap));
  assert.ok(Object.isFrozen(snap.focus));
  assert.ok(Object.isFrozen(snap.lastEvent));
  assert.throws(() => { snap.owner = "hacked"; }, TypeError);
  assert.throws(() => { snap.focus.x = 999; }, TypeError);
  assert.equal(c.owner, CAMERA_OWNER.FOCUS, "internal state untouched by probe mutation");
  assert.equal(c.focus.x, 4);
  // repeated reads do not advance the transition counter
  const v = c.version;
  c.snapshot(); c.snapshot();
  assert.equal(c.version, v);
});

test("replay determinism: the same input script yields identical event logs", () => {
  const script = [
    (c) => c.focusCell(1, 2, 1000, 100),
    (c) => c.frame(200),
    (c) => c.userInput(CAMERA_REASON.USER_ZOOM, 300),
    (c) => c.focusCell(5, 6, 500, 400),
    (c) => c.themeHop(500),
    (c) => c.setFree(true, 600),
    (c) => c.focusCell(7, 8, 900, 700),
    (c) => c.setFree(false, 800),
    (c) => c.frame(2000),
  ];
  const run = () => {
    const c = createCameraOwner();
    const events = [];
    for (const step of script) { step(c); events.push(c.lastEvent); }
    return { events, owner: c.owner, version: c.version, free: c.free };
  };
  assert.deepEqual(run(), run());
});

test("the module is DOM-free: no DOM, timer or clock references in source", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/camera-owner.js", import.meta.url)), "utf8");
  for (const token of [
    "document", "window", "performance", "requestAnimationFrame",
    "setInterval", "setTimeout", "addEventListener",
  ]) {
    assert.equal(src.includes(token), false, `source must not reference ${token}`);
  }
});