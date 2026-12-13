// worm#124 (A5): signature shots for the authored worlds — CYBER, GARDEN,
// VOLCANO. Make the camera notice what is special about each world, not just
// circle the worm.
//
// Issue work items encoded here:
//  1. "Expose bounded read-only candidates with stable ID, generation,
//     coordinates, radius and expiry. Copy values, not mesh references. Only
//     emit live, loaded targets. No full scene traversal per frame."
//  2. "Compose CYBER train crossing with skyline depth, GARDEN pond drift
//     toward a lantern or torii, VOLCANO harbor reveal toward the caldera.
//     Verify actual anchors before choosing framing; never fabricate a target
//     at origin."
//  3. "Frame subject with lead room, horizon and foreground; suppress
//     occluded or stale shots. Use generic fallback in other themes and
//     outside authored areas."
//
// Contract notes:
//  - PURE + DOM-free. collectSignatureCandidates() reads only the input bag
//    the renderer assembles from live state (anchor pools, the shared CITY
//    layout, the stream window, theme liveness). It never touches THREE,
//    meshes or the scene graph; every record is a frozen value copy, so a
//    rebuilt pool can never leave a stale mesh reference behind.
//  - BOUNDED. At most one signature candidate per theme; anchor discovery is
//    a bounded scan over the preallocated anchor pools (flat record arrays,
//    a few hundred entries worst case), never a scene-graph traversal, and it
//    only runs while an Observe session collects candidates.
//  - LIVE + LOADED ONLY. A record is emitted only when the theme's decor is
//    mounted (renderer-computed liveness gate), the anchors exist (pool n > 0)
//    and — in the sandbox — both anchors sit inside the streamed window
//    (±half around the window origin), i.e. they are loaded and visible.
//    "Occluded" means exactly that here: an unloaded anchor is invisible, so
//    the window gate IS the occlusion gate (no per-frame raycasts — cost).
//  - STALE suppression. expiresAt = now + TTL bounds each record's validity
//    horizon; generation stamps the renderer's authored-anchor generation so
//    evidence can prove a record predates a rebuild. The collector revalidates
//    every frame, so a stale record is simply never re-emitted; the planner's
//    vanish/teleport handling reframes the camera off it (no cut).
//  - NEVER FABRICATES. A missing theme, pool, anchor, evicted window or a
//    degenerate reveal axis all yield [] — the renderer keeps its base
//    candidates and the planner falls back to generic worm/wide framing. A
//    signature target is only ever emitted at a real, verified anchor; the
//    arena crossing additionally checks the CITY chords actually intersect.
//
// Framing composition (lead room / horizon / foreground) rides in `frame`,
// the shot planner's additive CandidateInput hint:
//  - Lead room is baked into the composed target position (a point offset
//    along the axis of interest), so the planner frames the composition axis,
//    not just the anchor point.
//  - az/el/dist are preferred pose hints: az places the camera so the feature
//    of interest reads with depth (skyline behind the crossing, gate at the
//    end of the pond drift, caldera rising behind the harbor); el keeps the
//    horizon in frame; dist scales with the anchor span so the whole
//    composition stays inside the framing.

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
// y 4.3, z -17.35) × CITY.trackB (z-run, y 3.5, x -19.2) cross at
// (-19.2, 3.9, -17.35); both monorail trains ping-pong their chord straight
// through it (citylife rig). Sandbox: streamed trains glide on the avenue grid
// (k%3==1 x-running lines, k%3==2 z-running lines) at deck height ≈ 3.4 over
// ground. Lead room: +4 along the x-running chord (the longer sweep) so a
// crossing train has frame room to enter. Skyline depth: the camera sits
// SOUTH-WEST of the crossing looking north-east — the tower cluster, board and
// city core stack up behind it (camera = target + (sin az, ·, cos az)·d).
// worm#203 sightline clearance: the crossing sits in the densest part of the
// city (sandbox structures to 14.0 at 42% slot density; arena towers to 12),
// so the old low framing (el 0.38 / dist 26) put the camera level with the
// spire band — mid-field towers could block the sightline. el 0.5 (~28.6°)
// at dist 30 steepens the descent past them (camera ≈ sin(0.5)·30 ≈ 14.4
// above the deck) while the 12-unit backdrop tower still projects above the
// crossing's horizon: skyline depth kept, occlusion cleared. The hint must
// stay ≥ the CYBER planner floor (observe-framing.js elMin 0.45) or the
// planner's own clamp would silently rewrite it.
const CYBER_LEAD = 4;
const CYBER_AZ = -3 * Math.PI / 4;
const CYBER_EL = 0.5;           // ~28.6°: clears mid-field towers, skyline behind
const CYBER_DIST = 30;          // past the near avenue ring, crossing + chords in frame
const CYBER_RADIUS = 6;         // covers the crossing plus both approach chords
const CYBER_TRAIN_Y = 3.4;      // sandbox streamed deck height (ground ≈ 0)

// GARDEN — pond drift toward a lantern or torii. The composed target sits at
// 55% of the pond→gate axis (lead room toward the gate); the camera stays on
// the pond side so the water reads as foreground and the gate as the reveal
// at the end of the drift. Low elevation keeps the horizon in frame; distance
// scales with the axis span so pond and gate both stay inside the framing.
const GARDEN_LEAD = 0.55;
const GARDEN_EL = 0.4;
const GARDEN_DIST_FACTOR = 1.6;
const GARDEN_DIST_MIN = 16;
const GARDEN_DIST_MAX = 34;
const GARDEN_Y_LIFT = 1.2;      // drift altitude above the water surface

// VOLCANO — harbor reveal toward the caldera. The harbor (pier) is the framed
// subject; the camera sits beyond it on the far side from the caldera so the
// cone rises behind the harbor in the same line of sight. The planner's
// elevation floor (CAM_EL_MIN ≈ 0.32 rad) rules out a near foreground pier at
// these spans, so the harbor reads as the mid-ground subject with the caldera
// as the background reveal — verified framing geometry, not fabricated.
const VOLCANO_EL = 0.45;
const VOLCANO_DIST_FACTOR = 0.7;
const VOLCANO_DIST_MIN = 28;
const VOLCANO_DIST_MAX = 48;
const VOLCANO_Y_LIFT = 1.2;
const VOLCANO_MIN_SPAN = 8;     // a reveal axis needs real separation

const SIG_EMPTY = Object.freeze([]);

/**
 * @typedef {{ az?: number, el?: number, dist?: number }} SignatureFrame
 * @typedef {{ x: number, z: number, y?: number, gy?: number, sx?: number, kind?: string }} SigAnchor
 * @typedef {{ n: number, length: number, [index: number]: SigAnchor }} SigPool
 * @typedef {{ torii?: SigPool, lanterns?: SigPool, waters?: SigPool }} SigGardenPools
 * @typedef {{ vents?: SigPool, paths?: SigPool }} SigVolcanoPools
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
  if (!candidate) return SIG_EMPTY;
  return Object.freeze([candidate]);
}