// Entity roster for the ARCTIC living rig (penguins, seals, narwhals,
// walkers, fishers, terns). Built once at rig creation; update() mutates in place.
import { PENGUINS, COVE } from "../decor/arctic-tables.js";
import { EXPEDITION_PLAN, ROOKERY } from "../decor/arctic-expedition-tables.js";
import { WALK_ROUTES, DOG_ROUTE } from "./arctic-props.js";
import { prepareRoute } from "./arctic-motion.js";

export function createArcticLife() {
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
    const route = prepareRoute(WALK_ROUTES[routeIdx]);
    const len = route.total;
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

  const dogRoute = prepareRoute(DOG_ROUTE);
  return {
    penguins, seals, narwhals, walkers, fishers, terns,
    dogRoute, dogDist: dogRoute.total * 0.35,
  };
}
