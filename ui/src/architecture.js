// Per-world architecture specs (worm#83 POC).

import { hashCell } from "./chronicle.js";

// Spawn clearing: Chebyshev radius around (0,0) that stays open so a reset
export const SAFE_RADIUS = 3;

// Does the footprint rectangle [ax, ax+fw-1] × [ay, ay+fh-1] intersect the
// spawn clearing square [-R, R]²?
function hitsSafeZone(ax, ay, fw, fh) {
  return ax <= SAFE_RADIUS && ax + fw - 1 >= -SAFE_RADIUS
    && ay <= SAFE_RADIUS && ay + fh - 1 >= -SAFE_RADIUS;
}

// Spec factory: fill a partial spec with DEFAULT-derived fields so callers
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
  christmas: null,         // opt-in alpine-market layer (ONLY CHRISTMAS ships alpine-market; other themes stay clean)
  arctic: null,            // opt-in glacier-outpost layer (ONLY ARCTIC ships it; other themes stay clean)
  dusk: null,              // render-only valley-graveyard layer (never feeds simulation queries)
  props: { salt: 0x5f3a7c11, pct: 10, mix: [[1, 4], [2, 7], [3, 10]], heightScale: 1 },
};

// A structure/landmark blueprint. footprints are [w,h] cell options (clamped to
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
    structurePct: 42,
    basePct: 2,
    structures: [
      bp("tier-tower", [[2, 2], [2, 3], [3, 2]], 3.6, 8.2, [2, 4], ["strips", "grid"], 5),
      bp("slab-tower", [[2, 2], [3, 2]], 2.6, 5.6, [2, 3], ["grid"], 3),
      bp("needle", [[2, 2]], 5.8, 11.5, [4, 5], ["strips"], 2),
      bp("low-rise", [[2, 2], [3, 2]], 1.4, 2.6, [1, 2], ["grid", "plain"], 4),
    ],
    landmarks: [
      bp("data-spire", [[2, 2]], 9.5, 14.0, [4, 5], ["spire"], 1, true),
    ],
    // Downtown retention set (worm#83): main's hand-built arena skyline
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
    props: { salt: 0x5f3a7c11, pct: 8, mix: [[1, 3], [2, 5], [3, 8]], heightScale: 1.0 },
  },
  // ARCADE — the override contrast: few, wide, SHORT chunky megablocks with a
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
  // CHRISTMAS — the alpine Christmas-market biome (issue #252): chalets, market
  // stalls, pines, a great fir landmark and a timber-station steam-train berth.
  CHRISTMAS: {
    id: "CHRISTMAS",
    slot: 4,
    salt: 0x2c0d15e5,
    landmarkPct: 3,
    structurePct: 84,  // dense village + evergreen canopy to screen horizon edges (issue #305)
    basePct: 2,
    structures: [
      bp("chalet", [[3, 2], [2, 3], [2, 2]], 1.8, 2.6, [1, 1], ["chalet"], 6),
      bp("gingerbread-house", [[3, 2], [2, 3], [2, 2]], 2.0, 2.8, [1, 1], ["gingerhouse"], 6),
      bp("toy-workshop", [[3, 2], [2, 3]], 2.2, 3.0, [1, 1], ["workshop"], 3),
      bp("market-stall", [[2, 1], [1, 2]], 1.0, 1.4, [1, 1], ["stall"], 5),
      bp("pine", [[1, 1], [2, 1], [1, 2]], 2.4, 4.2, [1, 2], ["pine"], 7),
      bp("fir-cluster", [[2, 2], [1, 2], [2, 1]], 2.2, 3.6, [1, 1], ["fir"], 6),
      bp("woodshed", [[2, 2], [2, 1]], 1.2, 1.8, [1, 1], ["woodshed"], 3),
      bp("fence", [[3, 1], [1, 3]], 0.8, 1.1, [1, 1], ["fence"], 3),
    ],
    landmarks: [
      bp("great-fir", [[2, 2]], 6.0, 8.5, [1, 1], ["greatfir"], 1, true),
      bp("timber-station", [[3, 2], [2, 3]], 2.4, 3.2, [1, 1], ["station"], 1, true),
    ],
    // CHRISTMAS-only alpine-market layer (isolated like cityLife/garden): the
    // renderer's christmas pass + rigs/christmas-*.js read this style.
    christmas: { style: "alpine-market" },
    props: { salt: 0x1a2b3c4d, pct: 18, mix: [[2, 8], [3, 16], [1, 22]], heightScale: 0.95 },
  },
  // ARCTIC — infinite Sunlit Glacier Outpost kit (issue #256): stilt research
  // cabins, prism-ice arches, radio masts, glacial ridges, and the rare
  // observatory-ridge + lift-station landmarks the signature shot frames.
  ARCTIC: {
    id: "ARCTIC",
    slot: 4,
    salt: 0x4a1c7e25,
    landmarkPct: 5,
    structurePct: 62,
    basePct: 2,
    structures: [
      bp("stilt-cabin", [[2, 2], [2, 3], [3, 2]], 1.6, 2.4, [1, 2], ["stilt-cabin"], 5),
      bp("prism-arch", [[3, 1], [1, 3]], 1.8, 2.6, [1, 1], ["prism-arch"], 3),
      bp("radio-mast", [[1, 1], [1, 2]], 4.6, 6.8, [1, 1], ["radio-mast"], 2, true),
      bp("glacial-ridge", [[2, 2], [3, 2], [2, 3]], 1.2, 2.0, [1, 2], ["glacial-ridge"], 6),
    ],
    landmarks: [
      bp("observatory-ridge", [[3, 3], [4, 4]], 5.8, 8.2, [3, 4], ["observatory"], 1, true),
      bp("lift-station", [[3, 2], [2, 3]], 2.8, 3.8, [1, 2], ["lift-station"], 2, true),
    ],
    arctic: { style: "glacier-outpost" },
    props: { salt: 0x2f5a9c71, pct: 14, mix: [[1, 6], [2, 10], [3, 14]], heightScale: 0.85 },
  },
  // DUSK valley graveyard. The renderer reads this through game.renderArch;
  // game.arch stays DEFAULT so these blueprints never become collision or sensors.
  DUSK: {
    id: "DUSK", slot: 4, salt: 0x6d5a7913, landmarkPct: 4, structurePct: 72, basePct: 0,
    structures: [
      bp("tombstone", [[1, 1], [2, 1], [1, 2]], 0.55, 1.05, [1, 1], ["tombstone"], 8),
      bp("cross", [[1, 1]], 0.75, 1.35, [1, 1], ["cross"], 6),
      bp("dead-tree", [[1, 1], [2, 1], [1, 2]], 1.25, 2.35, [1, 2], ["dead-tree"], 5),
      bp("cypress", [[1, 1], [2, 1], [1, 2]], 2.2, 4.8, [1, 1], ["cypress", "dead-tree"], 4),
      bp("skeleton", [[1, 1]], 0.55, 1.15, [1, 1], ["skeleton", "tombstone"], 4),
      bp("low-wall", [[2, 1], [1, 2]], 0.45, 0.85, [1, 1], ["wall", "fence"], 3),
      bp("lantern", [[1, 1]], 1.2, 2.2, [1, 1], ["lantern"], 3),
      bp("iron-fence", [[3, 1], [1, 3]], 0.45, 0.85, [1, 1], ["fence"], 4),
      bp("mausoleum", [[2, 2], [3, 2], [2, 3]], 1.15, 1.85, [1, 2], ["crypt"], 3),
    ],
    landmarks: [
      bp("chapel", [[3, 3], [2, 3]], 3.4, 5.2, [2, 3], ["chapel"], 1, true),
      bp("gate", [[2, 1], [1, 2]], 2.0, 3.0, [1, 2], ["gate"], 1, true),
    ],
    dusk: { style: "valley-graveyard" },
    props: { salt: 0x6d5a7913, pct: 0, mix: [], heightScale: 1 },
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
  // Alpine-christmas layer (issue #252): same opt-in isolation as cityLife and
  // garden — only the CHRISTMAS spec ships it, so the christmas rig/pass can
  // never bleed into another theme. `style` names the kit vocabulary the renderer reads.
  const christmas = merged.christmas && typeof merged.christmas === "object"
    ? { style: String(merged.christmas.style || "alpine-market") }
    : null;
  const arctic = merged.arctic && typeof merged.arctic === "object"
    ? { style: String(merged.arctic.style || "glacier-outpost") }
    : null;
  const dusk = merged.dusk && typeof merged.dusk === "object"
    ? { style: String(merged.dusk.style || "valley-graveyard") }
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
    christmas,
    arctic,
    dusk,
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

// Pure placement. slotPlan(seed, sx, sy, arch) decides what a district slot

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