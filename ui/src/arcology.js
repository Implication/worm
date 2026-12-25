// CYBER arcology massing contract and deterministic sandbox placement.
import { sandboxSkin } from "./data.js";
import { resolveArchitecture, structureAt as specStructureAt } from "./architecture.js";
import { DIST, cellAt, districtOf, groundYAt } from "./sandbox.js";

// Art y=0 is plinth top; height 3.0 swallows low filler blocks (<=2.25) and street props (<=2.8).
export const ARC_PLINTH_H = 3.0;

export const ARC_STAGES = Object.freeze(["early", "active", "near-complete"]);

// Material specs owned by the arcology rig; structural mats fade on cutaway, emissives stay lit.
export const ARC_MATS = Object.freeze({
  podium: Object.freeze({ color: "#10182e", rough: 0.32, metal: 0.6, emissive: "#000000", ei: 0 }),
  navy: Object.freeze({ color: "#151d36", rough: 0.85, metal: 0.02, emissive: "#000000", ei: 0 }),
  navy2: Object.freeze({ color: "#1a2340", rough: 0.8, metal: 0.03, emissive: "#000000", ei: 0 }),
  darker: Object.freeze({ color: "#0a1024", rough: 0.9, metal: 0.02, emissive: "#000000", ei: 0 }),
  steel: Object.freeze({ color: "#232c4e", rough: 0.55, metal: 0.45, emissive: "#000000", ei: 0 }),
  steel2: Object.freeze({ color: "#2a3352", rough: 0.5, metal: 0.5, emissive: "#000000", ei: 0 }),
  cyan: Object.freeze({ color: "#22d3ee", rough: 0.4, metal: 0.1, emissive: "#22d3ee", ei: 0.85 }),
  pk: Object.freeze({ color: "#ec4899", rough: 0.4, metal: 0.1, emissive: "#ec4899", ei: 1.1 }),
  cyan2: Object.freeze({ color: "#67e8f9", rough: 0.4, metal: 0.1, emissive: "#67e8f9", ei: 1.3 }),
  pk2: Object.freeze({ color: "#f472b6", rough: 0.4, metal: 0.1, emissive: "#f472b6", ei: 1.7 }),
  beacon: Object.freeze({ color: "#67e8f9", rough: 0.3, metal: 0.1, emissive: "#67e8f9", ei: 2.2 }),
  brass: Object.freeze({ color: "#9c7c34", rough: 0.4, metal: 0.35, emissive: "#000000", ei: 0 }),
  teal: Object.freeze({ color: "#2dd4bf", rough: 0.5, metal: 0.25, emissive: "#000000", ei: 0 }),
});

const freezePart = (p) => Object.freeze(p);

// Authored massing parts: x/z plan center, yBase bottom face, sx/sy/sz full extents,
// stage 0=all poses, 1=active+, 2=near-complete only.
export const ARC_PARTS = Object.freeze([
  // Plinth
  Object.freeze({ id: "plinth-base", mat: "podium", stage: 0, x: 0, z: 0, yBase: -ARC_PLINTH_H, sx: 15, sy: 3.0, sz: 11 }),
  Object.freeze({ id: "plinth-seam-f", mat: "cyan2", stage: 0, x: 0, z: 5.35, yBase: -0.14, sx: 14.6, sy: 0.14, sz: 0.14 }),
  Object.freeze({ id: "plinth-seam-b", mat: "cyan2", stage: 0, x: 0, z: -5.35, yBase: -0.14, sx: 14.6, sy: 0.14, sz: 0.14 }),
  Object.freeze({ id: "plinth-seam-w", mat: "cyan2", stage: 0, x: -7.35, z: 0, yBase: -0.14, sx: 0.14, sy: 0.14, sz: 10.6 }),
  Object.freeze({ id: "plinth-seam-e", mat: "cyan2", stage: 0, x: 7.35, z: 0, yBase: -0.14, sx: 0.14, sy: 0.14, sz: 10.6 }),
  Object.freeze({ id: "plinth-step-f", mat: "navy2", stage: 0, x: 0, z: 4.6, yBase: 0, sx: 13.4, sy: 0.5, sz: 1.6 }),
  Object.freeze({ id: "plinth-step-w", mat: "navy2", stage: 0, x: -6.6, z: 0, yBase: 0, sx: 1.6, sy: 0.5, sz: 9.4 }),
  // Central spire
  Object.freeze({ id: "spire-leg-w", mat: "navy", stage: 0, x: -3.65, z: -0.5, yBase: 0, sx: 2.2, sy: 6.66, sz: 6.5 }),
  Object.freeze({ id: "spire-leg-e", mat: "navy", stage: 0, x: 0.65, z: -0.5, yBase: 0, sx: 2.2, sy: 6.66, sz: 6.5 }),
  Object.freeze({ id: "spire-lintel", mat: "navy", stage: 0, x: -1.5, z: -0.5, yBase: 2.22, sx: 6.5, sy: 4.44, sz: 6.5 }),
  Object.freeze({ id: "spire-ledge1", mat: "navy2", stage: 0, x: -1.5, z: -0.5, yBase: 6.66, sx: 7.3, sy: 0.11, sz: 7.3 }),
  Object.freeze({ id: "spire-seam1", mat: "cyan2", stage: 0, x: -1.5, z: -0.5, yBase: 6.77, sx: 6.7, sy: 0.04, sz: 6.7 }),
  Object.freeze({ id: "spire-step2", mat: "navy", stage: 0, x: -1.5, z: -0.5, yBase: 6.77, sx: 5.6, sy: 4.81, sz: 5.6 }),
  Object.freeze({ id: "spire-band-pk", mat: "pk", stage: 0, x: -1.5, z: -3.36, yBase: 7.14, sx: 0.45, sy: 4.07, sz: 0.12 }),
  Object.freeze({ id: "spire-band-cy", mat: "cyan", stage: 0, x: 1.36, z: -0.5, yBase: 7.14, sx: 0.12, sy: 4.07, sz: 0.45 }),
  Object.freeze({ id: "spire-step3a", mat: "navy", stage: 0, x: -1.5, z: -0.5, yBase: 11.58, sx: 4.4, sy: 2.37, sz: 4.4 }),
  Object.freeze({ id: "spire-lobby-core", mat: "steel", stage: 0, x: -1.5, z: -0.5, yBase: 13.95, sx: 1.8, sy: 0.59, sz: 1.8 }),
  Object.freeze({ id: "spire-step3b", mat: "navy", stage: 1, x: -1.5, z: -0.5, yBase: 14.54, sx: 4.4, sy: 1.04, sz: 4.4 }),
  Object.freeze({ id: "spire-ledge2", mat: "navy2", stage: 1, x: -1.5, z: -0.5, yBase: 15.58, sx: 5.2, sy: 0.1, sz: 5.2 }),
  Object.freeze({ id: "spire-band-cy2", mat: "cyan2", stage: 1, x: -1.5, z: -0.5, yBase: 14.73, sx: 4.6, sy: 0.13, sz: 4.6 }),
  Object.freeze({ id: "spire-step4", mat: "navy", stage: 0, x: -1.5, z: -0.5, yBase: 15.67, sx: 3.2, sy: 3.18, sz: 3.2 }),
  Object.freeze({ id: "spire-band-pk2", mat: "pk", stage: 0, x: -1.5, z: -2.16, yBase: 15.91, sx: 0.35, sy: 2.66, sz: 0.12 }),
  // Skeletal crown (stays open at the top in all poses)
  Object.freeze({ id: "spire-crown-col-1", mat: "steel", stage: 0, x: -2.65, z: -1.65, yBase: 18.87, sx: 0.24, sy: 2.07, sz: 0.24 }),
  Object.freeze({ id: "spire-crown-col-2", mat: "steel", stage: 0, x: -0.35, z: -1.65, yBase: 18.87, sx: 0.24, sy: 2.07, sz: 0.24 }),
  Object.freeze({ id: "spire-crown-col-3", mat: "steel", stage: 0, x: -2.65, z: 0.65, yBase: 18.87, sx: 0.24, sy: 2.07, sz: 0.24 }),
  Object.freeze({ id: "spire-crown-col-4", mat: "steel", stage: 0, x: -0.35, z: 0.65, yBase: 18.87, sx: 0.24, sy: 2.07, sz: 0.24 }),
  Object.freeze({ id: "spire-crown-plate", mat: "steel2", stage: 0, x: -1.5, z: -0.5, yBase: 19.91, sx: 2.8, sy: 0.05, sz: 2.8 }),
  Object.freeze({ id: "spire-crown-shell", mat: "navy", stage: 2, x: -1.5, z: -0.5, yBase: 18.87, sx: 2.7, sy: 1.33, sz: 2.7 }),
  Object.freeze({ id: "spire-crown-stub-1", mat: "steel2", stage: 0, x: -2.3, z: -1.2, yBase: 20.94, sx: 0.12, sy: 0.19, sz: 0.12 }),
  Object.freeze({ id: "spire-crown-stub-2", mat: "steel2", stage: 0, x: -0.7, z: -1.2, yBase: 20.94, sx: 0.12, sy: 0.26, sz: 0.12 }),
  Object.freeze({ id: "spire-crown-stub-3", mat: "steel2", stage: 0, x: -2.3, z: 0.2, yBase: 20.94, sx: 0.12, sy: 0.2, sz: 0.12 }),
  Object.freeze({ id: "spire-crown-stub-4", mat: "steel2", stage: 0, x: -0.7, z: 0.2, yBase: 20.94, sx: 0.12, sy: 0.24, sz: 0.12 }),
  Object.freeze({ id: "spire-crown-stub-5", mat: "steel2", stage: 0, x: -1.5, z: -0.5, yBase: 20.94, sx: 0.12, sy: 0.28, sz: 0.12 }),
  Object.freeze({ id: "spire-beacon", mat: "beacon", stage: 0, x: -1.5, z: -0.5, yBase: 21.22, sx: 0.42, sy: 0.16, sz: 0.42 }),
  // West tower
  Object.freeze({ id: "west-tower", mat: "navy2", stage: 0, x: -5, z: 2.6, yBase: 0, sx: 4, sy: 7.77, sz: 4 }),
  Object.freeze({ id: "west-ledge", mat: "steel2", stage: 0, x: -5, z: 2.6, yBase: 7.77, sx: 4.6, sy: 0.08, sz: 4.6 }),
  Object.freeze({ id: "west-cap", mat: "navy", stage: 0, x: -5, z: 2.6, yBase: 7.85, sx: 3.4, sy: 0.81, sz: 3.4 }),
  Object.freeze({ id: "west-band-cy", mat: "cyan", stage: 0, x: -5, z: 4.66, yBase: 0.19, sx: 0.45, sy: 7.4, sz: 0.12 }),
  Object.freeze({ id: "west-band-pk", mat: "pk", stage: 1, x: -7.06, z: 2.6, yBase: 0.19, sx: 0.12, sy: 7.4, sz: 0.45 }),
  Object.freeze({ id: "west-seam", mat: "pk2", stage: 0, x: -5, z: 2.6, yBase: 3.89, sx: 4.2, sy: 0.06, sz: 4.2 }),
  // East tower (skeletal)
  Object.freeze({ id: "east-clad-lo", mat: "navy", stage: 0, x: 4.6, z: -2.4, yBase: 0, sx: 4, sy: 3.7, sz: 4 }),
  Object.freeze({ id: "east-clad-mid", mat: "navy", stage: 1, x: 4.6, z: -2.4, yBase: 3.7, sx: 4, sy: 2.4, sz: 4 }),
  Object.freeze({ id: "east-band-pk", mat: "pk2", stage: 0, x: 4.6, z: -2.4, yBase: 1.85, sx: 4.2, sy: 0.06, sz: 4.2 }),
  Object.freeze({ id: "east-band-cy", mat: "cyan", stage: 1, x: 4.6, z: -0.34, yBase: 3.92, sx: 0.45, sy: 2.07, sz: 0.12 }),
  Object.freeze({ id: "east-col-1", mat: "steel", stage: 0, x: 2.9, z: -4.1, yBase: 3.7, sx: 0.26, sy: 5.37, sz: 0.26 }),
  Object.freeze({ id: "east-col-2", mat: "steel", stage: 0, x: 6.3, z: -4.1, yBase: 3.7, sx: 0.26, sy: 5.37, sz: 0.26 }),
  Object.freeze({ id: "east-col-3", mat: "steel", stage: 0, x: 2.9, z: -0.7, yBase: 3.7, sx: 0.26, sy: 5.37, sz: 0.26 }),
  Object.freeze({ id: "east-col-4", mat: "steel", stage: 0, x: 6.3, z: -0.7, yBase: 3.7, sx: 0.26, sy: 5.37, sz: 0.26 }),
  Object.freeze({ id: "east-plate-1", mat: "steel2", stage: 0, x: 4.6, z: -2.4, yBase: 4.66, sx: 4, sy: 0.06, sz: 4 }),
  Object.freeze({ id: "east-plate-2", mat: "steel2", stage: 0, x: 4.6, z: -2.4, yBase: 5.62, sx: 4, sy: 0.06, sz: 4 }),
  Object.freeze({ id: "east-plate-3", mat: "steel2", stage: 0, x: 4.6, z: -2.4, yBase: 6.59, sx: 4, sy: 0.06, sz: 4 }),
  Object.freeze({ id: "east-plate-4", mat: "steel2", stage: 0, x: 4.6, z: -2.4, yBase: 7.55, sx: 4, sy: 0.06, sz: 4 }),
  Object.freeze({ id: "east-brace-1", mat: "steel", stage: 0, x: 4.6, z: -4.5, yBase: 4.4, sx: 0.2, sy: 2.29, sz: 0.2, rz: 0.55 }),
  Object.freeze({ id: "east-brace-2", mat: "steel", stage: 0, x: 4.6, z: -4.5, yBase: 6.25, sx: 0.2, sy: 2.29, sz: 0.2, rz: -0.55 }),
  // Lower wings
  Object.freeze({ id: "wing-a", mat: "navy2", stage: 0, x: 2.2, z: 2.8, yBase: 0, sx: 4.4, sy: 2.04, sz: 2.6 }),
  Object.freeze({ id: "wing-a-seam", mat: "cyan2", stage: 1, x: 2.2, z: 2.8, yBase: 2.04, sx: 4.6, sy: 0.05, sz: 2.8 }),
  Object.freeze({ id: "wing-b", mat: "navy2", stage: 0, x: -3.4, z: 0.9, yBase: 0, sx: 3.2, sy: 2.78, sz: 3 }),
  Object.freeze({ id: "wing-b-seam", mat: "cyan2", stage: 0, x: -3.4, z: 0.9, yBase: 2.78, sx: 3.4, sy: 0.05, sz: 3.2 }),
  // Tower cranes
  Object.freeze({ id: "crane1-mast", mat: "steel", stage: 0, x: -1.5, z: -4.6, yBase: 0, sx: 0.42, sy: 19.24, sz: 0.42 }),
  Object.freeze({ id: "crane1-jib", mat: "steel", stage: 0, x: -2.5, z: -4.6, yBase: 18.65, sx: 8, sy: 0.15, sz: 0.4 }),
  Object.freeze({ id: "crane1-counter-jib", mat: "steel", stage: 0, x: 0, z: -4.6, yBase: 18.58, sx: 3, sy: 0.13, sz: 0.36 }),
  Object.freeze({ id: "crane1-counterweight", mat: "darker", stage: 0, x: 1.1, z: -4.6, yBase: 18.46, sx: 0.95, sy: 0.3, sz: 0.7 }),
  Object.freeze({ id: "crane1-cab", mat: "steel2", stage: 0, x: -1.5, z: -4.6, yBase: 18.3, sx: 0.8, sy: 0.28, sz: 0.8 }),
  Object.freeze({ id: "crane1-cable", mat: "darker", stage: 0, x: -5.5, z: -4.6, yBase: 16.58, sx: 0.06, sy: 2.07, sz: 0.06 }),
  Object.freeze({ id: "crane1-hook", mat: "steel2", stage: 0, x: -5.5, z: -4.6, yBase: 16.49, sx: 0.26, sy: 0.08, sz: 0.26 }),
  Object.freeze({ id: "crane2-mast", mat: "steel", stage: 0, x: 5.4, z: 1.6, yBase: 0, sx: 0.36, sy: 11.1, sz: 0.36 }),
  Object.freeze({ id: "crane2-jib", mat: "steel", stage: 0, x: 3.9, z: 1.6, yBase: 10.66, sx: 3.6, sy: 0.13, sz: 0.34 }),
  Object.freeze({ id: "crane2-counter-jib", mat: "steel", stage: 0, x: 6.5, z: 1.6, yBase: 10.6, sx: 1.4, sy: 0.11, sz: 0.3 }),
  Object.freeze({ id: "crane2-counterweight", mat: "darker", stage: 0, x: 6.9, z: 1.6, yBase: 10.47, sx: 0.85, sy: 0.26, sz: 0.6 }),
  Object.freeze({ id: "crane2-cab", mat: "steel2", stage: 0, x: 5.4, z: 1.6, yBase: 10.4, sx: 0.7, sy: 0.26, sz: 0.7 }),
  Object.freeze({ id: "crane2-cable", mat: "darker", stage: 0, x: 3.9, z: 1.6, yBase: 9.21, sx: 0.06, sy: 1.44, sz: 0.06 }),
  Object.freeze({ id: "crane2-hook", mat: "steel2", stage: 0, x: 3.9, z: 1.6, yBase: 9.13, sx: 0.22, sy: 0.07, sz: 0.22 }),

  // Base canopy & work lights
  Object.freeze({ id: "podium-canopy", mat: "steel2", stage: 2, x: 2.2, z: 4.7, yBase: 1.32, sx: 4.8, sy: 0.14, sz: 1.2 }),
  Object.freeze({ id: "podium-canopy-post-w", mat: "steel", stage: 2, x: 0.05, z: 5.1, yBase: 0, sx: 0.14, sy: 1.32, sz: 0.14 }),
  Object.freeze({ id: "podium-canopy-post-e", mat: "steel", stage: 2, x: 4.35, z: 5.1, yBase: 0, sx: 0.14, sy: 1.32, sz: 0.14 }),
  Object.freeze({ id: "worklight-w", mat: "pk2", stage: 0, x: -5.6, z: 4.7, yBase: 0, sx: 0.3, sy: 0.34, sz: 0.3 }),
  Object.freeze({ id: "worklight-c", mat: "cyan2", stage: 0, x: 0.4, z: 4.7, yBase: 0, sx: 0.3, sy: 0.3, sz: 0.3 }),
  Object.freeze({ id: "worklight-e", mat: "pk2", stage: 0, x: 6.0, z: 4.7, yBase: 0, sx: 0.3, sy: 0.34, sz: 0.3 }),

  // Deck terrace & brass trim
  Object.freeze({ id: "terrace-rear", mat: "navy2", stage: 0, x: 0, z: -4.9, yBase: 0, sx: 11, sy: 0.35, sz: 0.8 }),
  Object.freeze({ id: "brass-trim-terrace", mat: "brass", stage: 0, x: 0, z: -4.53, yBase: 0.05, sx: 10.8, sy: 0.25, sz: 0.1 }),
  Object.freeze({ id: "brass-trim-stepf", mat: "brass", stage: 0, x: 0, z: 5.3, yBase: 0.5, sx: 13.4, sy: 0.06, sz: 0.12 }),
  Object.freeze({ id: "brass-trim-stepl", mat: "brass", stage: 0, x: -5.9, z: 0, yBase: 0.5, sx: 0.12, sy: 0.06, sz: 9.4 }),
  // Cap-mounted framing towers
  Object.freeze({ id: "frame-tower-w", mat: "darker", stage: 1, x: -5, z: 2.6, yBase: 8.66, sx: 1.6, sy: 4.2, sz: 1.6 }),
  Object.freeze({ id: "frame-cap-w", mat: "steel2", stage: 1, x: -5, z: 2.6, yBase: 12.86, sx: 1.9, sy: 0.22, sz: 1.9 }),
  Object.freeze({ id: "frame-tip-w", mat: "cyan2", stage: 1, x: -5, z: 2.6, yBase: 13.08, sx: 0.18, sy: 0.14, sz: 0.18 }),
  Object.freeze({ id: "frame-tower-e", mat: "darker", stage: 1, x: 5.6, z: -3.2, yBase: 7.61, sx: 1.4, sy: 3.4, sz: 1.4 }),
  Object.freeze({ id: "frame-cap-e", mat: "steel2", stage: 1, x: 5.6, z: -3.2, yBase: 11.01, sx: 1.7, sy: 0.2, sz: 1.7 }),
  Object.freeze({ id: "frame-tip-e", mat: "cyan2", stage: 1, x: 5.6, z: -3.2, yBase: 11.21, sx: 0.18, sy: 0.14, sz: 0.18 }),
  // Background teal spire
  Object.freeze({ id: "teal-base", mat: "teal", stage: 2, x: -5.9, z: -3.6, yBase: 0, sx: 1.3, sy: 5.2, sz: 1.3 }),
  Object.freeze({ id: "teal-mid", mat: "teal", stage: 2, x: -5.9, z: -3.6, yBase: 5.2, sx: 0.95, sy: 3.4, sz: 0.95 }),
  Object.freeze({ id: "teal-top", mat: "teal", stage: 2, x: -5.9, z: -3.6, yBase: 8.6, sx: 0.6, sy: 2.6, sz: 0.6 }),
  Object.freeze({ id: "teal-needle", mat: "cyan2", stage: 2, x: -5.9, z: -3.6, yBase: 11.2, sx: 0.14, sy: 1.6, sz: 0.14 }),
  Object.freeze({ id: "teal-band", mat: "cyan2", stage: 2, x: -5.9, z: -3.06, yBase: 5.6, sx: 0.5, sy: 2.4, sz: 0.1 }),
  // East construction antenna
  Object.freeze({ id: "mast-e", mat: "steel", stage: 1, x: 4.6, z: -2.4, yBase: 7.61, sx: 0.16, sy: 2.6, sz: 0.16 }),
  Object.freeze({ id: "mast-e-tip", mat: "cyan2", stage: 1, x: 4.6, z: -2.4, yBase: 10.21, sx: 0.24, sy: 0.12, sz: 0.24 }),
  // Elevated connection & hover vehicle
  Object.freeze({ id: "conn-1", mat: "cyan2", stage: 2, x: 0.9, z: 0.35, yBase: 16.0, sx: 1.6, sy: 0.12, sz: 0.5 }),
  Object.freeze({ id: "conn-2", mat: "cyan2", stage: 2, x: 2.2, z: 0.6, yBase: 16.3, sx: 1.5, sy: 0.12, sz: 0.5 }),
  Object.freeze({ id: "conn-3", mat: "cyan2", stage: 2, x: 3.5, z: 0.95, yBase: 16.55, sx: 1.5, sy: 0.12, sz: 0.5 }),
  Object.freeze({ id: "conn-4", mat: "cyan2", stage: 2, x: 4.8, z: 1.4, yBase: 16.5, sx: 1.5, sy: 0.12, sz: 0.5 }),
  Object.freeze({ id: "conn-5", mat: "cyan2", stage: 2, x: 6.0, z: 1.9, yBase: 16.15, sx: 1.4, sy: 0.12, sz: 0.5 }),
  Object.freeze({ id: "conn-6", mat: "cyan2", stage: 2, x: 6.9, z: 2.4, yBase: 15.6, sx: 1.2, sy: 0.12, sz: 0.5 }),
  Object.freeze({ id: "veh-hull", mat: "darker", stage: 2, x: 6.6, z: 2.85, yBase: 14.5, sx: 1.4, sy: 0.42, sz: 0.8 }),
  Object.freeze({ id: "veh-canopy", mat: "pk", stage: 2, x: 6.75, z: 2.85, yBase: 14.92, sx: 0.75, sy: 0.3, sz: 0.6 }),
  Object.freeze({ id: "veh-light-w", mat: "cyan2", stage: 2, x: 7.33, z: 2.63, yBase: 14.6, sx: 0.08, sy: 0.12, sz: 0.12 }),
  Object.freeze({ id: "veh-light-e", mat: "cyan2", stage: 2, x: 7.33, z: 3.07, yBase: 14.6, sx: 0.08, sy: 0.12, sz: 0.12 }),
  Object.freeze({ id: "veh-glow", mat: "cyan", stage: 2, x: 6.6, z: 2.85, yBase: 14.36, sx: 1.2, sy: 0.06, sz: 0.6 }),
  // Faceted corner panels (ry stays within unrotated bounds)
  Object.freeze({ id: "facet-w1", mat: "navy2", stage: 0, x: -7, z: 4.6, yBase: 0.3, sx: 1.0, sy: 7.2, sz: 0.22, ry: -Math.PI / 4 }),
  Object.freeze({ id: "facet-w2", mat: "navy2", stage: 0, x: -3, z: 4.6, yBase: 0.3, sx: 1.0, sy: 7.2, sz: 0.22, ry: Math.PI / 4 }),
  Object.freeze({ id: "facet-e1", mat: "navy2", stage: 0, x: 2.6, z: -0.4, yBase: 0.3, sx: 1.0, sy: 3.2, sz: 0.22, ry: -Math.PI / 4 }),
  Object.freeze({ id: "facet-e2", mat: "navy2", stage: 0, x: 6.6, z: -0.4, yBase: 0.3, sx: 1.0, sy: 3.2, sz: 0.22, ry: Math.PI / 4 }),
  Object.freeze({ id: "facet-s1", mat: "navy2", stage: 0, x: -3.5, z: 1.9, yBase: 11.0, sx: 1.0, sy: 3.4, sz: 0.22, ry: -Math.PI / 4 }),
  Object.freeze({ id: "facet-s2", mat: "navy2", stage: 0, x: 1.3, z: 2.3, yBase: 7.0, sx: 1.0, sy: 4.4, sz: 0.22, ry: Math.PI / 4 }),
  // Dark openings & deck staging
  Object.freeze({ id: "open-gate", mat: "darker", stage: 0, x: -1.5, z: -3.68, yBase: 0.1, sx: 2.0, sy: 2.0, sz: 0.08 }),
  Object.freeze({ id: "open-crown", mat: "darker", stage: 0, x: -1.5, z: -0.5, yBase: 19.0, sx: 2.0, sy: 0.85, sz: 2.0 }),
  Object.freeze({ id: "pallet-1", mat: "steel2", stage: 0, x: -4.2, z: 4.6, yBase: 0.5, sx: 0.9, sy: 0.24, sz: 0.7 }),
  Object.freeze({ id: "pallet-2", mat: "steel2", stage: 0, x: 0.8, z: -4.9, yBase: 0.35, sx: 0.8, sy: 0.2, sz: 0.65 }),
  Object.freeze({ id: "scaffold-e", mat: "steel", stage: 1, x: 7.1, z: -2.4, yBase: 0, sx: 0.5, sy: 4.4, sz: 0.5 }),
  Object.freeze({ id: "load-panel", mat: "navy2", stage: 1, x: 3.9, z: 1.6, yBase: 8.3, sx: 1.6, sy: 0.8, sz: 0.12 }),
].map(freezePart));

// Tier-ordered lit window strips (0=early, 1=active, 2=near-complete) so the rig
// can toggle poses via InstancedMesh.count prefix sums without rewriting buffers.
export const ARC_BAY_FACES = Object.freeze([
  Object.freeze({ id: "bays-spire-front", x: -1.5, z: 2.81, y0: 0.37, y1: 6.29, face: "+z", half: 3.0, tier: 0 }),
  Object.freeze({ id: "bays-west", x: -5, z: 4.66, y0: 0.37, y1: 7.4, face: "+z", half: 1.7, tier: 0 }),
  Object.freeze({ id: "bays-wing-a", x: 2.2, z: 4.16, y0: 0.37, y1: 1.78, face: "+z", half: 1.9, tier: 0 }),
  Object.freeze({ id: "bays-wing-b", x: -3.4, z: 2.46, y0: 0.37, y1: 2.52, face: "+z", half: 1.3, tier: 0 }),
  Object.freeze({ id: "bays-east", x: 4.6, z: -0.34, y0: 0.37, y1: 3.33, face: "+z", half: 1.7, tier: 0 }),
  Object.freeze({ id: "bays-spire-back", x: -1.5, z: -3.81, y0: 2.78, y1: 6.29, face: "-z", half: 3.0, tier: 1 }),
  Object.freeze({ id: "bays-spire-step2", x: -1.5, z: 2.36, y0: 7.22, y1: 11.29, face: "+z", half: 2.5, tier: 1 }),
  Object.freeze({ id: "bays-frame-w", x: -5, z: 3.46, y0: 9.1, y1: 12.5, face: "+z", half: 0.5, tier: 1 }),
  Object.freeze({ id: "bays-frame-e", x: 5.6, z: -2.44, y0: 8.1, y1: 10.7, face: "+z", half: 0.5, tier: 1 }),
  Object.freeze({ id: "bays-crown", x: -1.5, z: 1.16, y0: 15.9, y1: 18.5, face: "+z", half: 1.2, tier: 2 }),
]);
export const ARC_BAY_MAX = 240;

// 15x11 cell footprint matches the plinth slab; wider slabs fail structure-free placement on dense seeds.
export const ARC_FOOTPRINT = Object.freeze({ hw: 7, hh: 5, margin: 2 });

// Fixed arena backdrop transform; rotY=0 keeps the AABB narrow enough to clear monorail trackA.
export const ARC_ARENA = Object.freeze({ x: 3, z: -24, rotY: 0 });
export const ARC_ARENA_GROUND_Y = -0.52;

// Chebyshev scan band: min 28 clears authored downtown core; max 56 covers densest seeds.
export const ARC_RADIUS = Object.freeze({ min: 28, max: 56 });
export const ARC_SCAN_MAX_EVALUATIONS = 10200;
export const ARC_HEIGHT = 22;

const DISTRICT_PRESETS = Object.freeze(["MAZE", "CLEAR"]);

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

let _bounds = null;
export function arcologyArtBounds() {
  if (_bounds) return _bounds;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity;
  let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (const p of ARC_PARTS) {
    x0 = Math.min(x0, p.x - p.sx / 2); x1 = Math.max(x1, p.x + p.sx / 2);
    y0 = Math.min(y0, p.yBase); y1 = Math.max(y1, p.yBase + p.sy);
    z0 = Math.min(z0, p.z - p.sz / 2); z1 = Math.max(z1, p.z + p.sz / 2);
  }
  _bounds = Object.freeze({ x0, y0, z0, x1, y1, z1 });
  return _bounds;
}

export function arcologyTopY() {
  return arcologyArtBounds().y1;
}

export function arcologyWorldBounds(mode, anchor, cx, cz) {
  const b = arcologyArtBounds();
  let px, py, pz, rot;
  if (mode === "arena") {
    px = ARC_ARENA.x; py = ARC_ARENA_GROUND_Y + ARC_PLINTH_H; pz = ARC_ARENA.z; rot = ARC_ARENA.rotY;
  } else {
    const a = anchor || { x: 0, y: 0, gy: 0 };
    px = a.x - cx; py = a.gy + ARC_PLINTH_H; pz = a.y - cz; rot = 0;
  }
  const cos = Math.cos(rot), sin = Math.sin(rot);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [lx, lz] of [[b.x0, b.z0], [b.x1, b.z0], [b.x0, b.z1], [b.x1, b.z1]]) {
    const wx = px + lx * cos + lz * sin;
    const wz = pz - lx * sin + lz * cos;
    x0 = Math.min(x0, wx); x1 = Math.max(x1, wx);
    z0 = Math.min(z0, wz); z1 = Math.max(z1, wz);
  }
  return { x0, x1, y0: py + b.y0, y1: py + b.y1, z0, z1 };
}

// Deterministic radius-major scan for a flat, structure-free 15x11 sandbox anchor.
// Low filler blocks/props are tolerated because the 3.0u plinth swallows them.
export function findArcologySite(opts) {
  const theme = String((opts && opts.theme) || "");
  const seed = Math.floor(Number(opts && opts.seed)) || 0;
  const arch = (opts && opts.arch) || resolveArchitecture(theme, null);
  const skin = sandboxSkin(theme);
  const strata = (skin && skin.groundY) || null;

  const gyAt = (x, y) => (strata ? groundYAt(seed, x, y, strata) : 0);
  const { hw, hh, margin } = ARC_FOOTPRINT;

  const structFree = (x, y) => {
    for (let dx = -hw; dx <= hw; dx++) {
      for (let dz = -hh; dz <= hh; dz++) {
        for (const p of DISTRICT_PRESETS) {
          if (cellAt(seed, x + dx, y + dz, null, p, arch, null).struct) return false;
        }
      }
    }
    return true;
  };
  const flatAt = (x, y) => {
    const gy = gyAt(x, y);
    if (!Number.isFinite(gy)) return false;
    for (const [dx, dz] of [[-hw, -hh], [hw, -hh], [-hw, hh], [hw, hh], [0, 0]]) {
      if (gyAt(x + dx, y + dz) !== gy) return false;
    }
    return true;
  };

  const isStreet = (x, y) => DISTRICT_PRESETS.some((p) => districtOf(seed, x, y, p) !== DIST.NONE);
  const isPlaza = (x, y) => DISTRICT_PRESETS.some((p) => districtOf(seed, x, y, p) === DIST.PLAZA);
  const hasStruct = (x, y) => specStructureAt(seed, x, y, arch) !== null;
  function footprintStreetFree(x, y) {
    for (let dx = -hw; dx <= hw; dx++)
      for (let dz = -hh; dz <= hh; dz++)
        if (isStreet(x + dx, y + dz) || isPlaza(x + dx, y + dz)) return false;
    return true;
  }
  function marginStructClear(x, y) {
    for (let dx = -hw - margin; dx <= hw + margin; dx++)
      for (let dz = -hh - margin; dz <= hh + margin; dz++)
        if (hasStruct(x + dx, y + dz)) return false;
    return true;
  }
  function avenueNear(x, y) {
    for (let dx = -hw - margin; dx <= hw + margin; dx++) {
      for (let dz = -hh - margin; dz <= hh + margin; dz++) {
        if (Math.abs(dx) <= hw && Math.abs(dz) <= hh) continue;
        if (DISTRICT_PRESETS.some((p) => districtOf(seed, x + dx, y + dz, p) === DIST.AVENUE)) return true;
      }
    }
    return false;
  }
  function solidPct(x, y) {
    let solid = 0, total = 0;
    for (let dx = -hw; dx <= hw; dx++)
      for (let dz = -hh; dz <= hh; dz++) {
        total++;
        if (cellAt(seed, x + dx, y + dz, null, "MAZE", arch, null).solid) solid++;
      }
    return total ? solid / total : 0;
  }

  const a0 = hash01(theme, seed);
  const { min: rMin, max: rMax } = ARC_RADIUS;

  function ringCell(R, t, offset) {
    const u = (((t + offset) % (8 * R)) + 8 * R) % (8 * R);
    if (u < 2 * R) return [-R + u, R];
    if (u < 4 * R) return [R, R - (u - 2 * R)];
    if (u < 6 * R) return [R - (u - 4 * R), -R];
    return [-R, -R + (u - 6 * R)];
  }

  let evaluated = 0;
  function scan() {
    for (let R = rMin; R <= rMax; R++) {
      const offset = Math.floor(a0 * 8 * R);
      for (let t = 0; t < 8 * R; t++) {
        if (evaluated >= ARC_SCAN_MAX_EVALUATIONS) return null;
        evaluated++;
        const cell = ringCell(R, t, offset);
        const x = cell[0], y = cell[1];
        if (!flatAt(x, y) || !structFree(x, y)) continue;
        return {
          x, y, gy: gyAt(x, y), ok: true, reason: "placed",
          adjacentAvenue: avenueNear(x, y),
          streetFree: footprintStreetFree(x, y),
          structMarginClear: marginStructClear(x, y),
          solidPct: solidPct(x, y),
          evaluated,
        };
      }
    }
    return null;
  }

  const res = scan();
  if (res) return res;

  // Fallback: relax structure gate to flat-only so the landmark still places.
  for (let R = rMin; R <= rMax; R++) {
    const offset = Math.floor(a0 * 8 * R);
    for (let t = 0; t < 8 * R; t++) {
      const cell = ringCell(R, t, offset);
      const x = cell[0], y = cell[1];
      if (!flatAt(x, y)) continue;
      return {
        x, y, gy: gyAt(x, y), ok: false, reason: "fallback",
        adjacentAvenue: avenueNear(x, y),
        streetFree: footprintStreetFree(x, y),
        structMarginClear: marginStructClear(x, y),
        solidPct: solidPct(x, y),
        evaluated,
      };
    }
  }
  return {
    x: rMin, y: 0, gy: gyAt(rMin, 0), ok: false, reason: "fallback",
    adjacentAvenue: false, streetFree: false, structMarginClear: false,
    solidPct: 0, evaluated,
  };
}

export function isCyberArcologyArch(arch) {
  return Boolean(arch && arch.id === "CYBER");
}