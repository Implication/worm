// Zero-allocation cursor wrapper over a THREE.InstancedMesh pool.
// Centralizes bounds guarding, transform/color writes, horizon tapering, and GPU dirty flags.

/**
 * @param {any} mesh - THREE.InstancedMesh instance.
 * @param {number} capacity - Maximum instance slots allocated on `mesh`.
 * @param {{ dummy: any, scratchColor: any }} scratch - Shared per-renderer scratch objects.
 */
export function createInstancedPool(mesh, capacity, { dummy, scratchColor }) {
  let cursor = 0;

  return {
    mesh,
    capacity,
    get count() { return cursor; },
    remaining() { return Math.max(0, capacity - cursor); },

    begin() {
      cursor = 0;
    },

    /**
     * @param {any} matrix
     * @param {any} [color]
     * @returns {boolean}
     */
    pushMatrix(matrix, color) {
      if (cursor >= capacity) return false;
      mesh.setMatrixAt(cursor, matrix);
      if (color !== undefined) mesh.setColorAt(cursor, color);
      cursor++;
      return true;
    },

    /**
     * @param {number} px @param {number} py @param {number} pz
     * @param {number} sx @param {number} sy @param {number} sz
     * @param {string|number|object} [color]
     * @param {number} [rx] @param {number} [ry] @param {number} [rz]
     * @returns {boolean}
     */
    pushBox(px, py, pz, sx, sy, sz, color, rx = 0, ry = 0, rz = 0) {
      if (cursor >= capacity) return false;
      dummy.position.set(px, py, pz);
      dummy.rotation.set(rx, ry, rz);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(cursor, dummy.matrix);
      if (color !== undefined) {
        if (typeof color === "object" && color !== null && "r" in color) {
          mesh.setColorAt(cursor, color);
        } else {
          scratchColor.set(color);
          mesh.setColorAt(cursor, scratchColor);
        }
      }
      cursor++;
      return true;
    },

    /**
     * Writes a yaw-rotated box with distance taper shading + horizon fog lerp.
     * @param {number} px @param {number} py @param {number} pz
     * @param {number} sx @param {number} sy @param {number} sz
     * @param {string|number} col
     * @param {number} yaw
     * @param {number} taper
     * @param {any} horizonColor
     * @param {{ baseMul?: number, spanMul?: number, taperMin?: number, taperSpan?: number, fadeOnTaper?: boolean }} [opts]
     * @returns {boolean}
     */
    pushTaperedBox(px, py, pz, sx, sy, sz, col, yaw, taper, horizonColor, opts = {}) {
      if (cursor >= capacity) return false;
      dummy.position.set(px, py, pz);
      dummy.rotation.set(0, yaw || 0, 0);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(cursor, dummy.matrix);
      const baseMul = opts.baseMul ?? 0.45;
      const spanMul = opts.spanMul ?? 0.55;
      scratchColor.set(col).multiplyScalar(baseMul + spanMul * taper);
      if (taper < 1) {
        if (opts.fadeOnTaper !== false) {
          const tMin = opts.taperMin ?? 0.35;
          const tSpan = opts.taperSpan ?? 0.65;
          scratchColor.multiplyScalar(tMin + tSpan * taper);
        }
        if (horizonColor) scratchColor.lerp(horizonColor, 1 - taper);
      }
      mesh.setColorAt(cursor, scratchColor);
      cursor++;
      return true;
    },

    commit() {
      mesh.count = cursor;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    },

    clear() {
      cursor = 0;
      mesh.count = 0;
    },

    dispose() {
      cursor = 0;
      if (typeof mesh.dispose === "function") mesh.dispose();
    },
  };
}
