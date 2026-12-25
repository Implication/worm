// Deterministic camera shot planner: pure state machine driven by caller-injected time.

import { createRng } from "./rng.js";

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
const SPEED_KEYS = new Set(["maxAzSpeed", "maxElSpeed", "maxDistSpeed", "maxTargetSpeed"]);
const SPEED_FLOOR = 1e-6;

export const SHOT_DEFAULTS = Object.freeze({
  seed: 121,
  holdMinS: 12,
  holdMaxS: 22,
  moveMinS: 3,
  moveMaxS: 6,
  azSweepMin: 12 * DEG,
  azSweepMax: 34 * DEG,
  elSweepMax: 6 * DEG,
  distSweepMax: 1.5,
  // Peak speed bounds (smoothstep peaks at 1.5x mean; durations extend if needed).
  maxAzSpeed: 0.3,
  maxElSpeed: 0.12,
  maxDistSpeed: 2.0,
  maxTargetSpeed: 6.0,
  resumeClampS: 0.25,
  cooldownS: 2.5,
  reframeMoveS: 4.0,
  holdEventS: 3.0,
  teleportUnits: 12,
  takeoverAzRad: 0.05,
  takeoverElRad: 0.05,
  takeoverDistUnits: 0.75,
  takeoverTargetUnits: 3.0,
  defaultAz: Math.PI - 0.2,
  defaultEl: 41 * DEG,
  wideDist: 32,
  distMin: 9,
  finalDistMax: 60,
  elMin: -Math.PI / 2 + 2 * DEG,
  elMax: Math.PI / 2 - 2 * DEG,
  targetYDefault: 0.4,
  targetYMin: 0,
  targetYMax: 40,
  aspectWidenRef: 16 / 9,
  aspectMin: 0.2,
  aspectMax: 5,
});

export function wrapAngle(a) {
  const twoPi = Math.PI * 2;
  let x = a % twoPi;
  if (x >= Math.PI) x -= twoPi;
  if (x < -Math.PI) x += twoPi;
  return x;
}

export function shortestAngleDelta(from, to) {
  return wrapAngle(to - from);
}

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

const FRAME_EASE_MIN_S = 2;

function freeze(o) {
  if (o && o.target && typeof o.target === "object") Object.freeze(o.target);
  return Object.freeze(o);
}

function nextShotId(counter) {
  return `shot-${String(counter).padStart(4, "0")}`;
}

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
  const RESUME_TARGET_EPS = 1e-6;

  let version = 0;
  let shotCounter = 0;
  let internalT = 0;
  let lastWallT = null;
  let cmdAspect = null;
  let lastCmd = null;
  let attempts = 0;
  let lastEntry = null;
  let current = null;
  let lastSelectedId = null;
  let lastValidTarget = null;
  let lastTracked = null;
  let pendingReframe = null;
  let reduced = null;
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

  // Convert display-space feedback pose back to planner-logical space (undo viewport widen).
  function poseToLogical(pose, aspect) {
    return {
      azimuth: wrapAngle(pose.azimuth),
      elevation: clamp(pose.elevation, EL_MIN, EL_MAX),
      distance: clamp(pose.distance / widenOf(aspect), D.distMin, D.finalDistMax),
      target: { x: pose.target.x, y: pose.target.y, z: pose.target.z },
    };
  }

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

  function sanitizeFrame(raw) {
    if (!raw || typeof raw !== "object") return null;
    const f = {};
    if (typeof raw.az === "number" && Number.isFinite(raw.az)) f.az = wrapAngle(raw.az);
    if (typeof raw.el === "number" && Number.isFinite(raw.el)) f.el = clamp(raw.el, EL_MIN, EL_MAX);
    if (typeof raw.dist === "number" && Number.isFinite(raw.dist)) f.dist = clamp(raw.dist, D.distMin, D.finalDistMax);
    if (f.az === undefined && f.el === undefined && f.dist === undefined) return null;
    return f;
  }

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
      const x = c.x;
      const z = c.z;
      if (typeof x !== "number" || typeof z !== "number") continue;
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      const yRaw = c.y;
      const y = typeof yRaw === "number" && Number.isFinite(yRaw) ? clamp(yRaw, D.targetYMin, D.targetYMax) : D.targetYDefault;
      seen.add(key);
      const frame = sanitizeFrame(c.frame);
      out.push(frame ? { id: key, x, y, z, frame } : { id: key, x, y, z });
    }
    // Sort by id so caller array order never affects deterministic selection.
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

  function selectDeterministic(valid) {
    if (!valid.length) return null;
    for (const c of valid) if (c.id !== String(lastSelectedId)) return c.id;
    return valid[0].id;
  }

  function makeEntry(from, valid, motivation = null) {
    const phaseDraw = rng.next();
    const durDraw = rng.next();
    let drawIndex;
    if (valid.length > 0) drawIndex = rng.pick(valid.length);
    else { rng.next(); drawIndex = 0; } // keep RNG draw count fixed per attempt
    const signDraw = rng.next();
    const sweepDraw = rng.next();
    const elDraw = rng.next();
    const distDraw = rng.next();

    const index = attempts;
    attempts += 1;

    let phase;
    if (index === 0) phase = SHOT_PHASE.HOLD;
    else if (index === 1) phase = SHOT_PHASE.ARC;
    else if (index === 2) phase = SHOT_PHASE.FOLLOW;
    else if (!lastEntry || lastEntry.phase === SHOT_PHASE.ARC) phase = phaseDraw < 0.5 ? SHOT_PHASE.FOLLOW : SHOT_PHASE.HOLD;
    else phase = SHOT_PHASE.ARC;

    const durS = phase === SHOT_PHASE.ARC
      ? D.moveMinS + durDraw * (D.moveMaxS - D.moveMinS)
      : D.holdMinS + durDraw * (D.holdMaxS - D.holdMinS);

    let targetId = null;
    const selection = phase === SHOT_PHASE.ARC || index === 0;
    if (valid.length) {
      if (selection) {
        const alt = valid.filter((c) => c.id !== String(lastSelectedId));
        const pool = valid.length >= 2 && alt.length ? alt : valid;
        targetId = pool[drawIndex % pool.length].id;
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
    if (entry.phase !== SHOT_PHASE.ARC && entry.targetId !== null && valid.length) {
      const cand = posOf(valid, entry.targetId);
      const hint = cand && cand.frame;
      if (hint) entry.bias = makeBias(entry.from, hint);
    }
    return entry;
  }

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
      startFallback(from);
      return;
    }
    if (entry.phase === SHOT_PHASE.ARC && entry.deltas) {
      const live = posOf(valid, entry.targetId);
      entry.durS = Math.max(entry.durS, boundedDuration(entry.deltas, entry.from, live));
      entry.deltas.dAz = clampMag(entry.deltas.dAz, (D.maxAzSpeed * entry.durS) / 1.5);
      entry.deltas.dEl = clampMag(entry.deltas.dEl, (D.maxElSpeed * entry.durS) / 1.5);
      entry.deltas.dDist = clampMag(entry.deltas.dDist, (D.maxDistSpeed * entry.durS) / 1.5);
    }
    if (entry.bias) entry.durS = Math.max(entry.durS, entry.bias.easeDur);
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

  function startAdopt(pose, aspect) {
    const held = {
      azimuth: wrapAngle(pose.azimuth),
      elevation: clamp(pose.elevation, EL_MIN, EL_MAX),
      distance: clamp(pose.distance / widenOf(aspect), D.distMin, D.finalDistMax),
      target: { x: pose.target.x, y: pose.target.y, z: pose.target.z },
    };
    const wasEntry = current && current.kind === "entry";
    // Preserve pausedEntry across consecutive deviating frames of a multi-frame drag.
    const carried = !wasEntry && current && current.kind === "cooldown" && current.mode === "reanchor"
      ? current.pausedEntry
      : null;
    const pausedEntry = wasEntry ? current.entry : carried;
    if (pausedEntry) {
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
      // Ease back via reframe if the adopted target drifted from live (avoids hard cut).
      if ((e.phase === SHOT_PHASE.HOLD || e.phase === SHOT_PHASE.FOLLOW) && live
        && Math.hypot(live.x - e.from.target.x, live.z - e.from.target.z) > RESUME_TARGET_EPS) {
        startReframe(c.pose, e.targetId, valid);
        return;
      }
      if (e.phase === SHOT_PHASE.ARC && e.deltas) {
        e.durS = Math.max(e.durS, boundedDuration(e.deltas, e.from, live));
        e.deltas.dAz = clampMag(e.deltas.dAz, (D.maxAzSpeed * e.durS) / 1.5);
        e.deltas.dEl = clampMag(e.deltas.dEl, (D.maxElSpeed * e.durS) / 1.5);
        e.deltas.dDist = clampMag(e.deltas.dDist, (D.maxDistSpeed * e.durS) / 1.5);
      }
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
    return applyBias(e, {
      azimuth: e.from.azimuth,
      elevation: clamp(e.from.elevation, EL_MIN, EL_MAX),
      distance: e.widenIn ? e.widenIn.distGoal : e.from.distance,
      target,
    }, e.endT);
  }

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
      fallback: null,
    };
    version += 1;
  }

  function reducedShot(valid, aspect) {
    const widen = widenOf(aspect);
    const r = reduced;
    if (!valid.length) {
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
      azimuth: wrapAngle(r.azimuth),
      elevation: clamp(r.elevation, EL_MIN, EL_MAX),
      distance: clamp(lerp(r.distFrom, D.wideDist, p) * widen, D.distMin, D.finalDistMax),
    });
  }

  function exitReduced() {
    const r = reduced;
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

  function deviates(cmd, pose) {
    const dAz = Math.abs(shortestAngleDelta(cmd.azimuth, pose.azimuth));
    const dEl = Math.abs(cmd.elevation - pose.elevation);
    const poseDist = clamp(pose.distance, D.distMin, D.finalDistMax);
    const dDist = Math.abs(cmd.distance - poseDist);
    const dTarget = Math.hypot(cmd.target.x - pose.target.x, cmd.target.z - pose.target.z);
    return dAz > D.takeoverAzRad || dEl > D.takeoverElRad || dDist > D.takeoverDistUnits || dTarget > D.takeoverTargetUnits;
  }

  function plan(input = {}) {
    const aspect = clamp(finiteOr(Number(input.aspect), 16 / 9), D.aspectMin, D.aspectMax);
    const reducedWanted = input.motion === MOTION.REDUCED || input.prefersReducedMotion === true;

    const rawT = Number(input.t);
    let dt = 0;
    if (Number.isFinite(rawT)) {
      if (lastWallT === null) {
        lastWallT = rawT;
      } else if (rawT >= lastWallT) {
        dt = clamp(rawT - lastWallT, 0, D.resumeClampS);
        lastWallT = rawT;
      }
    }
    internalT += dt;

    const valid = sanitizeCandidates(input.candidates);
    const pose = sanitizePose(input.pose);
    const motivation = sanitizeMotivation(input.motivation);

    if (reducedWanted && !reduced) enterReduced(valid);
    else if (!reducedWanted && reduced) exitReduced();
    motionNow = reducedWanted ? MOTION.REDUCED : MOTION.FULL;

    if (reduced) {
      const shot = reducedShot(valid, aspect);
      lastCmd = shot;
      cmdAspect = aspect;
      return shot;
    }

    if (!current) {
      const from = pose ? poseToLogical(pose, aspect) : defaultPose();
      if (valid.length) {
        startEntry(from, valid, null, motivation);
        if (pose && current.kind === "entry" && current.entry.index === 0) {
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
          if (e.bias && e.bias.hint.dist !== undefined) {
            const wEase = Math.max(e.widenIn.easeDur, e.bias.easeDur);
            e.widenIn.easeDur = wEase;
            e.bias.easeDur = wEase;
            e.widenIn.distGoal = e.bias.dist;
            e.durS = Math.max(e.durS, wEase);
            e.endT = e.startT + e.durS;
          }
          version += 1;
        }
      } else {
        startFallback(from);
      }
    }

    if (pendingReframe !== null && current && hasId(valid, pendingReframe)) {
      const reacquire = pendingReframe;
      pendingReframe = null;
      startReframe(pose ? poseToLogical(pose, aspect) : currentPose(valid), reacquire, valid);
    }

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
          startReframe(fbPose(), e.targetId, valid);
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

    if (pose && current && lastCmd) {
      if (deviates(lastCmd, pose)) startAdopt(pose, cmdAspect === null ? aspect : cmdAspect);
    }

    if (current.kind === "cooldown" && internalT >= current.resumeAt) {
      resolveCooldown(valid, motivation);
    } else if (current.kind === "reframe" && internalT >= current.holdUntil) {
      const poseNow = currentPose(valid);
      if (valid.length) startEntry(poseNow, valid, null, motivation);
      else startFallback(poseNow);
    } else if (current.kind === "fallback" && valid.length) {
      startCooldown(currentPose(valid), SHOT_PHASE.FALLBACK, null, "recover", internalT + D.cooldownS);
    } else if (current.kind === "entry" && internalT >= current.entry.endT) {
      // Chain on logical endT so shot boundaries stay frame-rate independent.
      startEntry(goalPose(current.entry, valid), valid, current.entry.endT, motivation);
    }

    const shot = shotOf(current, valid, aspect);
    if (shot.targetId !== null) {
      lastValidTarget = { x: shot.target.x, y: shot.target.y, z: shot.target.z };
    }
    lastCmd = shot;
    cmdAspect = aspect;
    return shot;
  }

  function snapshot() {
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