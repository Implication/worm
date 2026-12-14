// worm#193 (J6 under #170/#118): the GARDEN cedar site rig — "keep the cedar
// rooted across Sandbox window changes".
//
// The SANDBOX sibling of rigs/garden-works.js: the SAME reviewed assembly
// (frozen J1 cedar + J2 lantern-walk + J4 bough growth + J5 storm surfaces)
// rendered at ONE reproducible world-space anchor in the streamed Sandbox
// window, with separate Arena and stream ownership (I5 site-lifetime pattern,
// rigs/cyber-site.js discipline) — NOT its CYBER styling.
//
// Architecture:
//   - Own group + materials + sequence + storm machines. The Arena rig owns
//     its own; nothing is shared at runtime (a roam away evicts the SITE, not
//     the assembly, and a return re-binds at the current revision).
//   - Window binding: the renderer passes the anchor ONLY while it is inside
//     the streamed window (storyInWindow gate in renderer.js). The group sits
//     at the documented transform (garden-site.js gardenSiteTransform):
//     translation-only, the arena ground plane (G = -0.5) reseated onto the
//     anchor's sandbox ground. Never the camera, never the worm — scenery
//     only, no collision/sensor/path/scoring/hazard/terrain/progress input in
//     either direction.
//   - Generation invalidation: a new anchor (seed / arch / window re-origin)
//     re-places the group and drops the machines so the new site snaps fresh —
//     a return NEVER replays the old site's installations; the first pose for
//     a site snaps (garden-sequence needSnap), so a returning observer sees
//     the CURRENT confirmed revision at once.
//   - Explicit hide / reset / dispose: retire drops ALL state (sequence,
//     storm, ghost) so nothing references an evicted object; the frozen
//     contracts are re-readable, the art rebuilds once per session.
//   - The cedar (J1) is PERMANENT scenery at the site (the product policy: the
//     full-crown shipping pose always renders); the works (J2), growth (J4)
//     and storm (J5) surfaces are staged by the confirmed pose exactly as the
//     Arena rig stages them — same slots, same sockets, same matrix writes.
//   - No static handoff: the Sandbox lane never mounts the Arena decor group
//     (renderer.js hides decorGroup in sandbox), so gardenWorks.meshes stay
//     untouched here; the site renders its OWN batches from the frozen tables.
//   - The streamed kit anchor pools are never touched — no streamed tree
//     becomes a shrine; the site is a separate assembly at its own anchor.
//
// Cutaway policy (existing, worm#182/#190 pattern): when the renderer asks
// (worm under/overlapping the site, or the camera-to-worm sightline crosses
// it) the OPAQUE structural materials fade; the emissive glow batch stays lit.
// Reduced motion snaps the fade instead of easing it.
//
// Pure state lives in garden-sequence.js / garden-storm.js; this module owns
// THREE only — instanced draws and per-frame matrix writes. It reads
// game.landmarkView.pose() (confirmed state) and NEVER the worm.
import { createGardenSequence, flattenGardenPlan } from "../garden-sequence.js";
import { createGardenStorm } from "../garden-storm.js";
import { CEDAR_ART } from "../decor/garden-cedar.js";
import { WORKS_ART } from "../decor/garden-works.js";
import {
  GROWTH_ART, KEEPER_ROUTE, CHOCHIN_HOOK, STORM_ART, BAY_ANCHORS,
  CREW_SPOTS, CREW_SHELTER,
} from "./garden-works.js";
import { gardenSiteTransform, isGardenSiteArch } from "../garden-site.js";

// Palette parity with rigs/garden-works.js (J2/J4/J5) — duplicated, not
// imported: the two rigs are deliberately independent parity-locked mirrors
// (same discipline as the decor modules duplicating their palettes).
const CHOCHIN = "#ff9d3c";   // warm hanging paper lantern (J2 glow batch)
const SHOJI = "#ffd891";     // shrine panel glow
const KEEPER_ROBE = "#3f4a63";  // the keeper reads as one distinct figure
const FIGURE_HEAD = "#e8dcc0";
const CREW_BODY = "#5a4632";
const PLANK = "#7c4e2d";
// worm#190 storm-and-repair palette (J5).
const WET = "#8fa8b8";       // rain bead-line sheen under the eaves
const SNOW = "#eef3f0";      // pale snow load on the outer sprays
const PETAL = "#f4b8c4";     // sakura petal caught in the rope
const AMBER = "#ffb347";     // fog-revealed amber light pool
const ROPE = "#c9b26a";      // straw binding rope (lashing + safety line)
const SPLICE = "#6b4326";    // the fitted repair timber (a shade off the plank)
const HERO_BODY = "#9c5a3c"; // the HERO who secures the line (warm sienna)

function countVisible(node) {
  let n = node.visible ? 1 : 0;
  const kids = node.children;
  if (kids) for (const c of kids) n += countVisible(c);
  return n;
}

function findInstallation(id) {
  for (const inst of WORKS_ART.installations) if (inst.id === id) return inst;
  throw new Error(`garden-site-rig: frozen art has no installation "${id}"`);
}

/** Resolve a bay name to its anchor, falling back to the crossing span (parity: rigs/garden-works.js). */
function anchorFor(bay) {
  return (bay && BAY_ANCHORS[bay]) || BAY_ANCHORS.PLANK_CROSSING;
}

/**
 * Create the GARDEN Sandbox cedar site rig.
 * @param {any} THREE
 * @param {{box:any, dummy:any, scene:any, game:any, tmpColor:any, reducedMotion?:() => boolean, cx:number, cz:number}} ctx
 */
export function createGardenSiteRig(THREE, ctx) {
  const { box, dummy, scene, game, tmpColor, cx, cz } = ctx;
  const reducedMotion = typeof ctx.reducedMotion === "function" ? ctx.reducedMotion : () => false;

  const group = new THREE.Group();
  group.name = "garden-site";
  group.visible = false;
  scene.add(group);

  /** @type {any[]} */
  const mats = [];
  const mat = (m) => { mats.push(m); return m; };

  // ---- Materials (rig-owned; disposed by dispose()). ------------------------
  // The cedar carries the fade with the works structure (one landmark, one
  // cutaway); the glow batch stays lit under the cutaway policy.
  const matCedarBark = mat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.94, metalness: 0, fog: false }));
  const matCedarNeedles = mat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0, fog: false }));
  const matTimber = mat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88, metalness: 0, fog: false }));
  const matStone = mat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0, fog: false }));
  const matCopper = mat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0.55, fog: false }));
  const matFiber = mat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0, fog: false }));
  const matGrowth = mat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88, metalness: 0, fog: false }));
  const matGlow = mat(new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, toneMapped: false }));
  const matFigure = mat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0, fog: false }));
  const matStorm = mat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88, metalness: 0, fog: false }));

  let built = false;
  let wasActive = false;
  /** @type {any} */
  let seq = null;
  /** @type {any} worm#190 (J5) storm-and-repair response machine (lazy) */
  let storm = null;
  /** @type {any} */
  let parts = null;
  /** @type {{x:number,yBase:number,z:number,sx:number,sy:number,sz:number,m:string,c:string,slot:number,inst:string,box:number}[]} */
  let planBoxes = [];
  /** @type {{x:number,y:number,gy:number}|null} the anchor the group is placed at */
  let lastAnchor = null;
  /** Cutaway fade state (existing policy; the renderer computes the request). */
  let ghost = 0;
  let ghostApplied = -1;

  // ---- build (once per session; frozen contracts never re-measure) ----------
  function buildArt() {
    // --- the permanent J1 cedar: two instanced batches, STATIC matrices. -----
    // The product policy is the full-crown shipping pose (CEDAR_ART.defaultPose);
    // the cedar is the landmark's constant, the works staged on it progress.
    const pose = CEDAR_ART.defaultPose;
    const bark = [];
    const needles = [];
    for (const member of CEDAR_ART.members) {
      if (member.fromPose > pose) continue;
      const target = member.kind === "bark" ? bark : needles;
      for (const b of member.boxes) if (b.from <= pose) target.push(b);
    }
    const makeCedarBatch = (list, material, name) => {
      const mesh = new THREE.InstancedMesh(box, material, Math.max(list.length, 1));
      mesh.name = name;
      mesh.frustumCulled = false;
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
      group.add(mesh);
      return mesh;
    };
    const cedarBark = makeCedarBatch(bark, matCedarBark, "garden-site-cedar-bark");
    const cedarNeedles = makeCedarBatch(needles, matCedarNeedles, "garden-site-cedar-needles");

    // --- the staged J2 works: resolve the frozen build plan (never re-measure).
    // Parity with rigs/garden-works.js buildArt — same slots, same order.
    const plan = flattenGardenPlan();
    const byMat = { timber: [], stone: [], copper: [], fiber: [] };
    planBoxes = plan.map((e) => {
      const inst = findInstallation(e.inst);
      const b = inst.boxes[e.box];
      if (!b) throw new Error(`garden-site-rig: ${e.inst} has no box ${e.box}`);
      const resolved = { x: b.x, yBase: b.yBase, z: b.z, sx: b.sx, sy: b.sy, sz: b.sz, m: b.m, c: b.c, slot: byMat[b.m] ? byMat[b.m].length : 0, inst: e.inst, box: e.box };
      if (!byMat[b.m]) throw new Error(`garden-site-rig: unknown material "${b.m}"`);
      byMat[b.m].push(resolved);
      return resolved;
    });

    const P = {};
    const structMeshes = { timber: matTimber, stone: matStone, copper: matCopper, fiber: matFiber };
    P.struct = {};
    for (const key of Object.keys(structMeshes)) {
      const list = byMat[key];
      const mesh = new THREE.InstancedMesh(box, structMeshes[key], Math.max(list.length, 1));
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.name = `garden-site-works-${key}`;
      for (let i = 0; i < list.length; i++) mesh.setColorAt(i, tmpColor.set(list[i].c));
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      group.add(mesh);
      P.struct[key] = mesh;
    }

    // worm#190: the five crossing planks (plank-crossing boxes 0..4) FURL under
    // a confirmed storm — the SAME slots get a progressive tilt matrix instead
    // of the plain seated box (parity: rigs/garden-works.js).
    P.furlPlanks = [];
    const furlByPlanIndex = new Map();
    planBoxes.forEach((b, i) => {
      if (b.inst === "plank-crossing" && b.box <= 4) {
        furlByPlanIndex.set(i, P.furlPlanks.length);
        P.furlPlanks.push({ planIdx: i, slot: b.slot, m: b.m, x: b.x, yBase: b.yBase, z: b.z, sx: b.sx, sy: b.sy, sz: b.sz, order: P.furlPlanks.length });
      }
    });
    P.furlByPlanIndex = furlByPlanIndex;

    // Side-bough growth (J4) — one standard-material batch; colors static.
    const growthCount = GROWTH_ART.sections.reduce((n, s) => n + s.boxes.length, 0);
    P.growth = new THREE.InstancedMesh(box, matGrowth, growthCount);
    P.growth.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    P.growth.frustumCulled = false;
    P.growth.name = "garden-site-growth";
    let gi = 0;
    for (const sec of GROWTH_ART.sections) for (const b of sec.boxes) P.growth.setColorAt(gi++, tmpColor.set(b.c));
    if (P.growth.instanceColor) P.growth.instanceColor.needsUpdate = true;
    group.add(P.growth);

    // Glow batch: 7 chochin (0..6) + shoji (7) + keeper lantern (8) + amber
    // pools (9..12) — ONE extra draw for the whole light layer (J2/J5 parity).
    P.glow = new THREE.InstancedMesh(box, matGlow, 13);
    P.glow.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    P.glow.frustumCulled = false;
    P.glow.name = "garden-site-glow";
    const lantern = findInstallation("lantern-light");
    for (let i = 0; i < 7; i++) P.glow.setColorAt(i, tmpColor.set(CHOCHIN));
    P.glow.setColorAt(7, tmpColor.set(SHOJI));
    P.glow.setColorAt(8, tmpColor.set(CHOCHIN));
    for (let i = 0; i < STORM_ART.amberPools.length; i++) P.glow.setColorAt(9 + i, tmpColor.set(AMBER));
    if (P.glow.instanceColor) P.glow.instanceColor.needsUpdate = true;
    group.add(P.glow);
    P.lanternBoxes = lantern.boxes;

    // Figures batch: keeper body/head (0/1), crew bodies/heads (2..7), plank (8).
    P.figures = new THREE.InstancedMesh(box, matFigure, 9);
    P.figures.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    P.figures.frustumCulled = false;
    P.figures.name = "garden-site-figures";
    P.figures.setColorAt(0, tmpColor.set(KEEPER_ROBE));
    P.figures.setColorAt(1, tmpColor.set(FIGURE_HEAD));
    for (let i = 0; i < 3; i++) {
      P.figures.setColorAt(2 + i * 2, tmpColor.set(CREW_BODY));
      P.figures.setColorAt(3 + i * 2, tmpColor.set(FIGURE_HEAD));
    }
    P.figures.setColorAt(8, tmpColor.set(PLANK));
    if (P.figures.instanceColor) P.figures.instanceColor.needsUpdate = true;
    group.add(P.figures);

    // worm#190 storm & repair surfaces — ONE standard-material instanced batch.
    // Slot map (parity: rigs/garden-works.js):
    //   0..4 bead lines   5..8 snow caps   9..13 petals
    //   14..16 durable lashed splice       17..19 arriving role
    const stormCount = STORM_ART.beads.length + STORM_ART.snowCaps.length
      + STORM_ART.petals.length + 3 + 3;
    P.stormLocal = new THREE.InstancedMesh(box, matStorm, stormCount);
    P.stormLocal.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    P.stormLocal.frustumCulled = false;
    P.stormLocal.name = "garden-site-storm";
    let si = 0;
    for (const b of STORM_ART.beads) P.stormLocal.setColorAt(si++, tmpColor.set(b.c));
    for (const b of STORM_ART.snowCaps) P.stormLocal.setColorAt(si++, tmpColor.set(b.c));
    for (const b of STORM_ART.petals) P.stormLocal.setColorAt(si++, tmpColor.set(b.c));
    P.stormLocalSlot = { beadStart: 0, snowStart: STORM_ART.beads.length, petalStart: STORM_ART.beads.length + STORM_ART.snowCaps.length };
    P.stormLocalSlot.spliceStart = P.stormLocalSlot.petalStart + STORM_ART.petals.length; // 14
    P.stormLocalSlot.arrivalStart = P.stormLocalSlot.spliceStart + 3;                      // 17
    P.stormLocal.setColorAt(P.stormLocalSlot.spliceStart, tmpColor.set(SPLICE));
    P.stormLocal.setColorAt(P.stormLocalSlot.spliceStart + 1, tmpColor.set(ROPE));
    P.stormLocal.setColorAt(P.stormLocalSlot.spliceStart + 2, tmpColor.set(ROPE));
    P.stormLocal.setColorAt(P.stormLocalSlot.arrivalStart, tmpColor.set(CREW_BODY));
    P.stormLocal.setColorAt(P.stormLocalSlot.arrivalStart + 1, tmpColor.set(FIGURE_HEAD));
    P.stormLocal.setColorAt(P.stormLocalSlot.arrivalStart + 2, tmpColor.set(ROPE));
    if (P.stormLocal.instanceColor) P.stormLocal.instanceColor.needsUpdate = true;
    group.add(P.stormLocal);

    P.cedar = { bark: cedarBark, needles: cedarNeedles };
    parts = P;
  }

  // ---- per-frame writes (parity: rigs/garden-works.js applySample/applyStorm)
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

  // Rotated variant (worm#190): the crossing furl writes tilted matrices into
  // the SAME structural slots — a matrix write, never a geometry rebuild.
  function setBoxRot(mesh, i, x, yBase, z, sx, sy, sz, rx, ry, rz) {
    dummy.position.set(x, yBase + sy * 0.5, z);
    dummy.rotation.set(rx, ry, rz);
    dummy.scale.set(Math.max(sx, 1e-4), Math.max(sy, 1e-4), Math.max(sz, 1e-4));
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }

  const MAX_FURL = 0.75;   // ~43°: the span curls up toward the bough-side joint
  const FURL_ORDER = 4;    // five planks: order 0 (fork side) .. 4 (bough side)

  function applySample(s, storm) {
    const P = parts;
    // Structural reveal: fixed slots; boxes seat (grow) from their bottom face.
    // worm#190: the crossing planks furl under a confirmed storm — the SAME
    // slots get a progressive tilt matrix instead of the plain seated box.
    for (let i = 0; i < planBoxes.length; i++) {
      const f = s.revealBoxes[i];
      const b = planBoxes[i];
      if (f < 0.004) { zeroScale(P.struct[b.m], b.slot); continue; }
      const order = P.furlByPlanIndex.get(i);
      if (order !== undefined && storm.furl > 0.004) {
        const tilt = storm.furl * MAX_FURL * (order / FURL_ORDER);
        setBoxRot(P.struct[b.m], b.slot, b.x, b.yBase, b.z, b.sx * f, b.sy * f, b.sz * f, tilt, 0, 0);
      } else {
        setBox(P.struct[b.m], b.slot, b.x, b.yBase, b.z, b.sx * f, b.sy * f, b.sz * f);
      }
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
    // transfer lands; the three canopy lanterns fade in with the shrine reveal.
    // worm#190: a confirmed storm DIMS the route lanterns (bayLight) and the
    // rival's diverted offering leaves one hook EMPTY until a replacement grows.
    const light = storm.bayLight;
    for (let i = 0; i < 7; i++) {
      const h = CHOCHIN_HOOK[i];
      const lit = h >= 0 ? s.hooksLit[h] : s.shrineF;
      const b = P.lanternBoxes[i];
      const empty = storm.emptyHook.chochin === i && storm.emptyHook.state === "empty";
      const replacing = storm.emptyHook.chochin === i && storm.emptyHook.state === "replacing";
      if (lit < 0.02 || empty) { zeroScale(P.glow, i); continue; }
      const grow = replacing ? storm.emptyHook.progress : 1;
      const top = b.yBase + b.sy;
      setBox(P.glow, i, b.x, top - b.sy * lit * grow, b.z, b.sx, b.sy * lit * grow, b.sz);
      tmpColor.set(CHOCHIN).multiplyScalar(0.06 + 0.94 * light);
      P.glow.setColorAt(i, tmpColor);
    }
    if (P.glow.instanceColor) P.glow.instanceColor.needsUpdate = true;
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

    P.glow.instanceMatrix.needsUpdate = true;
    P.figures.instanceMatrix.needsUpdate = true;
  }

  // ---- worm#190 storm-only surfaces (parity: rigs/garden-works.js applyStorm)
  function applyStorm(s, storm) {
    const P = parts;
    const S = P.stormLocalSlot;

    // --- local cedar surfaces (fade with the weather; never server state) ----
    for (let i = 0; i < STORM_ART.beads.length; i++) {
      const b = STORM_ART.beads[i];
      if (storm.wetBark < 0.02) { zeroScale(P.stormLocal, S.beadStart + i); continue; }
      const top = b.yBase + b.sy;
      const h = b.sy * storm.wetBark;
      setBox(P.stormLocal, S.beadStart + i, b.x, top - h, b.z, b.sx, h, b.sz);
    }
    for (let i = 0; i < STORM_ART.snowCaps.length; i++) {
      const b = STORM_ART.snowCaps[i];
      if (storm.snowBend < 0.02) { zeroScale(P.stormLocal, S.snowStart + i); continue; }
      setBox(P.stormLocal, S.snowStart + i, b.x, b.yBase, b.z, b.sx, b.sy * (0.4 + 0.6 * storm.snowBend), b.sz);
    }
    for (let i = 0; i < STORM_ART.petals.length; i++) {
      const b = STORM_ART.petals[i];
      if (storm.petalCatch < 0.02) { zeroScale(P.stormLocal, S.petalStart + i); continue; }
      setBox(P.stormLocal, S.petalStart + i, b.x, b.yBase, b.z, b.sx * storm.petalCatch, b.sy, b.sz * storm.petalCatch);
    }
    for (let i = 0; i < STORM_ART.amberPools.length; i++) {
      const b = STORM_ART.amberPools[i];
      if (storm.amberPools < 0.02) { zeroScale(P.glow, 9 + i); continue; }
      const f = storm.amberPools;
      setBox(P.glow, 9 + i, b.x, b.yBase, b.z, b.sx * f, b.sy, b.sz * f);
    }

    // --- the durable lashed splice on the confirmed scar (persistent) --------
    if (storm.brace.visible) {
      const a = anchorFor(storm.brace.bay);
      const jitter = ((storm.brace.seed >>> 0) % 1000) / 1000; // bounded, deterministic
      const rz = (jitter - 0.5) * 0.4;                          // splint tilt across the seam
      setBoxRot(P.stormLocal, S.spliceStart, a.x, a.y, a.z, 0.52, 0.07, 0.12, 0, 0, rz);
      setBox(P.stormLocal, S.spliceStart + 1, a.x - 0.16, a.y - 0.015, a.z, 0.05, 0.11, 0.15);
      setBox(P.stormLocal, S.spliceStart + 2, a.x + 0.16, a.y - 0.015, a.z, 0.05, 0.11, 0.15);
    } else {
      zeroScale(P.stormLocal, S.spliceStart);
      zeroScale(P.stormLocal, S.spliceStart + 1);
      zeroScale(P.stormLocal, S.spliceStart + 2);
    }

    // --- the arriving role precedes the light (transient; the splice stays) --
    const figureScale = storm.arrival.fired ? storm.arrival.progress * (1 - storm.bayLight) : 0;
    if (figureScale > 0.02) {
      const a = anchorFor(storm.brace.bay);
      const fx = a.x + 0.28; // stand beside the splice, on the same bay
      const roleColor = storm.arrival.kind === "SAFETY_LINE" ? HERO_BODY
        : storm.arrival.kind === "DIAGONAL_SPLICE" ? KEEPER_ROBE : CREW_BODY;
      const bodyH = 0.30 * figureScale;
      setBox(P.stormLocal, S.arrivalStart, fx, a.y, a.z, 0.14, bodyH, 0.14);
      setBox(P.stormLocal, S.arrivalStart + 1, fx, a.y + bodyH, a.z, 0.11, 0.11 * figureScale, 0.11);
      tmpColor.set(roleColor);
      P.stormLocal.setColorAt(S.arrivalStart, tmpColor);
      if (P.stormLocal.instanceColor) P.stormLocal.instanceColor.needsUpdate = true;
      if (storm.arrival.kind === "SAFETY_LINE") {
        setBox(P.stormLocal, S.arrivalStart + 2, (fx + a.x) / 2, a.y + 0.16, a.z, Math.abs(fx - a.x), 0.03, 0.03);
      } else {
        zeroScale(P.stormLocal, S.arrivalStart + 2);
      }
    } else {
      zeroScale(P.stormLocal, S.arrivalStart);
      zeroScale(P.stormLocal, S.arrivalStart + 1);
      zeroScale(P.stormLocal, S.arrivalStart + 2);
    }

    P.stormLocal.instanceMatrix.needsUpdate = true;
    P.glow.instanceMatrix.needsUpdate = true;
  }

  // ---- Cutaway fade (existing policy: tall structure see-through) ----------
  // Opaque structural materials fade when the renderer asks (worm under the
  // site, or the camera-to-worm ray crosses it). The glow batch (lanterns,
  // shoji, amber pools) stays lit — only the solid structure fades.
  function structuralMats() {
    return [matCedarBark, matCedarNeedles, matTimber, matStone, matCopper, matFiber, matGrowth, matFigure, matStorm];
  }
  function applyGhost(g) {
    const op = 1 - 0.78 * g;   // full cut -> 0.22 opacity
    const want = g > 0.01;
    for (const m of structuralMats()) {
      if (m.transparent !== want) { m.transparent = want; m.needsUpdate = true; }
      m.opacity = want ? op : 1;
      m.depthWrite = !want;
    }
  }

  // ---- Retire: drop ALL state so nothing references an evicted object ------
  // The group's only children are the rig's own instanced batches, so hiding
  // the group zeroes every inactive draw (no per-part hiding needed — unlike
  // the CYBER site, which keeps non-instanced actors in the group).
  function retire() {
    if (!wasActive) return;
    wasActive = false;
    if (seq) { seq.reset(); seq = null; }
    if (storm) { storm.reset(); storm = null; }
    group.visible = false;
    if (ghost !== 0) { ghost = 0; ghostApplied = -1; applyGhost(0); }
  }

  // ---- lifecycle ------------------------------------------------------------
  /**
   * @param {number} dt seconds since the last frame
   * @param {number} ts renderer clock (ms) — the ONLY clock this rig reads
   * @param {{anchor: {x:number,y:number,gy:number}|null, cut:boolean}} state
   *   anchor + cutaway request from the renderer (the anchor is passed ONLY
   *   while the site cell is inside the streamed window — storyInWindow gate).
   */
  function update(dt, ts, state) {
    const lv = game.landmarkView;
    const pose = lv && typeof lv.pose === "function" ? lv.pose() : null;
    const anchor = state && state.anchor;
    const on = Boolean(game.sandbox && game.env && game.env.theme === "GARDEN"
      && isGardenSiteArch(game.arch) && anchor && pose);
    if (!on) { retire(); return; }
    if (!built) {
      buildArt();
      built = true;
    }
    // Generation change (seed / arch / window re-origin): re-place at the new
    // anchor and drop the machines so the new site snaps fresh (never replays
    // the previous site's beats). A return to the SAME anchor keeps the state.
    if (!lastAnchor || lastAnchor.x !== anchor.x || lastAnchor.y !== anchor.y || lastAnchor.gy !== anchor.gy) {
      const t = gardenSiteTransform(anchor, cx, cz);
      group.position.set(t.x, t.y, t.z);
      lastAnchor = anchor;
      if (seq) { seq.reset(); seq = null; }
      if (storm) { storm.reset(); storm = null; }
      if (ghost !== 0) { ghost = 0; ghostApplied = -1; applyGhost(0); }
    }
    if (!seq) {
      seq = createGardenSequence({
        seed: game.seed | 0,
        geometry: { route: KEEPER_ROUTE },
        reducedMotion,
      });
    }
    if (!storm) {
      storm = createGardenStorm({ seed: game.seed | 0, reducedMotion: reducedMotion || (() => false) });
    }
    wasActive = true;
    seq.observe(pose, ts);
    storm.observePose(pose, ts);
    storm.observeLocalWeather(game.env && game.env.weather, ts);
    const s = seq.sample(ts);
    const w = storm.sample(ts);
    group.visible = true;
    applySample(s, w);
    applyStorm(s, w);
    // Cutaway fade, eased (reduced motion snaps instantly).
    const target = state.cut ? 1 : 0;
    const rm = reducedMotion && reducedMotion();
    const rate = rm ? 1 : Math.min(1, dt * 6);
    ghost += (target - ghost) * rate;
    if (Math.abs(ghost - ghostApplied) > 0.004) { applyGhost(ghost); ghostApplied = ghost; }
  }

  /** Explicit hide (window eviction / theme retire): drop all state. */
  function hide() {
    retire();
  }

  /** Drop all state + the cached anchor (world switch / generation reset). */
  function reset() {
    wasActive = true;   // force the retire path regardless of the guard
    retire();
    wasActive = false;
    lastAnchor = null;
  }

  /** Explicit dispose: remove from the scene + free the rig-owned materials.
   *  The shared `box` geometry is NEVER disposed (other rigs own it). */
  function dispose() {
    scene.remove(group);
    if (seq) { seq.reset(); seq = null; }
    if (storm) { storm.reset(); storm = null; }
    for (const m of mats) { if (m && typeof m.dispose === "function") m.dispose(); }
    mats.length = 0;
    parts = null;
    planBoxes = [];
    built = false;
    wasActive = false;
    lastAnchor = null;
    ghost = 0;
    ghostApplied = -1;
  }

  function debug() {
    return {
      active: wasActive,
      groupVisible: group.visible,
      built,
      anchoredAt: lastAnchor ? { x: lastAnchor.x, y: lastAnchor.y, gy: lastAnchor.gy } : null,
      ghost: +ghost.toFixed(3),
      partCount: parts ? group.children.length : 0,
      meshCensus: parts ? {
        visibleMeshes: countVisible(group),
        cedarBark: parts.cedar.bark.count,
        cedarNeedles: parts.cedar.needles.count,
        growth: parts.growth.count,
        glow: parts.glow.count,
        figures: parts.figures.count,
        stormLocal: parts.stormLocal.count,
      } : null,
      seq: seq ? seq.debug() : null,
      storm: storm ? storm.debug() : null,
    };
  }

  return { group, mats, update, hide, reset, dispose, debug };
}