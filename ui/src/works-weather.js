// Copyright 2026 Implication. SPDX-License-Identifier: Apache-2.0
//
// works-weather.js — worm#181 (I4): stage a storm shutdown, rival diversion
// and lasting repair on ONE named work bay of the CYBER landmark.
//
// This is a PURE response module in the same discipline as works-sequence.js:
//   * no DOM, no THREE, no imports, no system clock, no RNG. Every timestamp
//     is injected (observePose/observeLocalWeather/sample take `atMs`); every
//     "random-looking" value is a deterministic hash of a wire string, so a
//     given server state always renders the same scene — and the same scene
//     after a reload.
//   * it consumes ONLY the confirmed landmark pose the server already
//     publishes on the v2 landmark wire (the worm#177/#176 fields: affected
//     bay, repair, prep, last_scar seam, bays vocabulary, renewed module and
//     the bounded outcome ring) plus a LOCAL weather key for the short-lived
//     atmosphere surfaces. It never infers weather from time and never drives
//     progress.
//
// THE TWO-LAYER CONTRACT (worm#181 work item 3):
//   1. SHORT-LIVED, LOCALLY RESOLVED weather surfaces — rain sheeting, guide
//      lamps, a transient snow cap, a transient hot cover, a quiet petal
//      sweep. These come from the LOCAL weather key, ease in/out as the key
//      changes and NEVER persist: a local weather change alone cannot damage
//      the site, because damage is only ever the server's repair state.
//   2. PERSISTENT server work state — the storm shutdown (phase REPAIRING),
//      the stays on confirmed damage, the bounded prep (THAW clearance /
//      CLEAN sweep), the role arrival that precedes the light returning, the
//      rival's misrouted sign trial, and the durable repair seam (brace).
//      These come from the pose and survive a reload because they are derived
//      only from the server's own state — a past front's physical aftermath
//      (the brace on its seam) is shown without forcing a live storm.
//
// CADENCE (parity: works-sequence.js / rigs/cyber-works.js): the rig calls
// observePose(pose, ts) EVERY frame with game.landmarkView.pose() — the raw
// frozen pose, a fresh reference whenever the poll changes it. observePose
// registers facts, computes targets and fires one-shot events; identical
// references are cheap no-ops. sample(atMs) owns the easing clock: it eases
// every surface toward its target by the dt since the last sample, so the
// test harness (and a paused frame) converge by calling sample alone.
// observeLocalWeather only records the key (and anchors the quiet-sweep
// clock) — it never eases, so there is no double integration.
//
// SCENERY ONLY. Nothing here feeds worm sensors, collision, path, scoring,
// hazard, terrain or progress — in either direction. The world owns progress;
// this module only shows it on the bay.

/**
 * The scoped response each WEATHER_REGISTRY entry maps to (worm#181 work
 * item 1: "map each remaining registry entry to an explicit scoped response
 * or a documented neutral fallback"). Every one of the 16 registry keys is
 * listed — nothing falls through implicitly.
 *
 * `local` is the set of short-lived, locally resolved surfaces the LOCAL
 * weather key drives (subset of sheeting / lamps / snow_cap / hot_cover /
 * quiet_sweep). `server` is a DOCUMENTATION string naming the bounded server
 * consequence the same front has on the landmark (parity: landmark.rs
 * is_peak / prep_kind / is_shield / slow-front); the machine reads the real
 * server state off the pose, never this label. `note` is the human rationale.
 *
 * The 9 keys landmark.rs parses as a FrontWeather (RAIN, SNOW, SNOWSTORM,
 * STORM, HURRICANE, PETALS, ASHFALL, WETFOG, LAVARAIN) carry a server
 * consequence; the other 7 (CLEAR, FOG, EERIE, EMBERFALL, FIREFLIES, AURORA,
 * METEORS) are atmosphere-only — they get either a scoped LOCAL surface or a
 * documented neutral fallback, and never a fabricated server state.
 *
 * @type {Readonly<Record<string, {local: readonly string[], server: string|null, note: string}>>}
 */
export const WEATHER_RESPONSES = Object.freeze({
  CLEAR: { local: [], server: null, note: "clear air — no bay response; the atmosphere stays with weatherfx" },
  RAIN: { local: ["sheeting", "lamps"], server: "slow GLAZING repair (half rate)", note: "rain sheets the affected bay and the guide lamps come on; the server runs the bounded slow GLAZING repair" },
  STORM: { local: ["sheeting"], server: "peak → bounded repair", note: "storm sheets the bay; the peak front opens the bounded repair — hook stows, bay goes dark, crew retreats" },
  HURRICANE: { local: ["sheeting"], server: "peak → bounded repair + stripped panels", note: "hurricane sheets the bay; the peak front strips unfinished panels, which go to stays only on confirmed damage" },
  FOG: { local: [], server: null, note: "fog is dry atmosphere (weatherfx) — documented neutral fallback, no bay response" },
  WETFOG: { local: ["lamps"], server: "slow BRIDGE_LIFT repair (half rate)", note: "wet fog keeps the guide lamps on for visibility; the server runs the bounded slow BRIDGE_LIFT repair" },
  EERIE: { local: [], server: null, note: "eerie light is atmosphere (weatherfx/citylife) — documented neutral fallback" },
  SNOW: { local: ["snow_cap"], server: "THAW prep (30 s clearance)", note: "snow caps the exposed bay; the server queues the bounded THAW clearance that recedes the cap" },
  SNOWSTORM: { local: ["snow_cap"], server: "peak → bounded repair + THAW prep", note: "snowstorm caps the bay and the peak front opens the repair; the THAW clearance follows" },
  LAVARAIN: { local: ["sheeting", "hot_cover"], server: "shield then CLEAN prep (30 s sweep)", note: "lava rain sheets the bay and lays a hot cover; the server shields exposed work then runs the bounded CLEAN sweep" },
  EMBERFALL: { local: ["hot_cover"], server: null, note: "emberfall is a transient hot deposit (no server front) — a local hot cover that fades when the weather changes, never a scar" },
  PETALS: { local: ["quiet_sweep"], server: "harmless front — no bounded impact (server parity: identical progress to a calm control)", note: "petals are a harmless deposit — a quiet sweep settles them; never damage" },
  FIREFLIES: { local: [], server: null, note: "ambient glow is atmosphere (weatherfx) — documented neutral fallback" },
  AURORA: { local: [], server: null, note: "sky spectacle is atmosphere (weatherfx) — documented neutral fallback" },
  METEORS: { local: [], server: null, note: "meteor spectacle + scorch residue are atmosphere (weatherfx) — documented neutral fallback" },
  ASHFALL: { local: ["hot_cover"], server: "shield then CLEAN prep (30 s sweep)", note: "ashfall lays a hot cover; the server shields exposed work then runs the bounded CLEAN sweep" },
});

/** The response kinds a LOCAL weather key can drive. */
export const LOCAL_RESPONSE_KINDS = Object.freeze([
  "sheeting", "lamps", "snow_cap", "hot_cover", "quiet_sweep",
]);

/** Arrival roles that precede the bay light returning (worm#181 work item 2). */
export const ARRIVAL_KINDS = Object.freeze(["SAFETY_LINE", "DIAGONAL_SPLICE", "BRACE_ONLY"]);

/** Sign-trial states for the rival diversion (worm#181 work item 2). */
export const SIGN_STATES = Object.freeze(["idle", "misrouted", "correcting", "delivered"]);

/** Outcome action keys (parity: landmark::OutcomeAction, SCREAMING_SNAKE_CASE). */
const OUTCOME_ACTIONS = Object.freeze(new Set([
  "SECURED_HOLD", "COMPLETED_REPAIR", "STAGE_COMPLETE", "RENEWED_SITE",
  "DIVERTED_SHIPMENT", "ODD_DETAIL",
]));

/** The sheltered staging bay — never exposed to weather (parity: exposed_bays). */
const SHELTERED_BAY = "WORK_DECK";

// Bounded ease time-constants (ms). Arrival deliberately outlasts the
// shutdown so a role genuinely arrives BEFORE the light returns.
const TAU_SHUTDOWN = 300;
const TAU_BAYLIGHT = 400;
const TAU_SHEETING = 200;
const TAU_LAMPS = 170;
const TAU_COVER = 270;
const TAU_STAYS = 330;
const ARRIVAL_MS = 2400; // fixed-duration arrival settle (one-shot, collapses under reduced motion)
const CORRECT_MS = 1600; // fixed-duration sign-trial correction (one-shot, collapses under reduced motion)
const TAU_QUIETSWEEP = 1500; // ≈ 4500 ms slow, quiet petal sweep
const TAU_RM = 70; // reduced-motion: collapse every ease
const DT_MAX = 400; // parity: works-sequence sample dt cap

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Deterministic 64-bit mix (splitmix64 finalizer) — parity: works-sequence.js. */
function mix64(x) {
  let z = (x + 0x9e3779b97f4a7c15) | 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  return (z ^ (z >>> 16)) >>> 0;
}
/** FNV-1a string hash → uint32. Deterministic placement/misroute seeds. */
function hashStr(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * @typedef {Object} WorksWeatherSample
 * @property {boolean} active
 * @property {string|null} siteId
 * @property {number} cycle
 * @property {number} revision
 * @property {string} phase
 * @property {string|null} bay          affected bay (validated against the wire vocabulary) or null
 * @property {readonly string[]} bays   the site's named-bay vocabulary (provenance)
 * @property {string} renewedModule     the module renewed this cycle (provenance, "" when none)
 * @property {number} shutdown          eased storm shutdown [0,1] (1 = hook stowed, bay dark, crew retreated)
 * @property {number} bayLight          eased bay work-light [0,1] (gated by the arrival on clearance)
 * @property {number} sheeting          eased local rain sheeting [0,1]
 * @property {number} lamps             eased local guide lamps [0,1]
 * @property {number} snowCap           eased snow cover on the bay [0,1] (THAW prep recedes it)
 * @property {number} hotCover          eased hot-fallout cover on the bay [0,1] (CLEAN prep recedes it)
 * @property {number} stays             eased stays lashed on confirmed damage [0,1]
 * @property {string|null} stayBay      the bay the stays are lashing, or null
 * @property {string|null} prepKind     "THAW" | "CLEAN" | null — the bounded server prep in flight
 * @property {number} prepProgress      eased server prep progress [0,1] (0 when none)
 * @property {{fired:boolean, progress:number}} cleanSweep  the CLEAN prep's quiet sweep across the bay
 * @property {{fired:boolean, progress:number}} quietSweep  the local PETALS' quiet settle sweep
 * @property {{visible:boolean, id:string, weather:string, bay:string, seam:string, seed:number}} brace the durable repair seam (persistent across reload)
 * @property {{fired:boolean, kind:string, archetype:string, outcomeId:string, progress:number, complete:boolean}} arrival the role that arrives before the light returns
 * @property {{state:string, bay:string|null, wrongBay:string|null, correctProgress:number, outcomeId:string, tilt:number}} signTrial the rival's misrouted sign trial
 */

/**
 * Create one weather-bay response machine.
 * @param {{seed?:number, reducedMotion?:() => boolean}} [opts]
 */
export function createWorksWeather(opts = {}) {
  const seed = Number.isFinite(+opts.seed) ? Math.floor(+opts.seed) : 0;
  const reduced = typeof opts.reducedMotion === "function" ? opts.reducedMotion : () => false;
  const approach = (e, t, dt, tau) => e + (t - e) * (1 - Math.exp(-dt / (reduced() ? TAU_RM : tau)));

  // --- installed-site state (reset on site install) -------------------------
  let installed = false;
  let siteId = null;
  /** @type {any|null} last observed pose reference (duplicate guard) */
  let lastPose = null;
  /** @type {Set<string>} outcome ids already processed (bounded by the ring) */
  let processedIds = new Set();
  let lastProcessedRevision = 0;
  /** @type {{fired:boolean,kind:string,archetype:string,outcomeId:string,start:number,progress:number,complete:boolean}} */
  let arrival = { fired: false, kind: "BRACE_ONLY", archetype: "", outcomeId: "", start: 0, progress: 0, complete: false };
  /** @type {{state:string,bay:string|null,wrongBay:string|null,correctStart:number,correctProgress:number,outcomeId:string,tilt:number}} */
  let signTrial = { state: "idle", bay: null, wrongBay: null, correctStart: 0, correctProgress: 0, outcomeId: "", tilt: 0 };
  let quietSweepAt = 0; // clock anchor of the current PETALS activation

  // --- eased continuous surfaces --------------------------------------------
  let shutdown = 0, bayLight = 0, sheeting = 0, lamps = 0;
  let snowCap = 0, hotCover = 0, stays = 0, prepProgress = 0;

  // --- last observed pose-derived facts + targets ---------------------------
  let cycle = 0, revision = 0, phase = "WORKING";
  let bay = null;
  /** @type {readonly string[]} */
  let bays = [];
  let renewedModule = "";
  let prepKind = null;
  let prepTarget = 0;          // server prep progress target [0,1]
  let shutdownTarget = 0;      // 1 while phase === REPAIRING
  let stayBay = null;
  let staysTarget = 0;
  /** @type {{visible:boolean,id:string,weather:string,bay:string,seam:string,seed:number}} */
  let brace = { visible: false, id: "", weather: "", bay: "", seam: "", seed: 0 };
  let prevScarId = "";

  // --- local weather ---------------------------------------------------------
  let localKey = null;

  let lastAtMs = 0;

  /** Reset every latch + eased value for a freshly installed site. */
  function installSite(nextSiteId) {
    installed = true;
    siteId = nextSiteId;
    processedIds = new Set();
    lastProcessedRevision = 0;
    arrival = { fired: false, kind: "BRACE_ONLY", archetype: "", outcomeId: "", start: 0, progress: 0, complete: false };
    signTrial = { state: "idle", bay: null, wrongBay: null, correctStart: 0, correctProgress: 0, outcomeId: "", tilt: 0 };
    quietSweepAt = 0;
  }

  /** Drop everything (theme/mode retirement, or a world switch). */
  function reset() {
    installed = false;
    siteId = null;
    lastPose = null;
    processedIds = new Set();
    lastProcessedRevision = 0;
    arrival = { fired: false, kind: "BRACE_ONLY", archetype: "", outcomeId: "", start: 0, progress: 0, complete: false };
    signTrial = { state: "idle", bay: null, wrongBay: null, correctStart: 0, correctProgress: 0, outcomeId: "", tilt: 0 };
    quietSweepAt = 0;
    shutdown = 0; bayLight = 0; sheeting = 0; lamps = 0;
    snowCap = 0; hotCover = 0; stays = 0; prepProgress = 0;
    cycle = 0; revision = 0; phase = "WORKING";
    bay = null; bays = []; renewedModule = ""; prepKind = null; prepTarget = 0;
    shutdownTarget = 0; stayBay = null; staysTarget = 0;
    lastAtMs = 0;
    localKey = null;
    brace = { visible: false, id: "", weather: "", bay: "", seam: "", seed: 0 };
    prevScarId = "";
  }

  /** Does the current local key drive the given response kind? */
  function localHas(kind) {
    if (!localKey) return false;
    const entry = WEATHER_RESPONSES[localKey];
    return !!(entry && entry.local.includes(kind));
  }

  /**
   * Pick the deterministic misroute target for a diverted shipment: a bay
   * from the wire vocabulary other than the delivery bay and the sheltered
   * deck, hashed from the outcome id (never the system RNG). Returns null
   * when there is no candidate (the tilt alone tells the story).
   * @param {string} outcomeId
   * @param {string} deliveryBay
   */
  function pickWrongBay(outcomeId, deliveryBay) {
    const candidates = bays.filter((b) => b !== deliveryBay && b !== SHELTERED_BAY);
    const pool = candidates.length > 0 ? candidates : bays.filter((b) => b !== deliveryBay);
    if (pool.length === 0) return null;
    // Seeded, deterministic per world: the world seed salts the outcome-id
    // hash, so a given diversion always misroutes the same bay (never RNG).
    // `>>> 0` is REQUIRED: `^` yields a signed int32, and a negative value
    // would make `% pool.length` negative → pool[negative] === undefined.
    return pool[((hashStr(outcomeId) ^ mix64(seed)) >>> 0) % pool.length];
  }

  /**
   * Resolve the arrival role for a clearance from the outcome ring. The
   * arrival outcome is recorded at the SAME revision the scar was assigned
   * (both at repair completion), so it is pinned to `scarRevision` — a stale
   * COMPLETED_REPAIR from an earlier clearance is never replayed. The most
   * recent COMPLETED_REPAIR at that revision decides the kind; anything else
   * (no eligible cast, ANOMALY's OddDetail override, VILLAIN) settles as
   * BRACE_ONLY. Never fabricates a role the server did not record.
   * @param {readonly any[]} outcomes
   * @param {number} scarRevision
   */
  function resolveArrival(outcomes, scarRevision) {
    for (let i = outcomes.length - 1; i >= 0; i--) {
      const o = outcomes[i];
      if (!o || typeof o !== "object") continue;
      const oRev = Number.isFinite(+o.revision) ? +o.revision : 0;
      if (scarRevision > 0 && oRev !== scarRevision) continue; // pin to the clearance revision
      if (o.action === "COMPLETED_REPAIR") {
        const archetype = typeof o.archetype === "string" ? o.archetype : "";
        const kind = archetype === "HERO" ? "SAFETY_LINE"
          : archetype === "KEEPER" ? "DIAGONAL_SPLICE"
          : "BRACE_ONLY";
        return { kind, archetype, outcomeId: typeof o.id === "string" ? o.id : "" };
      }
    }
    return { kind: "BRACE_ONLY", archetype: "", outcomeId: "" };
  }

  return {
    /**
     * Register one confirmed landmark pose (a validated LandmarkPose, or null
     * to stand the machine down). The rig calls this EVERY frame with
     * game.landmarkView.pose(); identical references are cheap no-ops. Site
     * changes re-install (snap, no replay); transitions on the same site set
     * new targets that sample() eases toward.
     * @param {any} pose validated LandmarkPose (or null)
     * @param {number} atMs renderer clock (ms) — event anchor only
     * @returns {{ignored?:boolean, duplicate?:boolean, snapped?:boolean, siteChanged?:boolean,
     *   arrival?:boolean, diverted?:boolean, delivered?:boolean}}
     */
    observePose(pose, atMs = 0) {
      const t = Number.isFinite(+atMs) ? +atMs : 0;
      if (!pose || typeof pose !== "object" || typeof pose.site_id !== "string" || !pose.site_id) {
        // Stand-down: drop the install so the next pose re-installs cleanly.
        reset();
        return { ignored: true };
      }
      if (pose === lastPose) return { duplicate: true };

      const siteChanged = !installed || pose.site_id !== siteId;
      if (siteChanged) installSite(pose.site_id);

      cycle = Number.isFinite(+pose.cycle) ? +pose.cycle : 0;
      revision = Number.isFinite(+pose.revision) ? +pose.revision : 0;
      phase = typeof pose.phase === "string" ? pose.phase : "WORKING";
      bays = Array.isArray(pose.bays) ? pose.bays.filter((b) => typeof b === "string" && b) : [];
      renewedModule = typeof pose.renewed_module === "string" ? pose.renewed_module : "";

      // The affected bay: prefer the consolidated `affected.bay`, fall back to
      // the repair bay / scar bay, and only accept a bay the wire named.
      const affectedBay = pose.affected && typeof pose.affected.bay === "string" ? pose.affected.bay : "";
      const repairBay = pose.repair && typeof pose.repair.bay === "string" ? pose.repair.bay : "";
      const scarBay = pose.last_scar && typeof pose.last_scar.bay === "string" ? pose.last_scar.bay : "";
      const candidate = affectedBay || repairBay || scarBay;
      bay = candidate && (bays.length === 0 || bays.includes(candidate)) ? candidate : null;

      // --- durable brace (persistent server scar) ----------------------------
      const scar = pose.last_scar && typeof pose.last_scar === "object" ? pose.last_scar : null;
      const scarId = scar && typeof scar.id === "string" ? scar.id : "";
      const scarRevision = scar && Number.isFinite(+scar.revision) ? +scar.revision : 0;
      if (scar && scarId) {
        const seam = typeof scar.seam === "string" ? scar.seam : "";
        brace = {
          visible: true,
          id: scarId,
          weather: typeof scar.weather === "string" ? scar.weather : "",
          bay: typeof scar.bay === "string" && scar.bay ? scar.bay : (bay || ""),
          seam,
          // Deterministic from the seam id alone → the SAME brace after a
          // reload (recognizable), with no local RNG.
          seed: mix64(hashStr(seam || scarId)),
        };
      } else {
        brace = { visible: false, id: "", weather: "", bay: "", seam: "", seed: 0 };
      }

      // --- bounded server prep ------------------------------------------------
      const prep = pose.prep && typeof pose.prep === "object" ? pose.prep : null;
      prepKind = prep && (prep.kind === "THAW" || prep.kind === "CLEAN") ? prep.kind : null;
      prepTarget = prep && Number.isFinite(+prep.target_ms) && +prep.target_ms > 0
        ? clamp01((Number.isFinite(+prep.ms_done) ? +prep.ms_done : 0) / +prep.target_ms)
        : 0;

      // --- repair / stays -----------------------------------------------------
      const repair = pose.repair && typeof pose.repair === "object" ? pose.repair : null;
      const repairActive = !!(repair && Number.isFinite(+repair.work));
      // Stays only on CONFIRMED damage to an EXPOSED bay (the sheltered deck
      // is never stayed — parity: exposed_bays excludes WORK_DECK).
      const exposed = !!bay && bay !== SHELTERED_BAY;
      stayBay = repairActive && exposed ? bay : null;
      staysTarget = stayBay ? 1 : 0;

      // --- shutdown target ----------------------------------------------------
      shutdownTarget = phase === "REPAIRING" ? 1 : 0;

      const outcomes = Array.isArray(pose.recent_outcomes) ? pose.recent_outcomes : [];
      const events = {};

      if (siteChanged) {
        // Re-hydrate: process the ring SILENTLY (no replay) and initialize the
        // latches from the server's own state. A returning observer sees the
        // aftermath, not a re-run.
        for (const o of outcomes) {
          if (o && typeof o.id === "string" && OUTCOME_ACTIONS.has(o.action)) {
            processedIds.add(o.id);
            if (Number.isFinite(+o.revision)) lastProcessedRevision = Math.max(lastProcessedRevision, +o.revision);
          }
        }
        // Brace already placed → arrival already complete → light on.
        if (brace.visible) {
          const a = resolveArrival(outcomes, scarRevision);
          arrival = { fired: true, kind: a.kind, archetype: a.archetype, outcomeId: a.outcomeId, start: t, progress: 1, complete: true };
        }
        // Sign trial reflects the latest recorded outcome (no animation).
        const latest = outcomes.length > 0 ? outcomes[outcomes.length - 1] : null;
        if (latest && OUTCOME_ACTIONS.has(latest.action)) {
          if (latest.action === "DIVERTED_SHIPMENT" && (Number.isFinite(+latest.delay_ms) ? +latest.delay_ms : 0) > 0) {
            signTrial = {
              state: "misrouted", bay, wrongBay: pickWrongBay(latest.id, bay || ""),
              correctStart: t, correctProgress: 0, outcomeId: latest.id, tilt: 1,
            };
          } else {
            signTrial = {
              state: "delivered", bay, wrongBay: null,
              correctStart: t, correctProgress: 1, outcomeId: latest.id, tilt: 0,
            };
          }
        }
        // Snap every eased surface to its target on install (no load-in storm).
        prevScarId = scarId;
        lastPose = pose;
        lastAtMs = t;
        shutdown = shutdownTarget;
        // Snap to the SAME target sample() eases toward, so a re-hydrating
        // observer never sees a load-in ease: a fresh/working site is lit, a
        // shutting-down site is dark, and a mid-clearance arrival (light not
        // yet returned) stays dark. Parity: the bayLightTarget formula below.
        bayLight = shutdownTarget > 0 ? 0 : (arrival.fired && !arrival.complete ? 0 : 1);
        sheeting = localHas("sheeting") ? 1 : 0;
        lamps = localHas("lamps") ? 1 : 0;
        snowCap = Math.max(prepKind === "THAW" ? clamp01(1 - prepTarget) : 0, localHas("snow_cap") ? 0.6 : 0);
        hotCover = Math.max(prepKind === "CLEAN" ? clamp01(1 - prepTarget * 1.2) : 0, localHas("hot_cover") ? 0.8 : 0);
        stays = staysTarget;
        prepProgress = prepTarget;
        if (localKey === "PETALS") quietSweepAt = t;
        events.snapped = true;
        events.siteChanged = true;
        return events;
      }

      // --- live transition: fire one-shot events -----------------------------
      // Process only genuinely NEW outcomes (unseen id, revision past the
      // watermark) — stale event IDs and re-polled rings are ignored.
      for (const o of outcomes) {
        if (!o || typeof o.id !== "string" || !OUTCOME_ACTIONS.has(o.action)) continue;
        if (processedIds.has(o.id)) continue;
        const oRev = Number.isFinite(+o.revision) ? +o.revision : 0;
        if (lastProcessedRevision > 0 && oRev <= lastProcessedRevision) continue; // stale
        processedIds.add(o.id);
        lastProcessedRevision = Math.max(lastProcessedRevision, oRev);

        if (o.action === "DIVERTED_SHIPMENT" && (Number.isFinite(+o.delay_ms) ? +o.delay_ms : 0) > 0) {
          // Rival diversion: the sign trial misroutes to a deterministic bay.
          signTrial = {
            state: "misrouted", bay, wrongBay: pickWrongBay(o.id, bay || ""),
            correctStart: t, correctProgress: 0, outcomeId: o.id, tilt: 1,
          };
          events.diverted = true;
        } else {
          // A delivery. If a misroute is pending, correct it visibly; else a
          // plain delivery at the current affected bay.
          const correcting = signTrial.state === "misrouted";
          signTrial = {
            state: correcting ? "correcting" : "delivered",
            bay, wrongBay: correcting ? signTrial.wrongBay : null,
            correctStart: t, correctProgress: correcting ? 0 : 1,
            outcomeId: o.id, tilt: correcting ? 1 : 0,
          };
          events.delivered = true;
        }
      }

      const ringIds = new Set(outcomes.map((o) => o && o.id));
      for (const id of processedIds) {
        if (!ringIds.has(id)) processedIds.delete(id);
      }

      // Clearance: the scar is assigned at repair completion, so a NEW scar id
      // appearing IS the clearance. The arriving role precedes the light.
      if (scarId && scarId !== prevScarId) {
        const a = resolveArrival(outcomes, scarRevision);
        arrival = { fired: true, kind: a.kind, archetype: a.archetype, outcomeId: a.outcomeId, start: t, progress: 0, complete: false };
        events.arrival = true;
      }
      prevScarId = scarId;
      lastPose = pose;
      return events;
    },

    /**
     * Observe the LOCAL weather key (a WEATHER_REGISTRY key, or null). This
     * drives ONLY the short-lived atmosphere surfaces; it can never create a
     * scar, because damage is exclusively the server's repair state. Records
     * the key + anchors the quiet-sweep clock; the easing itself happens in
     * sample(), so there is no double integration.
     * @param {string|null} key WEATHER_REGISTRY key (or null for clear/unknown)
     * @param {number} atMs renderer clock (ms)
     */
    observeLocalWeather(key, atMs = 0) {
      const now = Number.isFinite(+atMs) ? +atMs : 0;
      const next = typeof key === "string" && Object.prototype.hasOwnProperty.call(WEATHER_RESPONSES, key) ? key : null;
      if (next !== localKey) {
        localKey = next;
        // A fresh PETALS activation re-anchors its one-shot quiet sweep.
        if (next === "PETALS") quietSweepAt = now;
      }
    },

    /**
     * Ease every surface toward its target and return the frozen scene state
     * for the per-frame consumer. Owns the easing clock (dt since the last
     * sample), so a harness that advances the clock and calls sample alone
     * converges. Pure read of the latches; mutates only the eased values.
     * @param {number} atMs renderer clock (ms) — easing + ambient only
     * @returns {Readonly<WorksWeatherSample>}
     */
    sample(atMs = 0) {
      const t = Number.isFinite(+atMs) ? +atMs : 0;
      if (!installed) {
        return Object.freeze({
          active: false, siteId: null, cycle: 0, revision: 0, phase: "WORKING",
          bay: null, bays: Object.freeze([]), renewedModule: "",
          shutdown: 0, bayLight: 0, sheeting: 0, lamps: 0, snowCap: 0, hotCover: 0,
          stays: 0, stayBay: null, prepKind: null, prepProgress: 0,
          cleanSweep: Object.freeze({ fired: false, progress: 0 }),
          quietSweep: Object.freeze({ fired: false, progress: 0 }),
          brace: Object.freeze({ visible: false, id: "", weather: "", bay: "", seam: "", seed: 0 }),
          arrival: Object.freeze({ fired: false, kind: "BRACE_ONLY", archetype: "", outcomeId: "", progress: 0, complete: false }),
          signTrial: Object.freeze({ state: "idle", bay: null, wrongBay: null, correctProgress: 0, outcomeId: "", tilt: 0 }),
        });
      }
      const dt = Math.max(0, Math.min(DT_MAX, t - lastAtMs));
      lastAtMs = t;

      // Combined targets: the server prep (persistent, recedes with progress)
      // OR the local transient deposit (fades when the weather changes).
      const snowTarget = Math.max(prepKind === "THAW" ? clamp01(1 - prepTarget) : 0, localHas("snow_cap") ? 0.6 : 0);
      const hotTarget = Math.max(prepKind === "CLEAN" ? clamp01(1 - prepTarget * 1.2) : 0, localHas("hot_cover") ? 0.8 : 0);
      const sheetingTarget = localHas("sheeting") ? 1 : 0;
      const lampsTarget = localHas("lamps") ? 1 : 0;
      // The light returns only after a fired arrival has settled (and never
      // during a shutdown).
      const bayLightTarget = shutdownTarget > 0 ? 0 : (arrival.fired && !arrival.complete ? 0 : 1);

      shutdown = approach(shutdown, shutdownTarget, dt, TAU_SHUTDOWN);
      bayLight = approach(bayLight, bayLightTarget, dt, TAU_BAYLIGHT);
      sheeting = approach(sheeting, sheetingTarget, dt, TAU_SHEETING);
      lamps = approach(lamps, lampsTarget, dt, TAU_LAMPS);
      snowCap = approach(snowCap, snowTarget, dt, TAU_COVER);
      hotCover = approach(hotCover, hotTarget, dt, TAU_COVER);
      stays = approach(stays, staysTarget, dt, TAU_STAYS);
      prepProgress = approach(prepProgress, prepTarget, dt, TAU_COVER);

      // Arrival settle (one-shot per clearance) — precedes the light. A FIXED
      // duration (not an asymptotic ease) so completion is deterministic and
      // collapses instantly under reduced motion.
      if (arrival.fired && !arrival.complete) {
        const u = reduced() ? 1 : clamp01((t - arrival.start) / ARRIVAL_MS);
        arrival.progress = u;
        if (u >= 1) arrival.complete = true;
      }
      // Sign-trial correction (misrouted → delivered on the next delivery),
      // likewise a fixed-duration one-shot.
      if (signTrial.state === "correcting") {
        const u = reduced() ? 1 : clamp01((t - signTrial.correctStart) / CORRECT_MS);
        signTrial.correctProgress = u;
        signTrial.tilt = 1 - u;
        if (u >= 1) {
          signTrial.correctProgress = 1; signTrial.tilt = 0; signTrial.state = "delivered"; signTrial.wrongBay = null;
        }
      }

      // The quiet petal sweep is a pure function of the PETALS activation
      // clock: it settles while PETALS is active and clears with it.
      const quietActive = localKey === "PETALS";
      const quietProgress = quietActive
        ? clamp01(approach(0, 1, Math.max(0, t - quietSweepAt), TAU_QUIETSWEEP))
        : 0;
      const cleanSweepProgress = prepKind === "CLEAN" ? prepProgress : 0;

      return Object.freeze({
        active: true,
        siteId,
        cycle,
        revision,
        phase,
        bay,
        bays: Object.freeze([...bays]),
        renewedModule,
        shutdown: clamp01(shutdown),
        bayLight: clamp01(bayLight),
        sheeting: clamp01(sheeting),
        lamps: clamp01(lamps),
        snowCap: clamp01(snowCap),
        hotCover: clamp01(hotCover),
        stays: clamp01(stays),
        stayBay,
        prepKind,
        prepProgress: clamp01(prepProgress),
        cleanSweep: Object.freeze({ fired: cleanSweepProgress > 0, progress: clamp01(cleanSweepProgress) }),
        quietSweep: Object.freeze({ fired: quietActive, progress: clamp01(quietProgress) }),
        brace: Object.freeze({ ...brace }),
        arrival: Object.freeze({
          fired: arrival.fired, kind: arrival.kind, archetype: arrival.archetype,
          outcomeId: arrival.outcomeId, progress: clamp01(arrival.progress), complete: arrival.complete,
        }),
        signTrial: Object.freeze({
          state: signTrial.state, bay: signTrial.bay, wrongBay: signTrial.wrongBay,
          correctProgress: clamp01(signTrial.correctProgress), outcomeId: signTrial.outcomeId,
          tilt: clamp01(signTrial.tilt),
        }),
      });
    },

    /** Drop all state (theme/mode retirement, or a world switch). */
    reset,

    /** Debug probe (tests + the renderer's debug overlay). */
    debug() {
      return {
        installed, siteId, phase, bay, prepKind, stayBay,
        shutdown: +shutdown.toFixed(3), bayLight: +bayLight.toFixed(3),
        sheeting: +sheeting.toFixed(3), lamps: +lamps.toFixed(3),
        snowCap: +snowCap.toFixed(3), hotCover: +hotCover.toFixed(3),
        stays: +stays.toFixed(3), prepProgress: +prepProgress.toFixed(3),
        arrival: { ...arrival }, signTrial: { ...signTrial },
        quietSweep: { fired: localKey === "PETALS", progress: localKey === "PETALS" ? +approach(0, 1, Math.max(0, lastAtMs - quietSweepAt), TAU_QUIETSWEEP).toFixed(3) : 0 },
        processed: processedIds.size, localKey,
      };
    },
  };
}