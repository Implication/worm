// Sandbox landmark-site origin + geometry contract (worm#182 / epic-I leaf 5).
//
// "Find the same tower again after a Sandbox roam." The CYBER worksite that
// Arena shows at a fixed board origin must ALSO exist in the streamed Sandbox
// world at ONE reproducible world-space anchor per (theme, seed) — so a roam
// away evicts it and a return finds the SAME tower, at the SAME cells, already
// at its current confirmed revision (no installation replay).
//
// This module is PURE (no THREE, no DOM): it owns
//   1. SITE_ART  — the worksite geometry contract, a byte-for-byte mirror of
//      the frozen `cityWorks.art` (decor/cyber.js). Sandbox never builds the
//      Arena decor, so `cityWorks.art` is null there; the site rig carries this
//      mirrored copy instead. Parity is locked by ui/test/landmark-site.test.mjs
//      (it re-derives every field from decor/cyber.js's own constants).
//   2. SITE_CRANE — the construction crane (mast/jib/counter-jib/counterweight/
//      cab). In Arena the crane is STATIC art that is deliberately NOT in
//      `cityWorks.meshes` (it stays visible while the I3 sequence animates the
//      span); Sandbox never builds it, so the site rig owns this copy. Y is the
//      mesh CENTRE (the rig's addMesh convention); the Arena `db()` calls use a
//      base-Y, so centre = base + sy/2 (documented per part below).
//   3. findLandmarkSite() — the deterministic anchor scan. ONE origin per
//      (theme, seed): a bounded, radius-major lattice outside the downtown core
//      box. A candidate is REJECTED (hard) when its ground is not flat across
//      the solid footprint (a floating base) or when any solid-footprint cell is
//      solid terrain under EITHER district preset (the site would interpenetrate
//      a block or a rendered tower). Checking both presets keeps the origin from
//      depending on the obstacles dial. Candidates ringed by an avenue (the
//      "single skyline gap behind the avenue" framing) are preferred; a clean
//      fallback keeps the scan satisfiable on any seed. Seeded hashed start
//      angle — never a system RNG, so the anchor is reproducible.
//
// Scenery contract: the anchor is a RENDERER-ONLY choice. Nothing here reads or
// feeds gameplay — no collision, sensor, path, scoring, hazard, terrain or
// progress input. The world owns progress; this only says WHERE the scenery
// sits.
import { sandboxSkin } from "./data.js";
import { resolveArchitecture, structureAt as specStructureAt } from "./architecture.js";
import { DIST, cellAt, districtOf, groundYAt } from "./sandbox.js";

// ---- Geometry contract (mirror of the frozen cityWorks.art) ----------------
// Every value below is recomputed from decor/cyber.js's own constants (coreA/
// coreB, CORE_H_LADDER, GIRDER_H, SEAT_Y, PICKUP, HOOK) — see the parity test.
const _coreA = { x: 14.1, z: -0.35, w: 1.1, d: 1.1 };
const _coreB = { x: 18.15, z: -0.65, w: 1.2, d: 1.2 };
const _GIRDER_H = 0.32;
const _SEAT_Y = 4.2;
const _midX = (_coreA.x + _coreB.x) / 2;      // 16.125
const _midZ = (_coreA.z + _coreB.z) / 2;      // -0.5
const _seatCenter = _SEAT_Y + _GIRDER_H / 2;  // 4.36

/**
 * The worksite geometry contract — mirrors `cityWorks.art` (decor/cyber.js).
 * Shallow-frozen at module load, exactly like the original; the site rig +
 * sequence read it, never mutate it. The two array properties carry explicit
 * JSDoc types because freezing the literal would infer `readonly` arrays,
 * while WorksGeometry (works-sequence.js) takes the mutable `[number,number][]`
 * / footprint-array forms. The parity test locks the values.
 */
export const SITE_ART = Object.freeze({
  hookRest: Object.freeze({ x: 16.6, y: 6.82, z: -0.5 }),
  yard: Object.freeze({ x: 18.8, y: _GIRDER_H / 2, z: 1.4 }),
  seat: Object.freeze({ x: _midX, y: _seatCenter, z: _midZ }),
  hoverY: _seatCenter + 0.5,
  girderH: _GIRDER_H,
  // spanLen = hypot(coreB - coreA) + 0.2 (decor/cyber.js) — recomputed, not
  // hard-coded, so a geometry tweak can never drift the mirror.
  spanLen: Math.hypot(_coreB.x - _coreA.x, _coreB.z - _coreA.z) + 0.2,
  cableTopY: 7.5,
  liftGap: 0.6,
  tiltMax: 0.055,
  coreBase: -0.5,
  coreHeights: /** @type {[number,number][]} */ ([[2.4, 2.9], [3.2, 3.8], [5.9, 6.8]]),
  glazeH: Math.min(5.9 - 1.1, _SEAT_Y + 0.55),
  deckTopY: 2.3,
  cores: /** @type {{x:number,z:number,w:number,d:number}[]} */ ([{ ..._coreA }, { ..._coreB }]),
});

/**
 * The construction crane — static art the site rig builds (Arena keeps its own
 * copy visible during the sequence; the crane is NOT in `cityWorks.meshes`).
 * `y` is the mesh CENTRE (rig addMesh convention); the Arena `db()` base-Y is
 * `base`, centre = base + sy/2. `mat` names a rig material ("steel" | "darker")
 * — the rig owns the actual materials. (Type inferred from the frozen literal.)
 */
export const SITE_CRANE = Object.freeze([
  // db(19.5, -0.5, -0.5, 0.28, 8, 0.28)      -> centre y = -0.5 + 8/2 = 3.5
  Object.freeze({ name: "site-crane-mast", sx: 0.28, sy: 8, sz: 0.28, x: 19.5, y: 3.5, z: -0.5, mat: "steel" }),
  // db(17.65, 7.5, -0.5, 3.7, 0.22, 0.26)    -> centre y = 7.5 + 0.11 = 7.61  (jib, -x)
  Object.freeze({ name: "site-crane-jib", sx: 3.7, sy: 0.22, sz: 0.26, x: 17.65, y: 7.61, z: -0.5, mat: "steel" }),
  // db(20.45, 7.3, -0.5, 1.7, 0.3, 0.3)      -> centre y = 7.3 + 0.15 = 7.45  (counter-jib, +x)
  Object.freeze({ name: "site-crane-counter-jib", sx: 1.7, sy: 0.3, sz: 0.3, x: 20.45, y: 7.45, z: -0.5, mat: "steel" }),
  // db(21.1, 7.12, -0.5, 0.5, 0.46, 0.4)     -> centre y = 7.12 + 0.23 = 7.35 (counterweight)
  Object.freeze({ name: "site-crane-counterweight", sx: 0.5, sy: 0.46, sz: 0.4, x: 21.1, y: 7.35, z: -0.5, mat: "darker" }),
  // db(19.75, 7.02, -0.5, 0.5, 0.42, 0.45)   -> centre y = 7.02 + 0.21 = 7.23 (cab)
  Object.freeze({ name: "site-crane-cab", sx: 0.5, sy: 0.42, sz: 0.45, x: 19.75, y: 7.23, z: -0.5, mat: "steel" }),
]);

// ---- Placement footprint (derived from the art extents above) --------------
// Full art ground extent, art-local: x in [13.55, 21.35] (cores + mast + staged
// span + counterweight), z in [-1.25, 1.65] (cores + yard/staged span). The
// centroid is that box's centre; the footprint half-extents round it up so a
// whole number of cells covers every mesh. The parity test re-derives these
// bounds and asserts the footprint contains them all.
/** Art-local point that maps onto the world anchor (the site's ground centre). */
export const SITE_CENTROID = Object.freeze({ x: 17.45, z: 0.2 });
/** Ground footprint half-extents in cells (9x5 box) + the skyline margin ring. */
export const SITE_FOOTPRINT = Object.freeze({ hw: 4, hh: 2, margin: 2 });
/**
 * The SOLID ground sub-footprint (cores + mast + deck + yard) as art-local cell
 * offsets from the centroid — the persistent ground mass that must sit on flat,
 * non-solid terrain. Cores x[13.55,18.75] -> cells [-4,1]; mast x[19.36,19.64]
 * -> cell 2; z[cores -1.25,0.2] -> cells [-2,0].
 */
export const SITE_SOLID = Object.freeze({ dx0: -4, dx1: 2, dz0: -2, dz1: 0 });
/** Radius band for the anchor scan (Chebyshev distance from the world origin). */
export const SITE_RADIUS = Object.freeze({ min: 30, max: 52 });
/** Site bounding height for the cutaway AABB (jib top ~7.72, rounded up). */
export const SITE_HEIGHT = 8;

/** District presets checked so the origin never depends on the obstacles dial. */
const DISTRICT_PRESETS = Object.freeze(["MAZE", "CLEAR"]);

/** Deterministic FNV-1a + splitmix-style mix -> [0,1). Never a system RNG. */
function hash01(str, seed) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h = (h ^ (seed >>> 0)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 2246822507) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * @typedef {object} LandmarkSite
 * @property {number} x world cell column of the anchor
 * @property {number} y world cell row of the anchor
 * @property {number} gy ground height at the anchor
 * @property {boolean} ok true when a hard-clear candidate was found
 * @property {string} reason "framed" | "placed" | "fallback"
 * @property {boolean} adjacentAvenue an avenue rings the skyline margin (framing)
 * @property {boolean} streetFree the solid ground mass touches no street/plaza
 * @property {boolean} structMarginClear no structure in the skyline margin ring
 */

/**
 * Find the ONE reproducible world-space anchor for the CYBER landmark site.
 *
 * Deterministic per (theme, seed): a radius-major lattice (nearest ring first)
 * over a hashed start angle, so the same seed always yields the same anchor.
 *
 * HARD rejection (any of these disqualifies a candidate):
 *   - the ground is not flat across the solid footprint (a floating base), or
 *   - any solid-footprint cell (cores + mast) is solid terrain under EITHER
 *     district preset — `cellAt` is the rendered query (structures + filler
 *     blocks, carved open by streets), so checking both presets guarantees the
 *     site never interpenetrates a block or a rendered tower on any dial.
 *
 * PREFERENCE: a candidate ringed by an avenue (the "single skyline gap behind
 * the avenue" framing) wins; if none is found in the band the nearest hard-clear
 * candidate is returned. Street-free / plaza-free / structure-margin quality is
 * measured and reported on the result (soft — never a hard gate, so the scan
 * stays satisfiable on a dense CYBER world). A degenerate band falls back to a
 * deterministic flat cell with ok=false. Bounded (two passes over a 72x45
 * lattice) and one-shot (the caller caches it per generation).
 *
 * @param {{theme:string, seed:number, arch?:object|null}} opts
 * @returns {LandmarkSite}
 */
export function findLandmarkSite(opts) {
  const theme = String((opts && opts.theme) || "");
  const seed = Math.floor(Number(opts && opts.seed)) || 0;
  const arch = (opts && opts.arch) || resolveArchitecture(theme, null);
  const skin = sandboxSkin(theme);
  const strata = (skin && skin.groundY) || null;

  const gyAt = (x, y) => (strata ? groundYAt(seed, x, y, strata) : 0);
  const districtAt = (x, y, preset) => districtOf(seed, x, y, preset);
  // Hard terrain gate: the solid ground mass must be OPEN (non-solid) under both
  // district presets. cellAt(null chron, null ledger) is the pure rendered query.
  const solidOpen = (x, y) =>
    DISTRICT_PRESETS.every((p) => !cellAt(seed, x, y, null, p, arch, null).solid);
  const isStreet = (x, y) => DISTRICT_PRESETS.some((p) => districtAt(x, y, p) !== DIST.NONE);
  const isPlaza = (x, y) => DISTRICT_PRESETS.some((p) => districtAt(x, y, p) === DIST.PLAZA);
  const hasStruct = (x, y) => specStructureAt(seed, x, y, arch) !== null;

  // Soft quality scores over the solid ground mass + skyline margin ring.
  function solidStreetFree(x, y) {
    for (let dx = SITE_SOLID.dx0; dx <= SITE_SOLID.dx1; dx++)
      for (let dz = SITE_SOLID.dz0; dz <= SITE_SOLID.dz1; dz++)
        if (isStreet(x + dx, y + dz)) return false;
    return true;
  }
  function footprintPlazaFree(x, y) {
    for (let dx = -SITE_FOOTPRINT.hw; dx <= SITE_FOOTPRINT.hw; dx++)
      for (let dz = -SITE_FOOTPRINT.hh; dz <= SITE_FOOTPRINT.hh; dz++)
        if (isPlaza(x + dx, y + dz)) return false;
    return true;
  }
  function marginStructClear(x, y) {
    const m = SITE_FOOTPRINT.margin;
    for (let dx = -SITE_FOOTPRINT.hw - m; dx <= SITE_FOOTPRINT.hw + m; dx++)
      for (let dz = -SITE_FOOTPRINT.hh - m; dz <= SITE_FOOTPRINT.hh + m; dz++)
        if (hasStruct(x + dx, y + dz)) return false;
    return true;
  }
  function avenueNear(x, y) {
    const m = SITE_FOOTPRINT.margin;
    for (let dx = -SITE_FOOTPRINT.hw - m; dx <= SITE_FOOTPRINT.hw + m; dx++) {
      for (let dz = -SITE_FOOTPRINT.hh - m; dz <= SITE_FOOTPRINT.hh + m; dz++) {
        if (Math.abs(dx) <= SITE_FOOTPRINT.hw && Math.abs(dz) <= SITE_FOOTPRINT.hh) continue;
        if (DISTRICT_PRESETS.some((p) => districtAt(x + dx, y + dz, p) === DIST.AVENUE)) return true;
      }
    }
    return false;
  }

  // HARD clearance: flat ground + solid mass open under both presets.
  function hardClear(x, y) {
    const gy = gyAt(x, y);
    if (!Number.isFinite(gy)) return false;
    const pts = [[SITE_SOLID.dx0, SITE_SOLID.dz0], [SITE_SOLID.dx1, SITE_SOLID.dz0],
      [SITE_SOLID.dx0, SITE_SOLID.dz1], [SITE_SOLID.dx1, SITE_SOLID.dz1], [0, 0]];
    for (const [dx, dz] of pts) if (gyAt(x + dx, y + dz) !== gy) return false;
    for (let dx = SITE_SOLID.dx0; dx <= SITE_SOLID.dx1; dx++)
      for (let dz = SITE_SOLID.dz0; dz <= SITE_SOLID.dz1; dz++)
        if (!solidOpen(x + dx, y + dz)) return false;
    return true;
  }

  const a0 = hash01(theme, seed);
  const { min: rMin, max: rMax } = SITE_RADIUS;

  // Chebyshev ring enumeration. A candidate at Chebyshev radius R sits on the
  // square perimeter max(|x|,|y|) = R (8R cells); walking R from rMin outward
  // guarantees the band is a true Chebyshev distance (a Euclidean lattice would
  // put diagonal anchors at Chebyshev R/√2 — inside the downtown core box).
  // Each ring is walked from a hashed offset so different seeds land on
  // different cells; the order is fully deterministic for a given seed.
  function ringCell(R, t, offset) {
    const u = (((t + offset) % (8 * R)) + 8 * R) % (8 * R);
    if (u < 2 * R) return [-R + u, R];             // top edge
    if (u < 4 * R) return [R, R - (u - 2 * R)];    // right edge
    if (u < 6 * R) return [R - (u - 4 * R), -R];   // bottom edge
    return [-R, -R + (u - 6 * R)];                 // left edge
  }
  function scan(requireAdjacent) {
    for (let R = rMin; R <= rMax; R++) {
      const offset = Math.floor(a0 * 8 * R);
      for (let t = 0; t < 8 * R; t++) {
        const cell = ringCell(R, t, offset);
        const x = cell[0], y = cell[1];
        if (!hardClear(x, y)) continue;
        if (requireAdjacent && !avenueNear(x, y)) continue;
        return {
          x, y, gy: gyAt(x, y), ok: true,
          reason: requireAdjacent ? "framed" : "placed",
          adjacentAvenue: true,
          streetFree: solidStreetFree(x, y) && footprintPlazaFree(x, y),
          structMarginClear: marginStructClear(x, y),
        };
      }
    }
    return null;
  }

  let res = scan(true);            // framed: hard-clear + avenue-ringed
  if (!res) res = scan(false);     // nearest hard-clear candidate
  if (res) return res;

  // Degenerate band (should not happen for CYBER's outskirts): a deterministic
  // flat fallback so a landmark still exists. Relax the terrain gate to flat-only.
  for (let R = rMin; R <= rMax; R++) {
    const offset = Math.floor(a0 * 8 * R);
    for (let t = 0; t < 8 * R; t++) {
      const cell = ringCell(R, t, offset);
      const x = cell[0], y = cell[1];
      const gy = gyAt(x, y);
      if (!Number.isFinite(gy)) continue;
      let flat = true;
      for (const [dx, dz] of [[SITE_SOLID.dx0, SITE_SOLID.dz0], [SITE_SOLID.dx1, SITE_SOLID.dz1], [0, 0]])
        if (gyAt(x + dx, y + dz) !== gy) { flat = false; break; }
      if (!flat) continue;
      return {
        x, y, gy, ok: false, reason: "fallback", adjacentAvenue: false,
        streetFree: solidStreetFree(x, y) && footprintPlazaFree(x, y),
        structMarginClear: marginStructClear(x, y),
      };
    }
  }
  // Last resort (unreachable for CYBER): a fixed cell at the band edge.
  return { x: rMin, y: 0, gy: gyAt(rMin, 0), ok: false, reason: "fallback", adjacentAvenue: false, streetFree: false, structMarginClear: false };
}

/**
 * The theme/style-override gate for the Sandbox site: the resolved architecture
 * must BE the CYBER spec (a string override to another spec swaps the id, so
 * this also rejects a nonmatching style). Pure predicate for the renderer + tests.
 * @param {{ id?: string } | null | undefined} arch resolved architecture spec
 * @returns {boolean}
 */
export function isCyberSiteArch(arch) {
  return Boolean(arch && arch.id === "CYBER");
}