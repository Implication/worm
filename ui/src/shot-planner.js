// Deterministic shot planner (worm#121). Pure module: the callers own the
// clock, the input and the renderer — this file reads no globals, runs no
// timers and touches no DOM. Given elapsed seconds, aspect, motion
// preference, the current pose and a stable candidate list it plans a
// repeatable camera sequence: wide hold → slow lateral arc → follow, with
// quiet holds between moves. Every choice comes from a private seeded
// splitmix64 stream (ui/src/rng.js) — never the game RNG, never an unseeded
// source — so the same seed replays the identical shot list at any frame rate.
//
// Contract highlights (all verified by ui/test/shot-planner.test.mjs):
//   * Phases: hold (quiet wide framing, 12–22 s seeded), arc (slow lateral
//     move, 3–6 s seeded, eased, bounded speed) and follow (quiet tracking
//     on the framed subject). The opening three shots are hold → arc →
//     follow; afterwards the walk is arc → quiet → arc, so every move is
//     followed by a rest.
//   * Shortest-angle interpolation for azimuth; every angle, distance and
//     target is finite-clamped. Smoothstep easing peaks at 1.5× mean rate,
//     so eased-move durations extend (never shorten) when needed to keep
//     peak angular/target speed within maxAzSpeed/maxElSpeed/maxDistSpeed/
//     maxTargetSpeed. No hard cut on dropped frames: elapsed deltas are
//     clamped to resumeClampS (hidden-tab gaps) and pose changes resume
//     from the last commanded pose.
//   * A user drag/wheel (an input pose deviating from the command) is
//     adopted verbatim for one cooldown beat, then the schedule resumes
//     from the adopted pose through a bounded ease — never a target cut to
//     the new shot's subject (worm#205) — the planner never fights the
//     player.
//   * Missing/nonfinite candidates are rejected; an empty candidate list
//     holds a safe wide fallback; a vanished or teleported subject triggers
//     a bounded reframe instead of a cut. Reduced motion freezes static
//     framing — no orbit, no shake, no move.
//   * Rate parity: scheduled boundaries are logically anchored (each chained
//     shot starts at the previous shot's logical end), so the boundary
//     timeline is a pure function of the seed and 30 Hz / 60 Hz fake-clock
//     runs agree within 1e-6 at common sample times. When an event is
//     detected on a non-identical frame (vanished subject), the rates anchor
//     it one sample apart and may differ by at most one sample of
//     independent motion at the lower rate — bounded per quantity by the
//     planner's own speed limits (maxAzSpeed/maxElSpeed/maxDistSpeed/
//     maxTargetSpeed × 1/30 s).
//
// Shot IDs are monotonic (`shot-0001`, …): unique per shot, so a trace can
// show them; "no consecutive repeats" is enforced at selection events —
// arcs and the opening hold never re-select the same candidate when another
// qualifies, while quiet phases intentionally inherit the subject the
// preceding arc revealed (continuity, not repetition).
//
// worm#124 (A5 signature shots): candidates may carry an optional `frame`
// hint (composed per authored world by ui/src/signature-shots.js). A HOLD or
// FOLLOW that frames a hinted subject eases its azimuth/elevation/distance
// toward the preferred values over a bounded smoothstep — lead room, horizon
// and foreground without new geometry. Arcs keep the seeded sweep; the quiet
// phase that always follows an arc settles the composition on the inherited
// subject. Bias rates are constructed inside the same speed caps (a convex
// blend of two capped rates is capped), the feedback pose stays exact for
// takeover detection, reduced motion ignores hints, and frameless candidates
// behave byte-identically to the pre-#124 schedule.
//
// worm#125 (A6 event-motivated follow): plan() accepts an optional
// `motivation` input (a subject id, or { id } as granted by
// ui/src/story-follow.js). At the next SELECTION event — the opening hold or
// an arc — an available, non-recent motivated subject takes that selection,
// so an occasional live event (resident milestone, weather front) frames the
// next shot without ever interrupting the current one: the in-flight shot is
// untouched and the event draw stream stays a pure function of the attempt
// counter (the override resolves a draw differently, it never consumes extra
// draws). Quiet phases inherit as usual, unavailable or repeated motivation
// is ignored, reduced motion never applies it, and with no (or an unusable)
// motivation the schedule is byte-identical to the pre-#125 planner.

import { createRng } from "./rng.js";

/**
 * @typedef {"hold" | "arc" | "follow" | "fallback"} ShotPhase
 * // worm#124: optional per-candidate framing hint. Each axis is an absolute
 * // preferred pose value; only the axes present are eased toward, and only
 * // on HOLD/FOLLOW entries. Absent frame ⇒ untouched schedule.
 * @typedef {{ az?: number, el?: number, dist?: number }} FrameHint
 * @typedef {{ id: string, x: number, y?: number, z: number, frame?: FrameHint }} CandidateInput
 * @typedef {{ azimuth: number, elevation: number, distance: number, target: { x: number, y?: number, z: number } }} PoseInput
 * @typedef {{ shotId: string, phase: ShotPhase, targetId: string | null, target: { x: number, y: number, z: number }, azimuth: number, elevation: number, distance: number }} Shot
 * @typedef {{ version: number, internalT: number, wallT: number, shotId: string | null, phase: ShotPhase | null, motion: string, targetId: string | null, attempts: number, lastSelectedId: string | null, trackedId: string | null }} PlannerSnapshot
 */

export const SHOT_PHASE = Object.freeze({
  HOLD: "hold",
  ARC: "arc",
  FOLLOW: "follow",
  FALLBACK: "fallback",
});

export const MOTION = Object.freeze({
  FULL: "full",
  REDUCED: "reduced",
});

const DEG = Math.PI / 180;
// Speed-bound keys are divisors in boundedDuration() and the reframe/fallback
// easings, so a 0 or negative override would yield Infinity/NaN durations.
// Only true finite numbers are accepted as overrides (Number(null),
// Number("") and Number(false) are all 0 and would silently fake a zero
// bound); speed keys are additionally floored to stay positive.
const SPEED_KEYS = new Set(["maxAzSpeed", "maxElSpeed", "maxDistSpeed", "maxTargetSpeed"]);
const SPEED_FLOOR = 1e-6;

/**
 * Tunable defaults (issue #121: "Try 12–22 s holds and 3–6 s eased moves as
 * tunable defaults"). Every value can be overridden per planner via
 * createShotPlanner opts; finite numeric overrides only.
 */
export const SHOT_DEFAULTS = Object.freeze({
  // Private RNG seed (splitmix64, ui/src/rng.js). Never the game RNG.
  seed: 121,
  // Phase durations (seconds). Holds 12–22, eased moves 3–6 (may extend for
  // the speed bound; never below the seeded minimum).
  holdMinS: 12,
  holdMaxS: 22,
  moveMinS: 3,
  moveMaxS: 6,
  // Lateral arc sweep (radians) and the small elevation/distance drift that
  // makes the move read as a camera move, not a spin.
  azSweepMin: 12 * DEG,
  azSweepMax: 34 * DEG,
  elSweepMax: 6 * DEG,
  distSweepMax: 1.5,
  // Speed bounds (peak, rad/s and units/s). Smoothstep peaks at 1.5× mean,
  // so eased durations are extended when a seeded sweep would exceed these.
  maxAzSpeed: 0.3,
  maxElSpeed: 0.12,
  maxDistSpeed: 2.0,
  maxTargetSpeed: 6.0,
  // Resume clamp: a hidden tab can starve frames for minutes; the internal
  // clock advances at most this much per call, so nothing hard-cuts.
  resumeClampS: 0.25,
  // Quiet beat after a user takeover before the schedule resumes.
  cooldownS: 2.5,
  // Vanish/teleport reframe: bounded ease to the new subject, then a quiet
  // hold before the schedule resumes.
  reframeMoveS: 4.0,
  holdEventS: 3.0,
  // A subject that jumps farther than this between frames is treated as
  // teleported (reframe), not chased.
  teleportUnits: 12,
  // User-takeover detection: deviation of an input pose from the commanded
  // pose above these thresholds adopts the input pose.
  takeoverAzRad: 0.05,
  takeoverElRad: 0.05,
  takeoverDistUnits: 0.75,
  takeoverTargetUnits: 3.0,
  // Safe wide framing (also the reduced-motion frame and the fallback).
  defaultAz: Math.PI - 0.2,
  defaultEl: 41 * DEG,
  wideDist: 32,
  distMin: 9,
  finalDistMax: 60,
  // Elevation clamp (finite bounds, just short of the poles).
  elMin: -Math.PI / 2 + 2 * DEG,
  elMax: Math.PI / 2 - 2 * DEG,
  targetYDefault: 0.4,
  targetYMin: 0,
  targetYMax: 40,
  // Portrait/narrow viewports widen the framing so subjects stay in frame.
  aspectWidenRef: 16 / 9,
  aspectMin: 0.2,
  aspectMax: 5,
});

/** Wrap an angle to [-π, π) (shortest-angle representation). */
export function wrapAngle(a) {
  const twoPi = Math.PI * 2;
  let x = a % twoPi;
  if (x >= Math.PI) x -= twoPi;
  if (x < -Math.PI) x += twoPi;
  return x;
}

/** Signed shortest rotation from `from` to `to`, in (-π, π]. */
export function shortestAngleDelta(from, to) {
  return wrapAngle(to - from);
}

/** Smoothstep easing: zero slope at both ends, peak rate 1.5× mean. */
export function smooth01(t) {
  const x = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return x * x * (3 - 2 * x);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function clamp01(v) {
  return clamp(v, 0, 1);
}

function finiteOr(v, d) {
  return Number.isFinite(v) ? v : d;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerp3(a, b, t) {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) };
}

function clampMag(v, cap) {
  return Math.max(-cap, Math.min(cap, v));
}

// worm#124: a composed framing bias never eases inside a span shorter than
// this, so even a tiny preference reads as a deliberate settle, not jitter.
const FRAME_EASE_MIN_S = 2;

function freeze(o) {
  if (o && o.target && typeof o.target === "object") Object.freeze(o.target);
  return Object.freeze(o);
}

function nextShotId(counter) {
  return `shot-${String(counter).padStart(4, "0")}`;
}

/**
 * Create a deterministic shot planner.
 *
 * @param {object} [opts] Finite numeric overrides of SHOT_DEFAULTS (keys
 *   outside SHOT_DEFAULTS are ignored). The seed fixes the private stream;
 *   the same seed replays the identical sequence at any frame rate.
 * @returns {{ plan: (input?: { t?: number, aspect?: number, motion?: string, prefersReducedMotion?: boolean, pose?: PoseInput | null, candidates?: CandidateInput[] | null }) => Shot, snapshot: () => PlannerSnapshot, reframe: (targetId: string) => void }}
 */
export function createShotPlanner(opts = {}) {
  const D = { ...SHOT_DEFAULTS };
  for (const key of Object.keys(SHOT_DEFAULTS)) {
    const v = opts[key];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    D[key] = SPEED_KEYS.has(key) ? Math.max(v, SPEED_FLOOR) : v;
  }

  const rng = createRng(D.seed);
  const EL_MIN = D.elMin;
  const EL_MAX = D.elMax;
  // worm#205: tolerance for "the adopted target already sits on the live
  // subject" when resuming after a takeover cooldown. A HOLD/FOLLOW entry
  // snaps its target to the live subject on the first frame, so ANY
  // residual beyond this is an instantaneous translation — unbounded at
  // the frame rate and outside the bounded re-ease contract. It must go
  // through the bounded reframe ease instead. (takeoverTargetUnits is the
  // takeover *detection* threshold, not a resume-snap allowance.)
  const RESUME_TARGET_EPS = 1e-6;

  // ---- state (all deterministic; no wall-clock, no globals) --------------
  let version = 0;
  let shotCounter = 0;
  let internalT = 0;
  let lastWallT = null;
  // worm#124: aspect of the last emitted frame (step 8). The feedback pose is
  // the display-space shot the renderer applied verbatim at that aspect —
  // takeover comparisons must un-widen it at cmdAspect, not the current one
  // (see step 6).
  let cmdAspect = null;
  // worm#124: the last emitted shot — the pose the renderer applied verbatim
  // and therefore what the next frame's feedback pose reflects (plus any user
  // delta). The takeover baseline: comparing against the NEW command instead
  // folds the planner's own per-frame motion into the "deviation" — with a
  // stall-clamped dt (resumeClampS = 0.25 s) and the bias easing at peak rate
  // (maxAzSpeed × 0.25 = 0.075 rad) that alone crosses takeoverAzRad (0.05)
  // and false-triggers a takeover on every frame gap (e.g. a resize stall).
  let lastCmd = null;
  let attempts = 0; // stream position: schedule attempts made (draws are fixed per attempt)
  let lastEntry = null; // last activated scheduled entry (phase walk)
  let current = null; // active descriptor
  let lastSelectedId = null; // last framed candidate id (no-consecutive-repeat memory)
  let lastValidTarget = null; // frozen target of the last candidate-derived shot (fallback anchor)
  let lastTracked = null; // { id, x, z } teleport guard for the framed subject
  let pendingReframe = null; // worm#122: candidate id awaiting a forced eased reframe (death reacquisition)
  let reduced = null; // reduced-motion state (null in full motion)
  /** @type {string} */
  let motionNow = MOTION.FULL;

  function nextId() {
    return nextShotId(++shotCounter);
  }

  function widenOf(aspect) {
    return Math.max(1, D.aspectWidenRef / clamp(aspect, D.aspectMin, D.aspectMax));
  }

  function defaultPose() {
    return { azimuth: D.defaultAz, elevation: D.defaultEl, distance: D.wideDist, target: { x: 0, y: D.targetYDefault, z: 0 } };
  }

  // worm#122: convert a display-space feedback pose to planner-logical space
  // (the distance carries the viewport widen; targets are not widened).
  function poseToLogical(pose, aspect) {
    return {
      azimuth: wrapAngle(pose.azimuth),
      elevation: clamp(pose.elevation, EL_MIN, EL_MAX),
      distance: clamp(pose.distance / widenOf(aspect), D.distMin, D.finalDistMax),
      target: { x: pose.target.x, y: pose.target.y, z: pose.target.z },
    };
  }

  // ---- input sanitising (missing/nonfinite rejected, never trusted) ------
  function sanitizePose(pose) {
    if (!pose || typeof pose !== "object") return null;
    const az = pose.azimuth;
    const el = pose.elevation;
    const dist = pose.distance;
    if (typeof az !== "number" || typeof el !== "number" || typeof dist !== "number") return null;
    if (!Number.isFinite(az) || !Number.isFinite(el) || !Number.isFinite(dist)) return null;
    const t = pose.target;
    if (!t || typeof t !== "object") return null;
    const x = t.x;
    const z = t.z;
    if (typeof x !== "number" || typeof z !== "number") return null;
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    const yRaw = t.y;
    const y = typeof yRaw === "number" && Number.isFinite(yRaw) ? clamp(yRaw, D.targetYMin, D.targetYMax) : D.targetYDefault;
    return { azimuth: az, elevation: el, distance: dist, target: { x, y, z } };
  }

  // worm#124: per-candidate framing hint. Only true finite numbers qualify
  // (never coerced); az wraps to the shortest representation and el/dist clamp
  // into the planner's own bounds, so a hint can never command an
  // out-of-range pose. An object with no valid axis is no hint at all.
  function sanitizeFrame(raw) {
    if (!raw || typeof raw !== "object") return null;
    const f = {};
    if (typeof raw.az === "number" && Number.isFinite(raw.az)) f.az = wrapAngle(raw.az);
    if (typeof raw.el === "number" && Number.isFinite(raw.el)) f.el = clamp(raw.el, EL_MIN, EL_MAX);
    if (typeof raw.dist === "number" && Number.isFinite(raw.dist)) f.dist = clamp(raw.dist, D.distMin, D.finalDistMax);
    if (f.az === undefined && f.el === undefined && f.dist === undefined) return null;
    return f;
  }

  // worm#125 (A6): the motivated subject id. Accepts the plain string id or
  // the { id } shape story-follow grants; anything else is no motivation at
  // all (the schedule then runs exactly as the pre-A6 planner would).
  function sanitizeMotivation(raw) {
    if (typeof raw === "string") return raw.length > 0 ? raw : null;
    if (raw && typeof raw === "object" && typeof raw.id === "string" && raw.id.length > 0) return raw.id;
    return null;
  }

  function sanitizeCandidates(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for (const c of raw) {
      if (!c || typeof c !== "object") continue;
      const id = c.id;
      if (typeof id !== "string" && typeof id !== "number") continue;
      const key = String(id);
      if (seen.has(key)) continue;
      // Strict geometry: only finite numbers qualify (null/undefined/strings
      // are rejected, never coerced — Number(null) === 0 would fake a hit).
      const x = c.x;
      const z = c.z;
      if (typeof x !== "number" || typeof z !== "number") continue;
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      const yRaw = c.y;
      const y = typeof yRaw === "number" && Number.isFinite(yRaw) ? clamp(yRaw, D.targetYMin, D.targetYMax) : D.targetYDefault;
      seen.add(key);
      // worm#124: carry an optional framing hint (validated per axis; absent
      // axes stay absent so the schedule is untouched).
      const frame = sanitizeFrame(c.frame);
      out.push(frame ? { id: key, x, y, z, frame } : { id: key, x, y, z });
    }
    // Deterministic order: sorted by string id. Selection is order-driven,
    // so caller array order must never influence the stream.
    out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return out;
  }

  function hasId(valid, id) {
    if (id === null || id === undefined) return false;
    return valid.some((c) => c.id === String(id));
  }

  function posOf(valid, id) {
    const key = String(id);
    for (const c of valid) if (c.id === key) return c;
    return null;
  }

  /** Deterministic pick: first sorted candidate that is not the last-framed one. */
  function selectDeterministic(valid) {
    if (!valid.length) return null;
    for (const c of valid) if (c.id !== String(lastSelectedId)) return c.id;
    return valid[0].id; // only candidate available: repeating it is the safe choice
  }

  // ---- schedule generation (fixed draw count per attempt) ----------------
  // Seven u64 draws per attempt keep the stream position a pure function of
  // the attempt count: phase, duration, candidate index, arc sign, sweep,
  // elevation drift, distance drift. Unused draws (dead candidate branch,
  // quiet-phase candidate draw) are still consumed.

  /**
   * @param {Object} from starting pose (logical space)
   * @param {Object[]} valid sanitized candidates
   * @param {string | null} [motivation] worm#125: motivated subject id for
   *   this selection event (null ⇒ the seeded pick stands)
   */
  function makeEntry(from, valid, motivation = null) {
    const phaseDraw = rng.next();
    const durDraw = rng.next();
    let drawIndex;
    if (valid.length > 0) drawIndex = rng.pick(valid.length);
    else { rng.next(); drawIndex = 0; } // dead-branch draw keeps the stream uniform
    const signDraw = rng.next();
    const sweepDraw = rng.next();
    const elDraw = rng.next();
    const distDraw = rng.next();

    const index = attempts;
    attempts += 1;

    // Phase walk: the opening sequence is hold → arc → follow, then the
    // cadence is arc → quiet → arc (every move is followed by a rest).
    let phase;
    if (index === 0) phase = SHOT_PHASE.HOLD;
    else if (index === 1) phase = SHOT_PHASE.ARC;
    else if (index === 2) phase = SHOT_PHASE.FOLLOW;
    else if (!lastEntry || lastEntry.phase === SHOT_PHASE.ARC) phase = phaseDraw < 0.5 ? SHOT_PHASE.FOLLOW : SHOT_PHASE.HOLD;
    else phase = SHOT_PHASE.ARC;

    const durS = phase === SHOT_PHASE.ARC
      ? D.moveMinS + durDraw * (D.moveMaxS - D.moveMinS)
      : D.holdMinS + durDraw * (D.holdMaxS - D.holdMinS);

    // Candidate resolution. Selection events (arcs, opening hold) pick a
    // fresh candidate and never repeat the previous selection when another
    // qualifies. Quiet phases inherit the subject the preceding arc revealed
    // — continuity, and it keeps arc→quiet handoffs cut-free.
    let targetId = null;
    const selection = phase === SHOT_PHASE.ARC || index === 0;
    if (valid.length) {
      if (selection) {
        const alt = valid.filter((c) => c.id !== String(lastSelectedId));
        const pool = valid.length >= 2 && alt.length ? alt : valid;
        targetId = pool[drawIndex % pool.length].id;
        // worm#125 (A6): event motivation. An available, non-recent motivated
        // subject takes THIS selection. The draw above was consumed either
        // way — the stream stays a pure function of the attempt counter and
        // only the resolution changes. Unavailable or repeating motivation
        // leaves the seeded pick standing (byte-identical schedule).
        if (motivation !== null && motivation !== String(lastSelectedId) && hasId(valid, motivation)) {
          targetId = motivation;
        }
      } else if (hasId(valid, lastSelectedId)) {
        targetId = String(lastSelectedId);
      } else {
        targetId = selectDeterministic(valid);
      }
    }

    const entry = {
      index,
      shotId: nextId(),
      phase,
      durS,
      drawIndex,
      targetId,
      from: {
        azimuth: from.azimuth,
        elevation: clamp(from.elevation, EL_MIN, EL_MAX),
        distance: clamp(from.distance, D.distMin, D.finalDistMax),
        target: { x: from.target.x, y: from.target.y, z: from.target.z },
      },
      deltas: null,
      // worm#122: opening-hold pullback for a live entry (attached in plan
      // when the opening shot is seeded from the fed-back camera pose).
      widenIn: null,
      startT: internalT,
      endT: internalT + durS,
    };
    if (phase === SHOT_PHASE.ARC) {
      entry.deltas = {
        dAz: (signDraw < 0.5 ? -1 : 1) * (D.azSweepMin + sweepDraw * (D.azSweepMax - D.azSweepMin)),
        dEl: (elDraw - 0.5) * 2 * D.elSweepMax,
        dDist: (distDraw - 0.5) * 2 * D.distSweepMax,
      };
    }
    // worm#124: signature framing. A HOLD/FOLLOW whose subject carries a frame
    // hint eases its az/el/dist toward the composed preference over a bounded
    // span; arcs keep the seeded sweep untouched (the quiet phase that always
    // follows an arc inherits the subject and settles the composition there).
    if (entry.phase !== SHOT_PHASE.ARC && entry.targetId !== null && valid.length) {
      const cand = posOf(valid, entry.targetId);
      const hint = cand && cand.frame;
      if (hint) entry.bias = makeBias(entry.from, hint);
    }
    return entry;
  }

  /**
   * worm#124: the composed framing bias for a hinted entry. Goals are the
   * hint's absolute preferences (already clamped by sanitizeFrame); the ease
   * span keeps the smoothstep's 1.5× peak rate inside the same speed caps the
   * arcs are bounded by, so blending the bias over the scheduled pose can
   * never exceed them — a convex combination of two capped rates is capped.
   * @param {{ azimuth: number, elevation: number, distance: number }} from
   * @param {FrameHint} hint
   */
  function makeBias(from, hint) {
    const azGoal = hint.az !== undefined ? hint.az : from.azimuth;
    const elGoal = hint.el !== undefined ? clamp(hint.el, EL_MIN, EL_MAX) : from.elevation;
    const distGoal = hint.dist !== undefined ? clamp(hint.dist, D.distMin, D.finalDistMax) : from.distance;
    let easeDur = FRAME_EASE_MIN_S;
    if (hint.az !== undefined)
      easeDur = Math.max(easeDur, (1.5 * Math.abs(shortestAngleDelta(from.azimuth, azGoal))) / D.maxAzSpeed);
    if (hint.el !== undefined)
      easeDur = Math.max(easeDur, (1.5 * Math.abs(elGoal - from.elevation)) / D.maxElSpeed);
    if (hint.dist !== undefined)
      easeDur = Math.max(easeDur, (1.5 * Math.abs(distGoal - from.distance)) / D.maxDistSpeed);
    return { az: azGoal, el: elGoal, dist: distGoal, easeDur, hint };
  }

  /** Duration needed so peak eased rates (1.5× mean) stay within bounds. */
  function boundedDuration(deltas, from, live) {
    if (!deltas) return 0;
    const need = (mag, speed) => (mag > 0 ? (1.5 * mag) / speed : 0);
    let needS = Math.max(
      need(Math.abs(deltas.dAz), D.maxAzSpeed),
      need(Math.abs(deltas.dEl), D.maxElSpeed),
      need(Math.abs(deltas.dDist), D.maxDistSpeed),
    );
    if (live) {
      needS = Math.max(needS, need(Math.hypot(live.x - from.target.x, live.z - from.target.z), D.maxTargetSpeed));
    }
    return needS;
  }

  function startEntry(from, valid, anchorT = null, motivation = null) {
    const entry = makeEntry(from, valid, motivation);
    if (!entry.targetId) {
      // No valid candidate: the attempt is dead (draws already consumed —
      // stream position stays a pure function of attempts). Hold wide.
      startFallback(from);
      return;
    }
    if (entry.phase === SHOT_PHASE.ARC && entry.deltas) {
      const live = posOf(valid, entry.targetId);
      // Bounded speed wins over the seeded 3–6 s span: extend, never cut.
      entry.durS = Math.max(entry.durS, boundedDuration(entry.deltas, entry.from, live));
      entry.deltas.dAz = clampMag(entry.deltas.dAz, (D.maxAzSpeed * entry.durS) / 1.5);
      entry.deltas.dEl = clampMag(entry.deltas.dEl, (D.maxElSpeed * entry.durS) / 1.5);
      entry.deltas.dDist = clampMag(entry.deltas.dDist, (D.maxDistSpeed * entry.durS) / 1.5);
    }
    // worm#124: the composed framing ease is part of the shot — extend the
    // span to cover it (never cut), exactly like the speed bound above.
    if (entry.bias) entry.durS = Math.max(entry.durS, entry.bias.easeDur);
    // Logical anchoring: a chained shot starts at the previous shot's
    // logical end, not at the observed sample time. The boundary timeline
    // is then a pure function of the seed — identical at every frame rate —
    // so 30 Hz and 60 Hz runs chain at the same logical times and only the
    // observation of the boundary differs by at most one frame.
    entry.startT = anchorT !== null ? anchorT : internalT;
    entry.endT = entry.startT + entry.durS;
    current = { kind: "entry", entry };
    lastEntry = entry;
    lastSelectedId = entry.targetId;
    lastTracked = null;
    version += 1;
  }

  function startReframe(from, pickId, valid) {
    const live = posOf(valid, pickId);
    const dTgt = live ? Math.hypot(live.x - from.target.x, live.z - from.target.z) : 0;
    const easeDur = Math.max(D.reframeMoveS, (1.5 * dTgt) / D.maxTargetSpeed);
    current = {
      kind: "reframe",
      shotId: nextId(),
      startT: internalT,
      easeDur,
      easeEnd: internalT + easeDur,
      holdUntil: internalT + easeDur + D.holdEventS,
      from: {
        azimuth: from.azimuth,
        elevation: clamp(from.elevation, EL_MIN, EL_MAX),
        distance: clamp(from.distance, D.distMin, D.finalDistMax),
      },
      targetFrom: { x: from.target.x, y: from.target.y, z: from.target.z },
      targetId: pickId,
      lastLive: live ? { x: live.x, z: live.z } : null,
    };
    lastSelectedId = pickId;
    lastTracked = live ? { id: pickId, x: live.x, z: live.z } : null;
    version += 1;
  }

  /**
   * Request a forced eased reframe to `targetId` (worm#122 death
   * reacquisition). The reframe lands on the next plan() where the subject
   * is a valid candidate, easing from the current pose — a respawn under the
   * teleport threshold would otherwise read as ordinary motion and cut.
   * @param {string} targetId candidate id to reacquire
   */
  function reframe(targetId) {
    if (typeof targetId === "string" && targetId.length > 0) pendingReframe = targetId;
  }

  function startFallback(from) {
    const tgt = lastValidTarget ?? { x: 0, y: D.targetYDefault, z: 0 };
    const dAz = Math.abs(shortestAngleDelta(from.azimuth, D.defaultAz));
    const dEl = Math.abs(from.elevation - D.defaultEl);
    const dDist = Math.abs(from.distance - D.wideDist);
    const dTgt = Math.hypot(from.target.x - tgt.x, from.target.z - tgt.z);
    const easeDur = Math.max(
      D.reframeMoveS,
      (1.5 * dAz) / D.maxAzSpeed,
      (1.5 * dEl) / D.maxElSpeed,
      (1.5 * dDist) / D.maxDistSpeed,
      (1.5 * dTgt) / D.maxTargetSpeed,
    );
    current = {
      kind: "fallback",
      shotId: nextId(),
      startT: internalT,
      easeDur,
      easeEnd: internalT + easeDur,
      from: {
        azimuth: from.azimuth,
        elevation: clamp(from.elevation, EL_MIN, EL_MAX),
        distance: clamp(from.distance, D.distMin, D.finalDistMax),
      },
      fromTarget: { x: from.target.x, y: from.target.y, z: from.target.z },
      target: { x: tgt.x, y: tgt.y, z: tgt.z },
    };
    lastTracked = null;
    version += 1;
  }

  function startCooldown(pose, phase, targetId, mode, resumeAt, pausedEntry = null) {
    current = {
      kind: "cooldown",
      shotId: nextId(),
      phase,
      targetId,
      pose: {
        azimuth: pose.azimuth,
        elevation: clamp(pose.elevation, EL_MIN, EL_MAX),
        distance: clamp(pose.distance, D.distMin, D.finalDistMax),
        target: { x: pose.target.x, y: pose.target.y, z: pose.target.z },
      },
      resumeAt,
      mode,
      pausedEntry,
    };
    lastTracked = null;
    version += 1;
  }

  /** User takeover: hold the input pose verbatim for one cooldown beat. */
  function startAdopt(pose, aspect) {
    const held = {
      azimuth: wrapAngle(pose.azimuth),
      elevation: clamp(pose.elevation, EL_MIN, EL_MAX),
      distance: clamp(pose.distance / widenOf(aspect), D.distMin, D.finalDistMax),
      target: { x: pose.target.x, y: pose.target.y, z: pose.target.z },
    };
    const wasEntry = current && current.kind === "entry";
    // worm#205: a real drag spans several deviating frames, so startAdopt
    // fires repeatedly for one gesture. The first adopt parks the
    // interrupted entry as `pausedEntry`; every later adopt of the SAME
    // gesture sees the adopt-cooldown as `current` and must CARRY that
    // paused entry forward instead of degrading to "generate" — otherwise
    // the bounded reanchor guard in resolveCooldown never runs and the
    // resume cuts the target straight to the new shot's subject.
    const carried = !wasEntry && current && current.kind === "cooldown" && current.mode === "reanchor"
      ? current.pausedEntry
      : null;
    const pausedEntry = wasEntry ? current.entry : carried;
    if (pausedEntry) {
      // Reanchor on resume: the paused shot replays from the adopted pose.
      pausedEntry.from = { ...held, target: { ...held.target } };
    }
    startCooldown(held, SHOT_PHASE.HOLD, null, pausedEntry ? "reanchor" : "generate", internalT + D.cooldownS, pausedEntry);
    lastEntry = null;
    lastSelectedId = null;
  }

  function resolveCooldown(valid, motivation = null) {
    const c = current;
    if (c.mode === "reanchor" && c.pausedEntry) {
      const e = c.pausedEntry;
      const live = posOf(valid, e.targetId);
      // entryPose snaps the target to live for HOLD/FOLLOW, so a residual
      // from the adopted (user-panned or drifted) pose would hard-cut at
      // the frame rate. Ease back via a bounded reframe instead.
      if ((e.phase === SHOT_PHASE.HOLD || e.phase === SHOT_PHASE.FOLLOW) && live
        && Math.hypot(live.x - e.from.target.x, live.z - e.from.target.z) > RESUME_TARGET_EPS) {
        startReframe(c.pose, e.targetId, valid);
        return;
      }
      // ARC re-anchors with user-adjusted deltas; without re-bounding durS the
      // eased motion can exceed the speed caps. Recompute like startEntry does.
      if (e.phase === SHOT_PHASE.ARC && e.deltas) {
        e.durS = Math.max(e.durS, boundedDuration(e.deltas, e.from, live));
        e.deltas.dAz = clampMag(e.deltas.dAz, (D.maxAzSpeed * e.durS) / 1.5);
        e.deltas.dEl = clampMag(e.deltas.dEl, (D.maxElSpeed * e.durS) / 1.5);
        e.deltas.dDist = clampMag(e.deltas.dDist, (D.maxDistSpeed * e.durS) / 1.5);
      }
      // worm#124: the adopted pose replaced `from` — re-bound the framing
      // bias against it (the goals are absolute preferences and still hold;
      // only the required ease span changes), extending durS when the
      // adopted pose sits farther from the composition.
      if (e.bias) {
        e.bias.easeDur = makeBias(e.from, e.bias.hint).easeDur;
        e.durS = Math.max(e.durS, e.bias.easeDur);
      }
      e.startT = internalT;
      e.endT = internalT + e.durS;
      current = { kind: "entry", entry: e };
      lastEntry = e;
      lastSelectedId = e.targetId;
      lastTracked = null;
    } else if (c.mode === "recover" && valid.length) {
      startReframe(c.pose, selectDeterministic(valid), valid);
      return;
    } else if (valid.length) {
      startEntry({ ...c.pose }, valid, null, motivation);
      // worm#205: a HOLD/FOLLOW entryPose snaps the target to the live
      // subject on its first frame. Resuming from an adopted (user-panned)
      // pose that is an unbounded cut — the #156 soak measured 202–466 u/s
      // landing on the arena `center` candidate against the 40 u/s
      // snap-back ceiling. Any residual must ease back through the bounded
      // reframe. An ARC is exempt: it eases from the adopted pose and
      // boundedDuration already covers its target distance, so replacing it
      // would discard the seeded orbit for a transition that is already
      // bounded.
      const e = current.kind === "entry" ? current.entry : null;
      const live = e && e.targetId !== null ? posOf(valid, e.targetId) : null;
      if (live && (e.phase === SHOT_PHASE.HOLD || e.phase === SHOT_PHASE.FOLLOW)
        && Math.hypot(live.x - c.pose.target.x, live.z - c.pose.target.z) > RESUME_TARGET_EPS) {
        startReframe(c.pose, e.targetId, valid);
      }
      return;
    } else {
      startFallback(c.pose);
      return;
    }
    version += 1;
  }

  // ---- pose helpers -------------------------------------------------------

  /** Base (unwrapped, pre-widen) commanded pose of the active descriptor. */
  function currentPose(valid) {
    const c = current;
    if (!c) return defaultPose();
    if (c.kind === "entry") return entryPose(c.entry, valid, internalT);
    if (c.kind === "reframe") {
      const live = posOf(valid, c.targetId);
      const span = c.easeEnd - c.startT;
      const p = span > 0 ? smooth01(clamp01((internalT - c.startT) / span)) : 1;
      const target = live ? lerp3(c.targetFrom, live, p) : { ...c.targetFrom };
      return { azimuth: c.from.azimuth, elevation: c.from.elevation, distance: c.from.distance, target };
    }
    if (c.kind === "fallback") {
      const span = c.easeEnd - c.startT;
      const p = span > 0 ? smooth01(clamp01((internalT - c.startT) / span)) : 1;
      return {
        azimuth: c.from.azimuth + shortestAngleDelta(c.from.azimuth, D.defaultAz) * p,
        elevation: lerp(c.from.elevation, D.defaultEl, p),
        distance: lerp(c.from.distance, D.wideDist, p),
        target: lerp3(c.fromTarget, c.target, p),
      };
    }
    return { ...c.pose, target: { ...c.pose.target } };
  }

  /**
   * worm#124: blend a scheduled hold/follow pose toward the composed framing
   * bias over the bias's bounded ease span. Only hinted axes move; the blend
   * is a pure function of (entry, t), so the feedback pose stays in lockstep
   * with the commanded pose (takeover detection exact) and 30/60 Hz runs
   * agree. Arcs never carry a bias, so their seeded sweep is untouched.
   */
  function applyBias(e, base, t) {
    const b = e.bias;
    if (!b) return base;
    const p = b.easeDur > 0 ? smooth01(clamp01((t - e.startT) / b.easeDur)) : 1;
    const hint = b.hint;
    return {
      azimuth: hint.az !== undefined ? base.azimuth + shortestAngleDelta(base.azimuth, b.az) * p : base.azimuth,
      elevation: hint.el !== undefined ? lerp(base.elevation, b.el, p) : base.elevation,
      distance: hint.dist !== undefined ? lerp(base.distance, b.dist, p) : base.distance,
      target: base.target,
    };
  }

  function entryPose(e, valid, t) {
    const live = e.targetId !== null ? posOf(valid, e.targetId) : null;
    const target = live ? { x: live.x, y: live.y, z: live.z } : { ...e.from.target };
    if (e.phase === SHOT_PHASE.ARC && e.deltas) {
      const span = e.endT - e.startT;
      const p = span > 0 ? smooth01(clamp01((t - e.startT) / span)) : 1;
      return {
        azimuth: e.from.azimuth + e.deltas.dAz * p,
        elevation: clamp(e.from.elevation + e.deltas.dEl * p, EL_MIN, EL_MAX),
        distance: clamp(e.from.distance + e.deltas.dDist * p, D.distMin, D.finalDistMax),
        target: live ? lerp3(e.from.target, live, p) : { ...e.from.target },
      };
    }
    // worm#122: the live-entry opening hold eases out from the viewer's
    // framing to the wide establishing distance; the target eases to the
    // chosen subject over the same span, so entry never cuts.
    if (e.widenIn) {
      const w = e.widenIn;
      const p = w.easeDur > 0 ? smooth01(clamp01((t - e.startT) / w.easeDur)) : 1;
      return applyBias(e, {
        azimuth: e.from.azimuth,
        elevation: clamp(e.from.elevation, EL_MIN, EL_MAX),
        distance: lerp(w.distFrom, w.distGoal, p),
        target: live ? lerp3(w.targetFrom, live, p) : { ...w.targetFrom },
      }, t);
    }
    return applyBias(e, { azimuth: e.from.azimuth, elevation: e.from.elevation, distance: e.from.distance, target }, t);
  }

  function goalPose(e, valid) {
    const live = e.targetId !== null ? posOf(valid, e.targetId) : null;
    const target = live ? { x: live.x, y: live.y, z: live.z } : { ...e.from.target };
    if (e.phase === SHOT_PHASE.ARC && e.deltas) {
      return {
        azimuth: e.from.azimuth + e.deltas.dAz,
        elevation: clamp(e.from.elevation + e.deltas.dEl, EL_MIN, EL_MAX),
        distance: clamp(e.from.distance + e.deltas.dDist, D.distMin, D.finalDistMax),
        target,
      };
    }
    // worm#122: a pullback entry chains on at its eased wide distance, so the
    // opening hold's pullback is never undone by the next shot's start pose.
    // worm#124: the goal carries the same bias blend at the entry's end (the
    // span extension in startEntry guarantees p === 1 there), so chained
    // entries start from the composed framing and never step.
    return applyBias(e, {
      azimuth: e.from.azimuth,
      elevation: clamp(e.from.elevation, EL_MIN, EL_MAX),
      distance: e.widenIn ? e.widenIn.distGoal : e.from.distance,
      target,
    }, e.endT);
  }

  // ---- output -------------------------------------------------------------

  function shotOf(desc, valid, aspect) {
    const widen = widenOf(aspect);
    if (desc.kind === "entry") {
      const e = desc.entry;
      const base = entryPose(e, valid, internalT);
      return freeze({
        shotId: e.shotId,
        phase: e.phase,
        targetId: e.targetId,
        target: base.target,
        azimuth: wrapAngle(base.azimuth),
        elevation: clamp(base.elevation, EL_MIN, EL_MAX),
        distance: clamp(base.distance * widen, D.distMin, D.finalDistMax),
      });
    }
    if (desc.kind === "reframe") {
      const live = posOf(valid, desc.targetId);
      const span = desc.easeEnd - desc.startT;
      const p = span > 0 ? smooth01(clamp01((internalT - desc.startT) / span)) : 1;
      const target = live ? lerp3(desc.targetFrom, live, p) : { ...desc.targetFrom };
      return freeze({
        shotId: desc.shotId,
        phase: internalT >= desc.easeEnd ? SHOT_PHASE.HOLD : SHOT_PHASE.ARC,
        targetId: desc.targetId,
        target,
        azimuth: wrapAngle(desc.from.azimuth),
        elevation: clamp(desc.from.elevation, EL_MIN, EL_MAX),
        distance: clamp(desc.from.distance * widen, D.distMin, D.finalDistMax),
      });
    }
    if (desc.kind === "fallback") {
      const span = desc.easeEnd - desc.startT;
      const p = span > 0 ? smooth01(clamp01((internalT - desc.startT) / span)) : 1;
      return freeze({
        shotId: desc.shotId,
        phase: SHOT_PHASE.FALLBACK,
        targetId: null,
        target: lerp3(desc.fromTarget, desc.target, p),
        azimuth: wrapAngle(desc.from.azimuth + shortestAngleDelta(desc.from.azimuth, D.defaultAz) * p),
        elevation: clamp(lerp(desc.from.elevation, D.defaultEl, p), EL_MIN, EL_MAX),
        distance: clamp(lerp(desc.from.distance, D.wideDist, p) * widen, D.distMin, D.finalDistMax),
      });
    }
    // cooldown: held pose, verbatim
    return freeze({
      shotId: desc.shotId,
      phase: desc.phase,
      targetId: desc.targetId,
      target: { ...desc.pose.target },
      azimuth: wrapAngle(desc.pose.azimuth),
      elevation: clamp(desc.pose.elevation, EL_MIN, EL_MAX),
      distance: clamp(desc.pose.distance * widen, D.distMin, D.finalDistMax),
    });
  }

  // ---- reduced motion: static framing, no orbit, no shake -----------------

  function enterReduced(valid) {
    const base = current ? currentPose(valid) : defaultPose();
    const pickId = valid.length ? selectDeterministic(valid) : null;
    const live = pickId ? posOf(valid, pickId) : null;
    const dTgt = live ? Math.hypot(live.x - base.target.x, live.z - base.target.z) : 0;
    const easeDur = Math.max(D.reframeMoveS, (1.5 * dTgt) / D.maxTargetSpeed);
    reduced = {
      shotId: nextId(),
      azimuth: wrapAngle(base.azimuth),
      elevation: clamp(base.elevation, EL_MIN, EL_MAX),
      distFrom: clamp(base.distance, D.distMin, D.finalDistMax),
      targetFrom: { x: base.target.x, y: base.target.y, z: base.target.z },
      lastOut: { x: base.target.x, y: base.target.y, z: base.target.z },
      targetId: pickId,
      lastLive: live ? { x: live.x, z: live.z } : null,
      startT: internalT,
      easeDur,
      easeEnd: internalT + easeDur,
      fallback: null, // empty-candidate ease sub-state (anchored in reducedShot)
    };
    version += 1;
  }

  function reducedShot(valid, aspect) {
    const widen = widenOf(aspect);
    const r = reduced;
    if (!valid.length) {
      // Empty-candidate fallback: a bounded ease with fixed endpoints over an
      // interval anchored at the transition. The previous per-frame chase of
      // lastOut was frame-rate dependent (each rate took a different number of
      // lerp steps) and hard-cut once that stale interval elapsed.
      if (!r.fallback) {
        const span = r.easeEnd - r.startT;
        const pNow = span > 0 ? smooth01(clamp01((internalT - r.startT) / span)) : 1;
        r.fallback = {
          targetFrom: { ...r.lastOut },
          distFrom: lerp(r.distFrom, D.wideDist, pNow),
          startT: internalT,
          easeDur: D.reframeMoveS,
          easeEnd: internalT + D.reframeMoveS,
          tgt: lastValidTarget ?? { x: 0, y: D.targetYDefault, z: 0 },
        };
      }
      const f = r.fallback;
      const fspan = f.easeEnd - f.startT;
      const p = fspan > 0 ? smooth01(clamp01((internalT - f.startT) / fspan)) : 1;
      const target = lerp3(f.targetFrom, f.tgt, p);
      r.lastOut = target;
      return freeze({
        shotId: r.shotId,
        phase: SHOT_PHASE.FALLBACK,
        targetId: null,
        target,
        azimuth: wrapAngle(r.azimuth),
        elevation: clamp(r.elevation, EL_MIN, EL_MAX),
        distance: clamp(lerp(f.distFrom, D.wideDist, p) * widen, D.distMin, D.finalDistMax),
      });
    }
    // Candidates are back: drop the empty-fallback ease and re-anchor the main
    // ease from where the fallback left off, so the subject eases in without a
    // snap (and a later re-emptying re-anchors afresh instead of reusing this).
    if (r.fallback) {
      const f = r.fallback;
      const fspan = f.easeEnd - f.startT;
      const fp = fspan > 0 ? smooth01(clamp01((internalT - f.startT) / fspan)) : 1;
      r.targetFrom = { ...r.lastOut };
      r.distFrom = lerp(f.distFrom, D.wideDist, fp);
      r.startT = internalT;
      r.easeDur = D.reframeMoveS;
      r.easeEnd = internalT + D.reframeMoveS;
      r.fallback = null;
    }
    // Subject re-resolution (vanish/teleport → bounded re-ease, never a cut).
    if (!hasId(valid, r.targetId)) {
      const curSpan = r.easeEnd - r.startT;
      const curP = curSpan > 0 ? smooth01(clamp01((internalT - r.startT) / curSpan)) : 1;
      const pickId = selectDeterministic(valid);
      r.targetId = pickId;
      r.targetFrom = { ...r.lastOut };
      r.distFrom = lerp(r.distFrom, D.wideDist, curP);
      r.startT = internalT;
      const live = posOf(valid, pickId);
      r.easeDur = Math.max(D.reframeMoveS, live ? (1.5 * Math.hypot(live.x - r.lastOut.x, live.z - r.lastOut.z)) / D.maxTargetSpeed : 0);
      r.easeEnd = internalT + r.easeDur;
      r.lastLive = live ? { x: live.x, z: live.z } : null;
      version += 1;
    }
    const live = posOf(valid, r.targetId);
    if (live) {
      if (r.lastLive && Math.hypot(live.x - r.lastLive.x, live.z - r.lastLive.z) > D.teleportUnits) {
        const curSpan = r.easeEnd - r.startT;
        const curP = curSpan > 0 ? smooth01(clamp01((internalT - r.startT) / curSpan)) : 1;
        r.targetFrom = { ...r.lastOut };
        r.distFrom = lerp(r.distFrom, D.wideDist, curP);
        r.startT = internalT;
        r.easeDur = Math.max(D.reframeMoveS, (1.5 * Math.hypot(live.x - r.lastOut.x, live.z - r.lastOut.z)) / D.maxTargetSpeed);
        r.easeEnd = internalT + r.easeDur;
        version += 1;
      }
      r.lastLive = { x: live.x, z: live.z };
    }
    const span = r.easeEnd - r.startT;
    const p = span > 0 ? smooth01(clamp01((internalT - r.startT) / span)) : 1;
    const target = live ? lerp3(r.targetFrom, live, p) : { ...r.targetFrom };
    r.lastOut = target;
    return freeze({
      shotId: r.shotId,
      phase: SHOT_PHASE.HOLD,
      targetId: r.targetId,
      target,
      azimuth: wrapAngle(r.azimuth), // frozen: no orbit
      elevation: clamp(r.elevation, EL_MIN, EL_MAX),
      distance: clamp(lerp(r.distFrom, D.wideDist, p) * widen, D.distMin, D.finalDistMax),
    });
  }

  function exitReduced() {
    const r = reduced;
    // Hand off the distance the reduced frame was actually displaying (main
    // ease or empty fallback), not a hardcoded wideDist — exiting mid-ease
    // must not snap the distance.
    let dist;
    if (r.fallback) {
      const fspan = r.fallback.easeEnd - r.fallback.startT;
      const fp = fspan > 0 ? smooth01(clamp01((internalT - r.fallback.startT) / fspan)) : 1;
      dist = lerp(r.fallback.distFrom, D.wideDist, fp);
    } else {
      const span = r.easeEnd - r.startT;
      const p = span > 0 ? smooth01(clamp01((internalT - r.startT) / span)) : 1;
      dist = lerp(r.distFrom, D.wideDist, p);
    }
    const pose = {
      azimuth: r.azimuth,
      elevation: r.elevation,
      distance: dist,
      target: { ...r.lastOut },
    };
    reduced = null;
    startCooldown(pose, SHOT_PHASE.HOLD, r.targetId, "generate", internalT + D.cooldownS);
  }

  // ---- takeover detection ---------------------------------------------------

  function deviates(cmd, pose) {
    const dAz = Math.abs(shortestAngleDelta(cmd.azimuth, pose.azimuth));
    const dEl = Math.abs(cmd.elevation - pose.elevation);
    // worm#122: the planner's reachable range is [distMin, finalDistMax] in
    // display space. A pose beyond the cap (a phone viewer entering from the
    // follow cam's widened distance) is out of range, not a deviation — the
    // commanded output already sits at the furthest the planner can reach.
    const poseDist = clamp(pose.distance, D.distMin, D.finalDistMax);
    const dDist = Math.abs(cmd.distance - poseDist);
    const dTarget = Math.hypot(cmd.target.x - pose.target.x, cmd.target.z - pose.target.z);
    return dAz > D.takeoverAzRad || dEl > D.takeoverElRad || dDist > D.takeoverDistUnits || dTarget > D.takeoverTargetUnits;
  }

  // ---- main entry point -----------------------------------------------------

  /**
   * Plan the shot for the frame described by `input`. Pure: same inputs →
   * same output. The caller owns the clock — elapsed seconds are injected,
   * never read from a global. `input` carries: `t` (elapsed seconds, deltas
   * clamped to resumeClampS), `aspect` (viewport width/height), `motion`
   * (MOTION.FULL or MOTION.REDUCED; `prefersReducedMotion: true` is an
   * alias), `pose` (current/last commanded pose in display space — feedback
   * or takeover; distances outside the planner's [distMin, finalDistMax]
   * range read as in-range, not as a grab), `candidates` (stable candidate
   * list), `motivation` (worm#125: optional motivated subject id or { id } —
   * applies to the next selection event only; see the module header).
   * @param {{ t?: number, aspect?: number, motion?: string, prefersReducedMotion?: boolean, pose?: PoseInput, candidates?: CandidateInput[], motivation?: string | { id?: string } | null }} [input]
   * @returns {Shot} Frozen shot descriptor.
   */
  function plan(input = {}) {
    const aspect = clamp(finiteOr(Number(input.aspect), 16 / 9), D.aspectMin, D.aspectMax);
    const reducedWanted = input.motion === MOTION.REDUCED || input.prefersReducedMotion === true;

    // 1. Clock: elapsed deltas are clamped (hidden-tab gaps never hard-cut).
    //    lastWallT is a monotonic high-water mark of *valid* timestamps only:
    //    a nonfinite (NaN) or backward t is a true no-op — no delta and no
    //    mark corruption — so a dropped or out-of-order frame can never make
    //    the next valid frame leap forward by resumeClampS.
    const rawT = Number(input.t);
    let dt = 0;
    if (Number.isFinite(rawT)) {
      if (lastWallT === null) {
        lastWallT = rawT; // first valid sample anchors the clock; no delta yet
      } else if (rawT >= lastWallT) {
        dt = clamp(rawT - lastWallT, 0, D.resumeClampS);
        lastWallT = rawT;
      }
      // rawT < lastWallT: backward timestamp — no-op.
    }
    internalT += dt;

    const valid = sanitizeCandidates(input.candidates);
    const pose = sanitizePose(input.pose);
    // worm#125 (A6): sanitized once per frame; consumed only when a selection
    // event is generated — the reduced-motion branch below returns before any
    // generation, so motivation never applies under reduced motion.
    const motivation = sanitizeMotivation(input.motivation);

    // 2. Motion preference transitions.
    if (reducedWanted && !reduced) enterReduced(valid);
    else if (!reducedWanted && reduced) exitReduced();
    motionNow = reducedWanted ? MOTION.REDUCED : MOTION.FULL;

    // 3. Reduced motion: static framing only.
    if (reduced) {
      const shot = reducedShot(valid, aspect);
      lastCmd = shot; // applied verbatim — the next frame's feedback baseline
      cmdAspect = aspect;
      return shot;
    }

    // 4. Ensure a current shot exists.
    if (!current) {
      // worm#122: seed the opening shot from the live camera pose when one is
      // fed back, and ease it out to the wide establishing distance, so
      // entering Observe pulls back from the viewer's framing instead of
      // cutting to the planner default and tripping takeover detection on
      // the first frame.
      const from = pose ? poseToLogical(pose, aspect) : defaultPose();
      if (valid.length) {
        startEntry(from, valid, null, motivation);
        if (pose && current.kind === "entry" && current.entry.index === 0) {
          // Opening-hold pullback: a bounded ease from the viewer's distance
          // out to the wide establishing distance, with the target easing to
          // the chosen subject over the same span — the held pose never snaps
          // to the subject and the takeover check sees no deviation.
          const e = current.entry;
          const live = posOf(valid, e.targetId);
          const dDist = Math.abs(D.wideDist - from.distance);
          const dTgt = live ? Math.hypot(live.x - from.target.x, live.z - from.target.z) : 0;
          e.widenIn = {
            distFrom: from.distance,
            distGoal: D.wideDist,
            targetFrom: { x: from.target.x, y: from.target.y, z: from.target.z },
            easeDur: Math.max(D.reframeMoveS, (1.5 * dDist) / D.maxDistSpeed, (1.5 * dTgt) / D.maxTargetSpeed),
          };
          // worm#124: when the opening hold frames a hinted subject, the
          // pullback IS the composition — the distance goal becomes the
          // preferred distance and both eases share one span (the blend then
          // collapses algebraically to a single bounded ease from the viewer's
          // distance to the composed one), and the hold extends to cover it.
          if (e.bias && e.bias.hint.dist !== undefined) {
            const wEase = Math.max(e.widenIn.easeDur, e.bias.easeDur);
            e.widenIn.easeDur = wEase;
            e.bias.easeDur = wEase;
            e.widenIn.distGoal = e.bias.dist;
            e.durS = Math.max(e.durS, wEase);
            e.endT = e.startT + e.durS; // endT gates the chain (step 7)
          }
          version += 1;
        }
      } else {
        startFallback(from);
      }
    }

    // 4b. Forced reframe (worm#122 death reacquisition): a death request
    // reacquires the named subject with a bounded ease on the first frame it
    // is a valid candidate, whichever shot kind was active. The ease starts
    // from the fed-back camera pose — the viewer's actual framing — so a
    // respawn under the teleport threshold eases into view instead of
    // cutting, and the takeover check on the same frame sees no deviation.
    if (pendingReframe !== null && current && hasId(valid, pendingReframe)) {
      const reacquire = pendingReframe;
      pendingReframe = null;
      startReframe(pose ? poseToLogical(pose, aspect) : currentPose(valid), reacquire, valid);
    }

    // 5. Subject integrity: a vanished/teleported subject reframes, never cuts.
    //    worm#124: every transition here eases from the VIEWER'S ACTUAL
    //    FRAMING — the fed-back pose (un-widened at the aspect it was
    //    commanded at), exactly like the 4b forced reframe. currentPose()
    //    reads the live candidate position through the entry output, so a
    //    teleported subject or a vanished pool would otherwise seed the ease
    //    FROM the jump itself (targetFrom = post-teleport live position) and
    //    the "bounded" reframe would cut on its first frame. With the
    //    worm#124 takeover baseline (lastCmd), the old accidental adopt that
    //    masked this no longer fires on planner-side jumps, so the ease must
    //    be genuinely anchored on the feedback pose.
    const fbPose = () => (pose
      ? poseToLogical(pose, cmdAspect === null ? aspect : cmdAspect)
      : currentPose(valid));
    if (current.kind === "entry") {
      const e = current.entry;
      if (!valid.length) {
        startFallback(fbPose());
      } else if (!hasId(valid, e.targetId)) {
        const pick = selectDeterministic(valid);
        if (pick) startReframe(fbPose(), pick, valid);
        else startFallback(fbPose());
      } else {
        const live = posOf(valid, e.targetId);
        if (lastTracked && lastTracked.id === e.targetId
          && Math.hypot(live.x - lastTracked.x, live.z - lastTracked.z) > D.teleportUnits) {
          startReframe(fbPose(), e.targetId, valid); // teleported: same subject, new place
        }
        lastTracked = { id: e.targetId, x: live.x, z: live.z };
      }
    } else if (current.kind === "reframe") {
      const d = current;
      if (!valid.length) {
        startFallback(fbPose());
      } else if (!hasId(valid, d.targetId)) {
        const pick = selectDeterministic(valid);
        if (pick) startReframe(fbPose(), pick, valid);
        else startFallback(fbPose());
      } else {
        const live = posOf(valid, d.targetId);
        if (d.lastLive && Math.hypot(live.x - d.lastLive.x, live.z - d.lastLive.z) > D.teleportUnits) {
          // Teleport mid-reframe: restart the bounded ease from the viewer's
          // current framing (the feedback pose), not the jumped position.
          const poseNow = fbPose();
          d.targetFrom = { ...poseNow.target };
          d.startT = internalT;
          d.easeDur = Math.max(D.reframeMoveS, (1.5 * Math.hypot(live.x - poseNow.target.x, live.z - poseNow.target.z)) / D.maxTargetSpeed);
          d.easeEnd = internalT + d.easeDur;
          d.holdUntil = internalT + d.easeDur + D.holdEventS;
          version += 1;
        }
        d.lastLive = { x: live.x, z: live.z };
      }
    }

    // 6. User takeover (drag/wheel): adopt the input pose verbatim for a beat.
    if (pose && current && lastCmd) {
      // worm#124: the baseline is lastCmd — the shot the renderer applied
      // verbatim, so the feedback pose reflects lastCmd plus any user delta
      // and nothing else. Comparing against the NEW command instead folded
      // two planner-side motions into the "deviation": (a) the stall-clamped
      // dt moves it up to maxRate × resumeClampS (az: 0.075 rad >
      // takeoverAzRad 0.05), reading the planner's own motion as a user grab
      // on every frame gap (e.g. a resize stall); (b) an aspect change
      // rescales it (base × ΔwidenOf ≈ 8.8 units across the 947/759 →
      // 1280/800 dock transition — #195 idle-hide resizes the canvas), far
      // past takeoverDistUnits. The feedback pose (cam.*) is aspect-independent
      // under Observe — the renderer never rewrites it on resize — so against
      // lastCmd the plain display-space comparison is exact on both axes.
      if (deviates(lastCmd, pose)) startAdopt(pose, cmdAspect === null ? aspect : cmdAspect);
    }

    // 7. Lifecycle expirations (fixed order; each transition lands in the
    //    future, so one call never cascades through several descriptors).
    if (current.kind === "cooldown" && internalT >= current.resumeAt) {
      resolveCooldown(valid, motivation);
    } else if (current.kind === "reframe" && internalT >= current.holdUntil) {
      const poseNow = currentPose(valid);
      if (valid.length) startEntry(poseNow, valid, null, motivation);
      else startFallback(poseNow);
    } else if (current.kind === "fallback" && valid.length) {
      startCooldown(currentPose(valid), SHOT_PHASE.FALLBACK, null, "recover", internalT + D.cooldownS);
    } else if (current.kind === "entry" && internalT >= current.entry.endT) {
      // Chain on the logical timeline: the next shot starts exactly where
      // this one ends, so boundaries are rate-independent.
      startEntry(goalPose(current.entry, valid), valid, current.entry.endT, motivation);
    }

    // 8. Output.
    const shot = shotOf(current, valid, aspect);
    if (shot.targetId !== null) {
      lastValidTarget = { x: shot.target.x, y: shot.target.y, z: shot.target.z };
    }
    lastCmd = shot; // the takeover baseline for the next frame's feedback
    cmdAspect = aspect; // the feedback pose will be commanded at this aspect
    return shot;
  }

  function snapshot() {
    // Resolve the *active* descriptor. While reduced motion is active the
    // scheduled `current` is stale (or null if reduced started at t=0), so
    // the frozen reduced frame is the source of truth; otherwise an "entry"
    // descriptor keeps its identity on the nested entry — reading
    // current.shotId directly yields undefined there. Phase never depends on
    // the candidate list, so the empty-candidate shotOf() call is exact.
    let shotId = null;
    let phase = null;
    let targetId = null;
    if (reduced) {
      shotId = reduced.shotId;
      targetId = reduced.targetId;
      phase = reduced.targetId !== null ? SHOT_PHASE.HOLD : SHOT_PHASE.FALLBACK;
    } else if (current) {
      const isEntry = current.kind === "entry";
      shotId = isEntry ? current.entry.shotId : current.shotId;
      targetId = isEntry ? current.entry.targetId : (current.targetId ?? null);
      phase = shotOf(current, sanitizeCandidates([]), 16 / 9).phase;
    }
    return freeze({
      version,
      internalT,
      wallT: lastWallT,
      shotId,
      phase,
      motion: motionNow,
      targetId,
      attempts,
      lastSelectedId,
      trackedId: lastTracked ? lastTracked.id : null,
    });
  }

  return freeze({
    plan,
    snapshot,
    reframe,
  });
}