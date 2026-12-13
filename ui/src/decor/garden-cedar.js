// worm#183 (J1) — the Great Cedar of the GARDEN arena's south bank.
//
// Unique scenery art, NOT a kit tree: it never registers into the shared
// garden anchor pools (those feed the per-frame kit rigs), and it draws
// ZERO per-box db() meshes — the whole tree is two instanced batches
// (bark + needles), so the draw-call delta on the GARDEN theme is +2.
//
// Composition (the issue's brief, in world terms):
//   - exposed roots clasp the bank at the pond's south waterline, toes
//     reaching over the water edge;
//   - fluted bark (alternating dark/medium strips, warm sun-side planks,
//     cool moss on the shaded north face) splits into an OFF-CENTER fork;
//   - a low wind-trained bough runs west over the open water;
//   - the leader limb curves north-east and carries separated flat sprays
//     of layered needles with deliberate sky holes — never a solid ball;
//   - an empty roof-sized opening between the foliage shelves frames the
//     future shrine seat (J2 / worm#186 builds into `gardenCedar`).
//
// Poses (review ladder, injected via ctx.cedarPose — nothing ships a pose
// selector; the product always renders the full crown):
//   1 old-trunk      2 extended-bough      3 full-crown (shipping default)
//
// Pure module: no imports, no Math.random, no DOM. Deterministic by
// construction — the frozen art contract below is the single source of
// truth; components/bearings are derived from it, never re-measured.
//
// Run: node ui/test/garden-cedar.test.mjs

// Palette duplicated from decor/garden.js (pure module — no cross-imports).
const CEDAR = "#7c4e2d";   // warm sun-side bark
const CEDAR_M = "#5f3b22"; // medium timber
const CEDAR_D = "#422a19"; // dark bark / framing
const MOSS = "#345b3b";    // cool shaded moss
const MOSS_L = "#46754e";  // sunlit moss
const PINE_D = "#234f2f";  // niwaki cedar dark
const PINE = "#2f6b3f";    // niwaki cedar mid
const PINE_L = "#438752";  // niwaki cedar highlight

const G = -0.5; // arena ground top (garden.js)

/** One voxel box: center x/z, bottom y. `from` gates the box by pose (default 1). */
const B = (x, yBase, z, sx, sy, sz, c, from = 1) =>
  Object.freeze({ x, yBase, z, sx, sy, sz, c, from });

const M = (id, kind, note, boxes) =>
  Object.freeze({
    id,
    kind,
    note,
    fromPose: Math.min(...boxes.map((b) => b.from)),
    boxes: Object.freeze(boxes),
  });

// ---------------------------------------------------------------------------
// The frozen art contract — every box in the tree, by member.
// Trunk base (6.6, 15.7) sits in the bank strip between the water edge
// (z 15.3) and the south wall (z 16.16); the fork splits off-center at
// x 6.40; the bough tip and the north shelf reach over the pond.
// ---------------------------------------------------------------------------
const CEDAR_MEMBERS = Object.freeze([
  // -- exposed roots clasping the bank ------------------------------------
  M("root-mass", "bark", "flared root collar with six bank-gripping toes and cool north moss", [
    B(6.60, -0.50, 15.70, 1.90, 0.42, 0.80, CEDAR_D), // flared collar on the ground
    B(6.60, -0.08, 15.68, 1.50, 0.30, 0.76, CEDAR),   // upper collar step
    B(6.55, -0.34, 15.15, 0.62, 0.30, 0.85, CEDAR_D), // north toe over the waterline
    B(7.35, -0.36, 15.35, 0.55, 0.28, 0.60, CEDAR),   // north-east toe
    B(5.85, -0.36, 15.30, 0.50, 0.28, 0.62, CEDAR_D), // north-west toe
    B(5.55, -0.40, 15.75, 0.60, 0.26, 0.50, CEDAR),   // west toe
    B(7.60, -0.40, 15.80, 0.55, 0.26, 0.48, CEDAR_D), // east toe
    B(6.65, -0.42, 15.95, 0.60, 0.24, 0.36, CEDAR),   // south toe (clears the wall)
    B(6.50, -0.10, 15.10, 0.90, 0.16, 0.50, MOSS),    // cool moss, north collar
    B(6.00, -0.30, 15.45, 0.50, 0.14, 0.40, MOSS_L),  // moss on the north-west toe
  ]),
  // -- fluted trunk: four tapering segments + grooves + warm/moss faces ---
  M("trunk", "bark", "tapering fluted trunk leaning north over the pond; warm south/east bark, cool mossed north face", [
    B(6.60, -0.50, 15.70, 1.50, 1.10, 0.80, CEDAR_D), // seg0
    B(6.55, 0.60, 15.60, 1.30, 1.10, 0.78, CEDAR_M),  // seg1
    B(6.48, 1.70, 15.50, 1.12, 1.00, 0.74, CEDAR_D),  // seg2
    B(6.40, 2.70, 15.38, 0.98, 0.80, 0.70, CEDAR_M),  // seg3 (fork lands here)
    B(6.30, -0.50, 16.04, 0.34, 1.10, 0.10, CEDAR_D), // groove seg0 south
    B(7.31, -0.50, 15.75, 0.10, 1.10, 0.30, CEDAR_D), // groove seg0 east
    B(5.89, -0.50, 15.55, 0.10, 1.10, 0.28, CEDAR_M), // groove seg0 west
    B(6.75, 0.60, 15.95, 0.30, 1.10, 0.10, CEDAR_M),  // groove seg1 south
    B(7.16, 0.60, 15.45, 0.10, 1.10, 0.28, CEDAR_D),  // groove seg1 east
    B(6.30, 0.60, 15.97, 0.50, 1.10, 0.08, CEDAR),    // warm plank seg1 south
    B(6.55, 0.60, 15.17, 0.34, 1.10, 0.10, CEDAR_D),  // groove seg1 north
    B(6.45, 0.70, 15.11, 0.60, 0.90, 0.08, MOSS),     // moss seg1 north (shaded)
    B(6.68, 1.70, 15.83, 0.28, 1.00, 0.10, CEDAR_D),  // groove seg2 south
    B(7.00, 1.70, 15.60, 0.10, 1.00, 0.26, CEDAR_M),  // groove seg2 east
    B(7.00, 1.70, 15.25, 0.08, 1.00, 0.36, CEDAR),    // warm plank seg2 east
    B(6.38, 1.80, 15.09, 0.55, 0.80, 0.08, MOSS),     // moss seg2 north
    B(6.40, 2.70, 14.99, 0.30, 0.80, 0.10, CEDAR_D),  // groove seg3 north
    B(6.30, 2.80, 14.93, 0.50, 0.60, 0.08, MOSS_L),   // moss seg3 north
    B(5.95, 2.70, 15.30, 0.10, 0.80, 0.24, CEDAR_M),  // groove seg3 west
  ]),
  // -- the off-center fork the trunk splits into ---------------------------
  M("fork", "bark", "off-center fork wedge: the trunk splits west into the bough and east into the leader", [
    B(6.40, 3.40, 15.35, 1.00, 0.50, 0.78, CEDAR_D), // fork wedge on seg3
    B(6.40, 3.55, 15.30, 0.70, 0.40, 0.66, CEDAR_M), // crotch filler (V apex y 3.95)
  ]),
  // -- load-bearing branch 1: the low wind-trained bough over the water ----
  M("limb-water", "bark", "wind-trained bough running west over open water; extends past the stub from pose 2", [
    B(6.400, 3.475, 15.350, 0.62, 0.55, 0.62, CEDAR_M),              // w0 base in the fork
    B(6.209, 3.290, 14.888, 0.58, 0.52, 0.58, CEDAR_D),              // w1
    B(6.018, 3.110, 14.425, 0.56, 0.50, 0.56, CEDAR_M),              // w2
    B(5.827, 2.950, 13.963, 0.54, 0.46, 0.54, CEDAR_D),              // w3
    B(5.636, 2.800, 13.500, 0.52, 0.44, 0.52, CEDAR),                // w4 stub tip (all poses)
    B(5.445, 2.680, 13.038, 0.48, 0.40, 0.48, CEDAR_M, 2),           // w5
    B(5.254, 2.570, 12.575, 0.48, 0.38, 0.48, CEDAR_D, 2),           // w6
    B(5.063, 2.480, 12.113, 0.46, 0.36, 0.48, CEDAR_M, 2),           // w7
    B(4.872, 2.420, 11.650, 0.46, 0.34, 0.46, CEDAR_D, 2),           // w8
    B(4.738, 2.400, 11.326, 0.40, 0.30, 0.40, CEDAR, 2),             // w9 tip over the pond
  ]),
  // -- load-bearing branch 2: the leader limb (curves north-east, then NNW) -
  M("limb-crown", "bark", "leader limb rising east of the seat, curving north over the pond; carries the shelf twig", [
    B(6.420, 3.530, 15.330, 0.60, 0.64, 0.60, CEDAR_M), // c0 base in the fork
    B(6.850, 4.080, 15.280, 0.58, 0.64, 0.58, CEDAR_D), // c1
    B(7.200, 4.630, 15.180, 0.56, 0.64, 0.56, CEDAR_M), // c2
    B(7.520, 5.180, 15.020, 0.52, 0.64, 0.52, CEDAR_D), // c3
    B(7.780, 5.730, 14.800, 0.50, 0.64, 0.50, CEDAR_M), // c4
    B(7.900, 6.280, 14.480, 0.48, 0.64, 0.48, CEDAR_D), // c5
    B(7.850, 6.830, 14.100, 0.46, 0.64, 0.46, CEDAR_M), // c6
    B(7.650, 7.380, 13.800, 0.44, 0.64, 0.44, CEDAR_D), // c7
    B(7.350, 7.940, 13.550, 0.42, 0.62, 0.42, CEDAR_M), // c8
    B(7.050, 8.500, 13.350, 0.40, 0.60, 0.40, CEDAR_D), // c9
    B(6.850, 9.010, 13.250, 0.36, 0.58, 0.36, CEDAR_M), // c10 tip
    B(7.350, 7.630, 13.600, 0.70, 0.18, 0.30, CEDAR_M), // shelf twig (rides c7)
  ]),
  // -- foliage: separated flat sprays of layered needles --------------------
  M("spray-fork", "needles", "small spray cushioning the fork itself", [
    B(6.45, 3.92, 15.15, 1.05, 0.26, 0.95, PINE_D),
    B(5.95, 3.88, 14.85, 0.60, 0.22, 0.55, PINE),
    B(6.90, 3.90, 15.45, 0.55, 0.22, 0.50, PINE),
  ]),
  M("spray-bough-stub", "needles", "spray on the bough stub tip — present from the old-trunk pose", [
    B(5.636, 3.24, 13.500, 0.90, 0.24, 0.80, PINE_D),
    B(5.30, 3.28, 13.20, 0.50, 0.20, 0.45, PINE),
  ]),
  M("spray-bough-mid", "needles", "layered spray mid-bough (extended pose)", [
    B(5.254, 2.95, 12.575, 1.35, 0.30, 1.10, PINE_D, 2),
    B(4.90, 3.00, 12.30, 0.70, 0.24, 0.60, PINE, 2),
    B(5.65, 3.02, 12.85, 0.65, 0.24, 0.55, PINE, 2),
    B(5.30, 3.25, 12.55, 0.85, 0.24, 0.70, PINE_L, 2),
    B(5.15, 2.86, 12.20, 0.60, 0.14, 0.50, PINE_D, 2), // dark underside droop
  ]),
  M("spray-bough-tip", "needles", "flat wind-combed spray at the bough tip over the water", [
    B(4.738, 2.70, 11.326, 1.55, 0.32, 1.25, PINE_D, 2),
    B(4.65, 2.90, 11.25, 0.95, 0.26, 0.80, PINE, 2),
    B(4.25, 2.78, 11.65, 0.60, 0.22, 0.50, PINE_L, 2),
    B(4.10, 2.62, 11.05, 0.55, 0.20, 0.45, PINE_D, 2), // wind-side droop lobe
    B(5.15, 2.82, 11.10, 0.60, 0.22, 0.50, PINE, 2),
  ]),
  M("spray-shrine-floor", "needles", "lower foliage shelf directly under the shrine opening (top stays below the seat floor)", [
    B(5.45, 3.90, 14.80, 1.90, 0.30, 1.60, PINE_D, 2),
    B(4.90, 3.86, 14.45, 0.70, 0.24, 0.60, PINE, 2),
    B(6.00, 3.88, 15.15, 0.65, 0.24, 0.55, PINE, 2), // wraps the leader base
    B(5.45, 4.08, 14.80, 1.10, 0.14, 0.90, PINE_L, 2),
  ]),
  M("spray-low-east", "needles", "spray wrapping the leader at the seat's height — frames the opening from the east", [
    B(7.30, 4.74, 15.20, 1.45, 0.32, 1.20, PINE_D, 2),
    B(7.95, 4.80, 15.50, 0.70, 0.26, 0.60, PINE, 2),
    B(6.85, 4.82, 14.85, 0.60, 0.26, 0.55, PINE, 2),
    B(7.35, 4.66, 15.35, 0.80, 0.14, 0.60, PINE_D, 2), // underside
  ]),
  M("spray-crown-mid", "needles", "mid crown spray wrapping the leader — layered dark underside, lit top", [
    B(7.80, 6.37, 14.75, 1.85, 0.36, 1.45, PINE_D, 3),
    B(8.35, 6.45, 15.10, 0.80, 0.28, 0.65, PINE, 3),
    B(7.55, 6.50, 14.55, 0.75, 0.28, 0.60, PINE, 3),
    B(7.80, 6.23, 14.75, 1.50, 0.14, 1.15, PINE_D, 3), // underside slab
    B(7.85, 6.73, 14.70, 1.00, 0.22, 0.80, PINE_L, 3),
    B(8.45, 6.50, 14.45, 0.60, 0.24, 0.50, PINE, 3),
  ]),
  M("spray-crown-north", "needles", "north shelf hanging from the bark twig, out over the water", [
    B(6.30, 7.62, 13.30, 1.80, 0.36, 1.40, PINE_D, 3),
    B(5.60, 7.56, 12.95, 0.85, 0.28, 0.70, PINE, 3),
    B(6.95, 7.58, 13.65, 0.70, 0.28, 0.60, PINE, 3),
    B(6.30, 7.50, 13.30, 1.45, 0.18, 1.10, PINE_D, 3), // underside slab
    B(6.15, 7.90, 13.25, 0.90, 0.24, 0.70, PINE_L, 3),
    B(5.35, 7.60, 13.55, 0.55, 0.22, 0.45, PINE, 3),
  ]),
  M("spray-top", "needles", "spire spray crowning the leader tip", [
    B(6.85, 9.55, 13.25, 1.05, 0.34, 0.85, PINE_D, 3),
    B(6.85, 9.89, 13.20, 0.50, 0.28, 0.42, PINE_L, 3),
    B(6.45, 9.62, 13.10, 0.55, 0.24, 0.45, PINE, 3),
  ]),
]);

export const CEDAR_ART = Object.freeze({
  base: Object.freeze({ x: 6.6, z: 15.7, ground: G }),
  poses: Object.freeze({ 1: "old-trunk", 2: "extended-bough", 3: "full-crown" }),
  defaultPose: 3,
  // The shrine opening: a roof-sized EMPTY volume between the foliage
  // shelves, framed east by the leader, below by the shrine-floor shelf,
  // under by the trunk/fork. J2 seats the shrine floor at y 4.25.
  seat: Object.freeze({ x: 5.45, y: 5.10, z: 14.80, sx: 1.9, sy: 1.7, sz: 1.7 }),
  // Crown bounding box used by the sky-hole occupancy census.
  crown: Object.freeze({ x0: 3.8, x1: 8.8, y0: 3.8, y1: 10.3, z0: 12.4, z1: 16.0 }),
  budgets: Object.freeze({ bark: 90, needles: 60 }),
  members: CEDAR_MEMBERS,
});

// ---------------------------------------------------------------------------
// Named bearings — the stable seam J2 (worm#186) builds into. World points
// on the wood (yRef "surface") plus a clearance envelope each. Pose- and
// rebuild-invariant: the tree's structure does not move between poses; only
// the bough extension and the crown sprays grow.
// ---------------------------------------------------------------------------
const CEDAR_BEARINGS = Object.freeze({
  "root-bank": Object.freeze({
    x: 6.6, y: 0.05, z: 15.30, yRef: "surface", member: "root-mass",
    clearance: Object.freeze({ x: 6.6, y: 0.60, z: 14.70, sx: 1.5, sy: 1.3, sz: 0.90 }),
    note: "north face of the root-collar step at the waterline — stair/landing bearing for the root approach",
  }),
  "fork-crotch": Object.freeze({
    x: 6.4, y: 3.95, z: 15.30, yRef: "surface", member: "fork",
    clearance: Object.freeze({ x: 6.10, y: 4.75, z: 15.05, sx: 0.80, sy: 0.95, sz: 1.10 }),
    note: "apex of the off-center fork's V — open cradle space above the crotch",
  }),
  "bough-saddle": Object.freeze({
    x: 5.75, y: 3.36, z: 13.78, yRef: "surface", member: "limb-water",
    clearance: Object.freeze({ x: 5.75, y: 4.00, z: 13.78, sx: 1.0, sy: 0.9, sz: 1.0 }),
    note: "top of the load-bearing bough at the saddle span (between w3 and w4) — present in every pose",
  }),
  "crown-saddle": Object.freeze({
    x: 7.36, y: 5.54, z: 15.10, yRef: "surface", member: "limb-crown",
    clearance: Object.freeze({ x: 7.36, y: 5.88, z: 15.10, sx: 0.9, sy: 0.62, sz: 0.9 }),
    note: "top of the leader limb between c2 and c3 — upper bearing east of the shrine opening",
  }),
  "shrine-seat": Object.freeze({
    x: 5.45, y: 4.25, z: 14.80, yRef: "surface", member: null,
    frames: Object.freeze(["limb-crown", "spray-shrine-floor", "trunk"]),
    clearance: Object.freeze({ x: 5.45, y: 5.10, z: 14.80, sx: 1.9, sy: 1.7, sz: 1.7 }),
    note: "center of the empty roof-sized shrine opening — floor plane y 4.25, J2 seats the shrine here",
  }),
});

/** Live state — the seam J2 reads. Mirrors cityWorks' shape in decor/cyber.js. */
export const gardenCedar = {
  built: false,
  /** @type {number} */
  pose: CEDAR_ART.defaultPose,
  /** @type {{id:string,kind:string,x:number,yBase:number,z:number,sx:number,sy:number,sz:number,yRef:string,fromPose:number,note:string}[]} */
  components: [],
  bearings: CEDAR_BEARINGS,
  /** @type {{dispose?:Function}[]} live instanced batches (disposed on rebuild) */
  meshes: [],
  art: CEDAR_ART,
};

function clampPose(v) {
  if (v == null || v === "") return CEDAR_ART.defaultPose;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return CEDAR_ART.defaultPose;
  return Math.min(3, Math.max(1, n));
}

function envelopeOf(member, pose) {
  const boxes = member.boxes.filter((b) => b.from <= pose);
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
  return {
    id: member.id,
    kind: member.kind,
    x: (minX + maxX) / 2,
    yBase: minY,
    z: (minZ + maxZ) / 2,
    sx: maxX - minX,
    sy: maxY - minY,
    sz: maxZ - minZ,
    yRef: "base",
    fromPose: member.fromPose,
    note: member.note,
  };
}

/**
 * Build (or rebuild) the great cedar into the renderer's decor context.
 * Reads only ctx.cedarPose beyond the standard buildDecor primitives;
 * the product never passes it, so the shipping pose is always the full crown.
 */
export function buildGreatCedar(ctx) {
  const { THREE, box, dummy, decorGroup, decorMats, tmpColor } = ctx;

  // Theme round-trip: release the previous batches' GPU buffers first.
  for (const m of gardenCedar.meshes) if (m.dispose) m.dispose();
  gardenCedar.meshes.length = 0;
  gardenCedar.components.length = 0;

  const pose = clampPose(ctx.cedarPose);
  gardenCedar.pose = pose;

  const bark = [];
  const needles = [];
  for (const member of CEDAR_MEMBERS) {
    if (member.fromPose > pose) continue;
    const target = member.kind === "bark" ? bark : needles;
    for (const b of member.boxes) {
      if (b.from <= pose) target.push(b);
    }
    gardenCedar.components.push(envelopeOf(member, pose));
  }

  const makeBatch = (list, name, roughness) => {
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness, metalness: 0 });
    decorMats.push(mat);
    const mesh = new THREE.InstancedMesh(box, mat, list.length);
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
    gardenCedar.meshes.push(mesh);
    return mesh;
  };

  makeBatch(bark, "cedar-bark", 0.94);
  makeBatch(needles, "cedar-needles", 0.9);

  gardenCedar.built = true;
}
