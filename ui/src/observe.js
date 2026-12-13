// Observe session (worm#122) — DOM-free lifecycle around the worm#121
// deterministic shot planner.
//
// The planner (ui/src/shot-planner.js) owns sequencing: seeded wide hold →
// slow lateral arc → follow with quiet holds, bounded speeds, takeover
// adoption and bounded reframes. This module owns the SESSION only: entering
// and exiting the cinematic, keeping one fresh seeded planner per watch (the
// same seed replays the identical shot list — determinism is per session),
// and a bounded event trace ({ kind, t }) for probes and the e2e harness.
// Pure like its neighbours: no DOM, no timers, no clock reads — callers
// inject time.
//
// The session never touches simulation state. The renderer collects
// candidates (worm head + local wide anchors) from live render state every
// frame and feeds the caller's current camera pose back as the planner's
// input pose, so:
//   * user drag/wheel/touch yield immediately — a deviating input pose is
//     adopted verbatim for one cooldown beat and the schedule resumes from
//     the adopted pose (never a snap-back, never fighting the player);
//   * a vanished or teleported candidate (rebuilt streamed tiles, world
//     change) triggers the planner's bounded reframe, never a cut; a death
//     respawn — which can land inside the teleport threshold — requests an
//     explicit reframe to the worm, so reacquisition eases instead of cutting;
//   * reduced motion freezes to static framing (the planner's own contract).
//
// Session events: "enter"/"exit" bracket every watch; "death" and "hop" are
// recorded when the renderer reports them. A death also requests a bounded
// reframe to the worm, so reacquisition eases even when the respawn lands
// inside the teleport threshold. A streamed-tile rebuild needs no event:
// candidates are re-collected every frame, so a rebuilt tile field can never
// leave a stale target behind.

import { createShotPlanner } from "./shot-planner.js";

/** Session event kinds recorded in the bounded trace. */
export const OBSERVE_EVENT = Object.freeze({
  ENTER: "enter",
  EXIT: "exit",
  DEATH: "death",
  HOP: "hop",
});

// The renderer's canonical head candidate id. A death respawn can land inside
// the planner's teleport threshold, which would read as ordinary motion and
// cut the camera, so a death requests a bounded reframe to this subject.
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
     * Record a world event for the trace (death / hop). A death also requests
     * a bounded reframe to the worm, so reacquisition eases even when the
     * respawn lands inside the planner's teleport threshold. Unknown kinds
     * are rejected; events while inactive are dropped.
     * @param {string} kind an OBSERVE_EVENT value (death|hop)
     * @param {number} now injected clock (ms)
     * @returns {boolean} true when the event was recorded
     */
    onWorldEvent(kind, now) {
      if (!active) return false;
      if (kind !== OBSERVE_EVENT.DEATH && kind !== OBSERVE_EVENT.HOP) return false;
      record(kind, now);
      // worm#122: a respawn under the teleport threshold would otherwise read
      // as ordinary motion and cut; ask the planner for an eased reacquisition.
      if (kind === OBSERVE_EVENT.DEATH && planner) planner.reframe(WORM_CANDIDATE_ID);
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