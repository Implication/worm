// Sunlit glacier outpost diorama (epic #248, N1 expansion): expedition-era
// prop templates and placement tables. Pure data; arctic-expedition.js turns
// it into boxes and arctic.js owns the batches and counters.
import { ARCTIC_PAL as P, B } from "./arctic-tables.js";

/** @typedef {[string, number, number, number, number, number?]} ExpeditionPlacement */

function personTpl(parka, trim, accent) {
  return [
    B(-0.14, 0, 0.03, 0.19, 0.2, 0.3, P.DARK), B(0.14, 0, 0.03, 0.19, 0.2, 0.3, P.DARK),
    B(-0.14, 0.18, 0, 0.15, 0.5, 0.17, P.STEEL_D), B(0.14, 0.18, 0, 0.15, 0.5, 0.17, P.STEEL_D),
    B(0, 0.62, 0, 0.56, 0.72, 0.36, parka),
    B(0, 0.6, 0, 0.6, 0.14, 0.4, trim),
    B(-0.35, 0.68, 0.02, 0.13, 0.56, 0.16, parka), B(0.35, 0.68, 0.02, 0.13, 0.56, 0.16, parka),
    B(-0.35, 0.56, 0.03, 0.14, 0.14, 0.17, trim), B(0.35, 0.56, 0.03, 0.14, 0.14, 0.17, trim),
    B(0, 1.3, 0.02, 0.44, 0.12, 0.34, accent),
    B(0, 1.4, -0.02, 0.44, 0.34, 0.4, parka),
    B(0, 1.44, 0.06, 0.36, 0.28, 0.34, trim),
    B(0, 1.52, 0.16, 0.2, 0.18, 0.1, P.DARK),
    B(0, 1.6, 0.22, 0.22, 0.06, 0.04, P.AMBER_L),
    B(0, 0.72, -0.28, 0.42, 0.5, 0.22, P.STEEL_D),
    B(0, 1.22, -0.28, 0.36, 0.12, 0.2, accent),
    B(0, 1.02, -0.28, 0.34, 0.08, 0.18, P.SNOW),
  ];
}

function tentTpl(d, m, l) {
  return [
    B(0, 0, 0, 3.5, 0.16, 3.3, P.SNOW_D),
    B(0, 0.16, 0, 3.1, 0.78, 2.9, d),
    B(0, 0.94, 0, 2.55, 0.74, 2.4, m),
    B(0, 1.68, 0, 1.75, 0.58, 1.65, l),
    B(0, 2.26, 0, 0.85, 0.32, 0.8, d),
    B(0, 2.58, 0, 0.72, 0.12, 0.66, P.SNOW),
    B(-1.2, 0.7, 0.95, 1.0, 0.22, 0.55, P.SNOW_D), B(1.15, 0.6, -0.95, 0.9, 0.18, 0.5, P.SNOW_D),
    B(0, 0.16, 1.47, 0.86, 1.1, 0.08, P.DARK),
    B(0, 0.22, 1.52, 0.62, 0.94, 0.05, P.AMBER_L, "g"),
    B(0.26, 0.22, 1.54, 0.14, 0.94, 0.05, d),
    B(0, 1.26, 1.52, 0.9, 0.1, 0.08, l),
    B(0.55, 2.3, -0.3, 0.16, 0.5, 0.16, P.STEEL_D),
    B(-1.55, 0.1, 1.35, 0.08, 0.4, 0.08, P.STEEL_D), B(1.55, 0.1, 1.35, 0.08, 0.4, 0.08, P.STEEL_D),
  ];
}

/** Prop templates added by the expedition expansion. */
export const EXPEDITION_PROPS = Object.freeze({
  personRed: personTpl(P.RED, P.SNOW, P.SNOW_L),
  personBlue: personTpl(P.ICE_D, P.SNOW_D, P.AMBER),
  personAmber: personTpl(P.ORANGE, P.SNOW, P.SNOW_L),

  tripod: [
    B(-0.28, 0, -0.2, 0.06, 1.05, 0.06, P.STEEL_D),
    B(0.28, 0, -0.2, 0.06, 1.05, 0.06, P.STEEL_D),
    B(0, 0, 0.42, 0.06, 1.05, 0.06, P.STEEL_D),
    B(0, 0.9, 0, 0.1, 0.1, 0.1, P.STEEL_D),
    B(0, 1.02, 0, 0.42, 0.3, 0.34, P.DARK),
    B(0, 1.12, 0.22, 0.18, 0.18, 0.16, P.STEEL_D),
    B(0, 1.38, 0, 0.16, 0.1, 0.16, P.AMBER_L, "g"),
  ],

  husky: [
    B(-0.13, 0, 0.3, 0.11, 0.42, 0.13, P.HUSKY), B(0.13, 0, 0.3, 0.11, 0.42, 0.13, P.HUSKY_W),
    B(-0.13, 0, 0.3, 0.12, 0.08, 0.2, P.DARK), B(0.13, 0, 0.3, 0.12, 0.08, 0.2, P.DARK),
    B(-0.13, 0, -0.3, 0.11, 0.42, 0.13, P.HUSKY), B(0.13, 0, -0.3, 0.11, 0.42, 0.13, P.HUSKY_W),
    B(-0.13, 0, -0.3, 0.12, 0.08, 0.2, P.DARK), B(0.13, 0, -0.3, 0.12, 0.08, 0.2, P.DARK),
    B(0, 0.42, 0, 0.36, 0.36, 0.9, P.HUSKY),
    B(0, 0.4, 0.33, 0.3, 0.3, 0.3, P.HUSKY_W),
    B(0, 0.64, -0.02, 0.32, 0.14, 0.6, P.HUSKY_D),
    B(0, 0.52, 0.08, 0.4, 0.1, 0.42, P.RED),
    B(0, 0.62, 0.48, 0.28, 0.26, 0.3, P.HUSKY_W),
    B(0, 0.68, 0.66, 0.26, 0.24, 0.26, P.HUSKY),
    B(0, 0.64, 0.82, 0.16, 0.14, 0.2, P.HUSKY_W),
    B(0, 0.7, 0.93, 0.09, 0.08, 0.07, P.DARK),
    B(-0.09, 0.9, 0.62, 0.08, 0.16, 0.07, P.HUSKY_D), B(0.09, 0.9, 0.62, 0.08, 0.16, 0.07, P.HUSKY_D),
    B(0, 0.56, -0.5, 0.16, 0.32, 0.22, P.HUSKY),
    B(0, 0.84, -0.46, 0.14, 0.12, 0.2, P.HUSKY_W),
  ],

  dogSled: [
    B(-0.3, 0, 0, 0.08, 0.08, 1.9, P.TIMBER_D), B(0.3, 0, 0, 0.08, 0.08, 1.9, P.TIMBER_D),
    B(-0.3, 0.08, 0.98, 0.08, 0.3, 0.08, P.TIMBER_D), B(0.3, 0.08, 0.98, 0.08, 0.3, 0.08, P.TIMBER_D),
    B(-0.3, 0.36, 1.06, 0.08, 0.08, 0.24, P.TIMBER_D), B(0.3, 0.36, 1.06, 0.08, 0.08, 0.24, P.TIMBER_D),
    B(0, 0.08, 0.6, 0.68, 0.07, 0.08, P.TIMBER), B(0, 0.08, -0.2, 0.68, 0.07, 0.08, P.TIMBER),
    B(0, 0.08, -0.82, 0.68, 0.07, 0.08, P.TIMBER),
    B(0, 0.16, 0.1, 0.6, 0.06, 1.6, P.TIMBER),
    B(0, 0.22, 0.15, 0.62, 0.56, 1.1, P.TIMBER_L),
    B(0, 0.78, 0.15, 0.66, 0.1, 1.14, P.ORANGE),
    B(0, 0.88, 0.15, 0.4, 0.08, 0.8, P.SNOW),
    B(0, 0.78, -0.25, 0.67, 0.08, 0.14, P.STEEL_D),
    B(-0.24, 0.42, -0.86, 0.08, 0.95, 0.08, P.TIMBER_D), B(0.24, 0.42, -0.86, 0.08, 0.95, 0.08, P.TIMBER_D),
    B(0, 1.32, -0.86, 0.58, 0.09, 0.09, P.STEEL_D),
    B(0.18, 1.4, -0.86, 0.06, 0.6, 0.06, P.STEEL_D),
    B(0.36, 1.86, -0.86, 0.34, 0.2, 0.04, P.RED),
  ],

  seal: [
    B(0, 0, -0.05, 0.78, 0.26, 1.42, P.SEAL_D),
    B(0, 0.2, -0.1, 0.68, 0.3, 1.2, P.SEAL),
    B(0, 0.4, -0.15, 0.5, 0.16, 0.9, P.SEAL_L),
    B(-0.22, 0.54, -0.3, 0.22, 0.08, 0.4, P.SEAL_D), B(0.26, 0.54, 0.05, 0.2, 0.07, 0.34, P.SEAL_D),
    B(0, 0.36, 0.62, 0.44, 0.38, 0.42, P.SEAL),
    B(0, 0.32, 0.84, 0.28, 0.22, 0.22, P.SEAL_L),
    B(0, 0.42, 0.96, 0.1, 0.08, 0.06, P.DARK),
    B(-0.14, 0.6, 0.78, 0.07, 0.07, 0.06, P.DARK), B(0.14, 0.6, 0.78, 0.07, 0.07, 0.06, P.DARK),
    B(-0.46, 0, 0.3, 0.3, 0.1, 0.44, P.SEAL_D), B(0.46, 0, 0.3, 0.3, 0.1, 0.44, P.SEAL_D),
    B(-0.2, 0, -0.82, 0.26, 0.09, 0.4, P.SEAL_D), B(0.2, 0, -0.82, 0.26, 0.09, 0.4, P.SEAL_D),
  ],

  sealPup: [
    B(0, 0, 0, 0.42, 0.24, 0.8, P.SNOW_D),
    B(0, 0.18, 0.02, 0.36, 0.2, 0.7, P.SNOW_L),
    B(0, 0.22, 0.42, 0.3, 0.3, 0.3, P.SNOW_L),
    B(0, 0.32, 0.58, 0.12, 0.1, 0.08, P.DARK),
    B(-0.26, 0, 0.14, 0.18, 0.08, 0.28, P.SNOW_D), B(0.26, 0, 0.14, 0.18, 0.08, 0.28, P.SNOW_D),
    B(0, 0.12, -0.44, 0.2, 0.08, 0.22, P.SNOW_D),
  ],

  narwhal: [
    B(0, -0.35, -0.2, 0.9, 0.5, 1.9, P.NARWHAL),
    B(0, 0.15, -0.15, 0.74, 0.42, 1.7, P.NARWHAL),
    B(0, 0.1, 0.2, 0.6, 0.18, 1.2, P.NARWHAL_L),
    B(0, 0.55, -0.3, 0.5, 0.16, 1.0, P.NARWHAL),
    B(0, 0.4, 0.68, 0.62, 0.5, 0.56, P.NARWHAL),
    B(0, 0.38, 0.95, 0.44, 0.3, 0.24, P.NARWHAL_L),
    B(-0.22, 0.62, 0.66, 0.07, 0.07, 0.07, P.DARK), B(0.22, 0.62, 0.66, 0.07, 0.07, 0.07, P.DARK),
    B(0, 0.5, 1.2, 0.09, 0.09, 0.6, P.TUSK),
    B(0, 0.58, 1.7, 0.07, 0.07, 0.5, P.TUSK),
    B(0, 0.66, 2.1, 0.05, 0.05, 0.35, P.TUSK),
    B(-0.5, 0.08, 0.45, 0.3, 0.1, 0.44, P.NARWHAL),
  ],

  penguinEmperor: [
    B(0, 0, 0, 0.42, 0.64, 0.34, P.PENG_D),
    B(0, 0.04, 0.16, 0.3, 0.5, 0.08, P.PENG_W),
    B(-0.17, 0.5, 0.1, 0.12, 0.22, 0.12, P.EMP_GOLD), B(0.17, 0.5, 0.1, 0.12, 0.22, 0.12, P.EMP_GOLD),
    B(0, 0.64, 0, 0.3, 0.26, 0.28, P.PENG_D),
    B(-0.07, 0.7, 0.13, 0.09, 0.1, 0.05, P.PENG_W), B(0.07, 0.7, 0.13, 0.09, 0.1, 0.05, P.PENG_W),
    B(0, 0.7, 0.2, 0.08, 0.07, 0.16, P.BEAK),
    B(-0.24, 0.2, 0, 0.06, 0.4, 0.24, P.PENG_D), B(0.24, 0.2, 0, 0.06, 0.4, 0.24, P.PENG_D),
    B(-0.1, 0, 0.14, 0.12, 0.06, 0.18, P.BEAK), B(0.1, 0, 0.14, 0.12, 0.06, 0.18, P.BEAK),
  ],

  penguinEmperorChick: [
    B(0, 0, 0, 0.34, 0.42, 0.3, P.EMP_GREY),
    B(0, 0.42, 0, 0.26, 0.22, 0.24, P.PENG_D),
    B(0, 0.44, 0.11, 0.18, 0.16, 0.06, P.PENG_W),
    B(0, 0.5, 0.16, 0.07, 0.06, 0.1, P.DARK),
    B(-0.19, 0.14, 0, 0.06, 0.22, 0.2, P.EMP_GREY), B(0.19, 0.14, 0, 0.06, 0.22, 0.2, P.EMP_GREY),
    B(-0.08, 0, 0.1, 0.1, 0.05, 0.15, P.BEAK), B(0.08, 0, 0.1, 0.1, 0.05, 0.15, P.BEAK),
  ],

  tentOrange: tentTpl(P.ORANGE_D, P.ORANGE, P.ORANGE_L),
  tentTeal: tentTpl(P.CREV_D, P.ICE_D, P.ICE_L),

  trailFlag: [
    B(0, 0, 0, 0.42, 0.12, 0.42, P.SNOW_D),
    B(0, 0.12, 0, 0.1, 1.42, 0.1, P.TIMBER_D),
    B(0.32, 1.12, 0, 0.5, 0.3, 0.05, P.RED),
    B(0.15, 1.14, 0.02, 0.14, 0.24, 0.03, P.SNOW),
    B(0, 1.46, 0, 0.2, 0.06, 0.2, P.STEEL_D),
    B(0, 1.52, 0, 0.14, 0.16, 0.14, P.AMBER_L, "g"),
  ],

  runwayLight: [
    B(0, 0, 0, 0.34, 0.14, 0.34, P.STEEL_D),
    B(0, 0.14, 0, 0.08, 0.5, 0.08, P.STEEL_D),
    B(0, 0.64, 0, 0.18, 0.18, 0.18, P.AMBER_L, "g"),
    B(0, 0.82, 0, 0.22, 0.06, 0.22, P.RED),
  ],

  windsock: [
    B(0, 0, 0, 0.6, 0.16, 0.6, P.SNOW_D),
    B(0, 0.16, 0, 0.1, 3.0, 0.1, P.STEEL),
    B(0.32, 2.9, 0, 0.5, 0.44, 0.44, P.ORANGE),
    B(0.82, 2.9, 0.04, 0.5, 0.36, 0.36, P.SNOW_L),
    B(1.28, 2.94, 0.08, 0.48, 0.28, 0.28, P.ORANGE),
    B(1.7, 2.98, 0.12, 0.42, 0.2, 0.2, P.SNOW_L),
    B(0, 3.1, 0, 0.18, 0.12, 0.18, P.AMBER_L, "g"),
  ],

  snowcat: [
    B(-0.82, 0, 0, 0.36, 0.7, 3.0, P.DARK), B(0.82, 0, 0, 0.36, 0.7, 3.0, P.DARK),
    B(-0.82, 0.7, 0, 0.42, 0.12, 3.05, P.STEEL_D), B(0.82, 0.7, 0, 0.42, 0.12, 3.05, P.STEEL_D),
    B(-1.0, 0.18, -0.7, 0.06, 0.34, 0.5, P.STEEL), B(1.0, 0.18, -0.7, 0.06, 0.34, 0.5, P.STEEL),
    B(-1.0, 0.18, 0.7, 0.06, 0.34, 0.5, P.STEEL), B(1.0, 0.18, 0.7, 0.06, 0.34, 0.5, P.STEEL),
    B(0, 0.34, 0, 1.5, 0.42, 2.7, P.STEEL_D),
    B(0, 0.76, -0.95, 1.42, 0.56, 0.95, P.ORANGE_D),
    B(0, 1.32, -0.95, 1.2, 0.34, 0.72, P.TIMBER_L),
    B(0, 1.66, -0.95, 1.24, 0.08, 0.76, P.SNOW),
    B(0, 0.76, 0.55, 1.42, 0.5, 1.35, P.ORANGE),
    B(0, 1.26, 0.5, 1.3, 0.72, 1.0, P.ORANGE_L),
    B(0, 1.42, 1.01, 1.04, 0.36, 0.06, P.DARK),
    B(-0.3, 1.44, 1.04, 0.42, 0.3, 0.05, P.AMBER_L, "g"),
    B(0.3, 1.44, 1.04, 0.42, 0.3, 0.05, P.AMBER_L, "g"),
    B(0, 1.3, 0.99, 1.12, 0.08, 0.07, P.STEEL_D),
    B(0.671, 1.36, 0.45, 0.05, 0.34, 0.6, P.AMBER_L, "g"),
    B(-0.671, 1.36, 0.45, 0.05, 0.34, 0.6, P.AMBER_L, "g"),
    B(0, 1.98, 0.3, 1.1, 0.1, 0.8, P.STEEL_D),
    B(0, 2.08, 0.55, 0.22, 0.18, 0.22, P.AMBER_L, "g"),
    B(-0.35, 2.08, 0.1, 0.4, 0.16, 0.5, P.SNOW),
    B(0.56, 1.98, -0.35, 0.14, 0.62, 0.14, P.STEEL_D),
    B(0, 2.4, -0.2, 0.06, 0.14, 0.06, P.AMBER_L, "g"),
    B(-0.5, 1.98, -0.75, 0.07, 1.5, 0.07, P.STEEL_D),
    B(-0.34, 3.28, -0.75, 0.32, 0.22, 0.04, P.RED),
    B(0, 0.2, 1.62, 1.95, 0.72, 0.2, P.STEEL),
    B(0, 0.86, 1.62, 1.98, 0.14, 0.24, P.STEEL_L),
    B(0, 0.2, 1.74, 1.8, 0.3, 0.1, P.SNOW_L),
  ],

  owl: [
    B(0, 0, 0, 1.0, 0.42, 0.9, P.STONE_D),
    B(0, 0.42, 0.05, 0.82, 0.14, 0.72, P.SNOW),
    B(0, 0.56, 0.02, 0.36, 0.5, 0.3, P.SNOW_L),
    B(-0.2, 0.62, 0, 0.08, 0.34, 0.26, P.SNOW_D), B(0.2, 0.62, 0, 0.08, 0.34, 0.26, P.SNOW_D),
    B(0, 1.06, 0.02, 0.32, 0.26, 0.28, P.SNOW_L),
    B(-0.09, 1.18, 0.15, 0.08, 0.08, 0.05, P.DARK), B(0.09, 1.18, 0.15, 0.08, 0.08, 0.05, P.DARK),
    B(0, 1.12, 0.18, 0.07, 0.07, 0.08, P.BEAK),
    B(0, 1.32, 0.02, 0.1, 0.06, 0.1, P.SNOW_D),
  ],

  campFlag: [
    B(0, 0, 0, 0.6, 0.22, 0.6, P.SNOW_D),
    B(0, 0.22, 0, 0.12, 3.9, 0.12, P.STEEL_D),
    B(0, 4.12, 0, 0.2, 0.2, 0.2, P.BRASS_L),
    B(0.62, 3.6, 0, 1.1, 0.62, 0.05, P.RED),
    B(0.28, 3.62, 0.02, 0.34, 0.5, 0.04, P.SNOW),
    B(0.95, 3.66, 0.05, 0.36, 0.44, 0.048, P.RED_D),
  ],
});

/** Ship, lighthouse, radar, derrick, airstrip and polynyas live here. */
export const SHIP = Object.freeze({ x: -53.5, z: 8, yaw: 0 });
export const LIGHTHOUSE = Object.freeze({ x: -40, z: 12, yaw: 0 });
export const RADAR = Object.freeze({ x: 35.5, z: 5.5, yaw: 0 });
export const DRILL = Object.freeze({ x: 25, z: 24, yaw: 0 });
export const PLANE = Object.freeze({ x: 35.5, z: 29.5, yawDeg: -8.6 });
export const BALLOON = Object.freeze({ x: -22, z: -5, yaw: 0 });
export const POLYNYA = Object.freeze({ x: -47, z: 22, r: 2.7 });
export const SEAL_PAN = Object.freeze({ x: -46.2, z: 15.0, w: 5.0, d: 3.8, topY: 0.49 });
export const ROOKERY = Object.freeze({ x: -24.5, z: 21.5, w: 7.6, d: 4.6, topY: 0.53 });
export const CAMP_FIRE = Object.freeze({ x: -35.8, z: 37.0 });

/** Far serac spires + glacier wall that root the ridge into the horizon. */
export const SPIRES = Object.freeze([
  [-44, -64, 8, 13], [-33, -70, 9, 16], [-24, -66, 7, 10],
  [-11, -68, 10, 18], [0, -74, 12, 20], [11, -67, 9, 15],
  [22, -64, 8, 12], [33, -71, 10, 17], [43, -63, 7, 10],
]);  // [x, z, width, height]

export const GLACIER_WALL = Object.freeze([
  [-34, -55, 26, 4.2, 7], [-4, -56.5, 32, 5.4, 8], [28, -55, 26, 4.6, 7],
]);  // [x, z, width, height, depth]

/** @type {readonly (readonly [number, number, number, number])[]} */
export const EXPEDITION_EXTRA_CONIFERS = Object.freeze([]);

/** @type {readonly ExpeditionPlacement[]} */
export const EXPEDITION_PLAN = Object.freeze([
  // expeditors, scientists and crew
  ["personRed", 12.65, 1.7, 5, 1.0],
  ["personBlue", 15.6, 0.6, -20, 1.0],
  ["personBlue", 4.6, -12.6, 15, 1.0],
  ["tripod", 5.35, -13.5, -20, 1.0],
  ["personAmber", 23.8, 27.3, 185, 1.0],
  ["personBlue", 21.6, 21.0, 40, 1.0],
  ["personAmber", 31.2, 31.0, -35, 1.0],
  ["personRed", -37.2, 11.0, 30, 1.0],
  ["personBlue", -37.2, 37.3, 130, 1.0],
  ["personAmber", -34.9, 38.1, -120, 1.0],
  ["personRed", -40.6, 27.9, 10, 1.0],
  ["personAmber", -28.0, 24.6, 8, 1.0],
  ["personBlue", -19.6, 20.6, -80, 1.0],
  ["tripod", -20.05, 21.9, -90, 1.0],
  ["personBlue", -20.1, -4.0, -110, 1.0],
  // husky team staged off camp
  ["dogSled", -26.8, 25.1, 6, 1.0],
  ["husky", -27.05, 27.0, 8, 1.0],
  ["husky", -25.95, 27.1, 5, 0.95],
  ["husky", -26.9, 28.15, 6, 1.0],
  ["husky", -25.8, 28.25, 4, 0.95],
  // emperor penguin rookery on the ice shelf
  ["penguinEmperor", -26.8, 20.5, 20, 1.15, 0.53],
  ["penguinEmperor", -25.7, 20.3, -15, 1.2, 0.53],
  ["penguinEmperor", -24.5, 20.5, 10, 1.1, 0.53],
  ["penguinEmperor", -23.3, 20.4, -30, 1.15, 0.53],
  ["penguinEmperor", -22.0, 20.6, 25, 1.1, 0.53],
  ["penguinEmperor", -26.3, 21.4, 60, 1.1, 0.53],
  ["penguinEmperorChick", -25.4, 21.8, -20, 1.0, 0.53],
  ["penguinEmperor", -24.8, 21.3, 140, 1.15, 0.53],
  ["penguinEmperor", -23.7, 21.7, -70, 1.1, 0.53],
  ["penguinEmperorChick", -22.9, 21.3, 35, 1.0, 0.53],
  ["penguinEmperor", -22.1, 21.9, 170, 1.15, 0.53],
  ["penguinEmperor", -25.6, 22.6, -10, 1.1, 0.53],
  ["penguinEmperor", -24.4, 22.5, 80, 1.15, 0.53],
  ["penguinEmperorChick", -23.5, 22.8, 10, 1.0, 0.53],
  ["penguinEmperor", -22.6, 22.7, -120, 1.1, 0.53],
  // seals hauled out on the pan
  ["seal", -47.3, 14.6, 25, 0.8, 0.49],
  ["seal", -46.1, 15.6, 155, 0.85, 0.49],
  ["seal", -44.9, 14.5, -40, 0.8, 0.49],
  ["seal", -44.55, 15.85, 110, 0.75, 0.49],
  ["sealPup", -47.6, 16.0, 30, 1.0, 0.49],
  // narwhals surfacing in the polynya
  ["narwhal", -47.9, 21.6, 20, 1.0, -0.15],
  ["narwhal", -46.2, 21.4, 100, 0.55, -0.15],
  // camp tents
  ["tentOrange", -35.5, 27.6, 8, 1.05],
  ["tentOrange", -35.5, 33.0, -4, 1.2],
  ["tentTeal", -40.0, 30.6, 15, 1.0],
  ["tentOrange", -41.0, 36.5, -12, 0.95],
  ["tentTeal", -32.2, 38.2, 20, 1.0],
  ["campFlag", -37.8, 39.0, 15, 1.0],
  ["snowcat", -30.2, 33.4, 15, 1.0],
  ["snowcat", 18.0, 23.0, -20, 1.0],
  // weather balloon cart + owl perch
  ["owl", -19.4, 18.4, 20, 1.0],
  // trail flags from camp across the front to the rig/airstrip
  ["trailFlag", -32.0, 20.5, 0, 1.0],
  ["trailFlag", -29.5, 20.0, 0, 1.0],
  ["trailFlag", -26.5, 17.4, 0, 1.0],
  ["trailFlag", -18.8, 24.8, 0, 1.0],
  ["trailFlag", -13.5, 24.2, 0, 1.0],
  ["trailFlag", -8.0, 25.0, 0, 1.0],
  ["trailFlag", -2.6, 24.6, 0, 1.0],
  ["trailFlag", 2.8, 25.4, 0, 1.0],
  ["trailFlag", 9.4, 25.4, 0, 1.0],
  ["trailFlag", 14.6, 26.0, 0, 1.0],
  ["trailFlag", 21.2, 24.4, 0, 1.0],
  ["trailFlag", 24.9, 27.4, 0, 1.0],
  ["trailFlag", 28.6, 21.6, 0, 1.0],
  // airstrip lights, windsock and fuel cache
  ["windsock", 29.5, 36.4, 0, 1.0],
  ["runwayLight", 28.6, 26.0, 0, 1.0],
  ["runwayLight", 28.6, 30.0, 0, 1.0],
  ["runwayLight", 28.6, 34.0, 0, 1.0],
  ["runwayLight", 42.6, 26.0, 0, 1.0],
  ["runwayLight", 42.6, 30.0, 0, 1.0],
  ["runwayLight", 42.6, 34.0, 0, 1.0],
  ["runwayLight", 33.2, 36.6, 0, 1.0],
  ["runwayLight", 37.8, 36.6, 0, 1.0],
  ["runwayLight", 32.8, 38.4, 0, 1.0],
  ["runwayLight", 38.2, 38.4, 0, 1.0],
  ["runwayLight", 32.4, 40.2, 0, 1.0],
  ["runwayLight", 38.6, 40.2, 0, 1.0],
  ["crateStack", 30.2, 23.0, 10, 0.9],
  ["barrel", 30.8, 21.3, 0, 1.0],
  ["barrel", 31.1, 22.1, 0, 1.0],
  ["barrel", 30.4, 21.9, 0, 1.0],
  ["crateStack", -27.2, 34.6, 20, 0.95],
  ["barrel", -26.9, 35.7, 0, 1.0],
  ["barrel", -27.55, 35.65, 0, 1.0],
]);
