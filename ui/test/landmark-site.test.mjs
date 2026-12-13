// worm#182 (I5) — Sandbox landmark-site origin + geometry contract.
// The site rig (rigs/cyber-site.js) renders the SAME worksite sequence Arena
// shows, at ONE reproducible world anchor per (theme, seed). This file locks:
//   1. SITE_ART parity — a byte-for-byte mirror of the frozen `cityWorks.art`
//      (decor/cyber.js), proven BOTH by re-deriving every field from decor's
//      own constants AND by comparing against the real built `cityWorks.art`.
//   2. SITE_CRANE — the static crane the site owns (Arena's is never built in
//      Sandbox), with the rig's centre-Y convention.
//   3. The ground footprint contains the whole solid art mass (no overhang).
//   4. findLandmarkSite — deterministic per seed, hard-clear (flat + open under
//      BOTH district presets, independently re-verified), outside the downtown
//      core box, inside the Chebyshev band, with seed variety.
//   5. isCyberSiteArch — the theme/style-override gate.
//   6. Source hygiene — no Math.random (seeded RNG only).
// Scenery only: nothing here reads or feeds gameplay.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  SITE_ART, SITE_CRANE, SITE_CENTROID, SITE_FOOTPRINT, SITE_SOLID, SITE_RADIUS,
  findLandmarkSite, isCyberSiteArch,
} from "../src/landmark-site.js";
import { resolveArchitecture } from "../src/architecture.js";
import { cellAt, groundYAt } from "../src/sandbox.js";
import { sandboxSkin } from "../src/data.js";
import { build as buildCyber, cityWorks } from "../src/decor/cyber.js";

const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

// ---------------------------------------------------------------------------
// decor/cyber.js's own constants (the values the art is built from) — the same
// set cyber-arena.test.mjs locks against the real builder, so re-deriving from
// them here is a true parity check, not a transcription of my own numbers.
// ---------------------------------------------------------------------------
const CORE_A = { x: 14.1, z: -0.35, w: 1.1, d: 1.1 };
const CORE_B = { x: 18.15, z: -0.65, w: 1.2, d: 1.2 };
const CORE_H = [{ a: 2.4, b: 2.9 }, { a: 3.2, b: 3.8 }, { a: 5.9, b: 6.8 }];
const GIRDER_H = 0.32;
const SEAT_Y = 4.2;
const PICKUP = { x: 18.8, z: 1.4 };
const HOOK_REST = { x: 16.6, y: 6.82, z: -0.5 };

// ---------------------------------------------------------------------------
// THREE stub for the real buildCyber parity check (class-shape only — the same
// discipline as cyber-arena.test.mjs / cyber-works.test.mjs).
// ---------------------------------------------------------------------------
class FakeColor {
  constructor(c) { this.r = 1; this.g = 1; this.b = 1; if (c !== undefined) this.set(c); }
  set(c) {
    if (typeof c === "number") { this.r = ((c >> 16) & 255) / 255; this.g = ((c >> 8) & 255) / 255; this.b = (c & 255) / 255; }
    else if (typeof c === "string") { const h = c.replace("#", ""); this.r = parseInt(h.slice(0, 2), 16) / 255; this.g = parseInt(h.slice(2, 4), 16) / 255; this.b = parseInt(h.slice(4, 6), 16) / 255; }
    return this;
  }
}
class FakeVec3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } setScalar(s) { this.x = this.y = this.z = s; return this; } }
class FakeEuler { constructor() { this.x = 0; this.y = 0; this.z = 0; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
class FakeGeometry { constructor(type, parameters = {}) { this.type = type; this.parameters = parameters; } translate() { return this; } dispose() { this.disposed = true; } }
class FakeCylinderGeometry extends FakeGeometry { constructor(rt, rb, h, rs) { super("CylinderGeometry", { radiusTop: rt, radiusBottom: rb, height: h, radialSegments: rs }); } }
class FakeBoxGeometry extends FakeGeometry { constructor() { super("BoxGeometry", { width: 1, height: 1, depth: 1 }); } }
class FakeMaterial { constructor(o = {}) { Object.assign(this, o); if (o.color !== undefined) this.color = new FakeColor(o.color); if (o.emissive !== undefined) this.emissive = new FakeColor(o.emissive); } dispose() { this.disposed = true; } }
class FakeObject3D { constructor() { this.position = new FakeVec3(); this.rotation = new FakeEuler(); this.scale = new FakeVec3(1, 1, 1); this.matrix = null; } updateMatrix() { this.matrix = { position: { x: this.position.x, y: this.position.y, z: this.position.z }, rotation: { y: this.rotation.y }, scale: { x: this.scale.x, y: this.scale.y, z: this.scale.z } }; return this.matrix; } }
class FakeInstancedMesh {
  constructor(geo, mat, count) { this.geometry = geo; this.material = mat; this.count = count; this.isInstancedMesh = true; this.instanceMatrix = { needsUpdate: false, setUsage() {} }; this.instanceColor = null; this.frustumCulled = true; }
  setMatrixAt() {}
  setColorAt(i, c) { if (!this.instanceColor) this.instanceColor = { needsUpdate: false, array: new Float32Array(this.count * 3) }; this.instanceColor.array[i * 3] = c.r; this.instanceColor.array[i * 3 + 1] = c.g; this.instanceColor.array[i * 3 + 2] = c.b; }
}
class FakeGroup { constructor() { this.children = []; this.isGroup = true; } add(c) { this.children.push(c); } clear() { this.children.length = 0; } }
const THREE_STUB = {
  Color: FakeColor, MeshStandardMaterial: FakeMaterial, MeshBasicMaterial: FakeMaterial,
  InstancedMesh: FakeInstancedMesh, CylinderGeometry: FakeCylinderGeometry, BoxGeometry: FakeBoxGeometry,
  Object3D: FakeObject3D, Group: FakeGroup, DynamicDrawUsage: 35048,
};
function makeBuildCtx() {
  const decorGroup = new FakeGroup();
  const box = new FakeBoxGeometry();
  const db = (x, baseY, z, sx, sy, sz, color, emissive = null, ei = 1) => {
    const mesh = { isMesh: true, position: { x, y: baseY + sy / 2, z }, scale: { x: sx, y: sy, z: sz }, color, emissive, ei };
    decorGroup.add(mesh);
    return mesh;
  };
  return { THREE: THREE_STUB, box, dummy: new FakeObject3D(), decorGroup, decorMats: [], tmpColor: new FakeColor(), db };
}

// ===========================================================================
// 1. SITE_ART parity — re-derived from decor's constants AND the real builder
// ===========================================================================
test("SITE_ART re-derives every field from decor/cyber.js's own constants", () => {
  const midX = (CORE_A.x + CORE_B.x) / 2;
  const midZ = (CORE_A.z + CORE_B.z) / 2;
  const seatCenter = SEAT_Y + GIRDER_H / 2;
  const spanLen = Math.hypot(CORE_B.x - CORE_A.x, CORE_B.z - CORE_A.z) + 0.2;
  const glazeH = Math.min(CORE_H[2].a - 1.1, SEAT_Y + 0.55);
  assert.ok(near(SITE_ART.hookRest.x, HOOK_REST.x) && near(SITE_ART.hookRest.y, HOOK_REST.y) && near(SITE_ART.hookRest.z, HOOK_REST.z), "hookRest");
  assert.ok(near(SITE_ART.yard.x, PICKUP.x) && near(SITE_ART.yard.y, GIRDER_H / 2) && near(SITE_ART.yard.z, PICKUP.z), "yard = pickup + girderH/2");
  assert.ok(near(SITE_ART.seat.x, midX) && near(SITE_ART.seat.y, seatCenter) && near(SITE_ART.seat.z, midZ), "seat = core midpoint + girderH/2");
  assert.ok(near(SITE_ART.hoverY, seatCenter + 0.5), "hoverY = seat + 0.5");
  assert.ok(near(SITE_ART.girderH, GIRDER_H), "girderH");
  assert.ok(near(SITE_ART.spanLen, spanLen), `spanLen = hypot(cores)+0.2 (${SITE_ART.spanLen} vs ${spanLen})`);
  assert.ok(near(SITE_ART.cableTopY, 7.5) && near(SITE_ART.liftGap, 0.6) && near(SITE_ART.tiltMax, 0.055), "cableTopY/liftGap/tiltMax");
  assert.ok(near(SITE_ART.coreBase, -0.5), "coreBase");
  assert.deepEqual(SITE_ART.coreHeights, CORE_H.map((h) => [h.a, h.b]), "coreHeights ladder");
  assert.ok(near(SITE_ART.glazeH, glazeH), `glazeH = min(coreA-1.1, seat+0.55) (${SITE_ART.glazeH} vs ${glazeH})`);
  assert.ok(near(SITE_ART.deckTopY, 2.3), "deckTopY");
  assert.deepEqual(SITE_ART.cores, [{ x: CORE_A.x, z: CORE_A.z, w: CORE_A.w, d: CORE_A.d }, { x: CORE_B.x, z: CORE_B.z, w: CORE_B.w, d: CORE_B.d }], "cores");
});

test("SITE_ART matches the REAL built cityWorks.art byte-for-byte", () => {
  buildCyber(makeBuildCtx());                 // shipping default stage; art is stage-independent
  const art = cityWorks.art;
  assert.ok(art, "the real builder froze an art contract");
  for (const k of ["hoverY", "girderH", "spanLen", "cableTopY", "liftGap", "tiltMax", "coreBase", "glazeH", "deckTopY"]) {
    assert.ok(near(SITE_ART[k], art[k]), `${k}: SITE_ART ${SITE_ART[k]} vs art ${art[k]}`);
  }
  for (const k of ["hookRest", "yard", "seat"]) {
    assert.ok(near(SITE_ART[k].x, art[k].x) && near(SITE_ART[k].y, art[k].y) && near(SITE_ART[k].z, art[k].z), `${k} parity`);
  }
  assert.deepEqual(SITE_ART.coreHeights.map((p) => [p[0], p[1]]), art.coreHeights.map((p) => [p[0], p[1]]), "coreHeights parity");
  const canon = (cs) => cs.map((c) => ({ x: c.x, z: c.z, w: c.w, d: c.d }));
  assert.deepEqual(canon(SITE_ART.cores), canon(art.cores), "cores parity");
});

// ===========================================================================
// 2. SITE_CRANE — the static crane the site owns
// ===========================================================================
test("SITE_CRANE is the five-part static crane with the rig centre-Y convention", () => {
  const names = SITE_CRANE.map((p) => p.name);
  assert.deepEqual(names, [
    "site-crane-mast", "site-crane-jib", "site-crane-counter-jib",
    "site-crane-counterweight", "site-crane-cab",
  ], "the crane's five named parts");
  for (const p of SITE_CRANE) {
    assert.ok(p.mat === "steel" || p.mat === "darker", `${p.name} mat names a rig material (${p.mat})`);
    for (const k of ["sx", "sy", "sz", "x", "y", "z"]) assert.ok(Number.isFinite(p[k]), `${p.name}.${k} finite`);
    assert.ok(p.sy > 0, `${p.name} has positive height`);
  }
  // Centre-Y convention: the Arena db() calls use a base-Y, centre = base + sy/2.
  const mast = SITE_CRANE.find((p) => p.name === "site-crane-mast");
  assert.ok(near(mast.sy, 8) && near(mast.y, -0.5 + 8 / 2), `mast centre y = base + sy/2 (${mast.y})`);
  const jib = SITE_CRANE.find((p) => p.name === "site-crane-jib");
  assert.ok(near(jib.y, 7.5 + 0.22 / 2), `jib hangs from the cable plane (centre y=${jib.y})`);
});

// ===========================================================================
// 3. The ground footprint contains the whole solid art mass
// ===========================================================================
test("the ground footprint contains every solid art mesh (no overhang)", () => {
  let xmin = Infinity, xmax = -Infinity, zmin = Infinity, zmax = -Infinity;
  const ext = (x, z, w, d) => {
    xmin = Math.min(xmin, x - w / 2); xmax = Math.max(xmax, x + w / 2);
    zmin = Math.min(zmin, z - d / 2); zmax = Math.max(zmax, z + d / 2);
  };
  for (const c of SITE_ART.cores) ext(c.x, c.z, c.w, c.d);
  for (const p of SITE_CRANE) if (p.name.includes("mast") || p.name.includes("counterweight")) ext(p.x, p.z, p.sx, p.sz);
  ext(SITE_ART.yard.x, SITE_ART.yard.z, 0, 0);   // the staging yard point
  assert.ok(xmin >= SITE_CENTROID.x - SITE_FOOTPRINT.hw, `art x-min ${xmin} inside footprint (${SITE_CENTROID.x - SITE_FOOTPRINT.hw})`);
  assert.ok(xmax <= SITE_CENTROID.x + SITE_FOOTPRINT.hw, `art x-max ${xmax} inside footprint (${SITE_CENTROID.x + SITE_FOOTPRINT.hw})`);
  assert.ok(zmin >= SITE_CENTROID.z - SITE_FOOTPRINT.hh, `art z-min ${zmin} inside footprint (${SITE_CENTROID.z - SITE_FOOTPRINT.hh})`);
  assert.ok(zmax <= SITE_CENTROID.z + SITE_FOOTPRINT.hh, `art z-max ${zmax} inside footprint (${SITE_CENTROID.z + SITE_FOOTPRINT.hh})`);
  // The solid ground sub-footprint is a subset of the full footprint.
  assert.ok(SITE_SOLID.dx0 >= -SITE_FOOTPRINT.hw && SITE_SOLID.dx1 <= SITE_FOOTPRINT.hw, "solid x within footprint");
  assert.ok(SITE_SOLID.dz0 >= -SITE_FOOTPRINT.hh && SITE_SOLID.dz1 <= SITE_FOOTPRINT.hh, "solid z within footprint");
});

// ===========================================================================
// 4. findLandmarkSite — deterministic, hard-clear, framed, varied
// ===========================================================================
const CYBER_ARCH = resolveArchitecture("CYBER", null);
const SEEDS = [1337, 42, 7, 999999, 20261213];

test("findLandmarkSite is deterministic per (theme, seed) and never uses a system RNG", () => {
  for (const seed of SEEDS) {
    const a = findLandmarkSite({ theme: "CYBER", seed, arch: CYBER_ARCH });
    const b = findLandmarkSite({ theme: "CYBER", seed, arch: CYBER_ARCH });
    assert.deepEqual({ x: a.x, y: a.y, gy: a.gy }, { x: b.x, y: b.y, gy: b.gy }, `seed ${seed} reproducible`);
  }
});

test("findLandmarkSite finds a hard-clear anchor outside the core box, inside the band", () => {
  for (const seed of SEEDS) {
    const s = findLandmarkSite({ theme: "CYBER", seed, arch: CYBER_ARCH });
    assert.equal(s.ok, true, `seed ${seed}: a hard-clear candidate exists`);
    assert.notEqual(s.reason, "fallback", `seed ${seed}: not a degenerate fallback`);
    assert.ok(["framed", "placed"].includes(s.reason), `seed ${seed}: reason is framed/placed (${s.reason})`);
    const cheb = Math.max(Math.abs(s.x), Math.abs(s.y));
    assert.ok(cheb >= SITE_RADIUS.min, `seed ${seed}: anchor at Chebyshev ${cheb} >= band min ${SITE_RADIUS.min} (outside the |x|<=26 core)`);
    assert.ok(cheb <= SITE_RADIUS.max, `seed ${seed}: anchor inside the band max ${SITE_RADIUS.max}`);
    assert.ok(Number.isFinite(s.gy), `seed ${seed}: finite ground height`);
  }
});

test("findLandmarkSite re-verifies hard clearance independently (flat + open under both presets)", () => {
  // Mirror hardClear() with the public world queries: the solid ground mass must
  // sit on flat ground and every solid cell must be OPEN terrain under BOTH the
  // MAZE and CLEAR district presets (the rendered query, no ledger/chron).
  for (const seed of SEEDS) {
    const s = findLandmarkSite({ theme: "CYBER", seed, arch: CYBER_ARCH });
    for (let dx = SITE_SOLID.dx0; dx <= SITE_SOLID.dx1; dx++) {
      for (let dz = SITE_SOLID.dz0; dz <= SITE_SOLID.dz1; dz++) {
        for (const preset of ["MAZE", "CLEAR"]) {
          const cell = cellAt(seed, s.x + dx, s.y + dz, null, preset, CYBER_ARCH, null);
          assert.equal(cell.solid, false, `seed ${seed}: solid cell (${s.x + dx},${s.y + dz}) open under ${preset}`);
        }
      }
    }
    // Flat across the solid corners + centre (no floating base).
    const strata = (sandboxSkin("CYBER") || {}).groundY || null;
    const gy = strata ? groundYAt(seed, s.x, s.y, strata) : 0;
    for (const [dx, dz] of [[SITE_SOLID.dx0, SITE_SOLID.dz0], [SITE_SOLID.dx1, SITE_SOLID.dz0], [SITE_SOLID.dx0, SITE_SOLID.dz1], [SITE_SOLID.dx1, SITE_SOLID.dz1], [0, 0]]) {
      const gy2 = strata ? groundYAt(seed, s.x + dx, s.y + dz, strata) : 0;
      assert.equal(gy2, gy, `seed ${seed}: flat ground at offset (${dx},${dz})`);
    }
  }
});

test("findLandmarkSite varies across seeds (not one anchor everywhere)", () => {
  const anchors = SEEDS.map((seed) => {
    const s = findLandmarkSite({ theme: "CYBER", seed, arch: CYBER_ARCH });
    return `${s.x},${s.y}`;
  });
  assert.ok(new Set(anchors).size >= 2, `seeds land on varied anchors (${anchors.join(" | ")})`);
});

// ===========================================================================
// 5. isCyberSiteArch — the theme/style-override gate
// ===========================================================================
test("isCyberSiteArch accepts only the resolved CYBER spec", () => {
  assert.equal(isCyberSiteArch({ id: "CYBER" }), true);
  assert.equal(isCyberSiteArch(CYBER_ARCH), true, "the real CYBER architecture passes");
  assert.equal(isCyberSiteArch({ id: "GARDEN" }), false);
  assert.equal(isCyberSiteArch({ id: "CYBER_VARIANT" }), false, "a style-override id is rejected");
  assert.equal(isCyberSiteArch({}), false);
  assert.equal(isCyberSiteArch(null), false);
  assert.equal(isCyberSiteArch(undefined), false);
  assert.equal(isCyberSiteArch("CYBER"), false, "a bare string is not a resolved spec");
});

// ===========================================================================
// 6. Source hygiene — seeded RNG only (reproducible anchors)
// ===========================================================================
test("landmark-site.js source hygiene — no Math.random (seeded RNG only)", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/landmark-site.js", import.meta.url)), "utf8");
  assert.ok(!/Math\.random/.test(src), "the anchor scan must never read a system RNG");
});