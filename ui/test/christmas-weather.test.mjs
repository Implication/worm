// issue #251 — theme-native weather recovery for the Christmas village:
// snow settles on chalet roofs, stall awnings and fir crowns during
// SNOW/SNOWSTORM and thaws cleanly away on CLEAR; gentle chimney smoke;
// rest transforms restored the moment the theme is left.
//
// The rig is preallocated and self-gating: every pool exists once at
// construction, update() never allocates, and a non-CHRISTMAS frame draws
// nothing at all.
import { test } from "node:test";
import assert from "node:assert/strict";

import { createChristmasWeather } from "../src/rigs/christmas-weather.js";

// ---- Minimal THREE stand-ins (same shape as christmas-train.test.mjs) ----
class V3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
}
class Q {}
class M4 {
  constructor() { this.elements = new Array(16).fill(0); this.p = { x: 0, y: 0, z: 0 }; this.s = { x: 1, y: 1, z: 1 }; }
  compose(pos, _q, scl) {
    this.p = { x: pos.x, y: pos.y, z: pos.z };
    this.s = { x: scl.x, y: scl.y, z: scl.z };
    this.elements[12] = pos.x; this.elements[13] = pos.y; this.elements[14] = pos.z;
    return this;
  }
}
class FakeInstancedMesh {
  constructor(_geo, _mat, capacity) {
    this.capacity = capacity;
    this.count = 0;
    this.instanceMatrix = { needsUpdate: false };
    this.instanceColor = null;
    this.matrices = [];
  }
  setMatrixAt(i, m) { this.matrices[i] = { x: m.p.x, y: m.p.y, z: m.p.z, s: m.s }; }
  setColorAt(i) { if (!this.instanceColor) this.instanceColor = { needsUpdate: false }; }
}
const THREE_STUB = {
  Vector3: V3,
  Quaternion: Q,
  Matrix4: M4,
  Color: class { set() { return this; } setRGB() { return this; } lerp() { return this; } },
  MeshStandardMaterial: class { constructor(o) { Object.assign(this, o); } },
  InstancedMesh: FakeInstancedMesh,
};

function xmasSlots(n, extra) {
  return Object.assign(
    Array.from({ length: n }, () => ({ x: 0, z: 0, gy: 0, ...(extra || {}) })),
    { n: 0 });
}

// A one-chalet, one-stall, one-great-fir village on the ARENA anchor pool.
// roofY/awningY/crownY are the template snow-cap tops (4.58 / 2.6 / 3.1 × s).
function arenaVillage() {
  const a = {
    ponds: xmasSlots(6, { w: 0, d: 0 }),
    tracks: xmasSlots(6, { axis: 0, from: 0, to: 0 }),
    firs: xmasSlots(8, { h: 0, crownY: 0, star: 0, starY: 0, lights: 0 }),
    lanterns: xmasSlots(48, { capY: 0, flameY: 0, phase: 0 }),
    stalls: xmasSlots(12, { facing: 0, awningY: 0, phase: 0 }),
    chalets: xmasSlots(12, { doorZ: 0, roofY: 0, chimneyX: 0, chimneyY: 0 }),
    snowmen: xmasSlots(8, { h: 0, headY: 0 }),
    station: xmasSlots(4, { deckY: 0, canopyY: 0, signX: 0, signY: 0, signZ: 0, berthX: 0, berthZ: 0, facing: 0 }),
  };
  const ch = a.chalets[0];
  Object.assign(ch, { x: -13.6, z: -13, gy: 0, roofY: 4.58, chimneyX: -14.9, chimneyY: 5.13 });
  const st = a.stalls[0];
  Object.assign(st, { x: 12.8, z: -5.6, gy: 1.34, awningY: 2.6, facing: -90 });
  const fi = a.firs[0];
  Object.assign(fi, { x: 0, z: -12.4, gy: 0, h: 7.4, crownY: 7.13, star: 1, starY: 7.5, lights: 30 });
  a.chalets.n = 1; a.stalls.n = 1; a.firs.n = 1;
  return a;
}

function harness(opts = {}) {
  const game = {
    env: { theme: opts.theme || "CHRISTMAS", weather: opts.weather || "CLEAR" },
    sandbox: !!opts.sandbox,
  };
  const scene = { added: [], add(o) { this.added.push(o); } };
  const anchors = opts.sandbox ? arenaVillage() : null;
  const arenaAnchors = opts.sandbox ? null : arenaVillage();
  const rig = createChristmasWeather(THREE_STUB, {
    box: {}, scene, game, anchors, arenaAnchors,
    reducedMotion: () => !!opts.reduced,
  });
  return { rig, game, scene, anchors: opts.sandbox ? anchors : arenaAnchors };
}

/** Drive the rig for `seconds` of wall time at a realistic frame step. */
function run(rig, seconds, dt = 1 / 30) {
  let t = 0;
  while (t < seconds - 1e-9) { rig.update(dt, t * 1000); t += dt; }
}

/** Instance scales of the snow-slab pool, in pool order. */
function slabScales(rig) {
  const out = [];
  for (let i = 0; i < rig.slabMesh.count; i++) out.push(rig.slabMesh.matrices[i].s.y);
  return out;
}

// ---- Construction --------------------------------------------------------

test("pools are preallocated once at construction", () => {
  const { rig, scene } = harness();
  assert.equal(scene.added.length, 2, "exactly two pools join the scene (slabs + chimney smoke)");
  assert.ok(rig.slabMesh.capacity > 0 && rig.smokeMesh.capacity > 0, "pools sized at construction");
  const added0 = scene.added.length;
  run(rig, 5);
  assert.equal(scene.added.length, added0, "update() must never add scene objects");
});

// ---- Self-gating ----------------------------------------------------------

test("self-gating: leaving CHRISTMAS drops every instance and restores rest", () => {
  const { rig, game } = harness({ weather: "SNOW" });
  run(rig, 30);
  assert.ok(rig.slabMesh.count > 0, "snow is settling");
  assert.ok(rig.debug().cover > 0.3, "coverage has built up");
  game.env.theme = "CYBER";
  rig.update(0.033, 30033);
  assert.equal(rig.slabMesh.count, 0, "no snow slabs outside CHRISTMAS");
  assert.equal(rig.smokeMesh.count, 0, "no chimney smoke outside CHRISTMAS");
  assert.equal(rig.debug().cover, 0, "theme exit restores the rest coverage");
  // Re-entry starts from rest, not from a stale blanket.
  game.env.theme = "CHRISTMAS";
  rig.update(0.033, 30066);
  assert.ok(rig.debug().cover < 0.01, `re-entry begins at rest coverage, got ${rig.debug().cover}`);
});

// ---- Weather recovery -----------------------------------------------------

test("CLEAR weather keeps the village at rest (no dynamic accumulation)", () => {
  const { rig } = harness({ weather: "CLEAR" });
  run(rig, 20);
  assert.equal(rig.debug().cover, 0, "no snow settles under CLEAR");
  assert.equal(rig.slabMesh.count, 0, "nothing drawn at rest");
});

test("SNOW settles snow naturally: coverage eases up, never snaps", () => {
  const { rig } = harness({ weather: "SNOW" });
  let prev = -1;
  for (let i = 0; i < 60 * 30; i++) {
    rig.update(1 / 30, i * (1000 / 30));
    const c = rig.debug().cover;
    assert.ok(c >= prev - 1e-9, `coverage must never decrease while snowing (${c} < ${prev})`);
    prev = c;
  }
  assert.ok(prev > 0.99, `60s of SNOW must settle the village, got ${prev.toFixed(3)}`);
  assert.ok(rig.slabMesh.count > 0, "settled snow is drawn");
});

test("SNOWSTORM accumulates faster than SNOW", () => {
  const storm = harness({ weather: "SNOWSTORM" });
  const calm = harness({ weather: "SNOW" });
  run(storm.rig, 15);
  run(calm.rig, 15);
  assert.ok(storm.rig.debug().cover > calm.rig.debug().cover,
    `storm ${storm.rig.debug().cover.toFixed(3)} must out-pace calm ${calm.rig.debug().cover.toFixed(3)}`);
});

test("slabs settle staggered, not as one sheet", () => {
  const { rig } = harness({ weather: "SNOW" });
  run(rig, 12);
  const scales = slabScales(rig);
  assert.ok(scales.length >= 3, "the village has several snow surfaces");
  const distinct = new Set(scales.map((s) => Math.round(s * 1000)));
  assert.ok(distinct.size >= 2, `slabs must settle at staggered phases, got uniform ${scales}`);
});

test("CLEAR thaws cleanly back to rest", () => {
  const { rig, game } = harness({ weather: "SNOW" });
  run(rig, 45);
  assert.ok(rig.debug().cover > 0.99, "fully settled first");
  game.env.weather = "CLEAR";
  run(rig, 30);
  assert.equal(rig.debug().cover, 0, "thaw completes back to rest");
  assert.equal(rig.slabMesh.count, 0, "no residue drawn after the thaw");
});

test("unsupported weather resolves through the theme hint (CHRISTMAS hint is SNOW)", () => {
  const { rig, game } = harness({ weather: "RAIN" });
  run(rig, 20);
  assert.ok(rig.debug().cover > 0, "RAIN on CHRISTMAS resolves to the SNOW hint and settles");
  assert.ok(game.env.weather === "RAIN", "the rig must not rewrite the world state");
});

// ---- Placement contract ---------------------------------------------------

test("slabs sit on the anchored surfaces: chalet ridge, stall awning, fir crown", () => {
  const { rig } = harness({ weather: "SNOW" });
  run(rig, 60);
  // 1 chalet ridge + 1 stall awning + 2 fir crown slabs = 4 surfaces.
  assert.equal(rig.slabMesh.count, 4, "one slab per anchored snow surface");
  const ys = [];
  for (let i = 0; i < rig.slabMesh.count; i++) ys.push(rig.slabMesh.matrices[i].y);
  // Chalet ridge rests on roofY (4.58); fir caps near crownY (7.13).
  assert.ok(ys.some((y) => Math.abs(y - 4.58) < 0.2), `a slab rests on the chalet roof, got ${ys}`);
  assert.ok(ys.some((y) => y > 6.8), `a slab crowns the fir, got ${ys}`);
  // The stall faces -90deg: its awning slab shifts off-centre with the facing.
  const stallSlab = rig.slabMesh.matrices.find((m) => m.y < 3.5);
  assert.ok(stallSlab, "a slab rests on the stall awning");
  assert.ok(Math.abs(stallSlab.x - 12.8) < 0.4 && Math.abs(stallSlab.z + 6.7) < 0.5,
    `stall slab follows the awning facing, got (${stallSlab.x}, ${stallSlab.z})`);
});

test("sandbox mode reads the streamed anchor pool, not the arena one", () => {
  const { rig, game } = harness({ sandbox: true, weather: "SNOW" });
  run(rig, 60);
  assert.equal(rig.debug().src, "sandbox", "streamed pool drives the slabs");
  assert.equal(rig.slabMesh.count, 4, "same village, streamed anchors");
  game.sandbox = false;
  rig.update(0.033, 60033);
  assert.equal(rig.debug().src, "arena", "switching back to arena reads the arena pool");
});

// ---- Chimney smoke --------------------------------------------------------

test("chimney smoke rises gently from the chalet chimneys", () => {
  const { rig } = harness();
  run(rig, 6);
  assert.ok(rig.smokeMesh.count > 0, "the chimneys are smoking");
  assert.ok(rig.smokeMesh.count <= rig.smokeMesh.capacity, "smoke pool is bounded");
  // Puffs rise: sample one, then compare its height after more time.
  const y0 = rig.smokeMesh.matrices[0].y;
  run(rig, 1.2);
  const risen = rig.smokeMesh.matrices.some((m, i) => m.y > y0 && i === 0) ||
    rig.smokeMesh.matrices[0].y !== y0;
  assert.ok(risen, "puffs move (rise/curl) between frames");
});

test("chimneyless facades emit no smoke and zero chimney coordinates stay authoritative", () => {
  const { rig, anchors } = harness();
  const a = anchors.chalets[0];
  a.hasChimney = false;
  a.chimneyY = null;
  run(rig, 4);
  assert.equal(rig.smokeMesh.count, 0, "a workshop without a stack cannot emit puffs");

  a.hasChimney = true;
  a.chimneyX = 0;
  a.chimneyY = 5;
  a.chimneyZ = 0;
  a.x = 100;
  a.z = 100;
  run(rig, 2);
  assert.ok(rig.smokeMesh.count > 0);
  for (let i = 0; i < rig.smokeMesh.count; i++) {
    const m = rig.smokeMesh.matrices[i];
    assert.ok(Number.isFinite(m.x) && Number.isFinite(m.y) && Number.isFinite(m.z));
    assert.ok(Math.abs(m.x) < 5 && Math.abs(m.z) < 5, "zero offsets must not fall back to the building centre");
  }
});

test("reduced motion freezes the village: no puffs, no easing", () => {
  const { rig } = harness({ weather: "SNOW", reduced: true });
  run(rig, 20);
  assert.equal(rig.smokeMesh.count, 0, "no particle motion under reduced motion");
  assert.equal(rig.debug().cover, 0, "coverage easing is frozen under reduced motion");
  assert.equal(rig.slabMesh.count, 0, "nothing new is drawn");
});

test("pause, visibility resume, and repeated re-entry bound weather motion", () => {
  const { rig, game } = harness({ weather: "SNOWSTORM" });
  run(rig, 5);
  const before = rig.debug();
  rig.update(0, 5000);
  assert.equal(rig.debug().cover, before.cover, "zero dt must not advance snow");

  rig.update(30, 35000);
  const resumed = rig.debug();
  assert.ok(resumed.cover - before.cover <= 0.01,
    `visibility resume advanced snow too far: ${before.cover} -> ${resumed.cover}`);

  for (const ts of [35100, 35200]) {
    game.env.theme = "CYBER";
    rig.update(0.1, ts);
    assert.equal(rig.slabMesh.count, 0);
    assert.equal(rig.smokeMesh.count, 0);
    assert.equal(rig.debug().cover, 0);
    game.env.theme = "CHRISTMAS";
    game.env.weather = "CLEAR";
    rig.update(0.1, ts + 50);
    assert.equal(rig.debug().cover, 0, "each re-entry starts from rest");
  }
});

// ---- Allocation -----------------------------------------------------------

test("update() is allocation-free over a long run", () => {
  const { rig, scene, game } = harness({ weather: "SNOWSTORM" });
  const added0 = scene.added.length;
  for (let t = 0; t < 180; t += 1 / 30) {
    if (t > 90) game.env.weather = "CLEAR";   // exercise the thaw path too
    rig.update(1 / 30, t * 1000);
  }
  assert.equal(scene.added.length, added0, "rig must not add objects to the scene per frame");
  assert.ok(rig.slabMesh.count <= rig.slabMesh.capacity, "never exceeds the fixed slab pool");
  assert.ok(rig.smokeMesh.count <= rig.smokeMesh.capacity, "never exceeds the fixed smoke pool");
});

test("reactive profiles drive hearth smoke and gale coverage", () => {
  const hearth = harness();
  hearth.rig.update(0.1, 1000);
  hearth.rig.react(1000, { kind: "hearth", power: 1, durationMs: 1500 });
  for (let i = 1; i <= 10; i++) hearth.rig.update(0.1, 1000 + i * 100);
  const smoke = hearth.rig.debug();
  assert.equal(smoke.reactionKind, "hearth");
  assert.ok(smoke.smokeBoost > 0);
  assert.ok(smoke.puffs > 0);

  const gale = harness();
  gale.rig.update(0.1, 1000);
  gale.rig.react(1000, { kind: "gale", power: 1, durationMs: 500 });
  for (let i = 1; i <= 10; i++) gale.rig.update(0.1, 1000 + i * 100);
  assert.ok(gale.rig.debug().cover > 0);
  assert.equal(gale.rig.debug().reaction, 0);
  assert.equal(gale.rig.debug().reactionKind, "");
});