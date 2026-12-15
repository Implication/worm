// Arctic living rig (issue #254 follow-up): an animated layer over the
// glacier-outpost diorama. It owns the wildlife, walking residents, ice
// fishers, dog-sled team, lift gondolas, drifting weather balloon, the
// observatory's growing signal tower and the visible sun/moon/stars.
// Static geometry stays in decor/arctic*.js; this rig re-draws moving props
// into two instanced batches (matte + glow) and is fully self-gating.
import {
  ARCTIC_PAL as P, B, PROPS, PENGUINS, CABLE, COVE,
} from "../decor/arctic-tables.js";
import {
  EXPEDITION_PROPS, EXPEDITION_PLAN, BALLOON, ROOKERY,
  SEAL_PAN, POLYNYA,
} from "../decor/arctic-expedition-tables.js";
import { arcticDayLook, arcticDayNow } from "../arctic-day.js";

const CABLE_OFF = 0.28;
const STD_MAX = 3200;
const GLOW_MAX = 640;
const TOWER_TIERS = 10;
const TOWER_TIER_TIME = 2.0;
const TOWER_TIER_H = 0.8;

function smoothPathPoint(route, dist) {
  // Ping-pong along a polyline; returns {x, z, dx, dz}.
  let total = 0;
  const segs = [];
  for (let i = 0; i < route.length - 1; i++) {
    const ax = route[i][0], az = route[i][1];
    const bx = route[i + 1][0], bz = route[i + 1][1];
    const len = Math.hypot(bx - ax, bz - az);
    segs.push({ ax, az, bx, bz, len, start: total });
    total += len;
  }
  const loop = total * 2;
  let d = ((dist % loop) + loop) % loop;
  let dir = 1;
  if (d > total) { d = loop - d; dir = -1; }
  for (const s of segs) {
    if (d <= s.start + s.len || s === segs[segs.length - 1]) {
      const t = s.len > 0 ? Math.min(1, Math.max(0, (d - s.start) / s.len)) : 0;
      const dx = (s.bx - s.ax) / (s.len || 1) * dir;
      const dz = (s.bz - s.az) / (s.len || 1) * dir;
      return { x: s.ax + (s.bx - s.ax) * t, z: s.az + (s.bz - s.az) * t, dx, dz };
    }
  }
  return { x: route[0][0], z: route[0][1], dx: 0, dz: 1 };
}

function routeLength(route) {
  let total = 0;
  for (let i = 0; i < route.length - 1; i++) {
    total += Math.hypot(route[i + 1][0] - route[i][0], route[i + 1][1] - route[i][1]);
  }
  return total;
}

function cablePointAt(a, b, t, off) {
  const yaw = Math.atan2(b.x - a.x, b.z - a.z);
  const px = Math.cos(yaw), pz = -Math.sin(yaw);
  return {
    x: a.x + (b.x - a.x) * t + px * off,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t + pz * off,
    yaw,
  };
}

// Rig-only templates (not part of the static prop contract).
const ICE_FISHER = [
  B(0, 0, -0.34, 0.46, 0.52, 0.46, P.TIMBER_D),            // stool
  B(-0.16, 0.16, 0.02, 0.18, 0.24, 0.34, P.DARK),          // legs
  B(0.16, 0.16, 0.02, 0.18, 0.24, 0.34, P.DARK),
  B(0, 0.46, -0.2, 0.56, 0.7, 0.42, P.ORANGE),             // parka torso
  B(0, 0.58, -0.2, 0.6, 0.14, 0.46, P.SNOW),
  B(-0.34, 0.56, 0.05, 0.14, 0.5, 0.16, P.ORANGE),         // arms forward
  B(0.34, 0.56, 0.05, 0.14, 0.5, 0.16, P.ORANGE),
  B(-0.34, 0.98, 0.26, 0.14, 0.12, 0.16, P.SNOW_L),
  B(0.34, 0.98, 0.26, 0.14, 0.12, 0.16, P.SNOW_L),
  B(0, 1.14, -0.2, 0.42, 0.12, 0.38, P.SNOW_L),            // hat brim
  B(0, 1.26, -0.2, 0.38, 0.3, 0.34, P.ORANGE),
  B(0, 1.24, 0.0, 0.24, 0.2, 0.14, P.DARK),
  B(0, 1.24, 0.08, 0.16, 0.06, 0.04, P.AMBER_L, "g"),       // goggles
  B(0.72, 0, 0.1, 0.34, 0.36, 0.34, P.STEEL_D),              // bucket
  B(0.72, 0.36, 0.1, 0.38, 0.06, 0.38, P.STEEL_L),
];
const FISHING_ROD = [
  B(0, 0, 0, 0.055, 1.9, 0.055, P.TIMBER_D),
  B(0, 0.15, 0, 0.09, 0.12, 0.09, P.STEEL_D),
];
const ICE_HOLE = [
  B(0, 0, 0, 0.82, 0.05, 0.82, P.WATER),
  B(-0.46, 0, 0, 0.12, 0.09, 1.0, P.ICE_L),
  B(0.46, 0, 0, 0.12, 0.09, 1.0, P.SNOW_L),
  B(0, 0, -0.46, 1.0, 0.09, 0.12, P.ICE_L),
  B(0, 0, 0.46, 1.0, 0.09, 0.12, P.ICE_L),
  B(0.12, 0.05, -0.08, 0.28, 0.03, 0.22, P.WATER_S),
];
const GONDOLA_RIDERS = [
  // silhouette riders framed inside the gondola windows on both faces
  B(-0.2, -1.48, 0.405, 0.24, 0.30, 0.05, P.RED),
  B(-0.2, -1.28, 0.41, 0.2, 0.18, 0.05, P.SNOW_L),
  B(0.22, -1.48, 0.405, 0.24, 0.30, 0.05, P.ORANGE),
  B(0.22, -1.28, 0.41, 0.2, 0.18, 0.05, P.SNOW_L),
  B(-0.2, -1.48, -0.405, 0.24, 0.30, 0.05, P.ORANGE),
  B(-0.2, -1.28, -0.41, 0.2, 0.18, 0.05, P.SNOW_L),
  B(0.22, -1.48, -0.405, 0.24, 0.30, 0.05, P.RED),
  B(0.22, -1.28, -0.41, 0.2, 0.18, 0.05, P.SNOW_L),
];
const TOWER_TIER = [
  B(-0.34, 0, -0.34, 0.09, TOWER_TIER_H, 0.09, P.STEEL_D),
  B(0.34, 0, -0.34, 0.09, TOWER_TIER_H, 0.09, P.STEEL_D),
  B(-0.34, 0, 0.34, 0.09, TOWER_TIER_H, 0.09, P.STEEL_D),
  B(0.34, 0, 0.34, 0.09, TOWER_TIER_H, 0.09, P.STEEL_D),
  B(0, 0.32, -0.34, 0.78, 0.07, 0.07, P.STEEL),
  B(0, 0.32, 0.34, 0.78, 0.07, 0.07, P.STEEL),
  B(-0.34, 0.32, 0, 0.07, 0.07, 0.78, P.STEEL),
  B(0.34, 0.32, 0, 0.07, 0.07, 0.78, P.STEEL),
  B(0, 0.7, -0.34, 0.9, 0.08, 0.08, P.STEEL_D),
  B(0, 0.7, 0.34, 0.9, 0.08, 0.08, P.STEEL_D),
  B(-0.34, 0.7, 0, 0.08, 0.08, 0.9, P.STEEL_D),
  B(0.34, 0.7, 0, 0.08, 0.08, 0.9, P.STEEL_D),
];
const TOWER_TOP = [
  B(-0.34, 0.7, 0, 0.9, 0.1, 1.3, P.TIMBER_L),
  B(0, 0.8, -0.45, 0.1, 1.35, 0.1, P.STEEL_D),
  B(0, 1.55, 0.3, 0.6, 0.48, 0.12, P.STEEL_L),
  B(0, 1.72, 0.3, 0.18, 0.18, 0.2, P.STEEL_D),
  B(0, 2.15, 0, 0.15, 0.6, 0.15, P.STEEL_D),
  B(0, 2.75, 0, 0.24, 0.24, 0.24, P.BEACON, "g"),
];
const BALLOON_AIR = [
  B(0, 0, 0, 0.8, 0.4, 0.8, P.SNOW_D),
  B(0, 0.4, 0, 1.7, 0.75, 1.7, P.SNOW_D),
  B(0, 1.15, 0, 2.6, 1.3, 2.6, P.SNOW_L),
  B(0, 1.6, 0, 2.68, 0.32, 2.68, P.RED),
  B(0, 2.45, 0, 2.0, 1.15, 2.0, P.SNOW_L),
  B(0, 3.6, 0, 1.0, 0.6, 1.0, P.SNOW_D),
  B(-1.37, 0.9, 0, 0.14, 0.9, 0.9, P.RED_D),
  B(1.37, 0.9, 0, 0.14, 0.9, 0.9, P.RED_D),
  B(0, 4.2, 0, 0.16, 0.16, 0.16, P.BEACON, "g"),
];
const BALLOON_PKG = [
  B(0, 0, 0, 0.72, 0.52, 0.72, P.STEEL_D),
  B(0, 0.52, 0, 0.18, 0.38, 0.18, P.STEEL_D),
  B(0, 0.15, 0.38, 0.1, 0.1, 0.1, P.AMBER_L, "g"),
  B(0.5, 0.05, 0, 0.2, 0.28, 0.2, P.BRASS),
];

const WALK_ROUTES = [
  [[-11.0, 22.6], [-5.0, 23.2], [0.0, 23.6], [5.0, 23.2], [10.0, 23.4], [15.0, 22.4], [19.5, 20.6], [21.5, 17.0]],
  [[23.2, -8.8], [24.4, -2.0], [24.6, 4.0], [24.8, 10.0], [25.4, 15.8], [24.0, 19.5], [21.5, 20.4], [16.5, 20.8]],
  [[-12.2, 12.8], [-15.8, 17.0], [-18.4, 20.2], [-19.4, 24.4], [-23.8, 25.6], [-28.6, 26.4]],
  [[-14.0, 13.2], [-12.0, 10.4], [-12.4, 5.0], [-10.6, 1.0], [-8.8, -4.0]],
  [[-16.0, 31.2], [-9.0, 32.0], [-2.0, 31.5], [5.0, 31.6], [11.0, 31.2], [16.0, 30.4]],
];

const DOG_ROUTE = [
  [-17.8, 29.4], [-10.0, 29.2], [0.0, 29.8], [10.0, 29.2], [18.5, 28.8],
  [21.5, 26.8], [21.6, 22.2], [19.0, 18.3], [13.5, 16.9], [4.0, 16.2],
  [-5.0, 16.8], [-13.5, 18.0], [-17.2, 23.4],
];

export function createArcticRig(THREE, ctx) {
  const { box, scene, game, anchors } = ctx;

  const matStd = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.82, metalness: 0.04, fog: false,
  });
  const matGlow = new THREE.MeshBasicMaterial({
    color: 0xffffff, fog: false, toneMapped: false,
  });
  const stdMesh = new THREE.InstancedMesh(box, matStd, STD_MAX);
  const glowMesh = new THREE.InstancedMesh(box, matGlow, GLOW_MAX);
  for (const m of [stdMesh, glowMesh]) {
    m.frustumCulled = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.count = 0;
    scene.add(m);
  }

  // --- Template compilation -------------------------------------------------
  const TEMPLATE_SRC = Object.assign({}, PROPS, EXPEDITION_PROPS, {
    IceFisher: ICE_FISHER,
    FishingRod: FISHING_ROD,
    IceHole: ICE_HOLE,
    gondolaRiders: GONDOLA_RIDERS,
    towerTier: TOWER_TIER,
    towerTop: TOWER_TOP,
    balloonAir: BALLOON_AIR,
    balloonPkg: BALLOON_PKG,
  });
  const TEMPLATES = {};
  for (const [name, tmpl] of Object.entries(TEMPLATE_SRC)) {
    TEMPLATES[name] = tmpl.map((rel) => {
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(rel.x, rel.y + rel.sy / 2, rel.z),
        new THREE.Quaternion(),
        new THREE.Vector3(rel.sx, rel.sy, rel.sz),
      );
      return { m, color: new THREE.Color(rel.c), glow: rel.k === "g" };
    });
  }

  const v = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const eul = new THREE.Euler();
  const quat = new THREE.Quaternion();
  const parentM = new THREE.Matrix4();
  const outM = new THREE.Matrix4();
  const col = new THREE.Color();
  let si = 0, gi = 0;

  function putMatrix(layerGlow, matrix, color) {
    if (layerGlow) {
      if (gi >= GLOW_MAX) return;
      glowMesh.setMatrixAt(gi, matrix);
      glowMesh.setColorAt(gi, color);
      gi++;
    } else {
      if (si >= STD_MAX) return;
      stdMesh.setMatrixAt(si, matrix);
      stdMesh.setColorAt(si, color);
      si++;
    }
  }

  function drawRaw(layerGlow, x, y, z, sx, sy, sz, color, yaw = 0, pitch = 0, roll = 0) {
    v.set(x, y, z);
    eul.set(pitch, yaw, roll, "YXZ");
    quat.setFromEuler(eul);
    scl.set(sx, sy, sz);
    outM.compose(v, quat, scl);
    putMatrix(layerGlow, outM, color);
  }

  /** Draw a prop template. Base y = py; tilt lifts/rotates around the base. */
  function draw(name, px, py, pz, yaw, s = 1, tilt = null) {
    const parts = TEMPLATES[name];
    if (!parts) return;
    const pitch = tilt && tilt.pitch || 0;
    const roll = tilt && tilt.roll || 0;
    const lift = tilt && tilt.lift || 0;
    const sc = tilt && tilt.sy != null ? tilt.sy : s;
    v.set(px + (tilt && tilt.dx || 0), py + lift, pz + (tilt && tilt.dz || 0));
    eul.set(pitch, yaw, roll, "YXZ");
    quat.setFromEuler(eul);
    scl.set(s, sc, s);
    parentM.compose(v, quat, scl);
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      outM.multiplyMatrices(parentM, part.m);
      putMatrix(part.glow, outM, part.color);
    }
  }

  function localPoint(px, pz, yaw, lx, lz) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    return { x: px + lx * c + lz * s, z: pz - lx * s + lz * c };
  }

  // --- Entity state ---------------------------------------------------------
  const penguins = [];
  for (const [name, x, z, deg, s, baseY] of PENGUINS) {
    penguins.push({
      name, x, z, baseY, s, ry0: (deg * Math.PI) / 180,
      rad: 0.24 + (s < 0.8 ? 0.22 : 0.2),
      spd: s < 0.8 ? 1.5 : 0.8 + (penguins.length % 3) * 0.12,
      ph: penguins.length * 1.91,
      chick: s < 0.8, rookery: false, cove: true, free: false,
    });
  }
  for (const [name, x, z, deg, s, baseY] of EXPEDITION_PLAN) {
    if (name !== "penguinEmperor" && name !== "penguinEmperorChick") continue;
    const chick = name === "penguinEmperorChick";
    // Stay inside the rookery shelf bounds.
    const minX = ROOKERY.x - ROOKERY.w / 2 + 1.05, maxX = ROOKERY.x + ROOKERY.w / 2 - 1.05;
    const minZ = ROOKERY.z - ROOKERY.d / 2 + 0.85, maxZ = ROOKERY.z + ROOKERY.d / 2 - 0.85;
    penguins.push({
      name, x, z, baseY, s, ry0: (deg * Math.PI) / 180,
      rad: chick ? 0.28 : 0.16 + (penguins.length % 3) * 0.05,
      spd: chick ? 2.1 : 0.55 + (penguins.length % 4) * 0.09,
      ph: penguins.length * 1.37,
      chick, rookery: true, cove: false, free: false, minX, maxX, minZ, maxZ,
    });
  }
  // Extra life along the ice sea / coast around the ship's bow.
  const EXTRA_COAST_PENGUINS = [
    [-47.6, 0.6, 0.95], [-46.4, 1.7, 1.05], [-45.3, 0.4, 0.9],
    [-44.1, 2.1, 1.0], [-42.9, 0.7, 0.92], [-41.7, 2.6, 1.02],
    [-47.0, 3.2, 0.88], [-44.8, 3.6, 0.98],
  ];
  for (let i = 0; i < EXTRA_COAST_PENGUINS.length; i++) {
    const [x, z, s] = EXTRA_COAST_PENGUINS[i];
    penguins.push({
      name: "penguin", x, z, baseY: 0.02, s, ry0: i * 0.8,
      rad: 0.35 + (i % 3) * 0.12, spd: 0.75 + (i % 3) * 0.14,
      ph: 20 + i * 1.63, chick: false, rookery: false, cove: false, free: true,
    });
  }
  // Foreground ice-shelf colony: keeps the outer apron alive with waddling
  // emperors + chicks and pairs of hauled-out seals.
  const FOREGROUND_PENGUINS = [
    [10.2, 33.0, 1.05, 0], [11.6, 34.1, 1.12, 0], [13.0, 33.2, 1.04, 1],
    [12.1, 35.2, 1.1, 0], [14.3, 34.6, 1.08, 0], [9.2, 34.8, 0.98, 1],
    [15.2, 33.4, 1.0, 0], [11.0, 36.1, 1.06, 0],
  ];
  for (let i = 0; i < FOREGROUND_PENGUINS.length; i++) {
    const [x, z, s, chick] = FOREGROUND_PENGUINS[i];
    penguins.push({
      name: chick ? "penguinEmperorChick" : "penguinEmperor", x, z, baseY: 0.02, s, ry0: i * 0.7,
      rad: 0.34 + (i % 3) * 0.1, spd: 0.6 + (i % 4) * 0.12,
      ph: 40 + i * 1.53, chick: !!chick, rookery: false, cove: false, free: true,
    });
  }

  const seals = [];
  for (const [name, x, z, deg, s, baseY] of EXPEDITION_PLAN) {
    if (name !== "seal" && name !== "sealPup") continue;
    seals.push({
      name, x, z, deg: (deg * Math.PI) / 180, s, baseY: baseY || 0,
      ph: seals.length * 1.47, pup: name === "sealPup",
      swimming: false,
    });
  }
  // Two seals bobbing in the polynya + a third hauled out on the ice edge.
  const EXTRA_SWIM_SEALS = [
    [-45.6, 22.8, 0.55, 0.9], [-48.3, 21.9, 0.5, 2.2],
  ];
  for (let i = 0; i < EXTRA_SWIM_SEALS.length; i++) {
    const [x, z, s, ph] = EXTRA_SWIM_SEALS[i];
    seals.push({ name: "seal", x, z, deg: i * 1.7, s, baseY: -0.1, ph, pup: false, swimming: true });
  }
  seals.push({ name: "seal", x: -43.2, z: 22.9, deg: 0.9, s: 0.7, baseY: 0.02, ph: 4.1, pup: false, swimming: false });
  seals.push({ name: "seal", x: 17.0, z: 35.6, deg: 2.1, s: 0.78, baseY: 0.02, ph: 1.3, pup: false, swimming: false });
  seals.push({ name: "sealPup", x: 17.9, z: 36.4, deg: 1.2, s: 1.0, baseY: 0.02, ph: 3.4, pup: true, swimming: false });
  seals.push({ name: "seal", x: 6.8, z: 36.7, deg: 4.0, s: 0.72, baseY: 0.02, ph: 2.2, pup: false, swimming: false });

  const narwhals = [];
  for (const [name, x, z, deg, s, baseY] of EXPEDITION_PLAN) {
    if (name !== "narwhal") continue;
    narwhals.push({
      x, z, deg: (deg * Math.PI) / 180, s, baseY: baseY || 0,
      ph: narwhals.length * 2.4, spd: 0.55 + narwhals.length * 0.06,
    });
  }
  narwhals.push({ x: -48.6, z: 23.1, deg: 0.4, s: 0.45, baseY: -0.15, ph: 3.3, spd: 0.72 });

  const walkers = [];
  for (const [name, x, z, deg, s] of EXPEDITION_PLAN) {
    if (name !== "personRed" && name !== "personBlue" && name !== "personAmber") continue;
    const routeIdx = walkers.length % WALK_ROUTES.length;
    const route = WALK_ROUTES[routeIdx];
    const len = routeLength(route);
    // Spread residents along each route with alternating travel directions.
    const lane = Math.floor(walkers.length / WALK_ROUTES.length);
    const start = ((routeIdx * 0.21 + lane * 0.31 + 0.08) % 1) * len * 2;
    walkers.push({
      name, s, route, len,
      d: start,
      walkLen: len,
      speed: 0.62 + (walkers.length % 4) * 0.11,
      ph: walkers.length * 1.23,
      stepHz: 1.25 + (walkers.length % 3) * 0.15,
    });
  }

  const fishers = [];
  const FISH_ANGLES = [205, 335, 130, 40];
  for (let i = 0; i < FISH_ANGLES.length; i++) {
    const a = (FISH_ANGLES[i] * Math.PI) / 180;
    const x = COVE.x + Math.cos(a) * COVE.rx * COVE.rim;
    const z = COVE.z + Math.sin(a) * COVE.rz * COVE.rim;
    const dx = COVE.x - x, dz = COVE.z - z;
    fishers.push({ x, z, yaw: Math.atan2(dx, dz), ph: i * 1.71, y: 0.30 });
  }
  // Foreground ice-fishing camp on the frozen sea shelf (plus a windbreak).
  const SEA_FISHERS = [
    [-12.2, 33.4, 0.2, 5.1], [-4.6, 35.1, -0.15, 6.8], [3.8, 34.0, 0.12, 8.3],
  ];
  for (const [x, z, yaw, ph] of SEA_FISHERS) {
    fishers.push({ x, z, yaw, ph, y: 0.02 });
  }

  // Arctic terns circling the whole outpost — movement in the open sky band.
  const terns = [];
  for (let i = 0; i < 10; i++) {
    terns.push({
      rx: 24 + (i % 4) * 6.5,
      rz: 19 + (i % 3) * 6.0,
      y: 9 + (i % 5) * 1.55,
      spd: (i % 2 ? 0.32 : 0.24) + (i % 3) * 0.03,
      ph: i * 1.72,
      bank: 0.18 + (i % 3) * 0.05,
    });
  }
  const motionInfo = {
    penguin: [0, 0, 0], walker: [0, 0], dog: [0, 0], balloon: [0, 0, 0],
    gondola: [0, 0, 0], narwhal: [0, 0, 0], tern: [0, 0, 0], terns: terns.length,
  };

  const dogLen = routeLength(DOG_ROUTE);
  let dogDist = dogLen * 0.35;

  // Static placeholder for the ice-fishing spots so their holes are part of
  // the scene even while the anglers bob.
  let lastGen = -1;
  let lastDay = null;
  let t = 0;

  function updateMesh() {
    stdMesh.count = si;
    glowMesh.count = gi;
    if (si) {
      stdMesh.instanceMatrix.needsUpdate = true;
      if (stdMesh.instanceColor) stdMesh.instanceColor.needsUpdate = true;
    }
    if (gi) {
      glowMesh.instanceMatrix.needsUpdate = true;
      if (glowMesh.instanceColor) glowMesh.instanceColor.needsUpdate = true;
    }
  }

  function drawSunMoonStars(day, polarNight) {
    const theta = day.phase * Math.PI * 2;
    if (!polarNight) {
      const sunEl = Math.sin(theta);
      if (sunEl > -0.06) {
        const sx = Math.cos(theta) * 64;
        const sy = 4 + Math.max(-0.06, sunEl) * 11;
        const sz = -56 - Math.max(0, sunEl) * 4;
        col.set(day.sunGlow);
        drawRaw(true, sx, sy, sz, 4.8, 4.8, 4.8, col);
        drawRaw(true, sx - 3.8, sy, sz, 2.7, 2.7, 2.7, col);
        drawRaw(true, sx + 3.8, sy, sz, 2.7, 2.7, 2.7, col);
        drawRaw(true, sx, sy + 3.8, sz, 2.7, 2.7, 2.7, col);
        drawRaw(true, sx, sy - 3.8, sz,2.7, 2.7, 2.7, col);
      }
      if (-sunEl > 0.02) {
        const mt = theta + Math.PI;
        const mx = Math.cos(mt) * 64;
        const my = 4 + (-sunEl) * 11;
        const mz = -56 - Math.max(0, -sunEl) * 4;
        col.set(day.moonGlow);
        drawRaw(true, mx, my, mz, 3.4, 3.4, 3.4, col);
        drawRaw(true, mx - 2.7, my, mz, 1.8, 1.8, 1.8, col);
        drawRaw(true, mx + 2.7, my, mz, 1.8, 1.8, 1.8, col);
        drawRaw(true, mx, my + 2.7, mz, 1.8, 1.8, 1.8, col);
        drawRaw(true, mx, my - 2.7, mz, 1.8, 1.8, 1.8, col);
      }
    }
    const starAlpha = polarNight ? 0.95 : day.starAlpha;
    if (starAlpha > 0.02) {
      for (let i = 0; i < 56; i++) {
        const az = (i / 56) * Math.PI * 2 + (i % 5) * 0.17;
        const el = 0.16 + ((i * 37) % 53) / 53 * 1.05;
        const r = 74;
        const x = Math.cos(az) * Math.cos(el) * r;
        const y = 4 + Math.sin(el) * 18;
        const z = -60 - Math.abs(Math.cos(az)) * 6;
        const sz = 0.22 + ((i * 13) % 5) * 0.07;
        col.set("#e0f2fe").multiplyScalar(0.35 + 0.65 * starAlpha);
        drawRaw(true, x, y, z, sz, sz, sz, col);
      }
    }
  }

  function update(dt, ts) {
    const active = game.env && game.env.theme === "ARCTIC" && !game.sandbox;
    if (!active) {
      if (stdMesh.count || glowMesh.count) {
        stdMesh.count = 0;
        glowMesh.count = 0;
      }
      stdMesh.visible = false;
      glowMesh.visible = false;
      return;
    }
    stdMesh.visible = true;
    glowMesh.visible = true;

    const gen = anchors && anchors.gen;
    if (gen !== lastGen) {
      lastGen = gen;
      t = 0;
    }
    t += dt;
    si = 0;
    gi = 0;

    const weather = game.env.weather;
    const polarNight = weather === "AURORA" || weather === "METEORS";
    const day = polarNight
      ? Object.assign(arcticDayLook(0.75), { day: 0, night: 1, starAlpha: 1 })
      : arcticDayNow(ts);

    // --- Sun, moon and polar stars --------------------------------------
    drawSunMoonStars(day, polarNight);

    // --- Cove, rookery and coast penguins (waddle + hop) ---------------
    for (const e of penguins) {
      const w = t * e.spd + e.ph;
      let x = e.x + Math.cos(w) * e.rad + Math.sin(w * 0.37 + 1.1) * e.rad * 0.45;
      let z = e.z + Math.sin(w * 1.13) * e.rad * 0.85 + Math.cos(w * 0.61) * e.rad * 0.3;
      if (e.rookery) {
        x = Math.max(e.minX, Math.min(e.maxX, x));
        z = Math.max(e.minZ, Math.min(e.maxZ, z));
      } else if (e.cove) {
        // Keep cove penguins on their floes / rim and out of the open water.
        const dx = (x - COVE.x) / (COVE.rx * 1.02);
        const dz = (z - COVE.z) / (COVE.rz * 1.02);
        const r = dx * dx + dz * dz;
        if (r > 1.0) {
          x = e.x + (x - e.x) * 0.4;
          z = e.z + (z - e.z) * 0.4;
        }
      }
      const dx = -Math.sin(w) * 1.0;
      const dz = Math.cos(w * 1.13) * 1.13;
      const yaw = Math.atan2(dx, dz);
      const waddle = Math.sin(w * 2.4) * (e.chick ? 0.2 : 0.14);
      const hop = Math.abs(Math.sin(w * (e.chick ? 3.6 : 2.2))) * (e.chick ? 0.11 : 0.035);
      draw(e.name, x, e.baseY, z, yaw, e.s, { roll: waddle, lift: hop });
      if (e === penguins[0]) { motionInfo.penguin[0] = x; motionInfo.penguin[1] = e.baseY + hop; motionInfo.penguin[2] = z; }
    }

    // --- Seals: hauled-out bobs + swimming heads in the polynya ---------
    for (const e of seals) {
      if (e.swimming) {
        const w = t * 0.7 + e.ph;
        const x = e.x + Math.cos(w * 0.6) * 0.45;
        const z = e.z + Math.sin(w * 0.6) * 0.35;
        const bob = Math.sin(w * 2.0) * 0.07;
        draw(e.name, x, e.baseY + bob, z, e.deg + Math.cos(w * 0.6) * 0.5, e.s, { pitch: Math.sin(w * 2.0) * 0.08 });
      } else {
        const w = t * 0.85 + e.ph;
        const sway = Math.sin(w) * (e.pup ? 0.5 : 0.28);
        const bob = Math.abs(Math.sin(w * 0.8)) * 0.035;
        const yaw = e.deg + sway;
        const x = e.x + Math.cos(w * 0.5) * 0.08;
        const z = e.z + Math.sin(w * 0.5) * 0.05;
        draw(e.name, x, e.baseY + bob, z, yaw, e.s, { roll: Math.sin(w * 1.6) * 0.07 });
      }
    }

    // --- Narwhals surfacing / breaching in the polynya ------------------
    for (const e of narwhals) {
      const ph = e.ph + t * e.spd;
      const rise = 0.5 + 0.5 * Math.sin(ph);
      const breath = Math.pow(rise, 2.2);
      const x = e.x + Math.cos(ph * 0.35) * 0.55;
      const z = e.z + Math.sin(ph * 0.35) * 0.45;
      const y = e.baseY - 0.5 + breath * 1.45;
      const pitch = -Math.cos(ph) * 0.42;
      const yaw = e.deg + Math.sin(ph * 0.35) * 0.28;
      if (breath > 0.01) draw("narwhal", x, y, z, yaw, e.s, { pitch });
      if (e === narwhals[0]) { motionInfo.narwhal[0] = x; motionInfo.narwhal[1] = y; motionInfo.narwhal[2] = z; }
    }

    // --- Residents walking the cleared outpost paths --------------------
    for (const e of walkers) {
      const activeBeat = ((t * 0.08 + e.ph * 0.13) % 1) < 0.84;
      if (activeBeat) e.d += e.speed * dt;
      const p = smoothPathPoint(e.route, e.d);
      const yaw = Math.atan2(p.dx, p.dz);
      const step = t * e.stepHz * Math.PI * 2 + e.ph;
      const bob = activeBeat ? Math.abs(Math.sin(step)) * 0.055 : 0;
      const roll = activeBeat ? Math.sin(step) * 0.055 : 0;
      draw(e.name, p.x, 0.02 + bob, p.z, yaw, e.s, { roll });
      if (e === walkers[0]) { motionInfo.walker[0] = p.x; motionInfo.walker[1] = p.z; }
    }

    // --- Ice fishers on the cove rim + frozen foreground shelf ----------
    draw("tentTeal", -16.4, 0.02, 35.7, 0.5, 0.78, null);
    draw("crateStack", -8.4, 0.02, 37.0, 0.3, 0.55, null);
    for (const e of fishers) {
      const bob = Math.sin(t * 0.9 + e.ph) * 0.035;
      const yaw = e.yaw;
      // dark open-water hole cut into the rim in front of the angler
      const hole = localPoint(e.x, e.z, yaw, 0, 1.08);
      draw("IceHole", hole.x, e.y + 0.012, hole.z, yaw, 1, null);
      draw("IceFisher", e.x, e.y, e.z, yaw, 1, { lift: bob, pitch: bob * 0.25, roll: Math.sin(t * 0.7 + e.ph) * 0.02 });
      const grip = localPoint(e.x, e.z, yaw, 0, 0.46);
      const rodPitch = 0.72 + Math.sin(t * 1.4 + e.ph) * 0.07;
      draw("FishingRod", grip.x, e.y + 1.06, grip.z, yaw, 1, { pitch: rodPitch, roll: Math.sin(t * 0.8 + e.ph) * 0.05 });
      // line from rod tip down to the hole
      const tipLocalZ = 0.46 + Math.sin(rodPitch) * 1.9;
      const tipY = e.y + 1.06 + Math.cos(rodPitch) * 1.9;
      const tip = localPoint(e.x, e.z, yaw, 0, tipLocalZ);
      const lineMid = localPoint(e.x, e.z, yaw, 0, (tipLocalZ + 1.08) / 2);
      col.set(P.STEEL_L).multiplyScalar(0.85);
      drawRaw(false, lineMid.x, (tipY + e.y) / 2, lineMid.z, 0.03, Math.max(0.05, tipY - e.y), 0.03, col);
    }

    // --- Dog-sled team running the outer trail --------------------------
    dogDist += dt * 2.35;
    const dp = smoothPathPoint(DOG_ROUTE, dogDist);
    const dogYaw = Math.atan2(dp.dx, dp.dz);
    motionInfo.dog[0] = dp.x; motionInfo.dog[1] = dp.z;
    draw("dogSled", dp.x, 0.02 + Math.abs(Math.sin(t * 5.0)) * 0.025, dp.z, dogYaw, 1, {
      roll: Math.sin(t * 5.0) * 0.025, pitch: Math.sin(t * 5.0 + 0.7) * 0.02,
    });
    const DOG_SLOTS = [[-0.46, 1.65], [0.46, 1.72], [-0.46, 2.75], [0.46, 2.82]];
    for (let i = 0; i < DOG_SLOTS.length; i++) {
      const [lx, lz] = DOG_SLOTS[i];
      const p = localPoint(dp.x, dp.z, dogYaw, lx, lz);
      const step = t * 5.0 * Math.PI + i * 1.4;
      draw("husky", p.x, 0.02, p.z, dogYaw + Math.sin(step * 0.25) * 0.08, i & 1 ? 0.95 : 1.0, {
        lift: Math.abs(Math.sin(step)) * 0.07, roll: Math.sin(step) * 0.05, pitch: Math.sin(step + 0.5) * 0.04,
      });
    }
    const musherPos = localPoint(dp.x, dp.z, dogYaw, 0, -1.55);
    const mStep = t * 5.4 * Math.PI;
    draw("personAmber", musherPos.x, 0.02 + Math.abs(Math.sin(mStep)) * 0.06, musherPos.z, dogYaw, 1, {
      roll: Math.sin(mStep) * 0.06,
    });

    // --- Lift gondolas shuttling the two cable spans --------------------
    // Travel stays clear of the top/lower stations and the lattice pylon
    // (u is clamped to the open middle of each span so cabins never mesh).
    const spans = [
      { a: CABLE.upper, b: CABLE.pylon, off: CABLE_OFF, base: 0.42, amp: 0.25, rate: 0.11, ph: 0.2, flip: 0 },
      { a: CABLE.pylon, b: CABLE.lower, off: -CABLE_OFF, base: 0.56, amp: 0.24, rate: 0.13, ph: 2.1, flip: Math.PI },
    ];
    for (let spi = 0; spi < spans.length; spi++) {
      const sp = spans[spi];
      const u = sp.base + sp.amp * Math.sin(t * sp.rate * 2 + sp.ph);
      const g = cablePointAt(sp.a, sp.b, u, sp.off);
      if (spi === 0) { motionInfo.gondola[0] = g.x; motionInfo.gondola[1] = g.y; motionInfo.gondola[2] = g.z; }
      const sway = Math.sin(t * 1.2 + sp.ph) * 0.035;
      draw("gondola", g.x, g.y, g.z, g.yaw + sp.flip, 1, { roll: sway });
      draw("gondolaRiders", g.x, g.y, g.z, g.yaw + sp.flip, 1, { roll: sway });
    }

    // --- Growing signal tower above the radio mast ----------------------
    const bcn = anchors && anchors.beacon && anchors.beacon[0];
    const tx = bcn && bcn.id === "beacon" ? bcn.x : 20.2;
    const tz = bcn && bcn.id === "beacon" ? bcn.z : -5.2;
    const tipY = bcn && bcn.id === "beacon" ? bcn.tipY : 7.02;
    const build = Math.min(TOWER_TIERS, t / TOWER_TIER_TIME);
    let topY = tipY;
    for (let i = 0; i < TOWER_TIERS; i++) {
      const k = Math.min(1, Math.max(0, build - i));
      if (k <= 0) break;
      const y = tipY + 0.05 + i * TOWER_TIER_H;
      const s = 0.55 + 0.45 * k;
      draw("towerTier", tx, y, tz, 0, s, { lift: (1 - k) * 0.22 });
      if (i === 3 || i === 6 || i === 8) {
        col.set(P.TIMBER_L);
        drawRaw(false, tx, y + 0.02, tz, 1.18, 0.08, 1.05, col);
      }
      topY = y + TOWER_TIER_H * k;
    }
    if (build >= 1) {
      draw("towerTop", tx, tipY + 0.05 + (TOWER_TIERS - 1) * TOWER_TIER_H, tz, 0, 1, null);
    } else if (build > 0) {
      // A single work-light marks the current top while the tower rises; the
      // completed tower's roof beacon comes from towerTop (no floating cubes).
      const blink = 0.55 + 0.45 * Math.sin(t * 3.4);
      col.set(P.BEACON).multiplyScalar(0.6 + 0.4 * blink);
      drawRaw(true, tx, topY + 0.12, tz, 0.22, 0.22, 0.22, col);
    }

    // --- Weather balloon drifting across the whole outpost --------------
    const phB = t * 0.16;
    const bx = Math.sin(phB) * 27 + Math.sin(t * 0.07 + 1.0) * 8;
    const bz = -2 + Math.cos(t * 0.13) * 20;
    const by = 14.5 + Math.sin(t * 0.4) * 0.8 + Math.cos(t * 0.11) * 1.8;
    const bDx = Math.cos(phB) * 27 * 0.16 + Math.cos(t * 0.07 + 1.0) * 8 * 0.07;
    const bDz = -Math.sin(t * 0.13) * 20 * 0.13;
    const bYaw = Math.atan2(bDx, bDz);
    const bRoll = Math.sin(t * 0.5) * 0.05;
    motionInfo.balloon[0] = bx; motionInfo.balloon[1] = by; motionInfo.balloon[2] = bz;
    draw("balloonAir", bx, by, bz, bYaw, 1, { roll: bRoll, pitch: Math.sin(t * 0.35 + 1) * 0.03 });
    const pkg = localPoint(bx, bz, bYaw, 0, -0.55);
    draw("balloonPkg", pkg.x, by - 1.85, pkg.z, bYaw, 1, { roll: -bRoll * 0.7 });
    // short stepped tether between envelope mouth and instrument package
    col.set(P.STEEL_L);
    drawRaw(false, bx, by - 0.95, bz, 0.055, 1.85, 0.055, col);

    // --- Soft voxel cloud puffs drifting across the polar sky ----------
    for (let i = 0; i < 5; i++) {
      const spd = 0.22 + (i % 3) * 0.08;
      const x = (((i * 23 + t * spd + 80) % 160) + 160) % 160 - 80;
      const y = 18 + (i % 3) * 2.6;
      const z = -52 - (i % 2) * 6;
      col.set(i % 2 ? "#e8f2fc" : "#f3f9ff").multiplyScalar(0.14 + 0.86 * day.day);
      drawRaw(true, x, y, z, 8.0 + (i % 2) * 1.8, 1.8, 3.0, col);
      drawRaw(true, x - 2.8, y - 0.45, z + 0.15, 4.6, 1.3, 2.5, col);
      drawRaw(true, x + 2.4, y + 0.9, z - 0.1, 4.4, 1.6, 2.4, col);
      drawRaw(true, x - 0.8, y + 1.4, z, 3.2, 1.5, 2.3, col);
    }

    // --- Arctic terns wheeling across the sky ---------------------------
    for (let i = 0; i < terns.length; i++) {
      const e = terns[i];
      const ang = t * e.spd + e.ph;
      const x = Math.cos(ang) * e.rx;
      const z = -5 + Math.sin(ang) * e.rz;
      const y = e.y + Math.sin(t * 0.55 + e.ph) * 0.7;
      const dx = -Math.sin(ang) * e.rx;
      const dz = Math.cos(ang) * e.rz;
      const yaw = Math.atan2(dx, dz);
      const bank = Math.sin(ang) * e.bank;
      const flap = Math.sin(t * 7.2 + e.ph * 2.1);
      if (i === 0) { motionInfo.tern[0] = x; motionInfo.tern[1] = y; motionInfo.tern[2] = z; }
      col.set(P.STEEL_L);
      drawRaw(false, x, y, z, 0.22, 0.12, 0.52, col, yaw, 0, bank);
      const wl = localPoint(x, z, yaw, -0.42, 0);
      const wr = localPoint(x, z, yaw, 0.42, 0);
      col.set(P.SNOW_L);
      drawRaw(false, wl.x, y + flap * 0.18, wl.z, 0.62, 0.045, 0.24, col, yaw, 0, bank + 0.28 + flap * 0.4);
      drawRaw(false, wr.x, y + flap * 0.18, wr.z, 0.62, 0.045, 0.24, col, yaw, 0, bank - 0.28 - flap * 0.4);
      drawRaw(false, x, y, z + 0.3, 0.08, 0.08, 0.22, col, yaw, 0, 0);
    }

    // Keep cart props untouched in the static layer; balloon now flies free.
    void BALLOON; void SEAL_PAN; void POLYNYA;
    lastDay = day;

    updateMesh();
  }

  function debug() {
    const bcn = anchors && anchors.beacon && anchors.beacon[0];
    const active = !!(game.env && game.env.theme === "ARCTIC" && !game.sandbox);
    return {
      active,
      stdInstances: si,
      glowInstances: gi,
      penguins: penguins.length,
      seals: seals.length,
      narwhals: narwhals.length,
      walkers: walkers.length,
      fishers: fishers.length,
      towerStage: Math.min(TOWER_TIERS, t / TOWER_TIER_TIME),
      towerAnchor: bcn && bcn.id === "beacon" ? { x: bcn.x, z: bcn.z, tipY: bcn.tipY } : null,
      clock: t,
      motion: motionInfo,
      day: lastDay ? { phase: lastDay.phase, day: lastDay.day, night: lastDay.night } : null,
    };
  }

  return { update, debug, mats: [matStd, matGlow], meshes: [stdMesh, glowMesh] };
}
