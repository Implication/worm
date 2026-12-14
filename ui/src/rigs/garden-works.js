// worm#188 (J4 under #170/#118): the GARDEN lantern-walk renderer rig.
//
// Thin renderer binding over the PURE sequence machine (garden-sequence.js):
// this module owns THREE only — instanced draws, the static-art handoff and
// the per-frame matrix writes. All story state (what is built, where the
// keeper is, which hooks are lit) comes from confirmed landmark poses via
// game.landmarkView.pose() — the rig never fabricates progress, never reads
// the worm, and writes nothing back. SCENERY ONLY.
//
// Architecture (mirrors rigs/cyber-works.js, worm#179):
//   - lazy buildArt(): resolves the frozen J2 build plan (GARDEN_BUILD_PLAN
//     → decor/garden-works.js WORKS_ART) into instanced batches; the plan's
//     box order IS the reveal order.
//   - Static handoff: while the sequence is active the J2 static batches
//     (gardenWorks.meshes) are hidden — the rig re-renders the SAME boxes in
//     staged state, so there is never a second stair. On retire the statics
//     restore (product `/` always shows the completed pose-3 diorama).
//   - Side-bough growth art (GROWTH_ART) is local to this theme: a tapered
//     shoot grafted onto the water-bough tip (cedar member spray-bough-tip,
//     w9), growing WEST over the koi pond and passing under the windward
//     droop lobe. No pierce of any frozen J1/J2 box (linter: test suite).
//   - The keeper route (KEEPER_ROUTE) walks REAL tops only: every waypoint
//     is a verified support surface of the frozen J2 art (linter-pinned);
//     hooks mark the transfer points of the dedication procession.

import { createGardenSequence, flattenGardenPlan } from "../garden-sequence.js";
import { gardenWorks, WORKS_ART } from "../decor/garden-works.js";

// Palette parity with decor/garden-works.js + decor/garden-cedar.js (J1/J2).
const CEDAR = "#7c4e2d";
const CEDAR_M = "#5f3b22";
const CEDAR_D = "#422a19";
const PINE_D = "#234f2f";
const PINE = "#2f6b3f";
const PINE_L = "#438752";
const CHOCHIN = "#ff9d3c";   // warm hanging paper lantern (J2 glow batch)
const SHOJI = "#ffd891";     // shrine panel glow
const KEEPER_ROBE = "#3f4a63";  // the keeper reads as one distinct figure
const FIGURE_HEAD = "#e8dcc0";
const CREW_BODY = "#5a4632";
const PLANK = "#7c4e2d";

// ---------------------------------------------------------------------------
// Side-bough growth art — the slow biological measure (J3 keeps it separate
// from the builders' work). Grafted onto the WEST face of the water-bough tip
// (cedar spray-bough-tip, w9: x 4.538..4.938, y 2.400..2.700, z 11.126..11.526)
// and growing west over the koi pond (water x -2.5..10.1, z 9.9..15.3),
// passing UNDER the windward droop lobe (spray-bough-tip box 3: x 3.825..4.375,
// y 2.620..2.820, z 10.825..11.275) and under the tip spray pad (box 0:
// y 2.700..3.020). Tapered sections; box order within a section is the
// growth order. Every box verified no-pierce against the frozen J1/J2 tables
// by ui/test/garden-works-rig.test.mjs.
// ---------------------------------------------------------------------------
const GB = (x, yBase, z, sx, sy, sz, c) => Object.freeze({ x, yBase, z, sx, sy, sz, c });

export const GROWTH_ART = Object.freeze({
  graft: Object.freeze({
    x: 4.538, y: 2.55, z: 11.326,
    member: "spray-bough-tip",
    note: "west face of the w9 tip segment — present from cedar pose 2",
  }),
  sections: Object.freeze([
    // Section 1 — the first tapered shoot, west from the graft collar.
    Object.freeze({
      name: "section-1",
      boxes: Object.freeze([
        GB(4.378, 2.40, 11.30, 0.32, 0.20, 0.32, CEDAR_D), // graft collar (touching w9)
        GB(4.058, 2.36, 11.24, 0.32, 0.18, 0.30, CEDAR_M),
        GB(3.758, 2.32, 11.18, 0.30, 0.18, 0.28, CEDAR),
        GB(3.478, 2.28, 11.12, 0.28, 0.16, 0.28, CEDAR_M),
        GB(3.218, 2.24, 11.06, 0.26, 0.16, 0.26, CEDAR),
        GB(2.978, 2.22, 11.00, 0.24, 0.14, 0.24, CEDAR_D),
      ]),
    }),
    // Section 2 — the second section continues the taper west over the water.
    Object.freeze({
      name: "section-2",
      boxes: Object.freeze([
        GB(2.758, 2.20, 10.96, 0.24, 0.14, 0.24, CEDAR_M),
        GB(2.558, 2.18, 10.92, 0.22, 0.12, 0.22, CEDAR),
        GB(2.378, 2.16, 10.88, 0.20, 0.12, 0.20, CEDAR_M),
        GB(2.218, 2.16, 10.86, 0.18, 0.10, 0.18, CEDAR),
        GB(2.078, 2.16, 10.84, 0.16, 0.10, 0.16, CEDAR_D),
        GB(1.958, 2.18, 10.82, 0.14, 0.10, 0.14, CEDAR_M),
        GB(1.858, 2.20, 10.80, 0.12, 0.08, 0.12, CEDAR),
      ]),
    }),
    // Spray — the flat needle fan opening at the new tip.
    Object.freeze({
      name: "spray",
      boxes: Object.freeze([
        GB(1.72, 2.24, 10.78, 0.55, 0.16, 0.45, PINE_D),
        GB(1.58, 2.30, 10.72, 0.35, 0.12, 0.30, PINE),
        GB(1.88, 2.32, 10.86, 0.30, 0.12, 0.26, PINE_L),
        GB(1.66, 2.14, 10.92, 0.28, 0.10, 0.24, PINE_D), // wind-side droop
        GB(1.50, 2.20, 10.84, 0.22, 0.10, 0.20, PINE),
        GB(1.78, 2.38, 10.74, 0.18, 0.08, 0.16, PINE_L), // top tuft
      ]),
    }),
  ]),
});

// ---------------------------------------------------------------------------
// The keeper route — ONE uninterrupted walk from the root up the completed
// steps. Every waypoint is a verified top surface of the frozen J2 art
// (linter: test suite): waterline stone y 0.02, threshold slab y 0.20,
// flight-1 treads, mid-landing deck y 2.02, flight-2 treads. Hook waypoints
// stand BESIDE their post (figure clearance), never inside it.
//
// The frozen J2 art seals the upper lantern cluster (fork landing, crossing,
// veranda deck, t7/t8) behind the veranda deck: the deck (y 4.25..4.37)
// overhangs flight-2's upper treads with 0.39/0.05 clearance at t5/t6 — no
// upright figure passes — and the knee braces block t3/t4 except through the
// 0.22-wide gaps. The deck top is pinned to J1's shrine-seat plane (4.25),
// so it cannot move. The procession therefore climbs to the highest passable
// tread (t4, threading the east brace gap) and raises the last light there;
// the reveal (shoji + the three canopy lanterns) fades in with it.
// ---------------------------------------------------------------------------
const RW = (x, y, z, hook = null) => Object.freeze({ x, y, z, hook });

export const KEEPER_ROUTE = Object.freeze([
  RW(6.95, 0.02, 14.50),          // 0  root — east waterline stone (stone-threshold 2)
  RW(6.55, 0.20, 14.90),          // 1  threshold slab
  RW(6.88, 0.20, 14.80, 0),       // 2  hook 0 — east threshold (post x 7.08)
  RW(6.22, 0.20, 14.90, 1),       // 3  hook 1 — west threshold (post x 6.02; north of the s0 corner)
  // Flight-1 treads: stand on each tread's SOUTH portion — the J2 tread boxes
  // overlap (each hangs over the next tread up), so the body must stay clear of
  // the tread above's riser volume (linter: full body volume vs every box).
  RW(6.24, 0.52, 14.70),          // 4  s0 (south portion, clear of s1)
  RW(5.96, 0.82, 14.46),          // 5  s1 (south portion, clear of s2)
  RW(5.68, 1.12, 14.22),          // 6  s2 (south portion, clear of s3)
  RW(5.40, 1.42, 13.98),          // 7  s3 (south portion, clear of s4)
  RW(5.12, 1.72, 13.74),          // 8  s4 (south portion, clear of s5)
  RW(4.60, 2.02, 13.42),          // 9  s5 (west of the NE hook post)
  RW(4.32, 2.02, 13.06),          // 10 mid-landing deck
  RW(3.98, 2.02, 12.66, 2),       // 11 hook 2 — mid-landing SW (post 3.80/12.54; north of the south rail)
  RW(4.66, 2.02, 13.42, 3),       // 12 hook 3 — mid-landing NE (post 4.84/13.50)
  RW(4.30, 2.36, 13.72),          // 13 t0
  RW(4.24, 2.66, 13.98),          // 14 t1
  RW(4.18, 2.96, 14.24),          // 15 t2
  RW(4.23, 3.26, 14.50),          // 16 t3 — thread the east brace gap (x 4.23)
  RW(4.23, 3.56, 14.76),          // 17 t4 — the high point: the last light is raised here
]);

// Chochin body i (lantern-light order: W-thresh, E-thresh, SW-mid, NE-mid,
// S-ver, N-ver, bough-end) maps to route hook CHOCHIN_HOOK[i]; -1 marks a
// canopy lantern the keeper cannot reach on foot in the frozen art — it fades
// in with the shrine reveal instead (the last light reveals them). The first
// four are a permutation of hooks 0..3 (the keeper's transfers).
export const CHOCHIN_HOOK = Object.freeze([1, 0, 2, 3, -1, -1, -1]);

// The plank team: work spots on REAL tops (flight-1 treads + mid-landing
// deck); REPAIRING shelters them on the threshold slab (top y 0.20).
const CREW_SPOTS = Object.freeze([
  Object.freeze({ x: 5.40, y: 1.42, z: 13.90 }),  // s3 — passes planks down
  Object.freeze({ x: 4.32, y: 2.02, z: 13.06 }),  // mid-landing — receives
  Object.freeze({ x: 5.96, y: 0.82, z: 14.38 }),  // s1 — passes planks up
]);
const CREW_SHELTER = Object.freeze([
  Object.freeze({ x: 6.30, y: 0.20, z: 15.05 }),
  Object.freeze({ x: 6.55, y: 0.20, z: 15.12 }),
  Object.freeze({ x: 6.80, y: 0.20, z: 15.05 }),
]);

function countVisible(node) {
  let n = node.visible ? 1 : 0;
  const kids = node.children;
  if (kids) for (const c of kids) n += countVisible(c);
  return n;
}

function findInstallation(id) {
  for (const inst of WORKS_ART.installations) if (inst.id === id) return inst;
  throw new Error(`garden-works-rig: frozen art has no installation "${id}"`);
}

/**
 * Create the GARDEN lantern-walk rig.
 * @param {any} THREE
 * @param {{box:any, dummy:any, scene:any, game:any, tmpColor:any, reducedMotion?:() => boolean}} ctx
 */
export function createGardenWorksRig(THREE, ctx) {
  const { box, dummy, scene, game, tmpColor } = ctx;
  const reducedMotion = typeof ctx.reducedMotion === "function" ? ctx.reducedMotion : () => false;

  const group = new THREE.Group();
  group.name = "garden-works";
  group.visible = false;
  scene.add(group);

  /** @type {any[]} */
  const mats = [];
  const mat = (m) => { mats.push(m); return m; };

  let built = false;
  let staticHidden = false;
  let wasActive = false;
  /** @type {any} */
  let seq = null;
  /** @type {any} */
  let parts = null;
  /** @type {{x:number,yBase:number,z:number,sx:number,sy:number,sz:number,m:string,c:string,slot:number}[]} */
  let planBoxes = [];

  // ---- build ---------------------------------------------------------------
  function buildArt() {
    // Resolve the frozen build plan against the J2 contract (never re-measure).
    const plan = flattenGardenPlan();
    const byMat = { timber: [], stone: [], copper: [], fiber: [] };
    planBoxes = plan.map((e) => {
      const inst = findInstallation(e.inst);
      const b = inst.boxes[e.box];
      if (!b) throw new Error(`garden-works-rig: ${e.inst} has no box ${e.box}`);
      const resolved = { x: b.x, yBase: b.yBase, z: b.z, sx: b.sx, sy: b.sy, sz: b.sz, m: b.m, c: b.c, slot: byMat[b.m] ? byMat[b.m].length : 0 };
      if (!byMat[b.m]) throw new Error(`garden-works-rig: unknown material "${b.m}"`);
      byMat[b.m].push(resolved);
      return resolved;
    });

    const P = {};
    const structMatOpts = {
      timber: { roughness: 0.88, metalness: 0.0 },
      stone: { roughness: 0.95, metalness: 0.0 },
      copper: { roughness: 0.42, metalness: 0.55 },
      fiber: { roughness: 0.9, metalness: 0.0 },
    };
    P.struct = {};
    for (const key of Object.keys(structMatOpts)) {
      const list = byMat[key];
      const m = mat(new THREE.MeshStandardMaterial({ color: 0xffffff, ...structMatOpts[key], fog: false }));
      const mesh = new THREE.InstancedMesh(box, m, Math.max(list.length, 1));
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.name = `garden-works-${key}`;
      for (let i = 0; i < list.length; i++) mesh.setColorAt(i, tmpColor.set(list[i].c));
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      group.add(mesh);
      P.struct[key] = mesh;
    }

    // Side-bough growth (one standard-material batch; colors static).
    const growthCount = GROWTH_ART.sections.reduce((n, s) => n + s.boxes.length, 0);
    const matGrowth = mat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88, metalness: 0.0, fog: false }));
    P.growth = new THREE.InstancedMesh(box, matGrowth, growthCount);
    P.growth.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    P.growth.frustumCulled = false;
    P.growth.name = "garden-works-growth";
    let gi = 0;
    for (const sec of GROWTH_ART.sections) for (const b of sec.boxes) P.growth.setColorAt(gi++, tmpColor.set(b.c));
    if (P.growth.instanceColor) P.growth.instanceColor.needsUpdate = true;
    group.add(P.growth);

    // Glow batch: 7 chochin (slots 0..6) + shoji (7) + keeper lantern (8).
    const matGlow = mat(new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, toneMapped: false }));
    P.glow = new THREE.InstancedMesh(box, matGlow, 9);
    P.glow.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    P.glow.frustumCulled = false;
    P.glow.name = "garden-works-glow";
    const lantern = findInstallation("lantern-light");
    for (let i = 0; i < 7; i++) P.glow.setColorAt(i, tmpColor.set(CHOCHIN));
    P.glow.setColorAt(7, tmpColor.set(SHOJI));
    P.glow.setColorAt(8, tmpColor.set(CHOCHIN));
    if (P.glow.instanceColor) P.glow.instanceColor.needsUpdate = true;
    group.add(P.glow);
    P.lanternBoxes = lantern.boxes;

    // Figures batch: keeper body/head (0/1), crew bodies/heads (2..7), plank (8).
    const matFigure = mat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.0, fog: false }));
    P.figures = new THREE.InstancedMesh(box, matFigure, 9);
    P.figures.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    P.figures.frustumCulled = false;
    P.figures.name = "garden-works-figures";
    P.figures.setColorAt(0, tmpColor.set(KEEPER_ROBE));
    P.figures.setColorAt(1, tmpColor.set(FIGURE_HEAD));
    for (let i = 0; i < 3; i++) {
      P.figures.setColorAt(2 + i * 2, tmpColor.set(CREW_BODY));
      P.figures.setColorAt(3 + i * 2, tmpColor.set(FIGURE_HEAD));
    }
    P.figures.setColorAt(8, tmpColor.set(PLANK));
    if (P.figures.instanceColor) P.figures.instanceColor.needsUpdate = true;
    group.add(P.figures);

    parts = P;
  }

  // ---- static handoff (never a second stair) --------------------------------
  function applyStaticHiding(hide) {
    if (staticHidden === hide) return;
    staticHidden = hide;
    const list = /** @type {any[]} */ (gardenWorks.meshes);
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (m && typeof m.visible === "boolean") m.visible = !hide;
    }
  }

  function retire() {
    if (!wasActive) return;
    wasActive = false;
    if (seq) { seq.reset(); seq = null; }   // drop ALL sequence state
    applyStaticHiding(false);
    group.visible = false;
  }

  // ---- per-frame writes ------------------------------------------------------
  function zeroScale(mesh, i) {
    dummy.position.set(0, -1000, 0);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1e-4, 1e-4, 1e-4);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }

  function setBox(mesh, i, x, yBase, z, sx, sy, sz) {
    dummy.position.set(x, yBase + sy * 0.5, z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(Math.max(sx, 1e-4), Math.max(sy, 1e-4), Math.max(sz, 1e-4));
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }

  function applySample(s) {
    const P = parts;
    // Structural reveal: fixed slots; boxes seat (grow) from their bottom face.
    for (let i = 0; i < planBoxes.length; i++) {
      const f = s.revealBoxes[i];
      const b = planBoxes[i];
      if (f < 0.004) { zeroScale(P.struct[b.m], b.slot); continue; }
      setBox(P.struct[b.m], b.slot, b.x, b.yBase, b.z, b.sx * f, b.sy * f, b.sz * f);
    }
    for (const key of Object.keys(P.struct)) P.struct[key].instanceMatrix.needsUpdate = true;

    // Side-bough growth: per-section staggered reveal (box order = growth).
    const growFrac = [s.bough.s1, s.bough.s2, s.bough.spray];
    let gi = 0;
    for (let sec = 0; sec < GROWTH_ART.sections.length; sec++) {
      const frac = growFrac[sec];
      const boxes = GROWTH_ART.sections[sec].boxes;
      for (let i = 0; i < boxes.length; i++) {
        const f = frac * boxes.length - i;
        const b = boxes[i];
        if (f < 0.004) { zeroScale(P.growth, gi++); continue; }
        const ff = f > 1 ? 1 : f;
        setBox(P.growth, gi++, b.x, b.yBase, b.z, b.sx * ff, b.sy * ff, b.sz * ff);
      }
    }
    P.growth.instanceMatrix.needsUpdate = true;

    // Chochin: the first four hang from their hook heads as the keeper's
    // transfer lands; the three canopy lanterns (veranda pair + bough-end —
    // sealed behind the veranda deck in the frozen art) fade in with the
    // shrine reveal instead: the last light reveals them.
    for (let i = 0; i < 7; i++) {
      const h = CHOCHIN_HOOK[i];
      const lit = h >= 0 ? s.hooksLit[h] : s.shrineF;
      const b = P.lanternBoxes[i];
      if (lit < 0.02) { zeroScale(P.glow, i); continue; }
      const top = b.yBase + b.sy;
      setBox(P.glow, i, b.x, top - b.sy * lit, b.z, b.sx, b.sy * lit, b.sz);
    }
    // Shoji: the last light reveals the shrine silhouette.
    const shoji = findInstallation("sanctuary").boxes[7];
    if (s.shrineF < 0.02) zeroScale(P.glow, 7);
    else setBox(P.glow, 7, shoji.x, shoji.yBase, shoji.z, shoji.sx * s.shrineF, shoji.sy * s.shrineF, shoji.sz);

    // Keeper + carried lantern.
    const kp = s.keeper;
    if (kp.mode === "off") {
      zeroScale(P.figures, 0); zeroScale(P.figures, 1); zeroScale(P.glow, 8);
    } else {
      const walking = kp.mode === "walk";
      const bob = walking ? 0.012 * Math.sin(s.beatPhase * Math.PI * 4) : 0;
      setBox(P.figures, 0, kp.x, kp.y + bob, kp.z, 0.14, 0.34, 0.14);
      setBox(P.figures, 1, kp.x, kp.y + 0.34 + bob, kp.z, 0.11, 0.11, 0.11);
      // The light: at the side while walking (swaying), raised for the reveal.
      const sway = walking ? 0.02 * Math.sin(s.swayPhase * Math.PI * 2) : 0;
      const raised = kp.mode !== "walk";
      const lx = kp.x + (raised ? 0.10 : 0.16) + sway;
      const ly = kp.y + (raised ? 0.50 : 0.26) + bob * 0.5;
      const ls = 0.09 * (0.55 + 0.45 * kp.carryF);
      setBox(P.glow, 8, lx, ly, kp.z + 0.04, ls, ls * 1.3, ls);
    }

    // Crew: the plank team (work / rest / shelter), never a construction loop
    // outside the plank stages — between milestones it is weight shifts only.
    const mode = s.crew.mode;
    if (mode === "off") {
      for (let i = 2; i <= 8; i++) zeroScale(P.figures, i);
    } else {
      const spots = mode === "shelter" ? CREW_SHELTER : CREW_SPOTS;
      const crouch = mode === "shelter";
      for (let i = 0; i < 3; i++) {
        const sp = spots[i];
        const bob = mode === "work" || mode === "rest"
          ? 0.02 * Math.sin((s.beatPhase + i * 0.33) * Math.PI * 2) : 0;
        const bodyH = crouch ? 0.16 : 0.30;
        setBox(P.figures, 2 + i * 2, sp.x, sp.y + bob, sp.z, 0.13, bodyH, 0.13);
        setBox(P.figures, 3 + i * 2, sp.x, sp.y + bodyH + bob, sp.z, 0.10, 0.10, 0.10);
      }
      if (mode === "work") {
        // Planks pass hand-to-hand between the s3 carrier and the receiver.
        const a = CREW_SPOTS[0], b = CREW_SPOTS[1];
        const t = s.crew.plankF;
        const px = a.x + 0.18 + (b.x - a.x) * t;
        const pz = a.z + (b.z - a.z) * t;
        const py = a.y + 0.26 + (b.y - a.y) * t + 0.05 * Math.sin(t * Math.PI);
        setBox(P.figures, 8, px, py, pz, 0.44, 0.05, 0.14);
      } else {
        zeroScale(P.figures, 8);
      }
    }

    // Flag every instanced mesh written this frame (mirrors the CYBER works
    // rig): without this the GPU buffers for the lanterns / keeper / crew stay
    // frozen at their build-time matrices.
    P.glow.instanceMatrix.needsUpdate = true;
    P.figures.instanceMatrix.needsUpdate = true;
  }

  // ---- lifecycle -------------------------------------------------------------
  function update(dt, ts) {
    const lv = game.landmarkView;
    const on = Boolean(game.env && game.env.theme === "GARDEN" && !game.sandbox && lv && typeof lv.pose === "function");
    const pose = on ? lv.pose() : null;
    if (!on || !pose) { retire(); return; }
    if (!built) { buildArt(); built = true; }
    if (!seq) {
      seq = createGardenSequence({
        seed: game.seed | 0,
        geometry: { route: KEEPER_ROUTE },
        reducedMotion,
      });
    }
    wasActive = true;
    seq.observe(pose, ts);
    const s = seq.sample(ts);
    applyStaticHiding(true);
    group.visible = true;
    applySample(s);
  }

  function reset() {
    wasActive = true;   // force the retire path regardless of the guard
    retire();
    wasActive = false;
  }

  function debug() {
    return {
      active: wasActive,
      groupVisible: group.visible,
      staticHidden,
      built,
      partCount: parts ? group.children.length : 0,
      meshCensus: parts ? {
        visibleMeshes: countVisible(group),
        growth: parts.growth.count,
        glow: parts.glow.count,
        figures: parts.figures.count,
      } : null,
      seq: seq ? seq.debug() : null,
    };
  }

  return { group, mats, update, reset, debug };
}