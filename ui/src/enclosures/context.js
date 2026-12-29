// Shared geometry/material kit and lifecycle tracker for CUBE3D enclosure builders.
// Every builder receives a kit instance so GPU resources are tracked and disposed
// cleanly on theme hops, variant switches, or mode exits.

import { CUBE3D_BOUNDS } from "../arena-3d.js";

export const CORNER_SIGNS = Object.freeze([
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
]);

/**
 * Compute world-space CUBE3D enclosure dimensions and corner coordinates.
 * @param {number} cx
 * @param {number} cz
 */
export function computeCubeFrame(cx = 0, cz = 0) {
  const width = CUBE3D_BOUNDS.xMax - CUBE3D_BOUNDS.xMin + 1;
  const depth = CUBE3D_BOUNDS.yMax - CUBE3D_BOUNDS.yMin + 1;
  const height = CUBE3D_BOUNDS.zMax - CUBE3D_BOUNDS.zMin + 1;
  const midX = (CUBE3D_BOUNDS.xMin + CUBE3D_BOUNDS.xMax) * 0.5 - cx;
  const midZ = (CUBE3D_BOUNDS.yMin + CUBE3D_BOUNDS.yMax) * 0.5 - cz;
  const halfW = width * 0.5;
  const halfD = depth * 0.5;
  const x0 = midX - halfW;
  const x1 = midX + halfW;
  const z0 = midZ - halfD;
  const z1 = midZ + halfD;
  const corners = CORNER_SIGNS.map(([sx, sz], index) => ({
    index,
    sx,
    sz,
    x: midX + sx * halfW,
    z: midZ + sz * halfD,
  }));
  return { width, depth, height, midX, midZ, halfW, halfD, x0, x1, z0, z1, corners };
}

/**
 * Create a self-contained Three.js construction kit for one enclosure instance.
 * @param {any} THREE
 * @param {any} spec
 * @param {{cx?: number, cz?: number}} [options]
 */
export function createEnclosureKit(THREE, spec, { cx = 0, cz = 0 } = {}) {
  const group = new THREE.Group();
  group.name = `arena-3d-${spec.themeId}-${spec.variantId}`;
  const frame = computeCubeFrame(cx, cz);

  /** @type {Set<any>} */
  const geometries = new Set();
  /** @type {Set<any>} */
  const materials = new Set();
  /** @type {Array<(ts: number, dt: number, state?: any) => void>} */
  const updaters = [];

  /** @param {() => any} make */
  function geo(make) {
    const g = make();
    geometries.add(g);
    return g;
  }

  /**
   * Create a tracked material. Falls back to MeshBasicMaterial if a minimal
   * test mock does not provide MeshStandardMaterial.
   * @param {Record<string, any>} options
   * @param {"basic"|"standard"|"line"} [kind]
   */
  function mat(options, kind = "basic") {
    let Ctor = THREE.MeshBasicMaterial;
    if (kind === "line") Ctor = THREE.LineBasicMaterial;
    else if (kind === "standard" && THREE.MeshStandardMaterial) Ctor = THREE.MeshStandardMaterial;
    const m = new Ctor(options);
    materials.add(m);
    return m;
  }

  // Lazy shared unit geometries so unused primitives are never allocated.
  const shared = {
    box: null,
    edges: null,
    cyl: null,
    hex: null,
    sphere: null,
    cone: null,
    oct: null,
  };
  const unitBox = () => (shared.box ||= geo(() => new THREE.BoxGeometry(1, 1, 1)));
  const unitEdges = () => (shared.edges ||= geo(() => new THREE.EdgesGeometry(unitBox())));
  const unitCyl = () => (shared.cyl ||= geo(() => new THREE.CylinderGeometry(1, 1, 1, 8)));
  const unitHex = () => (shared.hex ||= geo(() => new THREE.CylinderGeometry(1, 1, 1, 6)));
  const unitSphere = () => (shared.sphere ||= geo(() => new THREE.SphereGeometry(1, 10, 8)));
  const unitCone = () => (shared.cone ||= geo(() => new THREE.ConeGeometry(1, 1, 6)));
  const unitOct = () => (shared.oct ||= geo(() => (
    THREE.OctahedronGeometry ? new THREE.OctahedronGeometry(1, 0) : new THREE.BoxGeometry(1, 1, 1)
  )));

  /**
   * Place an object into `parent` (defaults to root `group`).
   * @param {any} obj
   * @param {[number, number, number]} pos
   * @param {[number, number, number]} [scale]
   * @param {[number, number, number]} [rot]
   * @param {any} [parent]
   */
  function place(obj, pos, scale, rot, parent = group) {
    obj.position.set(pos[0], pos[1], pos[2]);
    if (scale) obj.scale.set(scale[0], scale[1], scale[2]);
    if (rot && obj.rotation) obj.rotation.set(rot[0], rot[1], rot[2]);
    parent.add(obj);
    return obj;
  }

  function addMesh(name, geometry, material, pos, scale, rot, parent) {
    const m = new THREE.Mesh(geometry, material);
    m.name = name;
    return place(m, pos, scale, rot, parent);
  }

  function box(name, pos, scale, material, rot, parent) {
    return addMesh(name, unitBox(), material, pos, scale, rot, parent);
  }

  function lineBox(name, pos, scale, material, rot, parent) {
    const lines = new THREE.LineSegments(unitEdges(), material);
    lines.name = name;
    return place(lines, pos, scale, rot, parent);
  }

  function cylinder(name, pos, radius, height, material, rot, parent) {
    return addMesh(name, unitCyl(), material, pos, [radius, height, radius], rot, parent);
  }

  function hexColumn(name, pos, radius, height, material, rot, parent) {
    return addMesh(name, unitHex(), material, pos, [radius, height, radius], rot, parent);
  }

  function sphere(name, pos, scale, material, parent) {
    return addMesh(name, unitSphere(), material, pos, scale, undefined, parent);
  }

  function cone(name, pos, scale, material, rot, parent) {
    return addMesh(name, unitCone(), material, pos, scale, rot, parent);
  }

  function octahedron(name, pos, scale, material, rot, parent) {
    return addMesh(name, unitOct(), material, pos, scale, rot, parent);
  }

  function torus(name, radius, tube, pos, material, rot, radialSegs = 6, tubularSegs = 28, parent) {
    const g = geo(() => (
      THREE.TorusGeometry
        ? new THREE.TorusGeometry(radius, tube, radialSegs, tubularSegs)
        : new THREE.BoxGeometry(radius * 2, tube * 2, radius * 2)
    ));
    return addMesh(name, g, material, pos, undefined, rot, parent);
  }

  /**
   * Add the standard translucent interior boundary volume + wireframe edges.
   * Builders can omit either or tune opacities to keep the worm crystal clear.
   * @param {{boundaryOpacity?: number, edgeOpacity?: number, showBoundary?: boolean, showEdges?: boolean}} [opts]
   */
  function addShell(opts = {}) {
    const {
      boundaryOpacity = spec.boundary.opacity,
      edgeOpacity = 0.58,
      showBoundary = true,
      showEdges = true,
    } = opts;
    let boundary = null;
    let edges = null;
    if (showBoundary && boundaryOpacity > 0) {
      const bMat = mat({
        color: spec.colors.boundary,
        transparent: true,
        opacity: boundaryOpacity,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      boundary = box("boundary", [frame.midX, frame.height * 0.5, frame.midZ], [frame.width, frame.height, frame.depth], bMat);
      boundary.renderOrder = -10;
    }
    if (showEdges && edgeOpacity > 0) {
      const eMat = mat({
        color: spec.colors.edge,
        transparent: true,
        opacity: edgeOpacity,
        depthWrite: false,
      }, "line");
      edges = lineBox("edges", [frame.midX, frame.height * 0.5, frame.midZ], [frame.width, frame.height, frame.depth], eMat);
      edges.renderOrder = 3;
    }
    return { boundary, edges };
  }

  /** @param {(ts: number, dt: number, state?: any) => void} fn */
  function onUpdate(fn) {
    updaters.push(fn);
  }

  let disposed = false;
  function update(ts, dt, state) {
    if (disposed) return;
    for (let i = 0; i < updaters.length; i++) {
      updaters[i](ts, dt, state);
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    updaters.length = 0;
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    geometries.clear();
    materials.clear();
  }

  return {
    THREE,
    group,
    frame,
    spec,
    geo,
    mat,
    place,
    box,
    lineBox,
    cylinder,
    hexColumn,
    sphere,
    cone,
    octahedron,
    torus,
    addShell,
    onUpdate,
    update,
    dispose,
  };
}
