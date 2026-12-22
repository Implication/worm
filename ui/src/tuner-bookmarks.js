// Camera bookmarks for the dev tuner (worm#148): versioned, local-only
// composition envelopes plus strict import validation. Pure + DOM-free +
// network-free — the tuner GUI and the headless probes share this contract.
//
// A bookmark freezes ONE composition: camera pose, capture aspect, world
// context (theme/weather/seed) and presentation overrides. It records the
// world's pause state but never changes it — a frozen camera is not a
// paused world.

/** Envelope version. Bump ONLY with a migration story; newer versions are rejected. @type {number} */
export const BOOKMARK_VERSION = 1;
/** Discriminator stored alongside the list (read-back hygiene). @type {string} */
export const BOOKMARK_KIND = "worm.tuner.bookmarks";
/** Local list cap — oldest entries are evicted. @type {number} */
export const BOOKMARK_MAX = 8;

// Import ranges: the tuner GUI controller ranges + the renderer clamps
// (CAM_EL_MIN/MAX, dist 9..cameraDistanceLimit max). Import validates
// FORMAT + global bounds; the renderer clamps to the live world's limit.
export const IMPORT_RANGES = Object.freeze({
  el: Object.freeze([0.32, 1.25]),
  dist: Object.freeze([9, 160]),
  tune: Object.freeze({
    fogDensity: Object.freeze([0, 0.06]),
    ambI: Object.freeze([0, 3]),
    sunI: Object.freeze([0, 4]),
    fillI: Object.freeze([0, 3]),
    particleMul: Object.freeze([0, 3]),
    windSpeed: Object.freeze([0, 6]),
    snowCover: Object.freeze([0, 1]),
    trailGain: Object.freeze([0, 1]),
    resGain: Object.freeze([0, 2]),
    moodFloor: Object.freeze([0, 1]),
  }),
  fx: Object.freeze({
    bloomStrength: Object.freeze([0, 2.5]),
    bloomThreshold: Object.freeze([0, 1.5]),
    bloomRadius: Object.freeze([0, 1]),
    brightness: Object.freeze([-0.2, 0.2]),
    contrast: Object.freeze([0.5, 1.5]),
    saturation: Object.freeze([0, 2]),
    grain: Object.freeze([0, 0.2]),
    scanline: Object.freeze([0, 0.15]),
    vignette: Object.freeze([0, 0.6]),
    chromaticAberration: Object.freeze([0, 0.008]),
  }),
});

/** Whitelisted top-level tune override keys (anything else is malformed). */
export const TUNE_KEYS = Object.freeze([
  "fogColor", "fogDensity", "decorFog",
  "ambColor", "ambI", "sunColor", "sunI", "fillColor", "fillI",
  "particleMul", "windSpeed", "snowCover",
  "trailGain", "resGain", "moodFloor", "cues",
  "fx",
]);
/** Numeric tune keys validated against IMPORT_RANGES.tune. */
const TUNE_NUMBER_KEYS = Object.keys(IMPORT_RANGES.tune);
/** Hex-color tune keys. */
const TUNE_COLOR_KEYS = Object.freeze(["fogColor", "ambColor", "sunColor", "fillColor"]);
/** Boolean tune keys. */
const TUNE_BOOL_KEYS = Object.freeze(["decorFog", "cues"]);
/** Post-fx param keys (validated against IMPORT_RANGES.fx). */
const FX_COLOR_KEYS = Object.freeze(["tint"]);

/** Stable import error codes (headless assertions key off these). */
export const BM_ERRORS = Object.freeze({
  NOT_JSON: "not-json",
  NOT_OBJECT: "not-object",
  BAD_VERSION: "bad-version",
  UNSUPPORTED_VERSION: "unsupported-version",
  BAD_NAME: "bad-name",
  BAD_POSE: "bad-pose",
  BAD_ASPECT: "bad-aspect",
  BAD_WORLD: "bad-world",
  BAD_PRESENTATION: "bad-presentation",
  BAD_TUNE: "bad-tune",
  BAD_SUBJECT: "bad-subject",
});

const HEX = /^#[0-9a-fA-F]{6}$/;

/**
 * @typedef {Object} BookmarkPose
 * @property {number} az azimuth (rad)
 * @property {number} el elevation (rad, within the orbit band)
 * @property {number} dist orbit distance (world units)
 * @property {{x: number, y: number, z: number}} target orbit target (world space)
 */
/**
 * The anchor a composition was framed around. Nullable — a bookmark with no
 * subject is always valid; a subject whose id is gone from the live world is
 * reported (missingSubject), never fatal.
 * @typedef {Object} BookmarkSubject
 * @property {string} kind anchor class (e.g. "signature")
 * @property {string} id stable anchor identity
 * @property {number} x
 * @property {number} y
 * @property {number} z
 */
/**
 * @typedef {Object} TunerBookmark
 * @property {number} version envelope version (BOOKMARK_VERSION)
 * @property {string} id local identity
 * @property {string} name author label (short; no personal data)
 * @property {BookmarkPose} pose
 * @property {number} aspect capture canvas aspect (width/height)
 * @property {number} aspectWidth
 * @property {number} aspectHeight
 * @property {string} theme
 * @property {string} weather
 * @property {boolean} sandbox
 * @property {number} seed world seed at capture (reproducibility; not personal data)
 * @property {boolean} worldPaused pause state at capture — recorded, never imposed
 * @property {{clouds: boolean|null, cutaway: boolean|null}} presentation
 * @property {Object|null} tune live look overrides (validated on import)
 * @property {BookmarkSubject|null} subject
 */

/**
 * @param {string} code
 * @param {string} message
 * @returns {{ok: false, error: {code: string, message: string}}}
 */
function fail(code, message) {
  return { ok: false, error: { code, message } };
}

/**
 * @param {unknown} v
 * @returns {v is number}
 */
function isNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

/**
 * @param {unknown} v
 * @param {number} max
 * @returns {v is string}
 */
function isShortStr(v, max) {
  return typeof v === "string" && v.length > 0 && v.length <= max;
}

let idCounter = 0;
function makeId() {
  idCounter += 1;
  return `bm-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}

function boolOrNull(v) {
  return v === true || v === false ? v : null;
}

/**
 * Normalize an optional subject reference. Returns null for absent/empty
 * subjects; a partially-shaped subject is rejected (never half-imported).
 * @param {unknown} s
 * @returns {{ok: true, subject: BookmarkSubject | null} | {ok: false, error: {code: string, message: string}}}
 */
function normalizeSubject(s) {
  if (s === null || s === undefined) return { ok: true, subject: null };
  if (typeof s !== "object" || Array.isArray(s)) {
    return { ok: false, error: { code: BM_ERRORS.BAD_SUBJECT, message: "subject must be an object or null" } };
  }
  const o = /** @type {Record<string, unknown>} */ (s);
  if (!isShortStr(o.kind, 24)) {
    return { ok: false, error: { code: BM_ERRORS.BAD_SUBJECT, message: "subject.kind must be a 1-24 char string" } };
  }
  if (!isShortStr(o.id, 64)) {
    return { ok: false, error: { code: BM_ERRORS.BAD_SUBJECT, message: "subject.id must be a 1-64 char string" } };
  }
  if (!isNum(o.x) || !isNum(o.y) || !isNum(o.z)) {
    return { ok: false, error: { code: BM_ERRORS.BAD_SUBJECT, message: "subject.x/y/z must be finite numbers" } };
  }
  return { ok: true, subject: { kind: o.kind, id: o.id, x: o.x, y: o.y, z: o.z } };
}

/**
 * Assemble a frozen bookmark from a live snapshot (renderer-side capture).
 * Pure: no DOM, no storage. Unknown input falls back to safe defaults so a
 * broken probe can never emit a malformed envelope.
 * @param {Object} input
 * @returns {TunerBookmark}
 */
export function captureBookmark(input) {
  const i = input || {};
  const pose = i.pose || {};
  const pres = i.presentation || {};
  const subj = normalizeSubject(i.subject);
  /** @type {TunerBookmark} */
  const bm = {
    version: BOOKMARK_VERSION,
    id: typeof i.id === "string" && i.id ? i.id : makeId(),
    name: isShortStr(i.name, 48) ? i.name.trim() : "bookmark",
    pose: {
      az: isNum(pose.az) ? pose.az : 0,
      el: isNum(pose.el) ? pose.el : 0.7,
      dist: isNum(pose.dist) ? pose.dist : 23,
      target: {
        x: isNum(pose.target && pose.target.x) ? pose.target.x : 0,
        y: isNum(pose.target && pose.target.y) ? pose.target.y : 0.4,
        z: isNum(pose.target && pose.target.z) ? pose.target.z : 0,
      },
    },
    aspect: isNum(i.aspect) && i.aspect > 0 ? i.aspect : 1,
    aspectWidth: isNum(i.aspectWidth) && i.aspectWidth > 0 ? i.aspectWidth : 1,
    aspectHeight: isNum(i.aspectHeight) && i.aspectHeight > 0 ? i.aspectHeight : 1,
    theme: isShortStr(i.theme, 32) ? i.theme : "CYBER",
    weather: isShortStr(i.weather, 32) ? i.weather : "CLEAR",
    sandbox: i.sandbox === true,
    seed: isNum(i.seed) ? i.seed : 0,
    worldPaused: i.worldPaused === true,
    presentation: {
      clouds: boolOrNull(pres.clouds),
      cutaway: boolOrNull(pres.cutaway),
    },
    tune: i.tune && typeof i.tune === "object" && !Array.isArray(i.tune) ? { ...i.tune } : null,
    // A malformed subject degrades to null at capture (the renderer only
    // passes well-formed anchors); parseBookmark stays the strict gate.
    subject: subj.ok === true ? subj.subject : null,
  };
  return Object.freeze(bm);
}

/**
 * Serialize one bookmark to the versioned JSON an agent receives. The shape
 * is exactly the whitelisted fields — no tokens, URLs, history or personal
 * data can ride along (capture builds the object; import re-validates it).
 * @param {TunerBookmark} bm
 * @returns {string}
 */
export function serializeBookmark(bm) {
  return JSON.stringify(bm, null, 2);
}

/**
 * Strict import parser. Rejects malformed JSON, bad shapes, out-of-range
 * numbers and FUTURE versions; a missing/null subject is valid.
 * @param {string} text
 * @returns {{ok: true, bookmark: TunerBookmark} | {ok: false, error: {code: string, message: string}}}
 */
export function parseBookmark(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail(BM_ERRORS.NOT_JSON, "input is not valid JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return fail(BM_ERRORS.NOT_OBJECT, "bookmark must be a JSON object");
  }
  const o = /** @type {Record<string, unknown>} */ (raw);

  // --- version gate (future versions are a hard reject, never a guess) ---
  if (typeof o.version !== "number" || !Number.isInteger(o.version) || o.version < 1) {
    return fail(BM_ERRORS.BAD_VERSION, "bookmark.version must be a positive integer");
  }
  if (o.version > BOOKMARK_VERSION) {
    return fail(BM_ERRORS.UNSUPPORTED_VERSION,
      `bookmark version ${o.version} is newer than supported ${BOOKMARK_VERSION} — update the tuner`);
  }

  if (!isShortStr(o.name, 48)) return fail(BM_ERRORS.BAD_NAME, "name must be a 1-48 char string");
  if (!isShortStr(o.id, 64)) return fail(BM_ERRORS.BAD_NAME, "id must be a 1-64 char string");

  // --- pose: finite + global ranges ---
  const p = o.pose;
  if (!p || typeof p !== "object" || Array.isArray(p)) {
    return fail(BM_ERRORS.BAD_POSE, "pose must be an object");
  }
  const pose = /** @type {Record<string, unknown>} */ (p);
  if (!isNum(pose.az)) return fail(BM_ERRORS.BAD_POSE, "pose.az must be a finite number");
  if (!isNum(pose.el)) return fail(BM_ERRORS.BAD_POSE, "pose.el must be a finite number");
  if (!isNum(pose.dist)) return fail(BM_ERRORS.BAD_POSE, "pose.dist must be a finite number");
  const [elMin, elMax] = IMPORT_RANGES.el;
  if (pose.el < elMin || pose.el > elMax) {
    return fail(BM_ERRORS.BAD_POSE, `pose.el ${pose.el} outside [${elMin}, ${elMax}]`);
  }
  const [distMin, distMax] = IMPORT_RANGES.dist;
  if (pose.dist < distMin || pose.dist > distMax) {
    return fail(BM_ERRORS.BAD_POSE, `pose.dist ${pose.dist} outside [${distMin}, ${distMax}]`);
  }
  const t = pose.target;
  if (!t || typeof t !== "object" || Array.isArray(t)) {
    return fail(BM_ERRORS.BAD_POSE, "pose.target must be an object");
  }
  const target = /** @type {Record<string, unknown>} */ (t);
  if (!isNum(target.x) || !isNum(target.y) || !isNum(target.z)) {
    return fail(BM_ERRORS.BAD_POSE, "pose.target.x/y/z must be finite numbers");
  }

  // --- aspect: positive finite (informational for reproducible framing) ---
  if (!isNum(o.aspect) || o.aspect <= 0) return fail(BM_ERRORS.BAD_ASPECT, "aspect must be a positive finite number");
  if (!isNum(o.aspectWidth) || o.aspectWidth <= 0) return fail(BM_ERRORS.BAD_ASPECT, "aspectWidth must be a positive finite number");
  if (!isNum(o.aspectHeight) || o.aspectHeight <= 0) return fail(BM_ERRORS.BAD_ASPECT, "aspectHeight must be a positive finite number");

  // --- world context ---
  if (!isShortStr(o.theme, 32)) return fail(BM_ERRORS.BAD_WORLD, "theme must be a 1-32 char string");
  if (!isShortStr(o.weather, 32)) return fail(BM_ERRORS.BAD_WORLD, "weather must be a 1-32 char string");
  if (typeof o.sandbox !== "boolean") return fail(BM_ERRORS.BAD_WORLD, "sandbox must be a boolean");
  if (!isNum(o.seed)) return fail(BM_ERRORS.BAD_WORLD, "seed must be a finite number");
  if (typeof o.worldPaused !== "boolean") return fail(BM_ERRORS.BAD_WORLD, "worldPaused must be a boolean");

  // --- presentation flags (null = leave untouched on apply) ---
  const pres = o.presentation;
  if (!pres || typeof pres !== "object" || Array.isArray(pres)) {
    return fail(BM_ERRORS.BAD_PRESENTATION, "presentation must be an object");
  }
  const presO = /** @type {Record<string, unknown>} */ (pres);
  for (const k of ["clouds", "cutaway"]) {
    if (presO[k] !== null && presO[k] !== undefined && typeof presO[k] !== "boolean") {
      return fail(BM_ERRORS.BAD_PRESENTATION, `presentation.${k} must be a boolean or null`);
    }
  }

  // --- look overrides: whitelist + ranges (no unknown keys ride along) ---
  /** @type {Record<string, any> | null} */
  let tune = null;
  if (o.tune !== null && o.tune !== undefined) {
    if (typeof o.tune !== "object" || Array.isArray(o.tune)) {
      return fail(BM_ERRORS.BAD_TUNE, "tune must be an object or null");
    }
    const tuneO = /** @type {Record<string, unknown>} */ (o.tune);
    tune = {};
    for (const key of Object.keys(tuneO)) {
      if (!TUNE_KEYS.includes(key)) {
        return fail(BM_ERRORS.BAD_TUNE, `unknown tune key "${key}"`);
      }
      const v = tuneO[key];
      if (key === "fx") {
        if (!v || typeof v !== "object" || Array.isArray(v)) {
          return fail(BM_ERRORS.BAD_TUNE, "tune.fx must be an object");
        }
        const fxO = /** @type {Record<string, unknown>} */ (v);
        /** @type {Record<string, unknown>} */ const fxOut = {};
        for (const fk of Object.keys(fxO)) {
          const fv = fxO[fk];
          if (FX_COLOR_KEYS.includes(fk)) {
            if (typeof fv !== "string" || !HEX.test(fv)) {
              return fail(BM_ERRORS.BAD_TUNE, `tune.fx.${fk} must be a #rrggbb hex string`);
            }
            fxOut[fk] = fv;
            continue;
          }
          const range = IMPORT_RANGES.fx[fk];
          if (!range) return fail(BM_ERRORS.BAD_TUNE, `unknown tune.fx key "${fk}"`);
          if (!isNum(fv) || fv < range[0] || fv > range[1]) {
            return fail(BM_ERRORS.BAD_TUNE, `tune.fx.${fk} ${fv} outside [${range[0]}, ${range[1]}]`);
          }
          fxOut[fk] = fv;
        }
        tune.fx = fxOut;
        continue;
      }
      if (TUNE_COLOR_KEYS.includes(key)) {
        if (typeof v !== "string" || !HEX.test(v)) {
          return fail(BM_ERRORS.BAD_TUNE, `tune.${key} must be a #rrggbb hex string`);
        }
        tune[key] = v;
        continue;
      }
      if (TUNE_BOOL_KEYS.includes(key)) {
        if (typeof v !== "boolean") return fail(BM_ERRORS.BAD_TUNE, `tune.${key} must be a boolean`);
        tune[key] = v;
        continue;
      }
      const range = IMPORT_RANGES.tune[key];
      if (!range) return fail(BM_ERRORS.BAD_TUNE, `tune.${key} has no import range`);
      if (!isNum(v) || v < range[0] || v > range[1]) {
        return fail(BM_ERRORS.BAD_TUNE, `tune.${key} ${v} outside [${range[0]}, ${range[1]}]`);
      }
      tune[key] = v;
    }
  }

  // --- subject: absent is valid; half-shaped is rejected ---
  const subj = normalizeSubject(o.subject);
  if (subj.ok === false) return fail(BM_ERRORS.BAD_SUBJECT, subj.error.message);

  /** @type {TunerBookmark} */
  const bm = {
    version: o.version,
    id: o.id,
    name: o.name,
    pose: {
      az: pose.az, el: pose.el, dist: pose.dist,
      target: { x: target.x, y: target.y, z: target.z },
    },
    aspect: o.aspect,
    aspectWidth: o.aspectWidth,
    aspectHeight: o.aspectHeight,
    theme: o.theme,
    weather: o.weather,
    sandbox: o.sandbox,
    seed: o.seed,
    worldPaused: o.worldPaused,
    presentation: {
      clouds: presO.clouds == null ? null : /** @type {boolean} */ (presO.clouds),
      cutaway: presO.cutaway == null ? null : /** @type {boolean} */ (presO.cutaway),
    },
    tune,
    subject: subj.subject,
  };
  return { ok: true, bookmark: Object.freeze(bm) };
}

/**
 * True when a bookmark's subject resolves in the live anchor pool. A
 * bookmark with NO subject is trivially present (nothing to resolve); the
 * caller turns a false result into the missingSubject report.
 * @param {BookmarkSubject | null} subject
 * @param {Array<{id?: string}> | null | undefined} anchors
 * @returns {boolean}
 */
export function subjectPresent(subject, anchors) {
  if (!subject) return true;
  const list = Array.isArray(anchors) ? anchors : [];
  return list.some((a) => a && a.id === subject.id);
}

/**
 * Bounded local bookmark store. Persists through an injected storage-like
 * (localStorage in the browser); when storage is missing or throws (private
 * mode, quota) it degrades to an in-memory list instead of breaking the
 * tuner. Every persisted entry is re-validated on read and on save.
 * @param {{getItem?: (k: string) => string | null, setItem?: (k: string, v: string) => void} | null | undefined} storage
 * @param {{max?: number, key?: string}} [opts]
 */
export function createBookmarkStore(storage, opts) {
  const o = opts || {};
  const max = Number.isInteger(o.max) && o.max > 0 ? o.max : BOOKMARK_MAX;
  // Default storage slot: the list kind + version tag (read-back hygiene).
  const key = typeof o.key === "string" && o.key ? o.key : BOOKMARK_KIND + ".v1";
  /** @type {TunerBookmark[] | null} */
  let memory = null;
  let usable = false;
  try {
    if (storage && typeof storage.getItem === "function" && typeof storage.setItem === "function") {
      storage.getItem(key); // probe: may throw (sandboxed storage)
      usable = true;
    }
  } catch {
    usable = false;
  }

  /** @returns {TunerBookmark[]} */
  function read() {
    if (!usable) return memory ? memory.slice() : [];
    try {
      const raw = storage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.version !== BOOKMARK_VERSION || !Array.isArray(parsed.bookmarks)) return [];
      const out = [];
      for (const b of parsed.bookmarks) {
        const res = parseBookmark(JSON.stringify(b));
        if (res.ok === true) out.push(res.bookmark);
      }
      return out;
    } catch {
      return [];
    }
  }

  /** @param {TunerBookmark[]} list */
  function write(list) {
    const bounded = list.slice(0, max);
    if (!usable) {
      memory = bounded;
      return;
    }
    try {
      storage.setItem(key, JSON.stringify({ version: BOOKMARK_VERSION, kind: BOOKMARK_KIND, bookmarks: bounded }));
    } catch {
      // quota / sandbox: degrade to memory rather than lose the session's work
      usable = false;
      memory = bounded;
    }
  }

  return {
    /** False when storage was unusable (in-memory fallback active). */
    get available() { return usable; },
    /** Newest first. */
    list() { return read(); },
    /**
     * Validate + persist one bookmark (newest first; duplicates by id are
     * replaced; the list is capped at `max`).
     * @param {TunerBookmark} bm
     * @returns {{ok: true, bookmark: TunerBookmark} | {ok: false, error: {code: string, message: string}}}
     */
    save(bm) {
      const res = parseBookmark(JSON.stringify(bm));
      if (res.ok === false) return res;
      const list = read().filter((b) => b.id !== res.bookmark.id);
      list.unshift(res.bookmark);
      write(list);
      return { ok: true, bookmark: res.bookmark };
    },
    /** @param {string} id */
    remove(id) {
      write(read().filter((b) => b.id !== id));
      return read().length;
    },
    clear() { write([]); },
  };
}