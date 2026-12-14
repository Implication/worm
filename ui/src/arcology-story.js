// CYBER arcology construction story (worm#266 P3) — a PURE state machine that
// turns the server's already-confirmed `living.landmark` project into the
// bounded visual story of the monumental arcology: readable hoist/load
// placement, permanent installed sections, work lighting, the
// skeletal->occupied transition, and confirmed shutdown/repair with a lasting
// brace/scar on a named architectural bay.
//
// ---------------------------------------------------------------------------
// WORK ITEM 1 — THE DOCUMENTED MAPPING (confirmed server state -> arcology art)
// ---------------------------------------------------------------------------
// IDENTITY (one authoritative project, no second one):
//   The arcology is an ADDITIONAL VISUAL PRESENTATION of the SAME confirmed
//   server project the Night Shift worksite already consumes — the read-only
//   `living.landmark` block for (CYBER, seed), whose `site_id` is
//   `cyber:<seed>` (landmark-view.js `landmarkSiteId`). This module consumes
//   the SAME frozen LandmarkPose that rigs/cyber-works.js reads through
//   `game.landmarkView.pose()`; it never duplicates the snapshot, never opens
//   a second project, and never advances work itself. Separate authoritative
//   identities would need an owner-approved scope decision (epic #263 scope
//   contract) — none is created here, so none is needed. The story keeps its
//   OWN bounded presentation state (this module); the server remains the sole
//   source of durable progress.
//
// STAGES -> TIERS (large silhouette changes; parity: cyber_profile().stages):
//   The server confirms a stage ladder FOUNDATION / CORES / BRIDGE_LIFT /
//   GLAZING / CROWN_TEST (index 0..4) + an occupied HOLDING phase. The
//   approved P1/P2 art has THREE silhouette poses (early / active /
//   near-complete). The sticky mapping (ARC_STAGE_TIER) is:
//     FOUNDATION(0)   -> early(0)
//     CORES(1)        -> active(1)
//     BRIDGE_LIFT(2)  -> active(1)
//     GLAZING(3)      -> near-complete(2)
//     CROWN_TEST(4)   -> near-complete(2)
//   A continuous confirmed fraction tierF = stageIdx + stageFrac (never
//   decreases) carries the WITHIN-tier progress; the discrete tier is read
//   from tierF thresholds (<1 early, <3 active, >=3 near-complete). Renewals
//   keep the completed envelope (tierF/seat are sticky per site), so a later
//   cycle never un-builds the silhouette — it only re-animates activity.
//
// REVISIONS / PIECES (monotonicity; parity: works-sequence.js observe gate):
//   (revision, pieces) is a monotonic pair — a backwards pair is stale and
//   never moves the site backwards (defense in depth; the H3 lane already
//   gates stale). Pieces are the durable installations; tierF/seatConfirmed
//   are sticky maxima so a skipped or replayed stage can never regress.
//
// BAYS -> ARCHITECTURAL FEATURES (named-bay vocabulary; parity:
//   cyber_profile().bays). The server names a bay per stage home + per repair/
//   scar; each maps to ONE authored architectural feature of the massing so a
//   confirmed fact lands on readable geometry (ARC_BAY_FEATURES):
//     WORK_DECK   -> the plinth deck staging (front-step deck)
//     CORE_WEST   -> the west tower (completed mass + cap)
//     CORE_EAST   -> the east tower skeletal frame (clad band + plates)
//     BRIDGE_SPAN -> the east-tower span seat (the hoist's installed section)
//     GLAZING     -> the spire step-2 glazed face
//     CROWN       -> the skeletal crown cage
//
// HOIST (readable load placement; parity: works-sequence.js LIFT_BEAT):
//   The confirmed BRIDGE_LIFT in-stage fraction IS the hoist fraction (the
//   piece is a single 720u delivery). ARC_HOIST_BEAT reuses the proven
//   LIFT_BEAT reading. The load rides a bounded beat path (signal -> tension
//   -> lift -> travel -> descent -> lock -> retract) from the deck staging
//   yard to the east-tower span seat; seat confirmation (descentEnd, or any
//   later stage) is STICKY and the seated load is a PERMANENT installed
//   section. The cable/hook are the story's own (the static crane tableau is
//   left exactly as authored — see rigs/arcology.js).
//
// WEATHER BOUNDARY (operator directive, grounded in worm#274):
//   This module reads ONLY the confirmed landmark pose. It NEVER reads local
//   weather, NEVER draws a transient weather surface, and NEVER gates any
//   animation on a weather front or the rain baseline — construction progress,
//   work lighting and the skeletal->occupied transition are always visible
//   from confirmed state alone. Shutdown/repair/brace render ONLY from
//   server-confirmed REPAIRING phase / last_scar state (durable facts), so
//   weather can never fabricate damage here and the story never waits on a
//   front that rarely lands. Worm motion never advances work (pose-driven).
//
// VISIBILITY CADENCE (operator directive, grounded in worm#274):
//   Presentation is driven by the CONTINUOUS confirmed fraction (tierF advances
//   at the server's work rate), not only the ~3-min piece landings: bay
//   lighting grows continuously with tierF (sticky/permanent, front-loaded onto
//   the early-tier faces first), and bounded ambient beats (crew-beat work
//   light, welding glint) run between piece events — so a normal observation
//   window shows change even while the server cadence is slow. The heavy bay
//   growth lands EARLY (the tier-ordered face buffer lights base-massing bays
//   first), matching "make events happen sooner if there's too little
//   material". Accelerating the server's discrete cadence itself is worm#274's
//   scope (server-side); this presentation is visibly alive at the current
//   cadence and benefits from #274 without blocking on it.
//
// SNAP SEMANTICS (work item 4): first hydration, a world/seed change and a
//   return/late hydration all SNAP to the current confirmed construction —
//   never an arrival ease and never a replay of past installations or missed
//   one-shots. Stale arrival/repair effects reset by world/project identity
//   (site_id change resets the whole machine).
//
// Determinism: every ambient offset is seeded (splitmix64 mix of the world
// seed) — no system RNG. Every timestamp is the caller's injected clock.
import {
  WORKS_STAGE_NAMES, WORKS_STAGE_INDEX, WORKS_PHASES, WORKS_BAYS,
  WORKS_STAGE_BAYS, LIFT_BEAT,
} from "./works-sequence.js";

/** The three approved silhouette poses (parity: ARC_STAGES in arcology.js). */
export const ARC_TIERS = Object.freeze(["early", "active", "near-complete"]);
/** stageIdx -> tier index (sticky silhouette mapping; see the header table). */
export const ARC_STAGE_TIER = Object.freeze([0, 1, 1, 2, 2]);
/** tierF thresholds: <1 early, <3 active, >=3 near-complete. */
export const ARC_TIER_F_ACTIVE = 1;
export const ARC_TIER_F_NEAR = 3;
/** A full cycle is five stage-fractions of confirmed work (tierF 0..5). */
export const ARC_TIER_F_FULL = 5;

/**
 * Named-bay vocabulary -> ONE authored architectural feature each, with an
 * art-local anchor (group origin = plinth top, local y=0) so a confirmed
 * repair/scar/work-light lands on readable geometry. Derivation: west tower
 * south face (z 4.6), east-tower clad band south face (z -0.4), the east-tower
 * span seat on plate-4 (top 7.61), spire step-2 south face (z 2.3), the crown
 * cage, and the front-step deck. Documented per work item 1.
 * @type {Readonly<Record<string, {key:string, anchor:{x:number,y:number,z:number}}>>}
 */
export const ARC_BAY_FEATURES = Object.freeze({
  WORK_DECK: { key: "deck", anchor: { x: 0, y: 0.75, z: 4.6 } },
  CORE_WEST: { key: "westTower", anchor: { x: -5, y: 4.5, z: 4.75 } },
  CORE_EAST: { key: "eastTower", anchor: { x: 4.6, y: 4.9, z: -0.3 } },
  BRIDGE_SPAN: { key: "spanSeat", anchor: { x: 3.6, y: 7.9, z: -1.6 } },
  GLAZING: { key: "spireFace", anchor: { x: -1.5, y: 8.5, z: 2.4 } },
  CROWN: { key: "crownCage", anchor: { x: -1.5, y: 19.9, z: -0.5 } },
});

/**
 * The hoist geometry contract (art-local; derived from the authored crane-2 +
 * east-tower parts in arcology.js — see the header "HOIST" note). The load is
 * a flat panel staged at the deck yard, hoisted to a travel altitude, traversed
 * over the east-tower span seat and lowered onto plate-4 (top 7.61). The cable
 * hangs from the crane-2 jib plane (10.65, parity: the static crane2-cable top)
 * with the trolley tracking the load x/z (parity: rigs/cyber-works.js cable).
 */
export const ARC_HOIST = Object.freeze({
  yard: { x: 4.8, y: 0.07, z: 1.6 },     // deck staging under the jib: east of wing-a (x<=4.4), west of the mast (x>=5.22)
  hoverY: 9.5,                            // travel altitude (clears every roofline below, under the jib)
  seat: { x: 3.6, y: 7.68, z: -1.6 },    // east-tower plate-4 top (7.61) + half the panel
  hookRest: { x: 3.9, y: 9.13, z: 1.6 }, // the static crane-2 hook rest (retract blend target)
  cableTopY: 10.66,                       // crane-2 jib underside plane (static crane2-cable bottom)
  jib: { x0: 2.1, x1: 5.7, y: 10.66, z: 1.6 },
  loadSize: { sx: 1.6, sy: 0.14, sz: 1.1 },
  liftGap: 0.2,                           // hook block hover above the slung load
  tiltMax: 0.12,                          // out-of-level hang during the hoist (rad)
});
/** Bounded hoist beats — the proven LIFT_BEAT reading of the same fraction. */
export const ARC_HOIST_BEAT = LIFT_BEAT;
/** One-shot amber "powering on" flourish on the occupied transition (ms). */
export const ARC_OCCUPY_FX_MS = 5200;
/** Bounded amber window-quads in the powering-on pool (owner: amber is the transient flourish). */
export const ARC_OCCUPY_POOL = 16;
/** Crew-beat fallback when a pose omits crew_beat (parity: server 15s cadence). */
export const ARC_CREW_BEAT_FALLBACK_MS = 15000;

/** Deterministic 64-bit mix (splitmix64 finalizer) — parity: works-sequence.js. */
function mix64(x) {
  let z = (x + 0x9e3779b97f4a7c15) | 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  return (z ^ (z >>> 16)) >>> 0;
}
/** Seeded offset in [0,1) — deterministic; never the system RNG. */
function seededOffset(seed, i) {
  return (mix64(Math.imul(seed | 0, 2654435761) ^ Math.imul(i + 1, 0x9e3779b9)) % 100000) / 100000;
}
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * t;

/** tierF -> discrete tier index (sticky silhouette read). */
export function arcologyTierOf(tierF) {
  if (tierF < ARC_TIER_F_ACTIVE) return 0;
  if (tierF < ARC_TIER_F_NEAR) return 1;
  return 2;
}

/**
 * Continuous bay-lighting fraction [0,1] from the confirmed tierF. Monotonic
 * (tierF never decreases) and front-loaded onto the early-tier faces by the
 * rig's tier-ordered buffer, so the sparse early site is the most visibly
 * active (operator directive). Pure: the rig maps this onto its instanced bays.
 * @param {number} tierF confirmed continuous fraction [0,5]
 * @returns {number} [0,1]
 */
export function arcologyBayFrac(tierF) {
  return clamp01(tierF / ARC_TIER_F_FULL);
}

/**
 * Create the arcology construction story machine.
 * @param {{seed:number, reducedMotion?:() => boolean}} opts world seed (for
 *   deterministic ambient offsets) + the reduced-motion predicate
 */
export function createArcologyStory(opts) {
  const seed = Number.isFinite(+opts.seed) ? Math.floor(+opts.seed) : 0;
  const reduced = typeof opts.reducedMotion === "function" ? opts.reducedMotion : () => false;
  // Seeded ambient offsets (deterministic; no system RNG).
  const beatOff = seededOffset(seed, 0);
  const glintOff = seededOffset(seed, 1);
  const swayOff = seededOffset(seed, 2);

  /** True until the next observed pose must snap (first pose / new site). */
  let needSnap = true;

  // ---- confirmed state (from poses) ---------------------------------------
  let siteId = null;
  let cycle = 1;
  let phase = "WORKING";
  let stageIdx = -1;
  let stageName = null;
  let stageFrac = 0;
  let pieces = 0;
  let revision = 0;
  let crewBeatMs = ARC_CREW_BEAT_FALLBACK_MS;
  let lastPose = null;
  let lastRev = -1;
  let lastPiecesSeen = -1;

  // ---- sticky per-site facts (the envelope never un-builds) ----------------
  let tierF = 0;              // continuous confirmed fraction (monotonic)
  let liftF = 0;              // monotonic hoist fraction within the lift cycle
  let seatConfirmed = false;  // the span-seat load is installed (permanent)
  let occupied = false;       // HOLDING phase observed
  let scarId = null;          // last_scar identity (durable brace)
  let scarBay = "";
  let scarSeam = "";

  // ---- one-shot / transient facts ------------------------------------------
  let occupyFxFired = false;  // powering-on flourish already run for this hold
  let occupyFxStart = 0;
  // Bounded debug counters (numeric only; no growing structures).
  const counters = { observed: 0, applied: 0, rejected: 0, stale: 0, duplicates: 0, snaps: 0, siteChanges: 0 };

  // ---- eased visuals -------------------------------------------------------
  const S = {
    active: false, siteId: null, cycle: 1, phase: "WORKING",
    stageIdx: -1, stageName: null, stageFrac: 0, pieces: 0, revision: 0,
    tierIdx: 0, tierName: "early", tierF: 0, bayFrac: 0,
    hoist: { visible: false, x: 0, y: 0, z: 0, tilt: 0, cableBottom: 0, slack: 0, hookLight: 0.45, installed: false },
    workLight: { visible: false, bay: null, feature: null, x: 0, y: 0, z: 0, intensity: 0 },
    shutdown: false,
    repair: { visible: false, bay: null, feature: null, x: 0, y: 0, z: 0, frac: 0 },
    scar: { visible: false, bay: null, feature: null, x: 0, y: 0, z: 0, seam: "", id: null },
    occupied: false,
    occupyFx: { visible: false, progress: 0 },
    beatPhase: 0, glintPhase: 0, swayPhase: 0,
  };
  // Eased channels + their targets (recomputed on every confirmed pose).
  let eHx = ARC_HOIST.yard.x, eHy = ARC_HOIST.yard.y, eHz = ARC_HOIST.yard.z, eTilt = 0;
  let eCableBottom = ARC_HOIST.hookRest.y, eSlack = 0, eHookLight = 0.45;
  let eBayFrac = 0, eLightIntensity = 0, eRepairFrac = 0;
  let tHx = ARC_HOIST.yard.x, tHy = ARC_HOIST.yard.y, tHz = ARC_HOIST.yard.z, tTilt = 0;
  let tCableBottom = ARC_HOIST.hookRest.y, tSlack = 0, tHookLight = 0.45;
  let tBayFrac = 0, tLightIntensity = 0, tRepairFrac = 0;
  let tLightAnchor = { x: 0, y: 0, z: 0 };
  let tLightBay = null, tLightFeature = null;
  let lastAtMs = 0;

  const TAU = { hoistXZ: 520, hoistY: 480, tilt: 420, cable: 420, light: 320, bay: 900, repair: 600 };
  const TAU_RM = 70;
  const approach = (e, t, dt, tau) => e + (t - e) * (1 - Math.exp(-dt / (reduced() ? TAU_RM : tau)));

  function snapToTargets() {
    eHx = tHx; eHy = tHy; eHz = tHz; eTilt = tTilt;
    eCableBottom = tCableBottom; eSlack = tSlack; eHookLight = tHookLight;
    eBayFrac = tBayFrac; eLightIntensity = tLightIntensity; eRepairFrac = tRepairFrac;
  }

  function resetSite() {
    siteId = null; cycle = 1; phase = "WORKING"; stageIdx = -1; stageName = null;
    stageFrac = 0; pieces = 0; revision = 0; crewBeatMs = ARC_CREW_BEAT_FALLBACK_MS;
    lastPose = null; lastRev = -1; lastPiecesSeen = -1;
    tierF = 0; liftF = 0; seatConfirmed = false; occupied = false;
    scarId = null; scarBay = ""; scarSeam = "";
    occupyFxFired = false; occupyFxStart = 0;
    tHx = ARC_HOIST.yard.x; tHy = ARC_HOIST.yard.y; tHz = ARC_HOIST.yard.z; tTilt = 0;
    tCableBottom = ARC_HOIST.hookRest.y; tSlack = 0; tHookLight = 0.45;
    tBayFrac = 0; tLightIntensity = 0; tRepairFrac = 0;
    tLightAnchor = { x: 0, y: 0, z: 0 }; tLightBay = null; tLightFeature = null;
    eHx = tHx; eHy = tHy; eHz = tHz; eTilt = tTilt;
    eCableBottom = tCableBottom; eSlack = tSlack; eHookLight = tHookLight;
    eBayFrac = 0; eLightIntensity = 0; eRepairFrac = 0;
    lastAtMs = 0;
    S.active = false; S.siteId = null;
    S.occupied = false; S.occupyFx.visible = false; S.occupyFx.progress = 0;
    S.hoist.visible = false; S.hoist.installed = false;
    S.workLight.visible = false; S.repair.visible = false; S.scar.visible = false;
  }

  /** Bounded hoist beat path: confirmed fraction -> load pose (never backwards).
   *  Parity: works-sequence.js beatPath (same beats, arcology geometry). */
  function beatPath(f) {
    const yard = ARC_HOIST.yard, seat = ARC_HOIST.seat, B = ARC_HOIST_BEAT;
    if (f < B.tensionEnd) {
      // signal + tension: staged in the yard, cable paying out / taking up.
      return { x: yard.x, y: yard.y, z: yard.z, tilt: 0 };
    }
    if (f < B.liftEnd) {
      const t = (f - B.tensionEnd) / (B.liftEnd - B.tensionEnd);
      return { x: yard.x, y: lerp(yard.y, ARC_HOIST.hoverY, t), z: yard.z, tilt: ARC_HOIST.tiltMax * Math.min(1, t * 2) };
    }
    if (f < B.travelEnd) {
      const t = (f - B.liftEnd) / (B.travelEnd - B.liftEnd);
      // z lags (t^2): the load swings in south of the east tower, then curves
      // onto the seat while the guides pull it level.
      return { x: lerp(yard.x, seat.x, t), y: ARC_HOIST.hoverY, z: lerp(yard.z, seat.z, t * t), tilt: ARC_HOIST.tiltMax * (1 - t) };
    }
    if (f < B.descentEnd) {
      const t = (f - B.travelEnd) / (B.descentEnd - B.travelEnd);
      return { x: seat.x, y: lerp(ARC_HOIST.hoverY, seat.y, t), z: seat.z, tilt: 0 };
    }
    return { x: seat.x, y: seat.y, z: seat.z, tilt: 0 };
  }

  /** Recompute every target from the current confirmed facts. */
  function recomputeTargets() {
    tBayFrac = arcologyBayFrac(tierF);

    // Hoist load pose + cable/hook (parity: works-sequence recomputeTargets).
    const yardTop = ARC_HOIST.yard.y + ARC_HOIST.loadSize.sy / 2;
    const seatTop = ARC_HOIST.seat.y + ARC_HOIST.loadSize.sy / 2;
    if (seatConfirmed) {
      tHx = ARC_HOIST.seat.x; tHy = ARC_HOIST.seat.y; tHz = ARC_HOIST.seat.z; tTilt = 0;
    } else if (stageIdx === 2) {
      const p = beatPath(liftF);
      tHx = p.x; tHy = p.y; tHz = p.z; tTilt = p.tilt;
    } else {
      tHx = ARC_HOIST.yard.x; tHy = ARC_HOIST.yard.y; tHz = ARC_HOIST.yard.z; tTilt = 0;
    }
    if (stageIdx === 2) {
      const f = seatConfirmed ? Math.max(liftF, stageFrac) : liftF;
      if (!seatConfirmed && f < ARC_HOIST_BEAT.tensionEnd) {
        if (f < ARC_HOIST_BEAT.signalEnd) {
          const t = f / ARC_HOIST_BEAT.signalEnd;
          tCableBottom = lerp(ARC_HOIST.hookRest.y, yardTop + ARC_HOIST.liftGap, t);
          tSlack = 0;
          tHookLight = lerp(0.45, 1, t);
        } else {
          tCableBottom = yardTop + ARC_HOIST.liftGap;
          tSlack = 0;
          tHookLight = 1;
        }
      } else if (!seatConfirmed) {
        tCableBottom = tHy + ARC_HOIST.loadSize.sy / 2 + ARC_HOIST.liftGap;
        tSlack = 0;
        tHookLight = 0.95;
      } else if (f < ARC_HOIST_BEAT.lockEnd) {
        tCableBottom = seatTop + ARC_HOIST.liftGap;
        tSlack = 0;
        tHookLight = 1;
      } else {
        const s = clamp01((f - ARC_HOIST_BEAT.lockEnd) / (1 - ARC_HOIST_BEAT.lockEnd));
        tCableBottom = lerp(seatTop + ARC_HOIST.liftGap, ARC_HOIST.hookRest.y, s);
        tSlack = s;
        tHookLight = lerp(1, 0.45, s);
      }
    } else {
      // Parked: pre-lift, or the stage moved on — cable eases to the rest stub.
      tCableBottom = ARC_HOIST.hookRest.y;
      tSlack = seatConfirmed ? 1 : 0;
      tHookLight = 0.45;
    }

    // Work light: the current stage's home bay, lit only while WORKING (a
    // confirmed shutdown — REPAIRING — and the occupied HOLDING both go dark).
    const bay = stageIdx >= 0 ? WORKS_STAGE_BAYS[stageIdx] : null;
    const feat = bay ? ARC_BAY_FEATURES[bay] : null;
    tLightBay = bay;
    tLightFeature = feat ? feat.key : null;
    if (feat) tLightAnchor = { x: feat.anchor.x, y: feat.anchor.y, z: feat.anchor.z };
    const working = phase === "WORKING" && stageIdx >= 0;
    tLightIntensity = working ? 1 : 0;

    // Repair brace: only from a server-confirmed REPAIRING phase + named bay.
    tRepairFrac = 0;
    if (phase === "REPAIRING" && repairBay) {
      const rf = repairTarget > 0 ? clamp01(repairWork / repairTarget) : 0;
      tRepairFrac = rf;
    }
  }

  // Repair facts captured on observe (kept as module-local confirmed state).
  let repairBay = "";
  let repairWork = 0;
  let repairTarget = 0;

  return {
    /**
     * Register a confirmed pose (the rig calls this every frame with the
     * current frozen pose; identical references are cheap no-ops).
     * @param {any} pose validated LandmarkPose (or null)
     * @param {number} atMs renderer clock (ms) — ambient/one-shot anchor only
     * @returns {{snapped?:boolean, siteChanged?:boolean, duplicate?:boolean,
     *   stale?:boolean, ignored?:boolean, rejected?:string, tierAdvanced?:boolean,
     *   stageAdvanced?:boolean, cycleChanged?:boolean, installed?:boolean,
     *   occupied?:boolean, repairStarted?:boolean, scarChanged?:boolean}}
     */
    observePose(pose, atMs = 0) {
      const t = Number.isFinite(+atMs) ? +atMs : 0;
      if (!pose || typeof pose !== "object" || typeof pose.site_id !== "string" || !pose.site_id) {
        return { ignored: true };
      }
      const st = pose.stage;
      const phaseOk = typeof pose.phase === "string" && WORKS_PHASES.includes(/** @type {any} */ (pose.phase));
      const stageOk = st && typeof st === "object"
        && Number.isInteger(st.index) && st.index >= 0 && st.index < WORKS_STAGE_NAMES.length
        && WORKS_STAGE_INDEX[/** @type {any} */ (st.name)] === st.index;
      if (!phaseOk || !stageOk) {
        // Vocabulary drift: stay dormant on the last safe state — never guess.
        counters.rejected++;
        return { rejected: !phaseOk ? "phase" : "stage", siteChanged: false };
      }
      const siteChangedNow = pose.site_id !== siteId;
      if (pose.site_id !== siteId) {
        resetSite();
        siteId = pose.site_id;
        S.active = true;
        S.siteId = siteId;
        needSnap = true;
        counters.siteChanges++;
      }
      // Defense in depth: the H3 lane already gates stale (revision, pieces);
      // a backwards pair here can never move the site backwards either.
      const rev = Number.isFinite(+pose.revision) ? +pose.revision : 0;
      const pc = Number.isFinite(+pose.pieces) ? +pose.pieces : 0;
      if (rev < lastRev || (rev === lastRev && pc < lastPiecesSeen)) { counters.stale++; return { stale: true }; }
      if (pose === lastPose) { counters.duplicates++; return { duplicate: true }; }
      counters.observed++;
      counters.applied++;

      const prevStage = stageIdx;
      const prevCycle = cycle;
      const prevTier = arcologyTierOf(tierF);
      const prevSeat = seatConfirmed;
      const prevOccupied = occupied;
      const prevScarId = scarId;
      const prevPhaseLocal = phase;
      // A snap observe (first pose / a site change) confirms silently: the
      // right result shows immediately and a missed moment is never replayed.
      const wasSnap = needSnap;
      lastPose = pose; lastRev = rev; lastPiecesSeen = pc;
      cycle = Number.isFinite(+pose.cycle) && +pose.cycle >= 1 ? Math.floor(+pose.cycle) : 1;
      phase = pose.phase;
      stageIdx = st.index;
      stageName = WORKS_STAGE_NAMES[st.index];
      pieces = pc;
      revision = rev;
      crewBeatMs = Number.isFinite(+pose.crew_beat) && +pose.crew_beat > 0 ? +pose.crew_beat : ARC_CREW_BEAT_FALLBACK_MS;
      const target = Number.isFinite(+st.target) && +st.target > 0 ? +st.target : 1;
      stageFrac = clamp01(Number.isFinite(+st.work) ? +st.work / target : 1);

      // Continuous confirmed fraction (sticky; never decreases across cycles).
      tierF = Math.max(tierF, stageIdx + stageFrac);

      // Monotonic hoist tracking within the lift cycle (never snaps backwards,
      // even if a front strips confirmed work mid-lift).
      if (stageIdx === 2 && !seatConfirmed) liftF = Math.max(liftF, stageFrac);

      // Seat confirmation (sticky): the descent beat, or any later stage (a
      // skipped lift still shows the installed result — never a replay).
      const seatedNow = stageIdx >= 3 || (stageIdx === 2 && stageFrac >= ARC_HOIST_BEAT.descentEnd);
      if (seatedNow && !seatConfirmed) seatConfirmed = true;

      // Repair facts (server-confirmed only).
      const r = pose.repair;
      repairBay = r && typeof r.bay === "string" && WORKS_BAYS.includes(/** @type {any} */ (r.bay)) ? r.bay : "";
      repairWork = r && Number.isFinite(+r.work) ? +r.work : 0;
      repairTarget = r && Number.isFinite(+r.target) && +r.target > 0 ? +r.target : 0;
      const affectedBay = pose.affected && typeof pose.affected.bay === "string"
        && WORKS_BAYS.includes(/** @type {any} */ (pose.affected.bay)) ? pose.affected.bay : "";
      if (!repairBay && affectedBay && phase === "REPAIRING") repairBay = affectedBay;

      // Durable scar (last_scar) — persists as long as the pose carries it.
      const sc = pose.last_scar;
      if (sc && typeof sc.id === "string" && sc.id) {
        scarId = sc.id;
        scarBay = typeof sc.bay === "string" && WORKS_BAYS.includes(/** @type {any} */ (sc.bay)) ? sc.bay : "";
        scarSeam = typeof sc.seam === "string" ? sc.seam : "";
      } else {
        scarId = null; scarBay = ""; scarSeam = "";
      }

      // Occupied (HOLDING) + the one-shot powering-on flourish on a NON-snap
      // transition (a late join snaps silently — the occupied result shows
      // immediately without replaying the missed flourish).
      occupied = phase === "HOLDING";
      const events = {};
      if (wasSnap) events.snapped = true;
      if (siteChangedNow) events.siteChanged = true;
      if (occupied && !prevOccupied && !wasSnap && !occupyFxFired) {
        occupyFxFired = true;
        occupyFxStart = t;
        events.occupied = true;
      }
      if (!occupied) occupyFxFired = false;   // a renewal re-arms the next hold
      if (seatConfirmed && !prevSeat) { events.installed = true; if (!wasSnap) events.seated = true; }
      if (stageIdx !== prevStage && prevStage >= 0) events.stageAdvanced = true;
      if (cycle !== prevCycle) events.cycleChanged = true;
      const nowTier = arcologyTierOf(tierF);
      if (nowTier > prevTier) events.tierAdvanced = true;
      if (phase === "REPAIRING" && prevPhaseLocal !== "REPAIRING" && repairBay) events.repairStarted = true;
      if (scarId !== prevScarId) events.scarChanged = true;

      recomputeTargets();
      // A fresh site (or the very first pose) snaps: mid-cycle reloads and
      // late joins show the right result immediately, never an arrival ease.
      if (needSnap) {
        counters.snaps++;
        snapToTargets();
        // A snapped occupied site never replays the flourish: mark the
        // powering-on window already-completed (fxProgress >= 1) so it stays dark.
        if (occupied) { occupyFxFired = true; occupyFxStart = t - ARC_OCCUPY_FX_MS; }
        needSnap = false;
      } else if (seatConfirmed && !prevSeat && stageIdx >= 3) {
        // The piece completed off-screen (a skipped stage): show the installed
        // result and the retracted cable immediately — never replay a descent.
        eHx = tHx; eHy = tHy; eHz = tHz; eTilt = tTilt;
        eCableBottom = tCableBottom; eSlack = tSlack;
      }
      return events;
    },

    /**
     * Current visual state for the per-frame consumer. Mutates and returns one
     * persistent object (allocation-free per frame).
     * @param {number} atMs renderer clock (ms) — easing + ambient only
     * @returns {object} the story sample
     */
    sample(atMs = 0) {
      const t = Number.isFinite(+atMs) ? +atMs : 0;
      if (!siteId) {
        S.active = false;
        return S;
      }
      const dt = Math.max(0, Math.min(400, t - lastAtMs));
      lastAtMs = t;
      eHx = approach(eHx, tHx, dt, TAU.hoistXZ);
      eHz = approach(eHz, tHz, dt, TAU.hoistXZ);
      eHy = approach(eHy, tHy, dt, TAU.hoistY);
      eTilt = approach(eTilt, tTilt, dt, TAU.tilt);
      eCableBottom = approach(eCableBottom, tCableBottom, dt, TAU.cable);
      eSlack = approach(eSlack, tSlack, dt, TAU.cable);
      eHookLight = approach(eHookLight, tHookLight, dt, TAU.light);
      eBayFrac = approach(eBayFrac, tBayFrac, dt, TAU.bay);
      eLightIntensity = approach(eLightIntensity, tLightIntensity, dt, TAU.light);
      eRepairFrac = approach(eRepairFrac, tRepairFrac, dt, TAU.repair);

      const tierIdx = arcologyTierOf(tierF);
      const rm = reduced();
      S.active = true;
      S.siteId = siteId;
      S.cycle = cycle;
      S.phase = phase;
      S.stageIdx = stageIdx;
      S.stageName = stageName;
      S.stageFrac = stageFrac;
      S.pieces = pieces;
      S.revision = revision;
      S.tierIdx = tierIdx;
      S.tierName = ARC_TIERS[tierIdx];
      S.tierF = tierF;
      S.bayFrac = eBayFrac;
      // Hoist: visible while a load is slung (in transit) or installed; the
      // cable/hook retract (slack) once the piece is locked+retracted.
      const hoistLive = stageIdx === 2 && !seatConfirmed && liftF > 0;
      const installed = seatConfirmed;
      S.hoist.visible = hoistLive || (installed && eSlack < 0.999);
      S.hoist.x = eHx; S.hoist.y = eHy; S.hoist.z = eHz; S.hoist.tilt = eTilt;
      S.hoist.cableBottom = eCableBottom;
      S.hoist.slack = eSlack;
      S.hoist.hookLight = eHookLight;
      S.hoist.installed = installed;
      // Work light (the stage home bay), lit only while WORKING.
      S.workLight.visible = eLightIntensity > 0.02 && phase === "WORKING";
      S.workLight.bay = tLightBay;
      S.workLight.feature = tLightFeature;
      S.workLight.x = tLightAnchor.x; S.workLight.y = tLightAnchor.y; S.workLight.z = tLightAnchor.z;
      S.workLight.intensity = eLightIntensity;
      // Confirmed shutdown (REPAIRING) + the repair brace on the named bay.
      S.shutdown = phase === "REPAIRING";
      const rFeat = repairBay ? ARC_BAY_FEATURES[repairBay] : null;
      S.repair.visible = phase === "REPAIRING" && Boolean(rFeat) && eRepairFrac > 0.02;
      S.repair.bay = repairBay || null;
      S.repair.feature = rFeat ? rFeat.key : null;
      if (rFeat) { S.repair.x = rFeat.anchor.x; S.repair.y = rFeat.anchor.y; S.repair.z = rFeat.anchor.z; }
      S.repair.frac = eRepairFrac;
      // Durable scar/brace (server-confirmed only; never local weather).
      const sFeat = scarBay ? ARC_BAY_FEATURES[scarBay] : null;
      S.scar.visible = Boolean(sFeat);
      S.scar.bay = scarBay || null;
      S.scar.feature = sFeat ? sFeat.key : null;
      if (sFeat) { S.scar.x = sFeat.anchor.x; S.scar.y = sFeat.anchor.y; S.scar.z = sFeat.anchor.z; }
      S.scar.seam = scarSeam;
      S.scar.id = scarId;
      // Occupied + the one-shot powering-on flourish.
      S.occupied = occupied;
      const fxProgress = occupyFxFired ? clamp01((t - occupyFxStart) / ARC_OCCUPY_FX_MS) : 0;
      S.occupyFx.visible = occupyFxFired && fxProgress < 1 && !rm;
      S.occupyFx.progress = fxProgress;
      // Ambient beats (crew-beat work light pulse, welding glint, sway).
      S.beatPhase = rm ? 0.25 : ((t / crewBeatMs) + beatOff) % 1;
      S.glintPhase = rm ? 0.25 : ((t / 2400) + glintOff) % 1;
      S.swayPhase = rm ? 0.25 : ((t / 6800) + swayOff) % 1;
      return S;
    },

    /** Drop all state (theme/mode/replay retirement, or a world switch). */
    reset() {
      resetSite();
      needSnap = true;
    },

    /** Bounded debug census (no growing structures). */
    debug() {
      return {
        active: Boolean(siteId), siteId, cycle, phase, stageIdx, stageName,
        stageFrac: +stageFrac.toFixed(3), pieces, revision,
        tierIdx: arcologyTierOf(tierF), tierF: +tierF.toFixed(3),
        liftF: +liftF.toFixed(3), seatConfirmed, occupied,
        scarId, repairBay: repairBay || null,
        counters: { ...counters },
      };
    },
  };
}
