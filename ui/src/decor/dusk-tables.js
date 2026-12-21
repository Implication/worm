export const P = Object.freeze({
  PLUM: "#1a0d26", PLUM_D: "#120b1d", PLUM_L: "#2c1940",
  STONE: "#8a8290", STONE_D: "#514857", STONE_L: "#b5a8b2",
  MOSS: "#71866c", MOSS_D: "#405747", MOSS_L: "#9aa67c",
  IRON: "#2b2533", IRON_L: "#55495e",
  AMBER: "#fbbf24", GOLD: "#fcd34d", CREAM: "#fdf4ff", BONE: "#d8cfc2",
  ROSE: "#fda4af", CRIMSON: "#9f1239", VIOLET: "#a78bfa",
  CYPRESS: "#3d5b45", CYPRESS_L: "#6f8461", WILLOW: "#7c8665",
  ROCK: "#5b5266", ROCK_D: "#3b3345", ROCK_L: "#7b6f84",
  ROOF: "#3d3347", ROOF_L: "#594b62", TIMBER: "#5a4030",
  SNOW: "#a79aad", SNOW_L: "#d0c2d4",
  PLASTER: "#8b7582", WINDOW: "#fbbf24", WINDOW_ROSE: "#fda4af",
});

export const DUSK_BACKDROP_ANGLE = -Math.PI / 2 - 0.66;
export const DUSK_APPROACH_ANGLE = DUSK_BACKDROP_ANGLE + Math.PI;

/** @type {ReadonlyArray<readonly [number, string]>} */
export const DUSK_SKY_STOPS = Object.freeze([
  [0.0, "#1a0d26"], [0.05, "#2c1940"], [0.09, "#5b3b61"],
  [0.14, "#d88f9f"], [0.19, "#e6a58f"], [0.25, "#4a2c4d"],
  [0.42, "#1a0d26"], [1.0, "#1a0d26"],
]);

export const CHAPEL = Object.freeze({ x: 6, z: -20, y: 3.8, ry: 0, s: 1.8 });
export const GATE = Object.freeze({ x: -4, z: -13, y: 2.4, ry: 0.08, s: 1 });

export const TERRACES = Object.freeze([
  { x: 6, z: -20, w: 18, d: 10, y: 3.6 },
  { x: -4, z: -13, w: 12, d: 5, y: 2.2 },
  { x: -17, z: -5, w: 9, d: 16, y: 1.5 },
  { x: 17, z: 1, w: 9, d: 15, y: 1.1 },
  { x: 0, z: 18, w: 28, d: 8, y: 0.9 },
]);

/** @type {ReadonlyArray<readonly [number, number, number, number, number, string]>} */
export const GRAVES = Object.freeze([
  [-17, -9, 1.68, 0.10, 1.0, "headstone"], [-19, -5, 1.68, -0.12, 1.1, "cross"],
  [-16, -1, 1.68, 0.18, 0.9, "headstone"], [-19, 3, 1.68, -0.08, 1.0, "crypt"],
  [-15, 2, 1.68, 0.12, 1.0, "headstone"],
  [16, -5, 1.28, -0.10, 1.0, "headstone"], [19, -1, 1.28, 0.14, 1.1, "cross"],
  [16, 3, 1.28, -0.16, 0.9, "headstone"], [19, 6, 1.28, 0.08, 1.0, "crypt"],
  [-8, -13, 2.38, 0.12, 1.0, "headstone"], [-1, -12, 2.38, -0.10, 1.1, "cross"],
  [12, -16, 3.78, 0.08, 1.0, "headstone"], [15, -17, 3.78, -0.14, 1.1, "crypt"],
  [-8, 15, 1.08, 0.12, 1.0, "headstone"], [-3, 16, 1.08, -0.08, 1.1, "cross"],
  [3, 15, 1.08, 0.16, 0.9, "headstone"], [8, 16, 1.08, -0.12, 1.0, "crypt"],
  [-24, 10, 0, 0.10, 1.0, "headstone"], [24, 10, 0, -0.10, 1.1, "cross"],
  [-25, -14, 0, -0.08, 1.0, "crypt"], [23, -14, 0, 0.12, 1.0, "headstone"],
  [-24, -10, 0, 0.08, 0.9, "headstone"], [-24, -5, 0, -0.12, 1.0, "cross"],
  [-24, 0, 0, 0.10, 0.9, "headstone"], [-24, 5, 0, -0.08, 1.0, "crypt"],
  [24, -10, 0, -0.08, 0.9, "cross"], [24, -5, 0, 0.12, 1.0, "headstone"],
  [24, 0, 0, -0.10, 0.9, "headstone"], [24, 5, 0, 0.08, 1.0, "crypt"],
  [-12, 20, 1.08, 0.10, 0.9, "headstone"], [-6, 20, 1.08, -0.08, 1.0, "cross"],
  [0, 20, 1.08, 0.12, 0.9, "headstone"], [6, 20, 1.08, -0.10, 1.0, "crypt"],
  [12, 20, 1.08, 0.08, 0.9, "headstone"],
  [-9, 25, 0, 0.12, 1.15, "headstone"], [-6, 25, 0, -0.10, 1.20, "cross"],
  [-6, 28, 0, 0.14, 1.10, "headstone"], [6, 28, 0, -0.12, 1.25, "crypt"],
  [18, 28, 0, 0.10, 1.15, "headstone"], [-4.5, 29, 0, -0.08, 1.15, "cross"],
  [4.5, 29, 0, 0.12, 1.10, "headstone"], [9, 29, 0, -0.10, 1.20, "crypt"],
]);

/** @type {ReadonlyArray<readonly [number, number, number, number, string]>} */
export const TREES = Object.freeze([
  [-12, -18, 0, 1.2, "bare"], [15, -22, 3.8, 1.1, "cypress"],
  [-20, -8, 1.5, 1.2, "bare"], [20, -5, 1.1, 1.2, "willow"],
  [-22, 8, 0, 1.1, "bare"], [22, 10, 0, 1.2, "bare"],
  [-10, 20, 0.9, 1.1, "bare"], [10, 20, 0.9, 1.1, "cypress"],
  [-26, -20, 0, 1.15, "bare"], [24, -4.5, 0, 1.05, "willow"],
  [-24, 15, 0, 1.0, "bare"], [26, 16, 0, 1.15, "cypress"],
  [-13, -24, 0, 1.05, "bare"], [17.5, -20.5, 0, 1.05, "willow"],
  [-14, 24, 0, 1.0, "cypress"], [14, 24, 0, 1.0, "willow"],
  [-27, -6, 0, 1.35, "bare"], [28, 12, 0, 1.35, "willow"],
  [-21, 17.5, 0, 1.25, "bare"], [22, 23, 0, 1.25, "willow"],
]);

/** @type {ReadonlyArray<readonly [number, number, number, number, number, number]>} */
export const VILLAGE = Object.freeze([
  [-23, -19, 0, 0.20, 1.0, 0], [21, -11.5, 0, -0.25, 0.92, 1],
  [-25, 4, 0, 0.35, 1.05, 2], [27, 6, 0, -0.35, 1.05, 0],
  [0, 26.5, 0, 0, 1.0, 0],
]);

/** Cottages in the lower valley, beyond the cliff-edge island. */
export const VALLEY = Object.freeze([
  [-35, -40, -14, 0.25, 0.72, 0], [35, -40, -14, -0.25, 0.78, 1],
  [-50, -20, -14, 0.45, 0.68, 2], [50, -20, -14, -0.45, 0.72, 0],
  [-25, -50, -14, 0.15, 0.62, 1], [25, -50, -14, -0.15, 0.66, 2],
  [-45, -25, -14, 0.35, 0.70, 0], [45, -25, -14, -0.35, 0.74, 1],
  [-52, -12, -14, 0.10, 0.64, 2], [52, -12, -14, -0.10, 0.68, 0],
  [-15, -58, -14, 0.25, 0.72, 1], [15, -58, -14, -0.25, 0.76, 2],
  [-58, 12, -14, 0.35, 0.70, 1], [58, 12, -14, -0.35, 0.74, 2],
  [-48, 18, -14, 0.25, 0.66, 0], [48, 18, -14, -0.25, 0.70, 1],
]);

/** @type {ReadonlyArray<readonly [number, number, number]>} */
export const LANTERNS = Object.freeze([
  [-9.5, -11, 2.38], [1.5, -11, 2.38], [-20.5, -10, 1.68], [20, -5.5, 1.28],
  [-12, 14.5, 1.08], [12, 14.5, 1.08], [-24, 14, 0], [24, 14, 0],
  [-6, 21, 1.08], [6, 21, 1.08], [-13, -12, 1.68], [12, -15.6, 3.78],
  [-1.5, -15.6, 3.78], [1, -13, 2.38],
]);

export const RANGE_BANDS = Object.freeze([
  { r: 58, n: 128, sMin: 0.74, sMax: 0.96, northBoost: 0.02, jit: 4.5, scaleMul: 1.0 },
  { r: 96, n: 120, sMin: 1.20, sMax: 1.68, northBoost: 0.30, jit: 9, scaleMul: 1.10 },
  { r: 142, n: 120, sMin: 1.50, sMax: 1.85, northBoost: 0.90, jit: 14, scaleMul: 1.10 },
]);

// Fixed framing peaks keep the wide camera composition deliberate and repeatable.
export const DUSK_HERO_RANGES = Object.freeze([
  { delta: -0.68, radius: 120, s: 2.6, heightScale: 0.90, verticalScale: 1.8, seed: 101 },
  { delta: -0.43, radius: 128, s: 2.3, heightScale: 0.40, verticalScale: 2.4, seed: 202 },
  { delta: 0.43, radius: 128, s: 2.3, heightScale: 0.40, verticalScale: 2.4, seed: 303 },
  { delta: 0.72, radius: 120, s: 2.6, heightScale: 0.90, verticalScale: 1.8, seed: 404 },
]);

export const ROOSTS = Object.freeze([
  [-2, -19, 3.78, 0.9, 0.10],
  [10, -24.2, 3.78, 0.9, -0.12],
  [-21, -12, 1.68, 1.0, 0.08],
  [21, 2, 1.28, 1.0, -0.10],
  [-5, 20, 1.08, 1.0, 0.12],
  [5, 20, 1.08, 1.0, -0.08],
]);

export const MIST_CORRIDORS = Object.freeze([
  { x: -17, z: -4, w: 8, d: 18, axis: "z" },
  { x: 17, z: 2, w: 8, d: 16, axis: "z" },
  { x: 0, z: 18, w: 24, d: 5, axis: "x" },
  { x: 0, z: -24, w: 18, d: 5, axis: "x" },
]);

/** Lower-valley satellite graveyard pockets emerging through the twilight fog. */
export const VALLEY_GRAVEYARDS = Object.freeze([
  { id: "west", x: -46, z: -8, y: -14, w: 9, d: 7, ry: 0.28 },
  { id: "east", x: 46, z: -6, y: -14, w: 9, d: 7, ry: -0.24 },
  { id: "north", x: -24, z: -43, y: -14, w: 10, d: 7, ry: 0.15 },
]);

/** Ordered hamlet lane waypoints (y = -14) linking cottages, lower graveyards, and cliff-stair foot. */
export const VALLEY_PATHS = Object.freeze([
  { x: -50, z: 14, y: -14, ry: 0.05 },
  { x: -46, z: -2, y: -14, ry: 0.18 },
  { x: -43, z: -18, y: -14, ry: 0.35 },
  { x: -34, z: -34, y: -14, ry: 0.65 },
  { x: -20, z: -42, y: -14, ry: 1.35 },
  { x: 0, z: -46, y: -14, ry: 1.57 },
  { x: 22, z: -42, y: -14, ry: 1.95 },
  { x: 38, z: -28, y: -14, ry: 2.38 },
  { x: 45, z: -12, y: -14, ry: 2.85 },
  { x: 48, z: 6, y: -14, ry: 3.12 },
  { x: 45, z: 24, y: -14, ry: -2.72 },
  { x: 36, z: 44, y: -14, ry: -2.35 },
]);
