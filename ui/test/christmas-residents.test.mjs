// issue #251 (M2) — gingerbread residents walk the Christmas village.
//
// The folk used to be baked into the static decor batches. They are now
// driven by rigs/christmas-folk.js over the village walking graph, so the
// things worth asserting are about behaviour: they move, they stay on
// ground they could actually stand on, they do not leak into other themes,
// and a seeded run replays identically.
//
// THREE is CDN-injected at runtime, so the math types are shimmed here.
// The shim is real column-major linear algebra, not a no-op: the leg-
// alternation test reads matrices this shim produced.
// Run: node ui/test/christmas-residents.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  residentRoster, residentGraph, buildingFootprints, corridorBlocked, waterBlocked,
} from "../src/decor/christmas.js";
import { createChristmasFolk } from "../src/rigs/christmas-folk.js";

// ---- Minimal real math shim -------------------------------------------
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
const THREE = {
  Vector3: V3, Quaternion: Quat, Matrix4: M4, Color: fakeColor,
  MeshStandardMaterial: class { constructor(o) { Object.assign(this, o); } },
  InstancedMesh: FakeInstancedMesh,
};

function makeRig(theme) {
  const scene = new FakeScene();
  const game = { env: { theme } };
  const rig = createChristmasFolk(THREE, { box: {}, scene, game, tmpColor: fakeColor() });
  return { rig, game };
}
function run(rig, frames, dt = 1 / 60, ts0 = 0) {
  for (let i = 0; i < frames; i++) rig.update(dt, ts0 + i * dt);
}

// ---- Gating ----------------------------------------------------------
test("the resident rig draws nothing outside CHRISTMAS", () => {
  for (const theme of ["CYBER", "GARDEN", "VOLCANO", "ARCTIC"]) {
    const { rig } = makeRig(theme);
    run(rig, 120);
    assert.equal(rig.mesh.count, 0, `${theme} leaked ${rig.mesh.count} resident instances`);
  }
});

test("leaving CHRISTMAS drops the resident count back to zero", () => {
  const { rig, game } = makeRig("CHRISTMAS");
  run(rig, 120);
  assert.ok(rig.mesh.count > 500, `village should be populated, got ${rig.mesh.count}`);
  game.env.theme = "CYBER";
  rig.update(1 / 60, 9);
  assert.equal(rig.mesh.count, 0, "cross-theme residue after leaving CHRISTMAS");
});

// ---- Population ------------------------------------------------------
test("residents are placed on the village graph, not scattered arbitrarily", () => {
  const { rig } = makeRig("CHRISTMAS");
  const graph = residentGraph();
  const roster = residentRoster();
  assert.equal(rig.state.walkers, roster.walkers.length, "every rostered folk is a resident");
  assert.ok(roster.walkers.length >= 40, `expected a real crowd, got ${roster.walkers.length}`);
  assert.ok(graph.nodes.length >= 30, `graph too thin: ${graph.nodes.length} nodes`);
  // A graph where a node has no edges is a resident with nowhere to go.
  const stranded = graph.nodes.map((n, i) => i).filter((i) => graph.adj[i].length === 0);
  assert.deepEqual(stranded, [], `${stranded.length} unreachable nodes`);
});

// ---- They actually move ----------------------------------------------
test("residents walk: the crowd is not a still life", () => {
  const { rig } = makeRig("CHRISTMAS");
  const before = rig.state.folk.map((f) => [f.x, f.z]);
  run(rig, 600);
  let moved = 0;
  rig.state.folk.forEach((f, i) => {
    if (Math.hypot(f.x - before[i][0], f.z - before[i][1]) > 0.5) moved++;
  });
  assert.ok(moved >= rig.state.folk.length * 0.6,
    `only ${moved}/${rig.state.folk.length} residents moved in 10s`);
});

test("residents keep walking over a long run (no deadlock into standing still)", () => {
  const { rig } = makeRig("CHRISTMAS");
  run(rig, 300);
  let totalTravel = 0;
  const prev = rig.state.folk.map((f) => [f.x, f.z]);
  run(rig, 1800);   // 30 simulated seconds
  rig.state.folk.forEach((f, i) => {
    totalTravel += Math.hypot(f.x - prev[i][0], f.z - prev[i][1]);
  });
  const avg = totalTravel / rig.state.folk.length;
  assert.ok(avg > 3.0, `average resident travelled only ${avg.toFixed(2)}u in 30s`);
});

// ---- They stay on walkable ground -------------------------------------
test("no resident walks through a wall or onto the railway", () => {
  const { rig } = makeRig("CHRISTMAS");
  const footprints = buildingFootprints();
  const walkers = rig.state.folk.filter((f) => !f.skating);
  const hits = [];
  const probe = { x: 0, z: 0, hx: 0.18, hz: 0.18, deg: 0 };
  const boxOverlap = (a, b) => {
    const ar = (a.deg * Math.PI) / 180, br = (b.deg * Math.PI) / 180;
    const e1a = [Math.cos(ar), -Math.sin(ar)], e2a = [Math.sin(ar), Math.cos(ar)];
    const e1b = [Math.cos(br), -Math.sin(br)], e2b = [Math.sin(br), Math.cos(br)];
    for (const [nx, nz] of [e1a, e2a, e1b, e2b]) {
      const ra = a.hx * Math.abs(nx * e1a[0] + nz * e1a[1]) + a.hz * Math.abs(nx * e2a[0] + nz * e2a[1]);
      const rb = b.hx * Math.abs(nx * e1b[0] + nz * e1b[1]) + b.hz * Math.abs(nx * e2b[0] + nz * e2b[1]);
      if (Math.abs((b.x - a.x) * nx + (b.z - a.z) * nz) > ra + rb) return false;
    }
    return true;
  };
  for (let step = 0; step < 3600; step++) {
    rig.update(1 / 60, step / 60);
    for (const f of walkers) {
      probe.x = f.x; probe.z = f.z;
      for (const fp of footprints) {
        if (boxOverlap(fp, probe)) hits.push(`wall @(${f.x.toFixed(2)},${f.z.toFixed(2)}) step ${step}`);
      }
      if (corridorBlocked(f.x, f.z, 0.18)) hits.push(`railway @(${f.x.toFixed(2)},${f.z.toFixed(2)}) step ${step}`);
      if (waterBlocked(f.x, f.z)) hits.push(`ice @(${f.x.toFixed(2)},${f.z.toFixed(2)}) step ${step}`);
    }
  }
  assert.deepEqual(hits.slice(0, 5), [], `${hits.length} residents walked into solid ground`);
});

test("skaters stay on the pond ice", () => {
  const { rig } = makeRig("CHRISTMAS");
  const pond = residentRoster().pond;
  const skaters = rig.state.folk.filter((f) => f.skating);
  assert.ok(skaters.length >= 4, `expected skaters, got ${skaters.length}`);
  let worst = 0;
  for (let step = 0; step < 2400; step++) {
    rig.update(1 / 60, step / 60);
    for (const f of skaters) {
      const ex = Math.abs(f.x - pond.x) / (pond.w / 2);
      const ez = Math.abs(f.z - pond.z) / (pond.d / 2);
      worst = Math.max(worst, ex, ez);
    }
  }
  assert.ok(worst <= 1.0, `a skater left the ice (overshoot ${worst.toFixed(2)} of pond half-extent)`);
});

// ---- Gait ----------------------------------------------------------
test("walking residents alternate legs rather than sliding", () => {
  const { rig } = makeRig("CHRISTMAS");
  run(rig, 120);
  const mesh = rig.mesh;
  // Sample every walker over several gait cycles. Watching a single
  // resident is not enough — idle dwell runs to six seconds, so one
  // figure can spend the whole window standing still.
  const signs = new Set();
  let sampled = 0;
  for (let step = 0; step < 900; step++) {
    rig.update(1 / 60, 100 + step / 60);
    for (const f of rig.state.folk) {
      if (f.skating || !f.moving) continue;
      const a = mesh._m[f.base], b = mesh._m[f.base + 1];
      if (!a || !b) continue;
      sampled++;
      const hx = Math.sin(f.yaw), hz = Math.cos(f.yaw);
      const rel = (a.elements[12] - b.elements[12]) * hx + (a.elements[14] - b.elements[14]) * hz;
      if (rel > 0.02) signs.add("+");
      else if (rel < -0.02) signs.add("-");
    }
  }
  assert.ok(sampled > 1000, `barely any walking was sampled (${sampled} frames)`);
  assert.ok(signs.has("+") && signs.has("-"),
    `legs never alternated (observed: ${[...signs].join(",") || "none"})`);
});

// ---- Determinism ----------------------------------------------------
test("a seeded run replays identically", () => {
  const a = makeRig("CHRISTMAS"), b = makeRig("CHRISTMAS");
  run(a.rig, 900);
  run(b.rig, 900);
  const pa = a.rig.state.folk.map((f) => `${f.x.toFixed(6)},${f.z.toFixed(6)}`);
  const pb = b.rig.state.folk.map((f) => `${f.x.toFixed(6)},${f.z.toFixed(6)}`);
  assert.deepEqual(pb, pa, "two rigs diverged on the same update sequence");
});

// ---- Budget ---------------------------------------------------------
test("residents cost one draw call", () => {
  const { rig } = makeRig("CHRISTMAS");
  run(rig, 120);
  assert.equal(rig.meshes === undefined ? 1 : rig.meshes.length, 1,
    "the resident layer must be a single instanced batch");
  assert.ok(rig.mesh.count > 0);
});
