// Per-theme resident character blueprints (issue #320). Data only: box parts
// and joints that ./rig.js builds into an animated voxel character. New themes
// and archetypes are data entries here, never renderer forks.

/**
 * @typedef {Object} CastGroupDef
 * @property {string} id
 * @property {string|null} parent  null = root (ground) group
 * @property {[number, number, number]} pivot  joint position relative to parent
 */

/**
 * @typedef {Object} CastPartDef
 * @property {string} group
 * @property {[number, number, number]} size   box dimensions (w, h, d)
 * @property {[number, number, number]} offset box centre relative to group pivot
 * @property {"shell"|"trim"|"accent"} tone
 * @property {string} [role]  named part the per-resident variation scales
 */

/**
 * @typedef {Object} CastBlueprint
 * @property {string} id
 * @property {string} label
 * @property {{ shell: string, trim: string, accent: string, accents: string[] }} palette
 * @property {CastGroupDef[]} groups
 * @property {CastPartDef[]} parts
 */

const ACCENT_HUES = Object.freeze(["#22d3ee", "#06b6d4", "#38bdf8", "#2dd4bf"]);

// CYBER HERO — the Neon Sentinel. Deliberately angular: tall crest, visor band,
// glowing chest core; a humanoid silhouette the shared unit box never had.
/** @type {CastBlueprint} */
const CYBER_HERO = {
  id: "cyber-hero",
  label: "Neon Sentinel",
  palette: { shell: "#34467f", trim: "#0c1226", accent: "#22d3ee", accents: [...ACCENT_HUES] },
  groups: [
    { id: "body", parent: null, pivot: [0, 0.72, 0] },
    { id: "head", parent: "body", pivot: [0, 0.52, 0] },
    { id: "armL", parent: "body", pivot: [-0.34, 0.44, 0] },
    { id: "armR", parent: "body", pivot: [0.34, 0.44, 0] },
    { id: "legL", parent: null, pivot: [-0.15, 0.62, 0] },
    { id: "legR", parent: null, pivot: [0.15, 0.62, 0] },
  ],
  parts: [
    // Hips + torso
    { group: "body", size: [0.44, 0.16, 0.26], offset: [0, -0.06, 0], tone: "trim" },
    { group: "body", size: [0.54, 0.06, 0.31], offset: [0, 0.03, 0], tone: "accent" },
    { group: "body", size: [0.52, 0.46, 0.30], offset: [0, 0.23, 0], tone: "shell" },
    { group: "body", size: [0.36, 0.30, 0.06], offset: [0, 0.25, 0.17], tone: "trim" },
    { group: "body", size: [0.14, 0.14, 0.05], offset: [0, 0.27, 0.21], tone: "accent" },
    { group: "body", size: [0.20, 0.14, 0.28], offset: [-0.36, 0.48, 0], tone: "shell" },
    { group: "body", size: [0.20, 0.14, 0.28], offset: [0.36, 0.48, 0], tone: "shell" },
    { group: "body", size: [0.32, 0.32, 0.14], offset: [0, 0.27, -0.22], tone: "trim" },
    { group: "body", size: [0.06, 0.16, 0.05], offset: [-0.09, 0.27, -0.30], tone: "accent" },
    { group: "body", size: [0.06, 0.16, 0.05], offset: [0.09, 0.27, -0.30], tone: "accent" },

    // Head: helmet, brow band, visor, ear pods, swept crest
    { group: "head", size: [0.34, 0.32, 0.32], offset: [0, 0.16, 0], tone: "shell" },
    { group: "head", size: [0.38, 0.06, 0.34], offset: [0, 0.27, 0], tone: "trim" },
    { group: "head", size: [0.30, 0.10, 0.05], offset: [0, 0.17, 0.165], tone: "accent" },
    { group: "head", size: [0.05, 0.14, 0.14], offset: [-0.19, 0.16, 0], tone: "trim" },
    { group: "head", size: [0.05, 0.14, 0.14], offset: [0.19, 0.16, 0], tone: "trim" },
    { group: "head", size: [0.05, 0.26, 0.12], offset: [0, 0.45, -0.06], tone: "accent", role: "crest" },

    // Arms: sleeve, gauntlet band, hand
    { group: "armL", size: [0.14, 0.42, 0.16], offset: [0, -0.20, 0], tone: "shell" },
    { group: "armL", size: [0.155, 0.05, 0.175], offset: [0, -0.10, 0], tone: "accent" },
    { group: "armL", size: [0.16, 0.13, 0.18], offset: [0, -0.45, 0.01], tone: "trim" },
    { group: "armR", size: [0.14, 0.42, 0.16], offset: [0, -0.20, 0], tone: "shell" },
    { group: "armR", size: [0.155, 0.05, 0.175], offset: [0, -0.10, 0], tone: "accent" },
    { group: "armR", size: [0.16, 0.13, 0.18], offset: [0, -0.45, 0.01], tone: "trim" },

    // Legs: shin, knee accent, boot
    { group: "legL", size: [0.17, 0.50, 0.20], offset: [0, -0.31, 0], tone: "shell" },
    { group: "legL", size: [0.18, 0.05, 0.21], offset: [0, -0.12, 0], tone: "accent" },
    { group: "legL", size: [0.21, 0.14, 0.30], offset: [0, -0.54, 0.04], tone: "trim" },
    { group: "legR", size: [0.17, 0.50, 0.20], offset: [0, -0.31, 0], tone: "shell" },
    { group: "legR", size: [0.18, 0.05, 0.21], offset: [0, -0.12, 0], tone: "accent" },
    { group: "legR", size: [0.21, 0.14, 0.30], offset: [0, -0.54, 0.04], tone: "trim" },
  ],
};

/** Theme → archetype → blueprint. Sparse on purpose; absence = box fallback. */
/** @type {Record<string, Record<string, CastBlueprint>>} */
export const CAST_BLUEPRINTS = Object.freeze({
  CYBER: Object.freeze({ HERO: CYBER_HERO }),
});

/**
 * @param {string} themeId
 * @param {string} archetype
 * @returns {CastBlueprint | null}
 */
export function characterBlueprintFor(themeId, archetype) {
  const byTheme = CAST_BLUEPRINTS[typeof themeId === "string" ? themeId : ""];
  if (!byTheme) return null;
  return byTheme[typeof archetype === "string" ? archetype : ""] || null;
}

/**
 * Deterministic per-resident variation so the same individual reads across
 * reloads (same seed + resident id ⇒ same accent/height/crest). Pure; draws
 * nothing from the simulation RNG.
 * @param {number} seed
 * @param {number} residentId
 * @param {CastBlueprint} blueprint
 * @returns {{ accent: string, height: number, crest: number, spark: number }}
 */
export function characterVariation(seed, residentId, blueprint) {
  const s = Number.isFinite(+seed) ? Math.floor(+seed) : 0;
  const id = Number.isFinite(+residentId) ? Math.floor(+residentId) : 0;
  const unit = (salt) => {
    let h = (s ^ Math.imul(id + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca77)) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  };
  const accents = blueprint && blueprint.palette && Array.isArray(blueprint.palette.accents)
    && blueprint.palette.accents.length ? blueprint.palette.accents : ACCENT_HUES;
  return {
    accent: accents[Math.floor(unit(1) * accents.length) % accents.length],
    height: 0.94 + unit(2) * 0.12,
    crest: 0.8 + unit(3) * 0.5,
    spark: Math.floor(unit(4) * 1000) / 1000,
  };
}
