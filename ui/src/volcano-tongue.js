// worm#189 (K3) — the lava-tongue story: a pure, clock-injected state machine
// over the CONFIRMED VOLCANO landmark pose (K2's snapshot). The server owns
// the land; this module only decides what the renderer may show about it:
//
//   spring  — the runoff stills speak for themselves (pose art + rig vents);
//   summer  — the dark head seam opens to warm pressure (head region only);
//   autumn  — ONE tongue follows the connected channel downhill, driven by
//             confirmed stage work; at contact a short steam fan passes
//             attention over the water, then the summit goes quiet;
//   winter  — the cooled edges darken into the faceted landing; the previous
//             cycle's shelf (last_shelf) rests beside the new one.
//
// Invariants (the issue's contract):
//   - installation is driven by the confirmed season/work — never by a camera;
//   - motion stays on the sampled path (tonguePathPoint in volcano-seasons);
//   - a reload reconstructs the current shelf on first observation (snap),
//     and a missed moment is never replayed as an arrival;
//   - skipped revisions replace, regressed revisions are ignored;
//   - vocabulary drift fails safe to the last good state (never fabricates);
//   - reduced motion degrades to static confirmed poses.
import { resolveVolcanoSeason } from "./volcano-seasons.js";

// parity: volcano_profile().renewal_modules in src/landmark.rs — the small
// deterministic channel set; the active tongue of the cycle. K1 ships one
// connected channel, so the module names a presentational lateral shift
// within its bed: consecutive cycles read as renewed ribbons, and the older
// cooled shelf (last_shelf) stays visible beside the new one.
export const VOLCANO_RENEWAL_MODULES = Object.freeze(["TONGUE_EAST", "TONGUE_SOUTH", "TONGUE_WEST"]);
export const TONGUE_MODULE_OFFSET = Object.freeze({
  TONGUE_EAST: 0.3,
  TONGUE_SOUTH: 0,
  TONGUE_WEST: -0.3,
});

const AUTUMN = "AUTUMN_OVERFLOW";
const SUMMER = "SUMMER_PRESSURE";
const WINTER = "WINTER_CRUST";
const TAU_HEAD_MS = 900; // the head eases toward confirmed work
const TAU_SEAM_MS = 1600; // summer pressure builds slowly
const STEAM_RISE_MS = 2000; // the contact fan is short…
const STEAM_HOLD_MS = 2500;
const STEAM_FALL_MS = 2500;
const STEAM_TOTAL_MS = STEAM_RISE_MS + STEAM_HOLD_MS + STEAM_FALL_MS;
const HEAT_FADE_MS = 3000; // the ember fades into the crust after contact…
const HEAT_DARK_MS = 13000; // …then the landing reads fully dark.

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
function approach(cur, target, dtMs, tau) {
  if (tau <= 0) return target;
  return cur + (target - cur) * (1 - Math.exp(-dtMs / tau));
}
function moduleOffset(name) {
  return typeof name === "string" && Object.hasOwn(TONGUE_MODULE_OFFSET, name) ? TONGUE_MODULE_OFFSET[name] : 0;
}

/**
 * @param {{reducedMotion?: () => boolean}} [opts]
 */
export function createVolcanoTongue(opts = {}) {
  const reduced = typeof opts.reducedMotion === "function" ? opts.reducedMotion : () => false;
  // Confirmed facts (monotone within the run; the wire pose is authoritative).
  let siteId = "",
    cycle = 0,
    stageIndex = -1,
    revision = -1,
    pieces = -1;
  let season = null,
    phase = "";
  let renewedModule = "",
    lastShelfChannel = "";
  let tHeadF = 0; // sticky target head fraction (this cycle)
  let tSeam = 0; // summer seam target (this stage)
  let landed = false; // contact observed this cycle
  let contactAtMs = null; // ms of the live contact; -1 = snapped (never replay)
  let lastPose = null;
  let lastSampleMs = 0;
  let needSnap = true;
  let eHeadF = 0,
    eSeam = 0;
  // Persistent sample object — sample() never allocates per frame.
  const S = {
    active: false,
    siteId: "",
    cycle: 0,
    phase: "",
    season: null,
    stageFrac: 0,
    renewedModule: "",
    lastShelfChannel: "",
    tongue: { mode: "off", headF: 0, targetF: 0, offset: 0, heat: 0 },
    seam: { pressure: 0 },
    landing: { f: 0 },
    oldBand: { channel: "", offset: 0 },
    steam: { f: 0 },
    reduced: false,
  };

  function clearAll() {
    siteId = "";
    cycle = 0;
    stageIndex = -1;
    revision = -1;
    pieces = -1;
    season = null;
    phase = "";
    renewedModule = "";
    lastShelfChannel = "";
    tHeadF = 0;
    tSeam = 0;
    landed = false;
    contactAtMs = null;
    lastPose = null;
    needSnap = true;
    eHeadF = 0;
    eSeam = 0;
    lastSampleMs = 0;
    S.active = false;
    S.siteId = "";
    S.cycle = 0;
    S.phase = "";
    S.season = null;
    S.stageFrac = 0;
    S.renewedModule = "";
    S.lastShelfChannel = "";
    S.tongue.mode = "off";
    S.tongue.headF = 0;
    S.tongue.targetF = 0;
    S.tongue.offset = 0;
    S.tongue.heat = 0;
    S.seam.pressure = 0;
    S.landing.f = 0;
    S.oldBand.channel = "";
    S.oldBand.offset = 0;
    S.steam.f = 0;
  }

  /**
   * Fold a confirmed pose (or null) into the story. Fail-safe: unknown
   * vocabulary and regressed revisions keep the last good state.
   * @param {any} pose @param {number} atMs
   */
  function observe(pose, atMs) {
    const events = {};
    if (!pose || typeof pose !== "object" || Array.isArray(pose)) {
      events.ignored = true;
      return events;
    }
    if (pose.profile !== "VOLCANO") {
      events.ignored = true;
      return events;
    }
    const st = pose.stage;
    const named = st && typeof st === "object" ? resolveVolcanoSeason(st.name) : null;
    if (!named) {
      events.rejected = true; // vocabulary drift: keep the last safe state
      return events;
    }
    const cyc = pose.cycle;
    if (
      !Number.isFinite(cyc) ||
      cyc < 1 ||
      !Number.isFinite(st.index) ||
      !Number.isFinite(st.work) ||
      !Number.isFinite(st.target) ||
      st.target <= 0 ||
      st.work > st.target
    ) {
      events.rejected = true;
      return events;
    }
    const site = typeof pose.site_id === "string" ? pose.site_id : "";
    if (site !== siteId) {
      // A different island story — full reset, then the new pose snaps in.
      clearAll();
      siteId = site;
      S.siteId = site;
      events.siteChanged = true;
    }
    // Monotonicity: (cycle, stage, revision) and pieces never regress.
    if (
      cyc < cycle ||
      (cyc === cycle &&
        (st.index < stageIndex || (st.index === stageIndex && (pose.revision < revision || (pose.pieces ?? 0) < pieces))))
    ) {
      events.stale = true;
      return events;
    }
    if (pose === lastPose) {
      events.duplicate = true;
      return events;
    }
    lastPose = pose;
    const hadCycle = cycle > 0;
    if (hadCycle && cyc !== cycle) {
      // The fresh cycle restarts the tongue; last_shelf now carries the older one.
      tHeadF = 0;
      eHeadF = 0;
      landed = false;
      contactAtMs = null;
      events.cycleChanged = true;
    }
    cycle = cyc;
    stageIndex = st.index;
    revision = pose.revision;
    pieces = pose.pieces ?? 0;
    const seasonChanged = named !== season;
    season = named;
    phase = typeof pose.phase === "string" ? pose.phase : "";
    renewedModule = VOLCANO_RENEWAL_MODULES.includes(pose.renewed_module) ? pose.renewed_module : "";
    const shelf = pose.last_shelf;
    lastShelfChannel =
      shelf && typeof shelf === "object" && VOLCANO_RENEWAL_MODULES.includes(shelf.channel) ? shelf.channel : "";
    const stageFrac = clamp01(st.work / st.target);
    tSeam = named === SUMMER ? stageFrac : 0;
    // Sticky within the cycle: the tongue never un-builds (repair dips).
    if (named === AUTUMN && stageFrac > tHeadF) tHeadF = stageFrac;
    if (named === AUTUMN && stageFrac >= 1 && !landed) {
      landed = true;
      if (needSnap) contactAtMs = -1;
      // A reload never replays the moment; a live crossing is an event.
      else {
        contactAtMs = atMs;
        events.contact = true;
      }
    }
    // Winter inference (the server is work-gated: a stage only advances at
    // target work). WINTER_CRUST is the cycle's last stage, so this cycle's
    // autumn overflow necessarily completed — a fresh winter observation
    // (reload) reconstructs the cooled landing without having watched the
    // flow. The moment is never replayed.
    if (named === WINTER && !landed) {
      landed = true;
      if (tHeadF < 1) tHeadF = 1;
      contactAtMs = -1;
    }
    S.active = true;
    S.cycle = cyc;
    S.phase = phase;
    S.stageFrac = stageFrac;
    S.renewedModule = renewedModule;
    S.lastShelfChannel = lastShelfChannel;
    S.tongue.targetF = tHeadF;
    S.tongue.offset = moduleOffset(renewedModule);
    S.oldBand.channel = lastShelfChannel;
    S.oldBand.offset = moduleOffset(lastShelfChannel);
    if (seasonChanged) {
      S.season = named;
      events.seasonChanged = true;
    }
    if (needSnap) {
      // First observation on this site: reconstruct immediately.
      eHeadF = tHeadF;
      eSeam = tSeam;
      needSnap = false;
      events.snapped = true;
    }
    return events;
  }

  /**
   * The persistent per-frame sample (same object every call — no allocation).
   * @param {number} atMs
   */
  function sample(atMs) {
    const dtMs = Math.min(Math.max(atMs - lastSampleMs, 0), 1000);
    lastSampleMs = atMs;
    const rm = reduced();
    S.reduced = rm;
    if (!S.active) {
      S.tongue.mode = "off";
      S.tongue.headF = 0;
      S.tongue.heat = 0;
      S.seam.pressure = 0;
      S.landing.f = 0;
      S.steam.f = 0;
      return S;
    }
    eHeadF = rm ? tHeadF : approach(eHeadF, tHeadF, dtMs, TAU_HEAD_MS);
    eSeam = rm ? tSeam : approach(eSeam, tSeam, dtMs, TAU_SEAM_MS);
    S.seam.pressure = eSeam;
    S.tongue.headF = eHeadF;
    // Mode + heat + the contact fan, from the confirmed state and the beat.
    let mode = "off",
      heat = 0,
      steamF = 0;
    if (season === AUTUMN) {
      if (!landed) mode = "rising";
      else if (contactAtMs !== null && contactAtMs >= 0) {
        const el = atMs - contactAtMs;
        if (el < STEAM_TOTAL_MS && !rm) {
          mode = "contact";
          steamF =
            el < STEAM_RISE_MS
              ? el / STEAM_RISE_MS
              : el < STEAM_RISE_MS + STEAM_HOLD_MS
                ? 1
                : 1 - (el - STEAM_RISE_MS - STEAM_HOLD_MS) / STEAM_FALL_MS;
        } else mode = "cooled";
        // Reduced motion: the ember goes straight to dark — no fade animation.
        heat = rm ? 0 : el < HEAT_FADE_MS ? 1 - 0.88 * (el / HEAT_FADE_MS) : el < HEAT_DARK_MS ? 0.12 : 0;
      } else mode = "cooled"; // snapped contact — never replayed
    } else if (landed) mode = "cooled"; // winter keeps the landing within the cycle
    S.tongue.mode = mode;
    S.tongue.heat = mode === "rising" ? 1 : heat;
    S.steam.f = steamF;
    S.landing.f = landed ? eHeadF : 0;
    return S;
  }

  function reset() {
    clearAll();
  }

  function debug() {
    return {
      active: S.active,
      siteId: S.siteId,
      cycle: S.cycle,
      phase: S.phase,
      season: S.season,
      mode: S.tongue.mode,
      headF: S.tongue.headF,
      targetF: S.tongue.targetF,
      landed,
      steam: S.steam.f,
      heat: S.tongue.heat,
      landing: S.landing.f,
      oldBand: S.oldBand.channel,
      renewedModule: S.renewedModule,
      reduced: S.reduced,
    };
  }

  return { observe, sample, reset, debug };
}