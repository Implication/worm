// Typed pub/sub event bus for world reactions. Producers emit normalized
// events; subscribers filter by source/severity. Future source adapter (not
// built yet): a cluster webhook poller maps alerts to
// {source:'cluster', severity:'info'|'warn'|'critical', payload} and calls
// emit() — subscribers and the bounded log need no changes.

/**
 * @typedef {'info' | 'warn' | 'critical'} Severity
 * @typedef {{ source: string, severity: Severity, payload: Record<string, any>, ts: number }} WorldEvent
 * @typedef {{ source?: string, severity?: Severity | Severity[] } | ((e: WorldEvent) => boolean) | null} EventFilter
 */

/** @type {Severity[]} */
const SEVERITIES = ["info", "warn", "critical"];

function normalize(evt) {
  const e = evt || {};
  return {
    source: typeof e.source === "string" ? e.source : "unknown",
    severity: SEVERITIES.includes(e.severity) ? e.severity : "info",
    payload: e.payload && typeof e.payload === "object" ? e.payload : {},
    ts: typeof e.ts === "number" ? e.ts : Date.now(),
  };
}

function matches(filter, evt) {
  if (!filter) return true;
  if (typeof filter === "function") return !!filter(evt);
  if (filter.source !== undefined && filter.source !== evt.source) return false;
  if (filter.severity !== undefined) {
    const want = Array.isArray(filter.severity) ? filter.severity : [filter.severity];
    return want.includes(evt.severity);
  }
  return true;
}

/**
 * @param {{ logLimit?: number }} [opts]
 */
function createEventBus(opts = {}) {
  const logLimit = opts.logLimit || 64;
  /** @type {{ filter: EventFilter, handler: (e: WorldEvent) => void }[]} */
  const subs = [];
  /** @type {WorldEvent[]} */
  const log = [];

  function emit(evt) {
    const event = normalize(evt);
    log.push(event);
    if (log.length > logLimit) log.splice(0, log.length - logLimit);
    for (const s of subs.slice()) {
      if (matches(s.filter, event)) {
        try { s.handler(event); } catch (err) { console.error("[eventbus] subscriber failed:", err); }
      }
    }
    return event;
  }

  /** @returns {() => void} unsubscribe */
  function subscribe(filter, handler) {
    const entry = { filter, handler };
    subs.push(entry);
    return () => {
      const i = subs.indexOf(entry);
      if (i !== -1) subs.splice(i, 1);
    };
  }

  function recent() { return log.slice(); }

  return { emit, subscribe, recent };
}

// Probe hooks: __fireEvent injects events from the console/headless drivers,
// __eventLog reads a copy of the bounded recent log.
/** @param {ReturnType<typeof createEventBus>} bus */
function installDebugHooks(bus) {
  window.__fireEvent = (evt) => bus.emit(evt);
  window.__eventLog = () => bus.recent();
}

export { createEventBus, installDebugHooks, SEVERITIES };