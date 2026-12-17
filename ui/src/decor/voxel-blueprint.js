// Shared data-driven voxel blueprint compiler & emitter.
// Compiles compact JSON box tuples (`[x, y, z, sx, sy, sz, colorKey, kind?]`)
// into typed box arrays with palette resolution and strict batch-kind checks.

// "f" = fairy/string lights: always-lit emissive strands kept in their own
// batch so a theme's hearth-glow contract stays independent of bulb colours.
export const VALID_BATCH_KINDS = new Set(["s", "g", "i", "f"]);

/**
 * @typedef {{ x: number, y: number, z: number, sx: number, sy: number, sz: number, c: string, k: string }} VoxelBox
 * @typedef {(number | string)[]} BoxTuple
 * @typedef {BoxTuple[] | { extend?: string, boxes: BoxTuple[] }} RawPropSpec
 */

/**
 * Resolves a palette key or literal hex colour (`#rrggbb`).
 * @param {string} colorOrKey
 * @param {Record<string, string>} [palette]
 * @returns {string}
 */
export function resolvePaletteColor(colorOrKey, palette = {}) {
  if (typeof colorOrKey !== "string" || !colorOrKey.length) {
    throw new Error(`invalid voxel color: ${String(colorOrKey)}`);
  }
  if (!colorOrKey.startsWith("#") && !Object.hasOwn(palette, colorOrKey)) {
    throw new Error(`unknown palette key: ${colorOrKey}`);
  }
  const color = colorOrKey.startsWith("#") ? colorOrKey : palette[colorOrKey];
  if (!/^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(color)) throw new Error(`invalid voxel color: ${color}`);
  return color;
}

/**
 * Compiles one compact box tuple `[x, y, z, sx, sy, sz, colorOrKey, kind?]`.
 * @param {BoxTuple} tuple
 * @param {Record<string, string>} [palette]
 * @param {{ groundY?: number, allowedKinds?: Set<string> }} [opts]
 * @returns {VoxelBox}
 */
export function compileBox(tuple, palette = {}, opts = {}) {
  if (!Array.isArray(tuple) || tuple.length < 7 || tuple.length > 8) {
    throw new Error(`invalid voxel tuple length: ${tuple?.length}`);
  }
  for (let i = 0; i <= 5; i++) {
    if (typeof tuple[i] !== "number" || !Number.isFinite(tuple[i])) {
      throw new Error(`invalid voxel tuple[${i}] (x, y, z, sx, sy, sz must be finite numbers): ${String(tuple[i])}`);
    }
  }
  const groundY = opts.groundY ?? 0;
  if (!Number.isFinite(groundY)) throw new Error("invalid ground offset");
  const allowedKinds = opts.allowedKinds ?? VALID_BATCH_KINDS;
  const x = /** @type {number} */ (tuple[0]);
  const y = /** @type {number} */ (tuple[1]);
  const z = /** @type {number} */ (tuple[2]);
  const sx = /** @type {number} */ (tuple[3]);
  const sy = /** @type {number} */ (tuple[4]);
  const sz = /** @type {number} */ (tuple[5]);
  const colorOrKey = /** @type {string} */ (tuple[6]);
  const rawKind = /** @type {string|undefined} */ (tuple[7]);
  const k = rawKind === undefined ? "s" : rawKind;
  if (!VALID_BATCH_KINDS.has(k) || !allowedKinds.has(k)) {
    throw new Error(`invalid batch kind "${k}" (expected one of ${[...allowedKinds].join(", ")})`);
  }
  return {
    x,
    y: groundY + y,
    z,
    sx,
    sy,
    sz,
    c: resolvePaletteColor(colorOrKey, palette),
    k,
  };
}

/**
 * Compiles a map of raw prop specs (`BoxTuple[]` or `{ extend, boxes }`).
 * @param {Record<string, RawPropSpec>} rawProps
 * @param {Record<string, string>} [palette]
 * @param {{ groundY?: number, allowedKinds?: Set<string> }} [opts]
 * @returns {Record<string, VoxelBox[]>}
 */
export function compilePropMap(rawProps, palette = {}, opts = {}) {
  /** @type {Record<string, VoxelBox[]>} */
  const out = Object.create(null);
  const visiting = new Set();
  const compileOne = (name) => {
    if (!Object.hasOwn(rawProps, name)) {
      throw new Error(`unknown base prop: ${name}`);
    }
    if (out[name]) return out[name];
    if (visiting.has(name)) throw new Error(`cyclic prop extend: ${name}`);
    const spec = rawProps[name];
    if (!spec) throw new Error(`unknown base prop: ${name}`);
    visiting.add(name);
    let boxes;
    if (Array.isArray(spec)) {
      boxes = spec.map((t) => compileBox(t, palette, opts));
    } else {
      if (!Array.isArray(spec.boxes)) throw new Error(`invalid boxes: ${name}`);
      const base = spec.extend ? compileOne(spec.extend) : [];
      boxes = [...base, ...spec.boxes.map((t) => compileBox(t, palette, opts))];
    }
    visiting.delete(name);
    out[name] = boxes;
    return boxes;
  };
  for (const name of Object.keys(rawProps)) compileOne(name);
  return out;
}

/**
 * Compiles a complete JSON voxel blueprint document.
 * @param {{ palette?: Record<string, string>, groundY?: number, allowedKinds?: string[], props?: Record<string, RawPropSpec> }} doc
 * @param {{ groundY?: number, allowedKinds?: Set<string> }} [opts]
 */
export function compileBlueprint(doc, opts = {}) {
  const palette = doc.palette || {};
  const groundY = opts.groundY ?? doc.groundY ?? 0;
  const allowedKinds = opts.allowedKinds
    ?? (Array.isArray(doc.allowedKinds) ? new Set(doc.allowedKinds) : VALID_BATCH_KINDS);
  const props = doc.props ? compilePropMap(doc.props, palette, { groundY, allowedKinds }) : {};
  return { palette, props };
}

/** @param {VoxelBox} box */
export function placeBox(box, px, pz, ry, scale, color = box.c) {
  const rx = box.x * scale, rz = box.z * scale;
  const cos = Math.cos(ry), sin = Math.sin(ry);
  return {
    x: px + rx * cos + rz * sin, y: box.y * scale, z: pz - rx * sin + rz * cos,
    sx: box.sx * scale, sy: box.sy * scale, sz: box.sz * scale, c: color, ry,
  };
}
