// replay.js — the per-run replay log (worm#68): the issue's "ChronicleEvent
// log" that makes a world rewoundable, kept separate from World Scribe's
// persistent chronicle (ui/src/chronicle.js).
//
// The premise from the issue: terrain (`seed`) + this log + a deterministic
// tick step are pure functions, so a world can be replayed to any tick. The
// log is the middle piece — it records, in order:
//
//   * the DIRECTION chosen every tick (`dirs[t]` = heading applied to the step
//     from tick t -> t+1). This is the replay input: feeding the recorded
//     headings back through the deterministic step reproduces Tick N exactly,
//     without re-running the AI or re-rolling any randomness.
//   * notable `ReplayEvent`s (eat / death / respawn / world / hop / run) with
//     their tick + payload, which drive the Timeline Scrubber's markers and the
//     audit trail.
//
// Why a separate module from chronicle.js: World Scribe's chronicle is a
// persistent, wall-clock-stamped architectural memory that survives across runs
// and feeds terrain decoration. This log is the opposite — a per-run,
// tick-indexed input record that exists purely so `sim.replayTo` can reproduce
// a run exactly. Keeping them apart is what lets the scrubber rewind
// deterministically without fighting a chronicle that keeps mutating underneath
// it. The replay config carries a live reference to the chronicle, so a scrubbed
// sandbox world still renders the same decorated cells the live world did.
//
// Design notes:
//   * Pure module: no DOM, no three.js, no game imports. The world config lives
//     with the caller; the log only records what happened.
//   * The direction history is kept in full (one small number per tick) so the
//     scrubber can rewind all the way to Tick 0; the richer event annotations
//     are bounded by `eventCap` (oldest dropped) to keep memory flat.
//   * Unit tests: ui/test/replay.test.mjs.

/**
 * @typedef {"run"|"eat"|"death"|"respawn"|"world"|"hop"} ReplayEventType
 * @typedef {{ tick: number, type: ReplayEventType, data?: Record<string, any> }} ReplayEvent
 */

/** Notable-event ring cap (oldest dropped). Direction history is unbounded. */
const DEFAULT_EVENT_CAP = 2048;

/**
 * Create a per-run replay log.
 * @param {{ eventCap?: number }} [opts]
 * @returns {{
 *   tick: number,
 *   recordTick: (dir: number) => void,
 *   recordEvent: (type: ReplayEventType, data?: Record<string, any>) => void,
 *   beginRun: (meta?: Record<string, any>) => void,
 *   reset: () => void,
 *   dirs: () => number[],
 *   dirAt: (t: number) => number | undefined,
 *   events: () => ReplayEvent[],
 *   at: (tick: number) => ReplayEvent[],
 *   upTo: (tick: number) => ReplayEvent[],
 *   byType: (type: ReplayEventType) => ReplayEvent[],
 *   markers: () => ReplayEvent[],
 *   lastTick: () => number,
 *   stats: () => { tick: number, events: number, capped: boolean },
 *   toJSON: () => any,
 * }}
 */
export function createReplayLog(opts = {}) {
  const eventCap = opts.eventCap || DEFAULT_EVENT_CAP;
  /** @type {number[]} dirs[t] = heading applied to the step t -> t+1. */
  const dirs = [];
  /** @type {ReplayEvent[]} */
  let events = [];
  let tick = 0;
  let capped = false;

  function recordTick(dir) {
    dirs.push(dir | 0);
    tick += 1;
  }

  function recordEvent(type, data) {
    events.push({ tick, type, data: data || {} });
    if (events.length > eventCap) {
      events.shift();
      capped = true;
    }
  }

  // A fresh run: drop the history and start counting from Tick 0. `meta`
  // (seed, theme, mode) rides along on the opening "run" event for the audit.
  function beginRun(meta) {
    reset();
    recordEvent("run", meta || {});
  }

  function reset() {
    dirs.length = 0;
    events = [];
    tick = 0;
    capped = false;
  }

  function at(t) {
    return events.filter((e) => e.tick === t);
  }
  function upTo(t) {
    return events.filter((e) => e.tick <= t);
  }
  function byType(type) {
    return events.filter((e) => e.type === type);
  }
  // Timeline markers: the events worth pinning on the scrubber track. "run" is
  // the origin; eat/death/respawn/world/hop are the beats.
  function markers() {
    return events.filter((e) => e.type !== "run");
  }

  function stats() {
    return { tick, events: events.length, capped };
  }

  function toJSON() {
    return { v: 1, tick, capped, dirs: dirs.slice(), events: events.slice() };
  }

  return {
    get tick() { return tick; },
    recordTick,
    recordEvent,
    beginRun,
    reset,
    dirs: () => dirs.slice(),
    dirAt: (t) => dirs[t],
    events: () => events.slice(),
    at,
    upTo,
    byType,
    markers,
    lastTick: () => tick,
    stats,
    toJSON,
  };
}