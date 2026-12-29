// Extensible CUBE3D enclosure registry & builder entrypoint.
// Each theme holds an ordered list of enclosure variants so additional cube
// designs can be registered per theme/worm via `registerArena3DEnclosure`.

import { createEnclosureKit } from "./enclosures/context.js";
import {
  buildMagneticTrap,
  buildKoiSuiban,
  buildBasaltKiln,
  buildIceCoreRig,
} from "./enclosures/builders-core.js";
import {
  buildBrassOrrery,
  buildFireflyJar,
  buildSnowGlobe,
  buildArenaPrism,
} from "./enclosures/builders-world.js";

/**
 * @typedef {Object} EnclosureColors
 * @property {string} edge
 * @property {string} corner
 * @property {string} accent
 * @property {string} plumb
 * @property {string} fruit
 * @property {string} [boundary]
 */

/**
 * @typedef {Object} EnclosureVariant
 * @property {string} variantId
 * @property {string} name
 * @property {string} style
 * @property {EnclosureColors} colors
 * @property {{opacity: number, depthWrite: boolean}} [boundary]
 * @property {{sliceOpacity?: number, plumbOpacity?: number}} [aids]
 * @property {(kit: any) => void} build
 */

/** @type {Map<string, Map<string, any>>} */
const ENCLOSURE_REGISTRY = new Map();

/**
 * Normalize and freeze an enclosure variant spec under `themeId`.
 * @param {string} themeId
 * @param {EnclosureVariant} variant
 */
export function registerArena3DEnclosure(themeId, variant) {
  if (!themeId || !variant || !variant.variantId || typeof variant.build !== "function") {
    throw new Error("registerArena3DEnclosure requires themeId, variantId, and build(kit)");
  }
  const key = String(themeId).toUpperCase();
  let bucket = ENCLOSURE_REGISTRY.get(key);
  if (!bucket) {
    bucket = new Map();
    ENCLOSURE_REGISTRY.set(key, bucket);
  }
  const colors = Object.freeze({
    ...variant.colors,
    boundary: variant.colors.boundary || variant.colors.edge,
  });
  const boundary = Object.freeze({
    opacity: variant.boundary && typeof variant.boundary.opacity === "number" ? variant.boundary.opacity : 0.045,
    depthWrite: false,
  });
  const aids = Object.freeze({
    sliceOpacity: variant.aids && typeof variant.aids.sliceOpacity === "number" ? variant.aids.sliceOpacity : 0.9,
    plumbOpacity: variant.aids && typeof variant.aids.plumbOpacity === "number" ? variant.aids.plumbOpacity : 0.55,
  });
  const entry = Object.freeze({
    id: key,
    themeId: key,
    variantId: variant.variantId,
    name: variant.name || variant.variantId,
    style: variant.style || variant.variantId,
    colors,
    boundary,
    aids,
    build: variant.build,
  });
  bucket.set(variant.variantId, entry);
  return entry;
}

// ---- Built-in primary unorthodox enclosure per theme -----------------------

registerArena3DEnclosure("CYBER", {
  variantId: "magnetic-trap",
  name: "Zero-G Magnetic Containment Trap",
  style: "magnetic-trap",
  colors: { edge: "#22d3ee", corner: "#ec4899", accent: "#67e8f9", plumb: "#22d3ee", fruit: "#f43f5e" },
  boundary: { opacity: 0.032, depthWrite: false },
  build: buildMagneticTrap,
});

registerArena3DEnclosure("GARDEN", {
  variantId: "koi-suiban",
  name: "Suspended Koi Suiban Aquarium",
  style: "koi-suiban",
  colors: { edge: "#56a082", corner: "#f5b041", accent: "#f9a8d4", plumb: "#d9f99d", fruit: "#f97316" },
  boundary: { opacity: 0.042, depthWrite: false },
  build: buildKoiSuiban,
});

registerArena3DEnclosure("VOLCANO", {
  variantId: "basalt-kiln",
  name: "Basalt Organ-Pipe Foundry",
  style: "basalt-kiln",
  colors: { edge: "#f97316", corner: "#2b252c", accent: "#fbbf24", plumb: "#fb923c", fruit: "#fde68a" },
  boundary: { opacity: 0.038, depthWrite: false },
  build: buildBasaltKiln,
});

registerArena3DEnclosure("ARCTIC", {
  variantId: "ice-core-rig",
  name: "Glaciology Ice-Core Specimen Chamber",
  style: "ice-core-rig",
  colors: { edge: "#7dd3fc", corner: "#cbd5e1", accent: "#f97316", plumb: "#0ea5e9", fruit: "#f472b6" },
  boundary: { opacity: 0.052, depthWrite: false },
  build: buildIceCoreRig,
});

registerArena3DEnclosure("DESERT", {
  variantId: "brass-orrery",
  name: "Desert Brass Orrery & Astrolabe",
  style: "brass-orrery",
  colors: { edge: "#d4a24c", corner: "#b68b56", accent: "#fbbf24", plumb: "#0d9488", fruit: "#ef4444" },
  boundary: { opacity: 0.032, depthWrite: false },
  build: buildBrassOrrery,
});

registerArena3DEnclosure("DUSK", {
  variantId: "firefly-jar",
  name: "Twilight Firefly Apothecary Jar",
  style: "firefly-jar",
  colors: { edge: "#c4b5fd", corner: "#7c5840", accent: "#fbbf24", plumb: "#fde4c8", fruit: "#fbbf24" },
  boundary: { opacity: 0.042, depthWrite: false },
  build: buildFireflyJar,
});

registerArena3DEnclosure("CHRISTMAS", {
  variantId: "snow-globe",
  name: "Cubic Mantelpiece Snow-Globe",
  style: "snow-globe",
  colors: { edge: "#22c55e", corner: "#5c2c1d", accent: "#fbbf24", plumb: "#f8fafc", fruit: "#fbbf24" },
  boundary: { opacity: 0.038, depthWrite: false },
  build: buildSnowGlobe,
});

registerArena3DEnclosure("DEFAULT", {
  variantId: "arena-prism",
  name: "Arena Prism",
  style: "arena-prism",
  colors: { edge: "#94a3b8", corner: "#64748b", accent: "#e2e8f0", plumb: "#cbd5e1", fruit: "#f472b6" },
  boundary: { opacity: 0.045, depthWrite: false },
  build: buildArenaPrism,
});

/**
 * List all registered enclosure variants for `themeId` (or DEFAULT if none).
 * @param {string} themeId
 */
export function listArena3DEnclosures(themeId) {
  const key = themeId ? String(themeId).toUpperCase() : "DEFAULT";
  const bucket = ENCLOSURE_REGISTRY.get(key) || ENCLOSURE_REGISTRY.get("DEFAULT");
  return bucket ? Array.from(bucket.values()) : [];
}

/**
 * Resolve a theme + optional variantId to a frozen enclosure spec.
 * Falls back to the theme's first registered variant, then to DEFAULT.
 * @param {string} themeId
 * @param {string | null} [variantId]
 */
export function resolveArena3DTheme(themeId, variantId = null) {
  const key = themeId ? String(themeId).toUpperCase() : "DEFAULT";
  const bucket = ENCLOSURE_REGISTRY.get(key) || ENCLOSURE_REGISTRY.get("DEFAULT");
  if (variantId && bucket && bucket.has(variantId)) {
    return bucket.get(variantId);
  }
  if (bucket && bucket.size > 0) {
    return bucket.values().next().value;
  }
  return ENCLOSURE_REGISTRY.get("DEFAULT").values().next().value;
}

/** Default primary spec per built-in theme (handy for contract checks). */
export const ARENA_3D_THEME_SPECS = Object.freeze(
  Object.fromEntries(
    Array.from(ENCLOSURE_REGISTRY.entries()).map(([k, bucket]) => [k, bucket.values().next().value])
  )
);

/**
 * Build a self-owned CUBE3D enclosure with optional per-frame animation and
 * full GPU resource disposal.
 * @param {any} THREE
 * @param {string} themeId
 * @param {{cx?: number, cz?: number, variantId?: string | null}} [options]
 */
export function createArena3DEnclosure(THREE, themeId, { cx = 0, cz = 0, variantId = null } = {}) {
  const spec = resolveArena3DTheme(themeId, variantId);
  const kit = createEnclosureKit(THREE, spec, { cx, cz });
  spec.build(kit);
  return {
    group: kit.group,
    spec,
    update: kit.update,
    dispose: kit.dispose,
  };
}
