// Shared data-driven voxel blueprint compiler & emitter.
// Compiles compact JSON box tuples (`[x, y, z, sx, sy, sz, colorKey, kind?]`)
// into typed box arrays with palette resolution and strict batch-kind checks.

export const VALID_BATCH_KINDS = new Set(["s", "g", "i", "w"]);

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
  if (colorOrKey[0] === "#") return colorOrKey;
  if (Object.prototype.hasOwnProperty.call(palette, colorOrKey)) {
    return palette[colorOrKey];
  }
  throw new Error(`unknown palette key: ${colorOrKey}`);
}

/**
 * Compiles one compact box tuple `[x, y, z, sx, sy, sz, colorOrKey, kind?]`.
 * @param {BoxTuple} tuple
 * @param {Record<string, string>} [palette]
 * @param {{ groundY?: number, allowedKinds?: Set<string> }} [opts]
 * @returns {VoxelBox}
 */
export function compileBox(tuple, palette = {}, opts = {}) {
  if (!Array.isArray(tuple) || tuple.length < 7) {
    throw new Error(`invalid voxel tuple length: ${tuple?.length}`);
  }
  const groundY = opts.groundY ?? 0;
  const allowedKinds = opts.allowedKinds ?? VALID_BATCH_KINDS;
  const x = /** @type {number} */ (tuple[0]);
  const y = /** @type {number} */ (tuple[1]);
  const z = /** @type {number} */ (tuple[2]);
  const sx = /** @type {number} */ (tuple[3]);
  const sy = /** @type {number} */ (tuple[4]);
  const sz = /** @type {number} */ (tuple[5]);
  const colorOrKey = /** @type {string} */ (tuple[6]);
  const rawKind = /** @type {string|undefined} */ (tuple[7]);
  const k = rawKind || "s";
  if (!allowedKinds.has(k)) {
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
  const out = {};
  const names = Object.keys(rawProps);
  const compileOne = (name, visiting) => {
    if (out[name]) return out[name];
    if (visiting.has(name)) throw new Error(`cyclic prop extend: ${name}`);
    const spec = rawProps[name];
    if (!spec) throw new Error(`unknown base prop: ${name}`);
    visiting.add(name);
    let boxes;
    if (Array.isArray(spec)) {
      boxes = spec.map((t) => compileBox(t, palette, opts));
    } else {
      const base = spec.extend ? compileOne(spec.extend, visiting) : [];
      boxes = [...base, ...(spec.boxes || []).map((t) => compileBox(t, palette, opts))];
    }
    visiting.delete(name);
    out[name] = boxes;
    return boxes;
  };
  for (const name of names) compileOne(name, new Set());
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

/**
 * Emits a compact list of `db()` voxel box tuples (`[x, y, z, sx, sy, sz, c, em?, emI?]`).
 * @param {(...args: any[]) => void} db
 * @param {any[][]} entries
 * @param {Record<string, string>} [palette]
 */
export function emitDbBlueprint(db, entries, palette = {}) {
  for (const e of entries) {
    const c = resolvePaletteColor(e[6], palette);
    if (e.length >= 9) {
      db(e[0], e[1], e[2], e[3], e[4], e[5], c, resolvePaletteColor(e[7], palette), e[8]);
    } else if (e.length === 8) {
      db(e[0], e[1], e[2], e[3], e[4], e[5], c, resolvePaletteColor(e[7], palette));
    } else {
      db(e[0], e[1], e[2], e[3], e[4], e[5], c);
    }
  }
}
