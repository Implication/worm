// CYBER arcology massing contract + sandbox placement (worm#264 / epic-P leaf 1).
//
// "Prove monumental arcology massing at normal gameplay zoom." A MASSING
// STUDY — one dominant stepped central spire, offset lower wings and side
// towers, strong structural voids (a base gate void + a sky-lobby void),
// completed versus skeletal construction sections and two tower-crane
// silhouettes — authored as simple-material blockout geometry so the
// SILHOUETTE reads before any detail. The owner's reference (tall asymmetric
// neon cluster: dark navy faceted panels, long magenta/cyan inset bands, lit
// occupied bays, narrow neon seams, projecting ledges, reflective
// plinth) is translated into this 3D blockout language — not a texture, not a
// pasted image. Owner palette directive (2026-12-13, PR #269): the steady-state
// lights are CYAN + MAGENTA — the general theme of the whole space; amber is
// reserved for a transient "powering on" flourish (a post-approval motion
// leaf), never the steady palette. Flying vehicles are inspiration only; no
// new subsystem.
//
// This module is PURE (no THREE, no DOM): it owns
//   1. ARC_PARTS / ARC_MATS / ARC_BAY_FACES — the geometry contract the rig
//      builds from (base-Y convention: yBase is the part's BOTTOM face, the
//      rig places each instance at yBase + sy/2; art y=0 is the plinth TOP).
//   2. arcologyArtBounds() / arcologyTopY() — DERIVED bounds (never
//      hand-typed), so a geometry tweak can never drift the contract.
//   3. arcologyWorldBounds() — the placement transform (Arena fixed backdrop
//      vs Sandbox world anchor) as a pure function, shared by the rig and the
//      renderer's cutaway policy (one source of truth for the AABB).
//   4. findArcologySite() — the deterministic anchor scan: ONE reproducible
//      world anchor per (theme, seed), radius-major lattice, bounded.
//   5. isCyberArcologyArch() — the theme/style-override gate.
//
// Placement physics (measured, not guessed — see the PR evidence): the CYBER
// sandbox world carries ~11-13% structure coverage uniformly (slot-lattice
// towers + authored downtown placements), so a monumental footprint can NEVER
// sit on fully-open ground. The hard gate therefore only requires that no
// RENDERED STRUCTURE stands inside the plinth footprint (structures are
// 2.6-14 units tall and would visibly pierce the massing). Low terrain is
// TOLERATED and swallowed: filler blocks render <= 2.25 units and street
// props <= 2.8 units (renderer.js block/prop heights), fully inside the
// 3.0-unit opaque plinth. Both district presets are checked so the anchor
// never depends on the obstacles dial.
//
// Scenery contract: the anchor is a RENDERER-ONLY choice. Nothing here reads
// or feeds gameplay — no collision, sensor, path, scoring, hazard, terrain or
// progress input. The world owns progress; this only says WHERE the scenery
// sits, and it never follows the camera or the worm.
import { sandboxSkin } from "./data.js";
import { resolveArchitecture, structureAt as specStructureAt } from "./architecture.js";
import { DIST, cellAt, districtOf, groundYAt } from "./sandbox.js";

// ---- Contract constants ----------------------------------------------------
/** Plinth height. Art y=0 is the plinth TOP; the plinth spans [-3, 0].
 *  3.0 > max filler block (2.25) and max street prop (2.8) — the opaque
 *  plinth swallows all low terrain inside its footprint (measured in
 *  renderer.js: blocks (0.9 + v*0.45), glow pylons (1.5 + hh*1.3)). */
export const ARC_PLINTH_H = 3.0;

/** Presentation stages (the rig toggles the stage-1 group; both read as an
 *  active construction site — the crown top stays skeletal in BOTH poses). */
export const ARC_STAGES = Object.freeze(["early", "near-complete"]);

/**
 * Material contract — the rig owns the actual THREE materials, keyed by these
 * names. `basic: true` builds an unlit MeshBasicMaterial (instance-coloured
 * bays); everything else is MeshStandardMaterial. Emissive accents stay lit
 * through the cutaway fade; the structural mats (podium, navy tones, darker,
 * steel tones) fade.
 */
export const ARC_MATS = Object.freeze({
  podium: Object.freeze({ color: "#10182e", rough: 0.32, metal: 0.6, emissive: "#000000", ei: 0 }),
  navy: Object.freeze({ color: "#151d36", rough: 0.85, metal: 0.02, emissive: "#000000", ei: 0 }),
  navy2: Object.freeze({ color: "#1a2340", rough: 0.8, metal: 0.03, emissive: "#000000", ei: 0 }),
  darker: Object.freeze({ color: "#0a1024", rough: 0.9, metal: 0.02, emissive: "#000000", ei: 0 }),
  steel: Object.freeze({ color: "#232c4e", rough: 0.55, metal: 0.45, emissive: "#000000", ei: 0 }),
  steel2: Object.freeze({ color: "#2a3352", rough: 0.5, metal: 0.5, emissive: "#000000", ei: 0 }),
  cyan: Object.freeze({ color: "#22d3ee", rough: 0.4, metal: 0.1, emissive: "#22d3ee", ei: 0.85 }),
  pk: Object.freeze({ color: "#ec4899", rough: 0.4, metal: 0.1, emissive: "#ec4899", ei: 1.1 }),
  // Steady-state accent palette is cyan + magenta (owner directive 2026-12-13);
  // the 1.3/1.7 emissive hierarchy keeps seams and site lights punchier than
  // the vertical bands. Amber is NOT part of the steady palette — it is
  // reserved for a transient "powering on" flourish (post-approval motion leaf).
  cyan2: Object.freeze({ color: "#67e8f9", rough: 0.4, metal: 0.1, emissive: "#67e8f9", ei: 1.3 }),
  pk2: Object.freeze({ color: "#f472b6", rough: 0.4, metal: 0.1, emissive: "#f472b6", ei: 1.7 }),
  beacon: Object.freeze({ color: "#67e8f9", rough: 0.3, metal: 0.1, emissive: "#67e8f9", ei: 2.2 }),
});

/**
 * One authored massing part (the ARC_PARTS contract). `rz` is an optional
 * Euler-z rotation (radians) used by the braced skeletal members.
 * @typedef {object} ArcPart
 * @property {string} id unique part id
 * @property {string} mat key into ARC_MATS
 * @property {number} stage 0 = present in both poses, 1 = near-complete addition
 * @property {number} x art-local plan position
 * @property {number} z art-local plan position
 * @property {number} yBase the part's BOTTOM face (centre = yBase + sy/2)
 * @property {number} sx full extent along x
 * @property {number} sy full extent along y
 * @property {number} sz full extent along z
 * @property {number} [rz] optional Euler-z rotation (radians)
 */

/** @param {ArcPart} p */
const freezePart = (p) => Object.freeze(p);

/**
 * The massing geometry contract — 72 authored blockout parts.
 * Conventions: `x`/`z` are art-local plan positions, `yBase` is the part's
 * BOTTOM face (centre = yBase + sy/2), `sx/sy/sz` are FULL extents, optional
 * `rx/ry/rz` are Euler rotations (radians). `stage: 0` parts exist in BOTH
 * poses; `stage: 1` parts are the near-complete additions (cladding that the
 * early pose has not yet reached). `mat` names an ARC_MATS key.
 *
 * Massing read (normal gameplay zoom): a ~21.4-unit (art-local) stepped
 * spire — world top ≈ 23.9, ~1.7x the tallest ordinary CYBER roofline
 * (L3 megatower ~14) and 2-5x the ordinary tower band — sized to the
 * product camera's MEASURED visibility envelope, not an arbitrary height:
 * at el 41°/dist 23 the frame's top edge only reaches 18.5° below
 * horizontal, so the default pose reads the podium + base massing (the
 * product's skyline language crops every tall background mass, the
 * existing far rings included), while the Observe framing (elMin 0.45 /
 * wideDist 38) and the el-low + dist-far clamp corner (local y <= ~22.5)
 * frame the full stepped silhouette, both crane jibs and the skeletal
 * crown. Ground-level gate void, sky-lobby void, a completed west tower,
 * a skeletal east tower (clad only to the low band in the near-complete
 * pose, columns/plates/braces exposed above), offset lower wings, deck-
 * level work lights + entrance canopy (the staged difference legible at
 * the default zoom) and two tower cranes.
 */
export const ARC_PARTS = Object.freeze([
  // ---- Plinth (reflective podium; swallows low terrain inside footprint) ----
  Object.freeze({ id: "plinth-base", mat: "podium", stage: 0, x: 0, z: 0, yBase: -ARC_PLINTH_H, sx: 15, sy: 3.0, sz: 11 }),
  Object.freeze({ id: "plinth-seam-f", mat: "cyan2", stage: 0, x: 0, z: 5.35, yBase: -0.14, sx: 14.6, sy: 0.14, sz: 0.14 }),
  Object.freeze({ id: "plinth-seam-b", mat: "cyan2", stage: 0, x: 0, z: -5.35, yBase: -0.14, sx: 14.6, sy: 0.14, sz: 0.14 }),
  Object.freeze({ id: "plinth-seam-w", mat: "cyan2", stage: 0, x: -7.35, z: 0, yBase: -0.14, sx: 0.14, sy: 0.14, sz: 10.6 }),
  Object.freeze({ id: "plinth-seam-e", mat: "cyan2", stage: 0, x: 7.35, z: 0, yBase: -0.14, sx: 0.14, sy: 0.14, sz: 10.6 }),
  Object.freeze({ id: "plinth-step-f", mat: "navy2", stage: 0, x: 0, z: 4.6, yBase: 0, sx: 13.4, sy: 0.5, sz: 1.6 }),
  Object.freeze({ id: "plinth-step-w", mat: "navy2", stage: 0, x: -6.6, z: 0, yBase: 0, sx: 1.6, sy: 0.5, sz: 9.4 }),
  // ---- Central spire (dominant stepped shaft; gate void y[0,6] between legs) ----
  Object.freeze({ id: "spire-leg-w", mat: "navy", stage: 0, x: -3.65, z: -0.5, yBase: 0, sx: 2.2, sy: 6.66, sz: 6.5 }),
  Object.freeze({ id: "spire-leg-e", mat: "navy", stage: 0, x: 0.65, z: -0.5, yBase: 0, sx: 2.2, sy: 6.66, sz: 6.5 }),
  Object.freeze({ id: "spire-lintel", mat: "navy", stage: 0, x: -1.5, z: -0.5, yBase: 2.22, sx: 6.5, sy: 4.44, sz: 6.5 }),
  Object.freeze({ id: "spire-ledge1", mat: "navy2", stage: 0, x: -1.5, z: -0.5, yBase: 6.66, sx: 7.3, sy: 0.11, sz: 7.3 }),
  Object.freeze({ id: "spire-seam1", mat: "cyan2", stage: 0, x: -1.5, z: -0.5, yBase: 6.77, sx: 6.7, sy: 0.04, sz: 6.7 }),
  Object.freeze({ id: "spire-step2", mat: "navy", stage: 0, x: -1.5, z: -0.5, yBase: 6.77, sx: 5.6, sy: 4.81, sz: 5.6 }),
  Object.freeze({ id: "spire-band-pk", mat: "pk", stage: 0, x: -1.5, z: -3.36, yBase: 7.14, sx: 0.45, sy: 4.07, sz: 0.12 }),
  Object.freeze({ id: "spire-band-cy", mat: "cyan", stage: 0, x: 1.36, z: -0.5, yBase: 7.14, sx: 0.12, sy: 4.07, sz: 0.45 }),
  Object.freeze({ id: "spire-step3a", mat: "navy", stage: 0, x: -1.5, z: -0.5, yBase: 11.58, sx: 4.4, sy: 2.37, sz: 4.4 }),
  // Sky-lobby void: y[37.7, 39.3] open around the narrow core (a strong
  // setback read at zoom — the shaft visibly interrupts before resuming).
  Object.freeze({ id: "spire-lobby-core", mat: "steel", stage: 0, x: -1.5, z: -0.5, yBase: 13.95, sx: 1.8, sy: 0.59, sz: 1.8 }),
  Object.freeze({ id: "spire-step3b", mat: "navy", stage: 1, x: -1.5, z: -0.5, yBase: 14.54, sx: 4.4, sy: 1.04, sz: 4.4 }),
  Object.freeze({ id: "spire-ledge2", mat: "navy2", stage: 1, x: -1.5, z: -0.5, yBase: 15.58, sx: 5.2, sy: 0.1, sz: 5.2 }),
  Object.freeze({ id: "spire-band-cy2", mat: "cyan2", stage: 1, x: -1.5, z: -0.5, yBase: 14.73, sx: 4.6, sy: 0.13, sz: 4.6 }),
  Object.freeze({ id: "spire-step4", mat: "navy", stage: 0, x: -1.5, z: -0.5, yBase: 15.67, sx: 3.2, sy: 3.18, sz: 3.2 }),
  Object.freeze({ id: "spire-band-pk2", mat: "pk", stage: 0, x: -1.5, z: -2.16, yBase: 15.91, sx: 0.35, sy: 2.66, sz: 0.12 }),
  // Skeletal crown: four columns + plate + rebar stubs, NEVER fully clad
  // (the near-complete shell stops at y=54.6 — the top stays under
  // construction in both poses).
  Object.freeze({ id: "spire-crown-col-1", mat: "steel", stage: 0, x: -2.65, z: -1.65, yBase: 18.87, sx: 0.24, sy: 2.07, sz: 0.24 }),
  Object.freeze({ id: "spire-crown-col-2", mat: "steel", stage: 0, x: -0.35, z: -1.65, yBase: 18.87, sx: 0.24, sy: 2.07, sz: 0.24 }),
  Object.freeze({ id: "spire-crown-col-3", mat: "steel", stage: 0, x: -2.65, z: 0.65, yBase: 18.87, sx: 0.24, sy: 2.07, sz: 0.24 }),
  Object.freeze({ id: "spire-crown-col-4", mat: "steel", stage: 0, x: -0.35, z: 0.65, yBase: 18.87, sx: 0.24, sy: 2.07, sz: 0.24 }),
  Object.freeze({ id: "spire-crown-plate", mat: "steel2", stage: 0, x: -1.5, z: -0.5, yBase: 19.91, sx: 2.8, sy: 0.05, sz: 2.8 }),
  Object.freeze({ id: "spire-crown-shell", mat: "navy", stage: 1, x: -1.5, z: -0.5, yBase: 18.87, sx: 2.7, sy: 1.33, sz: 2.7 }),
  Object.freeze({ id: "spire-crown-stub-1", mat: "steel2", stage: 0, x: -2.3, z: -1.2, yBase: 20.94, sx: 0.12, sy: 0.19, sz: 0.12 }),
  Object.freeze({ id: "spire-crown-stub-2", mat: "steel2", stage: 0, x: -0.7, z: -1.2, yBase: 20.94, sx: 0.12, sy: 0.26, sz: 0.12 }),
  Object.freeze({ id: "spire-crown-stub-3", mat: "steel2", stage: 0, x: -2.3, z: 0.2, yBase: 20.94, sx: 0.12, sy: 0.2, sz: 0.12 }),
  Object.freeze({ id: "spire-crown-stub-4", mat: "steel2", stage: 0, x: -0.7, z: 0.2, yBase: 20.94, sx: 0.12, sy: 0.24, sz: 0.12 }),
  Object.freeze({ id: "spire-crown-stub-5", mat: "steel2", stage: 0, x: -1.5, z: -0.5, yBase: 20.94, sx: 0.12, sy: 0.28, sz: 0.12 }),
  Object.freeze({ id: "spire-beacon", mat: "beacon", stage: 0, x: -1.5, z: -0.5, yBase: 21.22, sx: 0.42, sy: 0.16, sz: 0.42 }),
  // ---- West tower (completed section: cap + ledge read "finished") --------
  Object.freeze({ id: "west-tower", mat: "navy2", stage: 0, x: -5, z: 2.6, yBase: 0, sx: 4, sy: 7.77, sz: 4 }),
  Object.freeze({ id: "west-ledge", mat: "steel2", stage: 0, x: -5, z: 2.6, yBase: 7.77, sx: 4.6, sy: 0.08, sz: 4.6 }),
  Object.freeze({ id: "west-cap", mat: "navy", stage: 0, x: -5, z: 2.6, yBase: 7.85, sx: 3.4, sy: 0.81, sz: 3.4 }),
  Object.freeze({ id: "west-band-cy", mat: "cyan", stage: 0, x: -5, z: 4.66, yBase: 0.19, sx: 0.45, sy: 7.4, sz: 0.12 }),
  Object.freeze({ id: "west-band-pk", mat: "pk", stage: 1, x: -7.06, z: 2.6, yBase: 0.19, sx: 0.12, sy: 7.4, sz: 0.45 }),
  Object.freeze({ id: "west-seam", mat: "pk2", stage: 0, x: -5, z: 2.6, yBase: 3.89, sx: 4.2, sy: 0.06, sz: 4.2 }),
  // ---- East tower (skeletal section: clad lo + mid, columns/plates/braces
  //      exposed above — the clearest "under construction" read) ------------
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
  // ---- Offset lower wings (bridge the shafts; strong setbacks) ------------
  Object.freeze({ id: "wing-a", mat: "navy2", stage: 0, x: 2.2, z: 2.8, yBase: 0, sx: 4.4, sy: 2.04, sz: 2.6 }),
  Object.freeze({ id: "wing-a-seam", mat: "cyan2", stage: 1, x: 2.2, z: 2.8, yBase: 2.04, sx: 4.6, sy: 0.05, sz: 2.8 }),
  Object.freeze({ id: "wing-b", mat: "navy2", stage: 0, x: -3.4, z: 0.9, yBase: 0, sx: 3.2, sy: 2.78, sz: 3 }),
  Object.freeze({ id: "wing-b-seam", mat: "cyan2", stage: 0, x: -3.4, z: 0.9, yBase: 2.78, sx: 3.4, sy: 0.05, sz: 3.2 }),
  // ---- Tower crane 1 (tall; mast beside the spire, jib over the crown) ----
  Object.freeze({ id: "crane1-mast", mat: "steel", stage: 0, x: -1.5, z: -4.6, yBase: 0, sx: 0.42, sy: 19.24, sz: 0.42 }),
  Object.freeze({ id: "crane1-jib", mat: "steel", stage: 0, x: -2.5, z: -4.6, yBase: 18.65, sx: 8, sy: 0.15, sz: 0.4 }),
  Object.freeze({ id: "crane1-counter-jib", mat: "steel", stage: 0, x: 0, z: -4.6, yBase: 18.58, sx: 3, sy: 0.13, sz: 0.36 }),
  Object.freeze({ id: "crane1-counterweight", mat: "darker", stage: 0, x: 1.1, z: -4.6, yBase: 18.46, sx: 0.95, sy: 0.3, sz: 0.7 }),
  Object.freeze({ id: "crane1-cab", mat: "steel2", stage: 0, x: -1.5, z: -4.6, yBase: 18.3, sx: 0.8, sy: 0.28, sz: 0.8 }),
  Object.freeze({ id: "crane1-cable", mat: "darker", stage: 0, x: -5.5, z: -4.6, yBase: 16.58, sx: 0.06, sy: 2.07, sz: 0.06 }),
  Object.freeze({ id: "crane1-hook", mat: "steel2", stage: 0, x: -5.5, z: -4.6, yBase: 16.49, sx: 0.26, sy: 0.08, sz: 0.26 }),
  // ---- Tower crane 2 (short; east side, hook just above the east tower) ---
  Object.freeze({ id: "crane2-mast", mat: "steel", stage: 0, x: 5.4, z: 1.6, yBase: 0, sx: 0.36, sy: 11.1, sz: 0.36 }),
  Object.freeze({ id: "crane2-jib", mat: "steel", stage: 0, x: 3.9, z: 1.6, yBase: 10.66, sx: 3.6, sy: 0.13, sz: 0.34 }),
  Object.freeze({ id: "crane2-counter-jib", mat: "steel", stage: 0, x: 6.5, z: 1.6, yBase: 10.6, sx: 1.4, sy: 0.11, sz: 0.3 }),
  Object.freeze({ id: "crane2-counterweight", mat: "darker", stage: 0, x: 6.9, z: 1.6, yBase: 10.47, sx: 0.85, sy: 0.26, sz: 0.6 }),
  Object.freeze({ id: "crane2-cab", mat: "steel2", stage: 0, x: 5.4, z: 1.6, yBase: 10.4, sx: 0.7, sy: 0.26, sz: 0.7 }),
  Object.freeze({ id: "crane2-cable", mat: "darker", stage: 0, x: 3.9, z: 1.6, yBase: 9.21, sx: 0.06, sy: 1.44, sz: 0.06 }),
  Object.freeze({ id: "crane2-hook", mat: "steel2", stage: 0, x: 3.9, z: 1.6, yBase: 9.13, sx: 0.22, sy: 0.07, sz: 0.22 }),

  // ---- Base-level construction activity (reads AT normal gameplay zoom) ----
  // The default pose's visibility ceiling at the massing's distance is only
  // ~2 local units (measured: el 41° / dist 23 → y ≤ camY - 0.335·d), so the
  // staged difference and the "active site" glow must live at plinth-deck
  // level to be legible there. Everything else stage-1 (upper setbacks, east
  // cladding, canopy posts' slab) reads at the Observe framing and the camera
  // extremes — see the PR evidence matrix.
  // Near-complete entrance canopy off wing-a's front face (the staged
  // difference visible at the default zoom; posts land on the plinth deck).
  Object.freeze({ id: "podium-canopy", mat: "steel2", stage: 1, x: 2.2, z: 4.7, yBase: 1.32, sx: 4.8, sy: 0.14, sz: 1.2 }),
  Object.freeze({ id: "podium-canopy-post-w", mat: "steel", stage: 1, x: 0.05, z: 5.1, yBase: 0, sx: 0.14, sy: 1.32, sz: 0.14 }),
  Object.freeze({ id: "podium-canopy-post-e", mat: "steel", stage: 1, x: 4.35, z: 5.1, yBase: 0, sx: 0.14, sy: 1.32, sz: 0.14 }),
  // Neon work lights on the plinth deck (cyan/magenta per the owner palette
  // directive) — construction-site glow present in BOTH poses at the default
  // zoom (both poses read as an active site).
  Object.freeze({ id: "worklight-w", mat: "pk2", stage: 0, x: -5.6, z: 4.7, yBase: 0, sx: 0.3, sy: 0.34, sz: 0.3 }),
  Object.freeze({ id: "worklight-c", mat: "cyan2", stage: 0, x: 0.4, z: 4.7, yBase: 0, sx: 0.3, sy: 0.3, sz: 0.3 }),
  Object.freeze({ id: "worklight-e", mat: "pk2", stage: 0, x: 6.0, z: 4.7, yBase: 0, sx: 0.3, sy: 0.34, sz: 0.3 }),
].map(freezePart));

/**
 * Occupied-bay strips (lit windows; cyan/magenta per the owner palette
 * directive 2026-12-13 — amber is reserved for the transient power-on
 * flourish). Each face is a deterministic strip the rig samples into
 * instanced bays: `x`/`z` sit 0.06 proud of the mass face, `half` is the
 * strip's half-length along the face, `y0..y1` the vertical extent. Faces
 * avoid the neon band strips (the 0.9 column pitch keeps bays clear of the
 * 0.45-wide bands by construction).
 */
export const ARC_BAY_FACES = Object.freeze([
  Object.freeze({ id: "bays-spire-front", x: -1.5, z: 2.81, y0: 0.37, y1: 6.29, face: "+z", half: 3.0 }),
  Object.freeze({ id: "bays-spire-back", x: -1.5, z: -3.81, y0: 2.78, y1: 6.29, face: "-z", half: 3.0 }),
  Object.freeze({ id: "bays-spire-step2", x: -1.5, z: 2.36, y0: 7.22, y1: 11.29, face: "+z", half: 2.5 }),
  Object.freeze({ id: "bays-west", x: -5, z: 4.66, y0: 0.37, y1: 7.4, face: "+z", half: 1.7 }),
  Object.freeze({ id: "bays-east", x: 4.6, z: -0.34, y0: 0.37, y1: 3.33, face: "+z", half: 1.7 }),
  Object.freeze({ id: "bays-wing-a", x: 2.2, z: 4.16, y0: 0.37, y1: 1.78, face: "+z", half: 1.9 }),
  Object.freeze({ id: "bays-wing-b", x: -3.4, z: 2.46, y0: 0.37, y1: 2.52, face: "+z", half: 1.3 }),
]);
/** Hard cap on instanced bays (safety net; the authored faces land ~150). */
export const ARC_BAY_MAX = 240;

/**
 * Ground footprint for the placement scan, in CELL half-extents around the
 * anchor: dx in [-7, 7], dz in [-5, 5] (15x11 cells) covers the whole mass
 * (art x extent [-7.5, 7.5], z [-5.5, 5.5]); `margin` is the soft-quality
 * ring (avenue framing / structure-margin metrics), never a hard gate.
 */
export const ARC_FOOTPRINT = Object.freeze({ hw: 7, hh: 5, margin: 2 });

/**
 * Arena placement — the FIXED backdrop transform (never follows the camera).
 * Seats on the horizon plane (y=-0.52) at (3, -24): inside the default
 * camera's visible band (az 38°/el 41°/dist 23 → the frame's top edge only
 * reaches 18.5° below horizontal, so the podium/base massing reads and the
 * stepped crown crops out of frame — the monumentality cue at this pose,
 * shared with every tall background mass in the product's skyline), ~26°
 * off the view axis as a side-skyline monument, clear of both monorail
 * tracks. The full silhouette (stepped spire, crane jibs, skeletal crown)
 * is proven at the camera extremes — el-low + dist-far frames it whole
 * (see the PR evidence matrix). rotY 0 keeps the banded (+z) faces turned
 * toward the camera (within ~12° of the default view direction) AND keeps
 * the footprint AABB narrow enough to clear trackA by ~0.65u — rotation
 * widens the AABB and would let the corner reach the guideway. The
 * massing's own asymmetry (offset towers, stepped spire) supplies the
 * compositional dynamism. Sandbox ignores this (world anchor instead).
 */
export const ARC_ARENA = Object.freeze({ x: 3, z: -24, rotY: 0 });
/** Horizon-plane level the arena plinth seats on (renderer.js horizon y). */
export const ARC_ARENA_GROUND_Y = -0.52;

/** Radius band for the anchor scan (Chebyshev distance from the world origin).
 *  Min 28 keeps the massing out of the authored downtown core (|x|,|y| <= 22
 *  placements + margin); max 56 mirrors the landmark-site band ceiling with a
 *  few rings of slack — the rendered-structure gate (street-yielding towers
 *  excluded, exactly what the renderer draws) measured its first clear 15x11
 *  window at R=53 on the densest test seed. */
export const ARC_RADIUS = Object.freeze({ min: 28, max: 56 });
/** Bounded evaluation budget for the hard pass (full band = 9744 cells). */
export const ARC_SCAN_MAX_EVALUATIONS = 10200;
/** Massing bounding height for the cutaway AABB (derived top 21.38, rounded up). */
export const ARC_HEIGHT = 22;

/** District presets checked so the anchor never depends on the obstacles dial. */
const DISTRICT_PRESETS = Object.freeze(["MAZE", "CLEAR"]);

/** Deterministic FNV-1a + splitmix-style mix -> [0,1). Never a system RNG. */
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

// ---- Derived bounds (memoised; never hand-typed) ---------------------------
let _bounds = null;
/**
 * The art-local AABB of the whole massing (plinth base to beacon top),
 * DERIVED from ARC_PARTS — a geometry tweak can never drift it. Rotated
 * braces are approximated by their axis-aligned extents (they stay inside
 * their parent tower's box by construction).
 * @returns {{x0:number,y0:number,z0:number,x1:number,y1:number,z1:number}}
 */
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

/** The massing's top (beacon tip), derived — monumental-scale assertions read
 *  this, never a typed constant. */
export function arcologyTopY() {
  return arcologyArtBounds().y1;
}

/**
 * The world-space AABB of the massing under a placement — the ONE transform
 * both the rig (positioning/debug census) and the renderer (cutaway policy)
 * use, so they can never disagree. Arena: fixed ARC_ARENA placement on the
 * horizon plane. Sandbox: the world anchor, centred on the cell grid.
 * @param {"arena"|"sandbox"} mode
 * @param {{x:number,y:number,gy:number}|null} anchor sandbox anchor cell
 * @param {number} cx grid->world centre offset (renderer cx)
 * @param {number} cz grid->world centre offset (renderer cz)
 */
export function arcologyWorldBounds(mode, anchor, cx, cz) {
  const b = arcologyArtBounds();
  let px, py, pz, rot;
  if (mode === "arena") {
    px = ARC_ARENA.x; py = ARC_ARENA_GROUND_Y + ARC_PLINTH_H; pz = ARC_ARENA.z; rot = ARC_ARENA.rotY;
  } else {
    const a = anchor || { x: 0, y: 0, gy: 0 };
    px = a.x - cx; py = a.gy + ARC_PLINTH_H; pz = a.y - cz; rot = 0;
  }
  // three.js rotation.y = rot maps local (x, z) -> (x cos + z sin, -x sin + z cos)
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

/**
 * @typedef {object} ArcologySite
 * @property {number} x world cell column of the anchor
 * @property {number} y world cell row of the anchor
 * @property {number} gy ground height at the anchor
 * @property {boolean} ok true when a hard-clear candidate was found
 * @property {string} reason "placed" | "fallback"
 * @property {boolean} adjacentAvenue an avenue rings the footprint (framing)
 * @property {boolean} streetFree no street/plaza cell inside the footprint
 * @property {boolean} structMarginClear no structure in the margin ring
 * @property {number} solidPct fraction of footprint cells solid (MAZE preset)
 *   — soft honesty metric: the plinth swallows these (<= 2.25 tall)
 * @property {number} evaluated hard-pass candidates evaluated (bounded)
 */

/**
 * Find the ONE reproducible world-space anchor for the CYBER arcology.
 *
 * Deterministic per (theme, seed): a radius-major lattice (nearest ring
 * first) over a hashed start angle, so the same seed always yields the same
 * anchor. Single pass — the nearest hard-clear candidate wins (the avenue
 * "framed" preference of the landmark-site scan is a soft metric here, not a
 * second pass, keeping the bounded cost small for a 15x11 footprint).
 *
 * HARD rejection (any of these disqualifies a candidate):
 *   - the ground is not flat across the footprint (a floating base), or
 *   - any footprint cell carries a RENDERED STRUCTURE under EITHER district
 *     preset (a 2.6-14-unit tower would visibly pierce the massing). Low
 *     filler blocks (<= 2.25) and street props (<= 2.8) are TOLERATED — the
 *     3.0-unit opaque plinth swallows them completely (measured, see header).
 *
 * Soft metrics (measured + reported, never gating): avenue-ringed framing,
 * street/plaza freedom, structure-margin clearance, solid-cell percentage.
 * A degenerate band falls back to a deterministic flat cell with ok=false.
 * Bounded (ARC_SCAN_MAX_EVALUATIONS) and one-shot (the caller caches it per
 * generation).
 *
 * @param {{theme:string, seed:number, arch?:object|null}} opts
 * @returns {ArcologySite}
 */
export function findArcologySite(opts) {
  const theme = String((opts && opts.theme) || "");
  const seed = Math.floor(Number(opts && opts.seed)) || 0;
  const arch = (opts && opts.arch) || resolveArchitecture(theme, null);
  const skin = sandboxSkin(theme);
  const strata = (skin && skin.groundY) || null;

  const gyAt = (x, y) => (strata ? groundYAt(seed, x, y, strata) : 0);
  const { hw, hh, margin } = ARC_FOOTPRINT;

  // Hard terrain gate: no rendered structure inside the footprint under either
  // preset. cellAt(null chron, null ledger) is the pure rendered query; a
  // non-null `struct` means a tower stands there (solid terrain).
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
  // Flatness across the footprint corners + centre (a floating base rejects).
  const flatAt = (x, y) => {
    const gy = gyAt(x, y);
    if (!Number.isFinite(gy)) return false;
    for (const [dx, dz] of [[-hw, -hh], [hw, -hh], [-hw, hh], [hw, hh], [0, 0]]) {
      if (gyAt(x + dx, y + dz) !== gy) return false;
    }
    return true;
  };

  // Soft quality metrics over the footprint + margin ring.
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

  // Chebyshev ring enumeration (same discipline as the landmark-site scan):
  // a candidate at Chebyshev radius R sits on the square perimeter
  // max(|x|,|y|) = R (8R cells); walking R outward guarantees a true
  // Chebyshev band. Each ring is walked from a hashed offset so different
  // seeds land on different cells; the order is deterministic per seed.
  function ringCell(R, t, offset) {
    const u = (((t + offset) % (8 * R)) + 8 * R) % (8 * R);
    if (u < 2 * R) return [-R + u, R];             // top edge
    if (u < 4 * R) return [R, R - (u - 2 * R)];    // right edge
    if (u < 6 * R) return [R - (u - 4 * R), -R];   // bottom edge
    return [-R, -R + (u - 6 * R)];                 // left edge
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

  // Degenerate band (budget exhausted or no hard-clear cell): a deterministic
  // flat fallback so the landmark still exists. Relax the structure gate to
  // flat-only — documented, reported via ok=false + reason="fallback".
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
  // Last resort (unreachable for CYBER's flat outskirts): a fixed band-edge cell.
  return {
    x: rMin, y: 0, gy: gyAt(rMin, 0), ok: false, reason: "fallback",
    adjacentAvenue: false, streetFree: false, structMarginClear: false,
    solidPct: 0, evaluated,
  };
}

/**
 * The theme/style-override gate for the arcology: the resolved architecture
 * must BE the CYBER spec (a string override to another spec swaps the id, so
 * this also rejects a nonmatching style). Pure predicate for the renderer +
 * tests.
 * @param {{ id?: string } | null | undefined} arch resolved architecture spec
 * @returns {boolean}
 */
export function isCyberArcologyArch(arch) {
  return Boolean(arch && arch.id === "CYBER");
}