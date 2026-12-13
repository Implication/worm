// worm#179 (I3 under #169/#118): the east worksite's construction + skybridge
// hoist state machine, driven ONLY by confirmed landmark poses from the H3
// read-only lane (server-world.js ⇒ game.landmarkView.pose). Pure module:
// no THREE, no DOM, no RNG, no system clock — every timestamp is injected
// through sample(atMs)/observe(pose, atMs) so unit tests and the renderer
// drive the exact same arithmetic.
//
// Contract anchors (mirrors of src/landmark.rs cyber_profile v2 — pinned by
// ui/test/works-sequence.test.mjs):
//   - stage names + order: FOUNDATION / CORES / BRIDGE_LIFT / GLAZING /
//     CROWN_TEST; the occupied hold is NOT a sixth stage — it is the final
//     stage (CROWN_TEST, work == target) with phase "HOLDING".
//   - bay vocabulary + per-stage home bays (stage_bays).
//   - 8 durable pieces per cycle (2+2+1+2+1); renewals keep pieces/revision
//     and the completed envelope, so exposure is STICKY per site: once a
//     feature is confirmed installed it never un-installs (no re-lift, no
//     backwards snap across cycles).
//
// Progress semantics: the server owns progress. This module derives only
// what confirmed work MEANS visually (what is built, where the hook is, what
// the crew is doing) and eases between confirmed states on the renderer's
// clock. It never extrapolates past a confirmed pose, never gates work, and
// nothing here feeds worm sensors, collision, path, scoring, hazard, terrain
// or progress in any direction. SCENERY ONLY.
//
// The hoist is ONE piece (BRIDGE_LIFT, 720u = 3 min at base rate). Its
// in-stage confirmed fraction (stage.work / stage.target) maps onto bounded
// beats — signal, tension, lift, travel, descent, lock, slack/retract — so
// each confirmed poll advances the sequence and the renderer eases toward
// it. Coarse polling steps the beats (each step eases); fine polling (the
// staged evidence harness) plays them continuously. Between confirmations
// only bounded ambient motion runs (crew, welding glints) — never a fake
// repeating installation.

/** Stage names in reducer order (parity: cyber_profile().stages). */
export const WORKS_STAGE_NAMES = Object.freeze(["FOUNDATION", "CORES", "BRIDGE_LIFT", "GLAZING", "CROWN_TEST"]);
/** name → index (parity: stage position in cyber_profile().stages). */
export const WORKS_STAGE_INDEX = Object.freeze({ FOUNDATION: 0, CORES: 1, BRIDGE_LIFT: 2, GLAZING: 3, CROWN_TEST: 4 });
/** Wire phases (parity: LandmarkPhase). */
export const WORKS_PHASES = Object.freeze(["WORKING", "REPAIRING", "HOLDING"]);
/** Site bay vocabulary (parity: cyber_profile().bays). */
export const WORKS_BAYS = Object.freeze(["WORK_DECK", "CORE_WEST", "CORE_EAST", "BRIDGE_SPAN", "CROWN", "GLAZING"]);
/** One home bay per stage (parity: cyber_profile().stage_bays). */
export const WORKS_STAGE_BAYS = Object.freeze(["CORE_WEST", "CORE_EAST", "BRIDGE_SPAN", "GLAZING", "CROWN"]);
/** Durable pieces per cycle: 2+2+1+2+1 (parity: stage target_work / piece_work). */
export const WORKS_PIECES_PER_CYCLE = 8;
/**
 * Hoist beats within the confirmed BRIDGE_LIFT in-stage fraction. The piece
 * is a single 720u delivery, so stage.work/target IS the hoist fraction.
 * Parity anchors for the sequence, not server constants — the server only
 * confirms work; these beats are the renderer's bounded reading of it.
 */
export const LIFT_BEAT = Object.freeze({
  signalEnd: 0.12,   // crew signals at the landing; the hook cable pays out to the yard truss
  tensionEnd: 0.24,  // the cable takes tension; the hook light brightens on the slung load
  liftEnd: 0.52,     // vertical hoist out of the staging yard to above the gap
  travelEnd: 0.70,   // traverse to over the seats; guides pull the truss level
  descentEnd: 0.82,  // lower until the load meets BOTH seats (seat confirmation)
  lockEnd: 0.90,     // the piece locks between the seats; the cable still holds it
  // 0.90..1.0 — the cable slackens and retracts; the hook returns to rest.
});
/** One-shot warm inspection-light run across the seated span (ms). */
export const SWEEP_MS = 2600;

/** Deterministic 64-bit mix (splitmix64 finalizer) for seeded ambient offsets. */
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

/**
 * @typedef {Object} WorksGeometry
 * @property {{x:number,y:number,z:number}} hookRest hook block at rest (I1: retracted y≈6.82, jib plane above)
 * @property {{x:number,y:number,z:number}} yard     girder CENTRE while staged in the yard (pickup anchor + girderH/2)
 * @property {{x:number,y:number,z:number}} seat     girder CENTRE when seated (SEAT_Y + girderH/2)
 * @property {number} hoverY   hoisted centre height over the gap (I1 suspCenter = seat.y + 0.5)
 * @property {number} girderH  span girder height
 * @property {number} spanLen  girder length east-west (I1: hypot(coreB-coreA)+0.2 ≈ 4.26)
 * @property {number} cableTopY jib plane the lift cable hangs from (I1: 7.5)
 * @property {number} liftGap   hook block hover above the slung load (I1 stage-2 read: 0.6)
 * @property {number} tiltMax   out-of-level hang during the hoist (rad)
 * @property {number} coreBase  core base plane (I1: -0.5)
 * @property {[number,number][]} coreHeights per confirmed step [west, east] (I1 art table)
 * @property {number} glazeH    full glass-mass height at the seated art level (I1: 4.75)
 * @property {number} deckTopY  work-deck walking surface (crew platform height)
 * @property {{x:number,z:number,w:number,d:number}[]} cores support footprints (seat-overlap check)
 */

/**
 * @typedef {Object} WorksSample
 * @property {boolean} active
 * @property {string|null} siteId
 * @property {number} cycle
 * @property {string} phase
 * @property {number} stageIdx        -1 until a parity-checked pose lands
 * @property {string|null} stageName
 * @property {number} stageFrac       confirmed in-stage work fraction [0,1]
 * @property {number} pieces
 * @property {number} liftF           monotonic hoist fraction (BRIDGE_LIFT), [0,1]
 * @property {boolean} seatConfirmed  sticky per site
 * @property {boolean} seatedOnBoth   seated span overlaps BOTH support footprints
 * @property {{fired:boolean, mode:string, progress:number}} sweep
 * @property {{a:number,b:number}} coreH   eased core heights (west, east)
 * @property {number} glaze       eased glazing fraction [0,1]
 * @property {number} crown       eased crown reveal [0,1]
 * @property {number} deck        eased deck visibility [0,1]
 * @property {{x:number,y:number,z:number,tilt:number}} span eased girder-centre pose
 * @property {number} cableBottom eased hook-block height (cable end rides the load)
 * @property {number} slack       eased cable slack [0,1] (1 = detached/retracted)
 * @property {number} hookLight   eased hook-light intensity [0,1]
 * @property {string} crewMode    "off" | "shelter" | "work" | "lift"
 * @property {string|null} glintBay current welding bay or null
 * @property {number} beatPhase   crew-beat oscillator [0,1)
 * @property {number} sparkPhase  welding-glint oscillator [0,1)
 * @property {number} swayPhase   ambient sway oscillator [0,1)
 */

/**
 * Create one worksite sequence machine.
 * @param {{seed:number, geometry:WorksGeometry, reducedMotion?:() => boolean}} opts
 */
export function createWorksSequence(opts) {
  const seed = Number.isFinite(+opts.seed) ? Math.floor(+opts.seed) : 0;
  const G = opts.geometry;
  const reduced = typeof opts.reducedMotion === "function" ? opts.reducedMotion : () => false;
  if (!G || !G.hookRest || !G.yard || !G.seat || !Array.isArray(G.coreHeights) || G.coreHeights.length < 3) {
    throw new Error("works-sequence: geometry contract incomplete");
  }
  const yardTop = G.yard.y + G.girderH / 2;
  const seatTop = G.seat.y + G.girderH / 2;
  // Seated span ends (girder runs east-west through the seat centre).
  const spanLen = Number.isFinite(+G.spanLen) && +G.spanLen > 0 ? +G.spanLen : 4.26;
  const seatWestEnd = G.seat.x - spanLen / 2;
  const seatEastEnd = G.seat.x + spanLen / 2;
  /** True until the next observed pose must snap (first pose / new site). */
  let needSnap = true;

  // Seeded ambient offsets (deterministic; no system RNG).
  const beatOff = seededOffset(seed, 0);
  const sparkOff = seededOffset(seed, 1);
  const swayOff = seededOffset(seed, 2);

  // ---- confirmed state (from poses) ---------------------------------------
  let siteId = null;
  let cycle = 1;
  let phase = "WORKING";
  let stageIdx = -1;
  let stageName = null;
  let stageFrac = 0;
  let pieces = 0;
  let crewBeatMs = 15000;
  let lastPose = null;
  let lastRev = -1;
  let lastPiecesSeen = -1;

  // ---- sticky per-site facts (the envelope never un-builds) ----------------
  let seatConfirmed = false;
  let seatedOnBoth = false;
  let liftF = 0;             // monotonic hoist fraction within the lift cycle
  let lockFired = false;     // load touched down (one-shot glint)
  let sweepFired = false;    // inspection sweep started (one-shot)
  let sweepStart = 0;
  let sweepMode = "none";
  let tCoreA = G.coreHeights[0][0];
  let tCoreB = G.coreHeights[0][1];
  let tGlaze = 0;
  let tCrown = 0;

  // ---- eased visuals -------------------------------------------------------
  const S = {
    active: false, siteId: null, cycle: 1, phase: "WORKING", stageIdx: -1, stageName: null,
    stageFrac: 0, pieces: 0, liftF: 0, seatConfirmed: false, seatedOnBoth: false,
    sweep: { fired: false, mode: "none", progress: 0 },
    coreH: { a: tCoreA, b: tCoreB }, glaze: 0, crown: 0, deck: 0,
    span: { x: G.yard.x, y: G.yard.y, z: G.yard.z, tilt: 0 },
    cableBottom: G.hookRest.y, slack: 0, hookLight: 0.45,
    crewMode: "off", glintBay: null,
    beatPhase: 0, sparkPhase: 0, swayPhase: 0,
  };
  let eCoreA = tCoreA, eCoreB = tCoreB, eGlaze = 0, eCrown = 0, eDeck = 0;
  let eSpanX = G.yard.x, eSpanY = G.yard.y, eSpanZ = G.yard.z, eTilt = 0;
  let eCableBottom = G.hookRest.y, eSlack = 0, eHookLight = 0.45;
  let lastAtMs = 0;

  // ---- targets (recomputed on every confirmed pose) -------------------------
  let tSpan = { x: G.yard.x, y: G.yard.y, z: G.yard.z, tilt: 0 };
  let tCableBottom = G.hookRest.y;
  let tSlack = 0;
  let tHookLight = 0.45;
  let tDeck = 0;

  /** Easing time constants (ms). reduced-motion collapses them (no sustained motion). */
  const TAU = { core: 1300, spanXZ: 520, spanY: 480, tilt: 420, cable: 420, light: 320, glaze: 950, crown: 750, deck: 520 };
  const TAU_RM = 70;
  const approach = (e, t, dt, tau) => e + (t - e) * (1 - Math.exp(-dt / (reduced() ? TAU_RM : tau)));

  /** Snap the eased visuals onto the current targets (site change / re-activation). */
  function snapToTargets() {
    eCoreA = tCoreA; eCoreB = tCoreB; eGlaze = tGlaze; eCrown = tCrown; eDeck = tDeck;
    eSpanX = tSpan.x; eSpanY = tSpan.y; eSpanZ = tSpan.z; eTilt = tSpan.tilt;
    eCableBottom = tCableBottom; eSlack = tSlack; eHookLight = tHookLight;
  }

  function resetSite() {
    siteId = null; cycle = 1; phase = "WORKING"; stageIdx = -1; stageName = null; stageFrac = 0; pieces = 0;
    crewBeatMs = 15000; lastPose = null; lastRev = -1; lastPiecesSeen = -1;
    seatConfirmed = false; seatedOnBoth = false; liftF = 0; lockFired = false;
    sweepFired = false; sweepStart = 0; sweepMode = "none";
    tCoreA = G.coreHeights[0][0]; tCoreB = G.coreHeights[0][1]; tGlaze = 0; tCrown = 0;
    tSpan = { x: G.yard.x, y: G.yard.y, z: G.yard.z, tilt: 0 };
    tCableBottom = G.hookRest.y; tSlack = 0; tHookLight = 0.45; tDeck = 0;
    eCoreA = tCoreA; eCoreB = tCoreB; eGlaze = 0; eCrown = 0; eDeck = 0;
    eSpanX = tSpan.x; eSpanY = tSpan.y; eSpanZ = tSpan.z; eTilt = 0;
    eCableBottom = tCableBottom; eSlack = 0; eHookLight = 0.45;
    S.active = false; S.siteId = null; S.seatConfirmed = false; S.seatedOnBoth = false;
    S.sweep = { fired: false, mode: "none", progress: 0 };
    S.crewMode = "off"; S.glintBay = null;
  }

  /** Bounded hoist beats: confirmed fraction → girder pose (never backwards). */
  function beatPath(f) {
    const yard = G.yard, seat = G.seat;
    if (f < LIFT_BEAT.tensionEnd) {
      // signal + tension: staged in the yard, cable paying out / taking up.
      return { x: yard.x, y: yard.y, z: yard.z, tilt: 0 };
    }
    if (f < LIFT_BEAT.liftEnd) {
      const t = (f - LIFT_BEAT.tensionEnd) / (LIFT_BEAT.liftEnd - LIFT_BEAT.tensionEnd);
      return { x: yard.x, y: lerp(yard.y, G.hoverY, t), z: yard.z, tilt: G.tiltMax * Math.min(1, t * 2) };
    }
    if (f < LIFT_BEAT.travelEnd) {
      const t = (f - LIFT_BEAT.liftEnd) / (LIFT_BEAT.travelEnd - LIFT_BEAT.liftEnd);
      // z lags (t²): the truss swings in south of the east core, then curves
      // into the seats while the guides pull it level.
      return { x: lerp(yard.x, seat.x, t), y: G.hoverY, z: lerp(yard.z, seat.z, t * t), tilt: G.tiltMax * (1 - t) };
    }
    if (f < LIFT_BEAT.descentEnd) {
      const t = (f - LIFT_BEAT.travelEnd) / (LIFT_BEAT.descentEnd - LIFT_BEAT.travelEnd);
      return { x: seat.x, y: lerp(G.hoverY, seat.y, t), z: seat.z, tilt: 0 };
    }
    return { x: seat.x, y: seat.y, z: seat.z, tilt: 0 };
  }

  /** Recompute every target from the confirmed pose (call after state update). */
  function recomputeTargets() {
    // Core heights: sticky per step; continuous growth inside CORES.
    let coreA, coreB;
    if (stageIdx <= 0) {
      coreA = G.coreHeights[0][0]; coreB = G.coreHeights[0][1];
    } else if (stageIdx === 1) {
      const h = G.coreHeights;
      if (stageFrac < 0.5) {
        const t = stageFrac * 2;
        coreA = lerp(h[0][0], h[1][0], t); coreB = lerp(h[0][1], h[1][1], t);
      } else {
        const t = (stageFrac - 0.5) * 2;
        coreA = lerp(h[1][0], h[2][0], t); coreB = lerp(h[1][1], h[2][1], t);
      }
    } else {
      coreA = G.coreHeights[2][0]; coreB = G.coreHeights[2][1];
    }
    tCoreA = Math.max(tCoreA, coreA);
    tCoreB = Math.max(tCoreB, coreB);

    // Glazing + crown: sticky maxima (the envelope persists across renewals).
    let glaze = 0;
    if (stageIdx === 3) glaze = stageFrac;
    else if (stageIdx >= 4) glaze = 1;
    tGlaze = Math.max(tGlaze, glaze);
    let crown = 0;
    if (stageIdx === 4) crown = stageFrac;
    tCrown = Math.max(tCrown, crown);

    // Span pose.
    if (seatConfirmed) {
      tSpan = { x: G.seat.x, y: G.seat.y, z: G.seat.z, tilt: 0 };
    } else if (stageIdx === 2) {
      tSpan = beatPath(liftF);
    } else {
      tSpan = { x: G.yard.x, y: G.yard.y, z: G.yard.z, tilt: 0 };
    }

    // Cable + hook block: the block rides the cable end, hovering liftGap
    // above the slung load. The lock beat keeps the cable taut at the seats
    // AFTER seat confirmation (the piece is locked but still held); the
    // retract runs with the piece fraction; parked otherwise.
    if (stageIdx === 2) {
      const f = seatConfirmed ? Math.max(liftF, stageFrac) : liftF;
      if (!seatConfirmed && f < LIFT_BEAT.tensionEnd) {
        if (f < LIFT_BEAT.signalEnd) {
          const t = f / LIFT_BEAT.signalEnd;
          tCableBottom = lerp(G.hookRest.y, yardTop + G.liftGap, t);
          tSlack = 0;
          tHookLight = lerp(0.45, 1, t);
        } else {
          tCableBottom = yardTop + G.liftGap;   // tensioning on the yard load
          tSlack = 0;
          tHookLight = 1;
        }
      } else if (!seatConfirmed) {
        // hoist + traverse + descent: the cable end follows the load
        tCableBottom = tSpan.y + G.girderH / 2 + G.liftGap;
        tSlack = 0;
        tHookLight = 0.95;
      } else if (f < LIFT_BEAT.lockEnd) {
        tCableBottom = seatTop + G.liftGap;   // locked: the cable still holds it
        tSlack = 0;
        tHookLight = 1;
      } else {
        const s = clamp01((f - LIFT_BEAT.lockEnd) / (1 - LIFT_BEAT.lockEnd));
        tCableBottom = lerp(seatTop + G.liftGap, G.hookRest.y, s);
        tSlack = s;
        tHookLight = lerp(1, 0.45, s);
      }
    } else {
      // Parked: pre-lift, or the piece is complete and the stage moved on —
      // the cable eases back to the short rest stub and detaches (slack → 1).
      tCableBottom = G.hookRest.y;
      tSlack = seatConfirmed ? 1 : 0;
      tHookLight = 0.45;
    }

    // Work deck: the early-era scaffold platform; gone for the occupied hold.
    const piecesMod = Math.max(0, Math.min(WORKS_PIECES_PER_CYCLE, pieces - (cycle - 1) * WORKS_PIECES_PER_CYCLE));
    tDeck = phase !== "HOLDING" && piecesMod <= 4 ? 1 : 0;
  }

  return {
    /**
     * Register a confirmed pose (the rig calls this every frame with the
     * current frozen pose; identical references are cheap no-ops).
     * @param {any} pose validated LandmarkPose (or null)
     * @param {number} atMs renderer clock (ms) — sweep/ambient anchor only
     * @returns {{snapped?:boolean, siteChanged?:boolean, duplicate?:boolean, stale?:boolean,
     *   ignored?:boolean, rejected?:string, seated?:boolean, locked?:boolean, sweep?:boolean,
     *   stageAdvanced?:boolean, cycleChanged?:boolean}}
     */
    observe(pose, atMs = 0) {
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
        return { rejected: !phaseOk ? "phase" : "stage", siteChanged: false };
      }
      if (pose.site_id !== siteId) {
        resetSite();
        siteId = pose.site_id;
        S.active = true;
        S.siteId = siteId;
        needSnap = true;
      }
      // Defense in depth: the H3 lane already gates stale (revision, pieces);
      // a backwards pair here can never move the site backwards either.
      const rev = Number.isFinite(+pose.revision) ? +pose.revision : 0;
      const pc = Number.isFinite(+pose.pieces) ? +pose.pieces : 0;
      if (rev < lastRev || (rev === lastRev && pc < lastPiecesSeen)) return { stale: true };
      if (pose === lastPose) return { duplicate: true };

      const prevStage = stageIdx;
      const prevCycle = cycle;
      // A snap observe (first pose for the site / a site change) confirms
      // silently: the right result shows immediately and a missed moment is
      // never replayed as a one-shot event.
      const wasSnap = needSnap;
      lastPose = pose; lastRev = rev; lastPiecesSeen = pc;
      cycle = Number.isFinite(+pose.cycle) && +pose.cycle >= 1 ? Math.floor(+pose.cycle) : 1;
      phase = pose.phase;
      stageIdx = st.index;
      stageName = WORKS_STAGE_NAMES[st.index];
      pieces = pc;
      crewBeatMs = Number.isFinite(+pose.crew_beat) && +pose.crew_beat > 0 ? +pose.crew_beat : 15000;
      const target = Number.isFinite(+st.target) && +st.target > 0 ? +st.target : 1;
      stageFrac = clamp01(Number.isFinite(+st.work) ? +st.work / target : 1);

      // Monotonic hoist tracking within the lift cycle (never snaps backwards,
      // even if a front strips confirmed work mid-lift).
      if (stageIdx === 2 && !seatConfirmed) liftF = Math.max(liftF, stageFrac);

      const events = {};
      // Seat confirmation + one-shot sweep on the false→true transition of a
      // NON-snap observe (a late join snaps silently — the right result shows
      // immediately without replaying a missed moment).
      const seatedNow = stageIdx >= 3 || (stageIdx === 2 && stageFrac >= LIFT_BEAT.descentEnd);
      const seatWasConfirmed = seatConfirmed;
      if (seatedNow && !seatConfirmed) {
        seatConfirmed = true;
        const c = G.cores;
        seatedOnBoth = Boolean(c && c.length === 2)
          && seatWestEnd < c[0].x + c[0].w / 2 && seatEastEnd > c[1].x - c[1].w / 2;
        events.seated = true;
        if (!wasSnap && !sweepFired) {
          sweepFired = true;
          sweepStart = t;
          sweepMode = reduced() ? "static" : "travel";
          events.sweep = true;
        }
      }
      if (!wasSnap && !lockFired && stageIdx === 2 && stageFrac >= LIFT_BEAT.descentEnd) {
        lockFired = true;
        events.locked = true;
      }
      if (stageIdx !== prevStage && prevStage >= 0) events.stageAdvanced = true;
      if (cycle !== prevCycle) events.cycleChanged = true;

      recomputeTargets();
      lastAtMs = t;
      // A fresh site (or the very first pose) snaps: mid-cycle reloads and
      // late joins show the right result immediately, never an arrival ease.
      if (needSnap) {
        snapToTargets();
        needSnap = false;
      } else if (seatConfirmed && !seatWasConfirmed && stageIdx >= 3) {
        // The piece completed off-screen (a skipped stage): show the seated
        // result and the retracted cable immediately — never replay a
        // descent through mid-air toward a seat that is already occupied.
        eSpanX = tSpan.x; eSpanY = tSpan.y; eSpanZ = tSpan.z; eTilt = tSpan.tilt;
        eCableBottom = tCableBottom; eSlack = tSlack;
      }
      return events;
    },

    /**
     * Current visual state for the per-frame consumer. Mutates and returns
     * one persistent object (allocation-free per frame).
     * @param {number} atMs renderer clock (ms) — easing + ambient only
     * @returns {WorksSample}
     */
    sample(atMs = 0) {
      const t = Number.isFinite(+atMs) ? +atMs : 0;
      if (!siteId) {
        S.active = false;
        return S;
      }
      const dt = Math.max(0, Math.min(400, t - lastAtMs));
      lastAtMs = t;
      eCoreA = approach(eCoreA, tCoreA, dt, TAU.core);
      eCoreB = approach(eCoreB, tCoreB, dt, TAU.core);
      eGlaze = approach(eGlaze, tGlaze, dt, TAU.glaze);
      eCrown = approach(eCrown, tCrown, dt, TAU.crown);
      eDeck = approach(eDeck, tDeck, dt, TAU.deck);
      eSpanX = approach(eSpanX, tSpan.x, dt, TAU.spanXZ);
      eSpanZ = approach(eSpanZ, tSpan.z, dt, TAU.spanXZ);
      eSpanY = approach(eSpanY, tSpan.y, dt, TAU.spanY);
      eTilt = approach(eTilt, tSpan.tilt, dt, TAU.tilt);
      eCableBottom = approach(eCableBottom, tCableBottom, dt, TAU.cable);
      eSlack = approach(eSlack, tSlack, dt, TAU.cable);
      eHookLight = approach(eHookLight, tHookLight, dt, TAU.light);

      S.active = true;
      S.cycle = cycle;
      S.phase = phase;
      S.stageIdx = stageIdx;
      S.stageName = stageName;
      S.stageFrac = stageFrac;
      S.pieces = pieces;
      S.liftF = liftF;
      S.seatConfirmed = seatConfirmed;
      S.seatedOnBoth = seatedOnBoth;
      S.sweep.fired = sweepFired;
      S.sweep.mode = sweepMode;
      S.sweep.progress = sweepFired ? clamp01((t - sweepStart) / SWEEP_MS) : 0;
      S.coreH.a = eCoreA;
      S.coreH.b = eCoreB;
      S.glaze = eGlaze;
      S.crown = eCrown;
      S.deck = eDeck;
      S.span.x = eSpanX; S.span.y = eSpanY; S.span.z = eSpanZ; S.span.tilt = eTilt;
      S.cableBottom = eCableBottom;
      S.slack = eSlack;
      S.hookLight = eHookLight;
      if (phase === "HOLDING") S.crewMode = "off";
      else if (phase === "REPAIRING") S.crewMode = "shelter";
      else if (stageIdx === 2 && !seatConfirmed) S.crewMode = "lift";
      else S.crewMode = "work";
      S.glintBay = phase === "WORKING" && stageIdx >= 0 ? WORKS_STAGE_BAYS[stageIdx] : null;
      const rm = reduced();
      S.beatPhase = rm ? 0.25 : ((t / crewBeatMs) + beatOff) % 1;
      S.sparkPhase = rm ? 0.25 : ((t / 2400) + sparkOff) % 1;
      S.swayPhase = rm ? 0.25 : ((t / 6800) + swayOff) % 1;
      return S;
    },

    /** Drop all state (theme/mode/replay retirement, or a world switch). */
    reset() {
      resetSite();
      lastAtMs = 0;
    },

    /** Snap the eased visuals onto the current targets (used on re-activation). */
    snapToTargets,

    debug() {
      return {
        active: Boolean(siteId), siteId, cycle, phase, stageIdx, stageName, stageFrac, pieces,
        liftF, seatConfirmed, seatedOnBoth, sweepFired, sweepMode,
        sweepProgress: sweepFired ? clamp01((lastAtMs - sweepStart) / SWEEP_MS) : 0,
        crewMode: S.crewMode, glintBay: S.glintBay,
        targets: { coreA: tCoreA, coreB: tCoreB, glaze: tGlaze, crown: tCrown, deck: tDeck, span: { ...tSpan }, cableBottom: tCableBottom, slack: tSlack },
      };
    },
  };
}