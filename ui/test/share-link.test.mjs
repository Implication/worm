// Scene links (worm#149): the pure contract, tested failure-first.
//
// Coverage:
//   • round-trip: encode → parse is identity for a full whitelisted state.
//   • version gate: missing/bad/future versions are rejected with stable
//     codes; absent param is NOT an error (old routes ride untouched).
//   • whitelist hygiene: unknown keys never ride along on build (no
//     credentials/feed/residents/ledger can leak into a URL) and are ignored
//     on parse.
//   • invalid fields drop, pose values clamp: extreme coordinates, NaN,
//     lowercase ids and out-of-range angles/distances degrade safely.
//   • coexistence: a scene link rides alongside old routes (?renderer=2d,
//     ?endless=1, ?tune=1) without disturbing them.
import test from "node:test";
import assert from "node:assert/strict";
import {
  SCENE_ERRORS,
  SCENE_LINK_FIELDS,
  SCENE_LINK_PARAM,
  SCENE_LINK_VERSION,
  SCENE_POSE_RANGES,
  buildSceneLinkUrl,
  decodeBase64Url,
  encodeBase64Url,
  encodeSceneLink,
  parseSceneLink,
} from "../src/share-link.js";
import { IMPORT_RANGES } from "../src/tuner-bookmarks.js";

/** Decode a payload back to its raw JSON object (test-side, independent of the parser). */
function rawPayload(payload) {
  return JSON.parse(decodeBase64Url(payload));
}

function sceneOf(payload) {
  const r = parseSceneLink(`?${SCENE_LINK_PARAM}=${payload}`);
  assert.equal(r && r.ok, true, "expected a valid scene");
  return /** @type {any} */ (r).scene;
}

test("round-trip: a full whitelisted state survives encode → parse", () => {
  const state = {
    seed: 1337, theme: "CYBER", weather: "SNOWSTORM",
    az: 0.66, el: 0.72, dist: 46, tx: 0, ty: 2, tz: -8,
  };
  const scene = sceneOf(encodeSceneLink(state));
  assert.equal(scene.version, SCENE_LINK_VERSION);
  assert.equal(scene.seed, 1337);
  assert.equal(scene.theme, "CYBER");
  assert.equal(scene.weather, "SNOWSTORM");
  assert.deepEqual(scene.pose, { az: 0.66, el: 0.72, dist: 46, target: { x: 0, y: 2, z: -8 } });
});

test("absent param is not an error — old routes ride untouched", () => {
  assert.equal(parseSceneLink(""), null);
  assert.equal(parseSceneLink("?renderer=2d&endless=1"), null);
  assert.equal(parseSceneLink("?tune=1&arch=spec&t=1"), null);
  // Empty scene value is treated as absent (never a crash).
  assert.equal(parseSceneLink("?scene="), null);
});

test("version gate: missing, non-integer and future versions are stable rejects", () => {
  const noV = parseSceneLink(`?${SCENE_LINK_PARAM}=${encodeBase64Url(JSON.stringify({ seed: 1 }))}`);
  assert.equal(noV.ok, false);
  assert.equal(/** @type {any} */ (noV).error.code, SCENE_ERRORS.BAD_VERSION);

  const badV = parseSceneLink(`?${SCENE_LINK_PARAM}=${encodeBase64Url(JSON.stringify({ v: "1", seed: 1 }))}`);
  assert.equal(/** @type {any} */ (badV).error.code, SCENE_ERRORS.BAD_VERSION);

  const future = parseSceneLink(`?${SCENE_LINK_PARAM}=${encodeBase64Url(JSON.stringify({ v: 99, seed: 1 }))}`);
  assert.equal(/** @type {any} */ (future).error.code, SCENE_ERRORS.UNSUPPORTED_VERSION);
});

test("malformed payloads are stable rejects, never throws", () => {
  for (const junk of ["!!!not-base64!!!", "****", encodeBase64Url("[1,2,3]"), encodeBase64Url('"str"'), encodeBase64Url("null")]) {
    const r = parseSceneLink(`?${SCENE_LINK_PARAM}=${junk}`);
    assert.equal(r && r.ok, false, `expected reject for ${junk}`);
    assert.equal(/** @type {any} */ (r).error.code, SCENE_ERRORS.BAD_PAYLOAD);
  }
});

test("whitelist hygiene: build emits ONLY whitelisted fields — no secrets can ride along", () => {
  // A state carrying forbidden lanes (credentials, feed, residents, ledger)
  // must still produce a link with exactly the whitelisted keys.
  const payload = encodeSceneLink({
    seed: 42, theme: "GARDEN", weather: "RAIN", az: 1, el: 0.5, dist: 20, tx: 1, ty: 2, tz: 3,
    token: "***", password: "hunter2",
    feed: [{ secret: "***" }], residents: [{ name: "alice" }], ledger: { slots: [1, 2] },
    url: "https://evil.example/x", history: "once-upon-a-time",
  });
  const raw = rawPayload(payload);
  assert.deepEqual(Object.keys(raw).sort(), [...SCENE_LINK_FIELDS].sort());
  const text = decodeBase64Url(payload);
  for (const forbidden of ["token", "password", "feed", "residents", "ledger", "evil.example", "hunter2", "alice"]) {
    assert.equal(text.includes(forbidden), false, `payload leaked "${forbidden}"`);
  }
});

test("parse ignores unknown keys (hand-edited links cannot smuggle fields)", () => {
  const raw = { v: 1, seed: 7, theme: "CYBER", evil: "***", tokens: ["x"], feed: [1] };
  const scene = sceneOf(encodeBase64Url(JSON.stringify(raw)));
  assert.equal(scene.seed, 7);
  assert.equal(scene.theme, "CYBER");
  assert.equal(/** @type {any} */ (scene).evil, undefined);
  assert.equal(/** @type {any} */ (scene).tokens, undefined);
  assert.equal(/** @type {any} */ (scene).feed, undefined);
});

test("invalid fields drop; pose values clamp to the documented ranges", () => {
  // Extreme coordinates, out-of-band angles, junk ids, NaN-ish values.
  const raw = {
    v: 1,
    seed: "abc",                    // dropped → null
    theme: "lowercase!",            // dropped (registry-shaped id required)
    weather: 42,                    // dropped
    az: 1e9,                        // clamped to +az bound
    el: 99,                         // clamped to el max
    dist: -5,                       // clamped to dist min
    tx: 1e300, ty: -1e300, tz: "far", // target all-or-nothing → dropped
  };
  const scene = sceneOf(encodeBase64Url(JSON.stringify(raw)));
  assert.equal(scene.seed, null);
  assert.equal(scene.theme, null);
  assert.equal(scene.weather, null);
  assert.equal(scene.pose.az, SCENE_POSE_RANGES.az[1]);
  assert.equal(scene.pose.el, IMPORT_RANGES.el[1]);
  assert.equal(scene.pose.dist, IMPORT_RANGES.dist[0]);
  assert.equal(scene.pose.target, undefined); // tz invalid → whole target dropped
});

test("negative extreme coordinates clamp symmetrically", () => {
  const scene = sceneOf(encodeSceneLink({ az: -1e9, tx: -1e9, ty: -1e9, tz: -1e9 }));
  assert.equal(scene.pose.az, SCENE_POSE_RANGES.az[0]);
  assert.deepEqual(scene.pose.target, {
    x: SCENE_POSE_RANGES.target[0], y: SCENE_POSE_RANGES.target[0], z: SCENE_POSE_RANGES.target[0],
  });
});

test("seed is truncated to int32 (the setSandbox lane)", () => {
  assert.equal(sceneOf(encodeSceneLink({ seed: 1337.9 })).seed, 1337);
  assert.equal(sceneOf(encodeSceneLink({ seed: -0.4 })).seed, 0);
});

test("partial pose: missing components stay absent (renderer keeps live values)", () => {
  const scene = sceneOf(encodeSceneLink({ el: 0.9 }));
  assert.deepEqual(scene.pose, { el: 0.9 });
  // No pose fields at all → pose null (boot default).
  assert.equal(sceneOf(encodeSceneLink({ seed: 5 })).pose, null);
});

test("buildSceneLinkUrl: relative URL shape + coexistence with old routes", () => {
  const url = buildSceneLinkUrl({ seed: 1337, theme: "CYBER" }, "/");
  assert.ok(url.startsWith(`/?${SCENE_LINK_PARAM}=`));
  // The payload rides in its own param — old routes keep parsing untouched.
  const withOld = `${url}&renderer=2d&endless=1`;
  const q = new URLSearchParams(withOld.split("?")[1]);
  assert.equal(q.get("renderer"), "2d");
  assert.equal(q.get("endless"), "1");
  const scene = sceneOf(q.get(SCENE_LINK_PARAM));
  assert.equal(scene.seed, 1337);
  assert.equal(parseSceneLink(withOld.split("?")[1]).ok, true);
});

test("base64url round-trip is UTF-8 safe and padding-free", () => {
  const text = JSON.stringify({ v: 1, theme: "CYBER", note: "ünicode·漢字" });
  const enc = encodeBase64Url(text);
  assert.equal(enc.includes("+"), false);
  assert.equal(enc.includes("/"), false);
  assert.equal(enc.includes("="), false);
  assert.equal(decodeBase64Url(enc), text);
});