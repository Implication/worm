// issue #250 — the through train actually runs.
//
// The consist was authored as four static props parked on the ridge track,
// which made the busiest piece of infrastructure in the village the least
// alive. This rig drives those same templates down the running line:
// locomotive leading, tender and two coaches on fixed couplings, wrapping
// past the far end of the run so the loop happens where nobody can see it.
//
// Smoke is the part that sells it. Puffs leave the funnel on a fixed cadence
// and stay where they were dropped, so the train travels out from under its
// own plume instead of dragging a fixed decoration along.
//
// Patterns follow ui/src/rigs/christmas-folk.js: allocate once, drive from
// elapsed time, no allocation in update(), self-gating so a theme change
// drops the count to zero with nothing left to clean up.
import { PROPS, TRAIN } from "../decor/christmas.js";

const TRACK_X = 16.6;          // TRACK.v.x
const RUN_FROM = -112;         // loco z at cycle start: fully off the visible run
const RUN_TO = 96;             // TRACK.v.z1
const CYCLE = RUN_TO - RUN_FROM;
const SPEED = 7.0;             // units/sec — a slow freight, not an express
// The consist and its couplings are read from the authored table rather than
// restated here. The leading unit is whichever sits furthest along the run,
// and every coupling is simply how far behind that the table parked it — so
// re-spacing the authored consist moves the model train with it.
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
 * @param {{box: any, scene: any, game: any, reducedMotion?: () => boolean}} ctx
 */
export function createChristmasTrain(THREE, ctx) {
  const { box, scene, game } = ctx;
  const reducedMotion = ctx.reducedMotion || (() => false);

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
      if (trainMesh.count !== 0) trainMesh.count = 0;
      if (smokeMesh.count !== 0) smokeMesh.count = 0;
      for (const p of smoke) p.active = false;
      return;
    }

    const moving = !reducedMotion();
    // The renderer's clock arrives in milliseconds (every consumer here
    // converts with *0.001); SPEED is units/second, so convert before use.
    const clock = moving ? ts * 0.001 : 0;
    const s = ((clock * SPEED / CYCLE) + PHASE) % 1;
    const locoZ = RUN_FROM + s * CYCLE;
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
        const wx = TRACK_X + part.x;
        const wz = unitZ + part.z;
        if (u === 0) { bbox.minX = Math.min(bbox.minX, wx); bbox.maxX = Math.max(bbox.maxX, wx); }
        bbox.minY = Math.min(bbox.minY, part.y - part.sy / 2);
        bbox.maxY = Math.max(bbox.maxY, part.y + part.sy / 2);
        bbox.minZ = Math.min(bbox.minZ, wz - part.sz / 2);
        bbox.maxZ = Math.max(bbox.maxZ, wz + part.sz / 2);
        tmpM.compose(
          tmpP.set(wx, part.y, wz),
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
        spawnPuff(TRACK_X + funnel.x, funnel.y, locoZ + funnel.z);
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
      instances: trainMesh.count,
      smoke: smokeMesh.count,
      locoZ: Math.round(drawnLocoZ * 100) / 100,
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
    state: { RUN_FROM, RUN_TO, CYCLE, SPEED, PHASE, COUPLING, funnel },
  };
}
