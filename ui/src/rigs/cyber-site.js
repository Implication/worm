// CYBER Sandbox landmark-site rig (worm#182 / epic-I leaf 5, I5).
//
// "Find the same tower again after a Sandbox roam." This is the SANDBOX sibling
// of rigs/cyber-works.js: the SAME animated worksite sequence, rendered at ONE
// reproducible world-space anchor in the streamed window instead of the fixed
// Arena board origin. It is a deliberate, parity-locked mirror — separate
// ownership (its own group / materials / sequence / weather machines), never
// sharing state with the Arena rig:
//   * Arena  (cyber-works.js): reads `cityWorks.art` (built by decor/cyber.js),
//     gated `!game.sandbox`, hides the static per-stage meshes while animating.
//   * Sandbox (this file): reads the mirrored `SITE_ART` contract (landmark-site.js)
//     because Sandbox never builds the Arena decor, gated `game.sandbox`, owns
//     its own construction crane (Arena's crane is static art that stays visible
//     during the sequence and is never built in Sandbox), and binds to the
//     loaded window.
//
// Lifecycle (work item 2 — separate Arena and stream ownership):
//   * Sandbox + CYBER + matching arch + a confirmed pose + the anchor inside the
//     loaded window  -> animate at the anchor; return at the CURRENT revision
//     with no installation replay (the sequence snaps on first observe).
//   * Anchor leaves the window / theme retired / mode switched  -> explicit
//     hide(): the group is hidden and ALL sequence + weather state is dropped,
//     so nothing references an evicted object and a return rebuilds fresh.
//   * Generation change (seed / arch / window re-origin)  -> the anchor moves;
//     the sequence + weather machines are reset so the new site snaps, never
//     replays the old one's beats.
//
// SCENERY ONLY: no worm interaction in either direction (no collision, sensor,
// path, scoring, hazard, terrain or progress input). The world owns progress;
// this rig only renders the confirmed landmark state at the anchor.
//
// Clock discipline: every timestamp is the renderer's injected `ts`; ambient
// motion is seeded (the sequence / weather modules own the hashes) — no system
// RNG here either.
import { createWorksSequence } from "../works-sequence.js";
import { createWorksWeather } from "../works-weather.js";
import { SITE_ART, SITE_CRANE, SITE_CENTROID, isCyberSiteArch } from "../landmark-site.js";

// Palette parity with the I1 worksite art (decor/cyber.js) + the Arena rig.
const WSTEEL = "#1a2340", WSTEEL2 = "#232c4e";
const WARM = "#f59e0b", WARM2 = "#fbbf24";
const CY = "#22d3ee", PK = "#ec4899";
const DARKER = "#0e1530";
const CREW_BODY = "#2b3557";

/** Deterministic [0,1) rank for pane reveal order (splitmix64-style mix). */
function paneRankOf(seed, i) {
  let z = (Math.imul(i + 1, 0x9e3779b9) ^ Math.imul(seed | 0, 2654435761)) | 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  return ((z ^ (z >>> 16)) >>> 0) / 4294967296;
}

/** Recursive count of visible meshes under a node (debug census only). */
function countVisible(node) {
  let n = node.visible ? 1 : 0;
  const kids = node.children;
  if (kids) for (const c of kids) n += countVisible(c);
  return n;
}

/**
 * @typedef {object} CyberSiteState
 * @property {{x:number,y:number,gy:number}|null} anchor world anchor cell, or
 *   null when the site is inactive (outside the window / wrong theme / retired)
 * @property {boolean} cut true when the cutaway policy wants the structure faded
 */

/**
 * Build the Sandbox landmark-site rig.
 * @param {any} THREE the renderer's THREE namespace
 * @param {{box:any, dummy:any, scene:any, game:any, tmpColor:any,
 *   reducedMotion:() => boolean, cx:number, cz:number}} ctx shared renderer ctx
 *   (cx/cz are the grid-centre constants the absolute scene coords key off)
 */
export function createCyberSiteRig(THREE, ctx) {
  const { box, dummy, scene, game, tmpColor, reducedMotion, cx, cz } = ctx;

  const group = new THREE.Group();
  group.name = "cyber-site";
  group.visible = false;
  scene.add(group);
  const mats = [];
  const mat = (m) => { mats.push(m); return m; };

  // ---- Materials (owned by this rig; disposed by dispose()) ----------------
  const matSteel = mat(new THREE.MeshStandardMaterial({ color: WSTEEL, roughness: 0.85, metalness: 0.02, fog: false }));
  const matSteel2 = mat(new THREE.MeshStandardMaterial({ color: WSTEEL2, roughness: 0.8, metalness: 0.02, fog: false }));
  const matPane = mat(new THREE.MeshBasicMaterial({ fog: false }));
  const matWarm = mat(new THREE.MeshStandardMaterial({ color: WARM, emissive: WARM, emissiveIntensity: 1.8, roughness: 0.6, fog: false }));
  const matCyan = mat(new THREE.MeshStandardMaterial({ color: CY, emissive: CY, emissiveIntensity: 0.5, roughness: 0.6, fog: false }));
  const matPk = mat(new THREE.MeshStandardMaterial({ color: PK, emissive: PK, emissiveIntensity: 1.8, roughness: 0.5, fog: false }));
  const matDarker = mat(new THREE.MeshStandardMaterial({ color: DARKER, roughness: 0.9, metalness: 0.02, fog: false }));
  const matCrownTip = mat(new THREE.MeshStandardMaterial({ color: CY, emissive: CY, emissiveIntensity: 1.4, roughness: 0.5, fog: false }));
  const matSweep = mat(new THREE.MeshBasicMaterial({ color: WARM2, fog: false, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
  const matGlint = mat(new THREE.MeshStandardMaterial({ color: WARM2, emissive: WARM2, emissiveIntensity: 2.2, roughness: 0.4, fog: false }));
  const matCrew = mat(new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.8, metalness: 0.02, fog: false }));

  // worm#181 (I4) weather-bay response materials (tower-scoped surfaces only).
  const matLamp = mat(new THREE.MeshStandardMaterial({ color: WARM2, emissive: WARM2, emissiveIntensity: 2.2, roughness: 0.4, fog: false }));
  const matStay = mat(new THREE.MeshStandardMaterial({ color: WSTEEL2, roughness: 0.55, metalness: 0.18, fog: false }));
  const matBrace = mat(new THREE.MeshStandardMaterial({ color: WARM, emissive: WARM, emissiveIntensity: 0.75, roughness: 0.6, fog: false }));
  const matSign = mat(new THREE.MeshStandardMaterial({ color: PK, emissive: PK, emissiveIntensity: 1.3, roughness: 0.5, fog: false }));
  const matArrival = mat(new THREE.MeshStandardMaterial({ color: WSTEEL2, roughness: 0.8, metalness: 0.02, fog: false }));
  const matSheeting = mat(new THREE.MeshBasicMaterial({ color: CY, fog: false, transparent: true, opacity: 0.34, depthWrite: false }));
  const matSnow = mat(new THREE.MeshStandardMaterial({ color: "#e8eefc", roughness: 0.95, metalness: 0.0, fog: false, transparent: false }));
  const matHot = mat(new THREE.MeshStandardMaterial({ color: "#7c2d12", emissive: "#f97316", emissiveIntensity: 1.1, roughness: 0.6, fog: false, transparent: false }));
  const matQuiet = mat(new THREE.MeshBasicMaterial({ color: PK, fog: false, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }));

  // ---- State -------------------------------------------------------------
  let seq = null;          // pure state machine (lazy: needs art + seed)
  let weather = null;      // worm#181 (I4) weather-bay response machine (lazy)
  let built = false;       // site art + crane constructed from SITE_ART/SITE_CRANE
  let wasActive = false;
  let paneSpots = null, paneRank = null;
  let parts = null;        // mesh handles (lazy)
  let lastAnchor = null;   // {x,y,gy} the group is currently positioned at
  let ghost = 0;           // eased cutaway fade [0,1]
  let ghostApplied = -1;   // last written ghost value (avoids redundant writes)

  const addMesh = (parent, m, sx, sy, sz, x, y, z) => {
    const mesh = new THREE.Mesh(box, m);
    mesh.scale.set(sx, sy, sz);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  };

  /** One-time construction of every site mesh from the art contract + crane. */
  function buildArt(ART) {
    const cA = ART.cores[0], cB = ART.cores[1];
    const P = {};

    // Cores: growing shafts + cap rings.
    P.shaftW = addMesh(group, matSteel, cA.w, 1, cA.d, cA.x, 0, cA.z);
    P.shaftE = addMesh(group, matSteel, cB.w, 1, cB.d, cB.x, 0, cB.z);
    P.capW = addMesh(group, matSteel2, cA.w + 0.06, 0.08, cA.d + 0.06, cA.x, 0, cA.z);
    P.capE = addMesh(group, matSteel2, cB.w + 0.06, 0.08, cB.d + 0.06, cB.x, 0, cB.z);

    // Panes: rank-gated instanced window pool on both core faces.
    const PANE_MAX = 160;
    P.panes = new THREE.InstancedMesh(box, matPane, PANE_MAX);
    P.panes.frustumCulled = false;
    P.panes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    group.add(P.panes);
    paneSpots = [];
    paneRank = [];
    const seed = game.seed | 0;
    for (let ci = 0; ci < 2; ci++) {
      const core = ART.cores[ci];
      const gx = core.w - 0.16, gz = core.d - 0.16;
      const rows = Math.max(1, Math.floor((ART.glazeH - 0.3) / 0.62));
      const faceSgn = [1, -1, -1, 1], faceIsZ = [true, true, false, false]; // +z,-z,-x,+x
      for (let r = 0; r < rows && paneSpots.length < PANE_MAX; r++) {
        const wy = -0.28 + r * 0.62;
        for (let fi = 0; fi < 4; fi++) {
          const sgn = faceSgn[fi], isZ = faceIsZ[fi];
          const along = isZ ? gx : gz;
          const cols = Math.max(1, Math.floor(along / 0.44));
          for (let c = 0; c < cols && paneSpots.length < PANE_MAX; c++) {
            const lat = (c - (cols - 1) / 2) * 0.44;
            const wx = isZ ? core.x + lat : core.x + sgn * (gx / 2 + 0.02);
            const wz = isZ ? core.z + sgn * (gz / 2 + 0.02) : core.z + lat;
            const i = paneSpots.length;
            paneSpots.push({ x: wx, y: wy, z: wz });
            paneRank.push(paneRankOf(seed, i));
            P.panes.setColorAt(i, tmpColor.set((c + r + fi) % 4 === 0 ? WARM2 : WARM));
          }
        }
      }
    }
    if (P.panes.instanceColor) P.panes.instanceColor.needsUpdate = true;
    P.panes.count = 0;

    // Crown: rebar stubs + ring beam + tip light, grown out of the east core.
    P.crown = new THREE.Group();
    P.crown.name = "works-crown";
    group.add(P.crown);
    const stubs = [[-1, -1, 0.55], [1, -1, 0.4], [-1, 1, 0.45], [1, 1, 0.6], [0, 0, 0.35]];
    for (const [ox, oz, hh] of stubs)
      addMesh(P.crown, matSteel2, 0.07, hh, 0.07, ox * (cB.w / 2 - 0.12), hh / 2, oz * (cB.d / 2 - 0.12));
    addMesh(P.crown, matSteel2, cB.w * 0.7, 0.06, 0.06, 0, 0.33, -cB.d / 2 + 0.1);
    P.crownTip = addMesh(P.crown, matCrownTip, 0.1, 0.1, 0.1, 0, 0.67, 0);
    P.crown.visible = false;

    // Span: ONE girder group, posed by the sequence.
    P.span = new THREE.Group();
    P.span.name = "works-span";
    group.add(P.span);
    addMesh(P.span, matSteel, ART.spanLen, ART.girderH, 0.5, 0, 0, 0);
    addMesh(P.span, matSteel2, ART.spanLen, 0.1, 0.62, 0, ART.girderH / 2 + 0.05, 0);
    addMesh(P.span, matWarm, ART.spanLen, 0.09, 0.22, 0, ART.girderH / 2 + 0.145, 0);
    for (const sz of [1, -1])
      addMesh(P.span, matCyan, ART.spanLen, 0.04, 0.04, 0, ART.girderH / 2 + 0.04, sz * 0.29);
    P.span.visible = false;

    // Cable + hook block + hook light: the sequence's ONLY cable/hook.
    P.cable = addMesh(group, matDarker, 0.05, 1, 0.05, 0, 0, 0);
    P.cable.name = "works-cable";
    P.hookBlock = addMesh(group, matDarker, 0.18, 0.14, 0.18, 0, 0, 0);
    P.hookBlock.name = "works-hook";
    P.hookLight = addMesh(group, matPk, 0.16, 0.16, 0.16, 0, 0, 0);
    P.hookLight.name = "works-hook-light";

    // Crew: three figures (body + head instances), mode-driven placement.
    P.crew = new THREE.InstancedMesh(box, matCrew, 6);
    P.crew.name = "works-crew";
    P.crew.frustumCulled = false;
    P.crew.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 3; i++) {
      P.crew.setColorAt(i * 2, tmpColor.set(CREW_BODY));
      P.crew.setColorAt(i * 2 + 1, tmpColor.set(WARM2));
    }
    if (P.crew.instanceColor) P.crew.instanceColor.needsUpdate = true;
    group.add(P.crew);
    P.crew.visible = false;

    // Welding glint + one-shot warm inspection sweep.
    P.glint = addMesh(group, matGlint, 0.12, 0.12, 0.12, 0, 0, 0);
    P.glint.visible = false;
    P.sweep = addMesh(group, matSweep, 0.34, 0.14, 0.34, 0, 0, 0);
    P.sweep.visible = false;

    // Work deck: the early-era scaffold platform.
    P.deck = new THREE.Group();
    P.deck.name = "works-deck";
    P.deck.position.set(0, ART.deckTopY, 0);
    group.add(P.deck);
    addMesh(P.deck, matSteel2, 1.4, 0.1, 0.85, cA.x + 0.35, -0.05, cA.z);
    addMesh(P.deck, matWarm, 0.34, 0.3, 0.12, cA.x + 0.85, 0.15, cA.z + 0.12);
    P.deck.visible = false;

    // ---- worm#181 (I4) weather-bay responses (tower-scoped) ----------------
    P.lamps = new THREE.Group();
    P.lamps.name = "works-lamps";
    for (const [ox, oz] of [[-0.34, -0.3], [0.34, -0.3], [-0.34, 0.3], [0.34, 0.3]])
      addMesh(P.lamps, matLamp, 0.07, 0.18, 0.07, ox, 0.09, oz);
    P.lamps.visible = false;
    group.add(P.lamps);

    P.stays = new THREE.Group();
    P.stays.name = "works-stays";
    addMesh(P.stays, matStay, 0.06, 0.92, 0.06, -0.22, 0.3, 0).rotation.z = 0.5;
    addMesh(P.stays, matStay, 0.06, 0.92, 0.06, 0.22, 0.3, 0).rotation.z = -0.5;
    P.stays.visible = false;
    group.add(P.stays);

    P.brace = new THREE.Group();
    P.brace.name = "works-brace";
    addMesh(P.brace, matBrace, 0.52, 0.06, 0.06, 0, 0.12, 0);
    addMesh(P.brace, matBrace, 0.06, 0.34, 0.06, -0.21, -0.02, 0);
    addMesh(P.brace, matBrace, 0.06, 0.34, 0.06, 0.21, -0.02, 0);
    P.brace.visible = false;
    group.add(P.brace);

    P.sign = new THREE.Group();
    P.sign.name = "works-sign";
    addMesh(P.sign, matSteel2, 0.05, 0.42, 0.05, 0, 0.21, 0);
    P.signBoard = addMesh(P.sign, matSign, 0.3, 0.16, 0.04, 0.12, 0.44, 0);
    P.sign.visible = false;
    group.add(P.sign);

    P.sheeting = addMesh(group, matSheeting, 1.05, 0.95, 1.05, 0, 0, 0);
    P.sheeting.name = "works-sheeting";
    P.sheeting.visible = false;

    P.snowCap = addMesh(group, matSnow, 1.15, 0.1, 1.15, 0, 0, 0);
    P.snowCap.name = "works-snow-cap";
    P.snowCap.visible = false;

    P.hotShield = addMesh(group, matHot, 0.95, 0.16, 0.95, 0, 0, 0);
    P.hotShield.name = "works-hot-shield";
    P.hotShield.visible = false;

    P.quietSweep = addMesh(group, matQuiet, 0.8, 0.08, 0.8, 0, 0, 0);
    P.quietSweep.name = "works-quiet-sweep";
    P.quietSweep.visible = false;

    P.arrival = new THREE.Group();
    P.arrival.name = "works-arrival";
    P.arrival.visible = false;
    group.add(P.arrival);
    P.arrivalSafe = addMesh(P.arrival, matArrival, 0.08, 1.1, 0.08, 0, 0.55, 0);
    P.arrivalSafe.name = "works-arrival-safe";
    P.arrivalSafe.visible = false;
    P.arrivalSplice = addMesh(P.arrival, matArrival, 0.5, 0.07, 0.07, 0, 0.22, 0);
    P.arrivalSplice.name = "works-arrival-splice";
    P.arrivalSplice.rotation.z = 0.78;
    P.arrivalSplice.visible = false;

    // ---- Construction crane (static art the site owns) ---------------------
    // Arena's crane is static decor that is NOT in `cityWorks.meshes` (it stays
    // visible while the sequence animates the span) and is never built in
    // Sandbox — so this rig builds its own copy. Always part of the group
    // (visible whenever the group is); the sequence's cable/hook hang from its
    // jib (cableTopY), giving "exactly one cable / one hook on site".
    for (const part of SITE_CRANE) {
      const m = part.mat === "darker" ? matDarker : matSteel;
      const mesh = addMesh(group, m, part.sx, part.sy, part.sz, part.x, part.y, part.z);
      mesh.name = part.name;
    }

    parts = P;
  }

  // ---- Window binding: place the art centroid on the world anchor ----------
  // Scene coords are absolute (cell x -> scene x - cx, cell y -> scene z - cz),
  // so a fixed world anchor maps to a fixed group position. The site never
  // follows the camera or the worm.
  function positionAt(anchor) {
    group.position.set(anchor.x - cx - SITE_CENTROID.x, anchor.gy, anchor.y - cz - SITE_CENTROID.z);
  }

  // ---- Crew placement (grounded always: deck, ground or the girder top) ----
  function crewSpots(s, ART) {
    if (s.crewMode === "off") return null;
    const spots = [];
    if (s.crewMode === "shelter") {
      for (let i = 0; i < 3; i++)
        spots.push({ x: ART.cores[0].x - 0.75 + i * 0.28, y: ART.coreBase, z: ART.cores[0].z + 0.55, crouch: true, wave: false });
      return spots;
    }
    if (s.crewMode === "lift") {
      spots.push({ x: ART.yard.x - 0.55, y: ART.coreBase, z: ART.yard.z + 0.15, crouch: false, wave: true });
      spots.push({ x: s.span.x - 0.55, y: s.span.y + ART.girderH / 2, z: s.span.z, crouch: false, wave: false });
      spots.push({ x: s.span.x + 0.55, y: s.span.y + ART.girderH / 2, z: s.span.z, crouch: false, wave: false });
      return spots;
    }
    const baseY = s.deck > 0.5 ? ART.deckTopY : ART.coreBase;
    spots.push({ x: ART.cores[0].x + 0.15, y: baseY, z: ART.cores[0].z + 0.1, crouch: false, wave: false });
    spots.push({ x: ART.cores[0].x + 0.62, y: baseY, z: ART.cores[0].z - 0.18, crouch: false, wave: false });
    if (s.seatConfirmed) {
      spots.push({
        x: s.span.x + Math.sin(s.beatPhase * Math.PI * 2) * ART.spanLen * 0.3,
        y: s.span.y + ART.girderH / 2, z: s.span.z, crouch: false, wave: false,
      });
    } else {
      spots.push({ x: ART.yard.x - 0.3, y: ART.coreBase, z: ART.yard.z - 0.35, crouch: false, wave: false });
    }
    return spots;
  }

  function glintPos(bay, s, ART) {
    const hA = s.coreH.a, hB = s.coreH.b;
    const cA = ART.cores[0], cB = ART.cores[1];
    switch (bay) {
      case "WORK_DECK": return [ART.yard.x, ART.coreBase + 0.15, ART.yard.z];
      case "CORE_WEST": return [cA.x, ART.coreBase + hA + 0.15, cA.z];
      case "CORE_EAST": return [cB.x, ART.coreBase + hB + 0.15, cB.z];
      case "BRIDGE_SPAN": return [s.span.x, s.span.y + 0.3, s.span.z];
      case "GLAZING": return [cA.x + cA.w / 2 + 0.05, ART.coreBase + ART.glazeH * 0.6, cA.z];
      case "CROWN": return [cB.x, ART.coreBase + hB + 0.75, cB.z];
      default: return null;
    }
  }

  function baySurfacePos(bay, s, ART) {
    const hA = s.coreH.a, hB = s.coreH.b;
    const cA = ART.cores[0], cB = ART.cores[1];
    switch (bay) {
      case "WORK_DECK": return [ART.yard.x, ART.coreBase + 0.12, ART.yard.z];
      case "CORE_WEST": return [cA.x, ART.coreBase + hA + 0.05, cA.z];
      case "CORE_EAST": return [cB.x, ART.coreBase + hB + 0.05, cB.z];
      case "BRIDGE_SPAN": return [s.span.x, s.span.y + ART.girderH / 2 + 0.09, s.span.z];
      case "GLAZING": return [cA.x + cA.w / 2 + 0.32, ART.coreBase + ART.glazeH * 0.6, cA.z];
      case "CROWN": return [cB.x, ART.coreBase + hB + 0.72, cB.z];
      default: return null;
    }
  }

  // ---- Per-frame application (mirror of the Arena rig; SITE_ART contract) --
  function applySample(s, ART) {
    const P = parts;
    const cA = ART.cores[0], cB = ART.cores[1];

    const hA = s.coreH.a, hB = s.coreH.b;
    P.shaftW.visible = hA > 0.05; P.capW.visible = P.shaftW.visible;
    P.shaftE.visible = hB > 0.05; P.capE.visible = P.shaftE.visible;
    if (P.shaftW.visible) {
      P.shaftW.scale.set(cA.w, hA, cA.d); P.shaftW.position.set(cA.x, ART.coreBase + hA / 2, cA.z);
      P.capW.position.set(cA.x, ART.coreBase + hA + 0.04, cA.z);
    }
    if (P.shaftE.visible) {
      P.shaftE.scale.set(cB.w, hB, cB.d); P.shaftE.position.set(cB.x, ART.coreBase + hB / 2, cB.z);
      P.capE.position.set(cB.x, ART.coreBase + hB + 0.04, cB.z);
    }

    let pi = 0;
    for (let i = 0; i < paneSpots.length; i++) {
      if (paneRank[i] >= s.glaze) continue;
      const p = paneSpots[i];
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(0.16);
      dummy.updateMatrix();
      P.panes.setMatrixAt(pi++, dummy.matrix);
    }
    P.panes.count = pi;
    P.panes.instanceMatrix.needsUpdate = true;

    P.crown.visible = s.crown > 0.02;
    if (P.crown.visible) {
      P.crown.position.set(cB.x, ART.coreBase + hB, cB.z);
      P.crown.scale.set(1, Math.max(0.001, s.crown), 1);
      matCrownTip.emissiveIntensity = 1.4 * (0.75 + 0.25 * Math.sin(s.sparkPhase * Math.PI * 2));
    }

    P.span.visible = s.stageIdx >= 2 || s.seatConfirmed;
    if (P.span.visible) {
      P.span.position.set(s.span.x, s.span.y, s.span.z);
      P.span.rotation.z = s.span.tilt;
    }

    const k = s.slack;
    const cabX = s.span.x + (ART.hookRest.x - s.span.x) * k;
    const cabZ = s.span.z + (ART.hookRest.z - s.span.z) * k;
    const len = Math.max(0.06, ART.cableTopY - s.cableBottom);
    P.cable.scale.set(0.05, len, 0.05);
    P.cable.position.set(cabX, ART.cableTopY - len / 2, cabZ);
    const sway = k > 0.5 ? 0.02 * Math.sin(s.swayPhase * Math.PI * 2) : 0;
    P.hookBlock.position.set(cabX + sway, s.cableBottom - 0.07, cabZ);
    P.hookLight.position.set(cabX + sway, s.cableBottom - 0.17, cabZ);
    matPk.emissiveIntensity = 0.7 + 1.3 * s.hookLight;

    const spots = crewSpots(s, ART);
    P.crew.visible = Boolean(spots);
    if (spots) {
      for (let i = 0; i < 3; i++) {
        const p = spots[i];
        const bob = p.crouch ? 0 : 0.02 * Math.sin((s.beatPhase + i * 0.33) * Math.PI * 2);
        const bodyH = p.crouch ? 0.2 : 0.34;
        dummy.position.set(p.x, p.y + bodyH / 2 + bob * 0.5, p.z);
        dummy.rotation.set(0, p.wave ? 0.3 * Math.sin(s.beatPhase * Math.PI * 4) : 0,
          p.wave ? 0.22 * Math.sin(s.beatPhase * Math.PI * 4) : 0);
        dummy.scale.set(0.14, bodyH, 0.14);
        dummy.updateMatrix();
        P.crew.setMatrixAt(i * 2, dummy.matrix);
        dummy.position.set(p.x, p.y + bodyH + 0.06 + bob, p.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(0.11);
        dummy.updateMatrix();
        P.crew.setMatrixAt(i * 2 + 1, dummy.matrix);
      }
      P.crew.instanceMatrix.needsUpdate = true;
    }

    if (s.glintBay && s.phase === "WORKING") {
      const gp = glintPos(s.glintBay, s, ART);
      if (gp) {
        P.glint.visible = true;
        P.glint.position.set(gp[0], gp[1], gp[2]);
        const fl = 0.5 + 0.5 * Math.sin(s.sparkPhase * Math.PI * 6);
        matGlint.emissiveIntensity = 1.2 + 1.6 * fl;
        P.glint.scale.setScalar(0.09 + 0.06 * fl);
      } else P.glint.visible = false;
    } else P.glint.visible = false;

    if (s.sweep.fired) {
      P.sweep.visible = true;
      P.sweep.position.set(s.span.x, s.span.y + ART.girderH / 2 + 0.22, s.span.z);
      if (s.sweep.mode === "static") {
        matSweep.opacity = 0.55;
      } else if (s.sweep.progress >= 1) {
        matSweep.opacity = 0.35;
      } else {
        matSweep.opacity = 0.9;
        const half = ART.spanLen / 2;
        P.sweep.position.x = s.span.x - half + 2 * half * s.sweep.progress;
      }
    } else P.sweep.visible = false;

    P.deck.visible = s.deck > 0.02;
    if (P.deck.visible) P.deck.scale.set(1, Math.max(0.001, s.deck), 1);
  }

  function applyWeather(w, s, ART) {
    const P = parts;
    if (!P) return;

    if (!w.active) {
      P.lamps.visible = false;
      P.stays.visible = false;
      P.brace.visible = false;
      P.sign.visible = false;
      P.arrival.visible = false;
      P.sheeting.visible = false;
      P.snowCap.visible = false;
      P.hotShield.visible = false;
      P.quietSweep.visible = false;
      matWarm.emissiveIntensity = 1.8;
      return;
    }

    const shutdown = w.shutdown;
    const kStow = Math.max(s.slack, shutdown);
    const cabX = s.span.x + (ART.hookRest.x - s.span.x) * kStow;
    const cabZ = s.span.z + (ART.hookRest.z - s.span.z) * kStow;
    const stowY = ART.hookRest.y + (s.cableBottom - ART.hookRest.y) * (1 - shutdown);
    const len = Math.max(0.06, ART.cableTopY - stowY);
    P.cable.scale.set(0.05, len, 0.05);
    P.cable.position.set(cabX, ART.cableTopY - len / 2, cabZ);
    const sway = kStow > 0.5 && shutdown < 0.5 ? 0.02 * Math.sin(s.swayPhase * Math.PI * 2) : 0;
    P.hookBlock.position.set(cabX + sway, stowY - 0.07, cabZ);
    P.hookLight.position.set(cabX + sway, stowY - 0.17, cabZ);
    matPk.emissiveIntensity = 0.7 + 1.3 * s.hookLight;

    const lit = w.bayLight;
    matWarm.emissiveIntensity = lit < 0.999 ? 1.8 * (0.1 + 0.9 * lit) : 1.8;

    const bp = w.bay ? glintPos(w.bay, s, ART) : null;
    const scarBay = w.brace.bay || w.bay;

    P.lamps.visible = w.lamps > 0.02 && Boolean(bp);
    if (P.lamps.visible) {
      P.lamps.position.set(bp[0], bp[1] - 0.1, bp[2]);
      P.lamps.scale.setScalar(0.6 + 0.4 * w.lamps);
      matLamp.emissiveIntensity = 2.2 * w.lamps;
    }

    P.stays.visible = w.stays > 0.02;
    if (P.stays.visible) {
      const sp = w.stayBay ? glintPos(w.stayBay, s, ART) : null;
      if (sp) {
        P.stays.position.set(sp[0], sp[1] - 0.35, sp[2]);
        P.stays.scale.set(1, Math.max(0.001, w.stays), 1);
      } else P.stays.visible = false;
    }

    P.brace.visible = w.brace.visible;
    if (P.brace.visible) {
      const braceBay = w.brace.bay || w.bay;
      const cp = braceBay ? baySurfacePos(braceBay, s, ART) : null;
      if (cp) {
        P.brace.position.set(cp[0], cp[1] + 0.22, cp[2]);
        P.brace.rotation.y = ((w.brace.seed % 1024) / 1024) * (Math.PI / 2);
      } else P.brace.visible = false;
    }

    const st = w.signTrial;
    P.sign.visible = st.state !== "idle";
    if (P.sign.visible) {
      const signBay = st.state === "misrouted" ? (st.wrongBay || st.bay) : (st.bay || st.wrongBay);
      const gp = signBay ? glintPos(signBay, s, ART) : null;
      if (gp) {
        P.sign.position.set(gp[0], gp[1] - 0.25, gp[2]);
        P.signBoard.rotation.z = st.tilt * 0.6;
        matSign.emissiveIntensity = st.state === "delivered" ? 1.6 : 1.0 + 0.6 * (1 - st.tilt);
      } else P.sign.visible = false;
    }

    const arr = w.arrival;
    const hasRole = arr.fired && arr.kind !== "BRACE_ONLY";
    P.arrival.visible = hasRole;
    if (hasRole) {
      const end = (scarBay && baySurfacePos(scarBay, s, ART)) || (ART.yard ? [ART.yard.x, ART.coreBase, ART.yard.z] : null);
      if (end && ART.yard) {
        const t = arr.progress;
        P.arrival.position.set(end[0], end[1] + 0.12, end[2]);
        P.arrival.scale.set(1, Math.max(0.001, t), 1);
        P.arrivalSafe.visible = arr.kind === "SAFETY_LINE";
        P.arrivalSplice.visible = arr.kind === "DIAGONAL_SPLICE";
        P.arrivalSafe.material.color.set(arr.kind === "SAFETY_LINE" ? WARM2 : WSTEEL2);
      } else P.arrival.visible = false;
    }

    P.sheeting.visible = w.sheeting > 0.02;
    if (P.sheeting.visible) {
      const sp = baySurfacePos(w.bay, s, ART);
      if (sp) {
        P.sheeting.position.set(sp[0], sp[1], sp[2]);
        P.sheeting.scale.set(1, Math.max(0.001, w.sheeting), 1);
        matSheeting.opacity = 0.12 + 0.26 * w.sheeting;
      } else P.sheeting.visible = false;
    }

    P.snowCap.visible = w.snowCap > 0.02;
    if (P.snowCap.visible) {
      const sp = baySurfacePos(w.bay, s, ART);
      if (sp) {
        P.snowCap.position.set(sp[0], sp[1] + 0.06, sp[2]);
        P.snowCap.scale.set(1, Math.max(0.001, w.snowCap), 1);
      } else P.snowCap.visible = false;
    }

    P.hotShield.visible = w.hotCover > 0.02;
    if (P.hotShield.visible) {
      const sp = baySurfacePos(w.bay, s, ART);
      if (sp) {
        P.hotShield.position.set(sp[0], sp[1] + 0.05, sp[2]);
        P.hotShield.scale.set(1, Math.max(0.001, w.hotCover), 1);
        matHot.emissiveIntensity = 0.5 + 0.9 * w.hotCover;
      } else P.hotShield.visible = false;
    }

    const qs = w.quietSweep;
    P.quietSweep.visible = qs.fired;
    if (P.quietSweep.visible) {
      const sp = baySurfacePos(w.bay, s, ART);
      if (sp) {
        P.quietSweep.position.set(sp[0] - 0.5 + qs.progress, sp[1] + 0.1, sp[2]);
        matQuiet.opacity = qs.progress >= 1 ? 0.22 : 0.3 + 0.25 * qs.progress;
      } else P.quietSweep.visible = false;
    }
  }

  // ---- Cutaway fade (existing policy: tall structure see-through) ----------
  // Opaque structural/cover materials fade when the cutaway policy asks (worm
  // under/overlapping the site, or the camera-to-worm ray crosses it). Emissive
  // accents (bay light, beacon, hook, crown tip, glint, lamps, sign) and the
  // additive sweeps stay lit — only the solid structure fades. matPane (small
  // windows) is left alone; the shafts/crane/crew carry the fade.
  function structuralMats() {
    return [matSteel, matSteel2, matDarker, matCrew, matStay, matBrace, matArrival, matSnow, matHot];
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
  function retire() {
    if (!wasActive) return;
    wasActive = false;
    if (seq) { seq.reset(); seq = null; }
    if (weather) { weather.reset(); weather = null; }
    group.visible = false;
    matWarm.emissiveIntensity = 1.8;
    if (parts) {
      parts.span.visible = false;
      parts.crew.visible = false;
      parts.glint.visible = false;
      parts.sweep.visible = false;
      parts.crown.visible = false;
      parts.deck.visible = false;
      parts.lamps.visible = false;
      parts.stays.visible = false;
      parts.brace.visible = false;
      parts.sign.visible = false;
      parts.arrival.visible = false;
      parts.sheeting.visible = false;
      parts.snowCap.visible = false;
      parts.hotShield.visible = false;
      parts.quietSweep.visible = false;
      if (parts.panes) parts.panes.count = 0;
    }
    if (ghost !== 0) { ghost = 0; ghostApplied = -1; applyGhost(0); }
  }

  // ---- Public surface -------------------------------------------------------
  /**
   * @param {number} dt seconds since the last frame
   * @param {number} ts renderer clock (ms) — the ONLY clock this rig reads
   * @param {CyberSiteState} state anchor + cutaway request from the renderer
   */
  function update(dt, ts, state) {
    const lv = game.landmarkView;
    const pose = lv && typeof lv.pose === "function" ? lv.pose() : null;
    const anchor = state && state.anchor;
    const on = Boolean(game.sandbox && game.env && game.env.theme === "CYBER"
      && isCyberSiteArch(game.arch) && anchor && pose);
    if (!on) { retire(); return; }
    if (!built) {
      buildArt(SITE_ART);
      built = true;
    }
    // Generation change (seed / arch / window re-origin): re-place at the new
    // anchor and drop the machines so the new site snaps fresh (never replays
    // the previous site's beats). A return to the SAME anchor keeps the state.
    if (!lastAnchor || lastAnchor.x !== anchor.x || lastAnchor.y !== anchor.y || lastAnchor.gy !== anchor.gy) {
      positionAt(anchor);
      lastAnchor = anchor;
      if (seq) { seq.reset(); seq = null; }
      if (weather) { weather.reset(); weather = null; }
      if (ghost !== 0) { ghost = 0; ghostApplied = -1; applyGhost(0); }
    }
    if (!seq) {
      seq = createWorksSequence({
        seed: game.seed | 0,
        geometry: SITE_ART,
        reducedMotion: reducedMotion || (() => false),
      });
    }
    if (!weather) {
      weather = createWorksWeather({ seed: game.seed | 0, reducedMotion: reducedMotion || (() => false) });
    }
    wasActive = true;
    seq.observe(pose, ts);
    weather.observePose(pose, ts);
    weather.observeLocalWeather(game.env && game.env.weather, ts);
    const s = seq.sample(ts);
    const w = weather.sample(ts);
    group.visible = true;
    applySample(s, SITE_ART);
    applyWeather(w, s, SITE_ART);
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
    if (weather) { weather.reset(); weather = null; }
    for (const m of mats) { if (m && typeof m.dispose === "function") m.dispose(); }
    mats.length = 0;
    parts = null;
    paneSpots = null;
    paneRank = null;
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
      paneCount: parts ? parts.panes.count : 0,
      meshCensus: parts ? {
        visibleMeshes: countVisible(group),
        lamps: parts.lamps.visible,
        stays: parts.stays.visible,
        brace: parts.brace.visible,
        sign: parts.sign.visible,
        arrival: parts.arrival.visible,
        sheeting: parts.sheeting.visible,
        snowCap: parts.snowCap.visible,
        hotShield: parts.hotShield.visible,
        quietSweep: parts.quietSweep.visible,
      } : null,
      seq: seq ? seq.debug() : null,
      weather: weather ? weather.debug() : null,
    };
  }

  return { group, mats, update, hide, reset, dispose, debug };
}