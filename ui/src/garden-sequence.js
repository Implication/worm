// worm#188 (J4 under #170/#118): the GARDEN lantern-walk sequence — the
// bough growth, the builders' plank work and the keeper's dedication
// procession, driven ONLY by confirmed landmark poses from the H3 read-only
// lane (server-world.js ⇒ game.landmarkView.pose()). Pure module: no THREE,
// no DOM, no RNG, no system clock — every timestamp is injected through
// sample(atMs)/observe(pose, atMs) so unit tests and the renderer drive the
// exact same arithmetic.
//
// Contract anchors (mirrors of src/landmark.rs garden_profile v2 — pinned by
// ui/test/garden-sequence.test.mjs):
//   - stage names + order: BOUGH / CRADLE / STAIR / CROSSING / ROOF /
//     DEDICATION; the dedication is the final stage (its hold is phase
//     "HOLDING", not a seventh stage).
//   - bay vocabulary + per-stage home bays (stage_bays).
//   - 8 durable pieces per cycle (2+1+1+1+2+1); renewals keep pieces and the
//     completed envelope, so STRUCTURE is STICKY per site: once a piece is
//     confirmed installed it never un-installs (no backwards reveal across
//     cycles). The festival procession (keeper + lanterns) replays per cycle;
//     lit hooks and the marked shrine persist.
//
// Progress semantics: the server owns progress. This module derives only
// what confirmed work MEANS visually (what is built, where the keeper is,
// which lanterns are lit) and eases between confirmed states on the
// renderer's clock. It never extrapolates past a confirmed pose, never gates
// work, and nothing here feeds worm sensors, collision, path, scoring,
// hazard, terrain or progress in any direction. SCENERY ONLY.
//
// Two progress measures stay separate (J3, worm#184): the BOUGH stage is the
// slow biological growth (tapered sections), every later stage is the
// builders' staged work (pieces seat in confirmed order). The DEDICATION
// stage is the payoff: one warm light walks the completed route, transferring
// at each real hook; the last light reveals the shrine.

/** Stage names in reducer order (parity: garden_profile().stages). */
export const GARDEN_STAGE_NAMES = Object.freeze(["BOUGH", "CRADLE", "STAIR", "CROSSING", "ROOF", "DEDICATION"]);
/** name → index (parity: stage position in garden_profile().stages). */
export const GARDEN_STAGE_INDEX = Object.freeze({ BOUGH: 0, CRADLE: 1, STAIR: 2, CROSSING: 3, ROOF: 4, DEDICATION: 5 });
/** Wire phases (parity: LandmarkPhase). */
export const GARDEN_PHASES = Object.freeze(["WORKING", "REPAIRING", "HOLDING"]);
/** Site bay vocabulary (parity: garden_profile().bays). */
export const GARDEN_BAYS = Object.freeze(["SIDE_BOUGH", "CRADLE_FORK", "LASHED_STAIR", "PLANK_CROSSING", "COPPER_ROOF", "LANTERN_SHRINE"]);
/** One home bay per stage (parity: garden_profile().stage_bays). */
export const GARDEN_STAGE_BAYS = Object.freeze(["SIDE_BOUGH", "CRADLE_FORK", "LASHED_STAIR", "PLANK_CROSSING", "COPPER_ROOF", "LANTERN_SHRINE"]);
/** Durable pieces per cycle: 2+1+1+1+2+1 (parity: stage target_work / piece_work). */
export const GARDEN_PIECES_PER_CYCLE = 8;
/** Renewal modules the server may name for a renewed cycle (parity). */
export const GARDEN_RENEWAL_MODULES = Object.freeze(["SIDE_WALK", "FESTIVAL_LANTERN_ROUTE"]);

/**
 * BOUGH beats within the confirmed in-stage fraction — the slow biological
 * growth, in tapered sections. The stage is 2 pieces: section 1 grows with
 * piece 1, section 2 + the tip spray with piece 2. Parity anchors for the
 * sequence, not server constants.
 */
export const BOUGH_BEAT = Object.freeze({
  section1End: 0.45,  // the first tapered shoot reaches from the bough tip
  section2End: 0.85,  // the second section continues the taper west
  // 0.85..1.0 — the flat needle spray opens at the new tip.
});

/**
 * DEDICATION beats within the confirmed in-stage fraction — the payoff.
 * The rope (shimenawa) seats first, the keeper walks the completed route
 * between markEnd and walkEnd, and the last light reveals the shrine.
 */
export const DED_BEAT = Object.freeze({
  markEnd: 0.10,   // the shimenawa seats; the keeper takes up the light
  walkEnd: 0.85,   // the last transfer lands; the shrine reveal begins
  // 0.85..1.0 — the shoji glows: the silhouette reveal.
});

/**
 * The frozen structural build plan: stage → ordered entries → explicit box
 * indices into the J2 installation contract (decor/garden-works.js WORKS_ART,
 * pinned by ui/test/garden-works-rig.test.mjs). Box order within a stage IS
 * the reveal order (planks seat one by one; the plan respects every
 * predecessor chain). Light-driven boxes are NOT in the plan: the seven
 * chochin bodies (lantern-light) are lit by the keeper's transfers and the
 * shoji panel (sanctuary box 7) by the shrine reveal.
 *
 * Stage box counts: CRADLE 10 · STAIR 35 · CROSSING 12 · ROOF 26 ·
 * DEDICATION 6 = 89 structural boxes (BOUGH is growth art, not J2 boxes).
 *
 * Stage membership follows the J2 predecessor chain (garden-works.js):
 * stone-threshold → cradle-trunk → stair-flight-1 → landing-mid →
 * stair-flight-2 → landing-fork → {veranda, plank-crossing};
 * lantern-pools seats with the walk it lights (threshold/mid pools in
 * STAIR, veranda pool in ROOF, bough-end pool in CROSSING).
 */
export const GARDEN_BUILD_PLAN = Object.freeze([
  Object.freeze({ stage: "BOUGH", entries: Object.freeze([]) }),
  Object.freeze({ stage: "CRADLE", entries: Object.freeze([
    Object.freeze({ inst: "stone-threshold", boxes: Object.freeze([0, 1, 2]) }),
    Object.freeze({ inst: "cradle-trunk", boxes: Object.freeze([0, 1, 2, 3, 4, 5, 6]) }),
  ]) }),
  Object.freeze({ stage: "STAIR", entries: Object.freeze([
    Object.freeze({ inst: "stair-flight-1", boxes: Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) }),
    Object.freeze({ inst: "landing-mid", boxes: Object.freeze([0, 1, 2, 3]) }),
    Object.freeze({ inst: "stair-flight-2", boxes: Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8]) }),
    Object.freeze({ inst: "landing-fork", boxes: Object.freeze([0, 1, 2, 3]) }),
    // Threshold + mid-landing hook pools seat with the walk they light.
    Object.freeze({ inst: "lantern-pools", boxes: Object.freeze([0, 1, 2, 3, 4, 5, 6, 7]) }),
  ]) }),
  Object.freeze({ stage: "CROSSING", entries: Object.freeze([
    // Planks seat first (p0..p4 = boxes 0..4 — the final slat is box 4),
    // then the joint posts, rope wraps and the bough saddle.
    Object.freeze({ inst: "plank-crossing", boxes: Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) }),
    Object.freeze({ inst: "lantern-pools", boxes: Object.freeze([12, 13]) }),
  ]) }),
  Object.freeze({ stage: "ROOF", entries: Object.freeze([
    Object.freeze({ inst: "veranda", boxes: Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) }),
    Object.freeze({ inst: "lantern-pools", boxes: Object.freeze([8, 9, 10, 11]) }),
    // Sanctuary structure (shoji box 7 is light-driven, not structural).
    Object.freeze({ inst: "sanctuary", boxes: Object.freeze([0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12]) }),
  ]) }),
  Object.freeze({ stage: "DEDICATION", entries: Object.freeze([
    Object.freeze({ inst: "shimenawa", boxes: Object.freeze([0, 1, 2, 3, 4, 5]) }),
  ]) }),
]);

/**
 * Flatten the build plan into reveal order: one entry per structural box,
 * grouped by stage, in predecessor-respecting order.
 * @returns {{inst:string, box:number, stage:number}[]}
 */
export function flattenGardenPlan() {
  const out = [];
  for (let s = 0; s < GARDEN_BUILD_PLAN.length; s++) {
    for (const entry of GARDEN_BUILD_PLAN[s].entries) {
      for (const box of entry.boxes) out.push({ inst: entry.inst, box, stage: s });
    }
  }
  return out;
}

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

/**
 * @typedef {Object} GardenGeometry
 * @property {readonly {x:number,y:number,z:number,hook:(number|null)}[]} route
 *   the keeper's walk: ordered waypoints on REAL walkable tops (the rig
 *   derives them from the frozen J2 art; the sequence only parameterizes
 *   them). `hook` marks a transfer point (0..n-1, route order).
 */

/**
 * @typedef {Object} GardenSample
 * @property {boolean} active
 * @property {string|null} siteId
 * @property {number} cycle
 * @property {string} phase
 * @property {number} stageIdx        -1 until a parity-checked pose lands
 * @property {string|null} stageName
 * @property {number} stageFrac       confirmed in-stage work fraction [0,1]
 * @property {number} pieces
 * @property {string} renewedModule   server renewal module for this cycle ("" none)
 * @property {boolean} dedicationMarked passthrough of the wire flag
 * @property {number[]} builtFrac     sticky per-stage structural fractions (6)
 * @property {number[]} revealBoxes   eased per-box fractions, flattenGardenPlan order
 * @property {{s1:number,s2:number,spray:number}} bough eased growth fractions
 * @property {{mode:string,x:number,y:number,z:number,routeF:number,carryF:number}} keeper
 * @property {number[]} hooksLit      eased per-hook light fractions (route order)
 * @property {number} shrineF         eased shoji glow [0,1] (sticky per site)
 * @property {{mode:string,plankF:number}} crew
 * @property {number} beatPhase       crew-beat oscillator [0,1)
 * @property {number} swayPhase       lantern-sway oscillator [0,1)
 */

/**
 * Create one GARDEN lantern-walk sequence machine.
 * @param {{seed:number, geometry:GardenGeometry, reducedMotion?:() => boolean}} opts
 */
export function createGardenSequence(opts) {
  const seed = Number.isFinite(+opts.seed) ? Math.floor(+opts.seed) : 0;
  const G = opts.geometry;
  const reduced = typeof opts.reducedMotion === "function" ? opts.reducedMotion : () => false;
  if (!G || !Array.isArray(G.route) || G.route.length < 2) {
    throw new Error("garden-sequence: geometry contract incomplete");
  }
  for (const wpt of G.route) {
    if (!wpt || !Number.isFinite(+wpt.x) || !Number.isFinite(+wpt.y) || !Number.isFinite(+wpt.z)) {
      throw new Error("garden-sequence: route waypoint lacks finite x/y/z");
    }
    if (wpt.hook != null && !(Number.isInteger(+wpt.hook) && +wpt.hook >= 0)) {
      throw new Error("garden-sequence: route hook flag must be null or a non-negative integer");
    }
  }

  const PLAN = flattenGardenPlan();
  const BOX_COUNT = PLAN.length;
  // Per-stage box ranges into the flattened plan.
  const stageStart = new Array(GARDEN_STAGE_NAMES.length).fill(0);
  const stageCount = new Array(GARDEN_STAGE_NAMES.length).fill(0);
  for (const e of PLAN) {
    if (stageCount[e.stage] === 0) stageStart[e.stage] = PLAN.indexOf(e);
    stageCount[e.stage]++;
  }

  // Route parameterization: cumulative arc lengths + hook fractions.
  const segLen = [];
  let totalLen = 0;
  for (let i = 1; i < G.route.length; i++) {
    const a = G.route[i - 1], b = G.route[i];
    const d = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    segLen.push(d);
    totalLen += d;
  }
  const cumLen = [0];
  for (const d of segLen) cumLen.push(cumLen[cumLen.length - 1] + d);
  const hookCount = G.route.reduce((m, w) => (w.hook != null ? Math.max(m, +w.hook + 1) : m), 0);
  const hookArc = new Array(hookCount).fill(0);
  for (let i = 0; i < G.route.length; i++) {
    const w = G.route[i];
    if (w.hook != null) hookArc[+w.hook] = totalLen > 0 ? cumLen[i] / totalLen : 0;
  }

  /** Point along the polyline at arc fraction f (allocation-free write). */
  function routePoint(f, out) {
    const target = clamp01(f) * totalLen;
    let i = 0;
    while (i < segLen.length && cumLen[i + 1] < target) i++;
    const a = G.route[i], b = G.route[Math.min(i + 1, G.route.length - 1)];
    const t = segLen[i] > 0 ? (target - cumLen[i]) / segLen[i] : 0;
    out.x = a.x + (b.x - a.x) * t;
    out.y = a.y + (b.y - a.y) * t;
    out.z = a.z + (b.z - a.z) * t;
    return out;
  }

  // Seeded ambient offsets (deterministic; no system RNG).
  const beatOff = seededOffset(seed, 0);
  const swayOff = seededOffset(seed, 1);

  // ---- confirmed state (from poses) ---------------------------------------
  let siteId = null;
  let cycle = 1;
  let phase = "WORKING";
  let stageIdx = -1;
  let stageName = null;
  let stageFrac = 0;
  let pieces = 0;
  let crewBeatMs = 15000;
  let renewedModule = "";
  let dedicationMarked = false;
  let lastPose = null;
  let lastRev = -1;
  let lastPiecesSeen = -1;
  let needSnap = true;

  // ---- sticky per-site facts (the envelope never un-builds) ----------------
  const builtFrac = new Array(GARDEN_STAGE_NAMES.length).fill(0);
  const tBox = new Array(BOX_COUNT).fill(0);   // per-box reveal targets
  let tS1 = 0, tS2 = 0, tSpray = 0;             // sticky bough growth targets
  let tRouteF = 0;                              // monotonic within a cycle
  const tHooks = new Array(hookCount).fill(0);  // sticky lit hooks
  let tShrine = 0;                              // sticky shrine reveal

  // ---- eased visuals -------------------------------------------------------
  const eBox = new Array(BOX_COUNT).fill(0);
  let eS1 = 0, eS2 = 0, eSpray = 0;
  let eRouteF = 0, eCarry = 0;
  const eHooks = new Array(hookCount).fill(0);
  let eShrine = 0;
  const ePos = { x: G.route[0].x, y: G.route[0].y, z: G.route[0].z };
  let lastAtMs = 0;

  /** @type {GardenSample} */
  const S = {
    active: false, siteId: null, cycle: 1, phase: "WORKING", stageIdx: -1, stageName: null,
    stageFrac: 0, pieces: 0, renewedModule: "", dedicationMarked: false,
    builtFrac: new Array(GARDEN_STAGE_NAMES.length).fill(0),
    revealBoxes: new Array(BOX_COUNT).fill(0),
    bough: { s1: 0, s2: 0, spray: 0 },
    keeper: { mode: "off", x: G.route[0].x, y: G.route[0].y, z: G.route[0].z, routeF: 0, carryF: 0 },
    hooksLit: new Array(hookCount).fill(0),
    shrineF: 0,
    crew: { mode: "off", plankF: 0 },
    beatPhase: 0, swayPhase: 0,
  };

  /** Easing time constants (ms). reduced-motion collapses them (no sustained motion). */
  const TAU = { box: 420, growth: 900, route: 520, light: 380, shrine: 900, carry: 260 };
  const TAU_RM = 70;
  const approach = (e, t, dt, tau) => e + (t - e) * (1 - Math.exp(-dt / (reduced() ? TAU_RM : tau)));

  function snapToTargets() {
    for (let i = 0; i < BOX_COUNT; i++) eBox[i] = tBox[i];
    eS1 = tS1; eS2 = tS2; eSpray = tSpray;
    eRouteF = tRouteF;
    for (let i = 0; i < hookCount; i++) eHooks[i] = tHooks[i];
    eShrine = tShrine;
    routePoint(eRouteF, ePos);
    S.keeper.x = ePos.x; S.keeper.y = ePos.y; S.keeper.z = ePos.z;
  }

  function resetSite() {
    siteId = null; cycle = 1; phase = "WORKING"; stageIdx = -1; stageName = null; stageFrac = 0; pieces = 0;
    crewBeatMs = 15000; renewedModule = ""; dedicationMarked = false;
    lastPose = null; lastRev = -1; lastPiecesSeen = -1;
    builtFrac.fill(0);
    tBox.fill(0);
    tS1 = 0; tS2 = 0; tSpray = 0;
    tRouteF = 0;
    tHooks.fill(0);
    tShrine = 0;
    for (let i = 0; i < BOX_COUNT; i++) eBox[i] = 0;
    eS1 = 0; eS2 = 0; eSpray = 0;
    eRouteF = 0; eCarry = 0;
    eHooks.fill(0);
    eShrine = 0;
    ePos.x = G.route[0].x; ePos.y = G.route[0].y; ePos.z = G.route[0].z;
    S.active = false; S.siteId = null;
    S.builtFrac.fill(0);
    S.revealBoxes.fill(0);
    S.bough.s1 = 0; S.bough.s2 = 0; S.bough.spray = 0;
    S.keeper.mode = "off"; S.keeper.routeF = 0; S.keeper.carryF = 0;
    S.hooksLit.fill(0);
    S.shrineF = 0;
    S.crew.mode = "off"; S.crew.plankF = 0;
  }

  /** Recompute every target from the confirmed pose (call after state update). */
  function recomputeTargets() {
    // Structural reveal: stages at/below the confirmed stage complete or
    // advance; the current stage's boxes seat in plan order within its
    // confirmed fraction. Sticky maxima — never backwards.
    for (let s = 0; s < stageIdx; s++) builtFrac[s] = 1;
    if (stageIdx >= 0) builtFrac[stageIdx] = Math.max(builtFrac[stageIdx], stageFrac);
    for (let s = 0; s < GARDEN_STAGE_NAMES.length; s++) {
      const f = builtFrac[s];
      const n = stageCount[s];
      if (n === 0) continue;
      for (let i = 0; i < n; i++) {
        tBox[stageStart[s] + i] = clamp01(f * n - i);
      }
    }

    // Bough: the slow biological growth (BOUGH beats), sticky.
    if (stageIdx === 0) {
      const f = stageFrac;
      tS1 = Math.max(tS1, clamp01((f - 0.05) / (BOUGH_BEAT.section1End - 0.05)));
      tS2 = Math.max(tS2, clamp01((f - BOUGH_BEAT.section1End) / (BOUGH_BEAT.section2End - BOUGH_BEAT.section1End)));
      tSpray = Math.max(tSpray, clamp01((f - BOUGH_BEAT.section2End) / (1 - BOUGH_BEAT.section2End)));
    } else if (stageIdx > 0) {
      tS1 = 1; tS2 = 1; tSpray = 1;
    }

    // Keeper route: per-cycle procession fraction, monotonic within the cycle.
    const dedF = stageIdx === GARDEN_STAGE_INDEX.DEDICATION ? stageFrac : 0;
    if (dedF > 0) {
      const computed = clamp01((dedF - DED_BEAT.markEnd) / (DED_BEAT.walkEnd - DED_BEAT.markEnd));
      tRouteF = Math.max(tRouteF, computed);
    }
    // Hook lights: sticky per site (the completed walk stays lit; the renewed
    // festival replays the procession, not the darkness).
    for (let h = 0; h < hookCount; h++) {
      tHooks[h] = Math.max(tHooks[h], tRouteF >= hookArc[h] - 1e-9 ? 1 : 0);
    }
    // Shrine reveal: the last light (sticky — the dedication mark persists).
    if (dedF >= DED_BEAT.walkEnd) {
      tShrine = Math.max(tShrine, clamp01((dedF - DED_BEAT.walkEnd) / (1 - DED_BEAT.walkEnd)));
    }
  }

  return {
    /**
     * Register a confirmed pose (the rig calls this every frame with the
     * current frozen pose; identical references are cheap no-ops).
     * @param {any} pose validated LandmarkPose (or null)
     * @param {number} atMs renderer clock (ms) — ambient anchor only
     * @returns {{snapped?:boolean, siteChanged?:boolean, duplicate?:boolean, stale?:boolean,
     *   ignored?:boolean, rejected?:string, stageAdvanced?:boolean, cycleChanged?:boolean}}
     */
    observe(pose, atMs = 0) {
      const t = Number.isFinite(+atMs) ? +atMs : 0;
      if (!pose || typeof pose !== "object" || typeof pose.site_id !== "string" || !pose.site_id) {
        return { ignored: true };
      }
      const st = pose.stage;
      const phaseOk = typeof pose.phase === "string" && GARDEN_PHASES.includes(/** @type {any} */ (pose.phase));
      const stageOk = st && typeof st === "object"
        && Number.isInteger(st.index) && st.index >= 0 && st.index < GARDEN_STAGE_NAMES.length
        && GARDEN_STAGE_INDEX[/** @type {any} */ (st.name)] === st.index;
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
      // never replayed as an arrival ease.
      const wasSnap = needSnap;
      lastPose = pose; lastRev = rev; lastPiecesSeen = pc;
      cycle = Number.isFinite(+pose.cycle) && +pose.cycle >= 1 ? Math.floor(+pose.cycle) : 1;
      phase = pose.phase;
      stageIdx = st.index;
      stageName = GARDEN_STAGE_NAMES[st.index];
      pieces = pc;
      crewBeatMs = Number.isFinite(+pose.crew_beat) && +pose.crew_beat > 0 ? +pose.crew_beat : 15000;
      renewedModule = typeof pose.renewed_module === "string" ? pose.renewed_module : "";
      dedicationMarked = Boolean(pose.dedication_marked);
      const target = Number.isFinite(+st.target) && +st.target > 0 ? +st.target : 1;
      stageFrac = clamp01(Number.isFinite(+st.work) ? +st.work / target : 1);

      const events = {};
      if (cycle !== prevCycle) {
        // Renewal: the procession state restarts; the envelope does not.
        events.cycleChanged = true;
        tRouteF = 0;
        eRouteF = 0;
        eCarry = 0;
      }
      if (stageIdx !== prevStage && prevStage >= 0) events.stageAdvanced = true;

      recomputeTargets();
      lastAtMs = t;
      // A fresh site (or the very first pose) snaps: mid-cycle reloads and
      // late joins show the right result immediately, never an arrival ease.
      if (needSnap) {
        snapToTargets();
        needSnap = false;
        events.snapped = true;
      }
      return events;
    },

    /**
     * Current visual state for the per-frame consumer. Mutates and returns
     * one persistent object (allocation-free per frame).
     * @param {number} atMs renderer clock (ms) — easing + ambient only
     * @returns {GardenSample}
     */
    sample(atMs = 0) {
      const t = Number.isFinite(+atMs) ? +atMs : 0;
      if (!siteId) {
        S.active = false;
        return S;
      }
      const dt = Math.max(0, Math.min(400, t - lastAtMs));
      lastAtMs = t;
      for (let i = 0; i < BOX_COUNT; i++) eBox[i] = approach(eBox[i], tBox[i], dt, TAU.box);
      eS1 = approach(eS1, tS1, dt, TAU.growth);
      eS2 = approach(eS2, tS2, dt, TAU.growth);
      eSpray = approach(eSpray, tSpray, dt, TAU.growth);
      eRouteF = approach(eRouteF, tRouteF, dt, TAU.route);
      for (let h = 0; h < hookCount; h++) eHooks[h] = approach(eHooks[h], tHooks[h], dt, TAU.light);
      eShrine = approach(eShrine, tShrine, dt, TAU.shrine);
      routePoint(eRouteF, ePos);

      // Keeper mode: the procession is a per-cycle event; HOLDING/REPAIRING
      // stand it down (the garden rests, the lights stay).
      const dedF = stageIdx === GARDEN_STAGE_INDEX.DEDICATION ? stageFrac : 0;
      let mode = "off";
      if (phase === "WORKING" && stageIdx === GARDEN_STAGE_INDEX.DEDICATION) {
        if (reduced()) {
          mode = dedF >= DED_BEAT.walkEnd ? "settled" : "off";
        } else if (dedF >= DED_BEAT.markEnd) {
          mode = dedF >= DED_BEAT.walkEnd ? "reveal" : "walk";
        }
      }
      // Carry light: steady carry with a transfer flare at each real hook.
      let carryT = 0;
      if (mode === "walk" || mode === "reveal") {
        carryT = 0.55;
        for (let h = 0; h < hookCount; h++) {
          if (Math.abs(eRouteF - hookArc[h]) < 0.025) { carryT = 1; break; }
        }
      }
      eCarry = approach(eCarry, carryT, dt, TAU.carry);

      // Crew: the plank team exists only for the plank-laying stages (STAIR,
      // CROSSING); REPAIRING shelters THEM under the threshold — other stages
      // have no crew to shelter. Complete plank stages rest (weight shifts).
      let crewMode = "off";
      const plankStage =
        stageIdx === GARDEN_STAGE_INDEX.STAIR || stageIdx === GARDEN_STAGE_INDEX.CROSSING;
      if (phase === "REPAIRING") crewMode = plankStage ? "shelter" : "off";
      else if (phase === "WORKING" && plankStage) {
        crewMode = stageFrac >= 1 ? "rest" : "work";
      }
      const plankF = crewMode === "work"
        ? (S.beatPhase < 0.5 ? S.beatPhase * 2 : 2 - S.beatPhase * 2)
        : 0;

      S.active = true;
      S.cycle = cycle;
      S.phase = phase;
      S.stageIdx = stageIdx;
      S.stageName = stageName;
      S.stageFrac = stageFrac;
      S.pieces = pieces;
      S.renewedModule = renewedModule;
      S.dedicationMarked = dedicationMarked;
      for (let s = 0; s < builtFrac.length; s++) S.builtFrac[s] = builtFrac[s];
      for (let i = 0; i < BOX_COUNT; i++) S.revealBoxes[i] = eBox[i];
      S.bough.s1 = eS1; S.bough.s2 = eS2; S.bough.spray = eSpray;
      S.keeper.mode = mode;
      if (mode === "settled") {
        const last = G.route[G.route.length - 1];
        S.keeper.x = last.x; S.keeper.y = last.y; S.keeper.z = last.z;
      } else if (mode !== "off") {
        S.keeper.x = ePos.x; S.keeper.y = ePos.y; S.keeper.z = ePos.z;
      }
      S.keeper.routeF = eRouteF;
      S.keeper.carryF = eCarry;
      for (let h = 0; h < hookCount; h++) S.hooksLit[h] = eHooks[h];
      S.shrineF = eShrine;
      S.crew.mode = crewMode;
      S.crew.plankF = plankF;
      const rm = reduced();
      S.beatPhase = rm ? 0.25 : ((t / crewBeatMs) + beatOff) % 1;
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
        renewedModule, dedicationMarked,
        builtFrac: [...builtFrac],
        routeF: tRouteF,
        hooksLit: [...tHooks],
        shrineF: tShrine,
        bough: { s1: tS1, s2: tS2, spray: tSpray },
        planBoxes: BOX_COUNT,
        routeLen: totalLen,
        hookArc: [...hookArc],
        reduced: reduced(),
      };
    },
  };
}