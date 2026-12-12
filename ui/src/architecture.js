// Per-world architecture specs (worm#83 POC).
//
// The chunk generator (sandbox.js) consumes a RESOLVED architecture spec; no
// world content (which structures exist, how tall, how dense, which props) is
// hardcoded in the generator. A spec is pure data:
//
//   slot         — district slot size in cells. Structures/landmarks anchor one
//                  per slot (a slot holds at most one structure), so footprints
//                  never overlap across slots and every cell's structure is a
//                  pure function of its slot's hash.
//   salt         — hash salt for the slot/structure layer (independent of the
//                  base-terrain hash, so the two layers don't correlate).
//   landmarkPct  — % of slots that carry a landmark (checked first, rare).
//   structurePct — % of the REMAINING slots that carry a structure blueprint.
//   basePct      — % of open (non-structure) cells that carry a base block —
//                  the sparse filler between towers (legacy SOLID_PCT lever).
//   structures   — structure blueprints (weighted): footprint options, height
//                  range, tier count, facade style.
//   landmarks    — rare distinctive blueprints (weighted), optionally beacons.
//   props        — decor prop set on open cells: { salt, pct, mix, heightScale }.
//
// resolveArchitecture(themeId, override) merges an override over the theme's
// default spec over ARCH_REGISTRY.DEFAULT and NORMALIZES every field, so the
// generator only ever reads complete, clamped data — a partial override spec
// can never crash or under-define the world.
//
// Determinism: every decision is a pure function of (seed, slot coords, spec)
// via hashCell (32-bit integer math, identical across engines). Same seed +
// same spec ⇒ same world, whether or not chunks are cached.
//
// The DEFAULT spec reproduces the pre-#83 world bit-identically: no structures
// (structureAt always null) and basePct/props matching the legacy constants,
// so the generic district is just "a spec with no architecture". Pinned by
// test/fixtures/legacy-world.json.

import { hashCell } from "./chronicle.js";

// Spawn clearing: Chebyshev radius around (0,0) that stays open so a reset
// never traps the worm. Owned by the placement rules — no structure/landmark
// footprint may intersect it (slotPlan rejects such plans), so sensors and
// renderer agree by construction. sandbox.js re-exports it for legacy callers.
export const SAFE_RADIUS = 3;

// Does the footprint rectangle [ax, ax+fw-1] × [ay, ay+fh-1] intersect the
// spawn clearing square [-R, R]²?
function hitsSafeZone(ax, ay, fw, fh) {
  return ax <= SAFE_RADIUS && ax + fw - 1 >= -SAFE_RADIUS
    && ay <= SAFE_RADIUS && ay + fh - 1 >= -SAFE_RADIUS;
}

// ---------------------------------------------------------------------------
// Spec factory: fill a partial spec with DEFAULT-derived fields so callers
// (and overrides) only spell out what they change.
// ---------------------------------------------------------------------------
const DEFAULT_SPEC = {
  id: "DEFAULT",
  slot: 1,                 // per-cell placement (no district grouping)
  salt: 0,
  landmarkPct: 0,
  structurePct: 0,
  basePct: 6,              // legacy SOLID_PCT
  structures: [],          // no architecture layer ⇒ structureAt always null
  landmarks: [],
  cityLife: null,          // opt-in city-life layer (ONLY CYBER ships cyber-tokyo; other themes stay clean)
  garden: null,            // opt-in zen-garden layer (ONLY GARDEN ships zen; other themes stay clean)
  props: { salt: 0x5f3a7c11, pct: 10, mix: [[1, 4], [2, 7], [3, 10]], heightScale: 1 },
};

// A structure/landmark blueprint. footprints are [w,h] cell options (clamped to
// the slot at resolve time); height is a continuous range in world units; tiers
// is an inclusive [min,max] setback count; facades is the style pool the
// renderer reads (strips/grid/spire/plain).
function bp(id, footprints, hMin, hMax, tiers, facades, weight, beacon) {
  return { id, footprints, hMin, hMax, tiers, facades, weight, beacon: !!beacon };
}

export const ARCH_REGISTRY = {
  // CYBER — the proof case (worm#83): tiered neon towers, a tall data-spire
  // landmark, dense neon props. Tall slim footprints + high tier counts read as
  // a vertical cyber-city; the spire is unmistakable on the horizon.
  CYBER: {
    id: "CYBER",
    slot: 4,
    salt: 0x1f2e3d4c,
    landmarkPct: 3,
    structurePct: 65,
    basePct: 2,
    structures: [
      bp("tier-tower", [[2, 2], [2, 3], [3, 2], [3, 3]], 4.0, 9.5, [2, 4], ["strips", "grid"], 5),
      bp("slab-tower", [[2, 2], [3, 3]], 3.0, 6.5, [2, 3], ["grid"], 3),
      bp("needle", [[2, 2]], 6.5, 13.5, [4, 6], ["strips"], 2),
      bp("low-rise", [[2, 2], [3, 2]], 1.4, 2.8, [1, 2], ["grid", "plain"], 4),
    ],
    landmarks: [
      bp("data-spire", [[2, 2]], 11.0, 16.0, [4, 5], ["spire"], 1, true),
    ],
    // Downtown retention set (worm#83): main's hand-built arena skyline
    // (decor/cyber.js tower list) ported to authored placements — fixed
    // anchors, seed-independent, immune to the obstacles dial. Heights >= 7
    // ride the data-spire blueprint (spire facade + beacon); the rest tier or
    // slab down. Procedural towers generate around the core.
    placements: [
      { ax: -16, ay: -14, bp: "data-spire", h: 9 },
      { ax: -20, ay: -9, bp: "tier-tower", h: 6 },
      { ax: -13, ay: -19, bp: "data-spire", h: 12 },   // main's tallest tower
      { ax: -22, ay: -17, bp: "data-spire", h: 8 },
      { ax: 15, ay: -16, bp: "data-spire", h: 7 },
      { ax: -17, ay: 12, bp: "tier-tower", h: 5 },
      { ax: 16, ay: 12, bp: "slab-tower", h: 4.5 },
      { ax: -8, ay: -19, bp: "data-spire", h: 7.5 },
      { ax: 19, ay: -13, bp: "tier-tower", h: 6 },
      { ax: -21, ay: 4, bp: "tier-tower", h: 5.5 },
    ],
    // CYBER-only city-life layer (strictly isolated from every other theme):
    // Tokyo/Shibuya street life, neon torii gates, purple-vs-yellow neighborhood
    // window zoning, rooftop & subway pedestrians, monorail trains, cables.
    cityLife: {
      style: "cyber-tokyo",
      torii: true,
      subways: true,
      rooftopPeds: true,
      streetLife: true,
      trains: true,
      cables: true,
      districts: true,
    },
    props: { salt: 0x5f3a7c11, pct: 12, mix: [[1, 5], [2, 8], [3, 12]], heightScale: 1.1 },
  },
  // ARCADE — the override contrast: few, wide, SHORT chunky megablocks with a
  // wide totem landmark and slab-heavy props. Same seed as CYBER ⇒ a visibly
  // different world (short/wide vs tall/slim, different landmark, different
  // prop density) — the customization proof.
  ARCADE: {
    id: "ARCADE",
    slot: 5,
    salt: 0x77aa11bb,
    landmarkPct: 2,
    structurePct: 22,
    basePct: 4,
    structures: [
      bp("megablock", [[3, 3], [2, 2]], 1.4, 2.6, [1, 1], ["grid", "plain"], 5),
      bp("arcade-pad", [[2, 2], [3, 2]], 1.0, 1.8, [1, 2], ["plain"], 3),
    ],
    landmarks: [
      bp("totem", [[3, 3]], 3.0, 4.2, [2, 3], ["grid"], 1, true),
    ],
    props: { salt: 0x2b6e1a03, pct: 8, mix: [[3, 4], [2, 6], [1, 8]], heightScale: 0.9 },
  },
  // MATRIX — a second real theme-default (green code-column towers) so the
  // "theme default" resolution path is exercised by more than one theme.
  MATRIX: {
    id: "MATRIX",
    slot: 4,
    salt: 0x0d15e5a3,
    landmarkPct: 2,
    structurePct: 30,
    basePct: 3,
    structures: [
      bp("code-column", [[2, 2], [2, 3]], 2.6, 4.6, [2, 4], ["strips"], 5),
      bp("stack", [[2, 2], [3, 3]], 1.6, 2.8, [1, 2], ["grid"], 3),
    ],
    landmarks: [
      bp("root-node", [[2, 2]], 5.4, 6.8, [3, 4], ["spire"], 1, true),
    ],
    props: { salt: 0x4411aa22, pct: 10, mix: [[2, 4], [1, 7], [3, 10]], heightScale: 1.0 },
  },
  // GARDEN — the Zen garden ward (worm#55): a low, spread-out kit instead of
  // vertical towers. Torii mark precincts, ishidoro stone lanterns are the
  // rhythm lights along every path, and the planting kit (bamboo stands, red
  // maple, cherry blossom, bonsai) fills the ground between them; the five-tier
  // pagoda is the horizon landmark. Slot 6 keeps the contemplative spacing and
  // the densities stay low so open ground — koi ponds, raked sand, stepping-
  // stone paths — dominates. Facade strings are GARDEN KIT vocabulary: the
  // renderer's garden pass draws them as voxel torii/lanterns/trees, never as
  // generic tiered towers (only the pagoda rides the tiered kit, reskinned).
  GARDEN: {
    id: "GARDEN",
    slot: 4,
    salt: 0x2f6b4f13,
    landmarkPct: 3,
    structurePct: 72,
    basePct: 2,
    structures: [
      bp("teahouse", [[3, 2], [2, 3], [2, 2]], 1.9, 2.5, [1, 1], ["teahouse"], 3),
      bp("wall", [[3, 1], [1, 3], [2, 1], [1, 2]], 1.2, 1.5, [1, 1], ["wall"], 3),
      bp("torii", [[2, 1], [1, 2]], 2.1, 2.8, [1, 1], ["torii"], 4),
      bp("ishidoro", [[1, 1]], 1.0, 1.5, [1, 1], ["lantern"], 5),
      bp("bamboo", [[1, 1], [2, 1], [1, 2]], 2.8, 4.4, [1, 2], ["bamboo"], 5),
      bp("kaede", [[2, 2], [1, 1]], 1.8, 2.6, [1, 1], ["maple"], 6),
      bp("sakura", [[2, 2], [2, 1]], 1.9, 2.9, [1, 1], ["sakura"], 7),
      bp("bonsai", [[1, 1]], 1.0, 1.5, [1, 1], ["bonsai"], 5),
    ],
    landmarks: [
      bp("pagoda", [[3, 3], [2, 2]], 6.2, 9.2, [5, 5], ["pagoda"], 1, true),
    ],
    props: { salt: 0x3f7a2c19, pct: 32, mix: [[2, 12], [3, 24], [1, 32]], heightScale: 0.95 },
    // GARDEN-only living-garden layer (strictly isolated from every other
    // theme, mirrors cityLife): the renderer's garden pass + rigs/garden.js
    // read this to mount the dense voxel kit, koi, flora, wildlife, people & ripples.
    garden: { style: "zen" },
  },
  VOLCANO: {
    id: "VOLCANO", slot: 5, salt: 0x54ff1037, landmarkPct: 4, structurePct: 76, basePct: 0,
    volcano: { style: "archipelago" },
    structures: [
      bp("basalt-stack", [[2,2],[1,2],[1,1]], 0.7, 2.2, [2,4], ["basalt-stack"], 7),
      bp("fumarole", [[1,1],[2,2]], 0.5, 1.1, [1,2], ["fumarole"], 4),
      bp("stilt-hut", [[2,2],[3,2]], 2, 2.8, [1,1], ["stilt-hut"], 5),
      bp("onsen-hut", [[3,3]], 2.2, 2.9, [1,1], ["onsen-hut"], 3),
      bp("lookout", [[2,2]], 3.4, 4.6, [2,3], ["lookout"], 2),
      bp("lava-arch", [[4,1],[1,3]], 2.6, 3.8, [1,1], ["lava-arch"], 3),
      bp("palm-grove", [[2,2],[1,2]], 1.6, 3, [1,1], ["palm-grove"], 6),
      bp("torch-post", [[1,1]], 1, 1.5, [1,1], ["torch-post"], 3),
    ],
    landmarks: [
      bp("caldera-cone", [[5,5],[4,4]], 3.8, 6.2, [6,8], ["caldera-cone"], 3),
      bp("lighthouse", [[2,2]], 5.2, 7.2, [3,4], ["lighthouse"], 2, true),
    ],
    placements: [
      { ax: -6, ay: -12, bp: "caldera-cone", h: 6.6 },
      { ax: 7, ay: -6, bp: "lookout" }, { ax: -9, ay: 2, bp: "lava-arch" },
      { ax: 4, ay: 5, bp: "onsen-hut" }, { ax: -13, ay: -6, bp: "lighthouse" },
    ],
    props: { salt: 0x24107abe, pct: 0, mix: [[2,0]], heightScale: 1 },
  },
  DEFAULT: DEFAULT_SPEC,
};

// Clamp a footprint to the slot so a bad override can't overflow a slot (which
// would let two slots' structures overlap). Returns [w,h] with w,h ≤ slot.
function clampFootprint(fp, slot) {
  const w = Math.max(1, Math.min(slot, Math.floor(fp[0]) || 1));
  const h = Math.max(1, Math.min(slot, Math.floor(fp[1]) || 1));
  return [w, h];
}

function normalizeBlueprint(b, slot) {
  const footprints = (Array.isArray(b.footprints) && b.footprints.length ? b.footprints : [[1, 1]])
    .map((fp) => clampFootprint(fp, slot));
  return {
    id: String(b.id || "structure"),
    footprints,
    hMin: Math.max(0.5, +b.hMin || 1),
    hMax: Math.max(1, +b.hMax || 2),
    tiers: [Math.max(1, Math.floor(b.tiers ? b.tiers[0] : 1) || 1), Math.max(1, Math.floor(b.tiers ? b.tiers[1] : 1) || 1)],
    facades: (Array.isArray(b.facades) && b.facades.length ? b.facades : ["plain"]).map(String),
    weight: Math.max(1, Math.floor(+b.weight) || 1),
    beacon: !!b.beacon,
  };
}

function normalizeProps(p, fallback) {
  const src = p && typeof p === "object" ? p : {};
  const mix = (Array.isArray(src.mix) && src.mix.length ? src.mix : fallback.mix)
    .map((m) => [Math.max(0, Math.floor(m[0]) || 0), Math.max(0, Math.floor(m[1]) || 0)]);
  return {
    salt: (src.salt === undefined ? fallback.salt : (src.salt | 0)) | 0,
    pct: Math.max(0, Math.min(100, Math.floor(src.pct === undefined ? fallback.pct : +src.pct) || 0)),
    mix,
    heightScale: Math.max(0, +src.heightScale || fallback.heightScale || 1),
  };
}

/**
 * Resolve the architecture spec for a world.
 * @param {string} [themeId] theme whose registry spec is the default
 * @param {string|Record<string, any>|null} [override] a spec id (ARCH_REGISTRY key) or a
 *   partial spec object merged over the theme default
 */
export function resolveArchitecture(themeId, override) {
  let base = ARCH_REGISTRY[themeId] || ARCH_REGISTRY.DEFAULT;
  // An override that is a known spec id swaps the whole base spec.
  if (typeof override === "string" && ARCH_REGISTRY[override] &&
      (override !== "VOLCANO" || themeId === "VOLCANO")) base = ARCH_REGISTRY[override];
  // Merge: a partial object override deep-merges over the base (props too).
  const merged = { ...base };
  if (override && typeof override === "object") {
    for (const k of Object.keys(override)) {
      if (k === "props" && override.props && typeof override.props === "object") {
        merged.props = { ...(base.props || DEFAULT_SPEC.props), ...override.props };
      } else {
        merged[k] = override[k];
      }
    }
  }
  // Normalize every field so the generator reads complete data.
  const slot = Math.max(1, Math.floor(merged.slot) || 1);
  const structures = (Array.isArray(merged.structures) ? merged.structures : []).map((b) => normalizeBlueprint(b, slot));
  const landmarks = (Array.isArray(merged.landmarks) ? merged.landmarks : []).map((b) => normalizeBlueprint(b, slot));
  // Authored downtown retention set (worm#83): fixed anchors referencing a
  // blueprint by id. Non-finite anchors / missing blueprint refs are dropped;
  // heights clamp to the blueprint floor. Unknown ids are skipped at lookup.
  const placements = (Array.isArray(merged.placements) ? merged.placements : [])
    .filter((p) => p && Number.isFinite(+p.ax) && Number.isFinite(+p.ay) && p.bp != null)
    .map((p) => ({ ax: Math.floor(+p.ax), ay: Math.floor(+p.ay), bp: String(p.bp), h: Number.isFinite(+p.h) ? Math.max(0.5, +p.h) : null }));
  const cityLife = merged.cityLife && typeof merged.cityLife === "object"
    ? {
        style: String(merged.cityLife.style || "cyber-tokyo"),
        torii: !!merged.cityLife.torii,
        subways: !!merged.cityLife.subways,
        rooftopPeds: !!merged.cityLife.rooftopPeds,
        streetLife: !!merged.cityLife.streetLife,
        trains: !!merged.cityLife.trains,
        cables: !!merged.cityLife.cables,
        districts: !!merged.cityLife.districts,
      }
    : null;
  // Zen-garden layer (worm#55): same opt-in isolation as cityLife — only the
  // GARDEN spec ships it, so the garden rig/pass can never bleed into another
  // theme. `style` names the kit vocabulary the renderer reads.
  const garden = merged.garden && typeof merged.garden === "object"
    ? { style: String(merged.garden.style || "zen") }
    : null;
  return {
    id: String(merged.id || base.id || "DEFAULT"),
    slot,
    salt: (merged.salt | 0) | 0,
    landmarkPct: Math.max(0, Math.min(100, Math.floor(merged.landmarkPct) || 0)),
    structurePct: Math.max(0, Math.min(100, Math.floor(merged.structurePct) || 0)),
    basePct: Math.max(0, Math.min(100, Math.floor(merged.basePct) || 0)),
    structures,
    landmarks,
    placements,
    cityLife,
    garden,
    ...(themeId === "VOLCANO" && merged.volcano?.style === "archipelago"
      ? { volcano: { style: "archipelago" } } : {}),
    props: normalizeProps(merged.props, DEFAULT_SPEC.props),
  };
}

// The resolved default spec (memoized — resolveArchitecture is cheap but the
// sandbox world function calls it for the no-arch path on every cell read).
let _defaultArch = null;
export function defaultArchitecture() {
  if (!_defaultArch) _defaultArch = resolveArchitecture(null, null);
  return _defaultArch;
}

/**
 * True when the spec defines any structure/landmark blueprints (an active
 * architecture layer). sandbox.js uses this to decide who owns block/prop
 * density: an active spec owns it (basePct / props.pct); otherwise an
 * obstacles district preset modulates the legacy levers instead.
 */
export function hasArchitecture(arch) {
  const a = arch || defaultArchitecture();
  return a.structures.length > 0 || a.landmarks.length > 0;
}

// ---------------------------------------------------------------------------
// Pure placement. slotPlan(seed, sx, sy, arch) decides what a district slot
// holds and the full profile of its structure/landmark (or null). Every cell
// of a structure reads the SAME slot plan, so the profile is identical across
// the footprint — the renderer can draw the tower from any of its cells.
// ---------------------------------------------------------------------------

// Weighted pick from a blueprint list using a uniform roll in [0, totalWeight).
function weightedPick(list, roll) {
  let total = 0;
  for (const b of list) total += b.weight;
  let acc = 0;
  const r = roll % total;
  for (const b of list) { acc += b.weight; if (r < acc) return b; }
  return list[list.length - 1];
}

// Rect overlap against the authored downtown retention set (worm#83): a
// procedural slot whose footprint would touch a placement reads empty, so
// downtown keeps its fixed core and every cell of every structure still
// returns exactly one profile (sensors + renderer agree by construction).
function overlapsPlacement(a, ax, ay, fw, fh) {
  if (!a.placements || !a.placements.length) return false;
  for (const p of a.placements) {
    const bp = a.structures.find((b) => b.id === p.bp) || a.landmarks.find((b) => b.id === p.bp);
    if (!bp) continue;
    const fp = bp.footprints[0];
    if (ax < p.ax + fp[0] && p.ax < ax + fw && ay < p.ay + fp[1] && p.ay < ay + fh) return true;
  }
  return false;
}

// Shared geometry derivation (worm#106): footprint option, in-slot offset,
// continuous height, tier count and facade — every bit a pure function of the
// detail hash. Returns null when the placement rules reject the footprint
// (spawn clearing or a downtown placement overlap). slotPlan and constructPlan
// share this so a ledger-built structure follows EXACTLY the same geometry
// contract as a procedural one (sensors + renderer agree by construction).
function planGeometry(a, sx, sy, blueprint, category, hDet) {
  const S = a.slot;
  // Footprint option + in-slot offset.
  const fp = blueprint.footprints[(hDet >>> 0) % blueprint.footprints.length];
  const fw = fp[0], fh = fp[1];
  const ox = (S - fw) > 0 ? (hDet >>> 5) % (S - fw + 1) : 0;
  const oy = (S - fh) > 0 ? (hDet >>> 12) % (S - fh + 1) : 0;
  const ax = sx * S + ox, ay = sy * S + oy;
  // Placement rule: the spawn clearing stays open — a structure whose
  // footprint would touch it is dropped (the slot reads as empty). Sensors
  // and renderer agree by construction; reset never traps the worm.
  if (hitsSafeZone(ax, ay, fw, fh)) return null;
  // Downtown rule (worm#83): authored placements keep their fixed core — a
  // slot whose footprint would overlap one reads empty as well.
  if (overlapsPlacement(a, ax, ay, fw, fh)) return null;
  // Continuous height within the blueprint range.
  const frac = ((hDet >>> 18) & 1023) / 1023;
  const height = blueprint.hMin + frac * (blueprint.hMax - blueprint.hMin);
  // Tier count (setbacks) within the blueprint range.
  const tMin = blueprint.tiers[0], tMax = Math.max(tMin, blueprint.tiers[1]);
  const tiers = tMax > tMin ? tMin + ((hDet >>> 10) % (tMax - tMin + 1)) : tMin;
  const facade = blueprint.facades[(hDet >>> 14) % blueprint.facades.length];
  return {
    id: blueprint.id,
    category,                       // 1 structure, 2 landmark
    isLandmark: category === 2,
    fw, fh,
    ox, oy,
    ax,                                 // anchor (min corner) in world cells
    ay,
    height,
    tiers,
    facade,
    beacon: blueprint.beacon,
    // Unique per-instance key for renderer dedup (sx,sy identify the slot).
    key: (sx + 32768) * 65536 + (sy + 32768),
  };
}

/**
 * What does district slot (sx, sy) hold? Returns null for an empty slot, else
 * the structure/landmark profile (pure: same seed+spec ⇒ same plan).
 * @param {number} seed
 * @param {number} sx slot column (floor(x / slot))
 * @param {number} sy slot row
 * @param {object} arch resolved spec
 */
export function slotPlan(seed, sx, sy, arch) {
  const a = arch || defaultArchitecture();
  if (!a.structures.length && !a.landmarks.length) return null; // no architecture layer
  const S = a.slot;
  // Category roll (density). Landmarks are checked first and are rarer.
  const hCat = hashCell((seed | 0) ^ a.salt, sx, sy);
  const r = hCat % 100;
  let category, list;
  if (r < a.landmarkPct && a.landmarks.length) {
    category = 2; list = a.landmarks;
  } else if (r < a.landmarkPct + a.structurePct && a.structures.length) {
    category = 1; list = a.structures;
  } else {
    return null; // empty slot
  }
  // Detail hash (independent salt) drives blueprint pick + geometry.
  const hDet = hashCell((seed | 0) ^ (a.salt ^ 0x9e3779b1), sx, sy);
  const blueprint = weightedPick(list, (hDet >>> 3) % 1000);
  return planGeometry(a, sx, sy, blueprint, category, hDet);
}

// World Mutation Ledger (worm#106): hash salt for ledger-built structures —
// independent of the procedural density/detail salts so a CONSTRUCT pick
// never correlates with the slot's base density roll.
export const CONSTRUCT_SALT = 0x51ed270c;

/**
 * Build a structure profile for an EMPTY slot from the active theme's
 * blueprint registry (worm#106 CONSTRUCT). bpId selects a blueprint by id —
 * validated against the resolved spec, so a theme swap can never crash the
 * fold (an unknown id falls back to the deterministic pick). No bpId ⇒
 * weighted pick over the spec's structures (landmarks when a spec ships no
 * structures) from CONSTRUCT_SALT: deterministic per (seed, slot), same
 * seed + same theme spec ⇒ same building. The spawn-safe-zone and
 * downtown-placement rules are inherited from planGeometry — a ledger-built
 * structure can never trap the spawn or touch the authored core. Returns the
 * profile, or null when the spec has no blueprints or the placement rules
 * reject the footprint (the CONSTRUCT then reads as a no-op).
 * @param {number} seed
 * @param {number} sx slot column
 * @param {number} sy slot row
 * @param {object} arch resolved spec
 * @param {string} [bpId] optional blueprint id (spec structures first, then landmarks)
 */
export function constructPlan(seed, sx, sy, arch, bpId) {
  const a = arch || defaultArchitecture();
  if (!a.structures.length && !a.landmarks.length) return null;
  let blueprint = null, category = 1;
  const want = typeof bpId === "string" && bpId ? bpId : null;
  if (want) {
    const s = a.structures.find((b) => b.id === want);
    if (s) { blueprint = s; category = 1; }
    else {
      const l = a.landmarks.find((b) => b.id === want);
      if (l) { blueprint = l; category = 2; }
    }
  }
  if (!blueprint) {
    const list = a.structures.length ? a.structures : a.landmarks;
    const roll = hashCell((seed | 0) ^ CONSTRUCT_SALT, sx, sy);
    blueprint = weightedPick(list, (roll >>> 3) % 1000);
    category = a.landmarks.some((b) => b.id === blueprint.id) ? 2 : 1;
  }
  const hDet = hashCell((seed | 0) ^ (a.salt ^ 0x9e3779b1) ^ CONSTRUCT_SALT, sx, sy);
  return planGeometry(a, sx, sy, blueprint, category, hDet);
}

// Authored downtown retention set (worm#83): fixed anchors ported from the
// arena city's hand-built skyline (decor/cyber.js). Seed-independent and
// immune to street rejection (sandbox.js archStructureAt) — main's city core
// survives any obstacles dial. A placement references a blueprint by id:
// footprint = the blueprint's first option, height = authored (or the bp
// midpoint), tiers = the bp midpoint. Placement wins over the procedural
// slot scan, so sensors and renderer read the same profile by construction.
// Exported (worm#106) so the World Mutation Ledger can keep authored cores
// immune: ledger mutations only ever target procedural slots.
export function placedAt(a, x, y) {
  if (!a.placements || !a.placements.length) return null;
  for (const p of a.placements) {
    const bp = a.structures.find((b) => b.id === p.bp) || a.landmarks.find((b) => b.id === p.bp);
    if (!bp) continue;                       // unknown blueprint: skip (defensive)
    const fp = bp.footprints[0];
    const fw = fp[0], fh = fp[1];
    if (x < p.ax || x >= p.ax + fw || y < p.ay || y >= p.ay + fh) continue;
    if (hitsSafeZone(p.ax, p.ay, fw, fh)) continue;   // spawn invariant wins
    const isLandmark = a.landmarks.some((b) => b.id === p.bp);
    const tMin = bp.tiers[0], tMax = Math.max(tMin, bp.tiers[1]);
    return {
      id: bp.id,
      category: isLandmark ? 2 : 1,
      isLandmark,
      fw, fh,
      ox: 0, oy: 0,
      ax: p.ax, ay: p.ay,
      height: p.h != null ? p.h : (bp.hMin + bp.hMax) / 2,
      tiers: tMax > tMin ? Math.round((tMin + tMax) / 2) : tMin,
      facade: bp.facades[0],
      beacon: bp.beacon,
      placed: true,
      // String key: never collides with the numeric procedural slot keys.
      key: "P" + p.ax + "," + p.ay + "," + bp.id,
    };
  }
  return null;
}

/**
 * The structure profile covering cell (x, y), or null if the cell is open base
 * terrain. Pure; all cells of one structure return the same profile (same slot
 * plan). The generator uses this for solidity; the renderer for drawing.
 * @param {number} seed
 * @param {number} x
 * @param {number} y
 * @param {object} [arch] resolved spec (default: the no-architecture spec)
 */
export function structureAt(seed, x, y, arch) {
  const a = arch || defaultArchitecture();
  // Authored downtown first (worm#83): fixed anchors beat the procedural
  // slot scan — a slot under downtown reads its placement profile.
  const placed = placedAt(a, x, y);
  if (placed) return placed;
  if (!a.structures.length && !a.landmarks.length) return null;
  const S = a.slot;
  const sx = Math.floor(x / S), sy = Math.floor(y / S);
  const plan = slotPlan(seed, sx, sy, a);
  if (!plan) return null;
  const lx = x - sx * S, ly = y - sy * S;   // local cell within the slot [0, S)
  if (lx < plan.ox || lx >= plan.ox + plan.fw) return null;
  if (ly < plan.oy || ly >= plan.oy + plan.fh) return null;
  return plan;
}

/**
 * Resolve a prop kind from a 0..99 roll and the spec's cumulative mix.
 * mix entries are [kind, cumulativePercent]; the first entry whose cumulative
 * percent exceeds the roll wins. Returns 0 (no prop) if the roll is past the
 * mix's reach.
 */
export function propMixKind(roll, mix) {
  for (const [kind, cum] of mix) { if (roll < cum) return kind; }
  return 0;
}

/**
 * Deterministic CYBER accent pocket for cell (x, y):
 *   "cyber"  — main cyan/magenta Tokyo skyline (~76% of the city)
 *   "purple" — purple/violet highlight pockets (near the downtown Tokyo Torii
 *              gate and sparse outer sights, ~12%)
 *   "yellow" — warm yellow/amber rougher-pocket sights (a small pocket south
 *              of downtown and sparse outer pockets, ~12%)
 */
export function cyberNeighborhood(seed, x, y) {
  // Small authored sight pockets near downtown: purple right around the north
  // Tokyo gate, yellow in a compact rougher pocket to the south-west.
  if (Math.abs(x) <= 9 && y >= -18 && y <= -5) return "purple";
  if (x >= -16 && x <= -2 && y >= 10 && y <= 22) return "yellow";
  if (Math.abs(x) <= 26 && y >= -26 && y <= 28) return "cyber";
  const mx = Math.floor(x / 18);
  const my = Math.floor(y / 18);
  const r = hashCell((seed | 0) ^ 0x51a7b3, mx, my) % 100;
  if (r < 12) return "yellow";
  if (r < 24) return "purple";
  return "cyber";
}

export { DEFAULT_SPEC };