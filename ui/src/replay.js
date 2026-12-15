// replay.js — the per-run replay log (worm#68): the issue's "ChronicleEvent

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