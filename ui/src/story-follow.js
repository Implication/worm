// Event-motivated camera follow (worm#125, A6). Pure module: no DOM, no
// timers, no clock reads — the caller injects `now` (ms) on every call and
// supplies world knowledge (live cast membership, streamed window, world
// identity) as call arguments. Same inputs replay exactly.
//
// The contract, in the issue's words: an occasional event (a resident life
// milestone, a weather front) may motivate the NEXT shot — never a storm or
// a resident is created or moved to get footage, and the schedule is never
// interrupted. This module is the bounded queue in front of the A2 planner:
//
//   * Live events only. Offers are validated at the seam: a known kind, a
//     world anchor (finite cell coordinates), and an optional event timestamp
//     that must be recent (history hydration is rejected — an event that
//     happened minutes ago does not motivate a shot now). The caller stamps
//     the current world identity (`worldKey`); entries from a different world
//     (reseed, theme hop, sandbox toggle) are fenced at grant time, so a
//     stale actor from the previous world is never framed.
//   * Bounded, expiring, deduplicated. The queue is hard-capped (oldest
//     evicted on overflow), every entry expires after its TTL, and one story
//     per subject inside a dedup window — a burst of duplicate or rapid
//     events costs bounded memory and never a burst of camera work.
//   * One motivated shot per cooldown window. `motivation(now, ctx)` grants
//     at most one entry per cooldown, and only when the subject is actually
//     available (present in the caller's `subjects` list). Unavailable
//     entries are skipped, never granted; with nothing available nothing is
//     granted, so quiet wides keep the schedule (no starvation by
//     construction). `release(now)` refunds a grant the caller invalidated
//     (e.g. an off-window storm) so it cannot eat the motivation budget.
//   * Explicit clears. `clear(now, reason)` empties the queue, the dedup
//     memory and the cooldown — the renderer calls it on world switch and
//     the scrubber on replay seek, so a rewind never carries stories from
//     the run it left.
//
// What this module deliberately does NOT do: read the world, poll, subscribe,
// or decide what is "filmable" beyond the offered data. Liveness (is the
// resident still in the cast? is the front inside the streamed window?) is
// the renderer's knowledge and reaches the planner through the candidate
// list; this module only decides WHICH story the next selection may frame.

/** Event kinds A6 follows. Resident milestones and weather fronts. */
export const STORY_KIND = Object.freeze({
  RESIDENT: "resident",
  WEATHER: "weather",
});

/**
 * Queue bounds. All clocks are milliseconds and injected by the caller.
 * @type {Readonly<{queueCap: number, ttlMs: number, dedupMs: number, cooldownMs: number, maxAgeMs: number}>}
 */
export const STORY_LIMITS = Object.freeze({
  /** Hard cap on queued entries — memory is bounded by construction. */
  queueCap: 8,
  /** An entry this old is expired and never granted. */
  ttlMs: 45_000,
  /** The same subject collapses within this window (queued or recently granted). */
  dedupMs: 20_000,
  /** Minimum spacing between two motivated grants — no interrupt spam. */
  cooldownMs: 25_000,
  /** Offers older than this (by their own timestamp) are history, not news. */
  maxAgeMs: 10_000,
});

/**
 * @typedef {"resident" | "weather"} StoryKindValue
 *
 * @typedef {Object} StoryEvent
 * @property {StoryKindValue} kind
 * @property {number} [residentId] resident cast id (kind === "resident")
 * @property {string} [name] display name, carried for probes
 * @property {string} [archetype] carried for probes
 * @property {string} [milestone] milestone kind, carried for probes
 * @property {string} [weather] front weather id (kind === "weather")
 * @property {boolean} [peak] front at peak intensity
 * @property {number} x anchor cell x (finite, required)
 * @property {number} y anchor cell y (finite, required)
 * @property {string} [worldKey] world identity stamped by the caller
 * @property {number} [ts] event timestamp (ms, same clock as `now`)
 *
 * @typedef {Object} StoryEntry
 * @property {string} id subject id — doubles as the planner candidate id
 * @property {StoryKindValue} kind
 * @property {number} [residentId]
 * @property {string} [name]
 * @property {string} [archetype]
 * @property {string} [milestone]
 * @property {string} [weather]
 * @property {boolean} [peak]
 * @property {number} x
 * @property {number} y
 * @property {string} worldKey
 * @property {number} offeredAt
 * @property {number} expiresAt
 *
 * @typedef {Object} MotivationContext
 * @property {string} [worldKey] current world identity — entries from
 *   another world are pruned as stale, never granted
 * @property {string[]} [subjects] live subject ids (planner candidate ids);
 *   only these may be granted. Missing/empty ⇒ nothing is granted.
 *
 * @typedef {Object} StoryFollow
 * @property {number} pending queued entry count (cheap, allocation-free)
 * @property {(evt: StoryEvent, now: number) => boolean} offer
 * @property {(now: number, ctx?: MotivationContext) => StoryEntry | null} motivation
 * @property {(now: number) => void} release
 * @property {(now: number, reason: string) => boolean} clear
 * @property {() => Object} snapshot
 */

/** Strict finite-number check — never coerces ("10", null, NaN all fail). */
function fin(v) {
  return typeof v === "number" && Number.isFinite(v);
}

/** Resolve the subject id + validated payload of an offer, or null. */
function storyOf(evt) {
  if (!evt || typeof evt !== "object") return null;
  const kind = evt.kind;
  if (kind !== STORY_KIND.RESIDENT && kind !== STORY_KIND.WEATHER) return null;
  // World anchor: an event without a located, finite anchor can never
  // motivate a shot (unlocated infrastructure events are rejected here).
  if (!fin(evt.x) || !fin(evt.y)) return null;
  const base = {
    kind,
    x: evt.x,
    y: evt.y,
    worldKey: typeof evt.worldKey === "string" ? evt.worldKey : "",
  };
  if (kind === STORY_KIND.RESIDENT) {
    if (!fin(evt.residentId)) return null; // no actor, no story
    return {
      ...base,
      id: `story:resident:${evt.residentId}`,
      residentId: evt.residentId,
      name: typeof evt.name === "string" ? evt.name : "",
      archetype: typeof evt.archetype === "string" ? evt.archetype : "",
      milestone: typeof evt.milestone === "string" ? evt.milestone : "",
    };
  }
  if (typeof evt.weather !== "string" || evt.weather.length === 0) return null;
  return {
    ...base,
    id: `story:weather:${evt.weather}`,
    weather: evt.weather,
    peak: evt.peak === true,
  };
}

/**
 * Create an event-motivated follow queue.
 * @param {Partial<typeof STORY_LIMITS>} [opts] finite numeric overrides for
 *   any STORY_LIMITS key; non-finite or missing values keep the default.
 * @returns {StoryFollow}
 */
export function createStoryFollow(opts = {}) {
  const lim = { ...STORY_LIMITS };
  for (const k of Object.keys(STORY_LIMITS)) {
    const v = opts && opts[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) lim[k] = v;
  }

  /** @type {StoryEntry[]} FIFO queue (oldest first). */
  const queue = [];
  /** Subject id → last accepted offer time (dedup memory). */
  const lastOffered = new Map();
  let cooldownUntil = 0;
  let granted = 0;
  let deduped = 0;
  let expired = 0;
  let stale = 0;
  let evicted = 0;
  let released = 0;
  let rejected = 0;
  let cleared = 0;
  /** @type {{ reason: string, t: number } | null} */
  let lastClear = null;

  /** Drop entries the caller's world no longer owns. */
  function pruneWorld(worldKey) {
    if (typeof worldKey !== "string") return;
    for (let i = queue.length - 1; i >= 0; i--) {
      if (queue[i].worldKey !== worldKey) {
        queue.splice(i, 1);
        stale += 1;
      }
    }
  }

  /** Drop entries past their TTL. */
  function pruneExpired(now) {
    for (let i = queue.length - 1; i >= 0; i--) {
      if (now >= queue[i].expiresAt) {
        queue.splice(i, 1);
        expired += 1;
      }
    }
  }

  return {
    get pending() {
      return queue.length;
    },

    /**
     * Offer a live event. Returns true when the entry was queued. Rejections:
     * malformed/unlocated events, history-hydrated timestamps, duplicate
     * subjects inside the dedup window. Never throws on bad input.
     * @param {StoryEvent} evt
     * @param {number} now injected clock (ms)
     * @returns {boolean}
     */
    offer(evt, now) {
      if (!fin(now)) {
        rejected += 1;
        return false;
      }
      const s = storyOf(evt);
      if (!s) {
        rejected += 1;
        return false;
      }
      // History hydration: an event timestamped too far in the past is not
      // news. A missing ts is fine (the caller stamped the event "now").
      if (evt.ts !== undefined && evt.ts !== null) {
        if (!fin(evt.ts) || now - evt.ts > lim.maxAgeMs) {
          rejected += 1;
          return false;
        }
      }
      // Deduplication: one story per subject while queued or recent.
      const last = lastOffered.get(s.id);
      if (queue.some((e) => e.id === s.id) || (last !== undefined && now - last < lim.dedupMs)) {
        deduped += 1;
        return false;
      }
      const entry = Object.freeze({
        ...s,
        offeredAt: now,
        expiresAt: now + lim.ttlMs,
      });
      queue.push(entry);
      lastOffered.set(s.id, now);
      // Bounded memory: overflow evicts the oldest stories.
      while (queue.length > lim.queueCap) {
        queue.shift();
        evicted += 1;
      }
      return true;
    },

    /**
     * Grant the next motivated subject, or null. FIFO among AVAILABLE
     * subjects (the caller's live set); unavailable entries are skipped, so
     * a quiet interval with nothing filmable grants nothing and the quiet
     * wides keep the schedule. At most one grant per cooldown window.
     * @param {number} now injected clock (ms)
     * @param {MotivationContext} [ctx]
     * @returns {StoryEntry | null} frozen entry, or null
     */
    motivation(now, ctx = {}) {
      if (!fin(now)) return null;
      const c = ctx && typeof ctx === "object" ? ctx : {};
      pruneWorld(c.worldKey);
      pruneExpired(now);
      if (now < cooldownUntil) return null;
      const subjects = Array.isArray(c.subjects) ? new Set(c.subjects.map(String)) : new Set();
      for (let i = 0; i < queue.length; i++) {
        if (subjects.has(queue[i].id)) {
          const entry = queue.splice(i, 1)[0];
          cooldownUntil = now + lim.cooldownMs;
          granted += 1;
          return entry;
        }
      }
      return null;
    },

    /**
     * Refund a grant the caller invalidated after `motivation` returned it
     * (e.g. the storm turned out to be outside the streamed window). The
     * cooldown resets so the next story is not starved by an un-filmable one.
     * @param {number} _now injected clock (ms) — accepted for symmetry
     */
    release(_now) {
      cooldownUntil = 0;
      released += 1;
    },

    /**
     * Empty everything — queue, dedup memory and cooldown. The renderer
     * calls this on world switch and the scrubber on replay seek, so a new
     * world (or a rewind) never inherits stories from the previous one.
     * @param {number} _now injected clock (ms)
     * @param {string} reason why (recorded in the snapshot for probes)
     * @returns {boolean} always true (idempotent)
     */
    clear(_now, reason) {
      queue.length = 0;
      lastOffered.clear();
      cooldownUntil = 0;
      cleared += 1;
      lastClear = Object.freeze({ reason: String(reason ?? ""), t: _now });
      return true;
    },

    /**
     * Frozen probe snapshot: queue contents (value copies), cooldown and
     * every counter. Allocation-light enough for debug hooks.
     * @returns {Object}
     */
    snapshot() {
      return Object.freeze({
        pending: queue.length,
        // Fresh array (caller-mutable) of frozen entries — value copies.
        queued: queue.slice(),
        cooldownUntil,
        granted,
        deduped,
        expired,
        stale,
        evicted,
        released,
        rejected,
        cleared,
        lastClear,
      });
    },
  };
}