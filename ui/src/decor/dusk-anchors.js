import {
  CHAPEL, GATE, GRAVES, LANTERNS, MIST_CORRIDORS, ROOSTS, TREES,
  VALLEY, VALLEY_GRAVEYARDS, VALLEY_PATHS, VILLAGE,
} from "./dusk-tables.js";
import { duskGroundRise } from "./dusk-composition.js";

/**
 * @typedef {Object} DuskAnchor
 * @property {string} id
 * @property {number} gen
 * @property {number} x
 * @property {number} y
 * @property {number} z
 * @property {number} ry
 * @property {string} [kind]
 * @property {number} [waypoint]
 * @property {string} [nextId]
 * @property {number} [archY]
 * @property {number} [towerY]
 * @property {number} [glassX]
 * @property {number} [glassY]
 * @property {number} [glassZ]
 * @property {number} [chimneyX]
 * @property {number} [chimneyY]
 * @property {number} [chimneyZ]
 * @property {number} [lanternY]
 * @property {number} [perchY]
 * @property {number} [canopyY]
 * @property {number} [radius]
 * @property {number} [scale]
 * @property {number} [surfaceY]
 * @property {number} [w]
 * @property {number} [d]
 * @property {number} [width]
 * @property {number} [depth]
 * @property {string} [axis]
 */

/** @typedef {DuskAnchor[] & {n: number}} DuskAnchorPool */

/**
 * @typedef {Object} DuskAnchors
 * @property {number} gen
 * @property {DuskAnchorPool} gate
 * @property {DuskAnchorPool} chapel
 * @property {DuskAnchorPool} lanterns
 * @property {DuskAnchorPool} roosts
 * @property {DuskAnchorPool} willows
 * @property {DuskAnchorPool} surfaces
 * @property {DuskAnchorPool} mist
 * @property {DuskAnchorPool} skeletons
 * @property {DuskAnchorPool} deadTrees
 * @property {DuskAnchorPool} valley
 * @property {DuskAnchorPool} valleyGraveyards
 * @property {DuskAnchorPool} valleyPaths
 */

/** @param {number} capacity @returns {DuskAnchorPool} */
function makePool(capacity) {
  const pool = /** @type {DuskAnchorPool} */ (Array.from({ length: capacity }, () => ({
    id: "", gen: 0, x: 0, y: 0, z: 0, ry: 0,
  })));
  pool.n = 0;
  return pool;
}

/** @returns {DuskAnchors} */
export function makeDuskAnchors() {
  return {
    gen: 0,
    gate: makePool(64),
    chapel: makePool(64),
    lanterns: makePool(128),
    roosts: makePool(64),
    willows: makePool(8),
    surfaces: makePool(1024),
    mist: makePool(64),
    skeletons: makePool(128),
    deadTrees: makePool(128),
    valley: makePool(20),
    valleyGraveyards: makePool(6),
    valleyPaths: makePool(24),
  };
}

/** @param {DuskAnchors} a @returns {DuskAnchorPool[]} */
function pools(a) {
  return [
    a.gate, a.chapel, a.lanterns, a.roosts, a.willows, a.surfaces, a.mist,
    a.skeletons, a.deadTrees, a.valley, a.valleyGraveyards, a.valleyPaths,
  ];
}

/** @param {DuskAnchorPool} pool @param {number} gen */
function clearPool(pool, gen) {
  pool.n = 0;
  for (const slot of pool) {
    for (const key of Object.keys(slot)) Reflect.deleteProperty(slot, key);
    Object.assign(slot, { id: "", gen, x: 0, y: 0, z: 0, ry: 0 });
  }
}

/** @param {DuskAnchors} a @param {number} gen */
function clearAll(a, gen) {
  for (const pool of pools(a)) clearPool(pool, gen);
}

/** Reset every anchor pool without changing the window generation. */
export function clearDuskAnchorPools(a, gen = a.gen) {
  clearAll(a, gen);
}

/** Add a streamed anchor, dropping only the excess when a bounded pool is full. */
export function putDuskAnchor(pool, name, record, gen) {
  if (!pool || pool.n >= pool.length) return false;
  Object.assign(pool[pool.n++], record, { gen });
  return true;
}

/**
 * @param {DuskAnchorPool} pool
 * @param {string} name
 * @param {Object} record
 * @param {number} gen
 */
function put(pool, name, record, gen) {
  if (pool.n >= pool.length) throw new Error(`dusk anchor pool ${name} is full`);
  Object.assign(pool[pool.n++], record, { gen });
}

/**
 * @param {{x: number, y: number, z: number, ry: number, s: number}} p
 * @param {number} lx
 * @param {number} ly
 * @param {number} lz
 */
function place(p, lx, ly, lz) {
  const c = Math.cos(p.ry), s = Math.sin(p.ry);
  return {
    x: p.x + (lx * c + lz * s) * p.s,
    y: p.y + ly * p.s,
    z: p.z + (-lx * s + lz * c) * p.s,
    ry: p.ry,
  };
}

/** @param {DuskAnchors} a */
export function writeDuskAnchors(a) {
  clearAll(a, a.gen);

  const gate = place(GATE, 0, 3.8, 0);
  put(a.gate, "gate", {
    id: "dusk:gate:north", kind: "arch", x: gate.x, y: GATE.y, z: gate.z,
    ry: GATE.ry, archY: gate.y,
  }, a.gen);

  const tower = place(CHAPEL, -3.3, 0, 0.4);
  const towerTop = place(CHAPEL, -3.3, 8.25, 0.4);
  put(a.chapel, "chapel", {
    id: "dusk:chapel:belltower", kind: "belltower", x: tower.x, y: CHAPEL.y,
    z: tower.z, ry: CHAPEL.ry, towerY: towerTop.y,
  }, a.gen);

  /** @type {Array<[string, number, number, number]>} */
  const glass = [
    ["front-left", -1.5, 1.12, 2.11], ["front-right", 1.5, 1.12, 2.11],
    ["side-north", 2.69, 1.12, -1.0], ["side-south", 2.69, 1.12, 0.8],
    ["tower", -3.3, 3.9, 1.45],
  ];
  for (const [id, lx, ly, lz] of glass) {
    const g = place(CHAPEL, lx, ly, lz);
    put(a.chapel, "chapel", {
      id: `dusk:chapel:${id}`, kind: "stainedGlass", x: g.x, y: CHAPEL.y, z: g.z,
      ry: CHAPEL.ry, glassX: g.x, glassY: g.y, glassZ: g.z,
    }, a.gen);
  }

  // Ascending south-to-north procession from courtyard up through the gate to the chapel terrace.
  const lanternOrder = LANTERNS.map((entry, index) => ({ entry, index }))
    .sort((a, b) => b.entry[1] - a.entry[1] || a.entry[2] - b.entry[2] || a.entry[0] - b.entry[0]);
  const lanternIds = lanternOrder.map(({ index }) => `dusk:lantern:${String(index).padStart(2, "0")}`);
  lanternOrder.forEach(({ entry }, waypoint) => {
    const [x, z, y] = entry;
    put(a.lanterns, "lanterns", {
      id: lanternIds[waypoint], kind: "waypoint", x, y, z, ry: 0, waypoint,
      nextId: waypoint + 1 < lanternIds.length ? lanternIds[waypoint + 1] : "",
    }, a.gen);
  });

  ROOSTS.forEach(([x, z, y, scale, ry], index) => {
    const perch = place({ x, y, z, ry, s: scale }, 0, 2.2, 0);
    put(a.roosts, "roosts", {
      id: `dusk:roost:${String(index).padStart(2, "0")}`, kind: "perch",
      x, y, z, ry, perchY: perch.y, scale,
    }, a.gen);
  });

  TREES.forEach(([x, z, y, scale, kind], index) => {
    if (kind !== "willow") return;
    const hash = ((x * 73856093) ^ (z * 19349663)) >>> 0;
    const ry = (hash % 17) / 17 * Math.PI * 2;
    const canopy = place({ x, y, z, ry, s: scale }, 0, 2.1, 0);
    put(a.willows, "willows", {
      id: `dusk:willow:${String(index).padStart(2, "0")}`, kind: "willow",
      x, y, z, ry, canopyY: canopy.y, radius: 1.7 * scale, scale,
    }, a.gen);
  });

  GRAVES.forEach(([x, z, y, ry, scale, kind], index) => {
    const top = kind === "crypt" ? 2.3 : kind === "cross" ? 2.05 : 1.73;
    const w = kind === "crypt" ? 2.6 : kind === "cross" ? 1.15 : 1.0;
    const d = kind === "crypt" ? 2.0 : kind === "cross" ? 0.28 : 0.3;
    put(a.surfaces, "surfaces", {
      id: `dusk:surface:grave-${index}`, kind: `grave-${kind}`, x, y, z, ry,
      surfaceY: y + top * scale, w: w * scale, d: d * scale,
    }, a.gen);
  });
  VILLAGE.forEach(([x, z, y, ry, scale], index) => {
    put(a.surfaces, "surfaces", {
      id: `dusk:surface:village-${index}`, kind: "cottage-roof", x, y, z, ry,
      surfaceY: y + 3.12 * scale, w: 4.0 * scale, d: 3.7 * scale,
    }, a.gen);
  });
  const chapelRoof = place(CHAPEL, 0, 3.8, 0);
  put(a.surfaces, "surfaces", {
    id: "dusk:surface:chapel-roof", kind: "chapel-roof", x: chapelRoof.x,
    y: CHAPEL.y, z: chapelRoof.z, ry: CHAPEL.ry, surfaceY: chapelRoof.y,
    w: 6.6 * CHAPEL.s, d: 4.65 * CHAPEL.s,
  }, a.gen);
  const towerRoof = place(CHAPEL, -3.3, 7.8, 0.4);
  put(a.surfaces, "surfaces", {
    id: "dusk:surface:chapel-tower", kind: "chapel-tower", x: towerRoof.x,
    y: CHAPEL.y, z: towerRoof.z, ry: CHAPEL.ry, surfaceY: towerRoof.y,
    w: 2.1 * CHAPEL.s, d: 2.1 * CHAPEL.s,
  }, a.gen);

  MIST_CORRIDORS.forEach((m, index) => {
    put(a.mist, "mist", {
      id: `dusk:mist:${String(index).padStart(2, "0")}`, kind: "corridor",
      x: m.x, y: 0, z: m.z, ry: 0, width: m.w, depth: m.d, axis: m.axis,
    }, a.gen);
  });

  VALLEY.forEach(([x, z, y, ry, scale], index) => {
    const gy = y + duskGroundRise(x, z);
    const win = place({ x, y: gy, z, ry, s: scale }, 0, 1.35, 1.61);
    const chim = place({ x, y: gy, z, ry, s: scale }, 1.1, 4.0, -0.6);
    put(a.valley, "valley", {
      id: `dusk:valley:${String(index).padStart(2, "0")}`, kind: "cottage-window",
      x: win.x, y: gy, z: win.z, ry, scale,
      glassX: win.x, glassY: win.y, glassZ: win.z,
      chimneyX: chim.x, chimneyY: chim.y, chimneyZ: chim.z,
    }, a.gen);
  });

  VALLEY_GRAVEYARDS.forEach((plot, index) => {
    const gy = plot.y + duskGroundRise(plot.x, plot.z);
    put(a.valleyGraveyards, "valleyGraveyards", {
      id: `dusk:valley-grave:${String(index).padStart(2, "0")}`, kind: "satellite-graveyard",
      x: plot.x, y: gy, z: plot.z, ry: plot.ry, w: plot.w, d: plot.d, lanternY: gy + 1.85,
    }, a.gen);
  });

  VALLEY_PATHS.forEach((wp, waypoint) => {
    const gy = wp.y + duskGroundRise(wp.x, wp.z);
    const nextId = waypoint + 1 < VALLEY_PATHS.length
      ? `dusk:valley-path:${String(waypoint + 1).padStart(2, "0")}` : "";
    put(a.valleyPaths, "valleyPaths", {
      id: `dusk:valley-path:${String(waypoint).padStart(2, "0")}`, kind: "hamlet-waypoint",
      x: wp.x, y: gy, z: wp.z, ry: wp.ry, waypoint, nextId,
    }, a.gen);
  });
}

/** @param {DuskAnchors} a */
export function resetDuskAnchors(a) {
  a.gen += 1;
  clearAll(a, a.gen);
}
