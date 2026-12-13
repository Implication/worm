// Dream-event scheduler (issue #67, retuned by issue #200). Pure state machine
// — no DOM, no clock reads of its own: callers feed it `nowMs` (the game
// ticks it from performance.now() inside stepGame, headless probes can feed
// synthetic time).
//
// Cadence (issue #200): sweeps are RARE and intentional, not a loop.
//   DETERMINISTIC — a seeded timeline: first sweep at 120-300 s after
//     scheduler creation, then one every 600-720 s (10-12 min), event pick
//     drawn from a seeded RNG. Same seed + same tick timeline ⇒ byte-identical
//     event history, so a world's dream schedule is reproducible from its seed.
//   REACTIVE — notifyScore() nudges the next sweep 8% per new 250-point score
//     band, hard-floored at 120 s out: score can anticipate a sweep but can
//     never make it constant (the pre-#200 20%-per-band / 15 s-floor lane
//     converged to back-to-back sweeps under active play). force() fires a
//     named event immediately (probes/demos); it is refused while one is
//     active. A world that was away (no ticks for 5+ min) keeps its promise:
//     an overdue sweep fires at once on resume; a still-future one KEEPS its
//     seeded time — resuming never pulls a sweep forward (rarity is the
//     contract, #200).
//
// Lifecycle ("fires and resolves cleanly"): idle → fired(def) → holds for the
// event's durationMs (~30 s) → resolved(def) → idle. The scheduler owns only
// the timeline; game.js owns applying/reverting the morph against a captured
// baseline, and the node tests assert the resolve lands back on it. The
// game.js side gates every activation on the persisted dreamsEnabled flag
// (#200 no-leak contract), so the scheduler can never activate a sweep the
// toggle has turned off.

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
const PULL_FRACTION = 0.08;    // each new band nudges the next sweep 8% closer (#200)
const PULL_FLOOR_MS = 120000;  // ...but never sooner than 2 min out (#200 rarity floor)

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
  // Seeded schedule parameters (#200): rare but guaranteed to arrive (first
  // sweep 2-5 min in), then 10-12 min between sweeps.
  const firstDelay = opts.firstDelayMs != null ? opts.firstDelayMs : 120000 + rng() * 180000;
  const minGap = opts.minGapMs != null ? opts.minGapMs : 600000 + rng() * 120000;
  const ids = Object.keys(DREAM_REGISTRY);

  /** @type {{ def: Record<string, any>, startsAt: number, endsAt: number } | null} */
  let active = null;
  let nextAt = firstDelay;      // absolute scheduler-time of the next sweep
  let lastEndedAt = -1;
  let count = 0;                // sweeps fired so far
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
   * An overdue sweep fires at once — including right after a long pause
   * (the world keeps its promise). A still-future sweep keeps its seeded
   * time: resuming never pulls it forward (#200 rarity contract).
   * @param {number} nowMs
   */
  function tick(nowMs) {
    let fired = null, resolved = null;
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
   * Reactive score lane (#200 retune): every new SCORE_BAND band nudges the
   * next sweep PULL_FRACTION closer, hard-floored at PULL_FLOOR_MS — score
   * can anticipate a sweep but never make it constant. Returns true when a
   * nudge happened.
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
      scoreBand: lastBand,
      gapMs: Math.round(minGap),
    };
  }

  return { tick, force, resolve, notifyScore, state, seed, minGapMs: minGap, firstDelayMs: firstDelay };
}

export { createDreamScheduler, mulberry32, SCORE_BAND, PULL_FRACTION, PULL_FLOOR_MS };