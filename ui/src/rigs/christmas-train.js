// issue #250 — the through train actually runs.
// issue #251 — the run is a schedule, not a conveyor: the train brakes into
// the timber-station berth, dwells with soft steam, then departs.
import { PROPS, TRAIN, XMAS_ART } from "../decor/christmas.js";

const TRACK_X = 16.6;          // TRACK.v.x
const RUN_FROM = -112;         // loco z at cycle start: fully off the visible run
const RUN_TO = 96;             // TRACK.v.z1
const CYCLE = RUN_TO - RUN_FROM;
const SPEED = 7.0;             // units/sec — a slow freight, not an express
// The consist and its couplings are read from the authored table rather than
const LEAD_Z = Math.max(...TRAIN.map(([, , z]) => z));
const CONSIST = TRAIN.map(([kind]) => kind);
const COUPLING = TRAIN.map(([, , z]) => LEAD_Z - z);

// --- issue #251: the station pause ----------------------------------------
// The berth is the art contract (XMAS_ART.station.berthZ), so the pause lands
// on the platform the blueprint placed, wherever it moves the station.
// Velocity profiles are smoothstep ramps — zero acceleration at both ends, so
// there is no jerk where the segments join — and a ramp over T covers exactly
// SPEED·T/2, which keeps the brake and accel segments symmetric around the
// berth and the whole schedule periodic.
const BERTH_Z = XMAS_ART.station.berthZ;
const BRAKE_T = 2.4;            // s spent decelerating into the platform
const DWELL_T = 4.0;            // s parked — long enough to read as a stop
const ACCEL_T = 2.4;            // s spent accelerating back to cruise
const BRAKE_D = (SPEED * BRAKE_T) / 2;

const S_BERTH = BERTH_Z - RUN_FROM;      // berth position along the run
const S_BRAKE = S_BERTH - BRAKE_D;       // brake segment starts here
const S_ACCEL = S_BERTH + BRAKE_D;       // cruise resumes here
const T_CRUISE1 = S_BRAKE / SPEED;
const T_CRUISE2 = (CYCLE - S_ACCEL) / SPEED;
const T_CYCLE = T_CRUISE1 + BRAKE_T + DWELL_T + ACCEL_T + T_CRUISE2;

/** Smoothstep 0→1. @param {number} u @returns {number} */
function smooth(u) { return u * u * (3 - 2 * u); }

/**
 * Distance along the run at cycle time u (seconds). Piecewise: cruise →
 * smoothstep brake → dwell → smoothstep accel → cruise.
 * @param {number} u @returns {number}
 */
function sOfU(u) {
  u %= T_CYCLE;
  if (u < T_CRUISE1) return SPEED * u;
  if (u < T_CRUISE1 + BRAKE_T) {
    const t = u - T_CRUISE1;
    const x = t / BRAKE_T;
    return S_BRAKE + SPEED * (t - BRAKE_T * (x * x * x - (x * x * x * x) / 2));
  }
  if (u < T_CRUISE1 + BRAKE_T + DWELL_T) return S_BERTH;
  if (u < T_CRUISE1 + BRAKE_T + DWELL_T + ACCEL_T) {
    const t = u - (T_CRUISE1 + BRAKE_T + DWELL_T);
    const x = t / ACCEL_T;
    return S_BERTH + SPEED * ACCEL_T * (x * x * x - (x * x * x * x) / 2);
  }
  return S_ACCEL + SPEED * (u - (T_CRUISE1 + BRAKE_T + DWELL_T + ACCEL_T));
}

/**
 * Speed along the run at cycle time u.
 * @param {number} u @returns {number}
 */
function vOfU(u) {
  u %= T_CYCLE;
  if (u < T_CRUISE1 || u >= T_CRUISE1 + BRAKE_T + DWELL_T + ACCEL_T) return SPEED;
  if (u < T_CRUISE1 + BRAKE_T) return SPEED * (1 - smooth((u - T_CRUISE1) / BRAKE_T));
  if (u < T_CRUISE1 + BRAKE_T + DWELL_T) return 0;
  return SPEED * smooth((u - (T_CRUISE1 + BRAKE_T + DWELL_T)) / ACCEL_T);
}

// Start where the consist was authored (loco z = 6.0), already easing into
// the brake ramp: with clock = 0 the first frame matches the still everyone
// has already reviewed. Solved once at construction by bisection on the brake
// ramp — construction-time only, never per frame.
const PHI = (() => {
  const target = LEAD_Z - RUN_FROM - S_BRAKE;   // distance into the brake ramp
  let lo = 0;
  let hi = BRAKE_T;
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    const x = mid / BRAKE_T;
    const travelled = SPEED * (mid - BRAKE_T * (x * x * x - (x * x * x * x) / 2));
    if (travelled < target) lo = mid;
    else hi = mid;
  }
  return T_CRUISE1 + (lo + hi) / 2;
})();

/**
 * A 5 s window inside the first post-wrap cruise segment (ms since theme
 * entry), clear of the station pause. Probes that need "the train is simply
 * running" measure here.
 * @type {[number, number]}
 */
const CRUISE_WINDOW = [
  (T_CYCLE - PHI + 0.5) * 1000,
  (T_CYCLE - PHI + 5.5) * 1000,
];

const SMOKE_MAX = 32;
const SMOKE_EVERY = 0.2;       // seconds between puffs while running
const SMOKE_EVERY_IDLE = 0.34; // softer, slower puffs while paused (#251)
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

  function hideAll() {
    if (trainMesh.count !== 0) trainMesh.count = 0;
    if (smokeMesh.count !== 0) smokeMesh.count = 0;
    for (const p of smoke) p.active = false;
    speed = 0;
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
  let drawnLocoZ = RUN_FROM + sOfU(PHI);
  // Current speed along the run (units/sec) — zero while paused or reduced.
  let speed = 0;
  let timeOffset = 0;
  let lastTs = null;
  let needsReset = false;
  let previousU = null;
  function resetState() {
    previousU = null;
    puffTimer = 0;
    drawnLocoZ = RUN_FROM + sOfU(PHI);
    for (const p of smoke) p.active = false;
  }
  function resume(ts) {
    if (lastTs !== null && Number.isFinite(ts)) {
      timeOffset += Math.max(0, ts - lastTs);
    }
    lastTs = ts;
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        const now = globalThis.performance?.now();
        if (Number.isFinite(now)) resume(now);
      }
    });
  }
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
      needsReset = true;
      lastTs = null;
      hideAll();
      return;
    }
    if (needsReset) {
      timeOffset = ts;
      needsReset = false;
      resetState();
    }
    if (lastTs === null) lastTs = ts;

    const moving = !reducedMotion();
    // Keep the schedule continuous when a hidden tab resumes with a new ts.
    const clock = moving ? (ts - timeOffset) * 0.001 : 0;
    const dts = dt > 0 ? Math.min(0.1, dt) : 0;
    lastTs = ts;

    // ---- Placement ---------------------------------------------------
    // Sandbox is cancelled (#306): the run axis came from the camera-relative
    // station anchor, so the consist never sat still in world space and clipped
    // through terrain and the worm — worst on respawn.
    // Arena: TRACK_X / RUN_FROM / RUN_TO / PHASE exactly as before.
    let locoZ, trackX, baseY;
    if (game.sandbox) {
      src = "off";
      needsReset = true;
      lastTs = null;
      hideAll();
      return;
    }
    src = "arena";
    stationIdx = -1;
    runX = TRACK_X;
    trackX = runX;
    baseY = 0;
    runBaseY = 0;
    // issue #251: the schedule — cruise, brake into the berth, dwell, depart.
    const u = (clock + PHI) % T_CYCLE;
    if (previousU !== null && u < previousU) {
      // The consist wraps off-route; do not leave the prior run's steam visible.
      for (const p of smoke) p.active = false;
      puffTimer = 0;
    }
    previousU = u;
    locoZ = RUN_FROM + sOfU(u);
    speed = moving ? vOfU(u) : 0;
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
      // Paused at the platform the engine keeps working: softer, slower
      // puffs than at speed (issue #251).
      const every = speed < 0.01 ? SMOKE_EVERY_IDLE : SMOKE_EVERY;
      puffTimer += dts;
      while (puffTimer >= every) {
        puffTimer -= every;
        spawnPuff(trackX + funnel.x, baseY + funnel.y, locoZ + funnel.z);
      }
    }
    let k = 0;
    for (const p of smoke) {
      if (!p.active) continue;
      p.age += dts;
      if (p.age >= SMOKE_LIFE) { p.active = false; continue; }
      p.y += p.vy * dts;
      p.z += p.drift * dts;
      const t = p.age / SMOKE_LIFE;
      // Bloom then thin out; never a hard pop at either end.
      const sc = 0.3 + 1.25 * Math.sin(Math.PI * Math.min(1, t));
      tmpM.compose(
        tmpP.set(p.x, p.y, p.z),
        unitQ,
        unitS.set(sc, sc * 0.85, sc),
      );
      smokeMesh.setMatrixAt(k, tmpM);
      // Pale steam, not soot (#251): a warm toy train, not a coalburner.
      const grey = 0.8 + 0.16 * p.seed;
      col.setRGB(grey, grey, grey * 1.03);
      smokeMesh.setColorAt(k, col);
      k++;
    }
    smokeMesh.count = k;
    smokeMesh.instanceMatrix.needsUpdate = true;
    if (smokeMesh.instanceColor) smokeMesh.instanceColor.needsUpdate = true;
  }

  /** Compact live state for the headless harness (cf. __xmasFolkDebug). */
  function debug() {
    let puffMaxY = 0;
    let activePuffs = 0;
    for (const p of smoke) {
      if (!p.active) continue;
      activePuffs++;
      if (p.y > puffMaxY) puffMaxY = p.y;
    }
    return {
      theme: game.env.theme,
      src,
      instances: trainMesh.count,
      smoke: smokeMesh.count,
      locoZ: Math.round(drawnLocoZ * 100) / 100,
      speed: Math.round(speed * 1000) / 1000,
      trackX: Math.round(runX * 100) / 100,
      stationIdx,
      consist: CONSIST.length,
      bbox: {
        x: [Math.round(bbox.minX * 100) / 100, Math.round(bbox.maxX * 100) / 100],
        y: [Math.round(bbox.minY * 100) / 100, Math.round(bbox.maxY * 100) / 100],
        z: [Math.round(bbox.minZ * 100) / 100, Math.round(bbox.maxZ * 100) / 100],
      },
      activePuffs,
      puffMaxY: Math.round(puffMaxY * 100) / 100,
    };
  }

  return {
    update,
    resume,
    debug,
    trainMesh,
    smokeMesh,
    mats: [trainMat, smokeMat],
    state: { RUN_FROM, RUN_TO, CYCLE, SPEED, COUPLING, funnel,
      // issue #251 pause contract — the berth is the art's, the schedule is
      // the rig's.
      BERTH_Z, BRAKE_T, ACCEL_T, DWELL: DWELL_T, T_CYCLE,
      cruiseWindow: CRUISE_WINDOW,
      get src() { return src; }, get trackX() { return runX; },
      get stationIdx() { return stationIdx; } },
  };
}
