// Client validation, deep-freeze, and pose-ease sampler for `living.landmark`.

// Must match Rust `landmark::LANDMARK_VERSION`.
export const LANDMARK_WIRE_VERSION = 2;

export const LANDMARK_THEMES = Object.freeze(["CYBER", "GARDEN", "VOLCANO"]);

export const LANDMARK_POSE_EASE_MS = 1200;

// Wire vocabularies mirroring Rust serde enums in `landmark.rs`.
const PHASES = Object.freeze(new Set(["WORKING", "REPAIRING", "HOLDING"]));
const FRONT_WEATHERS = Object.freeze(new Set([
  "RAIN", "SNOW", "SNOWSTORM", "STORM", "HURRICANE", "PETALS", "ASHFALL", "WETFOG", "LAVARAIN",
]));
const CHANGE_KINDS = Object.freeze(new Set(["STAGE", "REPAIR", "RENEWAL"]));
const PREP_KINDS = Object.freeze(new Set(["THAW", "CLEAN", "LOAD"]));
export const OUTCOME_ACTIONS = Object.freeze(new Set([
  "SECURED_HOLD", "COMPLETED_REPAIR", "STAGE_COMPLETE",
  "RENEWED_SITE", "DIVERTED_SHIPMENT", "ODD_DETAIL",
]));
const LANDMARK_OUTCOME_RING_MAX = 4;

function isUint(n) {
  return Number.isInteger(n) && n >= 0;
}

export function landmarkSupported(theme) {
  return typeof theme === "string" && LANDMARK_THEMES.includes(/** @type {any} */ (theme));
}

// Parity with Rust `landmark::site_id`: "<theme lowercase>:<seed>".
export function landmarkSiteId(theme, seed) {
  const s = Math.floor(+seed);
  return `${String(theme).toLowerCase()}:${Number.isFinite(s) ? s : 0}`;
}

// Validates a `living.landmark` wire block against (theme, seed) and returns a
// normalized pose, or null on any mismatch (caller keeps last safe pose).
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
  let repair = null;
  if (block.repair != null) {
    const r = block.repair;
    if (!r || typeof r !== "object" || Array.isArray(r)) return null;
    if (!isUint(r.work) || !isUint(r.target) || r.work > r.target) return null;
    if (!FRONT_WEATHERS.has(/** @type {any} */ (r.weather))) return null;
    if (r.bay != null && typeof r.bay !== "string") return null;
    repair = { work: r.work, target: r.target, weather: r.weather, bay: typeof r.bay === "string" ? r.bay : "" };
  }
  let scar = null;
  if (block.last_scar != null) {
    const sc = block.last_scar;
    if (!sc || typeof sc !== "object" || Array.isArray(sc)) return null;
    if (typeof sc.id !== "string" || !sc.id) return null;
    if (!FRONT_WEATHERS.has(/** @type {any} */ (sc.weather))) return null;
    if (!isUint(sc.cycle) || sc.cycle < 1 || !isUint(sc.revision)) return null;
    if (sc.bay != null && typeof sc.bay !== "string") return null;
    if (sc.seam != null && typeof sc.seam !== "string") return null;
    scar = {
      id: sc.id, weather: sc.weather, cycle: sc.cycle, revision: sc.revision,
      bay: typeof sc.bay === "string" ? sc.bay : "",
      seam: typeof sc.seam === "string" ? sc.seam : "",
    };
  }
  let change = null;
  if (block.last_change != null) {
    const ch = block.last_change;
    if (!ch || typeof ch !== "object" || Array.isArray(ch)) return null;
    if (typeof ch.id !== "string" || !ch.id) return null;
    if (!CHANGE_KINDS.has(/** @type {any} */ (ch.kind))) return null;
    if (!isUint(ch.cycle) || ch.cycle < 1 || !isUint(ch.revision)) return null;
    change = { id: ch.id, kind: ch.kind, cycle: ch.cycle, revision: ch.revision };
  }
  let prep = null;
  if (block.prep != null) {
    const p = block.prep;
    if (!p || typeof p !== "object" || Array.isArray(p)) return null;
    if (!FRONT_WEATHERS.has(/** @type {any} */ (p.weather))) return null;
    if (!PREP_KINDS.has(/** @type {any} */ (p.kind))) return null;
    if (!isUint(p.ms_done) || !isUint(p.target_ms) || p.ms_done > p.target_ms) return null;
    prep = { weather: p.weather, kind: p.kind, ms_done: p.ms_done, target_ms: p.target_ms };
  }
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
  if (block.dedication_marked != null && typeof block.dedication_marked !== "boolean") return null;
  let shelf = null;
  if (block.last_shelf != null) {
    const sh = block.last_shelf;
    if (!sh || typeof sh !== "object" || Array.isArray(sh)) return null;
    if (typeof sh.id !== "string" || !sh.id) return null;
    if (typeof sh.channel !== "string" || !sh.channel) return null;
    if (!isUint(sh.cycle) || sh.cycle < 1 || !isUint(sh.revision)) return null;
    shelf = { id: sh.id, channel: sh.channel, cycle: sh.cycle, revision: sh.revision };
  }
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
  let stageComplete = null;
  if (block.last_stage_complete != null) {
    const sc = block.last_stage_complete;
    if (!sc || typeof sc !== "object" || Array.isArray(sc)) return null;
    if (typeof sc.stage !== "string" || !sc.stage) return null;
    if (!isUint(sc.cycle) || sc.cycle < 1) return null;
    stageComplete = { stage: sc.stage, cycle: sc.cycle };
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
    last_stage_complete: stageComplete,
    crew_beat: block.crew_beat,
  };
}

export function freezeLandmarkPose(pose) {
  if (!pose || typeof pose !== "object") return pose || null;
  const copy = {
    ...pose,
    stage: pose.stage ? { ...pose.stage } : pose.stage,
    hold: pose.hold ? { ...pose.hold } : pose.hold,
    repair: pose.repair ? { ...pose.repair } : null,
    prep: pose.prep ? { ...pose.prep } : null,
    last_scar: pose.last_scar ? { ...pose.last_scar } : null,
    last_change: pose.last_change ? { ...pose.last_change } : null,
    affected: pose.affected ? { ...pose.affected } : { bay: "", reason: null, phase: "", seam: null },
    bays: Array.isArray(pose.bays) ? [...pose.bays] : [],
    renewed_module: typeof pose.renewed_module === "string" ? pose.renewed_module : "",
    last_shelf: pose.last_shelf ? { ...pose.last_shelf } : null,
    last_stage_complete: pose.last_stage_complete ? { ...pose.last_stage_complete } : null,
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
  if (copy.last_stage_complete) Object.freeze(copy.last_stage_complete);
  copy.recent_outcomes.forEach((/** @type {any} */ o) => Object.freeze(o));
  Object.freeze(copy.recent_outcomes);
  return Object.freeze(copy);
}

// Key over visible state only (excludes crew_beat / in-stage work churn).
function poseKey(p) {
  return [
    p.site_id, p.cycle, p.revision, p.pieces, p.phase,
    p.last_scar ? p.last_scar.id : "",
    p.last_change ? p.last_change.id : "",
  ].join("|");
}

// Pure pose sampler: snaps on first hydration or site change, eases between
// confirmed poses for the same site with no queue and no extrapolation.
export function createLandmarkPoseSampler(opts = {}) {
  const durationMs = Number.isFinite(+opts.durationMs) && +opts.durationMs > 0
    ? Math.round(+opts.durationMs)
    : LANDMARK_POSE_EASE_MS;
  let pose = null;
  let fromKey = null;
  let easeStartMs = 0;
  let installedSiteId = null;

  return {
    durationMs,
    observe(next, atMs) {
      const t = Number.isFinite(+atMs) ? +atMs : Date.now();
      if (!next || typeof next !== "object" || typeof next.site_id !== "string" || !next.site_id) {
        return { snapped: false, installed: false, changed: false };
      }
      if (next.site_id !== installedSiteId) {
        // Snap on new site id to avoid phantom arrival animation from previous world.
        installedSiteId = next.site_id;
        pose = next;
        fromKey = null;
        easeStartMs = t;
        return { snapped: true, installed: true, changed: true };
      }
      const key = poseKey(next);
      if (pose && poseKey(pose) === key) {
        return { snapped: false, installed: false, changed: false };
      }
      fromKey = pose ? poseKey(pose) : null;
      pose = next;
      easeStartMs = t;
      return { snapped: false, installed: true, changed: true };
    },
    sample(atMs) {
      const t = Number.isFinite(+atMs) ? +atMs : Date.now();
      if (!pose) return { pose: null, t: 1, installing: false, siteId: null };
      if (fromKey === null) {
        return { pose, t: 1, installing: false, siteId: pose.site_id };
      }
      const raw = (t - easeStartMs) / durationMs;
      const eased = Math.max(0, Math.min(1, raw));
      return { pose, t: eased, installing: eased < 1, siteId: pose.site_id };
    },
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

// Deterministic non-spatial record anchor for landmark feed rows.
// Radius in [24, 64] guarantees (0, 0) is unreachable.
export function landmarkOutcomeAnchor(siteId) {
  const s = typeof siteId === "string" ? siteId : "";
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h >>>= 0;
  const radius = 24 + (h % 41);
  const angle = ((h >>> 8) % 360) * (Math.PI / 180);
  return {
    x: Math.round(Math.cos(angle) * radius),
    y: Math.round(Math.sin(angle) * radius),
  };
}