// worm#191 / K4 — VOLCANO harbor crews: local weather surfaces + confirmed crew
// outcomes. Scenery-only: the world owns progress (landmark outcomes); this only
// *shows* it — rock steam, hot sheen, ash load, storm shutter, inland lights,
// coast beacons, and the HERO safe-edge / KEEPER beacon / VILLAIN diversion lanes.
// No worm interaction, no terrain/agent rules, no season advance, no eruption
// claims (a hot front is a bounded LOCAL deposit sheen). Deterministic: no RNG,
// no own clock; rehydrate/site-change snaps to the confirmed state, never replays.

import { VOLCANO_BEACON_SOCKETS } from "./volcano-seasons.js";

// --- lane durations (ms) ----------------------------------------------------
export const SAFE_EDGE_MS = 2800; // HERO walks the safe-edge line onto cooled rock
export const DIVERT_MS = 2600; // the skiff runs the diversion out to the old pier
export const CORRECT_MS = 2600; // a newer confirmed outcome walks it back to the new coast
export const BEACON_SETTLE_MS = 900; // one restored coast beacon settles lit

// --- local weather vocabulary -----------------------------------------------
// One explicit row per WEATHER_REGISTRY front. wet/hot/ash/storm/warn are 0/1
// *targets*, never fuzzy:
//   wet   -> rockSteam   (moisture briefly steams along hot rock)
//   hot   -> hotCover    (a bounded LOCAL deposit sheen; never an eruption claim)
//   ash   -> ashLoad     (ash/snow loads steps + awnings, recedes on clear)
//   storm -> shutter + lightsInland (shut the lookout, move working lights inland)
//   warn  -> beaconWarn  (light the warning beacons)
// An unknown front has no row and eases every surface to 0 — never fabricated.
export const HARBOR_WEATHER_RESPONSES = Object.freeze({
  CLEAR: Object.freeze({ wet: 0, hot: 0, ash: 0, storm: 0, warn: 0, note: "clear — local surfaces recover; the lookout stays open and the beacons dark" }),
  RAIN: Object.freeze({ wet: 1, hot: 0, ash: 0, storm: 0, warn: 0, note: "rain briefly steams along the hot rock; it loads no ash and does not shut the lookout" }),
  STORM: Object.freeze({ wet: 1, hot: 0, ash: 0, storm: 1, warn: 1, note: "storm-class: the lookout shuts, the working lights move inland and the warning beacons light" }),
  HURRICANE: Object.freeze({ wet: 1, hot: 0, ash: 0, storm: 1, warn: 1, note: "a hurricane is storm-class — the same shelter response as STORM, documented not invented" }),
  FOG: Object.freeze({ wet: 0, hot: 0, ash: 0, storm: 0, warn: 0, note: "dry fog is atmospheric only; it changes no harbor surface" }),
  WETFOG: Object.freeze({ wet: 1, hot: 0, ash: 0, storm: 0, warn: 0, note: "wet fog carries moisture; it briefly steams along the hot rock like rain" }),
  EERIE: Object.freeze({ wet: 0, hot: 0, ash: 0, storm: 0, warn: 0, note: "an eerie calm; the harbor surfaces are untouched" }),
  SNOW: Object.freeze({ wet: 0, hot: 0, ash: 1, storm: 0, warn: 0, note: "snow loads the steps and awnings like ash — a pale cover that recedes once it warms and clears" }),
  SNOWSTORM: Object.freeze({ wet: 0, hot: 0, ash: 1, storm: 0, warn: 1, note: "a snowstorm loads the cover and lights the warning beacons; it is not wind storm-class, so the lookout does not shutter" }),
  LAVARAIN: Object.freeze({ wet: 0, hot: 1, ash: 0, storm: 0, warn: 0, note: "lava rain sheens a bounded hot cover — a LOCAL deposit, never a claim of a server eruption or season change" }),
  EMBERFALL: Object.freeze({ wet: 0, hot: 1, ash: 0, storm: 0, warn: 0, note: "emberfall sheens a local hot cover; no server event is implied or observed" }),
  PETALS: Object.freeze({ wet: 0, hot: 0, ash: 0, storm: 0, warn: 0, note: "a petal fall is benign; it changes no harbor surface" }),
  FIREFLIES: Object.freeze({ wet: 0, hot: 0, ash: 0, storm: 0, warn: 0, note: "fireflies are benign harbor-night light; no surface response" }),
  AURORA: Object.freeze({ wet: 0, hot: 0, ash: 0, storm: 0, warn: 0, note: "an aurora is benign sky light; it changes no harbor surface" }),
  NIGHT: Object.freeze({ wet: 0, hot: 0, ash: 0, storm: 0, warn: 0, note: "night is benign darkness; the harbor surfaces are untouched and the lookout stays open" }),
  METEORS: Object.freeze({ wet: 0, hot: 1, ash: 0, storm: 0, warn: 0, note: "meteor streaks sheen a brief LOCAL hot cover; this is never an eruption claim" }),
  ASHFALL: Object.freeze({ wet: 0, hot: 0, ash: 1, storm: 0, warn: 1, note: "ashfall loads the steps and awnings and lights the warning beacons; it recedes on clear without undoing the crust" }),
});

// --- frozen scenic geometry (verified against the merged K1/K3 geography) ----
// The safe edge is the HERO-marked walking line on the *cooled* shelf strip:
// every point sits on the shelf top (y = 0.2), strictly progresses south-to-
// sea, and clears the incandescent SHORE_RUN channel (>=1.4), the live tongue
// centerline (>=1.2), the delta apron bed (>=1.2) and the quiet inlet water
// (>= GAP.r + 1.5). People never walk the glowing channel.
export const HARBOR_SAFE_EDGE = Object.freeze({
  points: Object.freeze([
    Object.freeze({ x: -16.5, y: 0.2, z: -12.8 }),
    Object.freeze({ x: -16.4, y: 0.2, z: -12.2 }),
    Object.freeze({ x: -16.3, y: 0.2, z: -11.6 }),
    Object.freeze({ x: -16.2, y: 0.2, z: -11.0 }),
    Object.freeze({ x: -16.1, y: 0.2, z: -10.5 }),
  ]),
});

// The delivery skiff never leaves the quiet inlet (GAP). Both berths are water
// inside the inlet circle; the straight interpolation between them stays inside
// it (the circle is convex), so the skiff never sails through the new shelf.
export const HARBOR_DELIVERY_BERTHS = Object.freeze({
  newCoast: Object.freeze({ x: -16.3, z: -14.5 }),
  oldPier: Object.freeze({ x: -16.35, z: -17.85 }),
});

// The old pier landing attaches to the fossil shoreline's east edge (x = -17.4)
// and reaches east into the inlet water.
export const HARBOR_OLD_PIER = Object.freeze({
  root: Object.freeze({ x: -17.4, z: -17.5 }),
  head: Object.freeze({ x: -16.5, z: -17.7 }),
});

// The coast beacon line the KEEPER restores — derived from the merged socket
// table so the count can never drift from the scenery.
const COAST_SOCKETS = Object.freeze(VOLCANO_BEACON_SOCKETS.filter((s) => s.line === "coast"));

// --- easing helpers ----------------------------------------------------------
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
// Exponential approach with an explicit deadband snap so a settled surface
// lands on *exact* 0/1 (the recovery assertions compare against 0).
function easeExp(v, target, dtS, tauRise, tauFall) {
  if (dtS <= 0) return v;
  const tau = target > v ? tauRise : tauFall;
  let nv = v + (target - v) * (1 - Math.exp(-dtS / tau));
  if (Math.abs(nv - target) < 0.002) nv = target;
  return clamp01(nv);
}
// Linear approach for the ash/snow load: bags fill at a steady rate and slide
// off at another, so "ash recedes gradually" reads as a slope, not a curve.
function easeLin(v, target, dtS, riseRate, fallRate) {
  if (dtS <= 0) return v;
  const rate = target > v ? riseRate : fallRate;
  const step = rate * dtS;
  let nv = target > v ? Math.min(target, v + step) : Math.max(target, v - step);
  if (Math.abs(nv - target) < 0.002) nv = target;
  return clamp01(nv);
}

const EASE = {
  rockSteam: { rise: 0.3, fall: 1.1 },
  hotCover: { rise: 0.55, fall: 1.4 },
  shutter: { rise: 0.45, fall: 0.9 },
  lightsInland: { rise: 0.45, fall: 0.9 },
  beaconWarn: { rise: 0.35, fall: 0.7 },
};
const ASH_RISE = 0.42;
const ASH_FALL = 0.62;

const str = (v) => (typeof v === "string" ? v : "");
const num = (v) => (Number.isFinite(v) ? v : 0);

// --- the machine -------------------------------------------------------------
export function createVolcanoHarbor({ seed = 0, reducedMotion = () => false } = {}) {
  const coastCount = COAST_SOCKETS.length;
  const isReduced = () => (typeof reducedMotion === "function" ? !!reducedMotion() : !!reducedMotion);

  const state = {
    siteId: null,
    season: "",
    seen: new Set(),
    watermark: 0,
    safeEdge: { active: false, anchorTs: -1, outcomeId: null, residentName: "" },
    beacons: { count: 0, anchorTs: -1, lastOutcomeId: null },
    delivery: { phase: "idle", anchorTs: -1, outcomeId: null, residentName: "" },
    surfaces: { rockSteam: 0, hotCover: 0, ashLoad: 0, shutter: 0, lightsInland: 0, beaconWarn: 0 },
    front: "",
    lastWeatherTs: null,
  };

  function resetLanes() {
    state.safeEdge = { active: false, anchorTs: -1, outcomeId: null, residentName: "" };
    state.beacons = { count: 0, anchorTs: -1, lastOutcomeId: null };
    state.delivery = { phase: "idle", anchorTs: -1, outcomeId: null, residentName: "" };
  }

  // One confirmed outcome. Lanes are independent: a HERO COMPLETED_REPAIR both
  // marks the safe edge AND corrects an active diversion, so these are not an
  // else-if chain. `silent` (rehydrate) snaps; a live pass anchors for easing.
  function dispatch(o, ts, silent) {
    if (!o || typeof o !== "object") return;
    const id = str(o.id);
    if (!id) return;
    if (state.seen.has(id)) return; // already fired — a poll never double-counts
    const revision = num(o.revision);
    if (revision <= state.watermark) return; // stale / out-of-order — never regresses
    state.seen.add(id);
    state.watermark = Math.max(state.watermark, revision);
    const action = str(o.action);
    const archetype = str(o.archetype);
    const anchorTs = silent ? -1 : ts;

    if (action === "COMPLETED_REPAIR" && archetype === "HERO") {
      state.safeEdge = { active: true, anchorTs, outcomeId: id, residentName: str(o.resident_name) };
    }
    if (action === "COMPLETED_REPAIR" && archetype === "KEEPER") {
      state.beacons = {
        count: Math.min(coastCount, state.beacons.count + 1),
        anchorTs,
        lastOutcomeId: id,
      };
    }
    if (action === "DIVERTED_SHIPMENT") {
      state.delivery = { phase: "misrouted", anchorTs, outcomeId: id, residentName: str(o.resident_name) };
    } else if (state.delivery.phase === "misrouted" || state.delivery.phase === "correcting") {
      // Any newer, non-divert confirmed outcome corrects an active diversion.
      state.delivery = { phase: "correcting", anchorTs, outcomeId: id, residentName: str(o.resident_name) };
    }
  }

  function observePose(pose, ts) {
    if (!pose || typeof ts !== "number") return;
    const siteId = typeof pose.site_id === "string" ? pose.site_id : null;
    const season = pose.stage && typeof pose.stage.name === "string" ? pose.stage.name : "";
    const ring = Array.isArray(pose.recent_outcomes) ? pose.recent_outcomes : [];
    const reSnapshot = state.siteId === null || siteId !== state.siteId;
    if (reSnapshot) {
      // First contact with a site, or another world entirely: drop the seen
      // set + watermark, reset the lanes, and let the next weather observe snap
      // so no prior world's state leaks and nothing replays mid-animation.
      state.seen.clear();
      state.watermark = 0;
      resetLanes();
      state.lastWeatherTs = null;
    }
    state.siteId = siteId;
    state.season = season; // read-only: local weather never advances this
    const silent = reSnapshot;
    for (let i = 0; i < ring.length; i++) dispatch(ring[i], ts, silent);
  }

  function observeLocalWeather(id, ts) {
    if (typeof ts !== "number") return;
    state.front = str(id);
    const resp = HARBOR_WEATHER_RESPONSES[id]; // undefined for an unknown front
    const target = resp
      ? {
          rockSteam: resp.wet ? 1 : 0,
          hotCover: resp.hot ? 1 : 0,
          ashLoad: resp.ash ? 1 : 0,
          shutter: resp.storm ? 1 : 0,
          lightsInland: resp.storm ? 1 : 0,
          beaconWarn: resp.warn ? 1 : 0,
        }
      : { rockSteam: 0, hotCover: 0, ashLoad: 0, shutter: 0, lightsInland: 0, beaconWarn: 0 };
    const snap = state.lastWeatherTs === null || isReduced();
    const dtS = state.lastWeatherTs === null ? 0 : Math.max(0, ts - state.lastWeatherTs) / 1000;
    const s = state.surfaces;
    if (snap) {
      s.rockSteam = target.rockSteam;
      s.hotCover = target.hotCover;
      s.ashLoad = target.ashLoad;
      s.shutter = target.shutter;
      s.lightsInland = target.lightsInland;
      s.beaconWarn = target.beaconWarn;
    } else {
      s.rockSteam = easeExp(s.rockSteam, target.rockSteam, dtS, EASE.rockSteam.rise, EASE.rockSteam.fall);
      s.hotCover = easeExp(s.hotCover, target.hotCover, dtS, EASE.hotCover.rise, EASE.hotCover.fall);
      s.ashLoad = easeLin(s.ashLoad, target.ashLoad, dtS, ASH_RISE, ASH_FALL);
      s.shutter = easeExp(s.shutter, target.shutter, dtS, EASE.shutter.rise, EASE.shutter.fall);
      s.lightsInland = easeExp(s.lightsInland, target.lightsInland, dtS, EASE.lightsInland.rise, EASE.lightsInland.fall);
      s.beaconWarn = easeExp(s.beaconWarn, target.beaconWarn, dtS, EASE.beaconWarn.rise, EASE.beaconWarn.fall);
    }
    state.lastWeatherTs = ts;
  }

  function sample(ts) {
    const t = num(ts);
    const rm = isReduced();
    const s = state.surfaces;

    let seProgress = 0;
    if (state.safeEdge.active) {
      seProgress = state.safeEdge.anchorTs < 0 || rm ? 1 : clamp01((t - state.safeEdge.anchorTs) / SAFE_EDGE_MS);
    }

    const beaconSettle =
      state.beacons.count > 0 && state.beacons.anchorTs >= 0 && !rm
        ? clamp01((t - state.beacons.anchorTs) / BEACON_SETTLE_MS)
        : 1;
    const lit = [];
    for (let i = 0; i < coastCount; i++) lit.push(i < state.beacons.count);

    let phase = state.delivery.phase;
    let dProgress = 0;
    if (phase === "misrouted") {
      dProgress = state.delivery.anchorTs < 0 || rm ? 1 : clamp01((t - state.delivery.anchorTs) / DIVERT_MS);
    } else if (phase === "correcting") {
      dProgress = state.delivery.anchorTs < 0 || rm ? 1 : clamp01((t - state.delivery.anchorTs) / CORRECT_MS);
      if (dProgress >= 1) phase = "delivered";
    }

    return {
      season: state.season,
      siteId: state.siteId,
      front: state.front,
      surfaces: {
        rockSteam: s.rockSteam,
        hotCover: s.hotCover,
        ashLoad: s.ashLoad,
        shutter: s.shutter,
        lightsInland: s.lightsInland,
        beaconWarn: s.beaconWarn,
      },
      safeEdge: {
        active: state.safeEdge.active,
        progress: seProgress,
        complete: seProgress >= 1,
        outcomeId: state.safeEdge.outcomeId,
        residentName: state.safeEdge.residentName,
      },
      beacons: {
        count: state.beacons.count,
        lit,
        settle: beaconSettle,
        lastOutcomeId: state.beacons.lastOutcomeId,
      },
      delivery: {
        state: phase,
        progress: dProgress,
        outcomeId: state.delivery.outcomeId,
        residentName: state.delivery.residentName,
      },
      reducedMotion: rm,
    };
  }

  function reset() {
    state.siteId = null;
    state.season = "";
    state.seen.clear();
    state.watermark = 0;
    resetLanes();
    const s = state.surfaces;
    s.rockSteam = s.hotCover = s.ashLoad = s.shutter = s.lightsInland = s.beaconWarn = 0;
    state.front = "";
    state.lastWeatherTs = null;
  }

  function debug() {
    return {
      seed,
      siteId: state.siteId,
      season: state.season,
      front: state.front,
      watermark: state.watermark,
      seen: state.seen.size,
      lastWeatherTs: state.lastWeatherTs,
      surfaces: { ...state.surfaces },
      safeEdge: { active: state.safeEdge.active, outcomeId: state.safeEdge.outcomeId },
      beacons: { count: state.beacons.count },
      delivery: { state: state.delivery.phase, outcomeId: state.delivery.outcomeId },
      coastSockets: coastCount,
      // Provenance: the hot cover and beacon warning are LOCAL surface responses
      // only. This machine never claims a server eruption, a season change, or
      // any unobserved event — it only renders confirmed landmark outcomes.
      note: "hotCover and beaconWarn are local surface responses; hotCover is a bounded local deposit sheen and never claims a server eruption, season change, or unobserved event.",
    };
  }

  return { observePose, observeLocalWeather, sample, reset, debug };
}