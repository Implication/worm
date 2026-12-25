// Autonomous world-evolution director: deterministic proposal clock across
// CONSTRUCT, REPAIR, WEATHER_FRONT, and MATURATION lanes.

import { createRng } from "./rng.js";
import { hashCell, makeEvent } from "./chronicle.js";
import { constructPlan, defaultArchitecture, placedAt } from "./architecture.js";
import { makeMutation, resolveSlotState } from "./world-ledger.js";
import { WEATHER_REGISTRY, THEME_REGISTRY, isWeatherSupported, resolveThemeWeather } from "./data.js";
import { WEATHER_COAT_PLANS } from "./weather-coats.js";

export const DIRECTOR_LANES = Object.freeze(["CONSTRUCT", "REPAIR", "WEATHER_FRONT", "MATURATION"]);

export const DIRECTOR_SALT = 0x3c0d1e77;
export const DIRECTOR_BUILD_SALT = 0x2f6a91c3;
export const DIRECTOR_MATURE_SALT = 0x71a35c09;

export const DISTRICT_SPAN = 8;
export const MAX_DISTRICT_BUILT = 8;
export const MAX_DISTRICT_DAMAGED = 6;
export const MAX_DISTRICT_COATED = 12;
export const DIRECTOR_RADIUS_SLOTS = 4;
export const BUILD_CANDIDATE_PPM = 260;
export const MATURATION_RING_SLOTS = 8;
export const MATURATION_SCAN_CAP = 4;

export const FIRST_DELAY_MIN_TICKS = 70;
export const FIRST_DELAY_MAX_TICKS = 160;
export const GAP_MIN_TICKS = 140;
export const GAP_MAX_TICKS = 340;
export const SKIP_RETRY_TICKS = 60;
export const FRONT_MIN_TICKS = 220;
export const FRONT_MAX_TICKS = 480;
export const FRONT_COOLDOWN_MIN_TICKS = 1400;
export const FRONT_COOLDOWN_MAX_TICKS = 2800;
export const MAX_DT_TICKS = 64;

export const HISTORY_CAP = 8;
// Fallback tick duration (ms) for cross-ledger front persistence when ctx.tickMs is omitted.
export const FRONT_TICK_MS = 1000 / 60;
export const FRONT_STORE_CAP = 32;
export const DISTRICT_REPORT_CAP = 24;

const LANE_WEIGHTS = Object.freeze({ CONSTRUCT: 3, REPAIR: 2, WEATHER_FRONT: 2, MATURATION: 3 });
const REPAIR_WEIGHT_PER_DAMAGE = 1;
const REPAIR_WEIGHT_CAP = 6;
const BUILD_ATTEMPTS = 4;
const FRONT_HISTORY_CAP = 12;
const FRONT_RECENCY_DECAY = 0.72;
const FRONT_RECENT_PENALTY = 0.85;
const FRONT_MIN_WEIGHT = 0.08;

export function districtOfSlot(sx, sy) {
  return [Math.floor(sx / DISTRICT_SPAN), Math.floor(sy / DISTRICT_SPAN)];
}

export function districtKey(sx, sy) {
  const [dx, dy] = districtOfSlot(sx, sy);
  return dx + "," + dy;
}

function isPeakWeather(w) {
  const p = WEATHER_COAT_PLANS[w];
  return !!(p && p.peak);
}

// Active director front owns weather across theme hops unless the player made a
// manual pick that the target theme still supports.
export function resolveThemeHopWeather(themeId, currentWeather, activeFront, weatherTouched) {
  const curSupported = isWeatherSupported(themeId, currentWeather);
  if (activeFront && !(weatherTouched && curSupported)) {
    return resolveThemeWeather(themeId, activeFront.weather);
  }
  if (!curSupported) return resolveThemeWeather(themeId, currentWeather);
  if (!weatherTouched) {
    const hint = (THEME_REGISTRY[themeId] || {}).weatherHint;
    if (hint) return hint;
  }
  return currentWeather;
}

function validFocus(f) {
  if (f && Number.isFinite(Number(f.x)) && Number.isFinite(Number(f.y))) {
    return { x: Math.floor(Number(f.x)), y: Math.floor(Number(f.y)) };
  }
  return { x: 0, y: 0 };
}

export function createWorldDirector(opts = {}) {
  const ledger = opts.ledger && typeof opts.ledger.append === "function" && typeof opts.ledger.list === "function"
    ? opts.ledger
    : null;
  const chron = opts.chron && typeof opts.chron.append === "function" ? opts.chron : null;

  let seed = null;
  let themeId = null;
  let rng = createRng(1);
  let clock = 0;
  let nextAt = 0;
  let count = 0;
  let skipped = 0;
  let forceQueued = false;
  let forceLane = null;
  let front = null;
  const frontsByWorld = new Map();
  let frontCooldownUntil = 0;
  const history = [];
  /** @type {Map<string, string[]>} */
  const frontHistory = new Map();
  let lastStats = null;
  let lastGate = null;

  function rememberFront(worldSeed, f) {
    if (worldSeed === null || worldSeed === undefined) return;
    const rec = {
      weather: f.weather,
      baseline: f.baseline,
      remainingTicks: Math.max(0, Math.round(f.endsAt - clock)),
      endsAtMs: f.endsAtMs,
    };
    frontsByWorld.delete(worldSeed);
    frontsByWorld.set(worldSeed, rec);
    while (frontsByWorld.size > FRONT_STORE_CAP) {
      frontsByWorld.delete(frontsByWorld.keys().next().value);
    }
  }

  function frontHistoryForTheme() {
    const key = themeId || "";
    let entries = frontHistory.get(key);
    if (!entries) {
      entries = [];
      frontHistory.set(key, entries);
    }
    return entries;
  }

  function rememberFrontWeather(weather) {
    const entries = frontHistoryForTheme();
    entries.push(weather);
    while (entries.length > FRONT_HISTORY_CAP) entries.shift();
  }

  /** @param {string[]} candidates */
  function pickFrontWeather(candidates) {
    const entries = frontHistoryForTheme();
    // Preserve the original first draw so replay/debug sequences stay stable.
    if (!entries.length) return candidates[rng.pick(candidates.length)];
    const recent = entries[entries.length - 1];
    let pool = candidates;
    if (recent && candidates.length > 1) {
      const withoutRecent = candidates.filter((weather) => weather !== recent);
      if (withoutRecent.length) pool = withoutRecent;
    }
    const weights = pool.map((weather) => {
      const index = entries.lastIndexOf(weather);
      if (index < 0) return 1;
      const age = entries.length - 1 - index;
      return Math.max(FRONT_MIN_WEIGHT,
        1 - FRONT_RECENT_PENALTY * FRONT_RECENCY_DECAY ** age);
    });
    let total = 0;
    for (const weight of weights) total += weight;
    let roll = rng.next() * total;
    for (let i = 0; i < pool.length; i++) {
      roll -= weights[i];
      if (roll < 0) return pool[i];
    }
    return pool[pool.length - 1];
  }

  function resync(nextSeed, nextTheme) {
    if (nextSeed === seed) {
      if (nextTheme !== themeId) themeId = nextTheme;
      return null;
    }
    const leaving = front;
    if (leaving) rememberFront(seed, leaving);
    seed = nextSeed;
    themeId = nextTheme;
    rng = createRng((seed | 0) ^ DIRECTOR_SALT);
    clock = 0;
    nextAt = Math.round(FIRST_DELAY_MIN_TICKS + rng.next() * (FIRST_DELAY_MAX_TICKS - FIRST_DELAY_MIN_TICKS));
    count = 0;
    skipped = 0;
    frontCooldownUntil = 0;
    lastStats = null;
    lastGate = null;
    history.length = 0;
    frontHistory.clear();
    front = null;
    // A queued force survives resync so debug triggers fire on the new world.
    const remembered = frontsByWorld.get(nextSeed);
    if (remembered) {
      frontsByWorld.delete(nextSeed);
      if (ctxRef.nowMs >= remembered.endsAtMs) {
        return { resolved: { weather: remembered.weather, baseline: remembered.baseline, resync: true } };
      }
      rememberFrontWeather(remembered.weather);
      front = {
        weather: remembered.weather,
        baseline: remembered.baseline,
        startsAt: 0,
        endsAt: remembered.remainingTicks,
        endsAtMs: remembered.endsAtMs,
      };
      return { restored: { weather: front.weather, baseline: front.baseline } };
    }
    if (leaving) {
      return { resolved: { weather: leaving.weather, baseline: leaving.baseline } };
    }
    return null;
  }

  function scanStats(arch) {
    const entries = ledger.list() || [];
    const bySlot = new Map();
    for (const m of entries) {
      if (!m || !Number.isFinite(m.sx) || !Number.isFinite(m.sy)) continue;
      const k = m.sx + "," + m.sy;
      if (!bySlot.has(k)) bySlot.set(k, []);
      bySlot.get(k).push(m);
    }
    const districts = new Map();
    let totalDamaged = 0;
    for (const [k, slotEntries] of bySlot) {
      const parts = k.split(",");
      const sx = Number(parts[0]);
      const sy = Number(parts[1]);
      const st = resolveSlotState(seed | 0, arch, sx, sy, slotEntries);
      const dk = districtKey(sx, sy);
      let d = districts.get(dk);
      if (!d) {
        d = { built: 0, damaged: 0, coated: 0, builtSlots: [], damagedSlots: [], coatedSlots: [] };
        districts.set(dk, d);
      }
      if (st.structure && st.constructed) { d.built++; d.builtSlots.push({ sx, sy }); }
      if (st.structure && st.damaged) { d.damaged++; d.damagedSlots.push({ sx, sy }); totalDamaged++; }
      if (st.coat) { d.coated++; d.coatedSlots.push({ sx, sy }); }
    }
    const byPos = (p, q) => (p.sx - q.sx) || (p.sy - q.sy);
    for (const d of districts.values()) {
      d.builtSlots.sort(byPos);
      d.damagedSlots.sort(byPos);
      d.coatedSlots.sort(byPos);
    }
    const resolve = (sx, sy) => resolveSlotState(seed | 0, arch, sx, sy, bySlot.get(sx + "," + sy) || []);
    return { districts, totalDamaged, resolve };
  }

  function maturationTargets(stats, fsx, fsy) {
    const R = MATURATION_RING_SLOTS;
    const x0 = Math.floor((fsx - R) / DISTRICT_SPAN);
    const x1 = Math.floor((fsx + R) / DISTRICT_SPAN);
    const y0 = Math.floor((fsy - R) / DISTRICT_SPAN);
    const y1 = Math.floor((fsy + R) / DISTRICT_SPAN);
    const out = [];
    for (let dy = y0; dy <= y1; dy++) {
      for (let dx = x0; dx <= x1; dx++) {
        const dk = dx + "," + dy;
        const d = stats.districts.get(dk);
        const built = d ? d.built : 0;
        if (built >= MAX_DISTRICT_BUILT) continue;
        const jitter = hashCell((seed | 0) ^ DIRECTOR_MATURE_SALT, dx, dy) % 1000;
        out.push({ dk, dx, dy, built, jitter });
      }
    }
    out.sort((p, q) => (q.built - p.built) || (q.jitter - p.jitter) || (p.dx - q.dx) || (p.dy - q.dy));
    return out;
  }

  function frontGate(a, stats, focus) {
    const S = a.slot;
    const fsx = Math.floor(focus.x / S);
    const fsy = Math.floor(focus.y / S);
    const d = stats.districts.get(districtKey(fsx, fsy));
    const coated = d ? d.coated : 0;
    const damaged = d ? d.damaged : 0;
    const theme = themeId || "";
    const current = resolveThemeWeather(theme, ctxRef.weather);
    let candidates = Object.keys(WEATHER_REGISTRY).filter(
      (w) => w !== current && isWeatherSupported(theme, w) && !WEATHER_REGISTRY[w].noFront,
    );
    let gate = null;
    if (coated >= MAX_DISTRICT_COATED) {
      gate = "district at coating cap";
      candidates = [];
    } else if (damaged >= MAX_DISTRICT_DAMAGED) {
      const nonPeak = candidates.filter((w) => !isPeakWeather(w));
      if (!nonPeak.length) {
        gate = "district at damage cap";
        candidates = [];
      } else {
        candidates = nonPeak;
      }
    }
    return { candidates, gate, coated, damaged, peakOk: damaged < MAX_DISTRICT_DAMAGED };
  }

  function appendBuild(sx, sy, bp) {
    if (!ledger) return null;
    const data = bp && bp.id ? { bp: String(bp.id) } : undefined;
    const id = "wd-" + Math.round(clock) + "-" + sx + "x" + sy + "-" + count;
    return ledger.append(makeMutation("CONSTRUCT", sx, sy, data, { seed: seed | 0, t: Math.round(clock), id }));
  }

  function appendRepair(sx, sy) {
    if (!ledger) return null;
    const id = "wd-" + Math.round(clock) + "-" + sx + "x" + sy + "-" + count;
    return ledger.append(makeMutation("REPAIR", sx, sy, undefined, { seed: seed | 0, t: Math.round(clock), id }));
  }

  function recordFeed(kind, anchor, a, data, ctx) {
    if (!chron) return null;
    const S = a.slot;
    let x;
    let y;
    if (Number.isFinite(anchor.sx) && Number.isFinite(anchor.sy)) {
      x = anchor.sx * S + (S >> 1);
      y = anchor.sy * S + (S >> 1);
    } else {
      x = anchor.x | 0;
      y = anchor.y | 0;
    }
    const nowMs = Number.isFinite(Number(ctx.nowMs)) ? Math.floor(Number(ctx.nowMs)) : 0;
    const ev = makeEvent(kind, x, y, data, { seed: seed | 0, t: nowMs });
    if (!ev) return null;
    return chron.append(ev);
  }

  function pickBlueprint(a) {
    const pools = [];
    if (a.structures && a.structures.length) pools.push(a.structures);
    if (a.landmarks && a.landmarks.length) pools.push(a.landmarks);
    if (!pools.length) return null;
    const pool = pools[rng.pick(pools.length)];
    return pool[rng.pick(pool.length)] || null;
  }

  function execConstruct(a, stats, fsx, fsy) {
    const S = a.slot;
    const R = DIRECTOR_RADIUS_SLOTS;
    const cands = [];
    for (let sy = fsy - R; sy <= fsy + R; sy++) {
      for (let sx = fsx - R; sx <= fsx + R; sx++) {
        const d = stats.districts.get(districtKey(sx, sy));
        if (d && d.built >= MAX_DISTRICT_BUILT) continue;
        if ((hashCell((seed | 0) ^ DIRECTOR_BUILD_SALT, sx, sy) % 1000) >= BUILD_CANDIDATE_PPM) continue;
        const st = stats.resolve(sx, sy);
        if (st.structure) continue;
        const cx = sx * S + (S >> 1);
        const cy = sy * S + (S >> 1);
        if (placedAt(a, cx, cy)) continue;
        cands.push({ sx, sy });
      }
    }
    if (!cands.length) return { ok: false, reason: "no empty candidate slot in the build window" };
    for (let attempt = 0; attempt < BUILD_ATTEMPTS && cands.length; attempt++) {
      const slot = cands.splice(rng.pick(cands.length), 1)[0];
      const bp = pickBlueprint(a);
      if (!constructPlan(seed | 0, slot.sx, slot.sy, a, bp ? bp.id : undefined)) continue;
      const m = appendBuild(slot.sx, slot.sy, bp);
      if (!m) return { ok: false, reason: "ledger refused the mutation" };
      const dk = districtKey(slot.sx, slot.sy);
      recordFeed("WORLD_BUILD", slot, a, { bp: bp ? bp.id : "", district: dk }, ctxRef);
      return {
        ok: true,
        appended: 1,
        proposal: { lane: "CONSTRUCT", t: Math.round(clock), sx: slot.sx, sy: slot.sy, bp: bp ? bp.id : null, district: dk },
      };
    }
    return { ok: false, reason: "placement rules rejected every candidate" };
  }

  function execRepair(a, stats) {
    let bestDk = null;
    let best = null;
    for (const dk of Array.from(stats.districts.keys()).sort()) {
      const d = stats.districts.get(dk);
      if (!d.damagedSlots.length) continue;
      if (!best || d.damagedSlots.length > best.damagedSlots.length) { best = d; bestDk = dk; }
    }
    if (!best) return { ok: false, reason: "nothing damaged to repair" };
    const slot = best.damagedSlots[rng.pick(best.damagedSlots.length)];
    const m = appendRepair(slot.sx, slot.sy);
    if (!m) return { ok: false, reason: "ledger refused the mutation" };
    recordFeed("WORLD_REPAIR", slot, a, { district: bestDk }, ctxRef);
    return {
      ok: true,
      appended: 1,
      proposal: { lane: "REPAIR", t: Math.round(clock), sx: slot.sx, sy: slot.sy, district: bestDk },
    };
  }

  function execMature(a, stats, fsx, fsy) {
    const ranked = maturationTargets(stats, fsx, fsy);
    if (!ranked.length) return { ok: false, reason: "no district maturing inside the ring" };
    const S = a.slot;
    for (let i = 0; i < Math.min(ranked.length, MATURATION_SCAN_CAP); i++) {
      const target = ranked[i];
      const empties = [];
      for (let sy = target.dy * DISTRICT_SPAN; sy < (target.dy + 1) * DISTRICT_SPAN; sy++) {
        for (let sx = target.dx * DISTRICT_SPAN; sx < (target.dx + 1) * DISTRICT_SPAN; sx++) {
          const st = stats.resolve(sx, sy);
          if (st.structure) continue;
          if (placedAt(a, sx * S + (S >> 1), sy * S + (S >> 1))) continue;
          empties.push({ sx, sy });
        }
      }
      if (!empties.length) continue;
      const slot = empties[rng.pick(empties.length)];
      const bp = pickBlueprint(a);
      if (!constructPlan(seed | 0, slot.sx, slot.sy, a, bp ? bp.id : undefined)) continue;
      const m = appendBuild(slot.sx, slot.sy, bp);
      if (!m) return { ok: false, reason: "ledger refused the mutation" };
      recordFeed("WORLD_MATURE", slot, a, { bp: bp ? bp.id : "", district: target.dk }, ctxRef);
      return {
        ok: true,
        appended: 1,
        proposal: { lane: "MATURATION", t: Math.round(clock), sx: slot.sx, sy: slot.sy, bp: bp ? bp.id : null, district: target.dk },
      };
    }
    return { ok: false, reason: "no constructible empty slot in the maturing districts" };
  }

  function execFront(a, focus, gate) {
    if (front) return { ok: false, reason: "a front is already active" };
    if (!gate.candidates.length) return { ok: false, reason: gate.gate || "no theme-supported front available" };
    const weather = pickFrontWeather(gate.candidates);
    rememberFrontWeather(weather);
    const durationTicks = Math.round(FRONT_MIN_TICKS + rng.next() * (FRONT_MAX_TICKS - FRONT_MIN_TICKS));
    const baseline = typeof ctxRef.weather === "string" ? ctxRef.weather : "CLEAR";
    front = {
      weather,
      baseline,
      startsAt: clock,
      endsAt: clock + durationTicks,
      endsAtMs: ctxRef.nowMs + durationTicks * ctxRef.tickMs,
    };
    recordFeed("WORLD_FRONT", focus, a, { weather }, ctxRef);
    return {
      ok: true,
      appended: 0,
      proposal: {
        lane: "WEATHER_FRONT",
        t: Math.round(clock),
        weather,
        durationTicks,
        baseline,
        peak: isPeakWeather(weather),
        x: focus.x,
        y: focus.y,
      },
    };
  }

  let ctxRef = { focus: { x: 0, y: 0 }, weather: "CLEAR", nowMs: 0 };

  function drawLane(actionable, stats) {
    const weights = {};
    let total = 0;
    for (const lane of actionable) {
      let w = LANE_WEIGHTS[lane] || 0;
      if (lane === "REPAIR") w += Math.min(REPAIR_WEIGHT_CAP, REPAIR_WEIGHT_PER_DAMAGE * stats.totalDamaged);
      weights[lane] = w;
      total += w;
    }
    if (total <= 0) return null;
    let roll = rng.next() * total;
    for (const lane of actionable) {
      roll -= weights[lane];
      if (roll < 0) return lane;
    }
    return actionable[actionable.length - 1];
  }

  function propose(a, focus, stats, forcedLane) {
    const S = a.slot;
    const fsx = Math.floor(focus.x / S);
    const fsy = Math.floor(focus.y / S);
    const hasBlueprints = (a.structures && a.structures.length > 0) || (a.landmarks && a.landmarks.length > 0);
    const gate = frontGate(a, stats, focus);
    lastGate = { coated: gate.coated, damaged: gate.damaged, peakOk: gate.peakOk, candidates: gate.candidates.length, gate: gate.gate };

    const actionable = [];
    if (hasBlueprints) actionable.push("CONSTRUCT");
    if (stats.totalDamaged > 0) actionable.push("REPAIR");
    const frontCooling = clock < frontCooldownUntil;
    if (gate.candidates.length && (!frontCooling || forcedLane === "WEATHER_FRONT")) {
      actionable.push("WEATHER_FRONT");
    }
    if (hasBlueprints && maturationTargets(stats, fsx, fsy).length) actionable.push("MATURATION");

    let lane = forcedLane;
    if (lane) {
      if (!actionable.includes(lane)) {
        return { skipped: "forced lane not actionable: " + lane };
      }
    } else {
      if (!actionable.length) return { skipped: "nothing actionable" };
      lane = drawLane(actionable, stats);
    }

    let result = null;
    if (lane === "CONSTRUCT") result = execConstruct(a, stats, fsx, fsy);
    else if (lane === "REPAIR") result = execRepair(a, stats);
    else if (lane === "MATURATION") result = execMature(a, stats, fsx, fsy);
    else if (lane === "WEATHER_FRONT") result = execFront(a, focus, gate);
    if (!result || !result.ok) {
      return { skipped: (result && result.reason) || "lane found no target" };
    }

    count++;
    history.push(result.proposal);
    while (history.length > HISTORY_CAP) history.shift();
    nextAt = clock + Math.round(GAP_MIN_TICKS + rng.next() * (GAP_MAX_TICKS - GAP_MIN_TICKS));
    return { fired: result.proposal, appended: result.appended || 0 };
  }

  function step(ctx) {
    const out = { fired: null, resolved: null, restored: null, appended: 0, skipped: null };
    if (!ctx || typeof ctx !== "object") return out;
    ctxRef = {
      focus: validFocus(ctx.focus),
      weather: typeof ctx.weather === "string" ? ctx.weather : "CLEAR",
      nowMs: Number.isFinite(Number(ctx.nowMs)) ? Math.floor(Number(ctx.nowMs)) : 0,
      tickMs: Number.isFinite(Number(ctx.tickMs)) && Number(ctx.tickMs) > 0
        ? Number(ctx.tickMs) : FRONT_TICK_MS,
    };
    const nextSeed = Number.isFinite(Number(ctx.seed)) ? (Number(ctx.seed) | 0) : 0;
    const nextTheme = typeof ctx.themeId === "string" ? ctx.themeId : null;
    const sw = resync(nextSeed, nextTheme);
    if (sw) {
      if (sw.resolved) {
        out.resolved = { lane: "WEATHER_FRONT", weather: sw.resolved.weather, baseline: sw.resolved.baseline, t: Math.round(clock) };
        if (sw.resolved.resync) out.resolved.resync = true;
      }
      if (sw.restored) {
        out.restored = { lane: "WEATHER_FRONT", weather: sw.restored.weather, baseline: sw.restored.baseline, t: Math.round(clock) };
      }
    }
    const dtRaw = Number(ctx.dtTicks);
    const dt = Number.isFinite(dtRaw) ? Math.min(MAX_DT_TICKS, Math.max(0, dtRaw)) : 1;
    clock += dt;
    if (front && clock >= front.endsAt) {
      out.resolved = { lane: "WEATHER_FRONT", weather: front.weather, baseline: front.baseline, t: Math.round(clock) };
      front = null;
      // Arm calm cooldown before proposal work so a new front can't immediately replace an expired one.
      frontCooldownUntil = clock + Math.round(
        FRONT_COOLDOWN_MIN_TICKS + rng.next() * (FRONT_COOLDOWN_MAX_TICKS - FRONT_COOLDOWN_MIN_TICKS),
      );
    }
    if (!ledger) {
      out.skipped = "ledger unavailable";
      return out;
    }
    const doForce = forceQueued;
    if (doForce) forceQueued = false;
    if (!doForce && clock < nextAt) return out;

    const a = ctx.arch && typeof ctx.arch === "object" ? ctx.arch : defaultArchitecture();
    const stats = scanStats(a);
    lastStats = stats;
    const res = propose(a, ctxRef.focus, stats, doForce ? forceLane : null);
    forceLane = null;
    if (res.fired) {
      out.fired = res.fired;
      out.appended = res.appended;
      return out;
    }
    skipped++;
    out.skipped = res.skipped || "nothing actionable";
    nextAt = clock + SKIP_RETRY_TICKS;
    return out;
  }

  function snapshot() {
    const districts = {};
    if (lastStats) {
      const keys = Array.from(lastStats.districts.keys()).sort();
      for (const dk of keys.slice(0, DISTRICT_REPORT_CAP)) {
        const d = lastStats.districts.get(dk);
        districts[dk] = { built: d.built, damaged: d.damaged, coated: d.coated };
      }
    }
    return {
      seed: seed | 0,
      clock: Math.round(clock),
      nextAt: Math.round(nextAt),
      nextInTicks: Math.max(0, Math.round(nextAt - clock)),
      count,
      skipped,
      activeFront: front
        ? { weather: front.weather, baseline: front.baseline, startsAt: Math.round(front.startsAt), endsAt: Math.round(front.endsAt) }
        : null,
      frontCooldownTicks: Math.max(0, Math.round(frontCooldownUntil - clock)),
      pendingForce: forceQueued ? (forceLane || "draw") : null,
      history: history.slice(),
      districts,
      frontGate: lastGate,
      caps: { built: MAX_DISTRICT_BUILT, damaged: MAX_DISTRICT_DAMAGED, coated: MAX_DISTRICT_COATED },
    };
  }

  function force(lane) {
    if (lane !== undefined && lane !== null && !DIRECTOR_LANES.includes(lane)) {
      return { ok: false, reason: "unknown director lane: " + String(lane) };
    }
    forceQueued = true;
    forceLane = lane === undefined || lane === null ? null : lane;
    return { ok: true, queued: true, lane: forceLane };
  }

  return { step, snapshot, force };
}