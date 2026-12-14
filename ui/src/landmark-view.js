// Landmark view bridge (worm#175, epic H leaf 3): the client half of the
// server-owned bounded landmark project. The server (src/landmark.rs +
// world_sim.rs::landmark_wire) runs ONE durable construction project per
// (theme, seed) and serves it as the bounded `living.landmark` snapshot
// block; this module is the read-only client consumption layer:
//
//   * an EXPLICIT supported-theme list (the issue contract: CYBER, GARDEN,
//     VOLCANO — the three art-standard worlds). A theme outside the list is
//     never polled for landmarks; a supported theme whose server-side
//     profile is not yet activated simply receives `landmark: null` and
//     produces no live project (nothing is fabricated client-side);
//   * validation of the wire block (version, world key/site, ranges and
//     vocabulary) into a fresh plain pose;
//   * a deep-frozen read-only copy for rigs and the debug probes;
//   * a PURE pose sampler: the initial hydration snaps to the current
//     state, later confirmed poses ease in over a bounded window, exactly
//     one install per new site id, no replay backlog, no extrapolated
//     completion.
//
// Scenery only: nothing here feeds worm sensors, collision, path, scoring,
// hazard, terrain or progress in either direction. The world owns progress;
// the renderer only shows it.
//
// Wire parity anchors (keep in lockstep with the Rust side):
//   * LANDMARK_WIRE_VERSION  == landmark::LANDMARK_VERSION (src/landmark.rs)
//   * landmarkSiteId()       == landmark::site_id ("<theme lc>:<seed>")
//   * PHASES / FRONT_WEATHERS / CHANGE_KINDS / PREP_KINDS == the serde
//     UPPERCASE enums.
//   * OUTCOME_ACTIONS        == landmark::OutcomeAction (SCREAMING_SNAKE_CASE,
//     worm#176); LANDMARK_OUTCOME_RING_MAX == landmark::OUTCOME_RING. The
//     ring is optional + additive (absent on pre-#176 blocks ⇒ normalized
//     to []) and is provenance only: it never enters the ease and never
//     gates progress.
//   * worm#177 (consumed by worm#181): `repair.bay`, `prep`, `last_scar.bay`
//     /`last_scar.seam`, `affected`, `bays` and `renewed_module` are the
//     additive weather→work-bay fields already on the v2 wire; they are
//     optional here (absent ⇒ normalized to null/[]/"" exactly like the
//     Rust #[serde(default)]s) so pre-#177 fixtures keep validating.
//   * worm#187 (K2, consumed by K3/worm#189): `last_shelf` is the one
//     previous cooled shelf retained on a VOLCANO cycle wrap — optional +
//     additive (absent/null ⇒ normalized to null exactly like the Rust
//     #[serde(default)]; pre-#187 blocks and CYBER/GARDEN never set it),
//     LANDMARK_WIRE_VERSION stays 2. Read together with `renewed_module`
//     (the current channel) it reconstructs the island's land story from
//     the snapshot alone.

/**
 * Wire version of the `living.landmark` block (parity: landmark::LANDMARK_VERSION).
 * worm#179: #177 (worm#177, da3de81) bumped the Rust constant to 2 for the
 * weather-bay fields; this client gate was still pinned at 1, so every live
 * CYBER block was rejected and the landmark lane could never hydrate. Restored
 * to the declared parity invariant (== landmark::LANDMARK_VERSION).
 */
export const LANDMARK_WIRE_VERSION = 2;

/**
 * The explicit supported-theme list (issue contract): the three art-standard
 * worlds. Later epic-H profiles slot into the SERVER seam
 * (landmark::landmark_profile_for) — this client list only decides which
 * themes are worth polling the landmark lane for; a supported theme with no
 * activated server profile hydrates nothing (null block ⇒ no live project).
 */
export const LANDMARK_THEMES = Object.freeze(["CYBER", "GARDEN", "VOLCANO"]);

/** Default ease window between two confirmed poses (ms). Bounded + small. */
export const LANDMARK_POSE_EASE_MS = 1200;

/** serde UPPERCASE enum: landmark::Phase. */
const PHASES = Object.freeze(new Set(["WORKING", "REPAIRING", "HOLDING"]));
/** serde UPPERCASE enum: landmark::FrontWeather (9/9 mirror of FRONT_WEATHER). */
const FRONT_WEATHERS = Object.freeze(new Set([
  "RAIN", "SNOW", "SNOWSTORM", "STORM", "HURRICANE", "PETALS", "ASHFALL", "WETFOG", "LAVARAIN",
]));
/** serde UPPERCASE enum: landmark::ChangeKind. */
const CHANGE_KINDS = Object.freeze(new Set(["STAGE", "REPAIR", "RENEWAL"]));
/**
 * serde UPPERCASE enum: landmark::PrepKind (worm#177; worm#184 adds LOAD) —
 * the bounded prep step a front queues before stage work resumes.
 * Wire-stable UPPERCASE.
 */
const PREP_KINDS = Object.freeze(new Set(["THAW", "CLEAN", "LOAD"]));
/**
 * serde SCREAMING_SNAKE_CASE enum: landmark::OutcomeAction (worm#176) — the
 * theme-facing action keys carried by the bounded recent-outcomes ring.
 * Exported for the worm#178 feed lane (server-world.js), which maps action
 * keys to display verbs without duplicating the vocabulary.
 */
export const OUTCOME_ACTIONS = Object.freeze(new Set([
  "SECURED_HOLD", "COMPLETED_REPAIR", "STAGE_COMPLETE",
  "RENEWED_SITE", "DIVERTED_SHIPMENT", "ODD_DETAIL",
]));
/** landmark::OUTCOME_RING — the server bounds the ring; the client pins the bound. */
const LANDMARK_OUTCOME_RING_MAX = 4;

/**
 * @typedef {"WORKING"|"REPAIRING"|"HOLDING"} LandmarkPhase
 * @typedef {Object} LandmarkOutcome
 * @property {string} id "out:<cycle>:<revision>" — stable per transition
 * @property {string} action theme-facing action key (OutcomeAction)
 * @property {string} detail site-local harmless detail (may be empty)
 * @property {number} resident_id server cast identity (u8)
 * @property {string} resident_name server cast name
 * @property {string} archetype server cast archetype (HERO|VILLAIN|KEEPER|ANOMALY today; a plain String server-side, so type-checked only)
 * @property {string} change_id the transition's stable chg id
 * @property {number} cycle
 * @property {number} revision
 * @property {number} at_ms processed-elapsed stamp at record time
 * @property {number} delay_ms capped delay imposed (nonzero only for DIVERTED_SHIPMENT)
 * @typedef {Object} LandmarkPose
 * @property {number} version wire version (== LANDMARK_WIRE_VERSION)
 * @property {string} profile profile name (== theme)
 * @property {string} site_id stable "<theme lc>:<seed>" project key
 * @property {LandmarkPhase} phase
 * @property {number} cycle 1-based cycle counter
 * @property {{index: number, name: string, work: number, target: number}} stage
 * @property {number} pieces durable pieces installed (monotonic)
 * @property {number} revision major-change counter (monotonic)
 * @property {{elapsed_ms: number, duration_ms: number}} hold
 * @property {{work: number, target: number, weather: string, bay: string}|null} repair worm#177: `bay` is the named affected bay the repair works in ("" on a pre-#177 blob — additive serde-default parity)
 * @property {{weather: string, kind: string, ms_done: number, target_ms: number}|null} prep worm#177: bounded prep step in flight (THAW for the CYBER SNOW family, LOAD for GARDEN's snow load (worm#184), CLEAN for ASHFALL/LAVARAIN); null when none
 * @property {{id: string, weather: string, cycle: number, revision: number, bay: string, seam: string}|null} last_scar worm#177: `bay`/`seam` name the affected bay + the deterministic repair seam the durable brace sits on ("" on a pre-#177 blob)
 * @property {{id: string, kind: string, cycle: number, revision: number}|null} last_change
 * @property {{bay: string, reason: string|null, phase: string, seam: string|null}} affected worm#177: consolidated current-impact view — the affected bay, the weather driving it (null when no front is charged to the site), the phase and the durable repair seam
 * @property {string[]} bays worm#177: the site's fixed named-bay vocabulary (parity: cyber_profile().bays)
 * @property {string} renewed_module worm#177: the module renewed this cycle ("" when none) — provenance for the art leaves
 * @property {boolean} dedication_marked worm#184 (J3): the durable festival mark on a ready GARDEN lantern dedication (PETALS observed while the dedication was under work); false on CYBER and on pre-#184 blocks (additive)
 * @property {{id: string, channel: string, cycle: number, revision: number}|null} last_shelf worm#187 (K2): the one previous cooled shelf retained on a VOLCANO cycle wrap — the ending cycle's channel (tongue), now basalt; null on CYBER/GARDEN, before the first wrap and on pre-#187 blocks (additive). With `renewed_module` (the current channel) it reconstructs the island's land story from the snapshot alone (K3/worm#189)
 * @property {LandmarkOutcome[]} recent_outcomes bounded outcome ring (oldest first; normalized to [] when the wire omits it — pre-#176 blocks)
 * @property {number} crew_beat derived visual beat (never gates work)
 */

/** Nonnegative integer check for wire counters (JSON numbers). */
function isUint(n) {
  return Number.isInteger(n) && n >= 0;
}

/**
 * Is this theme on the explicit landmark supported list?
 * @param {any} theme
 * @returns {boolean}
 */
export function landmarkSupported(theme) {
  return typeof theme === "string" && LANDMARK_THEMES.includes(/** @type {any} */ (theme));
}

/**
 * Stable site identity — JS parity with landmark::site_id:
 * "<theme lowercase>:<seed>".
 * @param {string} theme
 * @param {number} seed
 * @returns {string}
 */
export function landmarkSiteId(theme, seed) {
  const s = Math.floor(+seed);
  return `${String(theme).toLowerCase()}:${Number.isFinite(s) ? s : 0}`;
}

/**
 * Validate a `living.landmark` wire block for a (theme, seed) world and
 * normalize it into a fresh plain pose. Checks the wire version, the world
 * key (profile == theme, site_id == landmarkSiteId), every counter's range
 * and the serde vocabularies. Returns null on ANY failure — the caller
 * fail-opens (keeps the last safe same-world pose, never fabricates).
 *
 * @param {any} block raw `living.landmark` JSON (may be null)
 * @param {string} theme active world theme
 * @param {number} seed active world seed
 * @returns {LandmarkPose|null}
 */
export function validateLandmarkBlock(block, theme, seed) {
  if (!block || typeof block !== "object" || Array.isArray(block)) return null;
  if (typeof theme !== "string" || !theme) return null;
  const s = Math.floor(+seed);
  if (!Number.isFinite(s)) return null;
  if (block.version !== LANDMARK_WIRE_VERSION) return null;
  if (block.profile !== theme) return null;
  if (block.site_id !== landmarkSiteId(theme, s)) return null;
  if (!PHASES.has(/** @type {any} */ (block.phase))) return null;
  if (!isUint(block.cycle) || block.cycle < 1) return null;
  const st = block.stage;
  if (!st || typeof st !== "object" || Array.isArray(st)) return null;
  if (!isUint(st.index) || typeof st.name !== "string" || !st.name) return null;
  if (!isUint(st.work) || !isUint(st.target) || st.work > st.target) return null;
  if (!isUint(block.pieces) || !isUint(block.revision)) return null;
  const hold = block.hold;
  if (!hold || typeof hold !== "object" || Array.isArray(hold)) return null;
  if (!isUint(hold.elapsed_ms) || !isUint(hold.duration_ms) || hold.elapsed_ms > hold.duration_ms) return null;
  /** @type {{work: number, target: number, weather: string, bay: string}|null} */
  let repair = null;
  if (block.repair != null) {
    const r = block.repair;
    if (!r || typeof r !== "object" || Array.isArray(r)) return null;
    if (!isUint(r.work) || !isUint(r.target) || r.work > r.target) return null;
    if (!FRONT_WEATHERS.has(/** @type {any} */ (r.weather))) return null;
    // worm#177: the named affected bay (additive serde-default parity —
    // a missing bay normalizes to "" exactly like the Rust #[serde(default)]).
    if (r.bay != null && typeof r.bay !== "string") return null;
    repair = { work: r.work, target: r.target, weather: r.weather, bay: typeof r.bay === "string" ? r.bay : "" };
  }
  /** @type {{id: string, weather: string, cycle: number, revision: number, bay: string, seam: string}|null} */
  let scar = null;
  if (block.last_scar != null) {
    const sc = block.last_scar;
    if (!sc || typeof sc !== "object" || Array.isArray(sc)) return null;
    if (typeof sc.id !== "string" || !sc.id) return null;
    if (!FRONT_WEATHERS.has(/** @type {any} */ (sc.weather))) return null;
    if (!isUint(sc.cycle) || sc.cycle < 1 || !isUint(sc.revision)) return null;
    if (sc.bay != null && typeof sc.bay !== "string") return null;
    if (sc.seam != null && typeof sc.seam !== "string") return null;
    // worm#177: the brace's named bay + deterministic repair seam (additive
    // serde-default parity — missing strings normalize to "").
    scar = {
      id: sc.id, weather: sc.weather, cycle: sc.cycle, revision: sc.revision,
      bay: typeof sc.bay === "string" ? sc.bay : "",
      seam: typeof sc.seam === "string" ? sc.seam : "",
    };
  }
  /** @type {{id: string, kind: string, cycle: number, revision: number}|null} */
  let change = null;
  if (block.last_change != null) {
    const ch = block.last_change;
    if (!ch || typeof ch !== "object" || Array.isArray(ch)) return null;
    if (typeof ch.id !== "string" || !ch.id) return null;
    if (!CHANGE_KINDS.has(/** @type {any} */ (ch.kind))) return null;
    if (!isUint(ch.cycle) || ch.cycle < 1 || !isUint(ch.revision)) return null;
    change = { id: ch.id, kind: ch.kind, cycle: ch.cycle, revision: ch.revision };
  }
  // worm#177 (worm#181 consumption): the bounded prep step in flight —
  // optional + additive (absent on pre-#177 blocks ⇒ normalized to null);
  // present ⇒ strictly bounded and typed (parity: PrepState + prep_kind).
  /** @type {{weather: string, kind: string, ms_done: number, target_ms: number}|null} */
  let prep = null;
  if (block.prep != null) {
    const p = block.prep;
    if (!p || typeof p !== "object" || Array.isArray(p)) return null;
    if (!FRONT_WEATHERS.has(/** @type {any} */ (p.weather))) return null;
    if (!PREP_KINDS.has(/** @type {any} */ (p.kind))) return null;
    if (!isUint(p.ms_done) || !isUint(p.target_ms) || p.ms_done > p.target_ms) return null;
    prep = { weather: p.weather, kind: p.kind, ms_done: p.ms_done, target_ms: p.target_ms };
  }
  // worm#177: the consolidated current-impact view (affected bay / reason /
  // phase / seam) — optional + additive (absent ⇒ normalized to the empty
  // view); present ⇒ strictly typed. `reason` is the Option<FrontWeather>
  // (null when no front is charged to the site); `seam` the Option<String>.
  /** @type {{bay: string, reason: string|null, phase: string, seam: string|null}} */
  let affected = { bay: "", reason: null, phase: "", seam: null };
  if (block.affected != null) {
    const af = block.affected;
    if (!af || typeof af !== "object" || Array.isArray(af)) return null;
    if (typeof af.bay !== "string") return null;
    if (af.reason != null && !FRONT_WEATHERS.has(/** @type {any} */ (af.reason))) return null;
    if (typeof af.phase !== "string") return null;
    if (af.seam != null && typeof af.seam !== "string") return null;
    affected = {
      bay: af.bay,
      reason: af.reason == null ? null : /** @type {string} */ (af.reason),
      phase: af.phase,
      seam: af.seam == null ? null : /** @type {string} */ (af.seam),
    };
  }
  // worm#184 (J3): the durable festival mark (a ready GARDEN dedication
  // observed under PETALS) — optional + additive (absent ⇒ false, exactly
  // like the Rust #[serde(default)]); present ⇒ strictly boolean.
  if (block.dedication_marked != null && typeof block.dedication_marked !== "boolean") return null;
  // worm#187 (K2): the one previous cooled shelf retained on a VOLCANO
  // cycle wrap — optional + additive (absent/null ⇒ normalized to null,
  // exactly like the Rust #[serde(default)]; pre-#187 blocks and
  // CYBER/GARDEN never set it); present ⇒ strictly bounded and typed
  // (parity: landmark::Shelf — id/channel strings, cycle ≥ 1, uint
  // revision). Read with `renewed_module` (the current channel) it
  // reconstructs the island's land story from the snapshot alone (K3).
  /** @type {{id: string, channel: string, cycle: number, revision: number}|null} */
  let shelf = null;
  if (block.last_shelf != null) {
    const sh = block.last_shelf;
    if (!sh || typeof sh !== "object" || Array.isArray(sh)) return null;
    if (typeof sh.id !== "string" || !sh.id) return null;
    if (typeof sh.channel !== "string" || !sh.channel) return null;
    if (!isUint(sh.cycle) || sh.cycle < 1 || !isUint(sh.revision)) return null;
    shelf = { id: sh.id, channel: sh.channel, cycle: sh.cycle, revision: sh.revision };
  }
  // worm#177: the fixed named-bay vocabulary + the renewed module — both
  // optional + additive (absent ⇒ [] / ""); present ⇒ strictly typed.
  /** @type {string[]} */
  let bays = [];
  if (block.bays != null) {
    if (!Array.isArray(block.bays)) return null;
    for (const b of block.bays) {
      if (typeof b !== "string" || !b) return null;
      bays.push(b);
    }
  }
  if (block.renewed_module != null && typeof block.renewed_module !== "string") return null;
  const renewedModule = typeof block.renewed_module === "string" ? block.renewed_module : "";
  if (!isUint(block.crew_beat)) return null;
  // worm#176 outcome ring: optional + additive — absent (or null) on
  // pre-#176 blocks and normalized to []; present ⇒ strictly bounded and
  // typed. Provenance only: it never enters the ease (poseKey) and never
  // gates progress. `archetype` is a plain String server-side (no serde
  // vocabulary), so it is type-checked, not enumerated.
  /** @type {LandmarkOutcome[]} */
  let outcomes = [];
  if (block.recent_outcomes != null) {
    const ring = block.recent_outcomes;
    if (!Array.isArray(ring) || ring.length > LANDMARK_OUTCOME_RING_MAX) return null;
    for (const o of ring) {
      if (!o || typeof o !== "object" || Array.isArray(o)) return null;
      if (typeof o.id !== "string" || !o.id) return null;
      if (!OUTCOME_ACTIONS.has(/** @type {any} */ (o.action))) return null;
      if (typeof o.detail !== "string") return null;
      if (!isUint(o.resident_id) || o.resident_id > 255) return null;
      if (typeof o.resident_name !== "string") return null;
      if (typeof o.archetype !== "string" || !o.archetype) return null;
      if (typeof o.change_id !== "string" || !o.change_id) return null;
      if (!isUint(o.cycle) || o.cycle < 1) return null;
      if (!isUint(o.revision)) return null;
      if (!isUint(o.at_ms) || !isUint(o.delay_ms)) return null;
      outcomes.push({
        id: o.id,
        action: o.action,
        detail: o.detail,
        resident_id: o.resident_id,
        resident_name: o.resident_name,
        archetype: o.archetype,
        change_id: o.change_id,
        cycle: o.cycle,
        revision: o.revision,
        at_ms: o.at_ms,
        delay_ms: o.delay_ms,
      });
    }
  }
  return {
    version: block.version,
    profile: block.profile,
    site_id: block.site_id,
    phase: block.phase,
    cycle: block.cycle,
    stage: { index: st.index, name: st.name, work: st.work, target: st.target },
    pieces: block.pieces,
    revision: block.revision,
    hold: { elapsed_ms: hold.elapsed_ms, duration_ms: hold.duration_ms },
    repair,
    prep,
    last_scar: scar,
    last_change: change,
    affected,
    bays,
    renewed_module: renewedModule,
    dedication_marked: block.dedication_marked === true,
    last_shelf: shelf,
    recent_outcomes: outcomes,
    crew_beat: block.crew_beat,
  };
}

/**
 * Deep-freeze a validated pose into the read-only copy handed to rigs and
 * debug probes. Mutating any level throws in strict mode (ESM).
 * @param {LandmarkPose|null} pose
 * @returns {LandmarkPose|null} frozen copy (same shape)
 */
export function freezeLandmarkPose(pose) {
  if (!pose || typeof pose !== "object") return pose || null;
  /** @type {any} */
  const copy = {
    ...pose,
    stage: pose.stage ? { ...pose.stage } : pose.stage,
    hold: pose.hold ? { ...pose.hold } : pose.hold,
    repair: pose.repair ? { ...pose.repair } : null,
    prep: pose.prep ? { ...pose.prep } : null,
    last_scar: pose.last_scar ? { ...pose.last_scar } : null,
    last_change: pose.last_change ? { ...pose.last_change } : null,
    // worm#177 additive fields (worm#181 consumption): deep-copied so the
    // frozen pose is read-only at EVERY level, like the rest of the shape.
    affected: pose.affected ? { ...pose.affected } : { bay: "", reason: null, phase: "", seam: null },
    bays: Array.isArray(pose.bays) ? [...pose.bays] : [],
    renewed_module: typeof pose.renewed_module === "string" ? pose.renewed_module : "",
    // worm#187 (K2): the previous cooled shelf (additive) — deep-copied so
    // the frozen pose is read-only at EVERY level, like the rest of the shape.
    last_shelf: pose.last_shelf ? { ...pose.last_shelf } : null,
    recent_outcomes: (pose.recent_outcomes || []).map((o) => ({ ...o })),
  };
  if (copy.stage) Object.freeze(copy.stage);
  if (copy.hold) Object.freeze(copy.hold);
  if (copy.repair) Object.freeze(copy.repair);
  if (copy.prep) Object.freeze(copy.prep);
  if (copy.last_scar) Object.freeze(copy.last_scar);
  if (copy.last_change) Object.freeze(copy.last_change);
  Object.freeze(copy.affected);
  Object.freeze(copy.bays);
  if (copy.last_shelf) Object.freeze(copy.last_shelf);
  copy.recent_outcomes.forEach((/** @type {any} */ o) => Object.freeze(o));
  Object.freeze(copy.recent_outcomes);
  return Object.freeze(copy);
}

/**
 * Identity of a confirmed pose for install detection: the fields a viewer
 * can actually see change (site, cycle, revision, pieces, phase, scar and
 * change ids). Derived visual fields (crew_beat, in-stage work) churn every
 * tick and must NOT trigger an install — idle motion continues untouched.
 * @param {LandmarkPose} p
 * @returns {string}
 */
function poseKey(p) {
  return [
    p.site_id, p.cycle, p.revision, p.pieces, p.phase,
    p.last_scar ? p.last_scar.id : "",
    p.last_change ? p.last_change.id : "",
  ].join("|");
}

/**
 * @typedef {Object} LandmarkInstallState
 * @property {LandmarkPose|null} pose latest confirmed pose (frozen) or null
 * @property {number} t eased install progress in [0,1] — clamped, never
 *   extrapolated (1 == settled on the confirmed pose)
 * @property {boolean} installing true while an ease is in flight
 * @property {string|null} siteId site identity of the latest pose
 */

/**
 * The pure pose sampler (worm#175 work item 3). Contract:
 *   * the INITIAL hydration SNAPS to the current state (no ease-in from
 *     nothing — a first paint is not an arrival animation);
 *   * later confirmed poses for the same site ease in over `durationMs`;
 *   * ONE install per new site id: a different world's pose snaps instead
 *     of easing in from the previous world's pose (no phantom arrival);
 *   * NO replay backlog: only the latest confirmed pose is kept — a newer
 *     pose replaces an in-flight ease, nothing queues;
 *   * NO extrapolated completion: t is clamped to [0,1] and only ever eases
 *     BETWEEN confirmed poses — the sampler never predicts or fakes a
 *     completion the server has not confirmed.
 * Pure: no DOM, no timers, no game access; callers pass the clock in.
 *
 * @param {{durationMs?: number}} [opts]
 * @returns {{
 *   durationMs: number,
 *   observe: (pose: LandmarkPose|null, atMs: number) => {snapped: boolean, installed: boolean, changed: boolean},
 *   sample: (atMs: number) => LandmarkInstallState,
 *   reset: () => void,
 *   pose: () => LandmarkPose|null,
 *   siteId: () => string|null,
 * }}
 */
export function createLandmarkPoseSampler(opts = {}) {
  const durationMs = Number.isFinite(+opts.durationMs) && +opts.durationMs > 0
    ? Math.round(+opts.durationMs)
    : LANDMARK_POSE_EASE_MS;
  /** @type {LandmarkPose|null} latest confirmed pose */
  let pose = null;
  /** @type {string|null} pose-key we are easing away from (null = snapped) */
  let fromKey = null;
  let easeStartMs = 0;
  /** @type {string|null} site id already installed (one install per new ID) */
  let installedSiteId = null;

  return {
    durationMs,
    /**
     * Register a confirmed pose (the driver calls this only for poses that
     * passed validation AND the monotonicity gate).
     * @param {LandmarkPose|null} next
     * @param {number} atMs
     */
    observe(next, atMs) {
      const t = Number.isFinite(+atMs) ? +atMs : Date.now();
      if (!next || typeof next !== "object" || typeof next.site_id !== "string" || !next.site_id) {
        return { snapped: false, installed: false, changed: false };
      }
      if (next.site_id !== installedSiteId) {
        // One install per new ID: a new world snaps — easing in from the
        // previous world's pose would be a phantom arrival animation.
        installedSiteId = next.site_id;
        pose = next;
        fromKey = null;
        easeStartMs = t;
        return { snapped: true, installed: true, changed: true };
      }
      const key = poseKey(next);
      if (pose && poseKey(pose) === key) {
        // Same confirmed state (beat/work churn excluded): no install.
        return { snapped: false, installed: false, changed: false };
      }
      // Same site, new confirmed state: ease in from the last confirmed
      // pose. No backlog — at most one ease; a newer pose replaces it.
      fromKey = pose ? poseKey(pose) : null;
      pose = next;
      easeStartMs = t;
      return { snapped: false, installed: true, changed: true };
    },
    /**
     * Current visual state for per-frame consumers.
     * @param {number} atMs
     * @returns {LandmarkInstallState}
     */
    sample(atMs) {
      const t = Number.isFinite(+atMs) ? +atMs : Date.now();
      if (!pose) return { pose: null, t: 1, installing: false, siteId: null };
      if (fromKey === null) {
        return { pose, t: 1, installing: false, siteId: pose.site_id };
      }
      // Clamped both ends: never ahead of the confirmed window (no
      // extrapolated completion), never behind its own start.
      const raw = (t - easeStartMs) / durationMs;
      const eased = Math.max(0, Math.min(1, raw));
      return { pose, t: eased, installing: eased < 1, siteId: pose.site_id };
    },
    /** Drop all state (key change ⇒ the sampler starts fresh for the new world). */
    reset() {
      pose = null;
      fromKey = null;
      easeStartMs = 0;
      installedSiteId = null;
    },
    pose: () => pose,
    siteId: () => installedSiteId,
  };
}

/**
 * Deterministic RECORD anchor for a landmark site's feed rows (worm#178).
 *
 * The landmark site is a server-side project with no scene position yet
 * (the rig art leaves own that later), so its chronicle rows carry a
 * derived anchor purely as a stable record coordinate — the same convention
 * the baked GitOps rows use (prAnchor). It is NOT a map target: feed rows
 * built from it are non-spatial and never focus the camera, and the anchor
 * is ring-bounded away from the arena origin so it can never masquerade as
 * the forbidden (0,0) fallback.
 *
 * FNV-1a over the site id ⇒ radius ∈ [24, 64] + angle ⇒ integer (x, y).
 * Deterministic per site: the same site always records at the same spot.
 *
 * @param {string} siteId validated landmark site key ("<theme lc>:<seed>")
 * @returns {{x: number, y: number}}
 */
export function landmarkOutcomeAnchor(siteId) {
  const s = typeof siteId === "string" ? siteId : "";
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h >>>= 0;
  const radius = 24 + (h % 41); // 24..64 — never near the arena origin
  const angle = ((h >>> 8) % 360) * (Math.PI / 180);
  // r ≥ 24 makes (0,0) unreachable: |cos·r| and |sin·r| cannot both round
  // to zero (that would need r < 1). No fallback branch needed.
  return {
    x: Math.round(Math.cos(angle) * radius),
    y: Math.round(Math.sin(angle) * radius),
  };
}