// Sunlit glacier outpost diorama (epic #248, N1 #254): palette, authored
// prop templates and placement tables. Pure data — arctic.js turns it into
// instanced voxel batches.

/** @typedef {{x:number,y:number,z:number,sx:number,sy:number,sz:number,c:string,k:string}} ArcticBox */
/** @typedef {[string, number, number, number, number]} ArcticPlacement */
/** @typedef {[number, number, number, number, number]} ArcticFloe */
/** @typedef {[string, number, number, number, number, number]} ArcticPenguin */
/** @typedef {[number, number, number, number]} ArcticFarConifer */
/** @typedef {[number, number, number, number]} ArcticPeak */

// ---- Palette: sunlit winter morning -------------------------------------
export const ARCTIC_PAL = Object.freeze({
  SNOW: "#f1f5f9", SNOW_L: "#fafdff", SNOW_D: "#dbe8f3", SNOW_S: "#b9d3e8",
  ICE: "#bae6fd", ICE_L: "#e0f2fe", ICE_M: "#8fd0ee", ICE_D: "#5fb2dd",
  CREV: "#0e7490", CREV_D: "#0284c7",
  WATER: "#0e7490", WATER_L: "#0b87ad", WATER_S: "#38bdf8", FOAM: "#e6f4fb",
  TIMBER: "#7c4a21", TIMBER_D: "#5a3416", TIMBER_L: "#9c6434",
  STEEL: "#8b98a6", STEEL_D: "#5f6c7a", STEEL_L: "#b6c2cd",
  STONE: "#8d98a3", STONE_D: "#636e7a", STONE_L: "#aab5bf",
  BRASS: "#b8833a", BRASS_L: "#e0b25a",
  AMBER: "#f59e0b", AMBER_L: "#ffd27a", COPPER: "#b87333",
  RED: "#dc2626", RED_D: "#a81c1c", BEACON: "#ef4444",
  PINE_D: "#1f4a44", PINE: "#2a5f57", PINE_L: "#357a6c",
  PENG_D: "#1e2b3a", PENG_W: "#f8fafc", BEAK: "#f59e0b",
  // expedition-era accents (parkas, tents, wildlife, vessels)
  ORANGE: "#f97316", ORANGE_D: "#c2410c", ORANGE_L: "#fb923c",
  DARK: "#1f2937",
  SEAL: "#8a7f78", SEAL_D: "#5e5550", SEAL_L: "#b3a79e",
  HUSKY: "#64748b", HUSKY_D: "#475569", HUSKY_W: "#e8edf2",
  NARWHAL: "#4b6b8a", NARWHAL_L: "#93b4cc", TUSK: "#f3e8d8",
  EMP_GOLD: "#fbbf24", EMP_GREY: "#9ca3af",
});
const P = ARCTIC_PAL;

/**
 * Template box. y is the box BOTTOM in template space; +z is the face the
 * default camera sees. k selects the batch: s structure, g glow, i ice, w water.
 * @returns {ArcticBox}
 */
export function B(x, y, z, sx, sy, sz, c, k = "s") {
  return { x, y, z, sx, sy, sz, c, k };
}

// ---- Prop templates (local frame, y bottom, +z faces the camera) --------
export const PROPS = Object.freeze({
  // Timber + weathered-steel research hut on stilts, ~4.8 tall.
  hut: [
    B(-1.2, 0, -0.95, 0.22, 1.15, 0.22, P.TIMBER_D), B(1.2, 0, -0.95, 0.22, 1.15, 0.22, P.TIMBER_D),
    B(-1.2, 0, 0.95, 0.22, 1.15, 0.22, P.TIMBER_D), B(1.2, 0, 0.95, 0.22, 1.15, 0.22, P.TIMBER_D),
    B(0, 0.5, -0.95, 2.6, 0.12, 0.14, P.TIMBER), B(0, 0.5, 0.95, 2.6, 0.12, 0.14, P.TIMBER),
    B(0, 1.15, 0, 3.5, 0.22, 3.0, P.TIMBER),
    B(0, 1.07, 0, 3.62, 0.1, 3.12, P.TIMBER_D),
    B(0, 1.37, 0, 3.0, 1.7, 2.5, P.STEEL),
    B(-1.46, 1.37, -1.21, 0.18, 1.7, 0.18, P.TIMBER_D), B(1.46, 1.37, -1.21, 0.18, 1.7, 0.18, P.TIMBER_D),
    B(-1.46, 1.37, 1.21, 0.18, 1.7, 0.18, P.TIMBER_D), B(1.46, 1.37, 1.21, 0.18, 1.7, 0.18, P.TIMBER_D),
    B(0, 2.97, 0, 3.1, 0.16, 2.6, P.TIMBER),
    B(0, 1.37, 1.27, 3.04, 0.16, 0.08, P.TIMBER_D),
    // stepped snow-laden roof
    B(0, 3.13, 0, 3.6, 0.18, 3.0, P.STEEL_D),
    B(0, 3.31, 0, 3.05, 0.24, 2.45, P.STEEL),
    B(0, 3.55, 0, 2.2, 0.22, 1.6, P.STEEL_L),
    B(0, 3.77, 0, 1.2, 0.16, 0.85, P.STEEL_D),
    B(0, 3.33, 0, 3.08, 0.08, 2.48, P.SNOW),
    B(0, 3.57, 0, 2.23, 0.08, 1.63, P.SNOW),
    B(0, 3.79, 0, 1.23, 0.08, 0.88, P.SNOW_L),
    // warm amber windows
    B(-0.78, 1.72, 1.26, 0.62, 0.64, 0.06, P.AMBER_L, "g"),
    B(0.78, 1.72, 1.26, 0.62, 0.64, 0.06, P.AMBER_L, "g"),
    B(-1.51, 1.85, 0, 0.06, 0.55, 0.66, P.AMBER, "g"),
    B(1.51, 1.85, 0, 0.06, 0.55, 0.66, P.AMBER, "g"),
    // door, transom, porch light
    B(0, 1.37, 1.26, 0.72, 1.32, 0.08, P.TIMBER_D),
    B(0, 2.72, 1.27, 0.56, 0.14, 0.07, P.AMBER, "g"),
    B(0.52, 2.42, 1.3, 0.16, 0.12, 0.12, P.AMBER_L, "g"),
    B(0.52, 2.54, 1.28, 0.1, 0.1, 0.14, P.COPPER),
    // stove pipe + snow cap
    B(0.82, 3.55, -0.5, 0.18, 1.05, 0.18, P.STEEL_D),
    B(0.82, 4.6, -0.5, 0.32, 0.08, 0.32, P.STEEL_D),
    B(0.82, 4.68, -0.5, 0.34, 0.07, 0.34, P.SNOW),
  ],

  // Two-storey research block, ~6.6 tall.
  hutTall: [
    B(-1.2, 0, -1.0, 0.24, 1.3, 0.24, P.TIMBER_D), B(1.2, 0, -1.0, 0.24, 1.3, 0.24, P.TIMBER_D),
    B(-1.2, 0, 1.0, 0.24, 1.3, 0.24, P.TIMBER_D), B(1.2, 0, 1.0, 0.24, 1.3, 0.24, P.TIMBER_D),
    B(0, 0.55, -1.0, 2.6, 0.12, 0.14, P.TIMBER), B(0, 0.55, 1.0, 2.6, 0.12, 0.14, P.TIMBER),
    B(0, 1.3, 0, 3.6, 0.22, 3.0, P.TIMBER),
    B(0, 1.22, 0, 3.72, 0.1, 3.12, P.TIMBER_D),
    B(0, 1.52, 0, 3.1, 1.75, 2.6, P.STEEL),
    B(-1.53, 1.52, -1.28, 0.18, 1.75, 0.18, P.TIMBER_D), B(1.53, 1.52, -1.28, 0.18, 1.75, 0.18, P.TIMBER_D),
    B(-1.53, 1.52, 1.28, 0.18, 1.75, 0.18, P.TIMBER_D), B(1.53, 1.52, 1.28, 0.18, 1.75, 0.18, P.TIMBER_D),
    B(0, 3.27, 0, 3.2, 0.18, 2.7, P.TIMBER),
    B(0, 3.45, 0, 3.0, 1.55, 2.5, P.TIMBER),
    B(-1.46, 3.45, -1.18, 0.16, 1.55, 0.16, P.TIMBER_D), B(1.46, 3.45, -1.18, 0.16, 1.55, 0.16, P.TIMBER_D),
    B(-1.46, 3.45, 1.18, 0.16, 1.55, 0.16, P.TIMBER_D), B(1.46, 3.45, 1.18, 0.16, 1.55, 0.16, P.TIMBER_D),
    B(0, 5.0, 0, 3.7, 0.18, 3.0, P.STEEL_D),
    B(0, 5.18, 0, 3.15, 0.24, 2.45, P.STEEL),
    B(0, 5.42, 0, 2.3, 0.22, 1.7, P.STEEL_L),
    B(0, 5.64, 0, 1.3, 0.16, 0.9, P.STEEL_D),
    B(0, 5.2, 0, 3.18, 0.08, 2.48, P.SNOW),
    B(0, 5.44, 0, 2.33, 0.08, 1.73, P.SNOW),
    B(0, 5.66, 0, 1.33, 0.08, 0.93, P.SNOW_L),
    B(-0.72, 3.85, 1.26, 0.6, 0.62, 0.06, P.AMBER_L, "g"),
    B(0.72, 3.85, 1.26, 0.6, 0.62, 0.06, P.AMBER_L, "g"),
    B(-0.8, 2.0, 1.31, 0.62, 0.68, 0.06, P.AMBER_L, "g"),
    B(0.8, 2.0, 1.31, 0.62, 0.68, 0.06, P.AMBER_L, "g"),
    B(-1.56, 2.1, 0.2, 0.06, 0.55, 0.7, P.AMBER, "g"),
    B(1.56, 2.1, -0.2, 0.06, 0.55, 0.7, P.AMBER, "g"),
    B(-0.1, 1.52, 1.3, 0.7, 1.3, 0.08, P.TIMBER_D),
    B(-0.1, 2.86, 1.31, 0.54, 0.14, 0.07, P.AMBER, "g"),
    B(0.62, 2.62, 1.34, 0.16, 0.12, 0.12, P.AMBER_L, "g"),
    B(0.9, 5.45, -0.55, 0.18, 1.0, 0.18, P.STEEL_D),
    B(0.9, 6.45, -0.55, 0.32, 0.08, 0.32, P.STEEL_D),
    B(0.9, 6.53, -0.55, 0.34, 0.07, 0.34, P.SNOW),
  ],

  // Compact store shed, ~2.2 tall.
  shed: [
    B(0, 0, 0, 1.9, 0.18, 1.7, P.STONE_D),
    B(0, 0.18, 0, 1.6, 1.42, 1.4, P.TIMBER),
    B(-0.73, 0.18, -0.63, 0.14, 1.42, 0.14, P.TIMBER_D), B(0.73, 0.18, -0.63, 0.14, 1.42, 0.14, P.TIMBER_D),
    B(-0.73, 0.18, 0.63, 0.14, 1.42, 0.14, P.TIMBER_D), B(0.73, 0.18, 0.63, 0.14, 1.42, 0.14, P.TIMBER_D),
    B(0, 0.18, 0.72, 0.6, 1.1, 0.06, P.STEEL_D),
    B(0.45, 0.95, 0.72, 0.28, 0.26, 0.05, P.AMBER_L, "g"),
    B(0, 1.6, 0, 2.0, 0.16, 1.8, P.STEEL_D),
    B(0, 1.76, 0, 1.5, 0.2, 1.3, P.STEEL),
    B(0, 1.96, 0, 0.9, 0.14, 0.75, P.STEEL_D),
    B(0, 1.78, 0, 1.53, 0.08, 1.33, P.SNOW),
    B(0, 1.98, 0, 0.93, 0.07, 0.78, P.SNOW_L),
  ],

  // Supply deck: planked platform on short posts with crates on it.
  supplyDeck: [
    B(-0.85, 0, -0.6, 0.14, 0.5, 0.14, P.TIMBER_D), B(0.85, 0, -0.6, 0.14, 0.5, 0.14, P.TIMBER_D),
    B(-0.85, 0, 0.6, 0.14, 0.5, 0.14, P.TIMBER_D), B(0.85, 0, 0.6, 0.14, 0.5, 0.14, P.TIMBER_D),
    B(0, 0.5, 0, 2.3, 0.14, 1.8, P.TIMBER),
    B(0, 0.42, 0, 2.38, 0.08, 1.88, P.TIMBER_D),
    B(0, 0.64, 0.86, 2.1, 0.06, 0.1, P.SNOW),
    B(-0.6, 0.64, -0.3, 0.6, 0.5, 0.56, P.TIMBER_L),
    B(-0.6, 1.14, -0.3, 0.56, 0.06, 0.52, P.SNOW),
    B(0.35, 0.64, 0.15, 0.52, 0.44, 0.5, P.STEEL_D),
    B(0.35, 1.08, 0.15, 0.5, 0.06, 0.48, P.SNOW),
    B(0.55, 0.64, -0.5, 0.4, 0.4, 0.4, P.TIMBER),
  ],

  // Ridge-top cable terminal (deck at local y 0; sheave centre at 0,1.05,-1.0).
  topStation: [
    B(0, 0, 0, 3.2, 0.22, 2.6, P.TIMBER),
    B(0, -0.06, 0, 3.3, 0.08, 2.7, P.TIMBER_D),
    B(-1.15, 0.22, -0.75, 0.16, 1.5, 0.16, P.TIMBER_D), B(1.15, 0.22, -0.75, 0.16, 1.5, 0.16, P.TIMBER_D),
    B(-1.15, 0.22, 0.75, 0.16, 1.5, 0.16, P.TIMBER_D), B(1.15, 0.22, 0.75, 0.16, 1.5, 0.16, P.TIMBER_D),
    B(0, 1.72, 0, 3.5, 0.16, 2.9, P.STEEL_D),
    B(0, 1.88, 0, 3.56, 0.1, 2.96, P.SNOW),
    B(0, 1.98, 0, 2.0, 0.12, 1.5, P.STEEL),
    B(0, 2.1, 0, 2.04, 0.07, 1.54, P.SNOW_L),
    // sheave gantry overhangs the cable edge at local -z
    B(-0.28, 0.96, -1.0, 0.08, 0.08, 0.5, P.STEEL_D), B(0.28, 0.96, -1.0, 0.08, 0.08, 0.5, P.STEEL_D),
    B(0, 0.92, -1.0, 0.72, 0.26, 0.24, P.STEEL),
    B(0, 0.99, -1.0, 0.14, 0.12, 0.28, P.BRASS_L),
    // boarding rail + steps on the cable-facing side (the side we see)
    B(0, 0.82, -1.15, 2.2, 0.08, 0.08, P.STEEL_D),
    B(-1.0, 0.22, -1.15, 0.1, 0.62, 0.1, P.STEEL_D), B(0, 0.22, -1.15, 0.1, 0.62, 0.1, P.STEEL_D), B(1.0, 0.22, -1.15, 0.1, 0.62, 0.1, P.STEEL_D),
    B(0, -0.06, -1.46, 1.6, 0.18, 0.32, P.TIMBER),
    B(1.05, 1.46, -0.95, 0.16, 0.18, 0.16, P.AMBER_L, "g"),
    B(1.05, 1.62, -0.95, 0.22, 0.06, 0.22, P.COPPER),
  ],

  // Lattice cable pylon, 3.0 tall; sheave centres at 2.86, cable lanes at local x ±0.28.
  pylon: [
    B(-0.4, 0, -0.4, 0.12, 2.7, 0.12, P.STEEL), B(0.4, 0, -0.4, 0.12, 2.7, 0.12, P.STEEL),
    B(-0.4, 0, 0.4, 0.12, 2.7, 0.12, P.STEEL), B(0.4, 0, 0.4, 0.12, 2.7, 0.12, P.STEEL),
    B(0, 0.65, -0.4, 0.92, 0.07, 0.07, P.STEEL_D), B(0, 0.65, 0.4, 0.92, 0.07, 0.07, P.STEEL_D),
    B(-0.4, 0.65, 0, 0.07, 0.07, 0.92, P.STEEL_D), B(0.4, 0.65, 0, 0.07, 0.07, 0.92, P.STEEL_D),
    B(0, 1.35, -0.4, 0.92, 0.07, 0.07, P.STEEL_D), B(0, 1.35, 0.4, 0.92, 0.07, 0.07, P.STEEL_D),
    B(-0.4, 1.35, 0, 0.07, 0.07, 0.92, P.STEEL_D), B(0.4, 1.35, 0, 0.07, 0.07, 0.92, P.STEEL_D),
    B(0, 2.05, -0.4, 0.92, 0.07, 0.07, P.STEEL_D), B(0, 2.05, 0.4, 0.92, 0.07, 0.07, P.STEEL_D),
    B(-0.4, 2.05, 0, 0.07, 0.07, 0.92, P.STEEL_D), B(0.4, 2.05, 0, 0.07, 0.07, 0.92, P.STEEL_D),
    B(0, 2.62, 0, 1.5, 0.14, 0.16, P.STEEL_D),
    B(0, 2.76, 0, 1.3, 0.06, 0.18, P.SNOW),
    B(-0.28, 2.74, 0, 0.3, 0.24, 0.22, P.STEEL), B(0.28, 2.74, 0, 0.3, 0.24, 0.22, P.STEEL),
    B(-0.28, 2.8, 0, 0.12, 0.12, 0.26, P.BRASS_L), B(0.28, 2.8, 0, 0.12, 0.12, 0.26, P.BRASS_L),
  ],

  // Timber village lift station (deck at 1.25; sheave centre at 0,3.35,-1.15).
  liftStation: [
    B(-1.45, 0, -1.0, 0.2, 1.25, 0.2, P.TIMBER_D), B(1.45, 0, -1.0, 0.2, 1.25, 0.2, P.TIMBER_D),
    B(-1.45, 0, 1.0, 0.2, 1.25, 0.2, P.TIMBER_D), B(1.45, 0, 1.0, 0.2, 1.25, 0.2, P.TIMBER_D),
    B(0, 0.5, -1.0, 3.0, 0.1, 0.12, P.TIMBER), B(0, 0.5, 1.0, 3.0, 0.1, 0.12, P.TIMBER),
    B(-1.45, 0.5, 0, 0.12, 0.1, 2.0, P.TIMBER), B(1.45, 0.5, 0, 0.12, 0.1, 2.0, P.TIMBER),
    B(0, 1.25, 0, 3.6, 0.22, 2.7, P.TIMBER),
    B(0, 1.15, 0, 3.72, 0.1, 2.82, P.TIMBER_D),
    // cable tower
    B(-0.55, 1.47, -1.15, 0.16, 2.4, 0.16, P.TIMBER_D), B(0.55, 1.47, -1.15, 0.16, 2.4, 0.16, P.TIMBER_D),
    B(0, 3.55, -1.15, 1.4, 0.12, 0.14, P.TIMBER_D),
    B(0, 3.22, -1.15, 0.72, 0.26, 0.24, P.STEEL),
    B(0, 3.29, -1.15, 0.14, 0.12, 0.28, P.BRASS_L),
    // waiting room
    B(-0.7, 1.47, 0.35, 1.7, 1.5, 1.5, P.TIMBER),
    B(-1.53, 1.47, -0.43, 0.14, 1.5, 0.14, P.TIMBER_D), B(0.13, 1.47, -0.43, 0.14, 1.5, 0.14, P.TIMBER_D),
    B(-1.53, 1.47, 1.13, 0.14, 1.5, 0.14, P.TIMBER_D), B(0.13, 1.47, 1.13, 0.14, 1.5, 0.14, P.TIMBER_D),
    B(-0.7, 2.97, 0.35, 2.0, 0.16, 1.8, P.STEEL_D),
    B(-0.7, 3.13, 0.35, 1.45, 0.18, 1.25, P.STEEL),
    B(-0.7, 3.15, 0.35, 1.48, 0.07, 1.28, P.SNOW),
    B(-0.7, 2.1, 1.12, 0.55, 0.52, 0.05, P.AMBER_L, "g"),
    B(-0.35, 1.47, 1.12, 0.55, 1.08, 0.06, P.TIMBER_D),
    // deck lamp + red pennant
    B(1.4, 1.47, 1.0, 0.08, 1.15, 0.08, P.COPPER),
    B(1.4, 2.62, 1.0, 0.2, 0.2, 0.2, P.AMBER_L, "g"),
    B(1.4, 2.82, 1.0, 0.28, 0.06, 0.28, P.COPPER),
    B(1.55, 1.47, -0.8, 0.07, 2.5, 0.07, P.STEEL_D),
    B(1.6, 3.55, -0.8, 0.55, 0.3, 0.04, P.RED),
    // ladder on the camera side
    B(0.95, 0, 1.42, 0.06, 1.2, 0.06, P.TIMBER_D), B(1.35, 0, 1.42, 0.06, 1.2, 0.06, P.TIMBER_D),
    B(1.15, 0.3, 1.42, 0.44, 0.07, 0.07, P.TIMBER), B(1.15, 0.7, 1.42, 0.44, 0.07, 0.07, P.TIMBER), B(1.15, 1.05, 1.42, 0.44, 0.07, 0.07, P.TIMBER),
  ],

  // Vintage red-and-wood gondola; local origin at the cable point, hangs down.
  gondola: [
    B(0, -0.07, 0, 0.16, 0.14, 0.44, P.STEEL_D),
    B(0, -0.53, 0, 0.09, 0.46, 0.09, P.STEEL),
    B(0, -0.64, 0, 0.52, 0.08, 0.1, P.STEEL_D),
    B(0, -0.88, 0, 1.02, 0.16, 0.86, P.RED),
    B(0, -0.72, 0, 0.7, 0.14, 0.56, P.RED_D),
    B(0, -0.58, 0, 0.5, 0.05, 0.4, P.SNOW),
    B(0, -1.48, 0, 0.88, 0.6, 0.74, P.TIMBER),
    B(-0.4, -1.48, -0.33, 0.08, 0.6, 0.08, P.TIMBER_D), B(0.4, -1.48, -0.33, 0.08, 0.6, 0.08, P.TIMBER_D),
    B(-0.4, -1.48, 0.33, 0.08, 0.6, 0.08, P.TIMBER_D), B(0.4, -1.48, 0.33, 0.08, 0.6, 0.08, P.TIMBER_D),
    B(0, -1.3, 0.38, 0.62, 0.26, 0.04, P.AMBER_L, "g"),
    B(0, -1.3, -0.38, 0.62, 0.26, 0.04, P.AMBER_L, "g"),
    B(0.45, -1.3, 0, 0.04, 0.26, 0.46, P.AMBER_L, "g"),
    B(-0.45, -1.3, 0, 0.04, 0.26, 0.46, P.AMBER_L, "g"),
    B(0, -1.58, 0, 0.94, 0.1, 0.8, P.TIMBER_D),
  ],

  // Radio / weather mast with the red beacon (~7.0 tall).
  radioMast: [
    B(0, 0, 0, 1.1, 0.14, 1.1, P.STONE),
    B(0, 0.14, 0, 0.66, 0.42, 0.66, P.STEEL_D),
    B(-0.26, 0.56, -0.26, 0.1, 5.1, 0.1, P.STEEL), B(0.26, 0.56, -0.26, 0.1, 5.1, 0.1, P.STEEL),
    B(-0.26, 0.56, 0.26, 0.1, 5.1, 0.1, P.STEEL), B(0.26, 0.56, 0.26, 0.1, 5.1, 0.1, P.STEEL),
    B(0, 1.2, -0.26, 0.62, 0.07, 0.07, P.STEEL_D), B(0, 1.2, 0.26, 0.62, 0.07, 0.07, P.STEEL_D),
    B(-0.26, 1.2, 0, 0.07, 0.07, 0.62, P.STEEL_D), B(0.26, 1.2, 0, 0.07, 0.07, 0.62, P.STEEL_D),
    B(0, 2.2, -0.26, 0.62, 0.07, 0.07, P.STEEL_D), B(0, 2.2, 0.26, 0.62, 0.07, 0.07, P.STEEL_D),
    B(-0.26, 2.2, 0, 0.07, 0.07, 0.62, P.STEEL_D), B(0.26, 2.2, 0, 0.07, 0.07, 0.62, P.STEEL_D),
    B(0, 3.2, -0.26, 0.62, 0.07, 0.07, P.STEEL_D), B(0, 3.2, 0.26, 0.62, 0.07, 0.07, P.STEEL_D),
    B(-0.26, 3.2, 0, 0.07, 0.07, 0.62, P.STEEL_D), B(0.26, 3.2, 0, 0.07, 0.07, 0.62, P.STEEL_D),
    B(0, 4.3, -0.26, 0.62, 0.07, 0.07, P.STEEL_D), B(0, 4.3, 0.26, 0.62, 0.07, 0.07, P.STEEL_D),
    B(-0.26, 4.3, 0, 0.07, 0.07, 0.62, P.STEEL_D), B(0.26, 4.3, 0, 0.07, 0.07, 0.62, P.STEEL_D),
    B(0, 5.0, 0, 1.0, 0.08, 0.08, P.STEEL_D),
    B(-0.52, 5.0, 0, 0.06, 0.5, 0.06, P.STEEL), B(0.52, 5.0, 0, 0.06, 0.5, 0.06, P.STEEL),
    B(0, 5.66, 0, 0.14, 0.9, 0.14, P.STEEL_D),
    B(0.42, 3.35, 0, 0.1, 0.62, 0.62, P.STEEL_L),
    B(0.5, 3.55, 0, 0.08, 0.16, 0.16, P.STEEL_D),
    B(0, 2.5, 0.42, 0.6, 0.5, 0.1, P.STEEL_L),
    B(0, 6.56, 0, 0.24, 0.26, 0.24, P.BEACON, "g"),
    B(0, 6.82, 0, 0.3, 0.08, 0.3, P.BEACON, "g"),
    B(0, 6.9, 0, 0.12, 0.12, 0.12, P.STEEL_D),
  ],

  // Snow-laden spruce, ~3.5 tall at s=1.
  conifer: [
    B(0, 0, 0, 0.32, 0.9, 0.32, P.TIMBER_D),
    B(0, 0.5, 0, 2.0, 0.9, 2.0, P.PINE),
    B(0, 1.32, 0, 1.56, 0.82, 1.56, P.PINE_L),
    B(0, 2.06, 0, 1.1, 0.74, 1.1, P.PINE),
    B(0, 2.72, 0, 0.6, 0.62, 0.6, P.PINE_L),
    B(0, 1.38, 0, 1.7, 0.14, 1.7, P.SNOW),
    B(0, 2.1, 0, 1.3, 0.12, 1.3, P.SNOW),
    B(0, 2.76, 0, 0.85, 0.12, 0.85, P.SNOW),
    B(0, 3.32, 0, 0.46, 0.16, 0.46, P.SNOW_L),
  ],

  // Distant ridge conifer silhouette (flat, no snow caps).
  coniferFar: [
    B(0, 0, 0, 1.7, 1.1, 1.7, P.PINE_D),
    B(0, 0.9, 0, 1.2, 0.95, 1.2, P.PINE),
    B(0, 1.7, 0, 0.7, 0.8, 0.7, P.PINE_D),
    B(0, 2.4, 0, 0.36, 0.5, 0.36, P.PINE),
  ],

  // Copper walkway lamp, ~2.0 tall.
  lamp: [
    B(0, 0, 0, 0.26, 0.14, 0.26, P.STEEL_D),
    B(0, 0.14, 0, 0.09, 1.4, 0.09, P.COPPER),
    B(0, 1.54, 0, 0.28, 0.1, 0.28, P.COPPER),
    B(0, 1.64, 0, 0.22, 0.22, 0.22, P.AMBER_L, "g"),
    B(0, 1.86, 0, 0.3, 0.08, 0.3, P.COPPER),
    B(0, 1.94, 0, 0.08, 0.1, 0.08, P.BRASS),
  ],

  crate: [
    B(0, 0, 0, 0.64, 0.52, 0.64, P.TIMBER_L),
    B(0, 0.42, 0, 0.7, 0.08, 0.7, P.TIMBER),
    B(0, 0.62, 0, 0.66, 0.08, 0.66, P.SNOW),
  ],

  crateStack: [
    B(0, 0, 0, 0.9, 0.62, 0.8, P.TIMBER_L),
    B(0, 0.5, 0, 0.96, 0.08, 0.86, P.TIMBER),
    B(0, 0.62, 0, 0.92, 0.08, 0.82, P.SNOW),
    B(0.5, 0, 0.1, 0.56, 0.5, 0.56, P.TIMBER),
    B(0.5, 0.5, 0.1, 0.58, 0.07, 0.58, P.SNOW),
    B(-0.15, 0.7, -0.05, 0.62, 0.5, 0.56, P.STEEL_D),
    B(-0.15, 1.2, -0.05, 0.64, 0.07, 0.58, P.SNOW),
  ],

  barrel: [
    B(0, 0, 0, 0.42, 0.66, 0.42, P.STEEL_D),
    B(0, 0.2, 0, 0.46, 0.08, 0.46, P.STEEL_L),
    B(0, 0.46, 0, 0.46, 0.08, 0.46, P.STEEL_L),
    B(0, 0.66, 0, 0.4, 0.07, 0.4, P.SNOW),
  ],

  sled: [
    B(-0.24, 0, 0, 0.08, 0.08, 1.5, P.TIMBER_D), B(0.24, 0, 0, 0.08, 0.08, 1.5, P.TIMBER_D),
    B(-0.24, 0.08, 0.66, 0.08, 0.22, 0.08, P.TIMBER_D), B(0.24, 0.08, 0.66, 0.08, 0.22, 0.08, P.TIMBER_D),
    B(0, 0.2, 0, 0.62, 0.1, 1.36, P.TIMBER),
    B(-0.2, 0.3, -0.28, 0.08, 0.3, 0.08, P.TIMBER_D), B(0.2, 0.3, -0.28, 0.08, 0.3, 0.08, P.TIMBER_D),
    B(0, 0.55, 0, 0.66, 0.42, 0.7, P.TIMBER_L),
    B(0, 0.97, 0, 0.68, 0.08, 0.72, P.SNOW),
  ],

  sign: [
    B(0, 0, 0, 0.14, 1.55, 0.14, P.TIMBER_D),
    B(0, 1.3, 0, 1.2, 0.5, 0.1, P.STEEL_D),
    B(0, 1.38, 0.05, 0.94, 0.28, 0.05, P.STEEL_L),
    B(0, 1.82, 0, 1.32, 0.08, 0.16, P.SNOW),
  ],

  drift: [
    B(0, 0, 0, 1.9, 0.32, 1.5, P.SNOW_D),
    B(0.15, 0.32, 0.1, 1.2, 0.26, 0.95, P.SNOW),
    B(0.2, 0.58, 0.12, 0.6, 0.18, 0.5, P.SNOW_L),
  ],

  iceChunk: [
    B(0, 0, 0, 0.9, 0.6, 0.8, P.ICE_M),
    B(0.1, 0.6, 0.05, 0.62, 0.42, 0.55, P.ICE_L),
    B(0.15, 1.02, 0.08, 0.32, 0.26, 0.3, P.ICE_L),
    B(-0.15, 0, -0.1, 0.6, 0.3, 0.55, P.ICE_D),
  ],

  // Penguin, ~0.6 tall at s=1.
  penguin: [
    B(0, 0, 0, 0.3, 0.4, 0.26, P.PENG_D),
    B(0, 0.03, 0.105, 0.22, 0.3, 0.07, P.PENG_W),
    B(0, 0.4, 0, 0.22, 0.2, 0.21, P.PENG_D),
    B(0, 0.44, 0.085, 0.14, 0.09, 0.06, P.PENG_W),
    B(0, 0.45, 0.13, 0.06, 0.055, 0.12, P.BEAK),
    B(-0.17, 0.14, 0, 0.05, 0.24, 0.16, P.PENG_D),
    B(0.17, 0.14, 0, 0.05, 0.24, 0.16, P.PENG_D),
    B(-0.08, 0, 0.1, 0.08, 0.05, 0.12, P.BEAK),
    B(0.08, 0, 0.1, 0.08, 0.05, 0.12, P.BEAK),
  ],
});

// Chimney world offsets per prop template: local [x, topY, z].
export const CHIMNEY = Object.freeze({
  hut: [0.82, 4.75, -0.5],
  hutTall: [0.9, 6.6, -0.55],
  shed: [0.42, 2.05, -0.35],
});

// ---- Composition tables -------------------------------------------------
/** Board half-extents (22x16 playfield) — decor stays outside this. */
export const BOARD = Object.freeze({ x: 10.5, z: 7.5 });

// Fjord cove (left foreground) — an ellipse over the snow apron, clear of the
// wall ring so the frozen rim never touches the playfield corner.
export const COVE = Object.freeze({ x: -20.4, z: 10.4, rx: 5.2, rz: 4.4, rim: 1.24 });

// Shared cableway geometry (upper terminal -> pylon -> village lift station).
// The whole route stays right of the wall ring (x >= 12.2) so nothing crosses
// the playfield.
const CABLE_PTS = (() => {
  const upper = { x: 14.7, y: 4.53, z: -15.62 };
  const lower = { x: 19.4, y: 3.35, z: -0.9 };
  const t = 0.45;
  const pylon = { x: upper.x + (lower.x - upper.x) * t, y: upper.y + (lower.y - upper.y) * t, z: upper.z + (lower.z - upper.z) * t };
  const yawTo = (a, b) => Math.atan2(b.x - a.x, b.z - a.z);
  const spanYaw = yawTo(upper, lower);
  const upperYaw = yawTo(pylon, upper);
  const lowerYaw = yawTo(pylon, lower);
  return {
    upper, lower, pylon, spanYaw,
    // terminals rotate so their local -z sheave lands on the cable point
    upperStation: { x: upper.x + Math.sin(upperYaw) * 1.0, z: upper.z + Math.cos(upperYaw) * 1.0, yaw: upperYaw, baseY: upper.y - 1.05 },
    lowerStation: { x: lower.x + Math.sin(lowerYaw) * 1.15, z: lower.z + Math.cos(lowerYaw) * 1.15, yaw: lowerYaw, baseY: 0 },
    pylonBaseY: pylon.y - 2.86,
  };
})();
export { CABLE_PTS as CABLE };

// Observatory + terrace sit on the glacier shelf behind the right village.
export const DOME = Object.freeze({ x: 9.7, z: -17.6, baseY: 3.4, pivotY: 5.6, radius: 1.9 });
export const TERRACE = Object.freeze({ x: 12.1, z: -17.6 });

// Ground-breaking props & structures (name, x, z, deg yaw, scale).
/** @type {ArcticPlacement[]} */
export const PLAN = [
  // right-side outpost village
  ["hut", 14.7, -4.6, -12, 1.0],
  ["hutTall", 14.9, 4.2, 10, 0.9],
  ["hut", 16.4, 9.0, -16, 0.85],
  ["shed", 13.35, 8.2, 16, 0.85],
  ["shed", 20.6, 10.9, -12, 0.9],
  // left research post near the ice arches
  ["hut", -15.9, -5.6, 24, 0.86],
  ["shed", -13.9, -8.8, 40, 0.9],
  // supply decks, crates, drums, sleds, signs
  ["supplyDeck", 13.8, -7.9, 0, 0.95],
  ["supplyDeck", 19.7, 8.7, -10, 0.95],
  ["crateStack", 13.1, -9.7, 22, 0.95],
  ["crate", 17.2, -6.6, -8, 0.9],
  ["crate", 16.6, 2.0, 18, 0.9],
  ["barrel", 17.7, 5.0, 0, 1.0],
  ["barrel", 17.6, 6.7, 0, 0.95],
  ["barrel", 12.9, 6.4, 0, 0.95],
  ["barrel", -13.2, -2.3, 0, 1.0],
  ["sled", 14.6, 11.6, -30, 1.0],
  ["sled", -14.3, -1.0, 60, 0.9],
  ["sign", 13.4, -1.4, 15, 1.0],
  ["sign", 18.4, 3.8, 20, 0.95],
  // copper walkway lamps
  ["lamp", 13.1, 0.6, 0, 1.0],
  ["lamp", 14.4, -1.9, 0, 1.0],
  ["lamp", 17.0, -2.4, 0, 1.0],
  ["lamp", 17.2, 3.3, 0, 1.0],
  ["lamp", 18.4, 7.0, 0, 1.0],
  ["lamp", 13.5, 6.6, 0, 1.0],
  ["lamp", 12.9, 10.9, 0, 1.0],
  ["lamp", -13.6, -3.6, 0, 1.0],
  ["lamp", -16.6, -2.9, 0, 1.0],
  // radio / weather mast with red beacon
  ["radioMast", 20.2, -5.2, 18, 1.0],
];

// Snow-laden conifers on the outer apron (x, z, deg, scale).
/** @type {ArcticPlacement[]} */
export const CONIFERS = [
  ["conifer", -21.0, -8.4, 0, 1.45],
  ["conifer", -27.4, 15.6, 0, 1.3],
  ["conifer", -12.4, 15.6, 0, 1.25],
  ["conifer", -8.2, 13.6, 0, 1.05],
  ["conifer", -3.4, 15.9, 0, 1.35],
  ["conifer", 1.8, 14.2, 0, 1.15],
  ["conifer", 5.6, 16.8, 0, 1.4],
  ["conifer", 9.4, 13.0, 0, 1.05],
  ["conifer", 23.0, 13.6, 0, 1.3],
  ["conifer", 23.6, 2.2, 0, 1.15],
  ["conifer", 23.4, -9.4, 0, 1.35],
  ["conifer", -24.6, -3.4, 0, 1.2],
  ["conifer", -25.2, 0.2, 0, 1.05],
  ["conifer", 20.9, 16.0, 0, 1.1],
  ["conifer", -17.4, 18.0, 0, 1.2],
  ["conifer", -10.0, -10.4, 0, 1.15],
  ["conifer", 12.6, -12.4, 0, 1.0],
  ["conifer", -2.5, 20.5, 0, 1.15],
  ["conifer", 3.5, 21.5, 0, 1.0],
];

// Distant conifers at the foot of the glacier ridge (all ground level, y=0,
// tucked into the clear band between the peaks and the terrace/arches).
/** @type {ArcticFarConifer[]} */
export const FAR_CONIFERS = [
  [-27.4, -15.6, 0, 1.3], [-21.6, -12.9, 0, 1.2], [-19.3, -14.6, 0, 1.2],
  [-13.0, -16.0, 0, 1.25], [-10.0, -14.4, 0, 1.2], [-6.2, -15.0, 0, 1.35],
  [-1.8, -14.6, 0, 1.3], [0.9, -15.4, 0, 1.35], [3.9, -15.8, 0, 1.2],
  [19.9, -15.5, 0, 1.2],
  // outer ring: scattered stands on the polar plain (r 32..62)
  [-30.0, -29.0, 0, 1.35], [-34.0, -25.0, 0, 1.2], [-34.0, -13.0, 0, 1.25],
  [-36.0, 5.0, 0, 1.3], [-35.0, 12.0, 0, 1.15], [-30.0, 24.0, 0, 1.2],
  [30.0, -23.0, 0, 1.3], [33.5, -25.0, 0, 1.15], [35.0, -8.0, 0, 1.25],
  [38.8, -13.0, 0, 1.4], [33.0, 12.0, 0, 1.2], [31.0, 19.8, 0, 1.25],
  [-28.0, 30.0, 0, 1.3], [-13.0, 32.0, 0, 1.4], [15.0, 32.0, 0, 1.2],
  [27.0, 29.0, 0, 1.3],
];

// Glacier ridge peaks behind the diorama: x, z, base width, height.
/** @type {[number, number, number, number][]} */
export const PEAKS = [
  [-21.0, -20.0, 9.0, 5.0],
  [-12.5, -23.0, 10.0, 6.8],
  [-2.5, -24.0, 10.0, 6.0],
  [7.5, -24.5, 9.0, 5.6],
  [21.5, -21.5, 9.5, 6.2],
  [26.0, -14.0, 6.0, 3.6],
  [-26.5, -11.5, 6.0, 3.2],
];

// Distant glacier range ringing the polar plain: x, z, base width, height.
// Fills the far horizon behind and beside the near ridge so the wide camera
// never frames empty white slabs.
/** @type {ArcticPeak[]} */
export const FAR_PEAKS = [
  [-40.0, -34.0, 12.0, 6.4], [-29.0, -38.0, 14.0, 8.0], [-17.0, -40.0, 13.0, 7.4],
  [-5.0, -42.0, 15.0, 8.8], [8.0, -40.0, 13.0, 7.2], [20.0, -37.0, 12.0, 7.0],
  [32.0, -34.0, 13.0, 7.6],
  [-41.0, -18.0, 10.0, 6.4], [-43.0, -4.0, 9.0, 5.2], [-38.0, 20.0, 9.0, 4.2],
  [41.0, -20.0, 10.0, 6.2], [43.0, -6.0, 9.0, 5.0], [39.0, 18.0, 10.0, 4.6],
];

// Prism-ice arches: x, z, span, height, depth.
/** @type {{x:number,z:number,span:number,h:number,d:number}[]} */
export const ARCHES = [
  { x: -15.2, z: -12.6, span: 6.4, h: 5.8, d: 1.5 },
  { x: 19.6, z: -13.35, span: 4.8, h: 4.6, d: 1.3 },
  { x: -22.8, z: 3.4, span: 3.2, h: 3.6, d: 1.1 },
];

// Sea-ice floes in normalized cove-ellipse coords: u, v, w, d, yaw.
/** @type {ArcticFloe[]} */
export const FLOES = [
  [-0.42, -0.3, 2.3, 1.8, 0.5],
  [0.08, -0.44, 1.7, 1.4, -0.3],
  [0.44, -0.16, 2.0, 1.5, 0.9],
  [-0.12, 0.02, 1.5, 1.2, 0.2],
  [0.36, 0.34, 1.4, 1.1, -0.6],
  [-0.5, 0.3, 1.9, 1.4, 0.3],
  [-0.16, 0.52, 1.2, 0.95, -0.2],
  [0.06, 0.72, 1.0, 0.8, 0.5],
  [-0.72, -0.05, 1.1, 0.9, 0.1],
];

// Penguins around the cove: name, x, z, deg, scale, baseY (floe snow top
// 0.25 / frozen ring 0.14). Floe riders sit on the FLOES centers above.
/** @type {ArcticPenguin[]} */
export const PENGUINS = [
  ["penguin", -22.7, 8.9, 20, 1.0, 0.25],
  ["penguin", -22.0, 9.4, -40, 1.0, 0.25],
  ["penguin", -22.3, 9.75, 60, 0.62, 0.25],
  ["penguin", -18.2, 9.7, 160, 1.0, 0.25],
  ["penguin", -23.1, 11.7, 80, 0.96, 0.25],
  ["penguin", -18.5, 11.9, -120, 1.0, 0.25],
  ["penguin", -18.35, 12.35, -90, 0.62, 0.25],
  ["penguin", -15.75, 11.95, -60, 1.0, 0.14],
  ["penguin", -21.4, 12.7, 130, 1.0, 0.25],
];

// Snow drift mounds (x, z, deg, scale).
/** @type {ArcticPlacement[]} */
export const DRIFTS = [
  ["drift", -11.8, 12.4, 20, 1.0],
  ["drift", -9.4, 10.8, -15, 0.9],
  ["drift", 11.6, 11.2, 30, 0.9],
  ["drift", -2.2, 12.9, 5, 1.1],
  ["drift", 18.7, 13.9, -20, 1.0],
  ["drift", -16.5, -10.6, 40, 0.85],
  ["drift", 8.2, -12.6, 0, 0.9],
  ["drift", -7.6, -12.4, 25, 0.9],
  ["drift", -27.0, 4.6, 10, 0.9],
  ["drift", 23.4, 9.0, -30, 0.9],
  // outer snow mounds breaking up the far plain (larger scale = low hills)
  ["drift", -8.0, -31.0, 20, 2.2], ["drift", 7.0, -31.5, -10, 2.4],
  ["drift", 16.0, -28.5, 35, 2.0], ["drift", -19.0, -30.5, 0, 2.3],
  ["drift", -32.0, -20.0, -15, 2.4], ["drift", -33.0, -9.0, 10, 2.0],
  ["drift", -31.0, 9.8, 30, 2.2], ["drift", 30.0, -18.0, 15, 2.2],
  ["drift", 32.0, -1.5, -25, 2.3],  ["drift", 28.4, 5.6, 20, 2.0],
  ["drift", 30.0, 17.0, -10, 2.0], ["drift", -22.0, 27.0, 15, 2.4],
  ["drift", -8.0, 29.0, -20, 2.4], ["drift", 6.0, 28.0, 25, 2.2],
  ["drift", 20.0, 27.0, 0, 2.4],
  ["drift", 0.5, 23.0, 10, 1.8],
];

// Loose ice blocks near the arches / cove rim (x, z, deg, scale).
/** @type {ArcticPlacement[]} */
export const ICE_CHUNKS = [
  ["iceChunk", -12.4, -11.0, 15, 1.0],
  ["iceChunk", -19.3, -10.6, 40, 0.85],
  ["iceChunk", 16.2, -11.4, -20, 0.9],
  ["iceChunk", -10.2, 14.4, 55, 0.8],
  ["iceChunk", -27.3, 2.8, 10, 0.7],
  ["iceChunk", 10.4, -11.4, 0, 0.8],
];
