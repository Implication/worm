// worm#190 (J5 under #170/#118): the GARDEN storm-and-repair story — local
// cedar weather responses plus the confirmed storm furl / repair chain on the
// lantern walk. Pure module: no THREE, no DOM, no RNG, no system clock — every
// timestamp is injected through observe*/sample(atMs) so unit tests and the
// renderer drive the exact same arithmetic.
//
// TWO STRICTLY SEPARATED LAYERS (worm#181 discipline, GARDEN dialect):
//
//   1. LOCAL layer — short-lived cedar responses driven ONLY by the ambient
//      weather key (observeLocalWeather): wet bark + bead lines under the
//      eaves (RAIN/STORM), snow loading the outer sprays (SNOW/SNOWSTORM),
//      petals catching in the rope (PETALS), pools of amber in the fog
//      (FOG/WETFOG). These NEVER create server state — a local storm by
//      itself cannot produce a permanent server event — and they never
//      duplicate global rain: no precipitation system lives here, only the
//      bounded cedar surfaces the issue names.
//
//   2. SERVER layer — confirmed landmark pose facts ONLY (observePose): the
//      crossing furl under a confirmed storm (phase REPAIRING once the
//      crossing exists), the route-lantern dim and its return gated on the
//      settling arrival, the role arrival that precedes the light (HERO
//      secures a line, KEEPER fits a light timber splice, no actor → a
//      generic worker), the rival's diverted offering leaving an empty hook
//      until a real replacement, and the durable lashed splice on the scar
//      seam (last_scar — persistent across reload, deterministic from the
//      seam id, the SAME branch and sockets before and after).
//
// Parity anchors (mirrors of src/landmark.rs garden_profile + ui/src/data.js,
// pinned by ui/test/garden-storm.test.mjs):
//   - peak fronts: STORM, SNOWSTORM (profile.peak_front) → phase REPAIRING.
//   - prep: SNOW/SNOWSTORM queue the bounded LOAD clearance (profile.prep_for).
//   - stage effects: RAIN speeds BOUGH / halves CRADLE..ROOF; WETFOG holds the
//     high crossing; PETALS marks a ready dedication (profile.stage_effect).
//   - outcome actions: SECURED_HOLD, COMPLETED_REPAIR, STAGE_COMPLETE,
//     RENEWED_SITE, DIVERTED_SHIPMENT, ODD_DETAIL (worm#176 ring, max 4).
//   - bay vocabulary + per-stage home bays (parity: garden_profile().bays).
//   - GARDEN weather roster (parity: THEME_REGISTRY.GARDEN.weatherSupport):
//     weathers outside the roster are documented neutrals — the machine never
//     fabricates a response for weather the theme does not run.
//
// worm#190 differs from the CYBER I4 precedent (works-weather.js) on exactly
// one point the issue mandates: with no eligible actor the arrival settles as
// GENERIC_WORKER (a role-agnostic worker figure), NOT CYBER's BRACE_ONLY (which
// draws nothing). "Match actual outcome keys; generic workers if no actor."
//
// Scenery only: nothing here reads or feeds worm sensors, collision, path,
// scoring, hazard, terrain or progress in any direction. The world owns
// progress; the renderer only shows it.

/**
 * GARDEN's supported weather roster (parity: THEME_REGISTRY.GARDEN.weatherSupport
 * in ui/src/data.js). A local surface fires ONLY for a key in this set that also
 * carries a response kind below — anything else is a documented neutral.
 * @type {readonly string[]}
 */
export const GARDEN_WEATHER_SUPPORT = Object.freeze([
  "RAIN", "PETALS", "CLEAR", "FOG", "WETFOG", "STORM", "SNOW", "SNOWSTORM", "FIREFLIES", "METEORS",
]);

/**
 * The local response kinds this machine can drive (cedar surfaces only — no
 * precipitation, no canopy rebuild). Each maps to a bounded rig surface.
 * @type {readonly string[]}
 */
export const LOCAL_RESPONSE_KINDS = Object.freeze(["wetBark", "snowBend", "petalCatch", "amberPools"]);

/**
 * Arrival roles that precede the route light returning (worm#190 work item 2).
 * GENERIC_WORKER is the issue-mandated no-actor fallback (CYBER's BRACE_ONLY
 * draws nothing; GARDEN shows a role-agnostic worker instead).
 * @type {readonly string[]}
 */
export const ARRIVAL_KINDS = Object.freeze(["SAFETY_LINE", "DIAGONAL_SPLICE", "GENERIC_WORKER"]);

/** Empty-hook states for the rival's diverted offering. @type {readonly string[]} */
export const EMPTY_HOOK_STATES = Object.freeze(["idle", "empty", "replacing", "filled"]);

/**
 * Explicit response table — every WEATHER_REGISTRY entry maps to a scoped,
 * supported response OR a documented neutral. Nothing falls through implicitly.
 * `supported` mirrors GARDEN's weatherSupport roster: an unsupported key never
 * drives a local surface (the theme does not run it). `local` lists the cedar
 * surfaces the key drives; `server` records the profile-owned server effect the
 * key maps to (provenance — the server owns it, this machine only shows it).
 * @type {Readonly<Record<string, {supported:boolean, local:readonly string[], server:string|null, note:string}>>}
 */
export const WEATHER_RESPONSES = Object.freeze({
  // --- GARDEN-supported (parity: weatherSupport) ---------------------------
  CLEAR: {
    supported: true, local: [], server: null,
    note: "clear air — no cedar response; the atmosphere stays with weatherfx",
  },
  RAIN: {
    supported: true, local: ["wetBark"], server: "rain rates BOUGH ×2 and halves CRADLE..ROOF",
    note: "rain wets the bark and beads the eave lines; the server runs the bounded rain rate effects",
  },
  STORM: {
    supported: true, local: ["wetBark"], server: "peak → bounded repair",
    note: "storm wets the cedar; the peak front opens the repair — the crossing furls and the route dims",
  },
  FOG: {
    supported: true, local: ["amberPools"], server: null,
    note: "fog reveals pools of amber under the lantern hooks; dry atmosphere otherwise stays with weatherfx",
  },
  WETFOG: {
    supported: true, local: ["amberPools"], server: "HOLD over the high crossing",
    note: "wet fog reveals the amber pools; the server holds the high crossing (bounded, never a gate)",
  },
  SNOW: {
    supported: true, local: ["snowBend"], server: "LOAD prep (bounded clearance)",
    note: "snow loads the outer sprays; the server queues the bounded LOAD clearance that recedes the load",
  },
  SNOWSTORM: {
    supported: true, local: ["snowBend"], server: "peak → bounded repair + LOAD prep",
    note: "snowstorm loads the sprays and the peak front opens the repair; the LOAD clearance follows",
  },
  PETALS: {
    supported: true, local: ["petalCatch"], server: "MARK a ready dedication",
    note: "petals catch in the rope; the server marks a ready dedication (a celebration, never a gate)",
  },
  FIREFLIES: {
    supported: true, local: [], server: null,
    note: "firefly night — the garden's own light show stays with weatherfx / the J1 living rig; no cedar response here",
  },
  METEORS: {
    supported: true, local: [], server: null,
    note: "jade meteor night — the theme-native styling stays with weatherfx; no cedar response here",
  },
  // --- NOT in the GARDEN roster (parity: weatherSupport gates these off) ----
  HURRICANE: {
    supported: false, local: [], server: null,
    note: "outside GARDEN's roster (weatherSupport gates it off) — no response; the theme never runs it",
  },
  EERIE: {
    supported: false, local: [], server: null,
    note: "outside GARDEN's roster — no response; the theme never runs it",
  },
  LAVARAIN: {
    supported: false, local: [], server: null,
    note: "outside GARDEN's roster — no response; the theme never runs it",
  },
  EMBERFALL: {
    supported: false, local: [], server: null,
    note: "outside GARDEN's roster — no response; the theme never runs it",
  },
  AURORA: {
    supported: false, local: [], server: null,
    note: "outside GARDEN's roster — no response; the theme never runs it",
  },
  ASHFALL: {
    supported: false, local: [], server: null,
    note: "outside GARDEN's roster — no response; the theme never runs it",
  },
});

// Easing time constants (ms). reduced-motion collapses them (no sustained motion).
const TAU_FURL = 320;        // the crossing folds / unfolds
const TAU_BAYLIGHT = 400;    // the route lanterns dim / return
const TAU_WETBARK = 200;     // wet bark + bead lines appear / dry
const TAU_SNOWBEND = 270;    // snow load builds / recedes (slower — a load)
const TAU_PETALCATCH = 350;  // petals settle into the rope
const TAU_AMBERPOOLS = 300;  // amber pools emerge in the fog
const TAU_PREP = 270;        // the bounded LOAD clearance progress
const ARRIVAL_MS = 2400;     // fixed-duration arrival settle (one-shot, collapses under reduced motion)
const REPLACE_MS = 1600;     // fixed-duration empty-hook replacement (one-shot)
const TAU_RM = 70;           // reduced-motion: collapse every ease
const DT_MAX = 400;          // parity: garden-sequence sample dt cap
const CROSSING_STAGE = 3;    // parity: GARDEN_STAGE_INDEX.CROSSING (the crossing must exist to furl)
const CHOCHIN_COUNT = 7;     // parity: lantern-light installation has seven chochin bodies

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Deterministic 64-bit mix (splitmix64 finalizer) — parity: works-weather.js. */
function mix64(x) {
  let z = (x + 0x9e3779b97f4a7c15) | 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  return (z ^ (z >>> 16)) >>> 0;
}
/** FNV-1a string hash → uint32. Deterministic placement seeds. */
function hashStr(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * @typedef {Object} GardenStormSample
 * @property {boolean} active
 * @property {string|null} siteId
 * @property {number} cycle
 * @property {number} revision
 * @property {string} phase
 * @property {number} stageIdx        confirmed stage index (-1 until a parity-checked pose lands)
 * @property {string|null} bay        affected bay (validated against the wire vocabulary) or null
 * @property {readonly string[]} bays the site's named-bay vocabulary (provenance)
 * @property {string} renewedModule   the module renewed this cycle (provenance, "" when none)
 * @property {number} furl            eased crossing furl [0,1] (1 = the span folds under a confirmed storm)
 * @property {number} bayLight        eased route-lantern light [0,1] (0 = storm-dark / arrival pending)
 * @property {number} wetBark         eased local wet-bark + bead-line surface [0,1]
 * @property {number} snowBend        eased local snow load on the outer sprays [0,1] (LOAD prep recedes it)
 * @property {number} petalCatch      eased local petals-caught-in-the-rope surface [0,1]
 * @property {number} amberPools      eased local fog-revealed amber pools [0,1]
 * @property {string|null} prepKind   "LOAD" | null — the bounded server prep in flight
 * @property {number} prepProgress    eased server prep progress [0,1] (0 when none)
 * @property {{visible:boolean, id:string, weather:string, bay:string, seam:string, seed:number}} brace the durable lashed splice (persistent across reload)
 * @property {{fired:boolean, kind:string, archetype:string, outcomeId:string, progress:number, complete:boolean}} arrival the role that arrives before the light returns
 * @property {{state:string, chochin:number, outcomeId:string, progress:number}} emptyHook the rival's diverted offering (an empty hook until a real replacement)
 */

/**
 * Create one GARDEN storm-and-repair response machine.
 * @param {{seed?:number, reducedMotion?:() => boolean}} [opts]
 */
export function createGardenStorm(opts = {}) {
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
  let arrival = { fired: false, kind: "GENERIC_WORKER", archetype: "", outcomeId: "", start: 0, progress: 0, complete: false };
  /** @type {{state:string,chochin:number,outcomeId:string,start:number,progress:number}} */
  let emptyHook = { state: "idle", chochin: -1, outcomeId: "", start: 0, progress: 0 };

  // --- eased continuous surfaces --------------------------------------------
  let furl = 0, bayLight = 0;
  let wetBark = 0, snowBend = 0, petalCatch = 0, amberPools = 0, prepProgress = 0;

  // --- last observed pose-derived facts + targets ---------------------------
  let cycle = 0, revision = 0, phase = "WORKING", stageIdx = -1;
  let bay = null;
  /** @type {readonly string[]} */
  let bays = [];
  let renewedModule = "";
  let prepKind = null;
  let prepTarget = 0;          // server prep progress target [0,1]
  let furlTarget = 0;          // 1 while a confirmed storm has the crossing up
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
    arrival = { fired: false, kind: "GENERIC_WORKER", archetype: "", outcomeId: "", start: 0, progress: 0, complete: false };
    emptyHook = { state: "idle", chochin: -1, outcomeId: "", start: 0, progress: 0 };
  }

  /** Drop everything (theme/mode retirement, or a world switch). */
  function reset() {
    installed = false;
    siteId = null;
    lastPose = null;
    processedIds = new Set();
    lastProcessedRevision = 0;
    arrival = { fired: false, kind: "GENERIC_WORKER", archetype: "", outcomeId: "", start: 0, progress: 0, complete: false };
    emptyHook = { state: "idle", chochin: -1, outcomeId: "", start: 0, progress: 0 };
    furl = 0; bayLight = 0;
    wetBark = 0; snowBend = 0; petalCatch = 0; amberPools = 0; prepProgress = 0;
    cycle = 0; revision = 0; phase = "WORKING"; stageIdx = -1;
    bay = null; bays = []; renewedModule = ""; prepKind = null; prepTarget = 0;
    furlTarget = 0;
    lastAtMs = 0;
    localKey = null;
    brace = { visible: false, id: "", weather: "", bay: "", seam: "", seed: 0 };
    prevScarId = "";
  }

  /** Does the current local key drive the given response kind? */
  function localHas(kind) {
    if (!localKey) return false;
    const entry = WEATHER_RESPONSES[localKey];
    return !!(entry && entry.supported && entry.local.includes(kind));
  }

  /**
   * Pick the deterministic empty hook for a diverted offering: a chochin index
   * (0..6) hashed from the outcome id, salted by the world seed (never RNG).
   * The SAME diversion always empties the SAME hook (recognizable, stable).
   * @param {string} outcomeId
   */
  function pickEmptyHook(outcomeId) {
    // `>>> 0` is REQUIRED: `^` yields a signed int32, and a negative value would
    // make `% CHOCHIN_COUNT` negative → a bogus index.
    return ((hashStr(outcomeId) ^ mix64(seed)) >>> 0) % CHOCHIN_COUNT;
  }

  /**
   * Resolve the arrival role for a clearance from the outcome ring. The arrival
   * outcome is recorded at the SAME revision the scar was assigned (both at
   * repair completion), so it is pinned to `scarRevision` — a stale
   * COMPLETED_REPAIR from an earlier clearance is never replayed. HERO secures
   * a line, KEEPER fits a light timber splice; anything else (no eligible cast,
   * ANOMALY's OddDetail override, VILLAIN) settles as GENERIC_WORKER — the
   * issue-mandated role-agnostic fallback (worm#190: "generic workers if no
   * actor"). Never fabricates a NAMED role the server did not record.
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
          : "GENERIC_WORKER";
        return { kind, archetype, outcomeId: typeof o.id === "string" ? o.id : "" };
      }
    }
    return { kind: "GENERIC_WORKER", archetype: "", outcomeId: "" };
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
      const st = pose.stage;
      stageIdx = st && Number.isInteger(st.index) && st.index >= 0 && st.index <= 5 ? st.index : -1;
      bays = Array.isArray(pose.bays) ? pose.bays.filter((b) => typeof b === "string" && b) : [];
      renewedModule = typeof pose.renewed_module === "string" ? pose.renewed_module : "";

      // The affected bay: prefer the consolidated `affected.bay`, fall back to
      // the repair bay / scar bay, and only accept a bay the wire named.
      const affectedBay = pose.affected && typeof pose.affected.bay === "string" ? pose.affected.bay : "";
      const repairBay = pose.repair && typeof pose.repair.bay === "string" ? pose.repair.bay : "";
      const scarBay = pose.last_scar && typeof pose.last_scar.bay === "string" ? pose.last_scar.bay : "";
      const candidate = affectedBay || repairBay || scarBay;
      bay = candidate && (bays.length === 0 || bays.includes(candidate)) ? candidate : null;

      // --- durable lashed splice (persistent server scar) ---------------------
      const scar = pose.last_scar && typeof pose.last_scar === "object" ? pose.last_scar : null;
      const scarId = scar && typeof scar.id === "string" ? scar.id : "";
      const scarRevision = scar && Number.isFinite(+scar.revision) ? +scar.revision : 0;
      if (scar && scarId) {
        const seam = typeof scar.seam === "string" ? scar.seam : "";
        const scarBayName = typeof scar.bay === "string" && scar.bay ? scar.bay : (bay || "");
        brace = {
          visible: true,
          id: scarId,
          weather: typeof scar.weather === "string" ? scar.weather : "",
          bay: scarBayName,
          seam,
          // Deterministic from the seam id alone → the SAME splice after a reload
          // (recognizable), with no local RNG.
          seed: mix64(hashStr(seam || scarId)),
        };
      } else {
        brace = { visible: false, id: "", weather: "", bay: "", seam: "", seed: 0 };
      }

      // --- bounded server prep (GARDEN: LOAD = the snow-load clearance) -------
      const prep = pose.prep && typeof pose.prep === "object" ? pose.prep : null;
      prepKind = prep && prep.kind === "LOAD" ? "LOAD" : null;
      prepTarget = prep && Number.isFinite(+prep.target_ms) && +prep.target_ms > 0
        ? clamp01((Number.isFinite(+prep.ms_done) ? +prep.ms_done : 0) / +prep.target_ms)
        : 0;

      // --- furl target: a confirmed storm folds the crossing ------------------
      // The crossing is the exposed span (landmark.rs: "the high crossing is the
      // exposed span"). It furls under ANY confirmed storm once it exists
      // (stage >= CROSSING); the durable splice still anchors to the actual
      // scar bay, so a storm repairing a different bay folds the span AND splices
      // the named bay — both honest about the server state.
      furlTarget = phase === "REPAIRING" && stageIdx >= CROSSING_STAGE ? 1 : 0;

      const outcomes = Array.isArray(pose.recent_outcomes) ? pose.recent_outcomes : [];
      const events = {};

      if (siteChanged) {
        // Re-hydrate: process the ring SILENTLY (no replay) and initialize the
        // latches from the server's own state. A returning observer sees the
        // aftermath, not a re-run.
        for (const o of outcomes) {
          if (o && typeof o.id === "string" && typeof o.action === "string") {
            processedIds.add(o.id);
            if (Number.isFinite(+o.revision)) lastProcessedRevision = Math.max(lastProcessedRevision, +o.revision);
          }
        }
        // Brace already placed → arrival already complete → light on.
        if (brace.visible) {
          const a = resolveArrival(outcomes, scarRevision);
          arrival = { fired: true, kind: a.kind, archetype: a.archetype, outcomeId: a.outcomeId, start: t, progress: 1, complete: true };
        }
        // Empty hook reflects the latest recorded outcome (no animation).
        const latest = outcomes.length > 0 ? outcomes[outcomes.length - 1] : null;
        if (latest && latest.action === "DIVERTED_SHIPMENT" && (Number.isFinite(+latest.delay_ms) ? +latest.delay_ms : 0) > 0) {
          emptyHook = {
            state: "empty", chochin: pickEmptyHook(latest.id), outcomeId: latest.id,
            start: t, progress: 0,
          };
        } else if (latest) {
          emptyHook = { state: "filled", chochin: -1, outcomeId: latest.id, start: t, progress: 1 };
        } else {
          emptyHook = { state: "idle", chochin: -1, outcomeId: "", start: t, progress: 0 };
        }
        // Snap every eased surface to its target on install (no load-in storm).
        prevScarId = scarId;
        lastPose = pose;
        lastAtMs = t;
        furl = furlTarget;
        // Snap to the SAME target sample() eases toward, so a re-hydrating
        // observer never sees a load-in ease: a working site is lit, a
        // shutting-down site is dark, and a mid-clearance arrival (light not yet
        // returned) stays dark. Parity: the bayLightTarget formula below.
        bayLight = phase === "REPAIRING" ? 0 : (arrival.fired && !arrival.complete ? 0 : 1);
        wetBark = localHas("wetBark") ? 1 : 0;
        snowBend = Math.max(prepKind === "LOAD" ? clamp01(1 - prepTarget) : 0, localHas("snowBend") ? 0.6 : 0);
        petalCatch = localHas("petalCatch") ? 1 : 0;
        amberPools = localHas("amberPools") ? 1 : 0;
        prepProgress = prepTarget;
        events.snapped = true;
        events.siteChanged = true;
        return events;
      }

      // --- live transition: fire one-shot events -----------------------------
      // Process only genuinely NEW outcomes (unseen id, revision past the
      // watermark) — stale event IDs and re-polled rings are ignored. This is
      // the "stale hooks" guard: an old diversion can never re-empty a hook.
      for (const o of outcomes) {
        if (!o || typeof o !== "object" || typeof o.id !== "string") continue;
        if (processedIds.has(o.id)) continue;
        const oRev = Number.isFinite(+o.revision) ? +o.revision : 0;
        if (lastProcessedRevision > 0 && oRev <= lastProcessedRevision) continue; // stale
        processedIds.add(o.id);
        lastProcessedRevision = Math.max(lastProcessedRevision, oRev);

        if (o.action === "DIVERTED_SHIPMENT" && (Number.isFinite(+o.delay_ms) ? +o.delay_ms : 0) > 0) {
          // Rival diversion: the offering is misdirected — its hook stands empty.
          emptyHook = {
            state: "empty", chochin: pickEmptyHook(o.id), outcomeId: o.id,
            start: t, progress: 0,
          };
          events.diverted = true;
        } else {
          // A real delivery / replacement. If a hook is empty, replace it visibly;
          // else the route simply keeps its lights.
          const replacing = emptyHook.state === "empty";
          emptyHook = {
            state: replacing ? "replacing" : "filled",
            chochin: replacing ? emptyHook.chochin : -1,
            outcomeId: o.id,
            start: t,
            progress: replacing ? 0 : 1,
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
     * drives ONLY the short-lived cedar surfaces; it can never create a scar or
     * a server event, because damage is exclusively the server's repair state.
     * Records the key + the easing happens in sample(), so there is no double
     * integration and a front change never persists.
     * @param {string|null} key WEATHER_REGISTRY key (or null for clear/unknown)
     * @param {number} atMs renderer clock (ms)
     */
    observeLocalWeather(key, atMs = 0) {
      const now = Number.isFinite(+atMs) ? +atMs : 0;
      const next = typeof key === "string" && Object.prototype.hasOwnProperty.call(WEATHER_RESPONSES, key) ? key : null;
      if (next !== localKey) {
        localKey = next;
      }
      void now; // the ambient clock is owned by sample(); observing only records the key
    },

    /**
     * Ease every surface toward its target and return the frozen scene state
     * for the per-frame consumer. Owns the easing clock (dt since the last
     * sample), so a harness that advances the clock and calls sample alone
     * converges. Pure read of the latches; mutates only the eased values.
     * @param {number} atMs renderer clock (ms) — easing + ambient only
     * @returns {Readonly<GardenStormSample>}
     */
    sample(atMs = 0) {
      const t = Number.isFinite(+atMs) ? +atMs : 0;
      if (!installed) {
        return Object.freeze({
          active: false, siteId: null, cycle: 0, revision: 0, phase: "WORKING", stageIdx: -1,
          bay: null, bays: Object.freeze([]), renewedModule: "",
          furl: 0, bayLight: 0, wetBark: 0, snowBend: 0, petalCatch: 0, amberPools: 0,
          prepKind: null, prepProgress: 0,
          brace: Object.freeze({ visible: false, id: "", weather: "", bay: "", seam: "", seed: 0 }),
          arrival: Object.freeze({ fired: false, kind: "GENERIC_WORKER", archetype: "", outcomeId: "", progress: 0, complete: false }),
          emptyHook: Object.freeze({ state: "idle", chochin: -1, outcomeId: "", progress: 0 }),
        });
      }
      const dt = Math.max(0, Math.min(DT_MAX, t - lastAtMs));
      lastAtMs = t;

      // Combined snow-load target: the server LOAD prep (persistent, recedes with
      // progress) OR the local transient deposit (fades when the weather clears).
      const snowTarget = Math.max(prepKind === "LOAD" ? clamp01(1 - prepTarget) : 0, localHas("snowBend") ? 0.6 : 0);
      const wetTarget = localHas("wetBark") ? 1 : 0;
      const petalTarget = localHas("petalCatch") ? 1 : 0;
      const amberTarget = localHas("amberPools") ? 1 : 0;
      // The route light returns only after a fired arrival has settled (and never
      // during a confirmed storm).
      const bayLightTarget = phase === "REPAIRING" ? 0 : (arrival.fired && !arrival.complete ? 0 : 1);

      furl = approach(furl, furlTarget, dt, TAU_FURL);
      bayLight = approach(bayLight, bayLightTarget, dt, TAU_BAYLIGHT);
      wetBark = approach(wetBark, wetTarget, dt, TAU_WETBARK);
      snowBend = approach(snowBend, snowTarget, dt, TAU_SNOWBEND);
      petalCatch = approach(petalCatch, petalTarget, dt, TAU_PETALCATCH);
      amberPools = approach(amberPools, amberTarget, dt, TAU_AMBERPOOLS);
      prepProgress = approach(prepProgress, prepTarget, dt, TAU_PREP);

      // Arrival settle (one-shot per clearance) — precedes the light. A FIXED
      // duration (not an asymptotic ease) so completion is deterministic and
      // collapses instantly under reduced motion.
      if (arrival.fired && !arrival.complete) {
        const u = reduced() ? 1 : clamp01((t - arrival.start) / ARRIVAL_MS);
        arrival.progress = u;
        if (u >= 1) arrival.complete = true;
      }
      // Empty-hook replacement (empty → filled on the next real delivery),
      // likewise a fixed-duration one-shot.
      if (emptyHook.state === "replacing") {
        const u = reduced() ? 1 : clamp01((t - emptyHook.start) / REPLACE_MS);
        emptyHook.progress = u;
        if (u >= 1) {
          emptyHook.progress = 1;
          emptyHook.state = "filled";
          emptyHook.chochin = -1;
        }
      }

      return Object.freeze({
        active: true,
        siteId,
        cycle,
        revision,
        phase,
        stageIdx,
        bay,
        bays: Object.freeze([...bays]),
        renewedModule,
        furl: clamp01(furl),
        bayLight: clamp01(bayLight),
        wetBark: clamp01(wetBark),
        snowBend: clamp01(snowBend),
        petalCatch: clamp01(petalCatch),
        amberPools: clamp01(amberPools),
        prepKind,
        prepProgress: clamp01(prepProgress),
        brace: Object.freeze({ ...brace }),
        arrival: Object.freeze({
          fired: arrival.fired, kind: arrival.kind, archetype: arrival.archetype,
          outcomeId: arrival.outcomeId, progress: clamp01(arrival.progress), complete: arrival.complete,
        }),
        emptyHook: Object.freeze({
          state: emptyHook.state, chochin: emptyHook.chochin,
          outcomeId: emptyHook.outcomeId, progress: clamp01(emptyHook.progress),
        }),
      });
    },

    /** Drop all state (theme/mode retirement, or a world switch). */
    reset,

    /** Debug probe (tests + the renderer's debug overlay). */
    debug() {
      return {
        installed, siteId, phase, stageIdx, bay, prepKind,
        furl: +furl.toFixed(3), bayLight: +bayLight.toFixed(3),
        wetBark: +wetBark.toFixed(3), snowBend: +snowBend.toFixed(3),
        petalCatch: +petalCatch.toFixed(3), amberPools: +amberPools.toFixed(3),
        prepProgress: +prepProgress.toFixed(3),
        arrival: { ...arrival }, emptyHook: { ...emptyHook },
        brace: { ...brace },
        processed: processedIds.size, localKey,
      };
    },
  };
}