// worm#189 (K3): the lava-tongue story machine — pure, clock-injected, no
// THREE/DOM. Reads the confirmed frozen LandmarkPose (stage/cycle/
// renewed_module/last_shelf) and emits per-frame visual state: summer seam
// warmth, tongue head progress, the contact steam-fan beat, the cooled
// band, and the quiet summit. Light travels downhill only; the story is
// never camera-driven and never erupts on its own — an unknown stage name
// fails safe to dormant.

/** Wire season vocabulary (parity: volcano_profile().stages). */
export const TONGUE_SEASONS = Object.freeze(["SPRING_RUNOFF", "SUMMER_PRESSURE", "AUTUMN_OVERFLOW", "WINTER_CRUST"]);
/** Story beats (renderer-facing labels). */
export const TONGUE_BEATS = Object.freeze(["dormant", "seam", "flow", "contact", "landing", "quiet"]);
/** Contact fan duration (ms) — brief and bounded; never loops, never replays. */
export const CONTACT_MS = 2600;

// 32-bit finalizer + FNV-1a string hash — deterministic per-sample jitter
// and the cooled-shelf lane pick. Same seed ⇒ same visuals (RNG parity).
function mix32(x) {
  let h = x | 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}
function hashStr(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministic lane pick for a cooled shelf (bounded: three named lanes). */
export function tongueLaneForShelf(id, seed = 0) {
  const s = typeof id === "string" ? id : "";
  return mix32(hashStr(s) ^ (seed | 0)) % 3;
}

/**
 * Create one tongue story machine over the confirmed pose stream.
 * @param {{seed?: number, reducedMotion?: () => boolean}} [opts]
 */
export function createTongueStory(opts = {}) {
  const seed = Number.isFinite(+opts.seed) ? Math.floor(+opts.seed) : 0;
  const reduced = typeof opts.reducedMotion === "function" ? opts.reducedMotion : () => false;

  let needSnap = true;
  let lastPose = null;
  let lastRev = -1;
  let cycle = 0;
  let season = null;
  let stageFrac = 0;
  let contactFired = false;
  let contactStart = 0;
  // The fan envelope only runs when the contact event actually fired in a
  // live (non-snap) transition — joining a completed autumn never replays it.
  let fanActive = false;
  /** @type {{id:string, channel:string, cycle:number, lane:number}|null} */
  let oldBand = null;

  // Eased visuals + their targets.
  let eHead = 0;
  let eSeam = 0;
  let eBand = 0;
  let tHead = 0;
  let tSeam = 0;
  let tBand = 0;
  let lastAt = 0;

  const TAU = { head: 900, seam: 1400, band: 1600, retreat: 2600 };
  const TAU_RM = 70;
  const approach = (e, t, dt, tau) => e + (t - e) * (1 - Math.exp(-dt / (reduced() ? TAU_RM : tau)));

  function snap() {
    eHead = tHead;
    eSeam = tSeam;
    eBand = tBand;
  }

  function reset() {
    needSnap = true;
    lastPose = null;
    lastRev = -1;
    cycle = 0;
    season = null;
    stageFrac = 0;
    contactFired = false;
    contactStart = 0;
    fanActive = false;
    oldBand = null;
    eHead = tHead = eSeam = tSeam = eBand = tBand = 0;
    lastAt = 0;
  }

  /** Recompute every target from the confirmed season + contact state. */
  function recomputeTargets() {
    if (season === "SPRING_RUNOFF") {
      tSeam = 0;
      tHead = 0;
      tBand = 0;
    } else if (season === "SUMMER_PRESSURE") {
      tSeam = 1;
      tHead = 0;
      tBand = 0;
    } else if (season === "AUTUMN_OVERFLOW") {
      tSeam = 1;
      // Light travels downhill only: the head never rewinds inside a cycle.
      tHead = contactFired ? 0 : Math.max(tHead, stageFrac);
      tBand = Math.max(tBand, contactFired ? 1 : stageFrac);
    } else if (season === "WINTER_CRUST") {
      // Work-gated arrival: winter necessarily follows a completed tongue.
      tSeam = 0;
      tHead = 0;
      tBand = 1;
    } else {
      tSeam = 0;
      tHead = 0;
      tBand = 0;
    }
  }

  return {
    /**
     * Register a confirmed pose. Identical references are cheap no-ops;
     * stale revisions are ignored; unknown stage names fail safe.
     * @param {any} pose frozen LandmarkPose (or null)
     * @param {number} atMs renderer clock (ms)
     */
    observe(pose, atMs = 0) {
      const t = Number.isFinite(+atMs) ? +atMs : 0;
      if (!pose || typeof pose !== "object" || !pose.stage || typeof pose.stage.name !== "string") {
        return { ignored: true };
      }
      const name = pose.stage.name;
      if (!TONGUE_SEASONS.includes(name)) {
        // Vocabulary drift: stay on the last safe state — never erupt.
        return { rejected: "stage" };
      }
      const rev = Number.isFinite(+pose.revision) ? +pose.revision : 0;
      if (rev < lastRev) return { stale: true };
      if (pose === lastPose) return { duplicate: true };

      const cyc = Number.isFinite(+pose.cycle) && +pose.cycle >= 1 ? Math.floor(+pose.cycle) : cycle || 1;
      let cycleChanged = false;
      if (cyc !== cycle) {
        cycle = cyc;
        cycleChanged = true;
        // Wrap: the previous cooled shelf becomes the older band beside the
        // new channel. Bounded choice, no hard reset, no land sprawl.
        contactFired = false;
        contactStart = 0;
        fanActive = false;
        eHead = tHead = 0;
        eBand = tBand = 0;
        const sh = pose.last_shelf;
        oldBand = sh && typeof sh.id === "string"
          ? Object.freeze({
            id: sh.id,
            channel: typeof sh.channel === "string" ? sh.channel : "",
            cycle: Number.isFinite(+sh.cycle) ? +sh.cycle : cycle,
            lane: tongueLaneForShelf(sh.id, seed),
          })
          : null;
        needSnap = true;
      }
      lastPose = pose;
      lastRev = rev;
      season = name;
      const target = Number.isFinite(+pose.stage.target) && +pose.stage.target > 0 ? +pose.stage.target : 0;
      const work = Number.isFinite(+pose.stage.work) ? Math.max(0, +pose.stage.work) : 0;
      stageFrac = target > 0 ? Math.min(1, work / target) : 0;

      let contact = false;
      // worm#293: the server rolls a completed non-final stage into the next
      // one inside the same advance call, so AUTUMN_OVERFLOW @ target never
      // appears in a snapshot. The additive last_stage_complete signal
      // exposes the same completion instant (stage name + cycle); the
      // trigger's intent — autumn reaches the shelf once per cycle — is
      // unchanged. A stale-cycle stamp (previous cycle) never re-fires.
      const lc = pose.last_stage_complete;
      const autumnRolled =
        lc != null && typeof lc === "object" &&
        lc.stage === "AUTUMN_OVERFLOW" && +lc.cycle === cycle;
      if (((season === "AUTUMN_OVERFLOW" && stageFrac >= 1) || autumnRolled) && !contactFired) {
        contactFired = true;
        contactStart = t;
        if (!needSnap && !reduced()) {
          contact = true;
          fanActive = true;
        }
      }
      recomputeTargets();
      if (needSnap) {
        snap();
        needSnap = false;
      }
      return { accepted: true, cycleChanged, contact };
    },

    /**
     * Ease the visuals one step and read the frame state.
     * @param {number} atMs renderer clock (ms)
     */
    sample(atMs = 0) {
      const t = Number.isFinite(+atMs) ? +atMs : 0;
      const dt = Math.max(0, t - lastAt);
      lastAt = t;
      eHead = approach(eHead, tHead, dt, tHead < eHead ? TAU.retreat : TAU.head);
      eSeam = approach(eSeam, tSeam, dt, TAU.seam);
      eBand = approach(eBand, tBand, dt, TAU.band);
      // Contact envelope: a bounded decay from the fire moment. Reduced
      // motion skips the fan entirely (heat snaps to 0, no fade).
      let contactF = 0;
      if (fanActive && !reduced()) {
        contactF = Math.max(0, 1 - (t - contactStart) / CONTACT_MS);
        if (contactF === 0) fanActive = false;
      }
      let beat = "dormant";
      if (season === "SUMMER_PRESSURE") beat = "seam";
      else if (season === "AUTUMN_OVERFLOW") beat = contactFired ? (contactF > 0 ? "contact" : "landing") : "flow";
      else if (season === "WINTER_CRUST") beat = "quiet";
      return {
        active: season !== null,
        season,
        cycle,
        stageFrac,
        beat,
        headF: eHead,
        seam: eSeam,
        bandF: eBand,
        contactF,
        oldBand,
        quiet: beat === "quiet" || beat === "dormant",
        reduced: reduced(),
      };
    },

    reset,
    debug: () => ({
      season,
      cycle,
      stageFrac,
      contactFired,
      snapPending: needSnap,
      oldBand,
      targets: { head: tHead, seam: tSeam, band: tBand },
      eased: { head: +eHead.toFixed(3), seam: +eSeam.toFixed(3), band: +eBand.toFixed(3) },
    }),
  };
}
