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
import {
  createArcologyStory, ARC_HOIST, ARC_OCCUPY_POOL,
} from "../arcology-story.js";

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

  // ---- worm#266 P3: confirmed construction story (pose-driven) --------------
  // An ADDITIONAL visual presentation of the SAME confirmed server project the
  // Night Shift worksite consumes (game.landmarkView.pose()). Pure state
  // machine (src/arcology-story.js); its THREE parts are built LAZILY on the
  // first confirmed pose, so a world with no project keeps the P2 presentation
  // seam byte-for-byte. Bounded: the story group is a single child of `group`
  // and every story material is rig-owned (freed by dispose()).
  const story = createArcologyStory({
    seed: game.seed | 0,
    reducedMotion: reducedMotion || (() => false),
  });
  let storyBuilt = false;
  let storyParts = null;   // { group, load, cable, trolley, hook, hookLight, workLight, braceA, braceB, scar, occupy }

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
    // Static crane-2 tableau cable/hook: hidden while the story hoist is live so
    // there is exactly one hook on site (parity: the worksite rig's census).
    P.crane2Cable = group.children.find((c) => c.name === "crane2-cable") || null;
    P.crane2Hook = group.children.find((c) => c.name === "crane2-hook") || null;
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

  /** Silhouette tier + lit-bay count (shared by the seam lane and story lane). */
  function applyTier(tierName, bayCount) {
    if (parts) {
      const idx = ARC_STAGES.indexOf(tierName);
      parts.active.visible = idx >= 1;
      parts.near.visible = idx >= 2;
      parts.bays.count = bayCount;
    }
    lastStage = tierName;
  }
  /** P2 presentation seam: a discrete pose maps to its discrete tier prefix. */
  function applyStage(stage) {
    applyTier(stage, bayCountFor(ARC_STAGES.indexOf(stage)));
  }

  // ---- worm#266 P3: the story rig (built lazily on the first confirmed pose) --
  /** Bounded story meshes: hoist load/cable/trolley/hook + work light, repair
   *  brace, lasting scar seam, occupied powering-on pool. All use the shared
   *  `box` geometry (NEVER disposed) and rig-owned materials (freed by
   *  dispose()). Built once; every frame only writes transforms/opacity. */
  function buildStory() {
    const g = new THREE.Group();
    g.name = "arcology-story";
    g.visible = false;
    group.add(g);
    const S = { group: g };
    const mk = (m, sx, sy, sz, name) => {
      const mesh = new THREE.Mesh(box, m);
      if (name) mesh.name = name;
      mesh.scale.set(sx, sy, sz);
      mesh.visible = false;
      g.add(mesh);
      return mesh;
    };
    // Solid hoist gear (standard materials, lit like the massing).
    S.load = mk(mat(new THREE.MeshStandardMaterial({ color: "#9aa4b2", roughness: 0.5, metalness: 0.6, emissive: "#22d3ee", emissiveIntensity: 0.22, fog: false })),
      ARC_HOIST.loadSize.sx, ARC_HOIST.loadSize.sy, ARC_HOIST.loadSize.sz, "arc-story-load");
    S.cable = mk(mat(new THREE.MeshStandardMaterial({ color: "#12151f", roughness: 0.9, metalness: 0.2, fog: false })), 0.05, 1, 0.05, "arc-story-cable");
    S.trolley = mk(mat(new THREE.MeshStandardMaterial({ color: "#6b7686", roughness: 0.5, metalness: 0.7, fog: false })), 0.3, 0.16, 0.42, "arc-story-trolley");
    S.hook = mk(mat(new THREE.MeshStandardMaterial({ color: "#b08d3e", roughness: 0.4, metalness: 0.8, emissive: "#f472b6", emissiveIntensity: 0.18, fog: false })), 0.24, 0.1, 0.24, "arc-story-hook");
    // Lights (unlit basic mats read as glow; each is its OWN instance so a
    // per-frame opacity/scale write never bleeds into another light).
    S.hookLight = mk(mat(new THREE.MeshBasicMaterial({ color: "#ffd28a", fog: false, transparent: true, opacity: 0.6 })), 0.3, 0.3, 0.3, "arc-story-hooklight");
    S.workLight = mk(mat(new THREE.MeshBasicMaterial({ color: "#ffb066", fog: false, transparent: true, opacity: 0.9 })), 0.55, 0.55, 0.12, "arc-story-worklight");
    S.braceA = mk(mat(new THREE.MeshStandardMaterial({ color: "#b08d3e", roughness: 0.45, metalness: 0.75, emissive: "#ffb066", emissiveIntensity: 0.28, fog: false })), 1, 0.12, 0.12, "arc-story-brace-a");
    S.braceB = mk(mat(new THREE.MeshStandardMaterial({ color: "#b08d3e", roughness: 0.45, metalness: 0.75, emissive: "#ffb066", emissiveIntensity: 0.28, fog: false })), 1, 0.12, 0.12, "arc-story-brace-b");
    S.scar = mk(mat(new THREE.MeshBasicMaterial({ color: "#f472b6", fog: false })), 0.09, 1.5, 0.09, "arc-story-scar");
    // Occupied powering-on pool: amber window quads spread over the authored
    // faces (ONE InstancedMesh = one draw call; matrices written exactly once).
    S.occupy = new THREE.InstancedMesh(box,
      mat(new THREE.MeshBasicMaterial({ color: "#ffb066", fog: false, transparent: true, opacity: 0 })),
      ARC_OCCUPY_POOL);
    S.occupy.name = "arcology-occupy";
    S.occupy.frustumCulled = false;
    S.occupy.visible = false;
    g.add(S.occupy);
    let on = 0;
    for (const f of ARC_BAY_FACES) {
      const sgn = f.face === "+z" ? 1 : -1;
      for (const t of [0.35, 0.7]) {
        if (on >= ARC_OCCUPY_POOL) break;
        dummy.position.set(f.x, f.y0 + t * (f.y1 - f.y0), f.z + sgn * 0.03);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(0.36, 0.52, 0.08);
        dummy.updateMatrix();
        S.occupy.setMatrixAt(on, dummy.matrix);
        on++;
      }
    }
    S.occupy.count = on;
    if (S.occupy.instanceMatrix) S.occupy.instanceMatrix.needsUpdate = true;
    storyParts = S;
  }

  /** Apply one story sample to the rig-owned story meshes (per frame). */
  function applyStory(s) {
    if (!storyParts || !parts) return;
    const sp = storyParts;
    sp.group.visible = true;
    // Silhouette tier + CONTINUOUS bay lighting from the confirmed fraction
    // (front-loaded onto the tier-ordered face buffer: the sparse early site is
    // the most visibly active — owner directive, grounded in worm#274). Bays are
    // sticky/permanent (the fraction never decreases).
    applyTier(s.tierName, Math.round(s.bayFrac * bayCountFor(2)));
    // Exactly one hook on site: the static crane-2 tableau cable/hook yields
    // while the story hoist is live and returns when it parks.
    const hoistActive = s.hoist.visible;
    if (parts.crane2Cable) parts.crane2Cable.visible = !hoistActive;
    if (parts.crane2Hook) parts.crane2Hook.visible = !hoistActive;
    // Hoist load + cable + trolley + hook + hook light.
    sp.load.visible = hoistActive;
    sp.cable.visible = hoistActive;
    sp.trolley.visible = hoistActive;
    sp.hook.visible = hoistActive;
    sp.hookLight.visible = hoistActive && s.hoist.hookLight > 0.05;
    if (hoistActive) {
      const h = s.hoist;
      sp.load.position.set(h.x, h.y, h.z);
      sp.load.rotation.z = h.tilt;
      // Cable: an angled hang from the jib trolley (h.x, cableTopY, jibZ) down
      // to the hook (h.x, cableBottom, h.z) — the load swings out over the seat.
      const topY = ARC_HOIST.cableTopY, jibZ = ARC_HOIST.jib.z;
      const dy = h.cableBottom - topY, dz = h.z - jibZ;
      sp.cable.position.set(h.x, (topY + h.cableBottom) / 2, (jibZ + h.z) / 2);
      sp.cable.scale.y = Math.max(0.05, Math.hypot(dy, dz));
      sp.cable.rotation.x = Math.atan2(dz, dy);
      sp.trolley.position.set(h.x, ARC_HOIST.jib.y, jibZ);
      sp.hook.position.set(h.x, h.cableBottom, h.z);
      sp.hookLight.position.set(h.x, h.cableBottom, h.z);
      sp.hookLight.material.opacity = 0.2 + 0.6 * s.hoist.hookLight;
      const hs = 0.5 + 0.8 * s.hoist.hookLight;
      sp.hookLight.scale.set(hs, hs, hs);
    }
    // Work-face light on the current stage home bay: crew-beat pulse + a sharp
    // welding glint (bounded ambient motion between piece events).
    const wl = s.workLight;
    sp.workLight.visible = wl.visible;
    if (wl.visible) {
      sp.workLight.position.set(wl.x, wl.y, wl.z);
      const pulse = 0.5 + 0.5 * Math.sin(s.beatPhase * Math.PI * 2);
      const glint = Math.pow(Math.max(0, Math.sin(s.glintPhase * Math.PI * 2)), 8);
      sp.workLight.material.opacity = Math.min(1, wl.intensity * (0.45 + 0.4 * pulse + 0.5 * glint));
      const ws = 0.85 + 0.4 * glint;
      sp.workLight.scale.set(0.55 * ws, 0.55 * ws, 0.12);
    }
    // Confirmed shutdown repair brace on the named bay (grows with fraction).
    const rp = s.repair;
    sp.braceA.visible = rp.visible;
    sp.braceB.visible = rp.visible;
    if (rp.visible) {
      const f = Math.max(0.15, rp.frac);
      sp.braceA.position.set(rp.x, rp.y, rp.z);
      sp.braceB.position.set(rp.x, rp.y, rp.z);
      sp.braceA.rotation.z = Math.PI / 4;
      sp.braceB.rotation.z = -Math.PI / 4;
      sp.braceA.scale.set(1.5 * f, 0.12, 0.12);
      sp.braceB.scale.set(1.5 * f, 0.12, 0.12);
    }
    // Lasting scar/brace seam (server-confirmed only; never local weather).
    sp.scar.visible = s.scar.visible;
    if (s.scar.visible) sp.scar.position.set(s.scar.x, s.scar.y, s.scar.z);
    // Occupied powering-on flourish (one-shot amber window wash, fades in/out).
    const fx = s.occupyFx;
    sp.occupy.visible = fx.visible;
    if (fx.visible) {
      sp.occupy.material.opacity = 0.75 * Math.sin(Math.min(1, fx.progress) * Math.PI);
    }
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
    // Placement change (mode / anchor / generation): re-place + snap the ghost.
    // A return to the SAME placement keeps the state (no rebuild churn).
    const anchorKey = anchor ? `${anchor.x},${anchor.y},${anchor.gy}` : "";
    if (!lastAnchor || lastAnchor.mode !== mode || lastAnchor.stageKey !== anchorKey) {
      place(mode, anchor);
      lastAnchor.stageKey = anchorKey;
      if (ghost !== 0) { ghost = 0; ghostApplied = -1; applyGhost(0); }
    }
    // worm#266 P3: the confirmed construction story lane (pose-driven) — an
    // ADDITIONAL presentation of the SAME server project the Night Shift
    // worksite consumes. A world with no confirmed project falls back to the P2
    // presentation seam (discrete stage); that path stays byte-for-byte intact.
    const lv = game.landmarkView;
    const pose = (lv && typeof lv.pose === "function") ? lv.pose() : null;
    if (pose) {
      if (!storyBuilt) { buildStory(); storyBuilt = true; }
      story.observePose(pose, ts);
      applyStory(story.sample(ts));
    } else {
      const stage = ARC_STAGES.includes(state.stage) ? state.stage : "near-complete";
      // Idempotent every frame: also restores the near group's visibility after
      // a retire() hid it (re-activation at the same placement re-shows it).
      applyStage(stage);
      if (storyParts) storyParts.group.visible = false;
      // Restore the static crane-2 tableau hook (the story hoist may have hidden it).
      if (parts) {
        if (parts.crane2Cable) parts.crane2Cable.visible = true;
        if (parts.crane2Hook) parts.crane2Hook.visible = true;
      }
    }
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
    // worm#266 P3: reset the story machine (world switch / generation reset). A
    // site change already resets it, but an explicit reset keeps the machine and
    // the rig in sync even when the seed is unchanged.
    story.reset();
    if (storyParts) storyParts.group.visible = false;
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
    // worm#266 P3: the story meshes used rig-owned materials (already disposed
    // above via `mats`); drop the references so a disposed rig cannot re-apply.
    storyParts = null;
    storyBuilt = false;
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
      // worm#266 P3: story-lane census (rig-owned; bounded, never leaks).
      story: {
        built: storyBuilt,
        visible: Boolean(storyParts && storyParts.group.visible),
        meshCount: storyParts ? storyParts.group.children.length : 0,
        ...story.debug(),
      },
    };
  }

  return { group, mats, update, hide, reset, dispose, debug };
}