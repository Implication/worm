// Theme-native CUBE3D enclosure specifications. Geometry is built separately so
// this module remains usable by contract tests without a WebGL context.
import { CUBE3D_BOUNDS } from "./arena-3d.js";

const CORNER_POSITIONS = Object.freeze([
  [-1, -1], [1, -1], [-1, 1], [1, 1],
]);

function corners(kind) {
  return CORNER_POSITIONS.map((position) => ({ position, kind }));
}

function spec(id, name, style, colors, cornerKind, opacity = 0.065) {
  return {
    id, name, style,
    colors: { ...colors, boundary: colors.boundary || colors.edge },
    boundary: { opacity, depthWrite: false },
    corners: corners(cornerKind),
  };
}

export const ARENA_3D_THEME_SPECS = Object.freeze({
  CYBER: spec("CYBER", "Holocube", "holocube",
    { edge: "#22d3ee", corner: "#ec4899", accent: "#67e8f9", plumb: "#22d3ee", fruit: "#f472b6" }, "pylon", 0.045),
  GARDEN: spec("GARDEN", "Giant Canopy Tree", "canopy",
    { edge: "#65a30d", corner: "#92400e", accent: "#f9a8d4", plumb: "#d9f99d", fruit: "#f97316" }, "trunk", 0.055),
  VOLCANO: spec("VOLCANO", "Obsidian Magma Cage", "magma",
    { edge: "#f97316", corner: "#27272a", accent: "#fbbf24", plumb: "#fb923c", fruit: "#fde68a" }, "obsidian", 0.06),
  ARCTIC: spec("ARCTIC", "Glacier Ice Prism", "glacier",
    { edge: "#7dd3fc", corner: "#e0f2fe", accent: "#bae6fd", plumb: "#0ea5e9", fruit: "#f472b6" }, "ice", 0.07),
  DESERT: spec("DESERT", "Sandstone Sun-Temple Lattice", "temple",
    { edge: "#d6a85f", corner: "#92400e", accent: "#fbbf24", plumb: "#0d9488", fruit: "#ef4444" }, "sandstone", 0.06),
  DUSK: spec("DUSK", "Twilight Lantern Pavilion", "lantern",
    { edge: "#c4b5fd", corner: "#54495e", accent: "#fbbf24", plumb: "#fde4c8", fruit: "#fbbf24" }, "lantern", 0.055),
  CHRISTMAS: spec("CHRISTMAS", "Festive Glass Giftbox", "giftbox",
    { edge: "#22c55e", corner: "#dc2626", accent: "#fbbf24", plumb: "#f8fafc", fruit: "#fbbf24" }, "ribbon", 0.05),
  DEFAULT: spec("DEFAULT", "Arena Prism", "prism",
    { edge: "#94a3b8", corner: "#64748b", accent: "#e2e8f0", plumb: "#cbd5e1", fruit: "#f472b6" }, "pylon", 0.05),
});

export function resolveArena3DTheme(themeId) {
  return ARENA_3D_THEME_SPECS[themeId] || ARENA_3D_THEME_SPECS.DEFAULT;
}

/**
 * Build a self-owned CUBE3D enclosure. All meshes share unit geometries and
 * materials are tracked here so a theme hop can release the complete rig.
 * @param {any} THREE
 * @param {string} themeId
 * @param {{cx?: number, cz?: number}} [options]
 */
export function createArena3DEnclosure(THREE, themeId, { cx = 0, cz = 0 } = {}) {
  const spec = resolveArena3DTheme(themeId);
  const group = new THREE.Group();
  group.name = `arena-3d-${spec.id}`;
  const geometries = new Set();
  const materials = new Set();
  const geometry = (make) => {
    const value = make();
    geometries.add(value);
    return value;
  };
  const material = (options, line = false) => {
    const Type = line ? THREE.LineBasicMaterial : THREE.MeshBasicMaterial;
    const value = new Type(options);
    materials.add(value);
    return value;
  };

  const unitBox = geometry(() => new THREE.BoxGeometry(1, 1, 1));
  const unitCylinder = geometry(() => new THREE.CylinderGeometry(1, 1, 1, 6));
  const unitSphere = geometry(() => new THREE.SphereGeometry(1, 8, 6));
  const unitCone = geometry(() => new THREE.ConeGeometry(1, 1, 5));
  const unitEdges = geometry(() => new THREE.EdgesGeometry(unitBox));
  const boundaryMat = material({
    color: spec.colors.boundary, transparent: true, opacity: spec.boundary.opacity,
    side: THREE.DoubleSide, depthWrite: false,
  });
  const edgeMat = material({
    color: spec.colors.edge, transparent: true, opacity: 0.68, depthWrite: false,
  }, true);
  const cornerMat = material({
    color: spec.colors.corner, transparent: true, opacity: 0.72, depthWrite: false,
  });
  const accentMat = material({
    color: spec.colors.accent, transparent: true, opacity: 0.62, depthWrite: false,
  });
  const accentLineMat = material({
    color: spec.colors.accent, transparent: true, opacity: 0.48, depthWrite: false,
  }, true);
  const leafMat = material({
    color: spec.colors.accent, transparent: true, opacity: 0.2,
    side: THREE.DoubleSide, depthWrite: false,
  });

  function place(object, position, scale) {
    object.position.set(...position);
    object.scale.set(...scale);
    group.add(object);
    return object;
  }
  function box(name, position, scale, mat = cornerMat) {
    const mesh = new THREE.Mesh(unitBox, mat);
    mesh.name = name;
    return place(mesh, position, scale);
  }
  function lineBox(name, position, scale, mat = edgeMat) {
    const lines = new THREE.LineSegments(unitEdges, mat);
    lines.name = name;
    return place(lines, position, scale);
  }
  function cylinder(name, position, radius, height, mat = cornerMat) {
    const mesh = new THREE.Mesh(unitCylinder, mat);
    mesh.name = name;
    return place(mesh, position, [radius, height, radius]);
  }
  function sphere(name, position, scale, mat = leafMat) {
    const mesh = new THREE.Mesh(unitSphere, mat);
    mesh.name = name;
    return place(mesh, position, scale);
  }
  function cone(name, position, scale, mat = cornerMat) {
    const mesh = new THREE.Mesh(unitCone, mat);
    mesh.name = name;
    return place(mesh, position, scale);
  }

  const bounds = CUBE3D_BOUNDS;
  const width = bounds.xMax - bounds.xMin + 1;
  const depth = bounds.yMax - bounds.yMin + 1;
  const height = bounds.zMax - bounds.zMin + 1;
  const midX = (bounds.xMin + bounds.xMax) * 0.5 - cx;
  const midZ = (bounds.yMin + bounds.yMax) * 0.5 - cz;
  const x0 = midX - width * 0.5;
  const x1 = midX + width * 0.5;
  const z0 = midZ - depth * 0.5;
  const z1 = midZ + depth * 0.5;

  const boundary = box("boundary", [midX, height * 0.5, midZ], [width, height, depth], boundaryMat);
  boundary.renderOrder = -10;
  const edges = lineBox("edges", [midX, height * 0.5, midZ], [width, height, depth]);
  edges.renderOrder = 3;

  for (const [index, corner] of spec.corners.entries()) {
    const x = midX + corner.position[0] * (width * 0.5 - 0.12);
    const z = midZ + corner.position[1] * (depth * 0.5 - 0.12);
    const prefix = `${spec.style}-corner-${index}`;
    if (spec.style === "canopy") {
      cylinder(`${prefix}-trunk`, [x, (height + 0.8) * 0.5, z], 0.22, height + 0.8);
      sphere(`${prefix}-canopy`, [x, height + 0.35, z], [1.65, 0.42, 1.65]);
    } else if (spec.style === "magma") {
      box(`${prefix}-obsidian`, [x, (height + 0.6) * 0.5, z], [0.36, height + 0.6, 0.36]);
      box(`${prefix}-magma-seam`, [x, (height + 0.6) * 0.5, z], [0.09, height + 0.65, 0.09], accentMat);
    } else if (spec.style === "glacier") {
      cylinder(`${prefix}-ice-post`, [x, height * 0.5, z], 0.18, height);
      cone(`${prefix}-ice-shard`, [x, height + 0.65, z], [0.42, 2.1, 0.42], accentMat);
    } else if (spec.style === "temple") {
      box(`${prefix}-sandstone`, [x, (height + 0.5) * 0.5, z], [0.4, height + 0.5, 0.4]);
    } else if (spec.style === "lantern") {
      cylinder(`${prefix}-post`, [x, (height + 0.3) * 0.5, z], 0.14, height + 0.3);
      box(`${prefix}-lantern`, [x, height - 0.75, z], [0.58, 0.72, 0.58], accentMat);
    } else if (spec.style === "giftbox") {
      box(`${prefix}-ribbon-post`, [x, (height + 0.2) * 0.5, z], [0.18, height + 0.2, 0.18]);
      sphere(`${prefix}-bow`, [x, height + 0.25, z], [0.42, 0.2, 0.42], accentMat);
    } else {
      cylinder(`${prefix}-pylon`, [x, (height + 0.4) * 0.5, z], 0.13, height + 0.4, cornerMat);
    }
  }

  if (spec.style === "holocube") {
    for (const y of [2.5, 5, 7.5]) {
      lineBox(`holocube-scan-${y}`, [midX, y, midZ], [width + 0.08, 0.035, depth + 0.08], accentLineMat);
    }
  } else if (spec.style === "canopy") {
    box("canopy-beam-x", [midX, height + 0.12, midZ], [width + 0.5, 0.18, 0.22]);
    box("canopy-beam-z", [midX, height + 0.12, midZ], [0.22, 0.18, depth + 0.5]);
  } else if (spec.style === "magma") {
    lineBox("magma-base-seam", [midX, 0.12, midZ], [width + 0.06, 0.06, depth + 0.06], accentLineMat);
    lineBox("magma-roof-seam", [midX, height - 0.12, midZ], [width + 0.06, 0.06, depth + 0.06], accentLineMat);
  } else if (spec.style === "glacier") {
    cone("glacier-prism-roof", [midX, height + 0.45, midZ], [width * 0.55, 2.4, depth * 0.55], boundaryMat);
  } else if (spec.style === "temple") {
    box("temple-lintel-x", [midX, height - 0.25, midZ], [width + 0.35, 0.28, 0.3]);
    box("temple-lintel-z", [midX, height - 0.25, midZ], [0.3, 0.28, depth + 0.35]);
    for (const y of [2.5, 5, 7.5]) {
      lineBox(`temple-lattice-south-${y}`, [midX, y, z0], [width, 0.045, 0.045], accentLineMat);
      lineBox(`temple-lattice-north-${y}`, [midX, y, z1], [width, 0.045, 0.045], accentLineMat);
    }
  } else if (spec.style === "lantern") {
    box("pavilion-roof-x", [midX, height + 0.1, midZ], [width + 0.4, 0.16, 0.2]);
    box("pavilion-roof-z", [midX, height + 0.1, midZ], [0.2, 0.16, depth + 0.4]);
  } else if (spec.style === "giftbox") {
    box("gift-ribbon-south", [midX, height * 0.5, z0], [width + 0.08, height + 0.08, 0.08], accentMat);
    box("gift-ribbon-north", [midX, height * 0.5, z1], [width + 0.08, height + 0.08, 0.08], accentMat);
    box("gift-ribbon-west", [x0, height * 0.5, midZ], [0.08, height + 0.08, depth + 0.08], accentMat);
    box("gift-ribbon-east", [x1, height * 0.5, midZ], [0.08, height + 0.08, depth + 0.08], accentMat);
  }

  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const item of geometries) item.dispose();
    for (const item of materials) item.dispose();
  }
  return { group, spec, dispose };
}
