// worm#345 contract: honest browser-autoplay unlock state for the SFX button.
// Browsers suspend the audio context until the first user gesture; while that
// lock is active with sound enabled, sfx.isSuspended() must report it so the
// UI can show a click-to-enable state instead of a false "SFX: On". The first
// button activation unlocks audio (never mutes it); only explicit later
// clicks toggle to "SFX: Off". Autoplay-permitted boots keep the instant
// unlock() path: the button shows "SFX: On" and the first click mutes.
//
// Headless harness: DOM/localStorage/WebAudio stubs, same pattern as
// dream-no-leak.test.mjs. Pure module => node --test.
import test from "node:test";
import assert from "node:assert/strict";

const stubEl = () => ({
  textContent: "", innerHTML: "", className: "", value: "", src: "",
  style: {}, dataset: {}, title: "",
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  appendChild() {}, remove() {}, addEventListener() {}, removeEventListener() {},
  getContext: () => new Proxy({}, { get: (t, p) => (p === "canvas" ? {} : () => {}) }),
  width: 0, height: 0, clientWidth: 600,
  querySelector: () => null, querySelectorAll: () => [],
});
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => { store.clear(); },
  key: (i) => Array.from(store.keys())[i] ?? null,
  get length() { return store.size; },
};
globalThis.document = {
  getElementById: () => stubEl(),
  createElement: () => stubEl(),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  body: stubEl(),
  head: stubEl(),
};
globalThis.window = globalThis;
globalThis.location = { search: "", href: "http://localhost/", protocol: "http:" };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};

// Minimal WebAudio stub for the raw-fallback path (playTone): contexts start
// suspended, exactly like a browser holding audio behind the autoplay policy.
class FakeAudioContext {
  constructor() { this.state = "suspended"; this.currentTime = 0; this.destination = { connect() {} }; }
  resume() { this.state = "running"; return Promise.resolve(); }
  createOscillator() {
    return { type: "", frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} };
  }
  createGain() {
    return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
  }
}
globalThis.AudioContext = FakeAudioContext;

const { sfx, toggleSfx, sfxButtonGesture } = await import("../src/audio.js");

// Tone.js stand-in: `start()` resumes the context like the real library does
// inside a user gesture, so unlock()'s promise path completes deterministically.
function makeFakeTone(state) {
  const ctx = { state };
  return { context: ctx, start() { ctx.state = "running"; return Promise.resolve(); } };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

test("no context yet (Tone.js still loading): nothing to report honestly", () => {
  sfx.Tone = null;
  assert.equal(sfx.isEnabled(), true, "sound defaults to enabled");
  assert.equal(sfx.isSuspended(), false);
});

test("suspended detection: enabled + suspended context is the autoplay lock", () => {
  sfx.Tone = makeFakeTone("suspended");
  assert.equal(sfx.isSuspended(), true);
});

test("suspended detection: muted sound is never 'suspended' (it is Off, not locked)", () => {
  sfx.Tone = makeFakeTone("suspended");
  assert.equal(toggleSfx(), false);
  assert.equal(sfx.isSuspended(), false);
  assert.equal(toggleSfx(), true, "restore enabled for later tests");
});

test("suspended detection: running context is not suspended", () => {
  sfx.Tone = makeFakeTone("running");
  assert.equal(sfx.isSuspended(), false);
});

test("onUnlock fires when the context actually starts running", async () => {
  sfx.Tone = makeFakeTone("suspended");
  let fired = 0;
  sfx.onUnlock(() => { fired++; });
  sfx.unlock();
  await flush();
  assert.equal(sfx.Tone.context.state, "running");
  assert.equal(fired, 1);
  sfx.Tone = null;
});

test("first button click unlocks instead of muting; explicit second click mutes", async () => {
  sfx.Tone = makeFakeTone("suspended");
  assert.equal(sfx.isEnabled(), true, "baseline: sound enabled");

  // Gesture start sample (what main.js takes on pointerdown/keydown): the
  // context reads suspended before any unlock side effect lands.
  const gestureWasSuspended = sfx.isSuspended();
  const first = sfxButtonGesture(gestureWasSuspended);
  assert.equal(first, null, "first activation is consumed as an unlock");
  assert.equal(sfx.isEnabled(), true, "first click must NOT mute the sound");
  await flush();
  assert.equal(sfx.Tone.context.state, "running", "unlock resumed the context");

  // Second explicit click (audio now running): mutes to "SFX: Off".
  const second = sfxButtonGesture(sfx.isSuspended());
  assert.equal(second, false);
  assert.equal(sfx.isEnabled(), false);

  // Third click re-enables.
  const third = sfxButtonGesture(sfx.isSuspended());
  assert.equal(third, true);
  assert.equal(sfx.isEnabled(), true);
  sfx.Tone = null;
});

test("autoplay-permitted boot keeps instant unlock: first click mutes directly", () => {
  sfx.Tone = makeFakeTone("running"); // e.g. high media engagement score
  assert.equal(sfx.isSuspended(), false, "boot unlock already got audio running");
  const first = sfxButtonGesture(sfx.isSuspended());
  assert.equal(first, false, "with audio already running the first click mutes");
  assert.equal(toggleSfx(), true, "restore enabled for hygiene");
  sfx.Tone = null;
});