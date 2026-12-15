// Sandbox volcano-headland site origin + geometry contract (worm#194 / K5
// under #171/#118). The headland is the SANDBOX sibling of the Arena's curved
// shore (volcano-seasons buildShore, scoped by volcanoHeadlandShore) + the K4
// coast beacon lamp line: ONE reproducible world-space anchor per (theme,
// seed) carrying the reviewed seasonal headland art onto a streamed-island
// window cell — the "distant backed skyline" of the issue, placed OUTSIDE
// traversable space with the seat core hard-clear and the seaward overhangs
// riding the Arena's own skirt DNA down to the seabed.
//
// Scenery only: no worm interaction in either direction (no collision,
// sensor, path, scoring, hazard, terrain or progress input from the worm).
// The renderer gates on the loaded window (storyInWindow) and passes a
// cutaway REQUEST; this module never reads the worm and never writes terrain.
import { sandboxSkin } from "./data.js";
import { resolveArchitecture, structureAt as specStructureAt } from "./architecture.js";
import { BAND, bandAt, cellAt, groundYAt, islandCrossing } from "./sandbox.js";

// ---- Geometry contract (derived from the frozen K1/K4 art tables) ----------
/**
 * The arena ground plane the frozen shore art was authored against
 * (volcano-seasons SHELF_TOP): the beach top course seats at SHELF_TOP - 0.1
 * (sy 0.12 — top face SHELF_TOP + 0.02, seated INTO the shelf) and the coast
 * beacon posts seat at SHELF_TOP. The sandbox transform reseats this plane
 * onto the anchor's sandbox ground height — see volcanoHeadlandTransform().
 */
export const VOLCANO_HEADLAND_GROUND = 0.2;

/**
 * Art-local point that maps onto the world anchor (the headland's ground
 * centre). Derived: the centre of the ground-contact mass — the permanent
 * top beach course (tag "beach", base >= 0; the skirts descend below) plus
 * the coast beacon posts (0.14 sq at the K4 sockets):
 * x[-21.95, -16.45] -> -19.2, z[-19.55, -10.25] -> -14.9, rounded to 0.01.
 * (Locked by re-derivation in ui/test/volcano-headland.test.mjs.)
 */
export const VOLCANO_HEADLAND_CENTROID = Object.freeze({ x: -19.2, z: -14.9 });

/**
 * Footprint half-extents in cells (11x11 box) + the margin ring. Covers
 * every record of every season (beach, skirts, winter steps, autumn/winter
 * lobe, gapSlab, foams, lamp posts) as cell offsets from the centroid
 * (x[-4, 5], z[-5, 5] -> symmetric worst-case half-extents). Unlike GARDEN
 * (ground mass spans the whole footprint), the headland's ground-contact arc
 * is a SUBSET — the seaward overhangs intentionally ride past it (the Arena
 * shore's skirt DNA), so the hard terrain gate is the seat CORE below.
 */
export const VOLCANO_HEADLAND_FOOTPRINT = Object.freeze({ hw: 5, hh: 5, margin: 2 });

/**
 * The ground-contact sub-footprint as art-local cell offsets from the
 * centroid — the beach + posts mass the transform anchors (x[-3, 3],
 * z[-5, 5]). MEASURED/reported territory (the scan's hard gate is the 3x3
 * seat core; the arc's seaward end overhangs water by design — the skirts
 * carry it to the seabed exactly like the Arena shelf edge).
 */
export const VOLCANO_HEADLAND_SOLID = Object.freeze({ dx0: -3, dx1: 3, dz0: -5, dz1: 5 });

/**
 * The hard-clear SEAT CORE: a 3x3 box at the centroid that must sit on flat,
 * DRY (no WATER/MAGMA band), non-solid (both district presets) terrain —
 * "no floating bases" + no interpenetration at the seat. Clearance probe
 * (waterPct 39 archipelago, basePct 0): the 3x3 core keeps the distant band
 * satisfiable (~850-990 hard candidates, 44-113 seaward-framed per probed
 * seed); a full-footprint dry gate is unsatisfiable on this strata.
 */
export const VOLCANO_HEADLAND_CORE = Object.freeze({ half: 1 });

/**
 * Radius band for the anchor scan (Chebyshev distance from the world origin).
 * The headland is the DISTANT backed skyline of the issue: farther out than
 * the sibling site bands (I5/#182/#193 use {30, 52}), still within streamed
 * roaming distance (the window streams around the camera focus).
 */
export const VOLCANO_HEADLAND_RADIUS = Object.freeze({ min: 40, max: 60 });

/**
 * Site bounding height for the cutaway AABB: the coast lamp tops measure
 * socket.y + 0.58 + 0.26 = 1.04 in art space; through the GROUND (0.2)
 * reseat that is 0.84 above the anchor ground — rounded up to 1.
 */
export const VOLCANO_HEADLAND_HEIGHT = 1;

/**
 * The permanent beacon post + lamp dims — parity with the reviewed K4 coast
 * line (volcano-seasons buildWinterBeacons: post 0.14x0.5x0.14 obsidian at
 * the socket; lanternRec 0.2x0.26 at socket.y + 0.58, PAL.gold).
 */
export const VOLCANO_HEADLAND_POST = Object.freeze({ sx: 0.14, sy: 0.5, sz: 0.14 });
export const VOLCANO_HEADLAND_LAMP = Object.freeze({ sx: 0.2, sy: 0.26, dy: 0.58 });

/** District presets checked so the origin never depends on the obstacles dial. */
const DISTRICT_PRESETS = Object.freeze(["MAZE", "CLEAR"]);

/**
 * Deterministic FNV-1a + splitmix-style mix -> [0,1). Never a system RNG.
 * (Same mix as garden-site.js / landmark-site.js — duplicated, not imported:
 * the scans are deliberately independent parity-locked mirrors.)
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
 * @typedef {object} VolcanoHeadland
 * @property {number} x world cell column of the anchor
 * @property {number} y world cell row of the anchor
 * @property {number} gy ground height at the anchor
 * @property {boolean} ok true when a hard-clear candidate was found
 * @property {string} reason "framed" | "placed" | "fallback"
 * @property {boolean} seawardWater water rings the seaward (art +x/+z) corner
 * @property {number} crossingCells island-crossing cells within footprint+margin (measured, soft)
 * @property {boolean} structMarginClear no structure in the margin ring (measured, soft)
 */

/**
 * The DOCUMENTED transform to the Arena composition: translation-only.
 *
 * The frozen art is authored against the arena ground plane (SHELF_TOP = 0.2)
 * with the arena composition's orientation: +x east, +z south, the shore arc
 * wrapping the shelf's SE corner with the sea (+x/+z) in front. The sandbox
 * site keeps that orientation (no rotation, no scale) and reseats the ground
 * plane onto the anchor's sandbox ground height: the art-local point
 * (CENTROID.x, GROUND, CENTROID.z) maps exactly onto the anchor cell
 * (anchor.x, anchor.gy, anchor.y) in scene coordinates. Because art +z maps
 * to scene +z (cell +y), the seaward side (foam line + skirts) faces the
 * scanned +x/+z margin corner.
 *
 * @param {{x:number, y:number, gy:number}} anchor the anchor cell + ground height
 * @param {number} cx grid-centre constant (scene x = cell x - cx)
 * @param {number} cz grid-centre constant (scene z = cell y - cz)
 * @returns {{x:number, y:number, z:number}} the group position
 */
export function volcanoHeadlandTransform(anchor, cx, cz) {
  return {
    x: anchor.x - cx - VOLCANO_HEADLAND_CENTROID.x,
    y: anchor.gy - VOLCANO_HEADLAND_GROUND,
    z: anchor.y - cz - VOLCANO_HEADLAND_CENTROID.z,
  };
}

/**
 * The theme/style-override gate for the Sandbox headland: the resolved
 * architecture must carry the archipelago volcano style — the SAME gate the
 * island kit itself uses (structureAt suppresses district furniture off the
 * archipelago style), so a nonmatching style override hides the headland
 * exactly like the kit hides. Pure predicate for the renderer + tests.
 * @param {{ volcano?: { style?: string } } | null | undefined} arch resolved architecture spec
 * @returns {boolean}
 */
export function isVolcanoHeadlandArch(arch) {
  return Boolean(arch && arch.volcano && arch.volcano.style === "archipelago");
}

/**
 * Find the ONE reproducible world-space anchor for the VOLCANO headland.
 *
 * Deterministic per (theme, seed): a radius-major lattice (nearest ring
 * first) over a hashed start angle, so the same seed always yields the same
 * anchor.
 *
 * HARD rejection (any of these disqualifies a candidate) — the seat CORE:
 *   - the ground is not flat across the 3x3 core (a floating base), or
 *   - any core cell is a WATER- or MAGMA-band cell (the headland seats on a
 *     dry, cool bank — the seaward overhangs ride the Arena's skirt DNA, the
 *     seat never does), or
 *   - any core cell is solid terrain under EITHER district preset —
 *     `cellAt` is the rendered query (structures + filler blocks), so
 *     checking both presets guarantees the seat never interpenetrates a
 *     block or a rendered kit structure on any dial.
 *
 * PREFERENCE: a candidate with WATER in the seaward (art +x/+z) corner of
 * the margin ring wins — the "seaward profile" framing; if none is found in
 * the band the nearest hard-clear candidate is returned. Crossing/structure
 * margin quality is measured and reported on the result (soft — never a hard
 * gate, so the scan stays satisfiable on a waterPct-39 archipelago; the
 * crossing census is the "never raise caps without measuring" evidence).
 * A degenerate band falls back to a deterministic flat cell with ok=false.
 * Bounded (two passes over the band lattice) and one-shot (the caller caches
 * it per generation).
 *
 * @param {{theme:string, seed:number, arch?:object|null}} opts
 * @returns {VolcanoHeadland}
 */
export function findVolcanoHeadland(opts) {
  const theme = String((opts && opts.theme) || "");
  const seed = Math.floor(Number(opts && opts.seed)) || 0;
  const arch = (opts && opts.arch) || resolveArchitecture(theme, null);
  const skin = sandboxSkin(theme);
  const strata = (skin && skin.groundY) || null;

  const gyAt = (x, y) => (strata ? groundYAt(seed, x, y, strata) : 0);
  const bandAtCell = (x, y) => bandAt(seed, x, y, strata);
  const solidOpen = (x, y) =>
    DISTRICT_PRESETS.every((p) => !cellAt(seed, x, y, null, p, arch, null).solid);
  const hasStruct = (x, y) => specStructureAt(seed, x, y, arch) !== null;

  // HARD gate — the seat core: flat + dry + open under both presets.
  function coreClear(x, y) {
    const h = VOLCANO_HEADLAND_CORE.half;
    const gy = gyAt(x, y);
    if (!Number.isFinite(gy)) return false;
    for (let dy = -h; dy <= h; dy++) {
      for (let dx = -h; dx <= h; dx++) {
        if (gyAt(x + dx, y + dy) !== gy) return false;               // no floating base
        const b = bandAtCell(x + dx, y + dy);
        if (b === BAND.WATER || b === BAND.MAGMA) return false;      // dry, cool seat
        if (!solidOpen(x + dx, y + dy)) return false;                // no interpenetration
      }
    }
    return true;
  }

  // The seaward framing: WATER in the art +x/+z corner of the margin ring —
  // the headland faces open sea (the arena shore's SE corner DNA).
  function seawardFramed(x, y) {
    const { hw, hh, margin } = VOLCANO_HEADLAND_FOOTPRINT;
    for (let dy = hh - margin; dy <= hh + margin; dy++) {
      for (let dx = hw - margin; dx <= hw + margin; dx++) {
        if (dx <= 0 || dy <= 0) continue;                            // seaward corner only
        const onRing = Math.abs(dx) > hw - margin || Math.abs(dy) > hh - margin;
        if (!onRing) continue;
        if (bandAtCell(x + dx, y + dy) === BAND.WATER) return true;
      }
    }
    return false;
  }

  // Soft measurements (reported, never gates — sibling discipline).
  function crossingCellsAt(x, y) {
    const { hw, hh, margin } = VOLCANO_HEADLAND_FOOTPRINT;
    let n = 0;
    for (let dy = -(hh + margin); dy <= hh + margin; dy++) {
      for (let dx = -(hw + margin); dx <= hw + margin; dx++) {
        if (islandCrossing(seed, x + dx, y + dy, strata) !== 0) n++;
      }
    }
    return n;
  }
  function marginStructClear(x, y) {
    const m = VOLCANO_HEADLAND_FOOTPRINT.margin;
    for (let dx = -VOLCANO_HEADLAND_FOOTPRINT.hw - m; dx <= VOLCANO_HEADLAND_FOOTPRINT.hw + m; dx++) {
      for (let dz = -VOLCANO_HEADLAND_FOOTPRINT.hh - m; dz <= VOLCANO_HEADLAND_FOOTPRINT.hh + m; dz++) {
        if (hasStruct(x + dx, y + dz)) return false;
      }
    }
    return true;
  }

  const a0 = hash01(theme, seed);
  const { min: rMin, max: rMax } = VOLCANO_HEADLAND_RADIUS;

  // Chebyshev ring enumeration (same discipline as I5/#182): a candidate at
  function ringCell(R, t, offset) {
    const u = (((t + offset) % (8 * R)) + 8 * R) % (8 * R);
    if (u < 2 * R) return [-R + u, R];             // top edge
    if (u < 4 * R) return [R, R - (u - 2 * R)];    // right edge
    if (u < 6 * R) return [R - (u - 4 * R), -R];   // bottom edge
    return [-R, -R + (u - 6 * R)];                 // left edge
  }
  function scan(requireSeaward) {
    for (let R = rMin; R <= rMax; R++) {
      const offset = Math.floor(a0 * 8 * R);
      for (let t = 0; t < 8 * R; t++) {
        const cell = ringCell(R, t, offset);
        const x = cell[0], y = cell[1];
        if (!coreClear(x, y)) continue;
        if (requireSeaward && !seawardFramed(x, y)) continue;
        return {
          x, y, gy: gyAt(x, y), ok: true,
          reason: requireSeaward ? "framed" : "placed",
          seawardWater: requireSeaward,
          crossingCells: crossingCellsAt(x, y),
          structMarginClear: marginStructClear(x, y),
        };
      }
    }
    return null;
  }

  let res = scan(true);            // framed: hard-clear + seaward corner water
  if (!res) res = scan(false);     // nearest hard-clear candidate
  if (res) return res;

  // Degenerate band (should not happen on VOLCANO's outskirts): a
  // deterministic flat fallback so a landmark still exists. Relax the gate
  // to flat-only (sibling pattern).
  for (let R = rMin; R <= rMax; R++) {
    const offset = Math.floor(a0 * 8 * R);
    for (let t = 0; t < 8 * R; t++) {
      const cell = ringCell(R, t, offset);
      const x = cell[0], y = cell[1];
      const gy = gyAt(x, y);
      if (!Number.isFinite(gy)) continue;
      const h = VOLCANO_HEADLAND_CORE.half;
      let flat = true;
      for (let dy = -h; dy <= h && flat; dy++)
        for (let dx = -h; dx <= h && flat; dx++)
          if (gyAt(x + dx, y + dy) !== gy) flat = false;
      if (!flat) continue;
      return {
        x, y, gy, ok: false, reason: "fallback", seawardWater: false,
        crossingCells: crossingCellsAt(x, y),
        structMarginClear: marginStructClear(x, y),
      };
    }
  }
  // Last resort (unreachable for VOLCANO): a fixed cell at the band edge.
  return {
    x: rMin, y: 0, gy: gyAt(rMin, 0), ok: false, reason: "fallback", seawardWater: false,
    crossingCells: crossingCellsAt(rMin, 0), structMarginClear: false,
  };
}