// worm#186 (J2) — the timber works fitted into the great cedar's living
// forks: a winding stepped walk from the roots to the fork, a curved plank
// crossing out to the water bough, a cantilevered veranda and a small
// copper-roofed sanctuary seated in the shrine opening J1 (#183) framed.
//
// Scenery only, in both directions: no anchor-pool writes (the kit rigs keep
// their pools), no worm interaction, no player chores, no HUD, no camera, no
// audio, no server work. The whole assembly is batched BY MATERIAL into five
// instanced meshes (timber / stone / copper / fiber / glow) — the GARDEN
// theme's draw-call delta is +5 at the shipping pose, never one per plank.
//
// Poses (review ladder, injected via ctx.worksPose — nothing ships a pose
// selector; the product always renders the occupied shrine):
//   1 bare-fork        2 scaffold-stair        3 occupied-shrine (default)
//
// The cedar bearings are read from decor/garden-cedar.js (single source of
// truth — J1's frozen contract), never duplicated or re-measured. Pure
// module otherwise: no unseeded RNG, no DOM. Deterministic by construction.
//
// Run: node ui/test/garden-works.test.mjs

import { gardenCedar } from "./garden-cedar.js";

// Palette duplicated from decor/garden.js (same discipline as garden-cedar.js:
// the works module stays standalone-testable).
const CEDAR = "#7c4e2d";    // warm sun-side timber
const CEDAR_M = "#5f3b22";  // medium timber
const CEDAR_D = "#422a19";  // dark timber framing
const PLASTER = "#ddd5c0";  // traditional shikkui ivory plaster
const STONE = "#76827a";    // weathered garden granite
const STONE_D = "#4f5953";  // shaded stone
const STONE_L = "#939e96";  // lit river stone
const ROPE = "#c9b26a";     // straw shimenawa / binding rope
const ROPE_D = "#a08a4a";   // shaded rope wrap
const PAPER = "#f4f1e4";    // folded shide paper
const COPPER = "#a06a38";   // warm copper roof
const COPPER_D = "#6e4522"; // shaded copper / ridge
const COPPER_L = "#c08a52"; // sunlit copper
const GOLD = "#f5c542";     // finial & bell brass
const IRON = "#3a3f45";     // lantern-hook iron
const CHOCHIN = "#ff9d3c";  // warm hanging paper lantern
const SHOJI = "#ffd891";    // warm lit shoji panel

const G = -0.5; // arena ground top (garden.js)

// Material batches — the draw-call unit. Every box names one.
const MAT = Object.freeze({
  timber: "timber",
  stone: "stone",
  copper: "copper",
  fiber: "fiber",
  glow: "glow",
});

const BATCH_META = Object.freeze({
  timber: { roughness: 0.88, metalness: 0.0 },
  stone: { roughness: 0.95, metalness: 0.0 },
  copper: { roughness: 0.42, metalness: 0.55 },
  fiber: { roughness: 0.9, metalness: 0.0 },
  glow: { roughness: 0.85, metalness: 0.0, basic: true },
});

/** One voxel box: center x/z, bottom y. `from` gates the box by pose (default 2). */
const B = (x, yBase, z, sx, sy, sz, m, c, from = 2) =>
  Object.freeze({ x, yBase, z, sx, sy, sz, m, c, from });

// ---------------------------------------------------------------------------
// The frozen art contract — one entry per INSTALLATION. Each carries a stable
// id, its predecessor in the build order, the cedar socket it hangs from and
// full world dimensions (derived, asserted by the test suite). `fromPose`
// gates the installation; boxes gate themselves with `from` (pose >= from).
//
// World anchors (from garden-cedar.js, pose-invariant):
//   root-bank      (6.60, 0.05, 15.30)  north collar face at the waterline
//   fork-crotch    (6.40, 3.95, 15.30)  apex of the fork's open V
//   bough-saddle   (5.75, 3.36, 13.78)  top of the water bough (w3/w4 span)
//   crown-saddle   (7.36, 5.54, 15.10)  top of the leader (c2/c3 span)
//   shrine-seat    (5.45, 4.25, 14.80)  floor plane of the shrine opening
//
// Structural rules the suite enforces (geometry linter):
//   - no works box ever overlaps a cedar box (contact allowed, piercing banned);
//   - every box is supported: connected by overlap/face-contact chains to the
//     ground plane or to cedar wood;
//   - walkable tops keep >= 1.5 headroom; stair rise/run stay garden-scale;
//   - the copper roof stays clear of every needle spray.
// ---------------------------------------------------------------------------
const WORKS = Object.freeze([
  // -- 1. stone threshold: the keeper's first step at the root collar -------
  {
    id: "stone-threshold",
    kind: "stone",
    socket: "root-bank",
    predecessor: null,
    note: "dressed granite threshold slab + waterline bearing stones at the north root toe — the waterline approach",
    fromPose: 2,
    boxes: [
      B(6.55, 0.06, 15.00, 1.30, 0.14, 0.44, MAT.stone, STONE),      // slab resting on the north moss (top 0.20)
      B(6.15, G, 14.50, 0.34, 0.52, 0.34, MAT.stone, STONE_D),       // west waterline stone (bank)
      B(6.95, G, 14.50, 0.34, 0.52, 0.34, MAT.stone, STONE_D),       // east waterline stone (bank)
    ],
  },
  // -- 2. rope-bound timber cradles around the bark (trunk + fork) ----------
  {
    id: "cradle-trunk",
    kind: "timber",
    socket: "root-bank",
    predecessor: "stone-threshold",
    note: "rope-bound cradle posts + banding hugging the trunk's north/west bark — carries the walk's first flight; never pierces the bark",
    fromPose: 2,
    boxes: [
      // north-face cradle beside the threshold (posts stand on the slab)
      B(6.02, 0.20, 15.10, 0.16, 1.45, 0.16, MAT.timber, CEDAR_D),   // west post (clear of seg1's north face)
      B(7.08, 0.20, 15.10, 0.16, 1.45, 0.16, MAT.timber, CEDAR_D),   // east post
      B(6.55, 1.65, 14.96, 1.22, 0.12, 0.16, MAT.timber, CEDAR_M),   // cap beam over the posts (north of the warm plank on seg2's east face)
      B(6.02, 1.30, 15.10, 0.22, 0.12, 0.22, MAT.fiber, ROPE),       // rope collar on the west post
      B(7.08, 1.30, 15.10, 0.22, 0.12, 0.22, MAT.fiber, ROPE),       // rope collar on the east post
      // rope bands touching the collar's north face (root-bank bearing)
      B(6.55, 0.06, 15.27, 0.90, 0.16, 0.06, MAT.fiber, ROPE),       // band on collar north face
      B(7.12, -0.04, 15.27, 0.20, 0.14, 0.06, MAT.fiber, ROPE_D),    // lower band east of the north toe
    ],
  },
  // -- 3. winding stepped walk: flight 1 (threshold -> mid landing) ---------
  {
    id: "stair-flight-1",
    kind: "timber",
    socket: "root-bank",
    predecessor: "cradle-trunk",
    note: "first flight: six solid treads winding north-west from the threshold up to the mid landing, on stone footings and one water pier",
    fromPose: 2,
    boxes: [
      // solid step blocks: each bottom meets the previous tread's top face
      B(6.24, 0.10, 14.62, 0.86, 0.42, 0.36, MAT.timber, CEDAR),     // s0 (top 0.52)
      B(5.96, 0.40, 14.38, 0.86, 0.42, 0.36, MAT.timber, CEDAR_M),   // s1 (top 0.82)
      B(5.68, 0.70, 14.14, 0.86, 0.42, 0.36, MAT.timber, CEDAR),     // s2 (top 1.12)
      B(5.40, 1.00, 13.90, 0.86, 0.42, 0.36, MAT.timber, CEDAR_M),   // s3 (top 1.42)
      B(5.12, 1.30, 13.66, 0.86, 0.42, 0.36, MAT.timber, CEDAR),     // s4 (top 1.72)
      B(4.74, 1.60, 13.42, 0.86, 0.42, 0.36, MAT.timber, CEDAR_M),   // s5 (top 2.02)
      // footings where the flight lands on the bank / stands in the shallows
      B(6.10, G, 14.40, 0.50, 0.60, 0.50, MAT.timber, CEDAR_D),      // f0 footing (s0 bottom)
      B(5.68, G, 14.14, 0.24, 1.20, 0.24, MAT.timber, CEDAR_D),      // p2 water pier (s2 bottom)
      B(5.40, G, 13.90, 0.56, 1.50, 0.56, MAT.timber, CEDAR_D),      // f3 footing
      B(4.74, G, 13.42, 0.56, 2.10, 0.56, MAT.timber, CEDAR_D),      // f5 footing
    ],
  },
  // -- 4. mid landing (rest + first lantern pool) ----------------------------
  {
    id: "landing-mid",
    kind: "timber",
    socket: "bough-saddle",
    predecessor: "stair-flight-1",
    note: "square rest landing at the walk's bend with rope railing on the open sides",
    fromPose: 2,
    boxes: [
      B(4.32, 1.90, 13.06, 1.20, 0.12, 1.20, MAT.timber, CEDAR_M),   // deck (top 2.02)
      B(4.32, 2.02, 12.52, 1.20, 0.10, 0.10, MAT.timber, CEDAR_D),   // rail (water side)
      B(3.78, 2.02, 13.06, 0.10, 0.10, 1.20, MAT.timber, CEDAR_D),   // rail (west)
      B(4.86, 2.02, 13.06, 0.10, 0.10, 1.20, MAT.timber, CEDAR_D),   // rail (east)
    ],
  },
  // -- 5. winding stepped walk: flight 2 (mid landing -> fork landing) ------
  {
    id: "stair-flight-2",
    kind: "stair",
    socket: "bough-saddle",
    predecessor: "landing-mid",
    note: "second flight: nine solid treads climbing north from the mid landing around the trunk's west shoulder to the fork landing",
    fromPose: 2,
    boxes: [
      B(4.30, 2.02, 13.72, 0.80, 0.34, 0.34, MAT.timber, CEDAR),     // t0 (top 2.36)
      B(4.24, 2.32, 13.98, 0.80, 0.34, 0.34, MAT.timber, CEDAR_M),   // t1 (top 2.66)
      B(4.18, 2.62, 14.24, 0.80, 0.34, 0.34, MAT.timber, CEDAR_M),   // t2 (top 2.96)
      B(4.08, 2.92, 14.50, 0.80, 0.34, 0.34, MAT.timber, CEDAR_M),   // t3 (top 3.26)
      B(4.06, 3.22, 14.76, 0.80, 0.34, 0.34, MAT.timber, CEDAR_M),   // t4 (top 3.56)
      B(4.00, 3.52, 15.02, 0.80, 0.34, 0.34, MAT.timber, CEDAR_M),   // t5 (top 3.86)
      B(3.94, 3.86, 15.28, 0.80, 0.34, 0.34, MAT.timber, CEDAR_M),   // t6 (top 4.20)
      B(4.60, 4.20, 15.44, 0.80, 0.34, 0.34, MAT.timber, CEDAR_M),   // t7 (top 4.54)
      B(5.35, 4.24, 15.44, 0.80, 0.34, 0.34, MAT.timber, CEDAR_M),   // t8 (top 4.58)
    ],
  },
  // -- 6. fork landing: the walk arrives at the crotch ----------------------
  {
    id: "landing-fork",
    kind: "timber",
    socket: "fork-crotch",
    predecessor: "stair-flight-2",
    note: "landing cradled in the fork's open V above the fork spray — rope-bound arms clasp the fork wedge without piercing it",
    fromPose: 2,
    boxes: [
      B(6.10, 4.30, 15.05, 0.80, 0.12, 1.12, MAT.timber, CEDAR_M),   // deck (top 4.42) north of the spray
      B(6.10, 4.42, 14.55, 0.80, 0.10, 0.10, MAT.timber, CEDAR_D),   // rail (north)
      B(6.30, 4.42, 15.55, 0.40, 0.10, 0.10, MAT.timber, CEDAR_D),   // rail (south)
      B(6.53, 4.34, 15.28, 0.06, 0.08, 0.24, MAT.fiber, ROPE),       // rope lashing to the leader c1 face
    ],
  },
  // -- 7. cantilevered veranda: the shrine's engawa --------------------------
  {
    id: "veranda",
    kind: "timber",
    socket: "shrine-seat",
    predecessor: "landing-fork",
    note: "cantilevered veranda deck west of the shrine seat, knee-braced to the leader limb; open west rail with the upper lantern pair",
    fromPose: 2,
    boxes: [
      B(4.30, 4.25, 14.80, 1.40, 0.12, 1.70, MAT.timber, CEDAR),     // deck (top 4.37)
      B(4.30, 4.37, 14.00, 1.40, 0.10, 0.10, MAT.timber, CEDAR_D),   // rail (north)
      B(3.66, 4.37, 14.80, 0.10, 0.10, 1.70, MAT.timber, CEDAR_D),   // rail (west)
      B(3.66, 4.13, 14.80, 0.12, 0.24, 1.70, MAT.timber, CEDAR_D),   // west skirt beam
      // cantilever beams under the deck, ducking under the foliage shelf
      B(3.72, 3.66, 14.80, 0.12, 0.59, 1.50, MAT.timber, CEDAR_D),   // beam 1 (top 4.25)
      B(4.06, 3.66, 14.80, 0.12, 0.59, 1.50, MAT.timber, CEDAR_D),   // beam 2
      B(4.40, 3.66, 14.80, 0.12, 0.59, 1.50, MAT.timber, CEDAR_D),   // beam 3
      // knee brace east to the leader (shrine-seat bearing)
      B(5.78, 4.30, 15.20, 1.56, 0.10, 0.12, MAT.timber, CEDAR_D),   // brace arm (deck -> leader c1 face)
      B(6.50, 4.40, 15.20, 0.12, 0.32, 0.12, MAT.timber, CEDAR_D),   // brace head at the leader c1 face
      B(6.50, 4.72, 15.20, 0.12, 0.30, 0.12, MAT.fiber, ROPE),       // rope lashing up the leader
    ],
  },
  // -- 8. short curved plank crossing: upper deck -> water bough -------------
  {
    id: "plank-crossing",
    kind: "timber",
    socket: "bough-saddle",
    predecessor: "landing-fork",
    note: "five planks on a gentle curve from the fork landing's north edge, ducking under the foliage shelf, out to a rope-saddled joint on the water bough",
    fromPose: 2,
    boxes: [
      B(6.10, 4.30, 14.30, 0.66, 0.12, 0.40, MAT.timber, CEDAR),     // p0 (fork-landing-side joint)
      B(6.02, 4.30, 13.90, 0.66, 0.12, 0.40, MAT.timber, CEDAR_M),   // p1
      B(5.94, 4.30, 13.50, 0.66, 0.12, 0.40, MAT.timber, CEDAR),     // p2 (mid span, under the shelf)
      B(5.86, 4.30, 13.10, 0.66, 0.12, 0.40, MAT.timber, CEDAR_M),   // p3
      B(5.78, 4.30, 12.70, 0.66, 0.12, 0.40, MAT.timber, CEDAR),     // p4 (bough-side joint)
      // both ended joints: rope-wrapped posts tying plank ends down
      B(6.36, 4.42, 14.30, 0.12, 0.20, 0.12, MAT.timber, CEDAR_D),   // near joint post
      B(5.95, 4.42, 12.70, 0.12, 0.20, 0.12, MAT.timber, CEDAR_D),   // far joint post
      B(6.36, 4.62, 14.30, 0.16, 0.10, 0.16, MAT.fiber, ROPE),       // near joint rope wrap
      B(5.95, 4.62, 12.70, 0.16, 0.10, 0.16, MAT.fiber, ROPE),       // far joint rope wrap
      // saddle cradle strapped over the bough at the mid span (bough-saddle)
      B(5.817, 3.41, 14.01, 0.52, 0.10, 0.22, MAT.fiber, ROPE_D),    // saddle beam on w3's top face
    ],
  },
  // -- 9. paired lantern hooks + chochin pools along the keeper's path ------
  {
    id: "lantern-pools",
    kind: "timber",
    socket: "root-bank",
    predecessor: "stone-threshold",
    note: "three paired lantern hooks (threshold, mid landing, veranda) + one bough-end hook — warm pools that read the path from a wide; chochin light only in the occupied pose",
    fromPose: 2,
    boxes: [
      // pool 1: threshold pair (posts flank the first step)
      B(6.02, 0.10, 14.80, 0.10, 1.10, 0.10, MAT.timber, CEDAR_D),   // hook post west
      B(7.08, 0.10, 14.80, 0.10, 1.10, 0.10, MAT.timber, CEDAR_D),   // hook post east
      B(6.02, 1.20, 14.80, 0.16, 0.08, 0.16, MAT.copper, IRON),      // hook head west
      B(7.08, 1.20, 14.80, 0.16, 0.08, 0.16, MAT.copper, IRON),      // hook head east
      // pool 2: mid-landing pair
      B(3.80, 2.02, 12.54, 0.10, 0.90, 0.10, MAT.timber, CEDAR_D),   // hook post sw
      B(4.84, 2.02, 13.50, 0.10, 0.90, 0.10, MAT.timber, CEDAR_D),   // hook post ne
      B(3.80, 2.92, 12.54, 0.16, 0.08, 0.16, MAT.copper, IRON),      // hook head sw
      B(4.84, 2.92, 13.50, 0.16, 0.08, 0.16, MAT.copper, IRON),      // hook head ne
      // pool 3: veranda pair (flank the west rail)
      B(3.70, 4.37, 14.10, 0.10, 1.00, 0.10, MAT.timber, CEDAR_D),   // hook post south
      B(3.70, 4.37, 15.50, 0.10, 1.00, 0.10, MAT.timber, CEDAR_D),   // hook post north
      B(3.70, 5.37, 14.10, 0.16, 0.08, 0.16, MAT.copper, IRON),      // hook head south
      B(3.70, 5.37, 15.50, 0.16, 0.08, 0.16, MAT.copper, IRON),      // hook head north
      // pool 4: bough-end single hook (the crossing's far lantern)
      B(5.60, 4.42, 12.70, 0.10, 0.50, 0.10, MAT.timber, CEDAR_D),   // bough hook post
      B(5.60, 4.92, 12.70, 0.16, 0.08, 0.16, MAT.copper, IRON),      // bough hook head
    ],
  },
  // -- 10. chochin lanterns (glow; occupied pose only) -----------------------
  {
    id: "lantern-light",
    kind: "glow",
    socket: "root-bank",
    predecessor: "lantern-pools",
    note: "warm chochin bodies hanging from the hook pools — the repeated warm pools that read from a wide; pose 3 only",
    fromPose: 3,
    boxes: [
      B(6.02, 0.80, 14.80, 0.22, 0.34, 0.22, MAT.glow, CHOCHIN, 3),  // threshold west chochin
      B(7.08, 0.80, 14.80, 0.22, 0.34, 0.22, MAT.glow, CHOCHIN, 3),  // threshold east chochin
      B(3.80, 2.62, 12.54, 0.22, 0.34, 0.22, MAT.glow, CHOCHIN, 3),  // mid landing sw chochin
      B(4.84, 2.62, 13.50, 0.22, 0.34, 0.22, MAT.glow, CHOCHIN, 3),  // mid landing ne chochin
      B(3.70, 4.97, 14.10, 0.22, 0.34, 0.22, MAT.glow, CHOCHIN, 3),  // veranda south chochin
      B(3.70, 4.97, 15.50, 0.22, 0.34, 0.22, MAT.glow, CHOCHIN, 3),  // veranda north chochin
      B(5.60, 4.62, 12.70, 0.22, 0.34, 0.22, MAT.glow, CHOCHIN, 3),  // bough-end chochin
    ],
  },
  // -- 11. copper-roofed sanctuary in the shrine seat ------------------------
  {
    id: "sanctuary",
    kind: "copper",
    socket: "shrine-seat",
    predecessor: "veranda",
    note: "small copper-roofed hokora seated in the opening J1 framed: plaster cell with a warm shoji front, four posts on the veranda deck, two-tier copper roof with gold finial",
    fromPose: 3,
    boxes: [
      // posts stand on the veranda deck (top y 4.37), inside the seat envelope
      B(4.29, 4.37, 14.30, 0.14, 1.30, 0.14, MAT.timber, CEDAR_D),   // post sw
      B(4.29, 4.37, 15.30, 0.14, 1.30, 0.14, MAT.timber, CEDAR_D),   // post nw
      B(5.51, 4.37, 14.30, 0.14, 1.30, 0.14, MAT.timber, CEDAR_D),   // post se
      B(5.51, 4.37, 15.30, 0.14, 1.30, 0.14, MAT.timber, CEDAR_D),   // post ne
      // cell: plaster walls + warm shoji front panel facing the veranda
      B(5.52, 4.37, 14.80, 0.10, 1.30, 1.00, MAT.timber, PLASTER),   // east wall (shaded side)
      B(4.95, 4.37, 15.32, 1.14, 1.30, 0.10, MAT.timber, PLASTER),   // north wall
      B(4.95, 4.37, 14.28, 1.14, 0.16, 0.10, MAT.timber, CEDAR_D),   // low front sill
      B(4.96, 4.95, 14.28, 1.20, 0.66, 0.08, MAT.glow, SHOJI, 3),    // shoji panel (lit when occupied)
      // roof: two copper tiers + ridge + finial, clear of every needle spray
      B(4.96, 5.66, 14.80, 1.44, 0.08, 1.50, MAT.timber, CEDAR_D),   // roof deck under the eaves
      B(4.96, 5.74, 14.80, 1.60, 0.14, 1.56, MAT.copper, COPPER),    // lower eave tier
      B(4.96, 5.88, 14.80, 1.20, 0.12, 1.10, MAT.copper, COPPER_L),  // upper tier
      B(4.96, 6.00, 14.80, 0.90, 0.10, 0.30, MAT.copper, COPPER_D),  // ridge beam
      B(4.96, 6.10, 14.80, 0.18, 0.22, 0.18, MAT.copper, GOLD),      // finial
    ],
  },
  // -- 12. shimenawa + folded paper + tucked bell ----------------------------
  {
    id: "shimenawa",
    kind: "fiber",
    socket: "shrine-cell",
    predecessor: "sanctuary",
    note: "straw rope across the sanctuary's front posts with three folded shide and a tucked bronze bell under the eave",
    fromPose: 3,
    boxes: [
      B(4.30, 5.42, 14.80, 0.12, 0.12, 1.20, MAT.fiber, ROPE),       // rope span between the front posts
      B(4.30, 5.20, 14.45, 0.06, 0.22, 0.14, MAT.fiber, PAPER),      // shide 1 (folded paper)
      B(4.30, 5.20, 14.80, 0.06, 0.22, 0.14, MAT.fiber, PAPER),      // shide 2
      B(4.30, 5.20, 15.15, 0.06, 0.22, 0.14, MAT.fiber, PAPER),      // shide 3
      B(4.30, 5.10, 14.80, 0.14, 0.12, 0.14, MAT.copper, GOLD),      // tucked bell under the rope
      B(4.30, 5.22, 14.80, 0.05, 0.10, 0.05, MAT.fiber, ROPE_D),     // bell hanger
    ],
  },
]);

export const WORKS_ART = Object.freeze({
  ground: G,
  poses: Object.freeze({ 1: "bare-fork", 2: "scaffold-stair", 3: "occupied-shrine" }),
  defaultPose: 3,
  batches: Object.freeze({ timber: 200, stone: 24, copper: 16, fiber: 32, glow: 10 }),
  installations: WORKS,
});

/** Stable installation record: id, predecessor, socket, full dimensions. */
function instRecord(inst, pose) {
  const boxes = inst.boxes.filter((b) => b.from <= pose);
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (const b of boxes) {
    minX = Math.min(minX, b.x - b.sx / 2);
    maxX = Math.max(maxX, b.x + b.sx / 2);
    minY = Math.min(minY, b.yBase);
    maxY = Math.max(maxY, b.yBase + b.sy);
    minZ = Math.min(minZ, b.z - b.sz / 2);
    maxZ = Math.max(maxZ, b.z + b.sz / 2);
  }
  return Object.freeze({
    id: inst.id,
    kind: inst.kind,
    socket: inst.socket,
    predecessor: inst.predecessor,
    note: inst.note,
    fromPose: inst.fromPose,
    x: (minX + maxX) / 2,
    yBase: minY,
    z: (minZ + maxZ) / 2,
    sx: maxX - minX,
    sy: maxY - minY,
    sz: maxZ - minZ,
    boxes: boxes.length,
  });
}

function clampPose(v) {
  if (v == null || v === "") return WORKS_ART.defaultPose;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return WORKS_ART.defaultPose;
  return Math.min(3, Math.max(1, n));
}

/**
 * Build (or rebuild) the timber works into the renderer's decor context.
 * Reads only ctx.worksPose beyond the standard buildDecor primitives; the
 * product never passes it, so the shipping pose is always the occupied shrine.
 */
export function buildGardenWorks(ctx) {
  const { THREE, box, dummy, decorGroup, decorMats, tmpColor } = ctx;

  // Theme round-trip: release the previous batches' GPU buffers first.
  for (const m of gardenWorks.meshes) if (m.dispose) m.dispose();
  gardenWorks.meshes.length = 0;
  gardenWorks.installations.length = 0;

  const pose = clampPose(ctx.worksPose);
  gardenWorks.pose = pose;

  // Gather boxes per material batch (batch by material — never per plank).
  /** @type {Record<string, {x:number,yBase:number,z:number,sx:number,sy:number,sz:number,m:string,c:string,from:number}[]>} */
  const byMat = { timber: [], stone: [], copper: [], fiber: [], glow: [] };
  for (const inst of WORKS_ART.installations) {
    if (inst.fromPose > pose) continue;
    for (const b of inst.boxes) {
      if (b.from <= pose) byMat[b.m].push(b);
    }
    gardenWorks.installations.push(instRecord(inst, pose));
  }

  const makeBatch = (mat, name) => {
    const list = byMat[mat];
    if (list.length === 0) return null;
    const meta = BATCH_META[mat];
    const matOpts = meta.basic
      ? { color: 0xffffff, fog: false, toneMapped: false }
      : { color: 0xffffff, roughness: meta.roughness, metalness: meta.metalness };
    const material = meta.basic
      ? new THREE.MeshBasicMaterial(matOpts)
      : new THREE.MeshStandardMaterial(matOpts);
    decorMats.push(material);
    const mesh = new THREE.InstancedMesh(box, material, list.length);
    mesh.name = name;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      dummy.position.set(b.x, b.yBase + b.sy / 2, b.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(b.sx, b.sy, b.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, tmpColor.set(b.c));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    decorGroup.add(mesh);
    gardenWorks.meshes.push(mesh);
    return mesh;
  };

  makeBatch("timber", "works-timber");
  makeBatch("stone", "works-stone");
  makeBatch("copper", "works-copper");
  makeBatch("fiber", "works-fiber");
  makeBatch("glow", "works-glow");

  gardenWorks.built = true;
}

/** Live state — the seam J4 reads for the stage-name/socket map. */
export const gardenWorks = {
  built: false,
  /** @type {number} */
  pose: WORKS_ART.defaultPose,
  /** @type {{id:string,kind:string,socket:string,predecessor:string|null,x:number,yBase:number,z:number,sx:number,sy:number,sz:number,boxes:number,note:string}[]} */
  installations: [],
  /** @type {{dispose?:Function}[]} live instanced batches (disposed on rebuild) */
  meshes: [],
  art: WORKS_ART,
  /** Stage-name/socket map for J4 — recorded here, not a production debug UI. */
  stageSocketMap: Object.freeze({
    "bare-fork": Object.freeze([]),
    "scaffold-stair": Object.freeze(
      WORKS.filter((i) => i.fromPose <= 2).map((i) =>
        Object.freeze({ id: i.id, socket: i.socket, predecessor: i.predecessor })
      )
    ),
    "occupied-shrine": Object.freeze(
      WORKS.map((i) =>
        Object.freeze({ id: i.id, socket: i.socket, predecessor: i.predecessor })
      )
    ),
  }),
};

// Bear the cedar bearings through for convenience (pose-invariant seam).
export const worksBearings = gardenCedar.bearings;