// Deterministic chunked world for SANDBOX mode.
//
// The sandbox world is an infinite integer grid. Every cell's terrain is a
// pure function of (seed, x, y) — no borders, no wrap, no stored map. Chunk
// streaming is a *presentation* concern only: the chunk cache below decodes
// and caches terrain + district props per CHUNK×CHUNK block around the
// camera focus (issue #57: the view streams, not the worm) and evicts
// whatever falls behind, but the sensor path (game.js computeSensors v2 —
// isLethal/isPhaseable) reads the pure cellAt()/cellSolid()/cellBlocked()
// directly. That keeps the 12-dim sensor contract (worm#64) unchanged by
// streaming: sensors always see the same world the renderer will stream in,
// whether or not a chunk is cached.
//
// Determinism: hashCell uses 32-bit integer math only (Math.imul / xor /
// shifts), which is identical across platforms and JS engines — the same
// seed rebuilds the exact same world after any eviction or reload. hashCell
// itself lives in chronicle.js (worm#66) so terrain and chronicle share one
// mixer; this module re-exports it for existing callers.
//
// The World Scribe (worm#66) + World Mutation Ledger (worm#106): every terrain
// read takes an optional chronicle (createChronicle() instance) and an
// optional ledger (createWorldLedger() instance). The chronicle's overlay
// layer is now boulevards only — the destructive voxel piles (ruins,
// obelisks, billboards, reclamations, beacons) were retired in worm#106
// because they fought the authored architecture. The ledger layers the
// slot-based mutations instead: CONSTRUCT cells are solid terrain (sensors and
// renderer read the same profile by construction), DAMAGE/COLLAPSE/REPAIR
// reshape or clear them, COAT tints the ground. Both are part of the world
// function: same seed + same chronicle + same ledger ⇒ same world (chunk
// caches invalidate on chronicle/ledger rev bumps).
//
// Skins: terrain reads are theme-agnostic; the renderer paints them with the
// active theme's SANDBOX_SKINS template (data.js). The one per-theme terrain
// read is the OPTIONAL groundY elevation hook (groundYAt below) — flat themes
// read 0, so it is inert unless a skin ships a strata profile. Nothing here
// imports DOM, three.js, or the event bus — the bus stays the integration
// point for cluster logic.
//
// Architecture specs (worm#83): every world read takes an optional resolved
// architecture spec (architecture.js resolveArchitecture()). The spec decides
// the generated world's CONTENT — structure blueprints (footprint/height/
// facade), landmarks, prop mix, densities — so the generator never hardcodes
// world content. Absent spec ⇒ the DEFAULT spec, which reproduces the pre-#83
// world bit-identically (pinned by test/fixtures/legacy-world.json).
// Structures are permanent terrain: chronicle overlays layer on base terrain
// only (a structure cell is always solid — documented POC boundary). An
// obstacles district preset (worm#61) lays the street grid over the same spec
// world: avenue/plaza cells carve base blocks open, and a PROCEDURAL
// structure never stands on a street (its whole footprint yields — sensors
// and renderer agree by construction); authored placements are immune.

import { hashCell, overlayOf, OV } from './chronicle.js';
import { SAFE_RADIUS, structureAt as specStructureAt, propMixKind, defaultArchitecture, hasArchitecture } from './architecture.js';
import { COAT_CODE } from './world-ledger.js';   // worm#106: COAT wire codes for the chunk payload

// Local 0..1 clamp for the coat depth byte (world-ledger.js keeps its own).
const clamp01 = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
};

export { SAFE_RADIUS };   // owned by architecture.js (placement rule); re-exported for legacy callers

export { hashCell }; // single source of truth moved to chronicle.js (worm#66)

export const CHUNK = 8;          // cells per chunk side
// SAFE_RADIUS (spawn clearing) is owned by architecture.js — placement rules
// keep structures out of it — and re-exported above for legacy callers.
export const SAND_WIN = 72;      // streamed render window size in cells (issue #57: widened from 64 so the tapered horizon ring stays off-screen)
export const SAND_HALF = SAND_WIN >> 1;   // ±half around the camera focus (shared: renderer + weatherfx)
// Densities/prop mix are NOT here anymore (worm#83): they live in the resolved
// architecture spec (architecture.js) — DEFAULT keeps the legacy 6%/10% values.

// ---- District layer (worm#61) ---------------------------------------------
// `Obstacles: MAZE | CLEAR` wires into chunk structure/prop density:
//   MAZE  — denser cyber blocks: more solid cells, more props, sparser
//           (wider-spaced) avenue grid.
//   CLEAR — wider plazas/avenues: fewer blocks, fewer props, denser avenue
//           grid + more plaza pockets.
// The layer is OPT-IN: callers passing no usable `obstacles` (undefined/null/
// unknown string) get the byte-identical legacy base world, so the sensor
// contract (game.js isDanger/isPhaseable), the headless terrain ports and
// every pre-#61 test vector keep working untouched. All gates are 32-bit
// integer hashes — the district layout is as deterministic as the terrain.
const DISTRICTS = {
  MAZE:  { solidPct: 11, propPct: 14, avenueStep: 13, plazaPct: 2, ventPct: 12, pocketPct: 2 },
  CLEAR: { solidPct: 5,  propPct: 7,  avenueStep: 8,  plazaPct: 5, ventPct: 16, pocketPct: 4 },
};

// District cell codes (districtOf).
export const DIST = { NONE: 0, AVENUE: 1, PLAZA: 2 };
// District structure kinds (structureAt). Volumetric structures (billboard,
// monorail pylon) register in cellBlocked/phasingSegments so phasing always
// triggers the glitch-hologram effect; flush street furniture (steam-vent
// grate, lit-snow pocket) stays outside the phase zone — same precedent as
// floor studs (prop kind 2). Movement NEVER blocks on any of them: the
// sandbox stays 100% phase-through (only hitsBody kills).
export const ST = { NONE: 0, BILLBOARD: 1, MONORAIL_PYLON: 2, STEAM_VENT: 3, SNOW_POCKET: 4 };
// Monorail deck bitmask (monorailDeckAt): elevated track segments run along
// every third avenue line — X-running at y = k*AV (k ≡ 1 mod 3), Z-running
// at x = k*AV (k ≡ 2 mod 3). Both bits can set at a line crossing.
export const MONORAIL = { NONE: 0, X_LINE: 1, Z_LINE: 2 };

function districtPreset(obstacles) {
  return (obstacles && DISTRICTS[obstacles]) || null;
}
function fmod(n, m) { return ((n % m) + m) % m; }   // floor-mod (negative-safe)

/** True when the district layer is active for this obstacles value. */
export function districtActive(obstacles) { return districtPreset(obstacles) !== null; }

/** Avenue grid spacing for an obstacles value (0 = legacy world, no grid). */
export function avenueStep(obstacles) {
  const d = districtPreset(obstacles);
  return d ? d.avenueStep : 0;
}

/**
 * Merged spec-structure query (worm#83 × worm#61 × worm#106): the active
 * world function's structure profile covering cell (x, y), with the district
 * street grid respected. `ledger` (optional): the World Mutation Ledger — when
 * present it is the structure source (authored placements + slot-resolved
 * CONSTRUCT/DAMAGE/COLLAPSE/REPAIR state); absent ⇒ the pure procedural spec
 * scan (bit-identical legacy behavior). A PROCEDURAL structure whose footprint
 * touches an avenue/plaza cell yields entirely — a half-street tower reads
 * worse than a gap, and sensors/renderer stay in agreement by construction
 * (both read this). Authored placements (the CYBER downtown retention set)
 * carry `placed: true` and are immune: the spawn neighborhood is stable
 * regardless of the obstacles dial.
 */
export function archStructureAt(seed, x, y, obstacles, arch, ledger) {
  const a = arch || defaultArchitecture();
  const st = ledger && typeof ledger.structureAt === "function"
    ? ledger.structureAt(seed, a, x, y)
    : specStructureAt(seed, x, y, a);
  if (!st || st.placed) return st;
  if (!districtPreset(obstacles)) return st;
  // worm#55: the zen garden is an open, contemplative landscape — the urban
  // district grid (avenues/plazas) never suppresses garden structures, so the
  // pagoda landmark and the torii/lantern/tree kit always place. Isolation
  // contract: fires only when the resolved spec carries the garden layer
  // (garden.style === "zen"), so CYBER/MATRIX/ARCTIC keep street-yielding.
  if (a.volcano?.style === "archipelago" || a.garden?.style === "zen") return st;
  for (let fx = st.ax; fx < st.ax + st.fw; fx++) {
    for (let fy = st.ay; fy < st.ay + st.fh; fy++) {
      if (districtOf(seed, fx, fy, obstacles) !== DIST.NONE) return null;
    }
  }
  return st;
}

// Terrain for one cell. `solid` cells are district blocks the worm must
// avoid (they feed game.js isDanger); `variant` 0..3 shapes the block look.
// Cells inside the spawn safe zone are always open so a reset never traps —
// chronicle overlays never touch the zone either (pristine spawn).
// `chron` (optional, worm#66): World Scribe overlay mutations layered on the
// base terrain — worm#106: HIGH_SCORE boulevards are the only kind that still
// touches terrain (their trail cells open up as lit paths); the destructive
// codes (RUIN/OBELISK/BILLBOARD/BEACON/RECLAIM) are retired — their events
// stay in the log for lore, and world changes happen through the ledger.
// Absent chron ⇒ pure base world (unchanged behavior for all callers).
// `obstacles` (optional, worm#61): district density preset. With a usable
// preset the avenue/plaza grid carves solid cells back open (streets read
// clear to sensors and renderer alike). Block density: an active architecture
// spec owns the filler (basePct — sparse blocks between towers); without
// spec structures the preset's solidPct modulates the legacy lever instead.
// `arch` (optional, worm#83): resolved architecture spec. When the spec
// defines structures/landmarks, a cell covered by one is solid terrain (the
// generator reads the blueprint, never hardcodes it); `struct` carries the
// profile so the renderer can draw the tower. Structures are permanent —
// chron overlay codes do not carve them (documented POC boundary). Absent
// arch ⇒ DEFAULT spec, bit-identical to the pre-#83 world.
// `ledger` (optional, worm#106): World Mutation Ledger. When present, the
// structure source is the ledger (authored placements + slot-resolved
// CONSTRUCT/DAMAGE/COLLAPSE/REPAIR state) — a ledger-built cell is solid
// terrain like any block, and a COLLAPSED slot reads open again. Absent
// ledger ⇒ pure procedural structures (unchanged behavior for all callers).
export function cellAt(seed, x, y, chron, obstacles, arch, ledger) {
  if (Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS) return { solid: false, variant: 0, struct: null };
  const a = arch || defaultArchitecture();
  const d = districtPreset(obstacles);
  const h = hashCell(seed, x, y);
  const variant = (h >>> 8) & 3;
  // Spec structures (worm#83) + ledger mutations (worm#106) own their cells:
  // permanent solid terrain.
  const struct = archStructureAt(seed, x, y, obstacles, a, ledger);
  if (struct) return { solid: true, variant, struct };
  let solid = (h % 100) < (hasArchitecture(a) ? a.basePct : (d ? d.solidPct : a.basePct));
  // District carving (worm#61): avenue/plaza cells are open street corridors.
  if (d && districtOf(seed, x, y, obstacles) !== DIST.NONE) solid = false;
  if (chron) {
    // worm#106: boulevards are the only chronicle overlay that still touches
    // terrain — high-score trail cells open up as lit paths.
    const ov = overlayOf(chron, x, y, SAFE_RADIUS);
    if (ov && ov.code === OV.BOULEVARD) solid = false;
  }
  return { solid, variant, struct: null };
}

export function cellSolid(seed, x, y, chron, obstacles, arch, ledger) {
  return cellAt(seed, x, y, chron, obstacles, arch, ledger).solid;
}

// Strata band codes (issue #63 groundY hook, worm#55 Zen garden). One cell
// maps to exactly one band, so pond/terrace placement, bridge anchors and
// moss tinting can never disagree with the ground heights the tiles ride on.
//   BASE    — ordinary meadow/ground (the remaining cells)
//   WATER   — a koi-pond cell (the theme's `water` height; the renderer lays
//             a dark water slab + koi on it, rain ripples it)
//   TERRACE — a raised moss/earth bed (the theme's `terrace` height)
export const BAND = { BASE: 0, WATER: 1, TERRACE: 2, MAGMA: 3 };

// Deterministic 2D smooth value noise in [0, 1] on an integer lattice of step
// `scale`. Pure, allocation-free, seed-sensitive — turns per-cell strata bands
// into contiguous koi ponds, meandering streams, and stepped moss hills instead
// of 1x1 white-noise speckles.
function smoothLatticeNoise(seed, x, y, scale) {
  const gx = Math.floor(x / scale);
  const gy = Math.floor(y / scale);
  const tx = (x - gx * scale) / scale;
  const ty = (y - gy * scale) / scale;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const v00 = (hashCell(seed, gx, gy) & 0xffff) / 65535;
  const v10 = (hashCell(seed, gx + 1, gy) & 0xffff) / 65535;
  const v01 = (hashCell(seed, gx, gy + 1) & 0xffff) / 65535;
  const v11 = (hashCell(seed, gx + 1, gy + 1) & 0xffff) / 65535;
  const a = v00 + (v10 - v00) * sx;
  const b = v01 + (v11 - v01) * sx;
  return a + (b - a) * sy;
}

// Two-octave elevation field normalized through a logistic CDF so the spatial
// field is smooth (contiguous ponds & terraces) while its marginal distribution
// stays uniform in (0, 1) — waterPct and terracePct track their targets cleanly.
function gardenElevation01(seed, x, y) {
  const n1 = smoothLatticeNoise(seed ^ 0x2b71c5a3, x, y, 6);
  const n2 = smoothLatticeNoise(seed ^ 0x6c8e9cf5, x, y, 3);
  const v = n1 * 0.72 + n2 * 0.28;
  return 1 / (1 + Math.exp(-(v - 0.5) * 9.3));
}

// Per-cell strata band. `strata` is the active theme's SANDBOX_SKINS[theme]
// .groundY profile ({water, base, terrace, waterPct, terracePct}). Deterministic
// (integer hash, same seed => same bands) and presentation-only — sensors and
// collision keep reading cellAt/cellSolid/propAt unchanged. The spawn safe zone
// always reads BASE (flat, never a pond or a step edge), mirroring cellAt's
// "a reset never traps" rule. Themes without a profile read BASE everywhere.
// Water occupies the lowest elevation band and terrace the highest, so koi
// ponds are naturally ringed by flat meadow banks rather than abrupt cliffs.
export function bandAt(seed, x, y, strata) {
  if (!strata) return BAND.BASE;
  if (Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS) return BAND.BASE;
  const waterPct = strata.waterPct ?? 0;
  const terracePct = strata.terracePct ?? 0;
  if (strata.style === "archipelago") {
    // A long swell breaks into smaller coves; a separate contour cuts through dry land.
    const coast = smoothLatticeNoise(seed ^ 0x131d503, x, y, 10) * 72 +
      smoothLatticeNoise(seed ^ 0x15ca1d, x, y, 4) * 28;
    if (coast < waterPct) return BAND.WATER;
    if (Math.abs(smoothLatticeNoise(seed ^ 0xc41d, x, y, 7) - 0.5) < 0.021) return BAND.MAGMA;
    return coast >= 100 - terracePct ? BAND.TERRACE : BAND.BASE;
  }
  const e = gardenElevation01(seed, x, y) * 100;
  if (e < waterPct) return BAND.WATER;
  if (e >= 100 - terracePct) return BAND.TERRACE;
  return BAND.BASE;
}

// Per-cell elevation hook (issue #63 work item 3). `strata` is the active
// theme's SANDBOX_SKINS[theme].groundY profile ({water, base, terrace,
// waterPct, terracePct} — see data.js for the schema). Returns the cell's
// VISUAL ground height so a theme can build stepped voxel hills, ponds and
// terraces natively; the renderer rides ground, blocks, props, the worm and
// fruit on it. Deterministic like the rest of this module (integer hash,
// same seed => same terrain after any eviction). Themes without a profile
// read 0 everywhere — inert for flat themes by construction. The spawn safe
// zone always reads `base` (flat, never a step edge), mirroring cellAt's
// "a reset never traps" rule. Presentation-only: sensors/collision keep
// reading cellAt/cellSolid/propAt unchanged.
export function groundYAt(seed, x, y, strata) {
  if (!strata) return 0;
  const base = strata.base ?? 0;
  const band = bandAt(seed, x, y, strata);
  if (band === BAND.MAGMA) return strata.magma ?? base;
  if (band === BAND.WATER) return strata.water ?? base;
  if (band === BAND.TERRACE) return strata.terrace ?? base;
  return base;
}

// Taiko-bashi anchor (worm#55): a deterministic arched wooden footbridge over
// a koi-pond cell. Only WATER-band cells bordering dry land (a real crossing
// edge) can host one, and the hash gate keeps them sparse so ponds get a
// graceful crossing without clutter. Pure: same seed + strata => same bridges.
// Presentation-only like groundYAt — collision never reads it.
export function bridgeAt(seed, x, y, strata) {
  if (!strata || (strata.waterPct ?? 0) <= 0) return false;
  if (strata.style === "archipelago") return islandCrossing(seed, x, y, strata) !== 0;
  if (bandAt(seed, x, y, strata) !== BAND.WATER) return false;
  const bankX = bandAt(seed, x - 1, y, strata) !== BAND.WATER || bandAt(seed, x + 1, y, strata) !== BAND.WATER;
  const bankY = bandAt(seed, x, y - 1, strata) !== BAND.WATER || bandAt(seed, x, y + 1, strata) !== BAND.WATER;
  if (!bankX && !bankY) return false;
  return (hashCell(seed ^ 0x5a17e9b3, x, y) % 100) < 12;
}

/** Signed axis (1 = east, -1 = south) for a short bank-to-bank crossing. */
export function islandCrossing(seed, x, y, strata) {
  if (strata?.style !== "archipelago" || Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS + 2 ||
      hashCell(seed ^ 0x63b89, x, y) % 9 !== 0) return 0;
  const b = bandAt(seed, x, y, strata);
  if (b !== BAND.MAGMA && b !== BAND.WATER) return 0;
  if (groundYAt(seed,x-2,y,strata) >= 0 && groundYAt(seed,x+2,y,strata) >= 0) return 1;
  if (groundYAt(seed,x,y-2,strata) >= 0 && groundYAt(seed,x,y+2,strata) >= 0) return -1;
  return 0;
}

// Decor prop for one open cell. kind: 0 none, 1 neon pylon (glow),
// 2 floor stud (glow), 3 low slab (solid-looking decor). `tint` 0..3 and
// `h` 0..1 (rounded to a byte) vary look/height deterministically. Which
// kinds appear and how densely is spec data (worm#83): props.pct + props.mix
// (cumulative percent per kind) + props.heightScale — an active spec owns
// prop content and density; without one an obstacles preset (worm#61) shifts
// density with its propPct over the legacy kind mix (DEFAULT's mix reproduces
// that mix exactly). Solid cells (worm#83 towers, worm#106 ledger-built
// structures) carry no props; district street cells (avenues/plazas) carry
// none either — streets stay clear.
export function propAt(seed, x, y, chron, obstacles, arch, ledger) {
  if (cellSolid(seed, x, y, chron, obstacles, arch, ledger)) return { kind: 0, tint: 0, h: 0 };
  const d = districtPreset(obstacles);
  if (d && districtOf(seed, x, y, obstacles) !== DIST.NONE) return { kind: 0, tint: 0, h: 0 };
  const a = arch || defaultArchitecture();
  const h = hashCell((seed | 0) ^ a.props.salt, x, y);
  const r = h % 100;
  const tint = (h >>> 8) & 3;
  const hv = ((h >>> 10) & 255) / 255;
  if (r >= (hasArchitecture(a) ? a.props.pct : (d ? d.propPct : a.props.pct))) return { kind: 0, tint, h: hv };
  const spec = hasArchitecture(a);
  const kind = spec ? propMixKind(r, a.props.mix) : (r < 4 ? 1 : r < 7 ? 2 : 3);
  return { kind, tint, h: spec ? hv * a.props.heightScale : hv };
}

// ---- District layer queries (worm#61) --------------------------------------
// Pure functions of (seed, x, y) + the obstacles preset — sensors, food
// placement, phasing and the renderer all read the same layout. Monorail
// line membership is shared by the deck and pylon gates so the column and
// the track it carries can never disagree.
function monorailXLine(y, av) { return fmod(y, av) === 0 && fmod(Math.floor(y / av), 3) === 1; }
function monorailZLine(x, av) { return fmod(x, av) === 0 && fmod(Math.floor(x / av), 3) === 2; }

/**
 * District cell code for one cell. AVENUE: on the avenue grid (x ≡ 0 or
 * y ≡ 0 mod avenueStep) — the open street corridors the district lines.
 * PLAZA: a hash-gated pocket one step off the grid. Legacy world (no usable
 * preset) => DIST.NONE everywhere.
 */
export function districtOf(seed, x, y, obstacles) {
  const d = districtPreset(obstacles);
  if (!d) return DIST.NONE;
  const av = d.avenueStep;
  if (fmod(x, av) === 0 || fmod(y, av) === 0) return DIST.AVENUE;
  const fx = fmod(x, av), fy = fmod(y, av);
  if (fx === 1 || fx === av - 1 || fy === 1 || fy === av - 1) {
    if ((hashCell(seed ^ 0x71a2c9, x, y) % 100) < d.plazaPct) return DIST.PLAZA;
  }
  return DIST.NONE;
}

/**
 * Monorail deck bitmask for one cell: elevated track segments along every
 * third avenue line (X-running y = k*AV, k ≡ 1 mod 3; Z-running x = k*AV,
 * k ≡ 2 mod 3). The renderer instances a deck slab per line cell; support
 * pylons land every fourth cell (structureAt MONORAIL_PYLON).
 */
export function monorailDeckAt(x, y, obstacles) {
  const d = districtPreset(obstacles);
  if (!d) return MONORAIL.NONE;
  let m = MONORAIL.NONE;
  if (monorailXLine(y, d.avenueStep)) m |= MONORAIL.X_LINE;
  if (monorailZLine(x, d.avenueStep)) m |= MONORAIL.Z_LINE;
  return m;
}

/**
 * District structure for one cell. Deterministic from (seed, x, y) + the
 * obstacles preset. Cells already owned by something else stay owned: the
 * spawn safe zone (pristine spawn), chronicle overlay cells (the overlay
 * structure draws there) and solid cells (towers/ruins/obelisks).
 * Kinds: ST.BILLBOARD — one deterministic slot cell per chunk on ordinary
 * open ground; ST.MONORAIL_PYLON — track support every fourth cell of an
 * elevated line; ST.STEAM_VENT — flush street grate on avenue cells;
 * ST.SNOW_POCKET — lit-snow drift over plazas and ordinary open ground.
 * `arch` (optional, worm#83): the live architecture spec, so the solid/prop
 * gates read the same world the sensors do. `ledger` (optional, worm#106):
 * the World Mutation Ledger, threaded into the solid/prop gates.
 */
export function structureAt(seed, x, y, chron, obstacles, arch, ledger) {
  const d = districtPreset(obstacles);
  if (!d) return ST.NONE;
  // worm#55: the open zen garden carries no urban district furniture — no
  // billboards, monorail pylons, steam vents or snow pockets bleed into it.
  // Returning NONE here also keeps cellBlocked honest (no invisible blockers
  // and no phantom phasing glitches on empty garden cells). Same isolation
  // contract as archStructureAt: only the garden-style spec opts out.
  if (arch?.volcano?.style === "archipelago" || arch?.garden?.style === "zen") return ST.NONE;
  if (Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS) return ST.NONE;
  if (chron && overlayOf(chron, x, y, SAFE_RADIUS)) return ST.NONE;
  if (cellSolid(seed, x, y, chron, obstacles, arch, ledger)) return ST.NONE;
  if (districtOf(seed, x, y, obstacles) === DIST.AVENUE) {
    const av = d.avenueStep;
    if ((monorailXLine(y, av) && fmod(x, 4) === 0) || (monorailZLine(x, av) && fmod(y, 4) === 0)) {
      return ST.MONORAIL_PYLON;
    }
    if ((hashCell(seed ^ 0x5eed1a7, x, y) % 100) < d.ventPct) return ST.STEAM_VENT;
    return ST.NONE;
  }
  // Chunk billboard: one deterministic slot cell per chunk (hash of the
  // chunk coords), claimed only when it lands on ordinary open ground with
  // no base prop — towers/streets/ledger structures always win their cell.
  const ccx = Math.floor(x / CHUNK), ccy = Math.floor(y / CHUNK);
  const hc = hashCell(seed ^ 0x3c9b41d, ccx, ccy);
  if (x === ccx * CHUNK + (hc & (CHUNK - 1)) && y === ccy * CHUNK + ((hc >>> 8) & (CHUNK - 1))) {
    if (districtOf(seed, x, y, obstacles) === DIST.NONE && propAt(seed, x, y, chron, obstacles, arch, ledger).kind === 0) {
      return ST.BILLBOARD;
    }
  }
  if ((hashCell(seed ^ 0x5b0c12, x, y) % 100) < d.pocketPct) return ST.SNOW_POCKET;
  return ST.NONE;
}

/**
 * Deterministic district-tower profile for a solid cell (worm#61): the tier
 * drives height/width — low-rise (0.95-2.15), mid-rise (2.65-4.35),
 * high-rise (4.75-7.25). `tall` flags the cutaway-eligible range (h >= 2.5):
 * tall towers overlapping the worm fade to holographic opacity so they never
 * blind the camera. Pure hash of (seed, x, y) — no obstacles dependency.
 */
export function towerAt(seed, x, y) {
  const h2 = hashCell(seed ^ 0x2f6e1d7, x, y);
  const tier = h2 % 10;
  const h = tier < 5 ? 0.95 + tier * 0.3
          : tier < 8 ? 2.65 + (tier - 5) * 0.85
          :            4.75 + (tier - 8) * 1.25;
  const w = tier < 5 ? 0.88 - tier * 0.02
          : tier < 8 ? 0.76 - (tier - 5) * 0.04
          :            0.62 - (tier - 8) * 0.03;
  return { tier, h, w, tall: h >= 2.5, h2 };
}

// Phase-zone cells: district blocks (solid) plus cell-occupying props —
// neon pylons (kind 1) and low slabs (kind 3) — plus the volumetric district
// structures (worm#61: chunk billboards, monorail pylons), so phasing always
// triggers the glitch-hologram effect. Floor studs (kind 2) are flush floor
// lights and stay outside the zone, and so do the flush street furniture of
// the district layer (steam vents, lit-snow pockets). The worm PHASES THROUGH
// all of these cells (the renderer sells it with a themed glitch-hologram
// effect — see SANDBOX_SKINS.phase); movement never blocks on them. Sensors
// keep reading cellAt/cellSolid/propAt unchanged; food spawning avoids the
// zone.
// `chron` (optional, worm#66): chronicle mutations count as terrain — a
// boulevard cell food can spawn on (worm#106: boulevards are the only
// chronicle overlay left).
// `obstacles` (optional, worm#61): district density preset — with it, the
// district structures join the phase zone. `arch` (optional, worm#83): spec
// structures are solid cells, inherited via cellSolid like any block.
// `ledger` (optional, worm#106): ledger-built structures are solid cells,
// inherited via cellSolid like any block.
export function cellBlocked(seed, x, y, chron, obstacles, arch, ledger) {
  if (cellSolid(seed, x, y, chron, obstacles, arch, ledger)) return true;
  if (chron) {
    const ov = overlayOf(chron, x, y, SAFE_RADIUS);
    // Cleared cells (boulevard) are open ground: the overlay structure
    // suppresses the base decor visually, so sensors must not see a phantom
    // blocker there either.
    if (ov && ov.code === OV.BOULEVARD) return false;
  }
  const k = propAt(seed, x, y, chron, obstacles, arch, ledger).kind;
  if (k === 1 || k === 3) return true;
  const s = structureAt(seed, x, y, chron, obstacles, arch, ledger);
  return s === ST.BILLBOARD || s === ST.MONORAIL_PYLON;
}

/**
 * Phase-zone membership: indices of worm segments currently standing on
 * phase-zone cells (see cellBlocked). Writes into `out` (reused array) so
 * per-frame callers stay allocation-free. Pure: same seed + worm (+ chron)
 * => same indices, whether or not chunks are cached.
 * @param {number} seed
 * @param {{x:number, y:number}[]} worm
 * @param {number[]} [out]
 * @param {object} [chron]
 * @param {string} [obstacles] worm#61: district density preset
 * @param {object} [arch] resolved architecture spec (worm#83)
 * @param {object} [ledger] World Mutation Ledger (worm#106)
 * @returns {number[]}
 */
export function phasingSegments(seed, worm, out, chron, obstacles, arch, ledger) {
  const res = out || [];
  res.length = 0;
  for (let i = 0; i < worm.length; i++) {
    if (cellBlocked(seed, worm[i].x, worm[i].y, chron, obstacles, arch, ledger)) res.push(i);
  }
  return res;
}

/**
 * Bounded chunk cache around a moving focus point.
 *
 * `ensure(hx, hy)` decodes every chunk within `radius` of the focus chunk
 * (memoized) and evicts chunks beyond radius+1, so memory stays bounded no
 * matter how far the worm roams. `chunksInRect` yields the cached chunks
 * overlapping a world-space rectangle for the renderer to instance. Chunk
 * payloads are decoded once and identical on regeneration (pure hashes), so
 * evict-then-return rebuilds the exact same terrain.
 *
 * `chron` (optional, worm#66): World Scribe chronicle. Chunk payloads carry
 * the per-cell overlay layer (code/height/tint/flags) alongside terrain, and
 * the whole cache invalidates when the chronicle rev bumps — a new milestone
 * re-decodes the streamed chunks with its mutation layered in, and the
 * evict-then-return determinism property still holds (same chronicle rev ⇒
 * same payload).
 *
 * `obstacles` (optional, worm#61): district density preset. The payload's
 * solid/prop layers decode through the district-aware cell functions, so a
 * streamed chunk always matches what the sensors read for the same setting
 * (rebuild the stream when the setting flips — the renderer does).
 * `arch` (optional, worm#83): resolved architecture spec — spec structures
 * are solid cells in the payload like any block (the struct profile itself
 * is read per-cell by the renderer from the same world function).
 * `ledger` (optional, worm#106): World Mutation Ledger — the payload carries
 * a per-cell COAT layer (surface code + depth byte) alongside terrain, and
 * the whole cache re-decodes when the ledger rev bumps. Ledger mutations are
 * sparse (per death / weather threshold) and each affects one 8×8 slot, so a
 * full re-decode of the ≤121 cached chunks is cheaper than a surgical diff —
 * same cost class as a theme switch.
 */
export function createChunkStream(seed, radius = 4, chron = null, obstacles = null, arch = null, ledger = null) {
  /** @type {Map<string, {cx:number, cy:number, solid:Uint8Array, variant:Uint8Array, props:Int8Array, propTint:Uint8Array, propH:Uint8Array, overlay:Uint8Array, ovH:Uint8Array, ovTint:Uint8Array, ovFlags:Uint8Array, coat:Uint8Array, coatAmt:Uint8Array}>} */
  const chunks = new Map();
  let generated = 0, evicted = 0, redecoded = 0;
  let lastCX = NaN, lastCY = NaN;
  const archId = arch ? arch.id : "DEFAULT";
  let seenRev = chron && typeof chron.rev === "function" ? chron.rev() : -1;
  let seenLedgerRev = ledger && typeof ledger.rev === "function" ? ledger.rev() : -1;
  /** @type {Map<string, string>} */
  let prevOvSig = new Map();
  /** @type {Set<string>} */
  const dirtyChunks = new Set();
  const key = (cx, cy) => cx + ":" + cy;

  function ovSig(d) {
    return d.code + ":" + (d.gh || 0) + ":" + (d.id || "");
  }

  function snapshotOverlays() {
    prevOvSig.clear();
    if (!chron || typeof chron.overlayIndex !== "function") return;
    const idx = chron.overlayIndex(SAFE_RADIUS);
    for (const [cellK, d] of idx) prevOvSig.set(cellK, ovSig(d));
  }
  snapshotOverlays();

  // Surgical chronicle invalidation: when rev bumps, diff the overlay index
  // against our last snapshot and drop ONLY chunks whose winning overlay
  // actually changed (instead of clearing all 81-121 cached chunks).
  function maybeInvalidate() {
    // worm#106: ledger mutations reshape slot terrain + coats; a rev bump
    // re-decodes everything (sparse mutations, cheap full rebuild). Counted
    // as redecoded like the surgical path — every loaded chunk goes away.
    if (ledger && typeof ledger.rev === "function") {
      const lr = ledger.rev();
      if (lr !== seenLedgerRev) {
        seenLedgerRev = lr;
        redecoded += chunks.size;
        chunks.clear();
        lastCX = NaN; lastCY = NaN;
      }
    }
    if (!chron || typeof chron.rev !== "function") return;
    const r = chron.rev();
    if (r === seenRev) return;
    seenRev = r;
    if (typeof chron.overlayIndex !== "function") {
      chunks.clear();
      lastCX = NaN; lastCY = NaN;
      return;
    }
    const idx = chron.overlayIndex(SAFE_RADIUS);
    const affected = new Set();
    const markCell = (cellK) => {
      const sep = cellK.indexOf(":");
      if (sep < 0) return;
      const cx = Math.floor(Number(cellK.slice(0, sep)) / CHUNK);
      const cy = Math.floor(Number(cellK.slice(sep + 1)) / CHUNK);
      affected.add(key(cx, cy));
    };
    for (const [cellK, d] of idx) {
      const sig = ovSig(d);
      if (prevOvSig.get(cellK) !== sig) markCell(cellK);
    }
    for (const cellK of prevOvSig.keys()) {
      if (!idx.has(cellK)) markCell(cellK);
    }
    prevOvSig.clear();
    for (const [cellK, d] of idx) prevOvSig.set(cellK, ovSig(d));
    for (const ck of affected) {
      dirtyChunks.add(ck);
      if (chunks.delete(ck)) {
        redecoded++;
        lastCX = NaN; lastCY = NaN;
      }
    }
  }

  function makeChunk(cx, cy) {
    const solid = new Uint8Array(CHUNK * CHUNK);
    const variant = new Uint8Array(CHUNK * CHUNK);
    const props = new Int8Array(CHUNK * CHUNK);
    const propTint = new Uint8Array(CHUNK * CHUNK);
    const propH = new Uint8Array(CHUNK * CHUNK);
    const overlay = new Uint8Array(CHUNK * CHUNK);
    const ovH = new Uint8Array(CHUNK * CHUNK);
    const ovTint = new Uint8Array(CHUNK * CHUNK);
    const ovFlags = new Uint8Array(CHUNK * CHUNK);
    const coat = new Uint8Array(CHUNK * CHUNK);      // worm#106: COAT_CODE per cell (0 = none)
    const coatAmt = new Uint8Array(CHUNK * CHUNK);   // worm#106: coat depth × 255
    for (let ly = 0; ly < CHUNK; ly++) {
      for (let lx = 0; lx < CHUNK; lx++) {
        const x = cx * CHUNK + lx, y = cy * CHUNK + ly, i = ly * CHUNK + lx;
        const c = cellAt(seed, x, y, chron, obstacles, arch, ledger);
        solid[i] = c.solid ? 1 : 0;
        variant[i] = c.variant;
        const p = propAt(seed, x, y, chron, obstacles, arch, ledger);
        props[i] = p.kind;
        propTint[i] = p.tint;
        propH[i] = Math.round(p.h * 255);
        const ov = chron ? overlayOf(chron, x, y, SAFE_RADIUS) : null;
        if (ov) {
          overlay[i] = ov.code;
          ovH[i] = Math.round(ov.h * 255);
          ovTint[i] = ov.tint;
          ovFlags[i] = ov.flags;
        }
        if (ledger && typeof ledger.coatAt === "function") {
          const ct = ledger.coatAt(seed, arch, x, y);
          if (ct) {
            coat[i] = COAT_CODE[ct.surface] || 0;
            coatAmt[i] = Math.round(clamp01(ct.depth) * 255);
          }
        }
      }
    }
    generated++;
    return { cx, cy, solid, variant, props, propTint, propH, overlay, ovH, ovTint, ovFlags, coat, coatAmt };
  }

  function chunkAt(cx, cy) {
    const k = key(cx, cy);
    let c = chunks.get(k);
    if (!c) { c = makeChunk(cx, cy); chunks.set(k, c); }
    return c;
  }

  function stats() {
    return { loaded: chunks.size, generated, evicted, redecoded, dirty: dirtyChunks.size, radius, arch: archId };
  }

  return {
    seed,
    radius,
    /** Stream chunks in around (hx, hy); evict distant ones. Cheap no-op when the focus chunk is unchanged. */
    ensure(hx, hy) {
      maybeInvalidate();
      const ccx = Math.floor(hx / CHUNK), ccy = Math.floor(hy / CHUNK);
      if (ccx === lastCX && ccy === lastCY) return stats();
      lastCX = ccx; lastCY = ccy;
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) chunkAt(ccx + dx, ccy + dy);
      }
      const lim = radius + 1;
      for (const [k, c] of chunks) {
        if (Math.abs(c.cx - ccx) > lim || Math.abs(c.cy - ccy) > lim) {
          chunks.delete(k);
          evicted++;
        }
      }
      return stats();
    },
    /** True if any chronicle-dirty chunk overlaps [x0, x0+w) × [y0, y0+h); clears dirty set. */
    touchedInRect(x0, y0, w, h) {
      maybeInvalidate();
      if (dirtyChunks.size === 0) return false;
      const cx0 = Math.floor(x0 / CHUNK), cx1 = Math.floor((x0 + w - 1) / CHUNK);
      const cy0 = Math.floor(y0 / CHUNK), cy1 = Math.floor((y0 + h - 1) / CHUNK);
      let hit = false;
      for (let cy = cy0; cy <= cy1 && !hit; cy++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          if (dirtyChunks.has(key(cx, cy))) { hit = true; break; }
        }
      }
      dirtyChunks.clear();
      return hit;
    },
    /** Cached chunks overlapping the world-space rect [x0, x0+w) × [y0, y0+h). */
    chunksInRect(x0, y0, w, h) {
      maybeInvalidate();
      const out = [];
      const cx0 = Math.floor(x0 / CHUNK), cx1 = Math.floor((x0 + w - 1) / CHUNK);
      const cy0 = Math.floor(y0 / CHUNK), cy1 = Math.floor((y0 + h - 1) / CHUNK);
      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const c = chunks.get(key(cx, cy));
          if (c) out.push(c);
        }
      }
      return out;
    },
    stats() {
      return stats();
    },
  };
}

// ---- Reactive floor field (issue #62) ----------------------------------
// World-coordinate ring buffer for the sandbox's reactive floor: slither
// trails, eat/death ripples and weather-landing residue all tint the
// streamed sandGround tiles through it, identically to the arena's
// trailEnergy/ripple/resKind fields — but indexed by WORLD cell on a
// 64×64 torus (`((x & 63) << 6) | (y & 63)`) instead of the arena's
// bounded board, so an infinite world needs no unbounded map. Cells 64
// apart alias by design (the render window is 72 cells wide; the far
// taper hides the seam). Everything is preallocated typed arrays plus a
// fixed ripple pool: deposit/decay/update are allocation-free per frame.

export const TRAIL_MOD = 64;                  // torus side, in cells
export const TRAIL_N = TRAIL_MOD * TRAIL_MOD; // 4096 slots
const TRAIL_DECAY_S = 0.22;                   // arena trail decay constant
const TRAIL_FLOOR = 0.004;                    // arena decay cutoff
const RIP_MAX = 16;                           // pooled ripple slots (wrap = oldest overwritten)
const RIP_MS = 90;                            // ms per expanding ring (arena math)
const RIP_MAXR = 5;                           // rings before a ripple dies (arena math)

// Residue kind ids + decay lifetimes — mirror weatherfx.js's arena decal
// table (T_WET..T_SCORCH / LIFE) so both floors age residue identically.
// "ember" is deliberately absent: it is a transient settle glow, not a
// tile residue (the arena TYPE_BY_NAME excludes it too).
export const RES_BY_NAME = { wet: 1, snow: 2, lava: 3, ash: 4, petals: 5, scorch: 6 };
export const RES_LIFE = [0, 34, 52, 44, 40, 36, 58];

/** Torus slot for world cell (x, y). Negative coords wrap via two's-complement &. */
export function trailIndex(x, y) {
  return ((x & 63) << 6) | (y & 63);
}

/**
 * Create the reactive floor field. Pure data + math (no DOM/three): the
 * renderer reads energyAt/resKindAt/resAmtAt per tile and paints; the
 * weather rig deposits residue on particle landings; burst() queues
 * eat/death ripples.
 */
export function createTrailField() {
  const energy = new Float32Array(TRAIL_N);
  const resKind = new Uint8Array(TRAIL_N);
  const resAmt = new Float32Array(TRAIL_N);
  // Fixed ripple pool — slots are reused round-robin, so even the event
  // path (eat/death/reactive bursts) allocates nothing.
  const ripples = Array.from({ length: RIP_MAX }, () => ({ on: false, x: 0, y: 0, t: 0 }));
  let ripCursor = 0;
  let scan = false;   // an energy/residue decay scan is owed next update

  function addEnergy(x, y, e) {
    const i = trailIndex(x, y);
    if (e > energy[i]) energy[i] = e;
  }

  return {
    /** Slither trail under the head: unconditional 1 (arena parity). */
    deposit(x, y) {
      energy[trailIndex(x, y)] = 1;
      scan = true;
    },
    /** Eat/death shockwave: expands as a square wavefront (arena math). */
    ripple(x, y, ts) {
      const r = ripples[ripCursor];
      ripCursor = (ripCursor + 1) % RIP_MAX;
      r.on = true; r.x = x; r.y = y; r.t = ts;
    },
    /**
     * Weather residue deposit — arena accumulation semantics: a new kind
     * over the old adds 0.34, the same kind adds 0.13, both capped at 1;
     * the amount carries across kind switches. Unknown names (ember) are
     * ignored.
     */
    depositResidue(x, y, name) {
      const t = RES_BY_NAME[name] || 0;
      if (!t) return;
      const i = trailIndex(x, y);
      if (resKind[i] !== t) { resKind[i] = t; resAmt[i] = Math.min(1, resAmt[i] + 0.34); }
      else resAmt[i] = Math.min(1, resAmt[i] + 0.13);
      scan = true;
    },
    energyAt(x, y) { return energy[trailIndex(x, y)]; },
    resKindAt(x, y) { return resKind[trailIndex(x, y)]; },
    resAmtAt(x, y) { return resAmt[trailIndex(x, y)]; },
    /**
     * Advance ripples, then decay energy + residue. Returns true while
     * anything is alive — the renderer re-shades only then, plus one
     * trailing pass that clears the last tint. Idle fields skip the
     * 4096-cell scan entirely (only the ripple slots are polled).
     */
    update(ts, dt) {
      let active = false;
      for (let i = 0; i < RIP_MAX; i++) {
        const r = ripples[i];
        if (!r.on) continue;
        active = true;
        const rad = (ts - r.t) / RIP_MS;
        if (rad > RIP_MAXR) { r.on = false; continue; }
        const ring = Math.max(1, Math.floor(rad));
        const e = 1 - rad / RIP_MAXR;
        for (let dy = -ring; dy <= ring; dy++) {
          for (let dx = -ring; dx <= ring; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
            addEnergy(r.x + dx, r.y + dy, e);
          }
        }
      }
      if (active || scan) {
        const f = Math.exp(-dt / TRAIL_DECAY_S);
        let any = active;
        for (let i = 0; i < TRAIL_N; i++) {
          const e = energy[i];
          if (e > 0) {
            // Arena decay: multiply while above the floor, snap to zero at
            // or below it. `any` tracks ne > 0 (not > floor) so a cell that
            // decays just past the floor still gets its final zeroing pass.
            const ne = e > TRAIL_FLOOR ? e * f : 0;
            energy[i] = ne;
            if (ne > 0) any = true;
          }
          const k = resKind[i];
          if (k) {
            const na = resAmt[i] - dt / RES_LIFE[k];
            if (na <= 0) { resKind[i] = 0; resAmt[i] = 0; }
            else { resAmt[i] = na; any = true; }
          }
        }
        scan = any;
      }
      return active || scan;
    },
    /** Debug snapshot (allocation fine outside the hot path). */
    stats() {
      let energyCells = 0, residueCells = 0, on = 0;
      for (let i = 0; i < TRAIL_N; i++) {
        if (energy[i] > 0.01) energyCells++;
        if (resKind[i]) residueCells++;
      }
      for (let i = 0; i < RIP_MAX; i++) if (ripples[i].on) on++;
      return { energyCells, residueCells, ripples: on };
    },
  };
}
