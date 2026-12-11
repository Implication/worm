// Dream-event scheduler (issue #67). Pure state machine — no DOM, no clock
// reads of its own: callers feed it `nowMs` (the game ticks it from
// performance.now() inside stepGame, headless probes can feed synthetic time).
//
// Two trigger lanes, per the issue's "rare deterministic/reactive" wording:
//   DETERMINISTIC — a seeded timeline: first sweep at 45-150 s after
//     scheduler creation, then one every 150-300 s, event pick drawn from a
//     seeded RNG. Same seed + same tick timeline ⇒ byte-identical event
//     history, so a world's dream schedule is reproducible from its seed.
//   REACTIVE — notifyScore() pulls the next sweep forward 20% per new
//     250-point score band (floor: 15 s out), and force() fires a named
//     event immediately (probes/demos); it is refused while one is active.
//     A stalled world (no ticks for 5+ min — paused tab, sleeping device)
//     re-baselines on resume: an overdue sweep fires at once (the world keeps
//     its promise), a still-future one takes a 45 s breather first.
//
// Lifecycle ("fires and resolves cleanly"): idle → fired(def) → holds for the
// event's durationMs (~90 s) → resolved(def) → idle. The scheduler owns only
// the timeline; game.js owns applying/reverting the morph against a captured
// baseline, and the node tests assert the resolve lands back on it.

import { DREAM_REGISTRY } from "./data.js";

// mulberry32 — tiny seeded PRNG (same generator family the repo's other
// deterministic modules hand-roll; kept local so this module stays
// dependency-free beyond the registry table).
function mulberry32(seed) {
  let a = (seed | 0) >>> 0 || 0x9e3779b9;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SCORE_BAND = 250;        // points per reactive pull-forward band
const PULL_FRACTION = 0.2;     // each new band pulls the next sweep 20% closer
const PULL_FLOOR_MS = 15000;   // ...but never sooner than this
const STALL_MS = 300000;       // no ticks for 5+ min ⇒ the world was away
const STALE_PULL_MS = 45000;   // re-baseline breather before the next sweep

/**
 * @typedef {Object} DreamScheduler
 * @property {number} seed
 * @property {number} minGapMs
 * @property {number} firstDelayMs
 * @property {(nowMs: number) => { fired: Record<string, any>|null, resolved: Record<string, any>|null, active: Record<string, any>|null, nextInMs: number, count: number }} tick
 * @property {(nowMs: number, id?: string) => { ok: boolean, reason?: string, fired?: Record<string, any> }} force
 * @property {(nowMs: number) => boolean} resolve
 * @property {(score: number, nowMs: number) => boolean} notifyScore
 * @property {(nowMs: number) => Record<string, any>} state
 */

/**
 * @param {{ seed?: number, rng?: () => number, firstDelayMs?: number, minGapMs?: number }} [opts]
 * @returns {DreamScheduler}
 */
function createDreamScheduler(opts = {}) {
  const seed = Number.isFinite(opts.seed) ? (opts.seed | 0) : 1337;
  const rng = opts.rng || mulberry32(seed ^ 0x6762a5);
  // Seeded schedule parameters: rare but guaranteed to arrive (first sweep
  // 45-150 s in), then 150-300 s between sweeps.
  const firstDelay = opts.firstDelayMs != null ? opts.firstDelayMs : 45000 + rng() * 105000;
  const minGap = opts.minGapMs != null ? opts.minGapMs : 150000 + rng() * 150000;
  const ids = Object.keys(DREAM_REGISTRY);

  /** @type {{ def: Record<string, any>, startsAt: number, endsAt: number } | null} */
  let active = null;
  let nextAt = firstDelay;      // absolute scheduler-time of the next sweep
  let lastEndedAt = -1;
  let lastSeenAt = -1;          // previous tick time (stall detection)
  let count = 0;                // sweeps fired so far
  let stalePulls = 0;
  let lastBand = 0;

  function pick() {
    return DREAM_REGISTRY[ids[(rng() * ids.length) | 0]];
  }

  function start(def, nowMs) {
    active = { def, startsAt: nowMs, endsAt: nowMs + def.durationMs };
    count++;
    // The forced/swept event owns the timeline: the next scheduled sweep
    // comes a full gap after this one resolves.
    nextAt = active.endsAt + minGap;
    lastBand = 0; // score-band bookkeeping restarts per sweep
    return active;
  }

  /**
   * Advance the timeline. Call once per game tick with wall ms.
   * @param {number} nowMs
   */
  function tick(nowMs) {
    let fired = null, resolved = null;
    // Stall lane: a world that was away (paused tab / sleeping device) for
    // 5+ min re-baselines on resume. An overdue sweep is still overdue (it
    // fires below — the world keeps its promise); a still-future one takes a
    // short breather so the sweep doesn't land on the exact resume frame.
    const stalled = lastSeenAt >= 0 && nowMs - lastSeenAt > STALL_MS;
    lastSeenAt = nowMs;
    if (stalled && !active && nextAt > nowMs + STALE_PULL_MS) {
      nextAt = nowMs + STALE_PULL_MS;
      stalePulls++;
    }
    if (active && nowMs >= active.endsAt) {
      resolved = active.def;
      active = null;
      lastEndedAt = nowMs;
    }
    if (!active && nowMs >= nextAt) {
      const a = start(pick(), nowMs);
      fired = a.def; // public payload is the registry def, not the wrapper
    }
    return {
      fired,
      resolved,
      active: active ? active.def : null,
      nextInMs: Math.max(0, Math.round(nextAt - nowMs)),
      count,
    };
  }

  /**
   * Fire a named event now (probe/demo lane). Refused while one is active so
   * two morphs never stack; an omitted id draws from the seeded RNG.
   * @param {number} nowMs
   * @param {string} [id]
   */
  function force(nowMs, id) {
    if (active) return { ok: false, reason: "a dream is already active" };
    const def = id != null ? DREAM_REGISTRY[id] : pick();
    if (!def) return { ok: false, reason: "unknown dream id: " + id };
    const a = start(def, nowMs);
    return { ok: true, fired: a.def };
  }

  /**
   * End an active sweep early (user cleared it). Mirrors the tick resolve
   * path, then re-baselines the timeline a full gap after the clear moment.
   * @param {number} nowMs
   * @returns {boolean} whether a sweep was released
   */
  function resolve(nowMs) {
    if (!active) return false;
    active = null;
    lastEndedAt = nowMs;
    nextAt = nowMs + minGap;
    lastBand = 0;
    return true;
  }

  /**
   * Reactive score lane: every new SCORE_BAND band pulls the next sweep 20%
   * closer (floored). Returns true when a pull-forward happened.
   * @param {number} score
   * @param {number} nowMs
   */
  function notifyScore(score, nowMs) {
    if (active) return false;
    const band = Math.floor(Math.max(0, score) / SCORE_BAND);
    if (band <= lastBand) return false;
    lastBand = band;
    const pulled = Math.max(nowMs + PULL_FLOOR_MS, nextAt - (nextAt - nowMs) * PULL_FRACTION);
    if (pulled < nextAt) { nextAt = pulled; return true; }
    return false;
  }

  /** @param {number} nowMs */
  function state(nowMs) {
    return {
      seed,
      count,
      activeId: active ? active.def.id : null,
      activeStartsAt: active ? active.startsAt : null,
      activeEndsAt: active ? active.endsAt : null,
      nextAt: Math.round(nextAt),
      nextInMs: Math.max(0, Math.round(nextAt - nowMs)),
      lastEndedAt,
      stalePulls,
      scoreBand: lastBand,
      gapMs: Math.round(minGap),
    };
  }

  return { tick, force, resolve, notifyScore, state, seed, minGapMs: minGap, firstDelayMs: firstDelay };
}

export { createDreamScheduler, mulberry32, SCORE_BAND, PULL_FRACTION, PULL_FLOOR_MS, STALL_MS, STALE_PULL_MS };