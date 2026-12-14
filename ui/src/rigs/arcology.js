// CYBER arcology landmark rig (worm#264 P1 massing / worm#265 P2 authored
// landmark).
//
// "Author the approved neon arcology and unfinished crown as a full-canvas
// background landmark." The approved P1 massing study rendered as the
// scenic landmark — a dominant stepped central spire, offset lower wings +
// side towers, structural voids, completed versus skeletal sections and two
// tower cranes — now extended with the P2 deck-and-aerial family (rear
// terrace, cap-mounted framing towers, background spire, elevated connection
// + vehicle motif),
// authored from the pure ARC_PARTS contract (src/arcology.js). Separate
// ownership, mirroring the #182 landmark-site rig: its own group /
// materials / instanced bays, never sharing state with the Arena worksite
// rigs (#169/#179) or the landmark-site rig (#182). The accepted small
// Night Shift worksite stays exactly as it is.
//
// Visibility policy (documented per the issue):
//   * ARENA   — fixed horizon backdrop (ARC_ARENA placement; never follows the
//     camera). Gated on the CYBER theme + resolved CYBER arch.
//   * SANDBOX — ONE reproducible world anchor per (theme, seed, arch) from
//     findArcologySite, window-gated by the renderer through the same
//     streamed-window check the story lane uses. The anchor is a RENDERER-ONLY
//     placement: the rig never moves it, it never follows the worm or camera.
//
// Staging: the renderer supplies `stage` ("early" | "active" |
// "near-complete", default "near-complete") — a presentation choice for the
// stills, not server state. Monotone growth: the active group (stage-1) and
// the near-complete group (stage-2) toggle with the pose, and the bay pool's
// lit count tiers with it (prefix sums over the tier-ordered faces — the
// instance buffers are written once). Every pose keeps the crown skeletal
// (visibly under construction).
//
// SCENERY ONLY: no worm interaction in either direction (no collision, sensor,
// path, scoring, hazard, terrain or progress input). The world owns progress;
// this rig only renders the massing at its placement. The cutaway fade is the
// existing tall-structure policy applied to the massing AABB — a request the
// renderer computes; the rig never reads the worm itself.
//
// Clock discipline: no animation in a massing study — the rig is static; the
// only eased value is the cutaway ghost (reduced motion snaps it). Every
// timestamp is the renderer's injected `ts`; no system RNG here either.
import {
  ARC_PARTS, ARC_MATS, ARC_BAY_FACES, ARC_BAY_MAX, ARC_STAGES, ARC_PLINTH_H,
  ARC_ARENA, ARC_ARENA_GROUND_Y, arcologyArtBounds, isCyberArcologyArch,
} from "../arcology.js";

// Bay palette (parity with the ARC_MATS cyan/magenta accent tones — owner
// palette directive 2026-12-13: steady-state lights are cyan + magenta).
const BAY_CY = "#22d3ee", BAY_PK = "#f472b6";
/** Bay grid pitch + lit fraction (deterministic; ~145 bays across 10
 *  tier-ordered faces — 85 early / 136 active / 145 near-complete). */
const BAY_PITCH_X = 0.9, BAY_PITCH_Y = 1.15, BAY_LIT = 0.45;

/** Deterministic [0,1) rank for bay lighting (splitmix64-style mix). */
function bayRankOf(seed, i) {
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
 * @typedef {object} ArcologyState
 * @property {"arena"|"sandbox"} mode placement mode the renderer resolved
 * @property {{x:number,y:number,gy:number}|null} anchor sandbox world anchor
 *   cell (null in arena mode / when inactive)
 * @property {boolean} cut true when the cutaway policy wants the massing faded
 * @property {string} stage "early" | "active" | "near-complete" (default
 *   near-complete; unknown values fall back)
 */

/**
 * Build the arcology massing rig (Arena backdrop + Sandbox anchored landmark).
 * @param {any} THREE the renderer's THREE namespace
 * @param {{box:any, dummy:any, scene:any, game:any, tmpColor:any,
 *   reducedMotion:() => boolean, cx:number, cz:number}} ctx shared renderer ctx
 *   (cx/cz are the grid-centre constants the sandbox scene coords key off)
 */
export function createArcologyRig(THREE, ctx) {
  const { box, dummy, scene, game, tmpColor, reducedMotion, cx, cz } = ctx;

  const group = new THREE.Group();
  group.name = "cyber-arcology";
  group.visible = false;
  scene.add(group);
  const mats = [];
  const mat = (m) => { mats.push(m); return m; };

  // ---- Materials (owned by this rig; disposed by dispose()) ----------------
  // One material per ARC_MATS contract key. fog:false matches the landmark
  // rigs — the massing is the spectacle and must read through the night fog
  // instead of dissolving into it.
  const matBy = {};
  for (const [name, spec] of Object.entries(ARC_MATS)) {
    matBy[name] = mat(new THREE.MeshStandardMaterial({
      color: spec.color,
      roughness: spec.rough,
      metalness: spec.metal,
      emissive: spec.emissive || "#000000",
      emissiveIntensity: spec.ei || 0,
      fog: false,
    }));
  }
  // Occupied bays: unlit, instance-coloured (the cyan/magenta lit windows).
  const matBay = mat(new THREE.MeshBasicMaterial({ fog: false }));

  // ---- State -------------------------------------------------------------
  let built = false;        // art constructed from ARC_PARTS (lazy)
  let wasActive = false;
  let parts = null;         // { active: Group, near: Group, bays: InstancedMesh, tierPrefix: number[] }
  let lastAnchor = null;    // {mode, x, y, gy} the group is currently placed at
  let lastStage = null;
  let ghost = 0;            // eased cutaway fade [0,1]
  let ghostApplied = -1;    // last written ghost value (avoids redundant writes)

  const addMesh = (parent, m, p) => {
    const mesh = new THREE.Mesh(box, m);
    mesh.scale.set(p.sx, p.sy, p.sz);
    // yBase is the part's BOTTOM face; the unit box centres at +sy/2.
    mesh.position.set(p.x, p.yBase + p.sy / 2, p.z);
    if (p.rz) mesh.rotation.z = p.rz;
    if (p.ry) mesh.rotation.y = p.ry;   // P2 faceted corner panels
    mesh.name = p.id;
    parent.add(mesh);
    return mesh;
  };

  /** One-time construction of every massing mesh + the instanced bay pool. */
  function buildArt() {
    const P = {};
    // Staged additions live in their own toggleable groups (monotone growth:
    // each pose is a strict superset of the previous one).
    P.active = new THREE.Group();
    P.active.name = "arcology-active";
    group.add(P.active);
    P.near = new THREE.Group();
    P.near.name = "arcology-near";
    group.add(P.near);
    for (const p of ARC_PARTS) {
      const parent = p.stage === 0 ? group : p.stage === 1 ? P.active : P.near;
      addMesh(parent, matBy[p.mat], p);
    }

    // Occupied bays: deterministic instanced sampling of the authored faces.
    // The contract faces are z-oriented (bands run along x); column pitch 0.9
    // keeps bays clear of the 0.45-wide neon band strips by construction (bands
    // sit between columns); lighting is a seeded rank, never a system RNG.
    // Capacity ARC_BAY_MAX is a safety net (~145 land). Faces are TIER-ORDERED
    // (contract), so tierPrefix[t] = the lit count once every face up to tier
    // t is filled — the per-pose stage only moves InstancedMesh.count, the
    // buffers are written exactly once.
    P.bays = new THREE.InstancedMesh(box, matBay, ARC_BAY_MAX);
    P.bays.name = "arcology-bays";
    P.bays.frustumCulled = false;
    group.add(P.bays);
    const seed = game.seed | 0;
    let n = 0;
    const tierPrefix = [];
    for (const f of ARC_BAY_FACES) {
      if (n >= ARC_BAY_MAX) break;
      const sgn = f.face === "+z" ? 1 : -1;
      const cols = Math.max(1, Math.floor((2 * f.half - 0.2) / BAY_PITCH_X) + 1);
      const rows = Math.max(1, Math.floor((f.y1 - f.y0 - 0.2) / BAY_PITCH_Y) + 1);
      for (let r = 0; r < rows && n < ARC_BAY_MAX; r++) {
        const wy = f.y0 + 0.35 + r * BAY_PITCH_Y;
        for (let c = 0; c < cols && n < ARC_BAY_MAX; c++) {
          const i = n;
          const lat = (c - (cols - 1) / 2) * BAY_PITCH_X;
          const wx = f.x + lat;
          const wz = f.z + sgn * 0.02;
          dummy.position.set(wx, wy, wz);
          dummy.rotation.set(0, 0, 0);
          // Bay plate: 0.34 wide, 0.5 tall, 0.08 deep (proud of the face).
          dummy.scale.set(0.34, 0.5, 0.08);
          dummy.updateMatrix();
          P.bays.setMatrixAt(n, dummy.matrix);
          P.bays.setColorAt(n, tmpColor.set(bayRankOf(seed, i) < 0.3 ? BAY_PK : BAY_CY));
          n++;
        }
      }
      tierPrefix[f.tier ?? 0] = n;   // prefix over the tier-ordered faces
    }
    if (P.bays.instanceColor) P.bays.instanceColor.needsUpdate = true;
    P.bays.count = n;
    P.tierPrefix = tierPrefix;
    parts = P;
  }

  /** Lit bay count for a pose tier (faces are tier-ordered; a tier with no
   *  faces of its own inherits the highest prefix at or below it). */
  function bayCountFor(tierIdx) {
    const tp = parts ? parts.tierPrefix : null;
    if (!tp) return 0;
    for (let t = tierIdx; t >= 0; t--) {
      if (Number.isFinite(tp[t])) return tp[t];
    }
    return 0;
  }

  /** Place the group for the current mode/anchor (arena fixed vs sandbox). */
  function place(mode, anchor) {
    if (mode === "arena") {
      group.position.set(ARC_ARENA.x, ARC_ARENA_GROUND_Y + ARC_PLINTH_H, ARC_ARENA.z);
      group.rotation.y = ARC_ARENA.rotY;
      lastAnchor = { mode: "arena", x: null, y: null, gy: null };
    } else {
      group.position.set(anchor.x - cx, anchor.gy + ARC_PLINTH_H, anchor.y - cz);
      group.rotation.y = 0;
      lastAnchor = { mode: "sandbox", x: anchor.x, y: anchor.y, gy: anchor.gy };
    }
  }

  function applyStage(stage) {
    if (parts) {
      const idx = ARC_STAGES.indexOf(stage);
      parts.active.visible = idx >= 1;
      parts.near.visible = idx >= 2;
      parts.bays.count = bayCountFor(idx);
    }
    lastStage = stage;
  }

  // ---- Cutaway fade (existing tall-structure policy, massing AABB) ---------
  // Opaque structural mats fade when the renderer's cutaway policy asks (worm
  // overlapping the footprint or the camera-to-worm ray crossing the bounds).
  // Emissive accents (bands, seams, bays, beacon) stay lit — only the solid
  // structure fades.
  function structuralMats() {
    return [matBy.podium, matBy.navy, matBy.navy2, matBy.darker, matBy.steel,
      matBy.steel2, matBy.brass, matBy.teal];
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

  // ---- Retire: drop activation state so nothing references stale placement --
  function retire() {
    if (!wasActive) return;
    wasActive = false;
    group.visible = false;
    if (parts) { parts.active.visible = false; parts.near.visible = false; }
    if (ghost !== 0) { ghost = 0; ghostApplied = -1; applyGhost(0); }
  }

  // ---- Public surface -------------------------------------------------------
  /**
   * @param {number} dt seconds since the last frame
   * @param {number} ts renderer clock (ms) — the ONLY clock this rig reads
   * @param {ArcologyState} state mode + anchor + cutaway + stage from renderer
   */
  function update(dt, ts, state) {
    const mode = state && state.mode;
    const anchor = state && state.anchor;
    // Self-gating: CYBER theme + resolved CYBER arch + mode consistency +
    // (sandbox: a real anchor). The renderer resolves the mode from the world
    // state; the rig re-checks it so a mis-wired frame can never leak the
    // massing into the wrong mode.
    const on = Boolean(
      game.env && game.env.theme === "CYBER"
      && isCyberArcologyArch(game.arch)
      && ((mode === "arena" && !game.sandbox) || (mode === "sandbox" && game.sandbox && anchor)),
    );
    if (!on) { retire(); return; }
    if (!built) {
      buildArt();
      built = true;
    }
    const stage = ARC_STAGES.includes(state.stage) ? state.stage : "near-complete";
    // Placement change (mode / anchor / generation): re-place + snap the ghost.
    // A return to the SAME placement keeps the state (no rebuild churn).
    const anchorKey = anchor ? `${anchor.x},${anchor.y},${anchor.gy}` : "";
    if (!lastAnchor || lastAnchor.mode !== mode || lastAnchor.stageKey !== anchorKey) {
      place(mode, anchor);
      lastAnchor.stageKey = anchorKey;
      if (ghost !== 0) { ghost = 0; ghostApplied = -1; applyGhost(0); }
    }
    // Idempotent every frame: also restores the near group's visibility after
    // a retire() hid it (re-activation at the same placement re-shows it).
    applyStage(stage);
    wasActive = true;
    group.visible = true;
    // Cutaway fade, eased (reduced motion snaps instantly).
    const target = state.cut ? 1 : 0;
    const rm = reducedMotion && reducedMotion();
    const rate = rm ? 1 : Math.min(1, dt * 6);
    ghost += (target - ghost) * rate;
    if (Math.abs(ghost - ghostApplied) > 0.004) { applyGhost(ghost); ghostApplied = ghost; }
  }

  /** Explicit hide (window eviction / theme retire): drop activation state. */
  function hide() {
    retire();
  }

  /** Drop all state + the cached placement (world switch / generation reset). */
  function reset() {
    wasActive = true;   // force the retire path regardless of the guard
    retire();
    wasActive = false;
    lastAnchor = null;
    lastStage = null;
  }

  /** Explicit dispose: remove from the scene + free the rig-owned materials.
   *  The shared `box` geometry is NEVER disposed (other rigs own it). */
  function dispose() {
    scene.remove(group);
    for (const m of mats) { if (m && typeof m.dispose === "function") m.dispose(); }
    mats.length = 0;
    parts = null;
    built = false;
    wasActive = false;
    lastAnchor = null;
    lastStage = null;
    ghost = 0;
    ghostApplied = -1;
  }

  function debug() {
    return {
      active: wasActive,
      groupVisible: group.visible,
      built,
      stage: lastStage,
      mode: lastAnchor ? lastAnchor.mode : null,
      anchoredAt: lastAnchor && lastAnchor.x !== null
        ? { x: lastAnchor.x, y: lastAnchor.y, gy: lastAnchor.gy } : null,
      ghost: +ghost.toFixed(3),
      partCount: parts ? group.children.length : 0,
      bayCount: parts ? parts.bays.count : 0,
      meshCensus: parts ? { visibleMeshes: countVisible(group), near: parts.near.visible } : null,
      topY: arcologyArtBounds().y1,
    };
  }

  return { group, mats, update, hide, reset, dispose, debug };
}