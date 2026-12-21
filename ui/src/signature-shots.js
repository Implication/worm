// worm#124 (A5): signature shots for the authored worlds — CYBER, GARDEN,

import { CITY } from "./decor/cyber.js";

/**
 * Record validity horizon (seconds) in the sandbox: the stream window rebuilds
 * on ≥3-cell focus movement and trains/boats keep moving, so records re-collect
 * often. @type {number}
 */
export const SIG_TTL_SANDBOX = 6;
/**
 * Record validity horizon (seconds) in the arena: the authored diorama is
 * always loaded; a conservative revalidation bound. @type {number}
 */
export const SIG_TTL_ARENA = 30;

// ---- composition constants (verified against the authored layouts) ---------

// CYBER — train crossing with skyline depth. Arena: CITY.trackA (x-run,
const CYBER_LEAD = 4;
const CYBER_AZ = -3 * Math.PI / 4;
const CYBER_EL = 0.5;           // ~28.6°: clears mid-field towers, skyline behind
const CYBER_DIST = 30;          // past the near avenue ring, crossing + chords in frame
const CYBER_RADIUS = 6;         // covers the crossing plus both approach chords
const CYBER_TRAIN_Y = 3.4;      // sandbox streamed deck height (ground ≈ 0)

// GARDEN — pond drift toward a lantern or torii. The composed target sits at
const GARDEN_LEAD = 0.55;
const GARDEN_EL = 0.4;
const GARDEN_DIST_FACTOR = 1.6;
const GARDEN_DIST_MIN = 16;
const GARDEN_DIST_MAX = 34;
const GARDEN_Y_LIFT = 1.2;      // drift altitude above the water surface

// VOLCANO — harbor reveal toward the caldera. The harbor (pier) is the framed
const VOLCANO_EL = 0.45;
const VOLCANO_DIST_FACTOR = 0.7;
const VOLCANO_DIST_MIN = 28;
const VOLCANO_DIST_MAX = 48;
const VOLCANO_Y_LIFT = 1.2;
const VOLCANO_MIN_SPAN = 8;     // a reveal axis needs real separation

// CHRISTMAS — timber-station reveal toward the glowing great fir. The station
// is the framed subject; the camera sits beyond it, away from the fir, so the
// glowing great fir rises behind the station in one line of sight.
const CHRISTMAS_LEAD = 0.62;      // target sits 62% of the way from fir toward station
const CHRISTMAS_EL = 0.42;
const CHRISTMAS_DIST_FACTOR = 0.8;
const CHRISTMAS_DIST_MIN = 22;
const CHRISTMAS_DIST_MAX = 42;
const CHRISTMAS_Y_LIFT = 1.4;
const CHRISTMAS_MIN_SPAN = 8;     // a reveal axis needs real separation

// ARCTIC — lift-station reveal toward the ridge Observatory Dome. The station
// anchors the foreground; the camera sits station-side looking up the ascent.
const ARCTIC_LEAD = 0.58;
const ARCTIC_EL = 0.42;
const ARCTIC_DIST_FACTOR = 0.8;
const ARCTIC_DIST_MIN = 20;
const ARCTIC_DIST_MAX = 40;
const ARCTIC_Y_LIFT = 1.8;
const ARCTIC_MIN_SPAN = 8;

// DUSK — gate-side reveal through the archway toward the chapel belltower.
const DUSK_LEAD = 0.58;
const DUSK_EL = 0.42;
const DUSK_DIST_FACTOR = 0.8;
const DUSK_DIST_MIN = 20;
const DUSK_DIST_MAX = 40;
const DUSK_Y_LIFT = 1.4;
// Reject degenerate gate/chapel pairs while retaining the authored reveal scale.
const DUSK_MIN_SPAN = 6;

const SIG_EMPTY = Object.freeze([]);

/**
 * @typedef {{ az?: number, el?: number, dist?: number }} SignatureFrame
 * @typedef {{ x: number, z: number, y?: number, gy?: number, sx?: number, kind?: string, gen?: number }} SigAnchor
 * @typedef {{ n: number, length: number, [index: number]: SigAnchor }} SigPool
 * @typedef {{ torii?: SigPool, lanterns?: SigPool, waters?: SigPool }} SigGardenPools
 * @typedef {{ vents?: SigPool, paths?: SigPool }} SigVolcanoPools
 * @typedef {{ station?: SigPool, firs?: SigPool }} SigChristmasPools
 * @typedef {{ station?: SigPool, dome?: SigPool, cableLower?: SigPool, observatory?: SigPool }} SigArcticPools
 * @typedef {{ gen?: number, gate?: SigPool, chapel?: SigPool }} SigDuskPools
 * @typedef {{ live?: boolean, avenueStep?: number }} SigCyber
 * @typedef {{ ox: number, oy: number, half: number }} SigWindow
 * @typedef {{
 *   theme?: string,
 *   sandbox?: boolean,
 *   now?: number,
 *   generation?: number,
 *   subject?: { x: number, y: number, z: number } | null,
 *   focus?: { x: number, z: number } | null,
 *   cx?: number,
 *   cz?: number,
 *   window?: SigWindow | null,
 *   cyber?: SigCyber | null,
 *   garden?: SigGardenPools | null,
 *   volcano?: SigVolcanoPools | null,
 *   christmas?: SigChristmasPools | null,
 *   arctic?: SigArcticPools | null,
 *   dusk?: SigDuskPools | null,
 * }} SignatureInput
 * @typedef {{
 *   id: string, generation: number, theme: string, kind: string,
 *   x: number, y: number, z: number, radius: number, expiresAt: number,
 *   frame: SignatureFrame,
 * }} SignatureCandidate
 */

function finiteNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function clampNum(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/** Stable coordinate suffix for ids (one decimal; anchors are authored values). */
function fmtCoord(v) {
  return String(Math.round(v * 10) / 10);
}

function makeRecord(spec) {
  return Object.freeze({
    id: spec.id,
    generation: spec.generation,
    theme: spec.theme,
    kind: spec.kind,
    x: spec.x,
    y: spec.y,
    z: spec.z,
    radius: spec.radius,
    expiresAt: spec.expiresAt,
    frame: Object.freeze({ ...spec.frame }),
  });
}

/**
 * Bounded nearest scan over a pool's live records (first-wins ties, so the
 * pick is a deterministic function of pool contents). Never traverses the
 * scene graph — the pool is the authored anchor set.
 * @param {SigPool | null | undefined} pool
 * @param {number} fx @param {number} fz
 * @param {((r: SigAnchor) => boolean) | null} accept
 * @returns {SigAnchor | null}
 */
function nearestIn(pool, fx, fz, accept) {
  if (!pool || !finiteNum(pool.n) || pool.n <= 0) return null;
  const n = Math.min(pool.n, finiteNum(pool.length) ? pool.length : pool.n);
  let best = null;
  let bestD = Infinity;
  for (let i = 0; i < n; i++) {
    const r = pool[i];
    if (!r || !finiteNum(r.x) || !finiteNum(r.z)) continue;
    if (accept && !accept(r)) continue;
    const dx = r.x - fx;
    const dz = r.z - fz;
    const d = dx * dx + dz * dz;
    if (d < bestD) {
      bestD = d;
      best = r;
    }
  }
  return best;
}

/**
 * The dominant crater vent: largest sx (the main caldera — the arena's summit
 * crater outweighs the flank vent), nearest-focus tie-break. The volcano rig
 * steams the same records; this selects the framing one.
 * @param {SigPool | null | undefined} pool
 * @param {number} fx @param {number} fz
 * @returns {SigAnchor | null}
 */
function mainCrater(pool, fx, fz) {
  if (!pool || !finiteNum(pool.n) || pool.n <= 0) return null;
  const n = Math.min(pool.n, finiteNum(pool.length) ? pool.length : pool.n);
  let best = null;
  let bestSx = -Infinity;
  let bestD = Infinity;
  for (let i = 0; i < n; i++) {
    const r = pool[i];
    if (!r || r.kind !== "crater" || !finiteNum(r.x) || !finiteNum(r.z)) continue;
    const dx = r.x - fx;
    const dz = r.z - fz;
    const d = dx * dx + dz * dz;
    const sx = finiteNum(r.sx) ? r.sx : 0;
    if (sx > bestSx || (sx === bestSx && d < bestD)) {
      bestSx = sx;
      bestD = d;
      best = r;
    }
  }
  return best;
}

/**
 * Sandbox loaded-window gate: an anchor outside the streamed window is not
 * loaded, therefore not visible — the occlusion/staleness suppression. The
 * arena diorama is always loaded, so the gate passes everything there.
 * @param {SignatureInput} input
 * @param {SigAnchor} r
 */
function loadedInWindow(input, r) {
  if (input.sandbox !== true) return true;
  const win = input.window;
  if (!win || !finiteNum(win.ox) || !finiteNum(win.oy) || !finiteNum(win.half)) return false;
  const cx = finiteNum(input.cx) ? input.cx : 0;
  const cz = finiteNum(input.cz) ? input.cz : 0;
  return Math.abs(r.x + cx - win.ox) <= win.half && Math.abs(r.z + cz - win.oy) <= win.half;
}

/**
 * Nearest avenue line index k ≡ mod (mod 3) to a world coordinate — the same
 * grid updateSandTrains glides its monorails on. Deterministic tie-break:
 * smallest distance, then smallest k.
 * @returns {number | null}
 */
function nearestLineIndex(worldCoord, av, mod) {
  if (!finiteNum(worldCoord) || !finiteNum(av) || av <= 0) return null;
  const k0 = Math.round(worldCoord / av);
  let bestK = null;
  let bestD = Infinity;
  for (let k = k0 - 2; k <= k0 + 2; k++) {
    if (((k % 3) + 3) % 3 !== mod) continue;
    const d = Math.abs(k * av - worldCoord);
    if (d < bestD) {
      bestD = d;
      bestK = k;
    }
  }
  return bestK;
}

/**
 * CYBER: the train crossing. Arena — the authored CITY chords' intersection
 * (verified to actually cross before framing). Sandbox — the nearest loaded
 * avenue-line intersection to the stream focus, stable id per world-fixed
 * line pair (the id survives frames; a window move re-picks and the planner
 * reframes off the vanished subject).
 * @param {SignatureInput} input
 * @param {number} generation @param {number} expiresAt
 * @returns {SignatureCandidate | null}
 */
function cyberCandidate(input, generation, expiresAt) {
  const cyber = input.cyber;
  if (!cyber || cyber.live !== true) return null;
  const cx = finiteNum(input.cx) ? input.cx : 0;
  const cz = finiteNum(input.cz) ? input.cz : 0;
  if (input.sandbox === true) {
    const av = cyber.avenueStep;
    if (!finiteNum(av) || av <= 0) return null;
    const focus = input.focus || input.subject;
    if (!focus || !finiteNum(focus.x) || !finiteNum(focus.z)) return null;
    // Z-running lines sit at world x = k·av (k%3==2); x-running lines at
    // world y = k·av (k%3==1).
    const kx = nearestLineIndex(focus.x + cx, av, 2);
    const kz = nearestLineIndex(focus.z + cz, av, 1);
    if (kx === null || kz === null) return null;
    const wx = kx * av;
    const wz = kz * av;
    const crossing = { x: wx - cx, z: wz - cz };
    if (!loadedInWindow(input, crossing)) return null;
    return makeRecord({
      id: `sig:cyber:xline${kz}:zline${kx}`,
      generation,
      theme: "CYBER",
      kind: "crossing",
      x: crossing.x + CYBER_LEAD,
      y: CYBER_TRAIN_Y,
      z: crossing.z,
      radius: CYBER_RADIUS,
      expiresAt,
      frame: { az: CYBER_AZ, el: CYBER_EL, dist: CYBER_DIST },
    });
  }
  // Arena: the authored crossing from the shared CITY layout (single source
  // of truth — the decor and the city-life rig read the same constants).
  const a = CITY && CITY.trackA;
  const b = CITY && CITY.trackB;
  if (!a || !b) return null;
  if (!finiteNum(a.x0) || !finiteNum(a.x1) || !finiteNum(a.z) || !finiteNum(a.y)
    || !finiteNum(b.x) || !finiteNum(b.z0) || !finiteNum(b.z1) || !finiteNum(b.y)) return null;
  // Verify the chords actually cross before framing it (layout-edit guard).
  if (b.x < Math.min(a.x0, a.x1) || b.x > Math.max(a.x0, a.x1)) return null;
  if (a.z < Math.min(b.z0, b.z1) || a.z > Math.max(b.z0, b.z1)) return null;
  return makeRecord({
    id: "sig:cyber:crossing",
    generation,
    theme: "CYBER",
    kind: "crossing",
    x: b.x + CYBER_LEAD,
    y: (a.y + b.y) / 2,
    z: a.z,
    radius: CYBER_RADIUS,
    expiresAt,
    frame: { az: CYBER_AZ, el: CYBER_EL, dist: CYBER_DIST },
  });
}

/**
 * GARDEN: the pond drift. Gate = the torii nearest the focus, else the nearest
 * lantern ("a lantern or torii" — both are real kit anchors in arena and
 * sandbox zen). Pond = the water cell nearest the gate. The composed target
 * sits at 55% of the pond→gate axis; the camera stays on the pond side.
 * @param {SignatureInput} input
 * @param {number} generation @param {number} expiresAt
 * @returns {SignatureCandidate | null}
 */
function gardenCandidate(input, generation, expiresAt) {
  const g = input.garden;
  if (!g) return null;
  const focus = input.focus || input.subject;
  if (!focus || !finiteNum(focus.x) || !finiteNum(focus.z)) return null;
  let gate = nearestIn(g.torii, focus.x, focus.z, null);
  let gateKind = "torii";
  if (!gate) {
    gate = nearestIn(g.lanterns, focus.x, focus.z, null);
    gateKind = "lantern";
  }
  if (!gate) return null;
  const pond = nearestIn(g.waters, gate.x, gate.z, null);
  if (!pond) return null;
  // Streaming eviction: gate or pond outside the loaded window → suppressed.
  if (!loadedInWindow(input, gate) || !loadedInWindow(input, pond)) return null;
  const dx = gate.x - pond.x;
  const dz = gate.z - pond.z;
  const span = Math.hypot(dx, dz);
  if (span < 1e-6) return null; // degenerate: gate standing on the water cell
  const gy = finiteNum(pond.gy) ? pond.gy : 0.4;
  return makeRecord({
    id: `sig:garden:${gateKind}:${fmtCoord(gate.x)}:${fmtCoord(gate.z)}`,
    generation,
    theme: "GARDEN",
    kind: "drift",
    x: pond.x + dx * GARDEN_LEAD,
    y: gy + GARDEN_Y_LIFT,
    z: pond.z + dz * GARDEN_LEAD,
    radius: span / 2 + 3,
    expiresAt,
    frame: {
      // Camera offset direction = pond − gate (the drift looks gate-ward).
      az: Math.atan2(-dx, -dz),
      el: GARDEN_EL,
      dist: clampNum(span * GARDEN_DIST_FACTOR, GARDEN_DIST_MIN, GARDEN_DIST_MAX),
    },
  });
}

/**
 * VOLCANO: the harbor reveal. Caldera = the dominant crater vent; harbor = the
 * pier path nearest the focus (kind "pier", tagged on the authored pier
 * promenade and the sandbox kit's building piers). The harbor is the framed
 * subject; the camera sits beyond it, away from the caldera, so the cone
 * rises behind the harbor in one line of sight.
 * @param {SignatureInput} input
 * @param {number} generation @param {number} expiresAt
 * @returns {SignatureCandidate | null}
 */
function volcanoCandidate(input, generation, expiresAt) {
  const v = input.volcano;
  if (!v) return null;
  const focus = input.focus || input.subject;
  if (!focus || !finiteNum(focus.x) || !finiteNum(focus.z)) return null;
  const crater = mainCrater(v.vents, focus.x, focus.z);
  if (!crater) return null;
  const pier = nearestIn(v.paths, focus.x, focus.z, (r) => r.kind === "pier");
  if (!pier) return null;
  if (!loadedInWindow(input, crater) || !loadedInWindow(input, pier)) return null;
  const dx = pier.x - crater.x;
  const dz = pier.z - crater.z;
  const span = Math.hypot(dx, dz);
  if (span < VOLCANO_MIN_SPAN) return null; // degenerate reveal axis
  const py = finiteNum(pier.y) ? pier.y : (finiteNum(pier.gy) ? pier.gy : 0.4);
  return makeRecord({
    id: `sig:volcano:reveal:${fmtCoord(crater.x)}:${fmtCoord(crater.z)}`,
    generation,
    theme: "VOLCANO",
    kind: "reveal",
    x: pier.x,
    y: py + VOLCANO_Y_LIFT,
    z: pier.z,
    radius: span / 2 + 4,
    expiresAt,
    frame: {
      // Camera offset direction = pier − caldera (looking caldera-ward).
      az: Math.atan2(dx, dz),
      el: VOLCANO_EL,
      dist: clampNum(span * VOLCANO_DIST_FACTOR, VOLCANO_DIST_MIN, VOLCANO_DIST_MAX),
    },
  });
}

/**
 * CHRISTMAS: the timber-station reveal. Fir = the great fir nearest the station
 * (dominant landform); station = the timber-station berth nearest the focus
 * (kind "station"). The station is the framed subject; the camera sits beyond
 * it, away from the fir, so the glowing great fir rises behind the station in
 * one line of sight.
 * @param {SignatureInput} input
 * @param {number} generation @param {number} expiresAt
 * @returns {SignatureCandidate | null}
 */
function christmasCandidate(input, generation, expiresAt) {
  const c = input.christmas;
  if (!c) return null;
  const focus = input.focus || input.subject;
  if (!focus || !finiteNum(focus.x) || !finiteNum(focus.z)) return null;
  const station = nearestIn(c.station, focus.x, focus.z, (r) => r.kind === "station");
  if (!station) return null;
  // The fir nearest the station anchors the reveal axis behind the subject.
  const fir = nearestIn(c.firs, station.x, station.z, null);
  if (!fir) return null;
  if (!loadedInWindow(input, station) || !loadedInWindow(input, fir)) return null;
  const dx = station.x - fir.x;
  const dz = station.z - fir.z;
  const span = Math.hypot(dx, dz);
  if (span < CHRISTMAS_MIN_SPAN) return null; // degenerate reveal axis
  const sy = finiteNum(station.y) ? station.y : (finiteNum(station.gy) ? station.gy : 0.4);
  return makeRecord({
    id: `sig:christmas:reveal:${fmtCoord(station.x)}:${fmtCoord(station.z)}`,
    generation,
    theme: "CHRISTMAS",
    kind: "reveal",
    x: fir.x + dx * CHRISTMAS_LEAD,
    y: sy + CHRISTMAS_Y_LIFT,
    z: fir.z + dz * CHRISTMAS_LEAD,
    radius: span / 2 + 4,
    expiresAt,
    frame: {
      // Camera offset direction = station − fir (looking station-ward; the
      // glowing fir sits behind the station in frame).
      az: Math.atan2(dx, dz),
      el: CHRISTMAS_EL,
      dist: clampNum(span * CHRISTMAS_DIST_FACTOR, CHRISTMAS_DIST_MIN, CHRISTMAS_DIST_MAX),
    },
  });
}

/**
 * ARCTIC: the lift-station reveal toward the ridge Observatory Dome. Both
 * anchors must be live and loaded; the frame composes the station foreground
 * with the dome rising behind the moving cable car.
 * @param {SignatureInput} input
 * @param {number} generation @param {number} expiresAt
 * @returns {SignatureCandidate | null}
 */
function arcticCandidate(input, generation, expiresAt) {
  const c = input.arctic;
  if (!c) return null;
  const focus = input.focus || input.subject;
  if (!focus || !finiteNum(focus.x) || !finiteNum(focus.z)) return null;
  const stationPool = c.station || c.cableLower;
  const domePool = c.dome || c.observatory;
  const isStation = (r) => r.kind === "station" || r.kind === "lift-station" || r.id === "lift-station";
  const isDome = (r) => r.kind === "dome" || r.kind === "observatory" || r.id === "observatory-dome";
  const station = nearestIn(stationPool, focus.x, focus.z, isStation)
    || nearestIn(stationPool, focus.x, focus.z, null);
  // Pair the station with its closest ridge dome (mirrors the christmas
  // reveal) so the ascent axis composes one real lift corridor per window.
  const dome = station
    ? (nearestIn(domePool, station.x, station.z, isDome)
      || nearestIn(domePool, station.x, station.z, null))
    : null;
  if (!station || !dome) return null;
  if (!loadedInWindow(input, station) || !loadedInWindow(input, dome)) return null;
  const dx = station.x - dome.x;
  const dz = station.z - dome.z;
  const span = Math.hypot(dx, dz);
  if (span < ARCTIC_MIN_SPAN) return null;
  const sy = finiteNum(station.y) ? station.y : (finiteNum(station.gy) ? station.gy : 0.4);
  return makeRecord({
    id: `sig:arctic:ascent:${fmtCoord(station.x)}:${fmtCoord(station.z)}`,
    generation,
    theme: "ARCTIC",
    kind: "ascent",
    x: dome.x + dx * ARCTIC_LEAD,
    y: sy + ARCTIC_Y_LIFT,
    z: dome.z + dz * ARCTIC_LEAD,
    radius: span / 2 + 4,
    expiresAt,
    frame: {
      // Camera sits station-side looking up toward the ridge dome.
      az: Math.atan2(dx, dz),
      el: ARCTIC_EL,
      dist: clampNum(span * ARCTIC_DIST_FACTOR, ARCTIC_DIST_MIN, ARCTIC_DIST_MAX),
    },
  });
}

/**
 * DUSK anchors carry their own pool generation; reject stale records before
 * applying the common loaded-window gate.
 * @param {SignatureInput} input
 * @param {SigDuskPools} pools
 * @param {SigAnchor} r
 */
function duskAnchorLive(input, pools, r) {
  if (!r || !finiteNum(r.x) || !finiteNum(r.z)) return false;
  const expected = finiteNum(pools.gen)
    ? pools.gen
    : (finiteNum(input.generation) ? input.generation : null);
  if (finiteNum(r.gen) && expected !== null && r.gen !== expected) return false;
  return loadedInWindow(input, r);
}

/**
 * DUSK: the gate is the foreground subject and the chapel belltower is the
 * reveal behind it. Both anchors must be current and loaded in the window.
 * @param {SignatureInput} input
 * @param {number} generation
 * @param {number} expiresAt
 * @returns {SignatureCandidate | null}
 */
function duskCandidate(input, generation, expiresAt) {
  const d = input.dusk;
  if (!d) return null;
  const focus = input.focus || input.subject;
  if (!focus || !finiteNum(focus.x) || !finiteNum(focus.z)) return null;
  const isGate = (r) => r.kind === "arch" || r.kind === "gate";
  const isChapel = (r) => r.kind === "belltower" || r.kind === "chapel";
  const gate = nearestIn(d.gate, focus.x, focus.z,
    (r) => isGate(r) && duskAnchorLive(input, d, r));
  if (!gate) return null;
  const chapel = nearestIn(d.chapel, gate.x, gate.z, (r) =>
    isChapel(r) && duskAnchorLive(input, d, r)
    && Math.hypot(gate.x - r.x, gate.z - r.z) >= DUSK_MIN_SPAN);
  if (!chapel) return null;
  const dx = gate.x - chapel.x;
  const dz = gate.z - chapel.z;
  const span = Math.hypot(dx, dz);
  if (span < DUSK_MIN_SPAN) return null;
  const gy = finiteNum(gate.y) ? gate.y : (finiteNum(gate.gy) ? gate.gy : 0.4);
  return makeRecord({
    id: `sig:dusk:reveal:${fmtCoord(gate.x)}:${fmtCoord(gate.z)}`,
    generation,
    theme: "DUSK",
    kind: "reveal",
    x: chapel.x + dx * DUSK_LEAD,
    y: gy + DUSK_Y_LIFT,
    z: chapel.z + dz * DUSK_LEAD,
    radius: span / 2 + 4,
    expiresAt,
    frame: {
      // Camera sits on the gate side, looking through the arch toward the chapel.
      az: Math.atan2(dx, dz),
      el: DUSK_EL,
      dist: clampNum(span * DUSK_DIST_FACTOR, DUSK_DIST_MIN, DUSK_DIST_MAX),
    },
  });
}

/**
 * Collect this frame's signature candidates. Bounded (≤ 1 record), read-only,
 * frozen value copies; [] whenever the theme has no signature world, the
 * anchors are missing/evicted/stale, or the liveness gate is off. Never
 * fabricates a target at the origin.
 * @param {SignatureInput} input
 * @returns {readonly SignatureCandidate[]}
 */
export function collectSignatureCandidates(input) {
  if (!input || typeof input !== "object") return SIG_EMPTY;
  const theme = input.theme;
  const sandbox = input.sandbox === true;
  const now = finiteNum(input.now) ? input.now : 0;
  const generation = finiteNum(input.generation) ? input.generation : 0;
  const expiresAt = now + (sandbox ? SIG_TTL_SANDBOX : SIG_TTL_ARENA);
  let candidate = null;
  if (theme === "CYBER") candidate = cyberCandidate(input, generation, expiresAt);
  else if (theme === "GARDEN") candidate = gardenCandidate(input, generation, expiresAt);
  else if (theme === "VOLCANO") candidate = volcanoCandidate(input, generation, expiresAt);
  else if (theme === "CHRISTMAS") candidate = christmasCandidate(input, generation, expiresAt);
  else if (theme === "ARCTIC") candidate = arcticCandidate(input, generation, expiresAt);
  else if (theme === "DUSK") candidate = duskCandidate(input, generation, expiresAt);
  if (!candidate) return SIG_EMPTY;
  return Object.freeze([candidate]);
}