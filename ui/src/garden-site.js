// Sandbox garden-landmark site origin + geometry contract (worm#193 / J6 under
// #170/#118).
//
// "Keep the cedar rooted across Sandbox window changes." The GARDEN cedar +
// lantern-walk landmark that Arena shows at a fixed board origin must ALSO
// exist in the streamed Sandbox world at ONE reproducible world-space anchor
// per (theme, seed) — so a roam away evicts it and a return finds the SAME
// cedar at the SAME cells, already at its current confirmed revision (no
// installation replay). This module is the GARDEN counterpart of
// landmark-site.js (I5): the same site-lifetime discipline (ONE origin,
// bounded deterministic scan, hard clearance, no system RNG), with GARDEN's
// own geometry contract — NOT its CYBER styling.
//
// This module is PURE (no THREE, no DOM): it owns
//   1. The geometry contract — GARDEN_SITE_GROUND / _CENTROID / _FOOTPRINT /
//      _SOLID / _HEIGHT — derived from the FROZEN art tables (decor/
//      garden-cedar.js CEDAR_ART + decor/garden-works.js WORKS_ART). The
//      ground-contact mass (every box whose base sits at or below the highest
//      ground-level bearing course) spans art-local x[4.460, 7.875],
//      z[13.140, 16.130]; the centroid is that box's centre and the footprint
//      half-extents round it up so a whole number of cells covers it. The
//      parity test (ui/test/garden-site.test.mjs) re-derives every bound from
//      the frozen art — never transcribed by hand.
//   2. gardenSiteTransform() — the DOCUMENTED transform to the Arena
//      composition: translation-only (no rotation, no scale — the arena
//      composition's orientation survives: the pond side is art -z, which maps
//      to the cell -y side), with the art ground plane (authored against the
//      arena ground top G = -0.5) reseated onto the anchor's sandbox ground
//      height: y = anchor.gy - G. Nothing floats.
//   3. findGardenSite() — the deterministic anchor scan. ONE origin per
//      (theme, seed): a bounded, radius-major lattice (same band rationale as
//      I5: outside the spawn/downtown core, at the district outskirts). A
//      candidate is REJECTED (hard) when its ground is not flat across the
//      solid footprint (a floating base), when any solid-footprint cell is a
//      WATER-band cell (the cedar must root in dry bank, never pond), or when
//      any solid-footprint cell is solid terrain under EITHER district preset
//      (the site would interpenetrate a block or a rendered kit structure).
//      Checking both presets keeps the origin from depending on the obstacles
//      dial. Candidates with pond-side water in the margin ring (the "backed
//      pond bank" framing) are preferred; a clean fallback keeps the scan
//      satisfiable on any seed. Seeded hashed start angle — never a system RNG.
//
// Scenery contract: the anchor is a RENDERER-ONLY choice. Nothing here reads
// or feeds gameplay — no collision, sensor, path, scoring, hazard, terrain or
// progress input. The world owns progress; this only says WHERE the scenery
// sits. The streamed kit pools are never touched — no streamed tree becomes a
// shrine; the site is a separate assembly at its own anchor.
import { sandboxSkin } from "./data.js";
import { resolveArchitecture, structureAt as specStructureAt } from "./architecture.js";
import { BAND, bandAt, DIST, cellAt, districtOf, groundYAt } from "./sandbox.js";

// ---- Geometry contract (derived from the frozen J1/J2 art tables) ---------
/**
 * The arena ground plane the frozen art was authored against (garden.js /
 * garden-cedar.js `G`). The sandbox transform reseats it onto the anchor's
 * ground height — see gardenSiteTransform().
 */
export const GARDEN_SITE_GROUND = -0.5;

/**
 * Art-local point that maps onto the world anchor (the site's ground centre).
 * Derived: the centre of the ground-contact mass (boxes with base <= the
 * highest ground-level bearing course, yBase 0.20 — the cradle posts; the
 * next course up, stair treads at 0.40, is structure-supported):
 * x[4.460, 7.875] -> 6.1675, z[13.140, 16.130] -> 14.635, rounded to 0.01.
 */
export const GARDEN_SITE_CENTROID = Object.freeze({ x: 6.17, z: 14.64 });

/**
 * Ground footprint half-extents in cells (5x5 box) + the margin ring. Covers
 * every ground-contact box of the cedar + works (continuous containment AND
 * cell coverage — locked by the parity test). Unlike CYBER (where the solid
 * mass is a subset of the footprint), the GARDEN ground mass spans the whole
 * footprint, so the solid sub-footprint below equals it.
 */
export const GARDEN_SITE_FOOTPRINT = Object.freeze({ hw: 2, hh: 2, margin: 2 });

/**
 * The SOLID ground sub-footprint as art-local cell offsets from the centroid —
 * the ground mass that must sit on flat, DRY, non-solid terrain. The ground-
 * contact boxes land in cells x[-2, 2], z[-1, 1]; the full 5x5 is scanned so
 * every cell the art's ground mass OR its storm light-pools touch is dry bank.
 */
export const GARDEN_SITE_SOLID = Object.freeze({ dx0: -2, dx1: 2, dz0: -2, dz1: 2 });

/**
 * Radius band for the anchor scan (Chebyshev distance from the world origin) —
 * the same band rationale as I5: outside the spawn/downtown core (SAFE_RADIUS
 * 3, district centre), at the district outskirts where the pond banks are.
 */
export const GARDEN_SITE_RADIUS = Object.freeze({ min: 30, max: 52 });

/**
 * Site bounding height for the cutaway AABB: the crown-spray top measures
 * 10.17 above the arena ground (declared crown envelope y1 10.3); through the
 * +0.5 reseat that is 10.8 above the anchor ground — rounded up to 11.
 */
export const GARDEN_SITE_HEIGHT = 11;

/** District presets checked so the origin never depends on the obstacles dial. */
const DISTRICT_PRESETS = Object.freeze(["MAZE", "CLEAR"]);

/**
 * Deterministic FNV-1a + splitmix-style mix -> [0,1). Never a system RNG.
 * (Same mix as landmark-site.js — duplicated, not imported: the two scans are
 * deliberately independent parity-locked mirrors.)
 */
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
 * @typedef {object} GardenSite
 * @property {number} x world cell column of the anchor
 * @property {number} y world cell row of the anchor
 * @property {number} gy ground height at the anchor
 * @property {boolean} ok true when a hard-clear candidate was found
 * @property {string} reason "framed" | "placed" | "fallback"
 * @property {boolean} adjacentPond pond-side water rings the margin (framing)
 * @property {boolean} streetFree the solid ground mass touches no street/plaza
 * @property {boolean} structMarginClear no structure in the margin ring
 */

/**
 * The DOCUMENTED transform to the Arena composition: translation-only.
 *
 * The frozen art is authored against the arena ground plane (top y = G =
 * -0.5) with the arena composition's orientation: +x east, +z south, the koi
 * pond to the NORTH (art -z). The sandbox site keeps that orientation (no
 * rotation, no scale) and reseats the ground plane onto the anchor's sandbox
 * ground height: the art-local point (CENTROID.x, G, CENTROID.z) maps exactly
 * onto the anchor cell (anchor.x, anchor.gy, anchor.y) in scene coordinates.
 * Because art +z maps to scene +z (cell +y), the pond side (art -z) is the
 * cell -y side — the waterline stones, piers and far footings face the
 * scanned pond-side ring.
 *
 * @param {{x:number, y:number, gy:number}} anchor the anchor cell + ground height
 * @param {number} cx grid-centre constant (scene x = cell x - cx)
 * @param {number} cz grid-centre constant (scene z = cell y - cz)
 * @returns {{x:number, y:number, z:number}} the group position
 */
export function gardenSiteTransform(anchor, cx, cz) {
  return {
    x: anchor.x - cx - GARDEN_SITE_CENTROID.x,
    y: anchor.gy - GARDEN_SITE_GROUND,
    z: anchor.y - cz - GARDEN_SITE_CENTROID.z,
  };
}

/**
 * Find the ONE reproducible world-space anchor for the GARDEN cedar site.
 *
 * Deterministic per (theme, seed): a radius-major lattice (nearest ring first)
 * over a hashed start angle, so the same seed always yields the same anchor.
 *
 * HARD rejection (any of these disqualifies a candidate):
 *   - the ground is not flat across the solid footprint (a floating base), or
 *   - any solid-footprint cell is a WATER-band cell (the cedar roots in dry
 *     bank — the backed pond bank frames the site from the margin ring, never
 *     under its ground mass), or
 *   - any solid-footprint cell is solid terrain under EITHER district preset —
 *     `cellAt` is the rendered query (structures + filler blocks, carved open
 *     by streets), so checking both presets guarantees the site never
 *     interpenetrates a block or a rendered kit structure on any dial.
 *
 * PREFERENCE: a candidate with pond-side (art -z = cell -y) water in the
 * margin ring wins — the "backed pond bank" framing; if none is found in the
 * band the nearest hard-clear candidate is returned. Street-free /
 * structure-margin quality is measured and reported on the result (soft —
 * never a hard gate, so the scan stays satisfiable on a dense GARDEN world).
 * A degenerate band falls back to a deterministic flat cell with ok=false.
 * Bounded (two passes over the band lattice) and one-shot (the caller caches
 * it per generation).
 *
 * @param {{theme:string, seed:number, arch?:object|null}} opts
 * @returns {GardenSite}
 */
export function findGardenSite(opts) {
  const theme = String((opts && opts.theme) || "");
  const seed = Math.floor(Number(opts && opts.seed)) || 0;
  const arch = (opts && opts.arch) || resolveArchitecture(theme, null);
  const skin = sandboxSkin(theme);
  const strata = (skin && skin.groundY) || null;

  const gyAt = (x, y) => (strata ? groundYAt(seed, x, y, strata) : 0);
  const bandAtCell = (x, y) => bandAt(seed, x, y, strata);
  const districtAt = (x, y, preset) => districtOf(seed, x, y, preset);
  // Hard terrain gate: the solid ground mass must be OPEN (non-solid) under both
  // district presets. cellAt(null chron, null ledger) is the pure rendered query.
  const solidOpen = (x, y) =>
    DISTRICT_PRESETS.every((p) => !cellAt(seed, x, y, null, p, arch, null).solid);
  const isStreet = (x, y) => DISTRICT_PRESETS.some((p) => districtAt(x, y, p) !== DIST.NONE);
  const isPlaza = (x, y) => DISTRICT_PRESETS.some((p) => districtAt(x, y, p) === DIST.PLAZA);
  const hasStruct = (x, y) => specStructureAt(seed, x, y, arch) !== null;

  // Soft quality scores over the solid ground mass + margin ring.
  function solidStreetFree(x, y) {
    for (let dx = GARDEN_SITE_SOLID.dx0; dx <= GARDEN_SITE_SOLID.dx1; dx++)
      for (let dz = GARDEN_SITE_SOLID.dz0; dz <= GARDEN_SITE_SOLID.dz1; dz++)
        if (isStreet(x + dx, y + dz)) return false;
    return true;
  }
  function footprintPlazaFree(x, y) {
    for (let dx = -GARDEN_SITE_FOOTPRINT.hw; dx <= GARDEN_SITE_FOOTPRINT.hw; dx++)
      for (let dz = -GARDEN_SITE_FOOTPRINT.hh; dz <= GARDEN_SITE_FOOTPRINT.hh; dz++)
        if (isPlaza(x + dx, y + dz)) return false;
    return true;
  }
  function marginStructClear(x, y) {
    const m = GARDEN_SITE_FOOTPRINT.margin;
    for (let dx = -GARDEN_SITE_FOOTPRINT.hw - m; dx <= GARDEN_SITE_FOOTPRINT.hw + m; dx++)
      for (let dz = -GARDEN_SITE_FOOTPRINT.hh - m; dz <= GARDEN_SITE_FOOTPRINT.hh + m; dz++)
        if (hasStruct(x + dx, y + dz)) return false;
    return true;
  }
  // The "backed pond bank" framing: pond-side water (art -z = cell -y, i.e.
  // dz < 0) anywhere in the margin ring outside the footprint itself.
  function pondNear(x, y) {
    const m = GARDEN_SITE_FOOTPRINT.margin;
    for (let dx = -GARDEN_SITE_FOOTPRINT.hw - m; dx <= GARDEN_SITE_FOOTPRINT.hw + m; dx++) {
      for (let dz = -GARDEN_SITE_FOOTPRINT.hh - m; dz <= GARDEN_SITE_FOOTPRINT.hh + m; dz++) {
        if (Math.abs(dx) <= GARDEN_SITE_FOOTPRINT.hw && Math.abs(dz) <= GARDEN_SITE_FOOTPRINT.hh) continue;
        if (dz < 0 && bandAtCell(x + dx, y + dz) === BAND.WATER) return true;
      }
    }
    return false;
  }

  // HARD clearance: flat ground + dry bank + solid mass open under both presets,
  // checked across EVERY solid cell (the ground mass fills the footprint).
  function hardClear(x, y) {
    const gy = gyAt(x, y);
    if (!Number.isFinite(gy)) return false;
    for (let dx = GARDEN_SITE_SOLID.dx0; dx <= GARDEN_SITE_SOLID.dx1; dx++) {
      for (let dz = GARDEN_SITE_SOLID.dz0; dz <= GARDEN_SITE_SOLID.dz1; dz++) {
        if (gyAt(x + dx, y + dz) !== gy) return false;          // no floating base
        if (bandAtCell(x + dx, y + dz) === BAND.WATER) return false; // dry bank only
        if (!solidOpen(x + dx, y + dz)) return false;            // no interpenetration
      }
    }
    return true;
  }

  const a0 = hash01(theme, seed);
  const { min: rMin, max: rMax } = GARDEN_SITE_RADIUS;

  // Chebyshev ring enumeration (same discipline as I5): a candidate at
  // Chebyshev radius R sits on the square perimeter max(|x|,|y|) = R; walking
  // R from rMin outward guarantees the band is a true Chebyshev distance. Each
  // ring is walked from a hashed offset so different seeds land on different
  // cells; the order is fully deterministic for a given seed.
  function ringCell(R, t, offset) {
    const u = (((t + offset) % (8 * R)) + 8 * R) % (8 * R);
    if (u < 2 * R) return [-R + u, R];             // top edge
    if (u < 4 * R) return [R, R - (u - 2 * R)];    // right edge
    if (u < 6 * R) return [R - (u - 4 * R), -R];   // bottom edge
    return [-R, -R + (u - 6 * R)];                 // left edge
  }
  function scan(requirePond) {
    for (let R = rMin; R <= rMax; R++) {
      const offset = Math.floor(a0 * 8 * R);
      for (let t = 0; t < 8 * R; t++) {
        const cell = ringCell(R, t, offset);
        const x = cell[0], y = cell[1];
        if (!hardClear(x, y)) continue;
        if (requirePond && !pondNear(x, y)) continue;
        return {
          x, y, gy: gyAt(x, y), ok: true,
          reason: requirePond ? "framed" : "placed",
          adjacentPond: true,
          streetFree: solidStreetFree(x, y) && footprintPlazaFree(x, y),
          structMarginClear: marginStructClear(x, y),
        };
      }
    }
    return null;
  }

  let res = scan(true);            // framed: hard-clear + backed pond bank
  if (!res) res = scan(false);     // nearest hard-clear candidate
  if (res) return res;

  // Degenerate band (should not happen for GARDEN's outskirts): a deterministic
  // flat fallback so a landmark still exists. Relax the terrain gate to flat-only.
  for (let R = rMin; R <= rMax; R++) {
    const offset = Math.floor(a0 * 8 * R);
    for (let t = 0; t < 8 * R; t++) {
      const cell = ringCell(R, t, offset);
      const x = cell[0], y = cell[1];
      const gy = gyAt(x, y);
      if (!Number.isFinite(gy)) continue;
      let flat = true;
      for (let dx = GARDEN_SITE_SOLID.dx0; dx <= GARDEN_SITE_SOLID.dx1 && flat; dx++)
        for (let dz = GARDEN_SITE_SOLID.dz0; dz <= GARDEN_SITE_SOLID.dz1 && flat; dz++)
          if (gyAt(x + dx, y + dz) !== gy) flat = false;
      if (!flat) continue;
      return {
        x, y, gy, ok: false, reason: "fallback", adjacentPond: false,
        streetFree: solidStreetFree(x, y) && footprintPlazaFree(x, y),
        structMarginClear: marginStructClear(x, y),
      };
    }
  }
  // Last resort (unreachable for GARDEN): a fixed cell at the band edge.
  return { x: rMin, y: 0, gy: gyAt(rMin, 0), ok: false, reason: "fallback", adjacentPond: false, streetFree: false, structMarginClear: false };
}

/**
 * The theme/style-override gate for the Sandbox site: the resolved architecture
 * must BE the GARDEN spec (a string override to another spec swaps the id, so
 * this also rejects a nonmatching style). Pure predicate for the renderer + tests.
 * @param {{ id?: string } | null | undefined} arch resolved architecture spec
 * @returns {boolean}
 */
export function isGardenSiteArch(arch) {
  return Boolean(arch && arch.id === "GARDEN");
}