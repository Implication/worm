// Tuner camera bookmarks (worm#148): the pure contract, tested failure-first.
//
// Coverage:
//   • round-trip: capture → serialize → parse is identity at TWO aspects.
//   • strict import: malformed JSON/shapes, out-of-range numbers and FUTURE
//     versions are rejected with stable codes; no partial objects escape.
//   • missing subjects: null subject is valid; subjectPresent resolves ids.
//   • export hygiene: the serialized envelope carries exactly the whitelisted
//     fields — no tokens, URLs, history or personal data can ride along.
//   • local store: bounded list, id replacement, corrupt-storage recovery and
//     the in-memory fallback when storage is missing or throws.
import test from "node:test";
import assert from "node:assert/strict";
import {
  BOOKMARK_VERSION,
  BM_ERRORS,
  IMPORT_RANGES,
  captureBookmark,
  createBookmarkStore,
  parseBookmark,
  serializeBookmark,
  subjectPresent,
} from "../src/tuner-bookmarks.js";

// A deterministic live snapshot: two aspects (landscape 1.25, portrait 0.62).
function snapshot(aspect, width, height, extra = {}) {
  return {
    name: `shot ${extra.theme || "CYBER"}`,
    pose: { az: 1.1, el: 0.62, dist: 34, target: { x: 2, y: 0.4, z: -3 } },
    aspect, aspectWidth: width, aspectHeight: height,
    theme: extra.theme || "CYBER",
    weather: extra.weather || "CLEAR",
    sandbox: !!extra.sandbox,
    seed: extra.seed ?? 1337,
    worldPaused: !!extra.worldPaused,
    presentation: { clouds: true, cutaway: false },
    tune: {
      fogDensity: 0.0042, ambI: 0.82, sunI: 1.15,
      fx: { bloomStrength: 0.6, vignette: 0.12, tint: "#7fb2ff" },
    },
    subject: extra.subject ?? null,
    ...extra.rest,
  };
}

const LANDSCAPE = snapshot(1.25, 1000, 800);
const PORTRAIT = snapshot(0.625, 500, 800, { theme: "GARDEN", weather: "RAIN", sandbox: true, seed: 4242 });

// ---------------------------------------------------------------------------
// Round-trip at two aspects
// ---------------------------------------------------------------------------

test("bookmark round-trips exactly through serialize→parse at two aspects", () => {
  for (const src of [LANDSCAPE, PORTRAIT]) {
    const captured = captureBookmark(src);
    const json = serializeBookmark(captured);
    const parsed = parseBookmark(json);
    assert.equal(parsed.ok, true, `parse failed: ${parsed.ok === false ? parsed.error.code : ""}`);
    assert.deepEqual(parsed.bookmark, JSON.parse(JSON.stringify(captured)),
      `${src.theme}@${src.aspect} round-trip is not identity`);
    // Pose survives verbatim (the composition is the point).
    assert.equal(parsed.bookmark.pose.az, src.pose.az);
    assert.equal(parsed.bookmark.pose.el, src.pose.el);
    assert.equal(parsed.bookmark.pose.dist, src.pose.dist);
    assert.deepEqual(parsed.bookmark.pose.target, src.pose.target);
    assert.equal(parsed.bookmark.aspect, src.aspect);
  }
});

test("capture fills safe defaults for a broken snapshot (never emits a bad envelope)", () => {
  const parsed = parseBookmark(serializeBookmark(captureBookmark(undefined)));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.bookmark.version, BOOKMARK_VERSION);
  assert.equal(parsed.bookmark.theme, "CYBER");
  assert.equal(parsed.bookmark.subject, null);
});

// ---------------------------------------------------------------------------
// Strict import: malformed + future versions
// ---------------------------------------------------------------------------

test("parse rejects malformed input with stable codes", () => {
  const cases = [
    ["not json at all", BM_ERRORS.NOT_JSON],
    ["[1,2,3]", BM_ERRORS.NOT_OBJECT],
    ["null", BM_ERRORS.NOT_OBJECT],
    ["42", BM_ERRORS.NOT_OBJECT],
  ];
  for (const [text, code] of cases) {
    const res = parseBookmark(text);
    assert.equal(res.ok, false, `expected rejection: ${text}`);
    assert.equal(res.error.code, code, text);
  }
});

test("parse rejects future versions and non-versions", () => {
  const base = JSON.parse(serializeBookmark(captureBookmark(LANDSCAPE)));
  const future = { ...base, version: BOOKMARK_VERSION + 1 };
  const res = parseBookmark(JSON.stringify(future));
  assert.equal(res.ok, false);
  assert.equal(res.error.code, BM_ERRORS.UNSUPPORTED_VERSION);
  assert.match(res.error.message, /newer than supported/);

  for (const v of [0, -1, 1.5, "1", null]) {
    const bad = parseBookmark(JSON.stringify({ ...base, version: v }));
    assert.equal(bad.ok, false, `version ${v} must be rejected`);
    assert.equal(bad.error.code, BM_ERRORS.BAD_VERSION);
  }
});

test("parse rejects out-of-range numerics (pose band + tune ranges)", () => {
  const base = JSON.parse(serializeBookmark(captureBookmark(LANDSCAPE)));
  const mutate = (fn) => { const b = JSON.parse(JSON.stringify(base)); fn(b); return parseBookmark(JSON.stringify(b)); };

  const [elMin, elMax] = IMPORT_RANGES.el;
  assert.equal(mutate((b) => { b.pose.el = elMin - 0.01; }).error.code, BM_ERRORS.BAD_POSE);
  assert.equal(mutate((b) => { b.pose.el = elMax + 0.01; }).error.code, BM_ERRORS.BAD_POSE);
  const [distMin, distMax] = IMPORT_RANGES.dist;
  assert.equal(mutate((b) => { b.pose.dist = distMin - 1; }).error.code, BM_ERRORS.BAD_POSE);
  assert.equal(mutate((b) => { b.pose.dist = distMax + 1; }).error.code, BM_ERRORS.BAD_POSE);
  // Boundary values INSIDE the ranges are accepted.
  assert.equal(mutate((b) => { b.pose.el = elMin; }).ok, true);
  assert.equal(mutate((b) => { b.pose.el = elMax; }).ok, true);
  assert.equal(mutate((b) => { b.pose.dist = distMin; }).ok, true);
  assert.equal(mutate((b) => { b.pose.dist = distMax; }).ok, true);

  assert.equal(mutate((b) => { b.pose.az = Number.NaN; }).error.code, BM_ERRORS.BAD_POSE);
  assert.equal(mutate((b) => { b.pose.target.x = "2"; }).error.code, BM_ERRORS.BAD_POSE);
  assert.equal(mutate((b) => { b.aspect = 0; }).error.code, BM_ERRORS.BAD_ASPECT);
  assert.equal(mutate((b) => { b.aspectWidth = -8; }).error.code, BM_ERRORS.BAD_ASPECT);
  assert.equal(mutate((b) => { b.tune.fogDensity = 0.5; }).error.code, BM_ERRORS.BAD_TUNE);
  assert.equal(mutate((b) => { b.tune.fx.bloomStrength = 9; }).error.code, BM_ERRORS.BAD_TUNE);
  assert.equal(mutate((b) => { b.tune.fogColor = "red"; }).error.code, BM_ERRORS.BAD_TUNE);
  assert.equal(mutate((b) => { b.tune.token = "***"; }).error.code, BM_ERRORS.BAD_TUNE);
  assert.equal(mutate((b) => { b.tune.fx.unknownParam = 1; }).error.code, BM_ERRORS.BAD_TUNE);
});

test("parse rejects malformed structure fields", () => {
  const base = JSON.parse(serializeBookmark(captureBookmark(LANDSCAPE)));
  const mutate = (fn) => { const b = JSON.parse(JSON.stringify(base)); fn(b); return parseBookmark(JSON.stringify(b)); };
  assert.equal(mutate((b) => { delete b.pose; }).error.code, BM_ERRORS.BAD_POSE);
  assert.equal(mutate((b) => { delete b.pose.target; }).error.code, BM_ERRORS.BAD_POSE);
  assert.equal(mutate((b) => { b.theme = ""; }).error.code, BM_ERRORS.BAD_WORLD);
  assert.equal(mutate((b) => { b.sandbox = "yes"; }).error.code, BM_ERRORS.BAD_WORLD);
  assert.equal(mutate((b) => { b.seed = "1337"; }).error.code, BM_ERRORS.BAD_WORLD);
  assert.equal(mutate((b) => { b.presentation = null; }).error.code, BM_ERRORS.BAD_PRESENTATION);
  assert.equal(mutate((b) => { b.presentation.clouds = 1; }).error.code, BM_ERRORS.BAD_PRESENTATION);
  assert.equal(mutate((b) => { b.name = ""; }).error.code, BM_ERRORS.BAD_NAME);
});

// ---------------------------------------------------------------------------
// Missing subjects
// ---------------------------------------------------------------------------

test("missing subject: null is valid, half-shaped is rejected, presence resolves by id", () => {
  // Null subject round-trips.
  const noSubject = captureBookmark(snapshot(1.25, 1000, 800, { subject: null }));
  assert.equal(noSubject.subject, null);
  assert.equal(parseBookmark(serializeBookmark(noSubject)).ok, true);

  // A half-shaped subject never imports.
  const base = JSON.parse(serializeBookmark(captureBookmark(LANDSCAPE)));
  const half = parseBookmark(JSON.stringify({ ...base, subject: { kind: "signature", id: "x" } }));
  assert.equal(half.ok, false);
  assert.equal(half.error.code, BM_ERRORS.BAD_SUBJECT);

  // Subjected bookmarks round-trip with their subject intact.
  const subject = { kind: "signature", id: "cyber-crossing-1", x: 3, y: 1, z: -2 };
  const withSubject = captureBookmark(snapshot(1.25, 1000, 800, { subject }));
  const reparsed = parseBookmark(serializeBookmark(withSubject));
  assert.equal(reparsed.ok, true);
  assert.deepEqual(reparsed.bookmark.subject, subject);

  // Presence: no subject → trivially present; id match resolves; gone → false.
  const anchors = [{ id: "cyber-crossing-1" }, { id: "garden-pond-2" }];
  assert.equal(subjectPresent(null, anchors), true);
  assert.equal(subjectPresent(subject, anchors), true);
  assert.equal(subjectPresent({ kind: "signature", id: "ghost-anchor", x: 0, y: 0, z: 0 }, anchors), false);
  assert.equal(subjectPresent(subject, []), false);
  assert.equal(subjectPresent(subject, null), false);
});

// ---------------------------------------------------------------------------
// Export hygiene: exactly the whitelisted fields, nothing else
// ---------------------------------------------------------------------------

test("export carries exactly the whitelisted fields (no tokens/URLs/history)", () => {
  const captured = captureBookmark({
    ...LANDSCAPE,
    // Hostile extras on the input snapshot must never leak into the envelope.
    rest: { token: "***", url: "https://evil.example/x", history: [1, 2, 3], user: "dusk" },
  });
  const parsed = JSON.parse(serializeBookmark(captured));
  assert.deepEqual(Object.keys(parsed).sort(), [
    "aspect", "aspectHeight", "aspectWidth", "id", "name", "pose", "presentation",
    "sandbox", "seed", "subject", "theme", "tune", "version", "weather", "worldPaused",
  ].sort());
  const json = serializeBookmark(captured);
  assert.ok(!json.includes("http"), "no URLs in the export");
  assert.ok(!json.includes("token"), "no token fields in the export");
  assert.ok(!json.includes("evil.example"), "hostile extras dropped");
});

// ---------------------------------------------------------------------------
// Local store: bounded, replaceable, corruption-safe, memory fallback
// ---------------------------------------------------------------------------

function memStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
  };
}

test("store: newest-first list, id replacement, cap eviction", () => {
  const storage = memStorage();
  const store = createBookmarkStore(storage, { max: 3 });
  assert.equal(store.available, true);
  const a = captureBookmark({ ...LANDSCAPE, id: "a", name: "a" });
  const b = captureBookmark({ ...PORTRAIT, id: "b", name: "b" });
  const c = captureBookmark({ ...LANDSCAPE, id: "c", name: "c", theme: "VOLCANO" });
  const d = captureBookmark({ ...LANDSCAPE, id: "d", name: "d", theme: "ARCTIC" });
  assert.equal(store.save(a).ok, true);
  store.save(b);
  store.save(c);
  assert.deepEqual(store.list().map((x) => x.id), ["c", "b", "a"]);
  // Saving an existing id replaces in place (newest first), cap still holds.
  store.save(d);
  assert.deepEqual(store.list().map((x) => x.id), ["d", "c", "b"]);
  store.save(a); // "a" was evicted; re-saving re-adds at the front
  assert.deepEqual(store.list().map((x) => x.id), ["a", "d", "c"]);
  // The persisted envelope is versioned + keyed.
  const raw = JSON.parse(storage.map.get("worm.tuner.bookmarks.v1"));
  assert.equal(raw.version, BOOKMARK_VERSION);
  assert.equal(raw.kind, "worm.tuner.bookmarks");
  store.remove("a");
  assert.deepEqual(store.list().map((x) => x.id), ["d", "c"]);
  store.clear();
  assert.deepEqual(store.list(), []);
});

test("store: corrupt storage recovers empty; a throwing store degrades to memory", () => {
  const storage = memStorage();
  storage.setItem("worm.tuner.bookmarks.v1", "{corrupt!!");
  const store = createBookmarkStore(storage);
  assert.deepEqual(store.list(), [], "corrupt persisted list reads as empty, never throws");
  // A valid envelope with one corrupt entry keeps the good entries only.
  const good = captureBookmark({ ...LANDSCAPE, id: "good" });
  storage.setItem("worm.tuner.bookmarks.v1", JSON.stringify({
    version: BOOKMARK_VERSION, kind: "worm.tuner.bookmarks",
    bookmarks: [good, { version: 99, nonsense: true }],
  }));
  assert.deepEqual(store.list().map((x) => x.id), ["good"]);

  // Storage that throws on probe → in-memory fallback, tuner keeps working.
  const hostile = {
    getItem() { throw new Error("denied"); },
    setItem() { throw new Error("denied"); },
  };
  const memStore = createBookmarkStore(hostile);
  assert.equal(memStore.available, false);
  assert.equal(memStore.save(good).ok, true);
  assert.deepEqual(memStore.list().map((x) => x.id), ["good"]);

  // No storage at all (node, private mode) → same graceful path.
  const bare = createBookmarkStore(null);
  assert.equal(bare.available, false);
  bare.save(captureBookmark({ ...PORTRAIT, id: "p" }));
  assert.deepEqual(bare.list().map((x) => x.id), ["p"]);
});