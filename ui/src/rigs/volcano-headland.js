// worm#194 (K5 under #171/#118): the VOLCANO headland rig — "preserve one
// seasonal headland on a streamed island revisit". The SANDBOX sibling of
// the Arena's curved shore: the reviewed K1 shore art (volcano-seasons
// buildShore, scoped by volcanoHeadlandShore) + the K4 coast beacon lamp
// line, rendered at ONE reproducible world anchor in the streamed window.
//
// Site-lifetime contract (the I5/#182/#193 pattern):
//   * bound to the LOADED WINDOW, not the worm — the renderer passes the
//     anchor ONLY while the headland cell is inside the streamed window
//     (storyInWindow gate) and a cutaway REQUEST (the rig never reads the
//     worm, in either direction);
//   * separate ownership: its own group/materials/batches — never references
//     an evicted object, never shares pool state with the island kit;
//   * bounded counts: batch capacity = the max over the four frozen seasons,
//     fixed slots — a season change rewrites the SAME slots (never grows);
//   * generation invalidation: a new anchor re-places + re-snaps (never
//     replays the previous site); a return to the SAME anchor + season keeps
//     the state (idle frames write nothing);
//   * explicit hide / reset / dispose; the pose SNAPS on the confirmed
//     season seam (URL > landmark stage > default) and never animates —
//     the rig reads no clock.
//
// Scenery only: no collision, sensor, path, scoring, hazard, terrain or
// progress input from the worm. The world owns progress; the renderer only
// shows it.
import {
  VOLCANO_SEASONS, DEFAULT_VOLCANO_SEASON, volcanoHeadlandShore, resolveVolcanoSeason,
} from "../volcano-seasons.js";
import {
  volcanoHeadlandTransform, isVolcanoHeadlandArch,
  VOLCANO_HEADLAND_POST, VOLCANO_HEADLAND_LAMP,
} from "../volcano-headland.js";

// Palette parity with volcano-seasons buildWinterBeacons (the K4 coast line):
// duplicated, not imported — same discipline as the decor modules duplicating
// their palettes. The post is PAL.obsidian; the lantern is PAL.gold.
const POST_COLOR = "#141218";
const LAMP_COLOR = "#fbbf24";

function countVisible(node) {
  let n = node.visible ? 1 : 0;
  const kids = node.children;
  if (kids) for (const c of kids) n += countVisible(c);
  return n;
}

/**
 * Create the VOLCANO Sandbox headland rig.
 * @param {any} THREE
 * @param {{box:any, dummy:any, scene:any, game:any, tmpColor:any, reducedMotion?:() => boolean, cx:number, cz:number}} ctx
 */
export function createVolcanoHeadlandRig(THREE, ctx) {
  const { box, dummy, scene, game, tmpColor, cx, cz } = ctx;
  const reducedMotion = typeof ctx.reducedMotion === "function" ? ctx.reducedMotion : () => false;

  const group = new THREE.Group();
  group.name = "volcano-headland";
  group.visible = false;
  scene.add(group);

  /** @type {any[]} */
  const mats = [];
  const mat = (m) => { mats.push(m); return m; };

  // ---- Materials (rig-owned; disposed by dispose()). ------------------------
  // The headland carries the fade with its structural stone (one landmark,
  // one cutaway); the foam + lamp layer stays lit under the cutaway policy
  // (existing: the glow layer never ghosts).
  const matStone = mat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.94, metalness: 0, fog: false }));
  const matFoam = mat(new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, toneMapped: false }));
  const matLamp = mat(new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, toneMapped: false }));

  let built = false;
  let wasActive = false;
  /** @type {any} */
  let parts = null;
  /** @type {{x:number,y:number,gy:number}|null} the anchor the group is placed at */
  let lastAnchor = null;
  /** @type {string|null} the season the batches are snapped to */
  let lastSeason = null;
  /** Cutaway fade state (existing policy; the renderer computes the request). */
  let ghost = 0;
  let ghostApplied = -1;

  // ---- per-frame-free writes (base-Y convention: the art's y is the BOTTOM
  // face — Arena db() semantics; the instance center sits at y + sy/2). -----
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

  // ---- build (once per session; the frozen art never re-measures) -----------
  function buildArt() {
    // Bounded capacity = the max over the four frozen seasons (fixed slots;
    // a season change rewrites the SAME slots, never grows a batch).
    let maxStones = 0, maxFoams = 0;
    for (const s of VOLCANO_SEASONS) {
      const p = volcanoHeadlandShore(s);
      if (p.stones.length > maxStones) maxStones = p.stones.length;
      if (p.foams.length > maxFoams) maxFoams = p.foams.length;
    }
    const sockets = volcanoHeadlandShore(DEFAULT_VOLCANO_SEASON).lamps;
    const lampCount = sockets.length;
    const P = {};

    // Stones: the season slots (0..maxStones-1, snapped per confirmed season)
    // + the PERMANENT beacon posts in the static tail (K4 coast geometry,
    // every season — the headland's lamp line is its identity, not a beat).
    P.stones = new THREE.InstancedMesh(box, matStone, maxStones + lampCount);
    P.stones.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    P.stones.frustumCulled = false;
    P.stones.name = "volcano-headland-stones";
    for (let i = 0; i < lampCount; i++) {
      const sk = sockets[i];
      setBox(P.stones, maxStones + i, sk.x, sk.y, sk.z,
        VOLCANO_HEADLAND_POST.sx, VOLCANO_HEADLAND_POST.sy, VOLCANO_HEADLAND_POST.sz);
      P.stones.setColorAt(maxStones + i, tmpColor.set(POST_COLOR));
    }
    if (P.stones.instanceColor) P.stones.instanceColor.needsUpdate = true;
    group.add(P.stones);

    // Foams: the waterline highlight (basic mat — stays lit under the cut).
    P.foams = new THREE.InstancedMesh(box, matFoam, Math.max(maxFoams, 1));
    P.foams.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    P.foams.frustumCulled = false;
    P.foams.name = "volcano-headland-foams";
    group.add(P.foams);

    // Lamps: the permanent coast light line (static; ONE extra draw).
    P.lamps = new THREE.InstancedMesh(box, matLamp, Math.max(lampCount, 1));
    P.lamps.frustumCulled = false;
    P.lamps.name = "volcano-headland-lamps";
    for (let i = 0; i < lampCount; i++) {
      const sk = sockets[i];
      setBox(P.lamps, i, sk.x, sk.y + VOLCANO_HEADLAND_LAMP.dy, sk.z,
        VOLCANO_HEADLAND_LAMP.sx, VOLCANO_HEADLAND_LAMP.sy, VOLCANO_HEADLAND_LAMP.sx);
      P.lamps.setColorAt(i, tmpColor.set(LAMP_COLOR));
    }
    if (P.lamps.instanceColor) P.lamps.instanceColor.needsUpdate = true;
    group.add(P.lamps);

    P.stoneCap = maxStones;
    parts = P;
  }

  // ---- season snap: rewrite the SAME slots (fixed capacity, no replay) -----
  function snapSeason(season) {
    const P = parts;
    const pose = volcanoHeadlandShore(season);
    for (let i = 0; i < P.stoneCap; i++) {
      if (i >= pose.stones.length) { zeroScale(P.stones, i); continue; }
      const r = pose.stones[i];
      setBox(P.stones, i, r.x, r.y, r.z, r.sx, r.sy, r.sz);
      P.stones.setColorAt(i, tmpColor.set(r.color));
    }
    for (let i = 0; i < pose.foams.length; i++) {
      const f = pose.foams[i];
      setBox(P.foams, i, f.x, f.y, f.z, f.sx, f.sy, f.sz);
      P.foams.setColorAt(i, tmpColor.set(f.color));
    }
    for (let i = pose.foams.length; i < P.foams.count; i++) zeroScale(P.foams, i);
    P.stones.instanceMatrix.needsUpdate = true;
    if (P.stones.instanceColor) P.stones.instanceColor.needsUpdate = true;
    P.foams.instanceMatrix.needsUpdate = true;
    if (P.foams.instanceColor) P.foams.instanceColor.needsUpdate = true;
  }

  // ---- Cutaway fade (existing policy: tall structure see-through) ----------
  function applyGhost(g) {
    const op = 1 - 0.78 * g;   // full cut -> 0.22 opacity
    const want = g > 0.01;
    // Structural mats only — foam + lamps stay lit (existing policy).
    for (const m of [matStone]) {
      if (m.transparent !== want) { m.transparent = want; m.needsUpdate = true; }
      m.opacity = want ? op : 1;
      m.depthWrite = !want;
    }
  }

  // ---- Retire: drop ALL state so nothing references an evicted object ------
  function retire() {
    if (!wasActive) return;
    wasActive = false;
    group.visible = false;
    if (ghost !== 0) { ghost = 0; ghostApplied = -1; applyGhost(0); }
  }

  // ---- lifecycle ------------------------------------------------------------
  /**
   * @param {number} dt seconds since the last frame
   * @param {number} ts renderer clock (ms) — NOT read: the pose is frozen art
   * @param {{anchor: {x:number,y:number,gy:number}|null, cut:boolean, season:string|null}} state
   *   anchor + cutaway request + confirmed season from the renderer (the
   *   anchor is passed ONLY while the headland cell is inside the streamed
   *   window — storyInWindow gate; the season is the confirmed seam:
   *   URL > landmark stage > default).
   */
  function update(dt, ts, state) {
    const anchor = state && state.anchor;
    const season = resolveVolcanoSeason(state && state.season);
    const on = Boolean(game.sandbox && game.env && game.env.theme === "VOLCANO"
      && isVolcanoHeadlandArch(game.arch) && anchor && season);
    if (!on) { retire(); return; }
    if (!built) {
      buildArt();
      built = true;
    }
    // Generation change (seed / arch / window re-origin): re-place at the new
    // anchor and re-snap the season so the new site snaps fresh (never
    // replays the previous site). A return to the SAME anchor + season keeps
    // the state — idle frames write nothing.
    if (!lastAnchor || lastAnchor.x !== anchor.x || lastAnchor.y !== anchor.y || lastAnchor.gy !== anchor.gy) {
      const t = volcanoHeadlandTransform(anchor, cx, cz);
      group.position.set(t.x, t.y, t.z);
      lastAnchor = anchor;
      lastSeason = null; // force a re-snap at the new anchor
      if (ghost !== 0) { ghost = 0; ghostApplied = -1; applyGhost(0); }
    }
    if (lastSeason !== season) {
      snapSeason(season);
      lastSeason = season;
    }
    wasActive = true;
    group.visible = true;
    // Cutaway fade, eased (reduced motion snaps instantly). The renderer
    // computes the request (the rig never reads the worm).
    const target = state.cut ? 1 : 0;
    const rm = reducedMotion();
    const rate = rm ? 1 : Math.min(1, dt * 6);
    ghost += (target - ghost) * rate;
    if (Math.abs(ghost - ghostApplied) > 0.004) { applyGhost(ghost); ghostApplied = ghost; }
  }

  /** Explicit hide (window eviction / theme retire): drop all visual state. */
  function hide() {
    retire();
  }

  /** Drop all state + the cached anchor (world switch / generation reset). */
  function reset() {
    wasActive = true;   // force the retire path regardless of the guard
    retire();
    wasActive = false;
    lastAnchor = null;
    lastSeason = null;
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
    lastSeason = null;
    ghost = 0;
    ghostApplied = -1;
  }

  function debug() {
    return {
      active: wasActive,
      groupVisible: group.visible,
      built,
      anchoredAt: lastAnchor ? { x: lastAnchor.x, y: lastAnchor.y, gy: lastAnchor.gy } : null,
      season: lastSeason,
      ghost: +ghost.toFixed(3),
      partCount: parts ? group.children.length : 0,
      meshCensus: parts ? {
        visibleMeshes: countVisible(group),
        stones: parts.stones.count,
        foams: parts.foams.count,
        lamps: parts.lamps.count,
      } : null,
    };
  }

  return { group, mats, update, hide, reset, dispose, debug };
}