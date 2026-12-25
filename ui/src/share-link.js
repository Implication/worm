// Scene links (worm#149): a versioned, whitelisted URL payload that reopens
// ONE starting composition — seed, theme, weather and camera pose only.
// Pure + DOM-free + network-free: the boot path, the share buttons and the
// headless probes share this contract.
//
// A seed link is NOT a world backup: it restores the starting composition,
// the world keeps evolving after the reopen. Never encode credentials, feed,
// residents or ledger data in the URL — the builder whitelists its inputs and
// the parser drops anything outside the whitelist, so extra state can never
// ride along.

import { IMPORT_RANGES } from "./tuner-bookmarks.js";

/** Envelope version. Bump ONLY with a migration story; newer versions are rejected. @type {number} */
export const SCENE_LINK_VERSION = 1;
/** The single query parameter the payload rides in (old routes keep theirs). @type {string} */
export const SCENE_LINK_PARAM = "scene";
/** Whitelisted payload keys — anything else is ignored on parse, never emitted on build. @type {readonly string[]} */
export const SCENE_LINK_FIELDS = Object.freeze([
  "v", "seed", "theme", "weather", "az", "el", "dist", "tx", "ty", "tz",
]);

// Pose clamp ranges. el/dist reuse the tuner-bookmarks global bounds (the
// renderer clamps further to the LIVE world's orbit limit); az and the orbit
// target get generous world-scale bounds so a hand-edited link can still
// never carry absurd coordinates into the camera.
export const SCENE_POSE_RANGES = Object.freeze({
  az: Object.freeze([-1000, 1000]),
  target: Object.freeze([-1e5, 1e5]),
});

/** Stable parse error codes (headless assertions key off these). @type {Record<string, string>} */
export const SCENE_ERRORS = Object.freeze({
  BAD_PAYLOAD: "bad-payload",
  BAD_VERSION: "bad-version",
  UNSUPPORTED_VERSION: "unsupported-version",
});

// Theme/weather ids are registry-shaped tokens (CYBER, SOLAR_FLARE, SNOWSTORM).
const ID_RE = /^[A-Z][A-Z0-9_]{0,31}$/;

/**
 * @param {number} v
 * @param {readonly number[]} range
 * @returns {number}
 */
function clamp(v, range) {
  return Math.max(range[0], Math.min(range[1], v));
}

/**
 * @param {unknown} v
 * @returns {v is number}
 */
function isNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

/**
 * UTF-8-safe base64url (no padding). btoa/atob + TextEncoder/TextDecoder are
 * globals in both the browser and Node — no DOM dependency.
 * @param {string} text
 * @returns {string}
 */
export function encodeBase64Url(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * @param {string} s
 * @returns {string}
 */
export function decodeBase64Url(s) {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/**
 * @typedef {Object} ScenePose
 * @property {number} [az] azimuth (rad, clamped)
 * @property {number} [el] elevation (rad, clamped to the orbit band)
 * @property {number} [dist] orbit distance (world units, clamped)
 * @property {{x: number, y: number, z: number}} [target] orbit target (all-or-nothing)
 */
/**
 * @typedef {Object} SceneLink
 * @property {number} version envelope version (SCENE_LINK_VERSION)
 * @property {number|null} seed world seed (int32) or null when absent/invalid
 * @property {string|null} theme registry-shaped theme id or null
 * @property {string|null} weather registry-shaped weather id or null
 * @property {ScenePose|null} pose — null when the link carries no valid pose field
 */

/**
 * Build the scene payload for a live state snapshot. STRICT whitelist: only
 * the documented fields are read, invalid ones are dropped, and clamping
 * happens here so even a hand-built caller cannot emit an absurd payload.
 * @param {{seed?: unknown, theme?: unknown, weather?: unknown, az?: unknown, el?: unknown, dist?: unknown, tx?: unknown, ty?: unknown, tz?: unknown}} state
 * @returns {string} base64url payload
 */
export function encodeSceneLink(state) {
  const s = state || {};
  /** @type {Record<string, unknown>} */
  const payload = { v: SCENE_LINK_VERSION };
  if (isNum(+s.seed)) payload.seed = Math.trunc(+s.seed) | 0;
  if (typeof s.theme === "string" && ID_RE.test(s.theme)) payload.theme = s.theme;
  if (typeof s.weather === "string" && ID_RE.test(s.weather)) payload.weather = s.weather;
  if (isNum(+s.az)) payload.az = clamp(+s.az, SCENE_POSE_RANGES.az);
  if (isNum(+s.el)) payload.el = clamp(+s.el, IMPORT_RANGES.el);
  if (isNum(+s.dist)) payload.dist = clamp(+s.dist, IMPORT_RANGES.dist);
  const tx = isNum(+s.tx) ? clamp(+s.tx, SCENE_POSE_RANGES.target) : null;
  const ty = isNum(+s.ty) ? clamp(+s.ty, SCENE_POSE_RANGES.target) : null;
  const tz = isNum(+s.tz) ? clamp(+s.tz, SCENE_POSE_RANGES.target) : null;
  if (tx !== null && ty !== null && tz !== null) {
    payload.tx = tx; payload.ty = ty; payload.tz = tz;
  }
  return encodeBase64Url(JSON.stringify(payload));
}

/**
 * Build a shareable relative URL for a state snapshot (`/?scene=<payload>`).
 * @param {Parameters<typeof encodeSceneLink>[0]} state
 * @param {string} [basePath] path the link reopens ("/" by default)
 * @returns {string}
 */
export function buildSceneLinkUrl(state, basePath = "/") {
  const path = typeof basePath === "string" && basePath.startsWith("/") ? basePath : "/";
  return `${path}?${SCENE_LINK_PARAM}=${encodeSceneLink(state)}`;
}

/**
 * @param {string} code
 * @param {string} message
 * @returns {{ok: false, error: {code: string, message: string}}}
 */
function fail(code, message) {
  return { ok: false, error: { code, message } };
}

/**
 * Strict parse of a `?scene=` payload. ABSENT is not an error (the normal
 * page): returns null so boot rides the old routes untouched. Present-but-
 * invalid returns a stable error code; unknown keys are ignored, invalid
 * fields are dropped and pose values are clamped — a malformed link degrades
 * to the fields that survived, never to a broken boot.
 * @param {string} [search] location.search (defaults to the live location)
 * @returns {null | {ok: true, scene: SceneLink} | {ok: false, error: {code: string, message: string}}}
 */
export function parseSceneLink(search) {
  const qs = typeof search === "string"
    ? search
    : (typeof location !== "undefined" ? location.search : "");
  const raw = new URLSearchParams(qs).get(SCENE_LINK_PARAM);
  if (raw === null || raw === "") return null; // absent — normal boot

  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(decodeBase64Url(raw));
  } catch {
    return fail(SCENE_ERRORS.BAD_PAYLOAD, "scene payload is not decodable JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail(SCENE_ERRORS.BAD_PAYLOAD, "scene payload must be a JSON object");
  }
  const o = /** @type {Record<string, unknown>} */ (parsed);

  // --- version gate (future versions are a hard reject, never a guess) ---
  if (typeof o.v !== "number" || !Number.isInteger(o.v) || o.v < 1) {
    return fail(SCENE_ERRORS.BAD_VERSION, "scene.v must be a positive integer");
  }
  if (o.v > SCENE_LINK_VERSION) {
    return fail(SCENE_ERRORS.UNSUPPORTED_VERSION,
      `scene version ${o.v} is newer than supported ${SCENE_LINK_VERSION} — update the client`);
  }

  // --- whitelisted fields: invalid ones drop, pose values clamp ---
  const seed = isNum(+o.seed) ? (Math.trunc(+o.seed) | 0) : null;
  const theme = typeof o.theme === "string" && ID_RE.test(o.theme) ? o.theme : null;
  const weather = typeof o.weather === "string" && ID_RE.test(o.weather) ? o.weather : null;

  /** @type {ScenePose} */
  const pose = {};
  let hasPose = false;
  if (isNum(+o.az)) { pose.az = clamp(+o.az, SCENE_POSE_RANGES.az); hasPose = true; }
  if (isNum(+o.el)) { pose.el = clamp(+o.el, IMPORT_RANGES.el); hasPose = true; }
  if (isNum(+o.dist)) { pose.dist = clamp(+o.dist, IMPORT_RANGES.dist); hasPose = true; }
  // Target is all-or-nothing: the renderer only accepts a complete triple.
  const tx = isNum(+o.tx) ? clamp(+o.tx, SCENE_POSE_RANGES.target) : null;
  const ty = isNum(+o.ty) ? clamp(+o.ty, SCENE_POSE_RANGES.target) : null;
  const tz = isNum(+o.tz) ? clamp(+o.tz, SCENE_POSE_RANGES.target) : null;
  if (tx !== null && ty !== null && tz !== null) {
    pose.target = { x: tx, y: ty, z: tz };
    hasPose = true;
  }

  return {
    ok: true,
    scene: Object.freeze({
      version: o.v,
      seed,
      theme,
      weather,
      pose: hasPose ? Object.freeze(pose) : null,
    }),
  };
}