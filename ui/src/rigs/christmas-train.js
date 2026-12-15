// issue #250 — the through train actually runs.
import { PROPS, TRAIN } from "../decor/christmas.js";

const TRACK_X = 16.6;          // TRACK.v.x
const RUN_FROM = -112;         // loco z at cycle start: fully off the visible run
const RUN_TO = 96;             // TRACK.v.z1
const CYCLE = RUN_TO - RUN_FROM;
const SPEED = 7.0;             // units/sec — a slow freight, not an express
// The consist and its couplings are read from the authored table rather than
const LEAD_Z = Math.max(...TRAIN.map(([, , z]) => z));
const CONSIST = TRAIN.map(([kind]) => kind);
const COUPLING = TRAIN.map(([, , z]) => LEAD_Z - z);
// Start where the consist was authored so the first frame matches the still
// everyone has already reviewed.
const PHASE = (LEAD_Z - RUN_FROM) / CYCLE;

const SMOKE_MAX = 32;
const SMOKE_EVERY = 0.2;       // seconds between puffs
const SMOKE_LIFE = 2.8;        // seconds a puff hangs around
const SMOKE_RISE = 1.9;        // units/sec upward
const SMOKE_DRIFT = -0.5;      // units/sec, against the run: wind off the train

/**
 * @param {any} THREE
 * @param {{box: any, scene: any, game: any, reducedMotion?: () => boolean,
 *   anchors?: any}} ctx
 *   `anchors`: issue #252 item 2 — in Sandbox the run axis comes from the
 *   live station pool; the arena path keeps using the authored TRAIN table.
 */
export function createChristmasTrain(THREE, ctx) {
  const { box, scene, game, anchors = null } = ctx;
  const reducedMotion = ctx.reducedMotion || (() => false);

  // ---- Live anchor source (issue #252 item 2) --------------------------
  // Sandbox: the run axis is the live `station` berth — track x, run extent
  // and vertical placement all derive from it. No station anchor live in the
  // current streamed window => the train draws NOTHING (never falls back to
  // arena coordinates). Arena: TRACK_X / RUN_FROM / RUN_TO exactly as before.
  let src = "arena";        // "arena" | "sandbox" | "off"
  let runX = TRACK_X;       // world x of the rail the consist rides
  let runFrom = RUN_FROM;   // loco z at cycle start
  let runCycle = CYCLE;     // run length in z
  let runBaseY = 0;         // ground height the consist levels to
  let stationIdx = -1;      // which live station slot we follow (-1: arena)
  let liveX = 0, liveZ = 0; // live anchor placement, consumed as decentered world coords

  // ---- Part templates -------------------------------------------------
  // Authored facing +z with the base at y=0, exactly as the static village
  // draws them, so the moving consist is pixel-identical to the still.
  const variants = new Map();
  let partsPerUnit = 0;
  for (const kind of CONSIST) {
    const tmpl = PROPS[kind];
    if (!tmpl) continue;
    const parts = tmpl.map((b) => ({
      x: b.x, y: b.y + b.sy / 2, z: b.z,
      sx: b.sx, sy: b.sy, sz: b.sz,
      color: b.c,
    }));
    variants.set(kind, parts);
    partsPerUnit += parts.length;
  }

  // The funnel is found rather than hard-coded: it is the highest narrow box
  // near the front of the locomotive. If the template moves, the smoke
  // follows without anyone remembering to update a constant.
  const funnel = { x: 0, y: 2.8, z: 1.95 };
  {
    let bestTop = -Infinity;
    for (const b of PROPS.locomotive || []) {
      if (Math.abs(b.x) > 0.5 || b.z < 1.5) continue;
      const top = b.y + b.sy;
      if (top > bestTop) { bestTop = top; funnel.x = 0; funnel.y = top; funnel.z = b.z; }
    }
  }

  const trainMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.62, metalness: 0.18,
  });
  const trainMesh = new THREE.InstancedMesh(box, trainMat, Math.max(1, partsPerUnit));
  trainMesh.frustumCulled = false;
  trainMesh.count = 0;
  trainMesh.name = "xmas-train";
  scene.add(trainMesh);

  const smokeMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 1.0, metalness: 0.0, transparent: true, opacity: 0.55,
  });
  const smokeMesh = new THREE.InstancedMesh(box, smokeMat, SMOKE_MAX);
  smokeMesh.frustumCulled = false;
  smokeMesh.count = 0;
  smokeMesh.name = "xmas-train-smoke";
  scene.add(smokeMesh);

  // ---- Scratch --------------------------------------------------------
  const unitQ = new THREE.Quaternion();
  const unitS = new THREE.Vector3(1, 1, 1);
  const tmpP = new THREE.Vector3();
  const tmpM = new THREE.Matrix4();
  const col = new THREE.Color();

  const smoke = [];
  for (let i = 0; i < SMOKE_MAX; i++) {
    smoke.push({ active: false, age: 0, x: 0, y: 0, z: 0, vy: 0, drift: 0, seed: 0 });
  }
  let puffTimer = 0;

  // ---- Live anchor binding (issue #252 item 2) -------------------------
  // Pick the live station anchor to follow. Re-resolved each frame: the
  // streamed window can drop or replace stations between frames, and the
  // rig must follow the new one, not a stale slot.
  function bindLiveAnchor() {
    const st = anchors && anchors.station;
    if (!st || st.n === 0) return null;
    // Follow the nearest station to the origin (the player's focus).
    let best = 0, bestD = Infinity;
    for (let i = 0; i < st.n; i++) {
      const a = st[i];
      const d = a.x * a.x + a.z * a.z;
      if (d < bestD) { bestD = d; best = i; }
    }
    return { a: st[best], i: best };
  }

  function hideAll() {
    if (trainMesh.count !== 0) trainMesh.count = 0;
    if (smokeMesh.count !== 0) smokeMesh.count = 0;
    for (const p of smoke) p.active = false;
  }

  function spawnPuff(x, y, z) {
    for (const p of smoke) {
      if (p.active) continue;
      p.active = true;
      p.age = 0;
      p.x = x + (Math.random() - 0.5) * 0.18;
      p.y = y;
      p.z = z + (Math.random() - 0.5) * 0.18;
      p.vy = SMOKE_RISE * (0.8 + Math.random() * 0.5);
      p.drift = SMOKE_DRIFT * (0.6 + Math.random() * 0.8);
      p.seed = Math.random();
      return;
    }
  }

  /**
   * @param {number} dt   seconds since last frame
   * @param {number} ts   absolute elapsed milliseconds (renderer clock convention)
   */
  // Where the loco is actually drawn. Reported by debug() rather than being
  // recomputed from raw ts, so the hook cannot claim a position the reduced
  // motion path deliberately is not drawing.
  let drawnLocoZ = RUN_FROM + PHASE * CYCLE;
  // World bounds of what the consist actually drew last frame, so a probe can
  // tell "not drawn" apart from "drawn somewhere unexpected".
  const bbox = { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 };
  function resetBbox() {
    bbox.minX = Infinity; bbox.maxX = -Infinity;
    bbox.minY = Infinity; bbox.maxY = -Infinity;
    bbox.minZ = Infinity; bbox.maxZ = -Infinity;
  }

  function update(dt, ts) {
    if (game.env.theme !== "CHRISTMAS") {
      hideAll();
      return;
    }

    const moving = !reducedMotion();
    // The renderer's clock arrives in milliseconds (every consumer here
    // converts with *0.001); SPEED is units/second, so convert before use.
    const clock = moving ? ts * 0.001 : 0;

    // ---- Dual-source placement (issue #252 item 2) ---------------------
    // Sandbox: the run axis is the live station anchor. The station pool is
    // already decentered world coords (x - cx, z - cz); consume as-is. When
    // no station anchor is live, the train draws NOTHING.
    // Arena: TRACK_X / RUN_FROM / RUN_TO / PHASE exactly as before.
    let locoZ, trackX, baseY;
    if (game.sandbox) {
      src = "sandbox";
      const live = bindLiveAnchor();
      if (!live) {
        src = "off";
        hideAll();
        return;
      }
      stationIdx = live.i;
      const sa = live.a;
      // The run axis is the z axis through the station berth. The loco runs
      // a full CYCLE (same speed, same timing) centred on the station.
      liveX = sa.berthX;
      liveZ = sa.berthZ;
      runX = liveX;
      trackX = runX;
      baseY = sa.gy || 0;
      runBaseY = baseY;
      // The run extent is anchored to the station's z: the train cycles
      // through the same RUN_FROM..RUN_TO span, offset by the station's z.
      // This keeps the consist length and speed identical; only the world
      // placement shifts to the live anchor.
      runFrom = RUN_FROM + liveZ;
      runCycle = CYCLE;
      locoZ = runFrom + (((clock * SPEED / CYCLE) + PHASE) % 1) * runCycle;
    } else {
      src = "arena";
      stationIdx = -1;
      runX = TRACK_X;
      trackX = runX;
      baseY = 0;
      runBaseY = 0;
      locoZ = RUN_FROM + (((clock * SPEED / CYCLE) + PHASE) % 1) * CYCLE;
    }
    drawnLocoZ = locoZ;

    // ---- Consist ------------------------------------------------------
    // The run is axis-aligned, so world placement is a plain offset of the
    // authored local box: no rotation, no per-part matrix chain.
    let i = 0;
    resetBbox();
    for (let u = 0; u < CONSIST.length; u++) {
      const parts = variants.get(CONSIST[u]);
      if (!parts) continue;
      const unitZ = locoZ - COUPLING[u];
      for (const part of parts) {
        const wx = trackX + part.x;
        const wz = unitZ + part.z;
        const wy = baseY + part.y;
        if (u === 0) { bbox.minX = Math.min(bbox.minX, wx); bbox.maxX = Math.max(bbox.maxX, wx); }
        bbox.minY = Math.min(bbox.minY, wy - part.sy / 2);
        bbox.maxY = Math.max(bbox.maxY, wy + part.sy / 2);
        bbox.minZ = Math.min(bbox.minZ, wz - part.sz / 2);
        bbox.maxZ = Math.max(bbox.maxZ, wz + part.sz / 2);
        tmpM.compose(
          tmpP.set(wx, wy, wz),
          unitQ,
          unitS.set(part.sx, part.sy, part.sz),
        );
        trainMesh.setMatrixAt(i, tmpM);
        col.set(part.color || "#888888");
        trainMesh.setColorAt(i, col);
        i++;
      }
    }
    trainMesh.count = i;
    trainMesh.instanceMatrix.needsUpdate = true;
    if (trainMesh.instanceColor) trainMesh.instanceColor.needsUpdate = true;

    // ---- Smoke --------------------------------------------------------
    if (moving) {
      puffTimer += dt;
      while (puffTimer >= SMOKE_EVERY) {
        puffTimer -= SMOKE_EVERY;
        spawnPuff(trackX + funnel.x, baseY + funnel.y, locoZ + funnel.z);
      }
    }
    let k = 0;
    for (const p of smoke) {
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= SMOKE_LIFE) { p.active = false; continue; }
      p.y += p.vy * dt;
      p.z += p.drift * dt;
      const t = p.age / SMOKE_LIFE;
      // Bloom then thin out; never a hard pop at either end.
      const sc = 0.3 + 1.25 * Math.sin(Math.PI * Math.min(1, t));
      tmpM.compose(
        tmpP.set(p.x, p.y, p.z),
        unitQ,
        unitS.set(sc, sc * 0.85, sc),
      );
      smokeMesh.setMatrixAt(k, tmpM);
      const grey = 0.62 + 0.3 * p.seed;
      col.setRGB(grey, grey, grey * 1.02);
      smokeMesh.setColorAt(k, col);
      k++;
    }
    smokeMesh.count = k;
    smokeMesh.instanceMatrix.needsUpdate = true;
    if (smokeMesh.instanceColor) smokeMesh.instanceColor.needsUpdate = true;
  }

  /** Compact live state for the headless harness (cf. __xmasFolkDebug). */
  function debug() {
    return {
      theme: game.env.theme,
      src,
      instances: trainMesh.count,
      smoke: smokeMesh.count,
      locoZ: Math.round(drawnLocoZ * 100) / 100,
      trackX: Math.round(runX * 100) / 100,
      stationIdx,
      consist: CONSIST.length,
      bbox: {
        x: [Math.round(bbox.minX * 100) / 100, Math.round(bbox.maxX * 100) / 100],
        y: [Math.round(bbox.minY * 100) / 100, Math.round(bbox.maxY * 100) / 100],
        z: [Math.round(bbox.minZ * 100) / 100, Math.round(bbox.maxZ * 100) / 100],
      },
      activePuffs: smoke.filter((p) => p.active).length,
    };
  }

  return {
    update,
    debug,
    trainMesh,
    smokeMesh,
    mats: [trainMat, smokeMat],
    state: { RUN_FROM, RUN_TO, CYCLE, SPEED, PHASE, COUPLING, funnel,
      get src() { return src; }, get trackX() { return runX; },
      get stationIdx() { return stationIdx; } },
  };
}
