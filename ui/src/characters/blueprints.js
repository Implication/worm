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
 * @property {"shell"|"trim"|"accent"|"gold"} tone
 * @property {[number, number, number]} [rot]  optional Euler rotation (radians)
 * @property {string} [role]  named part the per-resident variation scales
 */

/**
 * @typedef {Object} CastBlueprint
 * @property {string} id
 * @property {string} label
 * @property {{ shell: string, trim: string, accent: string, gold: string, accents: string[] }} palette
 * @property {CastGroupDef[]} groups
 * @property {CastPartDef[]} parts
 */

const ACCENT_HUES = Object.freeze(["#22d3ee", "#06b6d4", "#38bdf8", "#2dd4bf"]);

const DIAMOND = Math.PI / 4; // sentai chest emblem: a square turned on its corner

// CYBER HERO — the Neon Sentinel. Colour-coded sentai ranger built from chunky
// boxes: bright spandex suit, white gloves/boots/belt, gold lightning crest and
// chest diamond, glowing visor + lines of justice (white chevron, lit trim).
/** @type {CastBlueprint} */
const CYBER_HERO = {
  id: "cyber-hero",
  label: "Neon Sentinel",
  palette: {
    shell: "#1fb4ee", trim: "#ffffff", accent: "#22d3ee", gold: "#ffd23f",
    accents: [...ACCENT_HUES],
  },
  groups: [
    { id: "body", parent: null, pivot: [0, 0.72, 0] },
    { id: "head", parent: "body", pivot: [0, 0.52, 0] },
    { id: "armL", parent: "body", pivot: [-0.34, 0.44, 0] },
    { id: "armR", parent: "body", pivot: [0.34, 0.44, 0] },
    { id: "legL", parent: null, pivot: [-0.15, 0.62, 0] },
    { id: "legR", parent: null, pivot: [0.15, 0.62, 0] },
  ],
  parts: [
    // Hips, white belt + gold buckle, torso
    { group: "body", size: [0.46, 0.16, 0.27], offset: [0, -0.06, 0], tone: "shell" },
    { group: "body", size: [0.50, 0.085, 0.31], offset: [0, -0.02, 0], tone: "trim" },
    { group: "body", size: [0.13, 0.095, 0.05], offset: [0, -0.02, 0.165], tone: "gold" },
    { group: "body", size: [0.05, 0.05, 0.03], offset: [0, -0.02, 0.19], tone: "accent" },
    { group: "body", size: [0.54, 0.46, 0.31], offset: [0, 0.23, 0], tone: "shell" },

    // Chest: white diamond plate + glowing emblem, white justice chevron
    { group: "body", size: [0.27, 0.27, 0.05], offset: [0, 0.30, 0.165], tone: "trim", rot: [0, 0, DIAMOND] },
    { group: "body", size: [0.12, 0.12, 0.04], offset: [0, 0.30, 0.195], tone: "accent", rot: [0, 0, DIAMOND] },
    { group: "body", size: [0.33, 0.045, 0.035], offset: [-0.155, 0.39, 0.165], tone: "trim", rot: [0, 0, -0.42] },
    { group: "body", size: [0.33, 0.045, 0.035], offset: [0.155, 0.39, 0.165], tone: "trim", rot: [0, 0, 0.42] },

    // Shoulder pads with white caps, white collar
    { group: "body", size: [0.22, 0.16, 0.30], offset: [-0.365, 0.46, 0], tone: "shell" },
    { group: "body", size: [0.22, 0.16, 0.30], offset: [0.365, 0.46, 0], tone: "shell" },
    { group: "body", size: [0.23, 0.05, 0.31], offset: [-0.365, 0.53, 0], tone: "trim" },
    { group: "body", size: [0.23, 0.05, 0.31], offset: [0.365, 0.53, 0], tone: "trim" },
    { group: "body", size: [0.28, 0.06, 0.26], offset: [0, 0.49, 0], tone: "trim" },

    // Helmet: dome, white brow band, big glowing visor, white mouth plate,
    // ear fins, gold lightning crest + forehead bolts
    { group: "head", size: [0.38, 0.34, 0.36], offset: [0, 0.17, 0], tone: "shell" },
    { group: "head", size: [0.40, 0.07, 0.38], offset: [0, 0.28, 0], tone: "trim" },
    { group: "head", size: [0.34, 0.13, 0.06], offset: [0, 0.19, 0.185], tone: "accent" },
    { group: "head", size: [0.26, 0.12, 0.06], offset: [0, 0.08, 0.18], tone: "trim" },
    { group: "head", size: [0.05, 0.18, 0.16], offset: [-0.21, 0.20, -0.02], tone: "trim" },
    { group: "head", size: [0.05, 0.18, 0.16], offset: [0.21, 0.20, -0.02], tone: "trim" },
    { group: "head", size: [0.06, 0.30, 0.14], offset: [0, 0.44, -0.05], tone: "gold", role: "crest" },
    { group: "head", size: [0.11, 0.045, 0.03], offset: [-0.055, 0.335, 0.19], tone: "gold", rot: [0, 0, -0.55] },
    { group: "head", size: [0.11, 0.045, 0.03], offset: [0.055, 0.335, 0.19], tone: "gold", rot: [0, 0, 0.55] },

    // Arms: cyan sleeve, white gloves with lit cuff band
    { group: "armL", size: [0.15, 0.42, 0.17], offset: [0, -0.20, 0], tone: "shell" },
    { group: "armL", size: [0.20, 0.045, 0.22], offset: [0, -0.31, 0], tone: "accent" },
    { group: "armL", size: [0.19, 0.20, 0.21], offset: [0, -0.43, 0.01], tone: "trim" },
    { group: "armR", size: [0.15, 0.42, 0.17], offset: [0, -0.20, 0], tone: "shell" },
    { group: "armR", size: [0.20, 0.045, 0.22], offset: [0, -0.31, 0], tone: "accent" },
    { group: "armR", size: [0.19, 0.20, 0.21], offset: [0, -0.43, 0.01], tone: "trim" },

    // Legs: cyan shin with white side stripe, white boots with lit cuff
    { group: "legL", size: [0.17, 0.50, 0.20], offset: [0, -0.31, 0], tone: "shell" },
    { group: "legL", size: [0.03, 0.46, 0.11], offset: [-0.10, -0.30, 0], tone: "trim" },
    { group: "legL", size: [0.24, 0.035, 0.32], offset: [0, -0.40, 0.03], tone: "accent" },
    { group: "legL", size: [0.21, 0.20, 0.32], offset: [0, -0.51, 0.03], tone: "trim" },
    { group: "legR", size: [0.17, 0.50, 0.20], offset: [0, -0.31, 0], tone: "shell" },
    { group: "legR", size: [0.03, 0.46, 0.11], offset: [0.10, -0.30, 0], tone: "trim" },
    { group: "legR", size: [0.24, 0.035, 0.32], offset: [0, -0.40, 0.03], tone: "accent" },
    { group: "legR", size: [0.21, 0.20, 0.32], offset: [0, -0.51, 0.03], tone: "trim" },
  ],
};

const JAG = 0.3; // glitch shard cant: sharp asymmetric slant, never squared

// CYBER VILLAIN — the Glitch Wraith (#324). The Neon Sentinel's corrupted
// mirror: obsidian shell lit by bright magenta/crimson emissive trim, jagged
// off-kilter glitch shards, horn crown, slit visor, clawed gauntlets and torn
// cloak tails. Sharper, leaner and slightly tilted vs the HERO's square stance.
/** @type {CastBlueprint} */
const CYBER_VILLAIN = {
  id: "cyber-villain",
  label: "Glitch Wraith",
  palette: {
    shell: "#191024", trim: "#ec4899", accent: "#ec4899", gold: "#f43f5e",
    accents: ["#ec4899", "#e11d48", "#f0abfc", "#fb7185"],
  },
  groups: [
    { id: "body", parent: null, pivot: [0, 0.66, 0] },
    { id: "head", parent: "body", pivot: [0.02, 0.62, 0.02], },
    { id: "armL", parent: "body", pivot: [-0.32, 0.50, 0] },
    { id: "armR", parent: "body", pivot: [0.32, 0.50, 0] },
    { id: "legL", parent: null, pivot: [-0.12, 0.56, 0] },
    { id: "legR", parent: null, pivot: [0.12, 0.56, 0] },
  ],
  parts: [
    // Lean obsidian torso + waist, lit with magenta trim
    { group: "body", size: [0.40, 0.13, 0.24], offset: [0, -0.08, 0], tone: "shell" },
    { group: "body", size: [0.44, 0.05, 0.27], offset: [0, -0.03, 0], tone: "trim" },
    { group: "body", size: [0.12, 0.08, 0.05], offset: [0, -0.03, 0.145], tone: "gold" },
    { group: "body", size: [0.045, 0.045, 0.03], offset: [0, -0.03, 0.17], tone: "accent" },
    { group: "body", size: [0.46, 0.52, 0.26], offset: [0, 0.24, 0], tone: "shell" },

    // Glitched chest shards, jagged asymmetric slants
    { group: "body", size: [0.24, 0.30, 0.05], offset: [0.02, 0.31, 0.15], tone: "accent", rot: [0, 0, JAG] },
    { group: "body", size: [0.13, 0.17, 0.04], offset: [-0.13, 0.20, 0.155], tone: "trim", rot: [0, 0, -JAG] },
    { group: "body", size: [0.10, 0.12, 0.04], offset: [0.15, 0.42, 0.155], tone: "gold", rot: [0, 0, -JAG * 0.8] },

    // Torn cloak tails: asymmetric crimson shards trailing behind
    { group: "body", size: [0.15, 0.44, 0.035], offset: [-0.17, -0.05, -0.14], tone: "trim", rot: [0.12, 0, 0.24] },
    { group: "body", size: [0.13, 0.54, 0.035], offset: [0.03, -0.10, -0.15], tone: "shell", rot: [-0.1, 0, -0.06] },
    { group: "body", size: [0.14, 0.38, 0.035], offset: [0.19, -0.02, -0.13], tone: "accent", rot: [0.1, 0, -0.3] },

    // Spiked shoulders + collar (the left one juts higher — off-kilter)
    { group: "body", size: [0.20, 0.14, 0.27], offset: [-0.35, 0.50, 0], tone: "shell" },
    { group: "body", size: [0.20, 0.14, 0.27], offset: [0.35, 0.50, 0], tone: "shell" },
    { group: "body", size: [0.08, 0.18, 0.10], offset: [-0.35, 0.63, 0], tone: "accent", rot: [0, 0, 0.35] },
    { group: "body", size: [0.08, 0.14, 0.10], offset: [0.35, 0.61, 0], tone: "trim", rot: [0, 0, -0.4] },
    { group: "body", size: [0.05, 0.12, 0.07], offset: [-0.28, 0.57, 0.06], tone: "gold", rot: [0, 0, 0.2] },
    { group: "body", size: [0.05, 0.10, 0.07], offset: [0.28, 0.56, -0.06], tone: "gold", rot: [0, 0, -0.25] },
    { group: "body", size: [0.24, 0.05, 0.22], offset: [0, 0.52, 0], tone: "trim" },

    // Head: jagged hood, slit visor, horn crown
    { group: "head", size: [0.34, 0.30, 0.32], offset: [0.02, 0.15, 0], tone: "shell" },
    { group: "head", size: [0.38, 0.10, 0.35], offset: [0.02, 0.27, -0.02], tone: "trim", rot: [0, 0, -0.12] },
    { group: "head", size: [0.26, 0.06, 0.05], offset: [0.02, 0.16, 0.165], tone: "accent" },
    { group: "head", size: [0.18, 0.08, 0.05], offset: [0.02, 0.05, 0.16], tone: "trim" },
    { group: "head", size: [0.07, 0.20, 0.09], offset: [-0.09, 0.38, -0.02], tone: "accent", rot: [0, 0, 0.22] },
    { group: "head", size: [0.06, 0.15, 0.08], offset: [0.02, 0.41, -0.04], tone: "gold", role: "crest" },
    { group: "head", size: [0.07, 0.17, 0.09], offset: [0.12, 0.36, -0.02], tone: "trim", rot: [0, 0, -0.28] },
    { group: "head", size: [0.05, 0.12, 0.06], offset: [-0.16, 0.30, 0.04], tone: "trim", rot: [0, 0, 0.4] },

    // Long clawed arms: sharp elbows, crimson gauntlet cuffs, claw fingers
    { group: "armL", size: [0.13, 0.44, 0.15], offset: [0, -0.21, 0], tone: "shell" },
    { group: "armL", size: [0.17, 0.04, 0.20], offset: [0, -0.32, 0], tone: "accent" },
    { group: "armL", size: [0.17, 0.17, 0.19], offset: [0, -0.44, 0.01], tone: "trim" },
    { group: "armL", size: [0.035, 0.11, 0.05], offset: [-0.05, -0.57, 0.04], tone: "accent", rot: [0.3, 0, 0.12] },
    { group: "armL", size: [0.035, 0.11, 0.05], offset: [0.01, -0.58, 0.04], tone: "accent", rot: [0.3, 0, 0] },
    { group: "armL", size: [0.035, 0.11, 0.05], offset: [0.07, -0.57, 0.04], tone: "accent", rot: [0.3, 0, -0.12] },
    { group: "armR", size: [0.13, 0.44, 0.15], offset: [0, -0.21, 0], tone: "shell" },
    { group: "armR", size: [0.17, 0.04, 0.20], offset: [0, -0.32, 0], tone: "accent" },
    { group: "armR", size: [0.17, 0.17, 0.19], offset: [0, -0.44, 0.01], tone: "trim" },
    { group: "armR", size: [0.035, 0.11, 0.05], offset: [-0.07, -0.57, 0.04], tone: "accent", rot: [0.3, 0, 0.12] },
    { group: "armR", size: [0.035, 0.11, 0.05], offset: [-0.01, -0.58, 0.04], tone: "accent", rot: [0.3, 0, 0] },
    { group: "armR", size: [0.035, 0.11, 0.05], offset: [0.05, -0.57, 0.04], tone: "accent", rot: [0.3, 0, -0.12] },

    // Narrow digitigrade legs, crimson knees, clawed feet
    { group: "legL", size: [0.13, 0.46, 0.16], offset: [0, -0.29, 0], tone: "shell" },
    { group: "legL", size: [0.15, 0.05, 0.18], offset: [0, -0.28, 0.02], tone: "accent" },
    { group: "legL", size: [0.17, 0.17, 0.26], offset: [0, -0.48, 0.04], tone: "trim" },
    { group: "legL", size: [0.035, 0.09, 0.06], offset: [0, -0.53, 0.18], tone: "gold", rot: [0.35, 0, 0] },
    { group: "legR", size: [0.13, 0.46, 0.16], offset: [0, -0.29, 0], tone: "shell" },
    { group: "legR", size: [0.15, 0.05, 0.18], offset: [0, -0.28, 0.02], tone: "accent" },
    { group: "legR", size: [0.17, 0.17, 0.26], offset: [0, -0.48, 0.04], tone: "trim" },
    { group: "legR", size: [0.035, 0.09, 0.06], offset: [0, -0.53, 0.18], tone: "gold", rot: [0.35, 0, 0] },
  ],
};

// CYBER KEEPER — Lamp-bot (#323). Squat, stoic archivist automaton: rounded
// boxy chassis, lantern head with a warm amber beacon, glass core, shelf/drawer
// torso with brass keys, stubby limbs, antenna. Warm amber/gold with teal
// trim; clearly non-HERO proportions (wide low body, heavy short legs).
/** @type {CastBlueprint} */
const CYBER_KEEPER = {
  id: "cyber-keeper",
  label: "Lamp-bot",
  palette: {
    shell: "#f59e0b", trim: "#14b8a6", accent: "#f59e0b", gold: "#d97706",
    accents: ["#f59e0b", "#fbbf24", "#14b8a6", "#fde68a"],
  },
  groups: [
    { id: "body", parent: null, pivot: [0, 0.52, 0] },
    { id: "head", parent: "body", pivot: [0, 0.44, 0] },
    { id: "armL", parent: "body", pivot: [-0.38, 0.30, 0] },
    { id: "armR", parent: "body", pivot: [0.38, 0.30, 0] },
    { id: "legL", parent: null, pivot: [-0.16, 0.40, 0] },
    { id: "legR", parent: null, pivot: [0.16, 0.40, 0] },
  ],
  parts: [
    // Boxy wide chassis with rounded corner blocks + teal band
    { group: "body", size: [0.58, 0.42, 0.40], offset: [0, 0.18, 0], tone: "shell" },
    { group: "body", size: [0.62, 0.07, 0.44], offset: [0, 0.40, 0], tone: "trim" },
    { group: "body", size: [0.52, 0.06, 0.38], offset: [0, -0.05, 0], tone: "trim" },
    { group: "body", size: [0.10, 0.10, 0.10], offset: [-0.27, 0.42, 0.18], tone: "shell" },
    { group: "body", size: [0.10, 0.10, 0.10], offset: [0.27, 0.42, 0.18], tone: "shell" },
    { group: "body", size: [0.10, 0.10, 0.10], offset: [-0.27, 0.42, -0.18], tone: "shell" },
    { group: "body", size: [0.10, 0.10, 0.10], offset: [0.27, 0.42, -0.18], tone: "shell" },

    // Glass core: lit amber window with brass bezel
    { group: "body", size: [0.26, 0.26, 0.05], offset: [0, 0.20, 0.205], tone: "gold" },
    { group: "body", size: [0.18, 0.18, 0.05], offset: [0, 0.20, 0.225], tone: "accent" },

    // Shelf torso: brass keys + archive labels on the chest shelf
    { group: "body", size: [0.44, 0.05, 0.30], offset: [0, 0.05, 0.08], tone: "trim" },
    { group: "body", size: [0.05, 0.11, 0.05], offset: [-0.14, 0.12, 0.10], tone: "gold" },
    { group: "body", size: [0.05, 0.11, 0.05], offset: [-0.02, 0.12, 0.10], tone: "gold" },
    { group: "body", size: [0.05, 0.11, 0.05], offset: [0.10, 0.12, 0.10], tone: "gold" },
    { group: "body", size: [0.10, 0.06, 0.02], offset: [0.16, 0.33, 0.205], tone: "trim" },
    { group: "body", size: [0.10, 0.06, 0.02], offset: [-0.16, 0.33, 0.205], tone: "trim" },

    // Lantern head: drum body, glowing amber beacon, single big lens
    { group: "head", size: [0.34, 0.30, 0.32], offset: [0, 0.16, 0], tone: "shell" },
    { group: "head", size: [0.38, 0.06, 0.36], offset: [0, 0.33, 0], tone: "trim" },
    { group: "head", size: [0.30, 0.06, 0.28], offset: [0, 0.005, 0], tone: "trim" },
    { group: "head", size: [0.20, 0.20, 0.06], offset: [0, 0.17, 0.165], tone: "accent" },
    { group: "head", size: [0.26, 0.26, 0.04], offset: [0, 0.17, 0.155], tone: "gold" },
    // Beacon flame inside the lantern + antenna mast with a lit tip
    { group: "head", size: [0.05, 0.24, 0.05], offset: [0, 0.50, 0], tone: "trim" },
    { group: "head", size: [0.09, 0.12, 0.09], offset: [0, 0.66, 0], tone: "gold", role: "crest" },
    { group: "head", size: [0.05, 0.07, 0.05], offset: [-0.20, 0.20, -0.10], tone: "trim" },
    { group: "head", size: [0.05, 0.07, 0.05], offset: [0.20, 0.20, -0.10], tone: "trim" },

    // Stubby arms: short sleeve, brass joint, mitten claw with teal cuff
    { group: "armL", size: [0.15, 0.24, 0.17], offset: [0, -0.11, 0], tone: "shell" },
    { group: "armL", size: [0.16, 0.05, 0.19], offset: [0, -0.20, 0], tone: "trim" },
    { group: "armL", size: [0.17, 0.13, 0.19], offset: [0, -0.29, 0.01], tone: "gold" },
    { group: "armL", size: [0.06, 0.07, 0.08], offset: [-0.05, -0.38, 0.05], tone: "accent" },
    { group: "armL", size: [0.06, 0.07, 0.08], offset: [0.05, -0.38, 0.05], tone: "accent" },
    { group: "armR", size: [0.15, 0.24, 0.17], offset: [0, -0.11, 0], tone: "shell" },
    { group: "armR", size: [0.16, 0.05, 0.19], offset: [0, -0.20, 0], tone: "trim" },
    { group: "armR", size: [0.17, 0.13, 0.19], offset: [0, -0.29, 0.01], tone: "gold" },
    { group: "armR", size: [0.06, 0.07, 0.08], offset: [-0.05, -0.38, 0.05], tone: "accent" },
    { group: "armR", size: [0.06, 0.07, 0.08], offset: [0.05, -0.38, 0.05], tone: "accent" },

    // Heavy stubby legs: drum hips, brass knees, wide flat feet
    { group: "legL", size: [0.19, 0.26, 0.22], offset: [0, -0.15, 0], tone: "shell" },
    { group: "legL", size: [0.20, 0.06, 0.23], offset: [0, -0.20, 0], tone: "gold" },
    { group: "legL", size: [0.24, 0.12, 0.30], offset: [0, -0.34, 0.04], tone: "trim" },
    { group: "legL", size: [0.22, 0.04, 0.26], offset: [0, -0.395, 0.04], tone: "shell" },
    { group: "legR", size: [0.19, 0.26, 0.22], offset: [0, -0.15, 0], tone: "shell" },
    { group: "legR", size: [0.20, 0.06, 0.23], offset: [0, -0.20, 0], tone: "gold" },
    { group: "legR", size: [0.24, 0.12, 0.30], offset: [0, -0.34, 0.04], tone: "trim" },
    { group: "legR", size: [0.22, 0.04, 0.26], offset: [0, -0.395, 0.04], tone: "shell" },
  ],
};

// CYBER ANOMALY — the 1920s Explorer (#325). Out-of-place sepia adventurer:
// pith helmet with brass goggles, long trench coat tails, belt with compass +
// medal, leather satchel, tall boots, rolled map on the back. Khaki/brown/brass
// palette with lit gold/amber pieces so it reads on the dark cyber night.
/** @type {CastBlueprint} */
const CYBER_ANOMALY = {
  id: "cyber-anomaly",
  label: "1920s Explorer",
  palette: {
    shell: "#a78bfa", trim: "#b45309", accent: "#a78bfa", gold: "#eab308",
    accents: ["#a78bfa", "#fbbf24", "#b45309", "#fde68a"],
  },
  groups: [
    { id: "body", parent: null, pivot: [0, 0.70, 0] },
    { id: "head", parent: "body", pivot: [0, 0.50, 0] },
    { id: "armL", parent: "body", pivot: [-0.33, 0.42, 0] },
    { id: "armR", parent: "body", pivot: [0.33, 0.42, 0] },
    { id: "legL", parent: null, pivot: [-0.14, 0.60, 0] },
    { id: "legR", parent: null, pivot: [0.14, 0.60, 0] },
  ],
  parts: [
    // Torso: waist belt with compass + medal, coat body, brass buttons
    { group: "body", size: [0.44, 0.14, 0.26], offset: [0, -0.06, 0], tone: "trim" },
    { group: "body", size: [0.48, 0.06, 0.30], offset: [0, -0.02, 0], tone: "gold" },
    { group: "body", size: [0.08, 0.09, 0.05], offset: [0.10, -0.02, 0.155], tone: "accent" },
    { group: "body", size: [0.07, 0.07, 0.04], offset: [-0.13, -0.10, 0.155], tone: "gold" },
    { group: "body", size: [0.52, 0.44, 0.30], offset: [0, 0.22, 0], tone: "shell" },
    { group: "body", size: [0.06, 0.06, 0.035], offset: [-0.10, 0.30, 0.165], tone: "gold" },
    { group: "body", size: [0.06, 0.06, 0.035], offset: [0.10, 0.30, 0.165], tone: "gold" },
    { group: "body", size: [0.06, 0.06, 0.035], offset: [-0.10, 0.16, 0.165], tone: "gold" },
    { group: "body", size: [0.06, 0.06, 0.035], offset: [0.10, 0.16, 0.165], tone: "gold" },
    { group: "body", size: [0.26, 0.07, 0.24], offset: [0, 0.47, 0], tone: "trim" },

    // Trench coat tails: long asymmetric flaps flaring behind the knees
    { group: "body", size: [0.18, 0.46, 0.04], offset: [-0.13, -0.22, -0.14], tone: "shell", rot: [0.15, 0, 0.14] },
    { group: "body", size: [0.16, 0.40, 0.04], offset: [0.12, -0.19, -0.145], tone: "trim", rot: [0.12, 0, -0.16] },
    { group: "body", size: [0.10, 0.20, 0.035], offset: [0.0, -0.30, -0.15], tone: "shell", rot: [0.1, 0, 0.02] },

    // Leather satchel on the hip + rolled map strapped to the back
    { group: "body", size: [0.20, 0.17, 0.10], offset: [-0.30, 0.02, 0.10], tone: "trim" },
    { group: "body", size: [0.21, 0.05, 0.11], offset: [-0.30, 0.10, 0.10], tone: "gold" },
    { group: "body", size: [0.05, 0.05, 0.03], offset: [-0.30, 0.02, 0.16], tone: "accent" },
    { group: "body", size: [0.34, 0.09, 0.09], offset: [0, 0.30, -0.19], tone: "trim", rot: [0, 0, 1.35] },
    { group: "body", size: [0.36, 0.05, 0.05], offset: [0, 0.24, -0.19], tone: "gold" },

    // Head: pith helmet with brim, brass goggle band + twin lenses
    { group: "head", size: [0.34, 0.26, 0.32], offset: [0, 0.14, 0], tone: "trim" },
    { group: "head", size: [0.44, 0.05, 0.42], offset: [0, 0.24, 0], tone: "trim" },
    { group: "head", size: [0.36, 0.05, 0.34], offset: [0, 0.285, 0], tone: "gold" },
    { group: "head", size: [0.30, 0.06, 0.05], offset: [0, 0.17, 0.165], tone: "gold" },
    { group: "head", size: [0.09, 0.09, 0.05], offset: [-0.09, 0.17, 0.175], tone: "accent" },
    { group: "head", size: [0.09, 0.09, 0.05], offset: [0.09, 0.17, 0.175], tone: "accent" },
    { group: "head", size: [0.26, 0.10, 0.06], offset: [0, 0.05, 0.16], tone: "shell" },
    // Helmet plume/finial is the crest (deterministic variation scales it)
    { group: "head", size: [0.06, 0.14, 0.06], offset: [0, 0.38, -0.02], tone: "gold", role: "crest" },

    // Arms: coat sleeves, brass cuff buttons, gloved hands
    { group: "armL", size: [0.15, 0.40, 0.17], offset: [0, -0.19, 0], tone: "shell" },
    { group: "armL", size: [0.18, 0.05, 0.20], offset: [0, -0.32, 0], tone: "gold" },
    { group: "armL", size: [0.16, 0.16, 0.18], offset: [0, -0.43, 0.01], tone: "trim" },
    { group: "armR", size: [0.15, 0.40, 0.17], offset: [0, -0.19, 0], tone: "shell" },
    { group: "armR", size: [0.18, 0.05, 0.20], offset: [0, -0.32, 0], tone: "gold" },
    { group: "armR", size: [0.16, 0.16, 0.18], offset: [0, -0.43, 0.01], tone: "trim" },

    // Tall boots with folded cuffs over the trousers
    { group: "legL", size: [0.16, 0.42, 0.19], offset: [0, -0.26, 0], tone: "shell" },
    { group: "legL", size: [0.19, 0.08, 0.22], offset: [0, -0.34, 0], tone: "trim" },
    { group: "legL", size: [0.20, 0.24, 0.30], offset: [0, -0.48, 0.04], tone: "trim" },
    { group: "legL", size: [0.21, 0.05, 0.31], offset: [0, -0.57, 0.04], tone: "gold" },
    { group: "legR", size: [0.16, 0.42, 0.19], offset: [0, -0.26, 0], tone: "shell" },
    { group: "legR", size: [0.19, 0.08, 0.22], offset: [0, -0.34, 0], tone: "trim" },
    { group: "legR", size: [0.20, 0.24, 0.30], offset: [0, -0.48, 0.04], tone: "trim" },
    { group: "legR", size: [0.21, 0.05, 0.31], offset: [0, -0.57, 0.04], tone: "gold" },
  ],
};

/** Theme → archetype → blueprint. Sparse on purpose; absence = box fallback. */
/** @type {Record<string, Record<string, CastBlueprint>>} */
export const CAST_BLUEPRINTS = Object.freeze({
  CYBER: Object.freeze({
    HERO: CYBER_HERO, VILLAIN: CYBER_VILLAIN, KEEPER: CYBER_KEEPER, ANOMALY: CYBER_ANOMALY,
  }),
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
