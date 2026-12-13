// World Director (worm#108): the autonomous world-evolution clock. A pure,
// deterministic scheduler — the sibling of dreams.js — that makes the world
// keep evolving on its own: constructing buildings into empty architecture
// slots, repairing storm-damaged structures, rolling theme-supported weather
// fronts, and maturing districts — even while the player is idle (no death
// trigger, no manual intervention). Everything it changes goes through the
// worm#106 World Mutation Ledger (CONSTRUCT/REPAIR via the existing
// makeMutation vocabulary) or the worm#109 Living World Feed (read-only
// WORLD_BUILD/WORLD_REPAIR/WORLD_FRONT/WORLD_MATURE chronicle rows); the
// ledger fold is the single applier for both player and director marks.
//
// Lanes (drawn per proposal, weighted + jittered from a seeded splitmix64):
//   CONSTRUCT      build a blueprint into an empty slot near the focus,
//                  inside a district below its build cap.
//   REPAIR         fold a damaged slot back to its pristine shape (the
//                  ledger's REPAIR marker). Weight scales with how much of
//                  the world is damaged, so a broken world self-heals.
//   WEATHER_FRONT  roll a theme-supported weather front in (and back out on
//                  expiry). One front at a time, and a drawn calm window
//                  (FRONT_COOLDOWN_*, worm#202) follows every expiry so
//                  repairs and clear weather are visible between events;
//                  peak fronts (STORM/SNOWSTORM/HURRICANE) are withheld once
//                  the focus district carries its damage cap, and all fronts
//                  are withheld once it carries its coating cap — the
//                  readability contract. The force() debug seam bypasses the
//                  calm window (an explicit operator action).
//   MATURATION     infill the district closest to full below the build cap
//                  inside the maturation ring, so districts visibly grow
//                  toward their cap instead of the world filling evenly.
//
// Per-district caps (AC "per-district caps prevent unbounded clutter or ruin
// accumulation"): districts are fixed 8×8-slot blocks; a district at its
// build cap rejects CONSTRUCT/MATURATION targets, and the focus district's
// damage/coating counts gate the weather lanes. Caps are policy constants —
// exported so tests and tuning share one vocabulary.
//
// The director NEVER appends DAMAGE or COLLAPSE: autonomous evolution is
// constructive (build + repair + weather), so an idle world never degrades
// into unreadable ruin. Damage only ever arrives through the weather-coat
// driver (#107) and the player's own death mutations (#106), and the REPAIR
// lane works those off.
//
// Determinism contract: no Math.random, no Date.now, no wall clock — the
// module is a pure function of (seed, theme, ledger marks, focus, tick
// clock). The caller supplies `dtTicks` per step (game.js multiplies by
// game.directorSpeed); `nowMs` is used ONLY for the feed row's `t` field,
// never for scheduling. Same seed + same tick timeline ⇒ identical ledger
// and chronicle histories (pinned by ui/test/world-director.test.mjs).
//
// No bus events on purpose: reactive.js reacts to every non-dream event
// (weather/mood/toast by severity), so director-driven morphs would fight
// it. Observability is the chronicle feed + the __director() debug hooks +
// snapshot() instead.
//
// Fail-soft: every input is sanitized and every external store call is
// treated as possibly-null; a proposal with no actionable target is SKIPPED
// (counted in `skipped`, schedule rebaselined) rather than thrown into the
// game loop.

import { createRng } from "./rng.js";
import { hashCell, makeEvent } from "./chronicle.js";
import { constructPlan, defaultArchitecture, placedAt } from "./architecture.js";
import { makeMutation, resolveSlotState } from "./world-ledger.js";
import { WEATHER_REGISTRY, THEME_REGISTRY, isWeatherSupported, resolveThemeWeather } from "./data.js";
import { WEATHER_COAT_PLANS } from "./weather-coats.js";

/** The four proposal lanes, in canonical order. */
export const DIRECTOR_LANES = Object.freeze(["CONSTRUCT", "REPAIR", "WEATHER_FRONT", "MATURATION"]);

/** Stream salt — the director's splitmix64 stream is independent of every other
 *  seeded subsystem (dreams/scribe/ledger/weather coats each derive their own). */
export const DIRECTOR_SALT = 0x3c0d1e77;
/** Hash salt for the build-candidate draw (empty-slot PPM sampling). */
export const DIRECTOR_BUILD_SALT = 0x2f6a91c3;
/** Hash salt for the maturation district ranking jitter. */
export const DIRECTOR_MATURE_SALT = 0x71a35c09;

// ---- per-district caps + geometry -------------------------------------------

/** A district is a fixed 8×8-slot block. Slot-aligned, theme-independent, and
 *  computable from coordinates alone (no scan order dependency). */
export const DISTRICT_SPAN = 8;
/** Hard ceiling on constructed structures per district (clutter cap). */
export const MAX_DISTRICT_BUILT = 8;
/** Ceiling on damaged structures per district before peak weather is withheld
 *  (ruin-accumulation cap). */
export const MAX_DISTRICT_DAMAGED = 6;
/** Ceiling on coated slots per district before any weather front is withheld
 *  (coating cap — the world's visible surface stays readable). */
export const MAX_DISTRICT_COATED = 12;
/** The CONSTRUCT lane only proposes inside this many slots of the focus. */
export const DIRECTOR_RADIUS_SLOTS = 4;
/** Empty-slot candidate sampling density (per-mille of the scan window). */
export const BUILD_CANDIDATE_PPM = 260;
/** The MATURATION lane ranks districts inside this many slots of the focus. */
export const MATURATION_RING_SLOTS = 8;
/** How many ranked districts the MATURATION lane span-scans per proposal. */
export const MATURATION_SCAN_CAP = 4;

// ---- schedule ----------------------------------------------------------------

/** First proposal lands somewhere in [min, max) ticks after world start. */
export const FIRST_DELAY_MIN_TICKS = 70;
export const FIRST_DELAY_MAX_TICKS = 160;
/** Gaps between proposals (drawn per fired proposal, deterministic). */
export const GAP_MIN_TICKS = 140;
export const GAP_MAX_TICKS = 340;
/** A skipped proposal retries after this many ticks (fixed, not drawn). */
export const SKIP_RETRY_TICKS = 60;
/** Weather front lifetime range (ticks). */
export const FRONT_MIN_TICKS = 220;
export const FRONT_MAX_TICKS = 480;
/** Calm window between fronts (worm#202): after a front expires, the next
 *  scheduled front waits out a drawn gap in this range — breathing room so
 *  repairs and clear weather are visible between events. The force() debug
 *  seam bypasses it (an explicit operator action, not ambient pacing). */
export const FRONT_COOLDOWN_MIN_TICKS = 1400;
export const FRONT_COOLDOWN_MAX_TICKS = 2800;
/** Per-step dt clamp — one pathological caller tick cannot fast-forward the
 *  whole schedule (speed multipliers compose through this seam). */
export const MAX_DT_TICKS = 64;

/** Fired-proposal ring capacity (snapshot history). */
export const HISTORY_CAP = 8;
/** worm#217: default nominal director tick duration (ms) used to translate a
 *  front's tick duration into its real-time cross-ledger persistence window
 *  (endsAtMs) when the caller doesn't supply ctx.tickMs. The in-world front
 *  schedule stays purely tick-based; this never touches scheduling — it only
 *  decides whether a front remembered for an away ledger is still live or
 *  has expired on return. Live callers pass the real tick duration
 *  (SPEED_MS / directorSpeed) so the window matches the front's perceived
 *  lifetime. */
export const FRONT_TICK_MS = 1000 / 60;
/** worm#217: cap on remembered per-world front records (LRU-evicted). The
 *  store only ever holds fronts that were live when their world was left, so
 *  this bounds long ledger-hopping sessions, not normal play. */
export const FRONT_STORE_CAP = 32;
/** Districts reported in a snapshot (readability; the full scan is internal). */
export const DISTRICT_REPORT_CAP = 24;

// Base lane weights. REPAIR adds one per damaged world slot (capped) so a
// damaged world tilts toward self-repair without ever being able to starve
// the constructive lanes.
const LANE_WEIGHTS = Object.freeze({ CONSTRUCT: 3, REPAIR: 2, WEATHER_FRONT: 2, MATURATION: 3 });
const REPAIR_WEIGHT_PER_DAMAGE = 1;
const REPAIR_WEIGHT_CAP = 6;
const BUILD_ATTEMPTS = 4;

/**
 * The district a slot belongs to: [dx, dy] of the fixed 8×8-slot block.
 * @param {number} sx slot column
 * @param {number} sy slot row
 * @returns {[number, number]}
 */
export function districtOfSlot(sx, sy) {
  return [Math.floor(sx / DISTRICT_SPAN), Math.floor(sy / DISTRICT_SPAN)];
}

/**
 * The district key ("dx,dy") a slot belongs to — map/report identity.
 * @param {number} sx slot column
 * @param {number} sy slot row
 * @returns {string}
 */
export function districtKey(sx, sy) {
  const [dx, dy] = districtOfSlot(sx, sy);
  return dx + "," + dy;
}

/** True when a weather id is a peak-weather coat driver front (#107 plan). */
function isPeakWeather(w) {
  const p = WEATHER_COAT_PLANS[w];
  return !!(p && p.peak);
}

/**
 * worm#217: resolve the weather a theme hop should display.
 *
 * A live Director front owns the weather across a theme hop: the front's
 * weather is kept/restored when the target theme supports it, and the
 * target theme's supported fallback is rendered while it doesn't — the
 * front itself is never cancelled by the hop, so returning to a theme that
 * supports it restores the front. A manual player pick (weatherTouched)
 * that the target theme still supports wins over the front. With no front
 * the pre-#217 rules apply unchanged: unsupported current weather
 * resolves through the theme, otherwise the theme's weatherHint applies
 * unless the player touched weather.
 *
 * @param {string} themeId target theme
 * @param {string} currentWeather the weather currently displayed
 * @param {?{weather: string}} activeFront the director's live front (null = none)
 * @param {boolean} weatherTouched a manual player pick is in effect
 * @returns {string} the weather the hop should apply
 */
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

/**
 * @typedef {object} DirectorProposal
 * @property {string} lane one of DIRECTOR_LANES
 * @property {number} t director clock tick the proposal fired at
 * @property {(string|null)} [bp] blueprint id (CONSTRUCT/MATURATION)
 * @property {string} [district] district key the proposal touched
 * @property {number} [sx] target slot column (structural lanes)
 * @property {number} [sy] target slot row (structural lanes)
 * @property {string} [weather] rolled weather id (WEATHER_FRONT)
 * @property {number} [durationTicks] front lifetime (WEATHER_FRONT)
 * @property {string} [baseline] weather the front restores on expiry
 * @property {number} [peak] whether a front is a peak front (WEATHER_FRONT)
 */

/**
 * @typedef {object} DirectorStepResult
 * @property {?DirectorProposal} fired the proposal this tick (null otherwise)
 * @property {?{lane: string, weather: string, baseline: string, t: number, resync?: boolean}} resolved
 *   a front that expired this tick, or a front resolved across a world
 *   resync. `resync: true` marks the INCOMING ledger's own expired-while-
 *   away resolution — the caller restores `baseline` unconditionally. A
 *   resync WITHOUT the flag is the leaving ledger's front being dropped off
 *   the new world — the caller keeps the match guard so a manual player
 *   pick on display is never clobbered by another ledger's baseline.
 * @property {?{lane: string, weather: string, baseline: string, t: number}} restored
 *   worm#217: a remembered front adopted from the incoming world/ledger on a
 *   resync — the caller applies `weather` (still inside its duration)
 * @property {number} appended ledger mutations appended this tick (0 or 1)
 * @property {?string} skipped why the proposal attempt found nothing to do
 */

/**
 * @typedef {object} DirectorSnapshot
 * @property {number} seed world seed the clock is resynced to
 * @property {number} clock director time (ticks)
 * @property {number} nextAt clock tick the next proposal is due at
 * @property {number} nextInTicks ticks until the next scheduled proposal
 * @property {number} count fired proposals this world
 * @property {number} skipped proposal attempts that found nothing actionable
 * @property {?{weather: string, baseline: string, startsAt: number, endsAt: number}} activeFront
 * @property {number} frontCooldownTicks director ticks until the next
 *   scheduled front is allowed (worm#202 calm window; 0 = ready now)
 * @property {?string} pendingForce queued force lane (null = none, "draw" = weighted)
 * @property {DirectorProposal[]} history fired proposals (ring-bounded)
 * @property {Record<string, {built: number, damaged: number, coated: number}>} districts
 *   most recent scan, capped for readability
 * @property {?{coated: number, damaged: number, peakOk: boolean, candidates: number, gate: ?string}} frontGate
 *   most recent front-gate evaluation (debug inspection of the caps)
 * @property {{built: number, damaged: number, coated: number}} caps the active per-district caps
 */

/**
 * @typedef {object} WorldDirector
 * @property {(ctx: object) => DirectorStepResult} step advance the clock one
 *   caller tick's worth of director time
 * @property {() => DirectorSnapshot} snapshot inspectable state for the debug hooks
 * @property {(lane?: (string|null)) => {ok: boolean, queued?: boolean, lane?: (string|null), reason?: string}} force
 *   queue one proposal on the next step (a named lane, or undefined for a
 *   weighted draw) — the deterministic test/debug seam
 */

/**
 * Create a world director. The ledger and chronicle are the only sinks; both
 * are optional (a missing one disables that lane's side effects, never the
 * clock). Resyncing on a new world seed resets the whole schedule; a theme
 * change adapts in place (world identity is the seed).
 *
 * @param {{ledger?: {append?: Function, list?: Function}, chron?: {append?: Function}}} [opts]
 * @returns {WorldDirector}
 */
export function createWorldDirector(opts = {}) {
  const ledger = opts.ledger && typeof opts.ledger.append === "function" && typeof opts.ledger.list === "function"
    ? opts.ledger
    : null;
  const chron = opts.chron && typeof opts.chron.append === "function" ? opts.chron : null;

  let seed = null;
  let themeId = null;
  let rng = createRng(1);
  let clock = 0;          // director time, ticks (dtTicks accumulated)
  let nextAt = 0;         // clock tick the next proposal is due at
  let count = 0;          // fired proposals this world
  let skipped = 0;        // proposal attempts that found nothing actionable
  let forceQueued = false;
  let forceLane = null;   // null = draw; string = named lane
  let front = null;       // { weather, baseline, startsAt, endsAt, endsAtMs }
  // worm#217: per-world/ledger front memory. A front that is live when its
  // world is left travels into this map keyed by the world's seed (world
  // identity is the seed), carrying its remaining tick budget and its
  // wall-clock end time. Returning to that ledger adopts the record back:
  // still inside its duration ⇒ the front is restored; past its end time ⇒
  // it resolves cleanly to its baseline. The wall clock enters ONLY through
  // the caller-supplied ctx.nowMs (never Date.now inside the module) and
  // ONLY for this cross-world expiry decision — in-world scheduling stays a
  // pure function of the tick timeline, so ledger/chronicle determinism is
  // untouched (fronts append no ledger marks; the WORLD_FRONT feed row is
  // recorded at fire time only).
  const frontsByWorld = new Map();
  // worm#202 calm window: no scheduled WEATHER_FRONT fires before this
  // director tick (armed on every front expiry; reset on world resync).
  let frontCooldownUntil = 0;
  const history = [];     // fired proposals, ring-bounded
  let lastStats = null;   // most recent scan (snapshot district report)
  let lastGate = null;    // most recent front-gate evaluation (debug)

  function rememberFront(worldSeed, f) {
    if (worldSeed === null || worldSeed === undefined) return;
    const rec = {
      weather: f.weather,
      baseline: f.baseline,
      remainingTicks: Math.max(0, Math.round(f.endsAt - clock)),
      endsAtMs: f.endsAtMs,
    };
    // LRU: re-insert so the most recently remembered ledger evicts last.
    frontsByWorld.delete(worldSeed);
    frontsByWorld.set(worldSeed, rec);
    while (frontsByWorld.size > FRONT_STORE_CAP) {
      frontsByWorld.delete(frontsByWorld.keys().next().value);
    }
  }

  function resync(nextSeed, nextTheme) {
    if (nextSeed === seed) {
      // Theme change on the same world: adapt, do not reset (the world
      // identity is the seed; resetting on a theme hop would wipe the
      // evolution history the player just watched accumulate).
      if (nextTheme !== themeId) themeId = nextTheme;
      return null;
    }
    // Leaving the old world: a live front is REMEMBERED for that ledger
    // (worm#217), never silently dropped. What the new world shows is
    // decided by the incoming ledger's own memory below.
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
    front = null;
    // NOTE: a queued force SURVIVES the resync — "fire one proposal now"
    // applies to whatever world is current when the next step runs (the
    // probe pattern: force right after a reseed must not be swallowed).
    // Adopt the incoming ledger's remembered front (worm#217). The
    // incoming record governs the visible weather: live ⇒ restored,
    // expired-while-away ⇒ resolves cleanly to its baseline. The leaving
    // front's baseline belongs to the OLD ledger, so it never overrides
    // the incoming ledger's own state.
    const remembered = frontsByWorld.get(nextSeed);
    if (remembered) {
      frontsByWorld.delete(nextSeed);
      if (ctxRef.nowMs >= remembered.endsAtMs) {
        // Expired while away: this is the INCOMING ledger's own state
        // transition, so it owns the world boundary — the caller restores
        // the baseline unconditionally (resync: true), regardless of what
        // weather the away ledger was showing.
        return { resolved: { weather: remembered.weather, baseline: remembered.baseline, resync: true } };
      }
      front = {
        weather: remembered.weather,
        baseline: remembered.baseline,
        startsAt: 0,
        endsAt: remembered.remainingTicks,
        endsAtMs: remembered.endsAtMs,
      };
      return { restored: { weather: front.weather, baseline: front.baseline } };
    }
    // No memory here: the old world's live front (if any) resolves to its
    // baseline on the new world — the pre-#217 drop contract. NOT flagged
    // resync: the leaving front belongs to the OLD ledger, so the caller
    // keeps the match guard (a manual player pick on display is never
    // clobbered by another ledger's baseline).
    if (leaving) {
      return { resolved: { weather: leaving.weather, baseline: leaving.baseline } };
    }
    return null;
  }

  // ---- world scan ------------------------------------------------------------

  /**
   * Fold the whole ledger once per proposal: per-slot resolved state grouped
   * into districts. Deterministic — ledger.list() is append order, grouping
   * is by slot key, and every report sorts before use.
   * @param {object} arch resolved architecture spec
   */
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

  /** Districts inside the maturation ring, ranked by built count (desc),
   *  then a deterministic per-district hash jitter, then coordinates. */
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

  /**
   * Evaluate the weather-front gate for the focus district: the coating cap
   * blocks every front, the damage cap withholds peak fronts only.
   */
  function frontGate(a, stats, focus) {
    const S = a.slot;
    const fsx = Math.floor(focus.x / S);
    const fsy = Math.floor(focus.y / S);
    const d = stats.districts.get(districtKey(fsx, fsy));
    const coated = d ? d.coated : 0;
    const damaged = d ? d.damaged : 0;
    const theme = themeId || "";
    const current = resolveThemeWeather(theme, ctxRef.weather);
    let candidates = Object.keys(WEATHER_REGISTRY).filter((w) => w !== current && isWeatherSupported(theme, w));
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

  // ---- mutation helpers -------------------------------------------------------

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

  /** Record one read-only feed row (worm#109). Anchors at the slot centre
   *  (or the focus cell for fronts) so the feed row is spatial. */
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

  // ---- lane executors ----------------------------------------------------------

  function execConstruct(a, stats, fsx, fsy) {
    const S = a.slot;
    const R = DIRECTOR_RADIUS_SLOTS;
    const cands = [];
    for (let sy = fsy - R; sy <= fsy + R; sy++) {
      for (let sx = fsx - R; sx <= fsx + R; sx++) {
        const d = stats.districts.get(districtKey(sx, sy));
        if (d && d.built >= MAX_DISTRICT_BUILT) continue; // district cap
        if ((hashCell((seed | 0) ^ DIRECTOR_BUILD_SALT, sx, sy) % 1000) >= BUILD_CANDIDATE_PPM) continue;
        const st = stats.resolve(sx, sy);
        if (st.structure) continue; // occupied — no bulldozing (readability)
        const cx = sx * S + (S >> 1);
        const cy = sy * S + (S >> 1);
        if (placedAt(a, cx, cy)) continue; // authored downtown core is fixed
        cands.push({ sx, sy });
      }
    }
    if (!cands.length) return { ok: false, reason: "no empty candidate slot in the build window" };
    for (let attempt = 0; attempt < BUILD_ATTEMPTS && cands.length; attempt++) {
      const slot = cands.splice(rng.pick(cands.length), 1)[0];
      const bp = pickBlueprint(a);
      // constructPlan re-checks the deterministic placement rules (spawn safe
      // zone, footprint fit) — a plan null means the slot is not buildable.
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
    // The most-damaged district wins (ties break on the sorted key order), so
    // a heavily damaged district heals first instead of rotating evenly.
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
    const weather = gate.candidates[rng.pick(gate.candidates.length)];
    const durationTicks = Math.round(FRONT_MIN_TICKS + rng.next() * (FRONT_MAX_TICKS - FRONT_MIN_TICKS));
    const baseline = typeof ctxRef.weather === "string" ? ctxRef.weather : "CLEAR";
    // worm#217: the front's tick duration doubles as its wall-clock
    // persistence window (ctx.tickMs = real ms per director tick) so a
    // ledger switch away and back can decide restore-vs-expire from the
    // caller-supplied nowMs alone. In-world expiry stays tick-based.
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

  // `ctxRef` is the ctx of the step in flight — set by step() before any
  // proposal work so the executors can read focus/weather/nowMs without
  // threading it through every helper signature.
  let ctxRef = { focus: { x: 0, y: 0 }, weather: "CLEAR", nowMs: 0 };

  // ---- lane selection ----------------------------------------------------------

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
    return actionable[actionable.length - 1]; // float edge — last lane wins
  }

  function propose(a, focus, stats, forcedLane) {
    const S = a.slot;
    const fsx = Math.floor(focus.x / S);
    const fsy = Math.floor(focus.y / S);
    const hasBlueprints = (a.structures && a.structures.length > 0) || (a.landmarks && a.landmarks.length > 0);
    const gate = frontGate(a, stats, focus);
    lastGate = { coated: gate.coated, damaged: gate.damaged, peakOk: gate.peakOk, candidates: gate.candidates.length, gate: gate.gate };

    // Actionable lanes — a lane with nothing to do never draws.
    const actionable = [];
    if (hasBlueprints) actionable.push("CONSTRUCT");
    if (stats.totalDamaged > 0) actionable.push("REPAIR");
    // worm#202: the calm window withholds scheduled fronts; the force() seam
    // is an explicit operator/debug action and bypasses it.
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
    // Rebaseline the clock with a drawn gap (deterministic stream).
    nextAt = clock + Math.round(GAP_MIN_TICKS + rng.next() * (GAP_MAX_TICKS - GAP_MIN_TICKS));
    return { fired: result.proposal, appended: result.appended || 0 };
  }

  // ---- public surface -----------------------------------------------------------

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
      // A world resync moves an active front into its ledger's memory and
      // adopts the incoming ledger's own front state: emit the resolution
      // (baseline restore) or the restoration so the visible weather never
      // carries one ledger's front onto another (worm#217).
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
      // worm#202 calm window: arm the drawn cooldown BEFORE any proposal work
      // on this tick, so a scheduled front can never replace one on expiry.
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

  /**
   * Inspectable state for the debug hooks (__director) and headless probes.
   * @returns {DirectorSnapshot}
   */
  function snapshot() {
    /** @type {Record<string, { built: number; damaged: number; coated: number; }>} */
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