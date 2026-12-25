// Observe session (worm#122) — DOM-free lifecycle around the worm#121

import { createShotPlanner } from "./shot-planner.js";

/** Session event kinds recorded in the bounded trace. */
export const OBSERVE_EVENT = Object.freeze({
  ENTER: "enter",
  EXIT: "exit",
  DEATH: "death",
  HOP: "hop",
});

// The renderer's canonical head candidate id. A respawn or rebuilt world can
// put the same subject id in a new place; either event requests a bounded
// reframe so reacquisition eases instead of cutting to that position.
const WORM_CANDIDATE_ID = "worm";

// Bounded trace: long watches must not grow an unbounded list in a probe.
const TRACE_MAX = 8;

/**
 * Create an Observe session.
 *
 * @param {object | (() => object)} [opts] Finite numeric overrides forwarded to
 * createShotPlanner on every enter (e.g. seed, elMin/elMax — the renderer
 * bounds elevation to its user orbit band so a commanded pose can never dip
 * below the sightline floor). Keys the planner does not know are ignored by
 * the planner's own finite-number filter. worm#203: may also be a function,
 * resolved fresh at each enter() — the renderer uses it to merge the active
 * theme's Observe framing profile (ui/src/observe-framing.js) into the shared
 * bounds per watch, so CYBER is framed by its own profile and every other
 * theme keeps the shared framing byte-identically.
 * @returns {{
 *   active: boolean,
 *   enter: (now: number) => boolean,
 *   exit: (now: number) => boolean,
 *   frame: (input?: object) => ({ shotId: string, phase: string, targetId: string | null, target: { x: number, y: number, z: number }, azimuth: number, elevation: number, distance: number } | null),
 *   onWorldEvent: (kind: string, now: number) => boolean,
 *   snapshot: () => Object,
 * }}
 */
export function createObserveSession(opts = {}) {
  /** @type {ReturnType<typeof createShotPlanner>|null} */
  let planner = null;
  let active = false;
  /** @type {Array<{kind: string, t: number}>} */
  let events = [];
  /** @type {{kind: string, t: number}|null} */
  let lastEvent = null;

  function record(kind, t) {
    const ev = Object.freeze({ kind, t });
    lastEvent = ev;
    events = [...events.slice(-(TRACE_MAX - 1)), ev];
  }

  return {
    get active() { return active; },

    /**
     * Start a watch: a fresh planner means every session replays the seeded
     * sequence from the top (shot-0001 …). Re-entering while active is a
     * no-op — one session at a time.
     * @param {number} now injected clock (ms) for the trace
     * @returns {boolean} true when a session was started
     */
    enter(now) {
      if (active) return false;
      // worm#203: opts resolve per watch — a function form (theme framing
      // profile) is read fresh at every enter(), an object form still works
      // unchanged (the shared-bounds callers and the tests rely on it).
      planner = createShotPlanner(typeof opts === "function" ? opts() : opts);
      active = true;
      record(OBSERVE_EVENT.ENTER, now);
      return true;
    },

    /**
     * End the watch. The planner is dropped, not paused: a later enter starts
     * the seeded sequence over instead of resuming a stale schedule.
     * @param {number} now injected clock (ms) for the trace
     * @returns {boolean} true when a session was ended
     */
    exit(now) {
      if (!active) return false;
      active = false;
      planner = null;
      record(OBSERVE_EVENT.EXIT, now);
      return true;
    },

    /**
     * Plan this frame's shot. Pass-through to the planner while active;
     * null when no session is running (the renderer then writes no pose).
     * @param {object} [input] planner input { t, aspect, motion, pose, candidates }
     * @returns {{ shotId: string, phase: string, targetId: string | null, target: { x: number, y: number, z: number }, azimuth: number, elevation: number, distance: number }|null}
     *   Frozen shot descriptor, or null when inactive.
     */
    frame(input) {
      if (!active || !planner) return null;
      return planner.plan(input);
    },

    /**
     * Record a world event for the trace (death / hop). Death and hop events
     * request a bounded reframe to the worm, so reacquisition eases even when
     * the respawn or rebuilt world lands inside the planner's teleport threshold.
     * Unknown kinds are rejected; events while inactive are dropped.
     * @param {string} kind an OBSERVE_EVENT value (death|hop)
     * @param {number} now injected clock (ms)
     * @returns {boolean} true when the event was recorded
     */
    onWorldEvent(kind, now) {
      if (!active) return false;
      if (kind !== OBSERVE_EVENT.DEATH && kind !== OBSERVE_EVENT.HOP) return false;
      record(kind, now);
      // A respawn or rebuilt world can put the same subject id in a new place;
      // ask for an eased reacquisition rather than cutting to that position.
      if ((kind === OBSERVE_EVENT.DEATH || kind === OBSERVE_EVENT.HOP) && planner) {
        planner.reframe(WORM_CANDIDATE_ID);
      }
      return true;
    },

    /** Frozen read-only probe snapshot (session state + planner state). */
    snapshot() {
      return Object.freeze({
        active,
        lastEvent,
        events: Object.freeze(events.slice()),
        planner: planner ? planner.snapshot() : null,
      });
    },
  };
}