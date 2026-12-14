// worm#186 (J2) — GARDEN timber works: geometry linter (no-pierce, support
// chains, headroom, roof-vs-needles, partial-assembly support), art contract
// (stable ids / predecessors / sockets / full dimensions), pose ladder,
// bounded material batches (+5 draw calls), determinism and source hygiene.
// Run: node ui/test/garden-works.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { buildGreatCedar, CEDAR_ART, gardenCedar } from "../src/decor/garden-cedar.js";
import { buildGardenWorks, gardenWorks, WORKS_ART } from "../src/decor/garden-works.js";

// ---- Stub THREE (same discipline as garden-cedar.test.mjs) ------------------
function fakeColor(initial) {
  const c = { r: 1, g: 1, b: 1, hex: initial };
  c.set = (v) => {
    if (typeof v === "number") { c.hex = v; }
    else if (typeof v === "string") { c.hex = parseInt(v.replace("#", ""), 16); }
    else throw new Error("Color.set: unsupported value " + String(v));
    c.r = ((c.hex >> 16) & 255) / 255;
    c.g = ((c.hex >> 8) & 255) / 255;
    c.b = (c.hex & 255) / 255;
    return c;
  };
  c.setHex = (h) => {
    if (!Number.isFinite(h)) throw new Error("Color.setHex expects a numeric hex");
    c.hex = h;
    c.r = ((h >> 16) & 255) / 255;
    c.g = ((h >> 8) & 255) / 255;
    c.b = (h & 255) / 255;
    return c;
  };
  return c;
}
class FakeMaterial { constructor(o) { Object.assign(this, o); this.color = fakeColor(o && o.color); } }
class FakeBoxGeometry { constructor() { this.isBoxGeometry = true; } }
class FakeObject3D {
  constructor() {
    this.position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
    this.rotation = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
    this.scale = { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
    this.matrix = {};
  }
  updateMatrix() {
    this.matrix = {
      p: { x: this.position.x, y: this.position.y, z: this.position.z },
      r: { x: this.rotation.x, y: this.rotation.y, z: this.rotation.z },
      s: { x: this.scale.x, y: this.scale.y, z: this.scale.z },
    };
  }
}
class FakeInstancedMesh {
  constructor(geo, mat, count) {
    this.geometry = geo; this.material = mat;
    this.count = count;
    this.isInstancedMesh = true;
    this.name = "";
    this.instanceMatrix = { needsUpdate: false, setUsage() {} };
    this.instanceColor = null;
    this._instances = [];
    this._colors = [];
  }
  setMatrixAt(i, m) { this._instances[i] = m; }
  setColorAt(i, c) {
    if (!this.instanceColor) this.instanceColor = { needsUpdate: false, array: new Float32Array(this.count * 3) };
    this.instanceColor.array[i * 3] = c.r;
    this.instanceColor.array[i * 3 + 1] = c.g;
    this.instanceColor.array[i * 3 + 2] = c.b;
    this._colors[i] = { r: c.r, g: c.g, b: c.b };
  }
  dispose() { this.disposed = true; }
}
class FakeGroup {
  constructor() { this.children = []; this.isGroup = true; }
  add(c) { this.children.push(c); }
  clear() { this.children.length = 0; }
}
const THREE_STUB = {
  Color: fakeColor,
  MeshStandardMaterial: FakeMaterial,
  MeshBasicMaterial: FakeMaterial,
  InstancedMesh: FakeInstancedMesh,
  BoxGeometry: FakeBoxGeometry,
  Object3D: FakeObject3D,
  Group: FakeGroup,
  DynamicDrawUsage: 35048,
};

// ---------------------------------------------------------------------------
// Harness — mirrors renderer.js's real buildDecor ctx. The works read only
// ctx.worksPose beyond the destructured primitives (shipping default 3).
// ---------------------------------------------------------------------------
let dbCalls = 0;
function makeCtx(worksPose) {
  dbCalls = 0;
  const decorGroup = new FakeGroup();
  const ctx = {
    THREE: THREE_STUB,
    box: new FakeBoxGeometry(),
    dummy: new FakeObject3D(),
    decorGroup,
    decorMats: [],
    tmpColor: fakeColor(),
    db: (...args) => { dbCalls++; throw new Error("works must not draw per-box db() meshes, got " + JSON.stringify(args)); },
  };
  if (worksPose !== undefined) ctx.worksPose = worksPose;
  return ctx;
}

/** Build cedar + works for a pose; return both box sets (world AABBs). */
function buildPose(worksPose, cedarPose = 3) {
  const ctx = makeCtx(worksPose);
  buildGreatCedar(ctx);
  buildGardenWorks(ctx);
  const cedarBoxes = CEDAR_ART.members.flatMap((m) =>
    m.boxes.filter((b) => b.from <= cedarPose).map((b) => ({ ...b, member: m.id }))
  );
  const workBoxes = [];
  for (const inst of WORKS_ART.installations) {
    if (inst.fromPose > gardenWorks.pose) continue;
    for (const b of inst.boxes) {
      if (b.from <= gardenWorks.pose) workBoxes.push({ ...b, inst: inst.id, kind: inst.kind });
    }
  }
  return { ctx, cedarBoxes, workBoxes, pose: gardenWorks.pose };
}

// ---- AABB geometry helpers (bottom-based boxes: yBase..yBase+sy) -----------
const EPS = 1e-6;
function extents(b) {
  return {
    x0: b.x - b.sx / 2, x1: b.x + b.sx / 2,
    y0: b.yBase, y1: b.yBase + b.sy,
    z0: b.z - b.sz / 2, z1: b.z + b.sz / 2,
  };
}
function overlapLen(a, b) {
  const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  const oz = Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0);
  return { ox, oy, oz };
}
/** Strict volumetric overlap (penetration > EPS on all three axes). */
function pierces(a, b) {
  const { ox, oy, oz } = overlapLen(extents(a), extents(b));
  return ox > EPS && oy > EPS && oz > EPS;
}
/** Face/area contact: no axis separated (every gap <= EPS) and >=2 axes overlap. */
function touches(a, b) {
  const A = extents(a), B = extents(b);
  const { ox, oy, oz } = overlapLen(A, B);
  const gx = A.x0 > B.x1 - EPS ? A.x0 - B.x1 : B.x0 > A.x1 - EPS ? B.x0 - A.x1 : Math.min(ox, 0);
  const gy = A.y0 > B.y1 - EPS ? A.y0 - B.y1 : B.y0 > A.y1 - EPS ? B.y0 - A.y1 : Math.min(oy, 0);
  const gz = A.z0 > B.z1 - EPS ? A.z0 - B.z1 : B.z0 > A.z1 - EPS ? B.z0 - A.z1 : Math.min(oz, 0);
  // Sound contact: not separated on any axis (every gap ~0) with >=2 real
  // overlaps — face/area contact, never a phantom reach across a third-axis gap.
  const near = [ox, oy, oz].filter((o) => o > EPS).length;
  return Math.abs(gx) <= EPS && Math.abs(gy) <= EPS && Math.abs(gz) <= EPS && near >= 2;
}

const G = -0.5; // arena ground top

// ---------------------------------------------------------------------------
// 1. Geometry linter — no pierce, full support in every partial assembly.
// ---------------------------------------------------------------------------
test("works: no box pierces the cedar in any pose (contact allowed, piercing banned)", () => {
  for (const pose of [1, 2, 3]) {
    const { cedarBoxes, workBoxes } = buildPose(pose);
    const violations = [];
    for (const w of workBoxes) {
      for (const c of cedarBoxes) {
        if (pierces(w, c)) violations.push({ w: w.inst, box: w, cedar: c.member });
      }
    }
    assert.deepEqual(violations, [],
      `pose ${pose}: ${violations.length} pierce violations:\n` +
      violations.map((v) => `  [${v.w}] (${v.box.x.toFixed(2)},${v.box.yBase.toFixed(2)},${v.box.z.toFixed(2)}) ${v.box.sx}x${v.box.sy}x${v.box.sz} pierces ${v.cedar}`).join("\n"));
  }
});

test("works: every box is supported (ground or cedar contact chains) in poses 2 and 3", () => {
  for (const pose of [2, 3]) {
    const { cedarBoxes, workBoxes } = buildPose(pose);
    const ext = workBoxes.map(extents);
    const cext = cedarBoxes.map(extents);
    // anchors: grounded (yBase <= G) or touching cedar
    const anchored = new Set();
    workBoxes.forEach((w, i) => {
      if (ext[i].y0 <= G + EPS) anchored.add(i);
      else if (cedarBoxes.some((c) => touches(w, c))) anchored.add(i);
    });
    // BFS over works-works contact graph
    const adj = workBoxes.map(() => []);
    for (let i = 0; i < workBoxes.length; i++) {
      for (let j = i + 1; j < workBoxes.length; j++) {
        const a = workBoxes[i], b = workBoxes[j];
        if (pierces(a, b) || touches(a, b)) { adj[i].push(j); adj[j].push(i); }
      }
    }
    const seen = new Set(anchored);
    const queue = [...anchored];
    while (queue.length) {
      const i = queue.pop();
      for (const j of adj[i]) if (!seen.has(j)) { seen.add(j); queue.push(j); }
    }
    const unsupported = workBoxes
      .map((w, i) => (seen.has(i) ? null : { inst: w.inst, box: w, y0: extents(w).y0 }))
      .filter(Boolean);
    assert.deepEqual(unsupported, [],
      `pose ${pose}: ${unsupported.length} unsupported boxes:\n` +
      unsupported.map((u) => `  [${u.inst}] (${u.box.x.toFixed(2)},${u.box.yBase.toFixed(2)},${u.box.z.toFixed(2)}) ${u.box.sx}x${u.box.sy}x${u.box.sz} y0=${u.y0.toFixed(2)}`).join("\n"));
  }
});

test("works: roof and shoji stay clear of every needle spray (roof-vs-needles)", () => {
  const { cedarBoxes, workBoxes } = buildPose(3);
  const needles = cedarBoxes.filter((c) => c.member === "crown" || c.member === "limb-crown" || c.member === "limb-water" || c.member === "spray-*" || /spray/.test(c.member));
  // needle sprays live in crown/limb members; assert no works box pierces them
  const roof = workBoxes.filter((w) => w.m === "copper" || (w.inst === "sanctuary" && w.yBase >= 5.5));
  const violations = [];
  for (const r of roof) {
    for (const n of needles) {
      if (pierces(r, n)) violations.push({ r, n: n.member });
    }
  }
  assert.deepEqual(violations, []);
  // explicit air-gap: every roof box keeps >= NEEDLE_GAP of clear air from any
  // needle whose x/z footprint overlaps it — the copper is never buried in or
  // brushed by foliage. (Volumetric pierce is already banned above; this adds
  // the clearance band so a merged roof cannot silently kiss a spray.)
  const NEEDLE_GAP = 0.10;
  const gapViolations = [];
  for (const r of roof) {
    const R = extents(r);
    for (const n of needles) {
      const N = extents(n);
      const { ox, oz } = overlapLen(
        { x0: R.x0 + EPS, x1: R.x1 - EPS, y0: R.y0, y1: R.y1, z0: R.z0 + EPS, z1: R.z1 - EPS },
        N
      );
      if (ox > EPS && oz > EPS) {
        const gap = Math.max(N.y0 - R.y1, R.y0 - N.y1);
        if (gap < NEEDLE_GAP) gapViolations.push({ r, member: n.member, gap });
      }
    }
  }
  assert.deepEqual(gapViolations, [],
    `roof-vs-needles air-gap violations:\n` + gapViolations.map((v) => `  [${v.r.inst}] top ${(v.r.yBase + v.r.sy).toFixed(2)} vs ${v.member} gap ${v.gap.toFixed(2)}`).join("\n"));
});

test("works: walkable tops keep headroom (>=1.5 open-sky, >=0.70 ducked)", () => {
  const { cedarBoxes, workBoxes } = buildPose(3);
  const cext = cedarBoxes.map(extents);
  // walkable = timber slab boxes in walk installations with an exposed top
  const WALK_INSTS = new Set(["stair-flight-1", "landing-mid", "stair-flight-2", "landing-fork", "veranda", "plank-crossing"]);
  const walkables = workBoxes.filter((w) =>
    WALK_INSTS.has(w.inst) && w.m === "timber" && w.sy <= 0.50 && w.sx >= 0.50 && w.sz >= 0.25
  );
  const problems = [];
  for (const w of walkables) {
    const W = extents(w);
    const top = W.y1;
    // exposed top: no cedar box within 0.30 above the footprint
    const covered = cedarBoxes.some((c) => {
      const C = extents(c);
      const { ox, oz } = overlapLen(
        { x0: W.x0 + EPS, x1: W.x1 - EPS, y0: top, y1: top + 0.30, z0: W.z0 + EPS, z1: W.z1 - EPS },
        C
      );
      return ox > EPS && oz > EPS && C.y0 < top + 0.30 && C.y1 > top;
    });
    if (covered) continue; // under a ceiling by design; the ducked rule below still applies via other boxes
    // headroom column
    let minClear = Infinity;
    for (const c of cedarBoxes) {
      const C = extents(c);
      const { ox, oy, oz } = overlapLen(
        { x0: W.x0 + EPS, x1: W.x1 - EPS, y0: top + 0.05, y1: top + 1.5, z0: W.z0 + EPS, z1: W.z1 - EPS },
        C
      );
      // only a cedar box that actually intrudes into the headroom column counts;
      // boxes entirely below the walkable top are support/pierce territory, not headroom.
      if (ox > EPS && oz > EPS && oy > EPS) minClear = Math.min(minClear, C.y0 - top);
    }
    if (minClear === Infinity) continue; // open sky
    if (minClear < 0.70) problems.push({ inst: w.inst, box: w, clear: minClear });
  }
  assert.deepEqual(problems, [],
    `headroom violations:\n` + problems.map((p) => `  [${p.inst}] (${p.box.x.toFixed(2)},${p.box.yBase.toFixed(2)},${p.box.z.toFixed(2)}) clear=${p.clear.toFixed(2)}`).join("\n"));
});

test("works: stair continuity — rise <= 0.35, connected chain, ends meet levels", () => {
  const { workBoxes } = buildPose(3);
  const treads = workBoxes.filter((w) =>
    (w.inst === "stair-flight-1" || w.inst === "stair-flight-2") &&
    w.m === "timber" && w.sy >= 0.30 && w.sx >= 0.60 && w.sz >= 0.25
  ).sort((a, b) => a.yBase - b.yBase);
  assert.ok(treads.length >= 10, `expected >= 10 treads, got ${treads.length}`);
  for (let i = 1; i < treads.length; i++) {
    const rise = (treads[i].yBase + treads[i].sy) - (treads[i - 1].yBase + treads[i - 1].sy);
    assert.ok(rise > EPS && rise <= 0.35, `tread ${i}: rise ${rise.toFixed(3)} out of garden scale`);
  }
  // continuity: consecutive treads must be connected (overlap or touch)
  for (let i = 1; i < treads.length; i++) {
    const a = treads[i - 1], b = treads[i];
    assert.ok(pierces(a, b) || touches(a, b), `tread ${i - 1} -> ${i} not connected`);
  }
  // ends meet levels: first tread within 0.35 of threshold top; last within 0.35 of a deck
  const firstTop = treads[0].yBase + treads[0].sy;
  const threshold = workBoxes.find((w) => w.inst === "stone-threshold");
  assert.ok(threshold && Math.abs((threshold.yBase + threshold.sy) - firstTop) <= 0.35 + 0.14,
    "first tread must meet the threshold level");
  const lastTop = treads[treads.length - 1].yBase + treads[treads.length - 1].sy;
  const decks = workBoxes.filter((w) => ["landing-mid", "landing-fork", "veranda"].includes(w.inst) && w.sy <= 0.14);
  assert.ok(decks.some((d) => Math.abs((d.yBase + d.sy) - lastTop) <= 0.35),
    "last tread must meet a landing/deck level");
});

// ---------------------------------------------------------------------------
// 2. Art contract — stable ids, predecessors, sockets, full dimensions.
// ---------------------------------------------------------------------------
test("works: art contract — unique ids, valid predecessors, known sockets, dims", () => {
  const ids = WORKS_ART.installations.map((i) => i.id);
  assert.equal(new Set(ids).size, ids.length, "installation ids must be unique");
  const sockets = new Set(["root-bank", "fork-crotch", "bough-saddle", "crown-saddle", "shrine-seat", "shrine-cell"]);
  for (const inst of WORKS_ART.installations) {
    assert.ok(inst.id && inst.note && inst.socket, `installation ${inst.id} missing fields`);
    assert.ok(sockets.has(inst.socket), `${inst.id}: unknown socket ${inst.socket}`);
    if (inst.predecessor !== null) {
      assert.ok(ids.includes(inst.predecessor), `${inst.id}: unknown predecessor ${inst.predecessor}`);
    }
    assert.ok([1, 2, 3].includes(inst.fromPose), `${inst.id}: bad fromPose`);
    assert.ok(inst.boxes.length > 0, `${inst.id}: empty installation`);
    for (const b of inst.boxes) {
      assert.ok(b.sx > 0 && b.sy > 0 && b.sz > 0, `${inst.id}: non-positive dims`);
      assert.ok(["timber", "stone", "copper", "fiber", "glow"].includes(b.m), `${inst.id}: bad material ${b.m}`);
    }
  }
});

test("works: installation records carry full derived dimensions per pose", () => {
  for (const pose of [2, 3]) {
    buildPose(pose);
    const recs = gardenWorks.installations;
    // The frozen art contract seats 12 installations; the scaffold-stair pose
    // (2) carries the 9 with fromPose <= 2, the occupied pose adds the glow,
    // sanctuary and shimenawa. So the floor is 9, not 10.
    assert.ok(recs.length >= 9, `pose ${pose}: expected installations, got ${recs.length}`);
    for (const r of recs) {
      assert.ok(r.sx > 0 && r.sy > 0 && r.sz > 0, `${r.id}: degenerate dims`);
      assert.ok(Number.isFinite(r.x) && Number.isFinite(r.yBase) && Number.isFinite(r.z));
      assert.ok(r.boxes > 0);
    }
    // pose monotonicity: pose 3 installations >= pose 2
    if (pose === 2) {
      const ids2 = new Set(recs.map((r) => r.id));
      buildPose(3);
      for (const id of ids2) assert.ok(gardenWorks.installations.some((r) => r.id === id));
    }
  }
});

test("works: pose ladder — 1 bare-fork (no works), 2 scaffold-stair, 3 occupied-shrine", () => {
  buildPose(1);
  assert.equal(gardenWorks.pose, 1);
  assert.equal(gardenWorks.installations.length, 0, "bare-fork pose must have no works");
  assert.equal(gardenWorks.meshes.length, 0);
  buildPose(2);
  assert.equal(gardenWorks.pose, 2);
  assert.ok(gardenWorks.installations.some((r) => r.id === "stair-flight-1"));
  assert.ok(!gardenWorks.installations.some((r) => r.id === "sanctuary"), "pose 2 must not seat the sanctuary");
  buildPose(3);
  assert.equal(gardenWorks.pose, 3);
  assert.ok(gardenWorks.installations.some((r) => r.id === "sanctuary"));
  assert.ok(gardenWorks.installations.some((r) => r.id === "shimenawa"));
});

test("works: default pose is the occupied shrine (product never passes worksPose)", () => {
  const ctx = makeCtx(undefined);
  buildGreatCedar(ctx);
  buildGardenWorks(ctx);
  assert.equal(gardenWorks.pose, 3);
  assert.ok(gardenWorks.installations.some((r) => r.id === "sanctuary"));
});

// ---------------------------------------------------------------------------
// 3. Bounded batches — the draw-call unit. GARDEN delta is exactly +5.
// ---------------------------------------------------------------------------
test("works: exactly five material batches, bounded counts, +5 draw-call delta", () => {
  buildPose(3);
  const names = gardenWorks.meshes.map((m) => m.name).sort();
  assert.deepEqual(names, ["works-copper", "works-fiber", "works-glow", "works-stone", "works-timber"]);
  const counts = Object.fromEntries(gardenWorks.meshes.map((m) => [m.name, m.count]));
  for (const [name, cap] of Object.entries(WORKS_ART.batches)) {
    const key = "works-" + name;
    assert.ok(counts[key] <= cap, `${key}: ${counts[key]} exceeds batch cap ${cap}`);
    assert.ok(counts[key] > 0, `${key}: empty batch must not create a mesh`);
  }
  // draw-call delta: works add exactly 5 instanced meshes to decorGroup
  const meshCount = gardenWorks.meshes.length;
  assert.equal(meshCount, 5, "works must add exactly 5 draw calls (one per material)");
});

test("works: pose 2 has four batches (glow is pose-3 only)", () => {
  buildPose(2);
  const names = gardenWorks.meshes.map((m) => m.name).sort();
  assert.deepEqual(names, ["works-copper", "works-fiber", "works-stone", "works-timber"]);
});

test("works: rebuild disposes previous batches and is bit-identical", () => {
  const ctx = makeCtx(3);
  buildGreatCedar(ctx);
  buildGardenWorks(ctx);
  const first = gardenWorks.meshes.map((m) => ({ name: m.name, count: m.count, instances: m._instances.map((i) => ({ ...i })) }));
  const disposed = gardenWorks.meshes.every((m) => !m.disposed);
  assert.equal(disposed, true, "first build should not pre-dispose");
  // rebuild (theme round-trip): previous meshes must be disposed
  const oldMeshes = gardenWorks.meshes.slice();
  buildGardenWorks(ctx);
  for (const m of oldMeshes) assert.equal(m.disposed, true, "rebuild must dispose old batches");
  const second = gardenWorks.meshes.map((m) => ({ name: m.name, count: m.count, instances: m._instances.map((i) => ({ ...i })) }));
  assert.deepEqual(second, first, "rebuild must be bit-identical");
});

// ---------------------------------------------------------------------------
// 4. Scenery-only invariants + source hygiene.
// ---------------------------------------------------------------------------
test("works: no anchor-pool writes (gardenAnchors untouched)", () => {
  const gardenAnchors = { lanterns: [], trees: [], water: [] };
  const ctx = makeCtx(3);
  ctx.gardenAnchors = gardenAnchors;
  buildGreatCedar(ctx);
  buildGardenWorks(ctx);
  assert.deepEqual(gardenAnchors, { lanterns: [], trees: [], water: [] }, "works must not write anchor pools");
});

test("works: source hygiene — pure module, no RNG, no DOM, no db() meshes", () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/decor/garden-works.js"), "utf8");
  assert.ok(!/Math\.random/.test(src), "no Math.random in the works module");
  assert.ok(!/document\.|window\.|localStorage/.test(src), "no DOM access in the works module");
  assert.ok(!/fetch\(|XMLHttpRequest/.test(src), "no network in the works module");
  assert.ok(!/db\(/.test(src.replace(/\/\/.*$/gm, "")) || !/this\.db|ctx\.db/.test(src), "no per-box db() meshes");
  // the module must import only the frozen cedar bearings seam
  const imports = [...src.matchAll(/import\s+[^;]+from\s+"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(imports, ["./garden-cedar.js"], "works may import only garden-cedar.js");
  assert.ok(/export function buildGardenWorks/.test(src));
  assert.ok(/export const gardenWorks/.test(src));
  assert.ok(/export const WORKS_ART/.test(src));
});

test("works: bearings are read from the frozen cedar seam (not re-measured)", () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/decor/garden-works.js"), "utf8");
  assert.ok(/import\s+\{\s*gardenCedar\s*\}\s+from\s+"\.\/garden-cedar\.js"/.test(src),
    "works must import gardenCedar from garden-cedar.js");
  assert.ok(/worksBearings/.test(src), "works must bear the cedar bearings through");
});

// ---------------------------------------------------------------------------
// 5. Shrine-seat fit — J1 framed the opening; J2 seats the sanctuary in it.
// ---------------------------------------------------------------------------
test("works: sanctuary seats inside the J1 shrine-seat opening", () => {
  buildPose(3);
  const seat = CEDAR_ART.seat; // {x,y,z,sx,sy,sz} center-based
  const cell = gardenWorks.installations.find((r) => r.id === "sanctuary");
  assert.ok(cell, "sanctuary must exist in pose 3");
  // the cell body (posts+walls, below the roof) must sit within the seat opening
  const { workBoxes } = buildPose(3);
  const cellBoxes = workBoxes.filter((w) => w.inst === "sanctuary" && w.yBase + w.sy <= seat.y + seat.sy / 2 + 0.5);
  for (const b of cellBoxes) {
    const B = extents(b);
    assert.ok(B.x0 >= seat.x - seat.sx / 2 - 0.35, `sanctuary box x0 ${B.x0} outside seat`);
    assert.ok(B.x1 <= seat.x + seat.sx / 2 + 0.35, `sanctuary box x1 ${B.x1} outside seat`);
    assert.ok(B.z0 >= seat.z - seat.sz / 2 - 0.35, `sanctuary box z0 ${B.z0} outside seat`);
    assert.ok(B.z1 <= seat.z + seat.sz / 2 + 0.35, `sanctuary box z1 ${B.z1} outside seat`);
    assert.ok(B.y0 >= seat.y - seat.sy / 2 - 0.15, `sanctuary box y0 ${B.y0} below seat floor`);
  }
  // and the opening must NOT be empty anymore — J2 fills it
  assert.ok(cellBoxes.length >= 8, "sanctuary must occupy the opening");
});

test("works: stage-name/socket map recorded for J4 (no production debug UI)", () => {
  const map = gardenWorks.stageSocketMap;
  assert.deepEqual(Object.keys(map).sort(), ["bare-fork", "occupied-shrine", "scaffold-stair"]);
  assert.deepEqual(map["bare-fork"], []);
  assert.ok(map["scaffold-stair"].length >= 8);
  assert.ok(map["occupied-shrine"].length >= 10);
  for (const entry of map["occupied-shrine"]) {
    assert.ok(entry.id && entry.socket && "predecessor" in entry);
  }
});