// Shared minimal real-math THREE shim for the Christmas folk rig tests.
//
// Extracted from christmas-residents.test.mjs so the snack-lane tests
// (issue #289) assert against the same linear algebra the crowd tests do
// rather than a second, subtly different shim. THREE is CDN-injected at
// runtime, so the math types are faked here — but the fakes are real
// column-major linear algebra, not no-ops: the gait tests read matrices
// this shim produced.

import { createChristmasFolk } from "../../src/rigs/christmas-folk.js";

class V3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  setScalar(s) { this.x = this.y = this.z = s; return this; }
}
class Quat {
  constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; }
  setFromAxisAngle(axis, angle) {
    const h = angle / 2, s = Math.sin(h);
    this.x = axis.x * s; this.y = axis.y * s; this.z = axis.z * s; this.w = Math.cos(h);
    return this;
  }
  multiply(q) {
    const { x, y, z, w } = this;
    this.x = x * q.w + w * q.x + y * q.z - z * q.y;
    this.y = y * q.w + w * q.y + z * q.x - x * q.z;
    this.z = z * q.w + w * q.z + x * q.y - y * q.x;
    this.w = w * q.w - x * q.x - y * q.y - z * q.z;
    return this;
  }
}
class M4 {
  constructor() { this.elements = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
  copy(m) { this.elements.set(m.elements); return this; }
  compose(p, q, s) {
    const { x, y, z, w } = q;
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2;
    const yy = y * y2, yz = y * z2, zz = z * z2;
    const wx = w * x2, wy = w * y2, wz = w * z2;
    const e = this.elements;
    e[0] = (1 - (yy + zz)) * s.x; e[1] = (xy + wz) * s.x; e[2] = (xz - wy) * s.x; e[3] = 0;
    e[4] = (xy - wz) * s.y; e[5] = (1 - (xx + zz)) * s.y; e[6] = (yz + wx) * s.y; e[7] = 0;
    e[8] = (xz + wy) * s.z; e[9] = (yz - wx) * s.z; e[10] = (1 - (xx + yy)) * s.z; e[11] = 0;
    e[12] = p.x; e[13] = p.y; e[14] = p.z; e[15] = 1;
    return this;
  }
  multiplyMatrices(a, b) {
    const ae = a.elements, be = b.elements, te = this.elements;
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        te[j * 4 + i] = ae[i] * be[j * 4] + ae[4 + i] * be[j * 4 + 1]
          + ae[8 + i] * be[j * 4 + 2] + ae[12 + i] * be[j * 4 + 3];
      }
    }
    return this;
  }
}
function fakeColor() {
  const c = { r: 1, g: 1, b: 1, set(v) { return this; }, setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; return this; } };
  return c;
}
class FakeInstancedMesh {
  constructor(geo, mat, count) {
    this.material = mat; this.count = count; this.name = "";
    this.instanceMatrix = { needsUpdate: false };
    this.instanceColor = null;
    this._m = [];
  }
  // Real InstancedMesh copies into the instance buffer. Storing the
  // caller's scratch matrix by reference would make every slot alias the
  // same object and silently read back as identical matrices.
  setMatrixAt(i, m) { const c = new M4(); c.elements.set(m.elements); this._m[i] = c; }
  setColorAt(i) {
    if (!this.instanceColor) this.instanceColor = { needsUpdate: false };
  }
  dispose() { this.disposed = true; }
}
class FakeScene { constructor() { this.children = []; } add(c) { this.children.push(c); } }
export const THREE = {
  Vector3: V3, Quaternion: Quat, Matrix4: M4, Color: fakeColor,
  MeshStandardMaterial: class { constructor(o) { Object.assign(this, o); } },
  InstancedMesh: FakeInstancedMesh,
};

/**
 * @param {string} theme
 * @param {{x: number, y: number}[]} worm the worm's cells, head first — the
 *   snack lane's bite input. Empty means no worm, which must mean no snacks.
 * @param {Record<string, any>} extra extra rig ctx (reducedMotion, onSnack, cx, cz)
 */
export function makeRig(theme = "CHRISTMAS", worm = [], extra = {}) {
  const scene = new FakeScene();
  const game = { env: { theme }, sandbox: false, worm };
  const rig = createChristmasFolk(THREE, {
    box: {}, scene, game, tmpColor: fakeColor(), ...extra,
  });
  return { rig, game, scene };
}

export function run(rig, frames, dt = 1 / 60, ts0 = 0) {
  for (let i = 0; i < frames; i++) rig.update(dt, ts0 + i * dt);
}
