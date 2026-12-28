// worm#255 (N2) — ARCTIC living rig: lift cycle, dome sweep, beacon pulse,
// bobbing floes + penguins, chimney smoke, weather-reactive snowstorm and
// aurora curtains, plus clean recovery / lifecycle contracts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { createArcticRig } from "../src/rigs/arctic.js";
import {
  CABLE_OFF, GONDOLA_TRAVEL, GONDOLA_DWELL, GONDOLA_CYCLE, GONDOLA_HALF,
  GONDOLA_MIN_S, GONDOLA_MAX_S, DOME_SWEEP_RATE,
  prepareCable, sampleGondola, smootherstep, beaconPulse, approach,
  STORM_TABLES, AURORA_RIBBONS, AURORA_COLS, AURORA_BANDS,
} from "../src/rigs/arctic-motion.js";
import { CABLE, COVE, DOME, FLOES } from "../src/decor/arctic-tables.js";
import { arcticDayNow, setArcticDayPhase } from "../src/arctic-day.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const files = ["arctic.js", "arctic-motion.js", "arctic-props.js", "arctic-life.js"];
const SRC = Object.fromEntries(files.map((f) => [f, readFileSync(join(HERE, "../src/rigs", f), "utf8")]));
const RENDERER_SRC = readFileSync(join(HERE, "../src/renderer.js"), "utf8");
const DECOR_SRC = readFileSync(join(HERE, "../src/decor/arctic.js"), "utf8");

// ---- Stub THREE keeping instance transforms/colors for inspection ---------
class FakeColor {
  constructor(initial) {
    this.r = 1; this.g = 1; this.b = 1; this.hex = 0xffffff;
    if (initial !== undefined) this.set(initial);
  }
  set(v) {
    if (typeof v === "number") this.hex = v;
    else if (typeof v === "string") this.hex = parseInt(v.replace("#", ""), 16);
    else if (v && typeof v === "object" && "hex" in v) this.hex = v.hex;
    else throw new Error("Color.set unsupported: " + String(v));
    this.r = ((this.hex >> 16) & 255) / 255;
    this.g = ((this.hex >> 8) & 255) / 255;
    this.b = (this.hex & 255) / 255;
    return this;
  }
  multiplyScalar(s) { this.r *= s; this.g *= s; this.b *= s; return this; }
}
class FakeMatrix4 {
  constructor() { this.x = 0; this.y = 0; this.z = 0; this.sx = 1; this.sy = 1; this.sz = 1; }
  compose(v, q, s) {
    this.x = v.x; this.y = v.y; this.z = v.z;
    this.sx = s.x; this.sy = s.y; this.sz = s.z;
    return this;
  }
  multiplyMatrices(a, b) {
    this.x = a.x + b.x * a.sx;
    this.y = a.y + b.y * a.sy;
    this.z = a.z + b.z * a.sz;
    this.sx = a.sx * b.sx; this.sy = a.sy * b.sy; this.sz = a.sz * b.sz;
    return this;
  }
}
class FakeMesh {
  constructor(geo, material, max) {
    this.material = material;
    this.max = max;
    this.count = 0;
    this.visible = true;
    this.frustumCulled = true;
    this.renderOrder = 0;
    this.instanceMatrix = { setUsage() {}, needsUpdate: false };
    this.instanceColor = null;
    this.mats = Array.from({ length: max }, () => new FakeMatrix4());
    this.cols = Array.from({ length: max }, () => new FakeColor());
  }
  setMatrixAt(i, m) {
    const t = this.mats[i];
    t.x = m.x; t.y = m.y; t.z = m.z;
    t.sx = m.sx; t.sy = m.sy; t.sz = m.sz;
  }
  setColorAt(i, c) {
    if (!this.instanceColor) this.instanceColor = { needsUpdate: false };
    const t = this.cols[i];
    t.r = c.r; t.g = c.g; t.b = c.b; t.hex = c.hex;
  }
}
const THREE = {
  DynamicDrawUsage: 35048,
  AdditiveBlending: 2,
  Vector3: class {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  },
  Quaternion: class { constructor() { this.x = 0; this.y = 0; this.z = 0; this.w = 1; } setFromEuler() { return this; } },
  Euler: class { constructor() { this.x = 0; this.y = 0; this.z = 0; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } },
  Matrix4: FakeMatrix4,
  Color: FakeColor,
  InstancedMesh: FakeMesh,
  MeshStandardMaterial: class { constructor(o) { Object.assign(this, o); this.color = new FakeColor(o && o.color); } },
  MeshBasicMaterial: class { constructor(o) { Object.assign(this, o); this.color = new FakeColor(o && o.color); } },
  // worm#382 sky-celestial billboards: minimal sprite/group/material stubs.
  SpriteMaterial: class { constructor(o) { Object.assign(this, o); this.color = new FakeColor(o && o.color); } },
  Sprite: class {
    constructor(mat) {
      this.material = mat;
      this.position = new THREE.Vector3();
      this.scale = new THREE.Vector3(1, 1, 1);
      this.visible = true;
    }
  },
  Group: class {
    constructor() { this.children = []; this.name = ""; }
    add(child) { this.children.push(child); return this; }
  },
};

// ---- Harness ---------------------------------------------------------------
function slots(n, extra = {}) {
  return Object.assign(Array.from({ length: n }, () => ({ id: "", x: 0, y: 0, z: 0, ...extra })), { n: 0 });
}
function makeAnchors() {
  const a = {
    gen: 1,
    cableUpper: slots(1), cableLower: slots(1),
    pylons: slots(8, { baseY: 0, h: 0 }),
    dome: slots(1, { pivotY: 0, radius: 0 }),
    floes: slots(24, { r: 0, w: 0, d: 0, yaw: 0 }),
    cabins: slots(16, { w: 0, d: 0, facing: 0, cableY: 0 }),
    chimneys: slots(16, { topY: 0 }),
    beacon: slots(1, { tipY: 0, phase: 0 }),
    wildlife: slots(24, { kind: "" }),
  };
  a.cableUpper[0] = { id: "cable-upper", x: CABLE.upper.x, y: CABLE.upper.y, z: CABLE.upper.z };
  a.cableUpper.n = 1;
  a.cableLower[0] = { id: "cable-lower", x: CABLE.lower.x, y: CABLE.lower.y, z: CABLE.lower.z };
  a.cableLower.n = 1;
  a.dome[0] = {
    id: "observatory-dome", x: DOME.x, y: DOME.baseY, z: DOME.z,
    pivotY: DOME.pivotY, radius: DOME.radius,
  };
  a.dome.n = 1;
  FLOES.forEach(([u, v, w, d, yaw], i) => {
    a.floes[i] = {
      id: `floe-${i}`, x: COVE.x + u * COVE.rx, y: 0.25, z: COVE.z + v * COVE.rz,
      r: Math.max(w, d) / 2, w, d, yaw,
    };
  });
  a.floes.n = FLOES.length;
  const chim = [[-8.6, -1.6, 4.1], [-5.2, 3.1, 4.5], [12.4, 6.2, 5.8]];
  chim.forEach(([x, z, topY], i) => {
    a.chimneys[i] = { id: `chimney-${i}`, x, y: topY - 0.3, z, topY, phase: i * 1.7 };
  });
  a.chimneys.n = chim.length;
  a.beacon[0] = { id: "beacon", x: 20.2, y: 6.7, z: -5.2, tipY: 7.02, phase: 0.7 };
  a.beacon.n = 1;
  return a;
}
function makeRig({ theme = "ARCTIC", weather = "CLEAR", sandbox = false, anchors = makeAnchors(), sandboxAnchors } = {}) {
  const scene = { children: [], add(m) { this.children.push(m); return this; } };
  const game = { env: { theme, weather }, sandbox };
  const rig = createArcticRig(THREE, { box: {}, scene, game, anchors, sandboxAnchors });
  return { rig, game, anchors, scene };
}
function step(rig, n, dt = 0.1, ts0 = 1000) {
  let ts = ts0;
  for (let i = 0; i < n; i++) { ts += dt * 1000; rig.update(dt, ts); }
  return ts;
}
function snap(rig) {
  return rig.meshes.map((m) => ({
    count: m.count,
    visible: m.visible,
    mats: m.mats.slice(0, m.count).map((t) => [t.x, t.y, t.z, t.sx, t.sy, t.sz]),
    cols: m.cols.slice(0, m.count).map((c) => [c.r, c.g, c.b]),
  }));
}

// ---- Lift motion: easing, dwell, opposite cabins, no teleport -------------
test("gondolas ease out to rest at both terminals, dwell, and loop continuously", () => {
  const cable = prepareCable(CABLE.upper, CABLE.lower, CABLE_OFF);
  const out = {};
  sampleGondola(cable, 0, 0, out);
  assert.equal(out.progress, 0);
  assert.equal(out.s, GONDOLA_MIN_S);
  assert.equal(out.dwell, true);
  assert.equal(out.moving, false);
  assert.ok(Math.hypot(out.x - CABLE.upper.x, out.y - CABLE.upper.y, out.z - CABLE.upper.z) > 1.0,
    "rest position stays clear of the upper station roof");
  // Slow start: 5% into the leg has moved < 1% of the run (quintic ease).
  sampleGondola(cable, GONDOLA_DWELL + 0.05 * GONDOLA_TRAVEL, 0, out);
  assert.ok(out.progress > 0 && out.progress < 0.01, `start progress ${out.progress}`);
  // Mid-leg is near the midpoint and moving.
  sampleGondola(cable, GONDOLA_DWELL + 0.5 * GONDOLA_TRAVEL, 0, out);
  assert.ok(Math.abs(out.progress - 0.5) < 1e-6);
  assert.equal(out.moving, true);
  assert.equal(out.dir, 1);
  // Dwell at the village station.
  sampleGondola(cable, GONDOLA_DWELL + GONDOLA_TRAVEL + GONDOLA_DWELL * 0.5, 0, out);
  assert.equal(out.progress, 1);
  assert.equal(out.dwell, true);
  assert.ok(Math.abs(out.s - GONDOLA_MAX_S) < 1e-9);
  assert.ok(Math.hypot(out.x - CABLE.lower.x, out.y - CABLE.lower.y, out.z - CABLE.lower.z) > 1.0,
    "rest position stays clear of the village station");
  // Reverse leg starts smoothly from 1.
  const reverseStart = GONDOLA_DWELL * 2 + GONDOLA_TRAVEL;
  sampleGondola(cable, reverseStart + 0.05 * GONDOLA_TRAVEL, 0, out);
  assert.ok(out.progress < 1 && out.progress > 0.99);
  assert.equal(out.dir, -1);
  // Loop seam: no teleport or velocity kick.
  sampleGondola(cable, GONDOLA_CYCLE - 1e-3, 0, out);
  const endP = out.progress;
  const endX = out.x;
  sampleGondola(cable, GONDOLA_CYCLE + 1e-3, 0, out);
  assert.ok(Math.abs(out.progress - endP) < 1e-4);
  assert.ok(Math.abs(out.x - endX) < 1e-3);
  assert.equal(GONDOLA_CYCLE, 2 * (GONDOLA_TRAVEL + GONDOLA_DWELL));
  assert.ok(smootherstep(0.05) < 0.01);
});

test("two lift cabins are phase-offset, run opposite legs, and stay on separate lanes", () => {
  const cableA = prepareCable(CABLE.upper, CABLE.lower, CABLE_OFF);
  const cableB = prepareCable(CABLE.upper, CABLE.lower, -CABLE_OFF);
  const a = {}, b = {};
  let minDist = Infinity;
  let sawOpposite = false;
  for (let t = 0; t < GONDOLA_CYCLE; t += 0.05) {
    sampleGondola(cableA, t, 0, a);
    sampleGondola(cableB, t, 0.5, b);
    const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    minDist = Math.min(minDist, d);
    if (a.moving && b.moving && a.dir === -b.dir) sawOpposite = true;
  }
  assert.ok(sawOpposite, "cabins travel in opposite directions while both moving");
  assert.ok(minDist > 0.4, `cabins never collide; min separation ${minDist}`);
  // Both dwell simultaneously at opposite terminals.
  const dwellAt = GONDOLA_DWELL + GONDOLA_TRAVEL + GONDOLA_DWELL * 0.5;
  sampleGondola(cableA, dwellAt, 0, a);
  sampleGondola(cableB, dwellAt, 0.5, b);
  assert.equal(a.dwell, true);
  assert.equal(b.dwell, true);
  assert.equal(a.progress, 1);
  assert.equal(b.progress, 0);
});

test("rig ships the animated lift through the same cycle and resets it on gen change", () => {
  const { rig, anchors, game } = makeRig();
  let ts = 1000;
  const cableA = prepareCable(CABLE.upper, CABLE.lower, CABLE_OFF);
  const cableB = prepareCable(CABLE.upper, CABLE.lower, -CABLE_OFF);
  const a = {}, b = {};
  let clock = 0;
  for (let i = 0; i < 190; i++) {
    ts += 100;
    rig.update(0.1, ts);
    clock += 0.1;
    const d = rig.debug();
    sampleGondola(cableA, clock, 0, a);
    sampleGondola(cableB, clock, 0.5, b);
    assert.ok(Math.abs(d.gondolaA.x - a.x) < 1e-6 && Math.abs(d.gondolaA.z - a.z) < 1e-6);
    assert.ok(Math.abs(d.gondolaB.x - b.x) < 1e-6 && Math.abs(d.gondolaB.z - b.z) < 1e-6);
    assert.equal(d.gondolaA.dwell, a.dwell);
    assert.equal(d.gondolaB.dwell, b.dwell);
    assert.ok(d.gondolaA.s >= GONDOLA_MIN_S - 1e-9 && d.gondolaA.s <= GONDOLA_MAX_S + 1e-9);
  }
  const d = rig.debug();
  assert.ok(d.gondolaA.dwell && d.gondolaB.dwell, "at 19s both cabins rest at opposite ends");
  assert.equal(Math.round(d.gondolaA.progress), 1);
  assert.equal(Math.round(d.gondolaB.progress), 0);
  assert.equal(anchors.gen, 1);
  // Anchor rebuild resets the clock and follows the moved cable eye.
  anchors.cableUpper[0].x += 1.5;
  anchors.cableUpper[0].y += 0.25;
  anchors.gen++;
  game.env.weather = "CLEAR";
  rig.update(0.1, 30000);
  const moved = rig.debug();
  assert.ok(Math.abs(moved.clock - 0.1) < 1e-9, "gen bump replays the lift from t=0");
  const movedCable = prepareCable(anchors.cableUpper[0], anchors.cableLower[0], CABLE_OFF);
  sampleGondola(movedCable, 0.1, 0, a);
  assert.ok(Math.abs(moved.gondolaA.x - a.x) < 1e-6);
});

// ---- Observatory dome + beacon pulse --------------------------------------
test("observatory dome sweeps slowly and the radio beacon pulses on a steady cycle", () => {
  const { rig, game } = makeRig();
  let ts = 2000;
  let minP = Infinity, maxP = -Infinity;
  let prevAngle = -1;
  for (let i = 0; i < 80; i++) {
    ts += 50;
    rig.update(0.05, ts);
    const d = rig.debug();
    assert.ok(d.domeAngle > prevAngle, "dome angle increases monotonically");
    assert.ok(Math.abs(d.domeAngle - d.clock * DOME_SWEEP_RATE) < 1e-9);
    prevAngle = d.domeAngle;
    const p = beaconPulse(d.clock, 0.7);
    assert.ok(Math.abs(d.beaconPulse - p) < 1e-9);
    minP = Math.min(minP, d.beaconPulse);
    maxP = Math.max(maxP, d.beaconPulse);
  }
  assert.ok(minP < 0.02, `beacon reaches low phase (${minP})`);
  assert.ok(maxP > 0.98, `beacon reaches bright phase (${maxP})`);
  assert.ok(DOME_SWEEP_RATE > 0.02 && DOME_SWEEP_RATE < 0.25, "dome sweep stays slow (one revolution > 25s)");
  game.env.theme = "GARDEN";
  rig.update(0.05, ts + 50);
  assert.equal(rig.debug().domeAngle, 0, "theme exit clears the dome angle");
});

// ---- Floes + cove penguins -------------------------------------------------
test("fjord floes bob gently and cove penguins ride the floe beneath them", () => {
  const { rig } = makeRig();
  let ts = 3000;
  let minBob = Infinity, maxBob = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let sawFloeLift = false;
  for (let i = 0; i < 160; i++) {
    ts += 100;
    rig.update(0.1, ts);
    const d = rig.debug();
    assert.equal(d.floes, FLOES.length);
    minBob = Math.min(minBob, d.motion.floeBob0);
    maxBob = Math.max(maxBob, d.motion.floeBob0);
    minY = Math.min(minY, d.motion.penguin[1]);
    maxY = Math.max(maxY, d.motion.penguin[1]);
    const hop = d.motion.penguin[1] - 0.25 - d.motion.penguinFloe;
    assert.ok(hop >= -1e-9 && hop <= 0.05, `penguin hop above surface in range (${hop})`);
    if (Math.abs(d.motion.penguinFloe) > 0.005) sawFloeLift = true;
    // Cove penguins stay on the rim / floes, inside the cove ellipse.
    const px = d.motion.penguin[0], pz = d.motion.penguin[2];
    assert.ok(((px - COVE.x) / (COVE.rx * 1.05)) ** 2 + ((pz - COVE.z) / (COVE.rz * 1.05)) ** 2 <= 1.02);
  }
  assert.ok(maxBob - minBob > 0.08, `floe bob range ${minBob}..${maxBob}`);
  assert.ok(maxY - minY > 0.08, `penguin vertical range ${minY}..${maxY}`);
  assert.ok(sawFloeLift, "the cove penguin follows its floe crest");
  assert.ok(!/\bFLOES\b/.test(DECOR_SRC.split("// Fjord cove")[1] || "") ||
    !/push\(ice,\s*x,\s*COVE_Y/.test(DECOR_SRC), "static layer no longer duplicates floes");
});

// ---- Snowstorm accumulation + exact restoration ----------------------------
test("SNOWSTORM builds frost caps, drifts, window glow and spindrift, then CLEAR restores exact output", () => {
  const stormRig = makeRig();
  const clearRig = makeRig();
  let ts = 4000;
  let dStorm = null;
  let stormFrames = [];
  for (let i = 0; i < 180; i++) {
    ts += 100;
    stormRig.game.env.weather = i < 100 ? "SNOWSTORM" : "CLEAR";
    clearRig.game.env.weather = "CLEAR";
    stormRig.rig.update(0.1, ts);
    clearRig.rig.update(0.1, ts);
    if (i === 99) {
      dStorm = stormRig.rig.debug();
      stormFrames = snap(stormRig.rig);
    }
  }
  const dClear = clearRig.rig.debug();
  const dRecovered = stormRig.rig.debug();
  assert.ok(dStorm.storm > 0.999, `storm reached 1 (${dStorm.storm})`);
  assert.equal(dStorm.spindriftInstances, 36);
  assert.ok(dStorm.smokePuffs > 0, "chimney smoke stays part of the living scene");
  assert.equal(dStorm.dropped, 0);
  const capsDrifts = STORM_TABLES.caps.length + STORM_TABLES.drifts.length;
  const weatherGlow = STORM_TABLES.windows.length + 36;
  assert.ok(STORM_TABLES.caps.length > 0 && STORM_TABLES.drifts.length > 0);
  assert.ok(STORM_TABLES.windows.length > 0);
  assert.ok(stormFrames[0].count > 0);
  // Clear vs storm at the same clock: the only delta is the weather layer.
  // Compare at frame 100's clock? We captured frame 100 for storm but need
  // clear at the same frame; reconstruct from a twin run below instead.
  const twin = makeRig();
  const storm = makeRig();
  let ts2 = 9000;
  for (let i = 0; i < 100; i++) {
    ts2 += 100;
    storm.game.env.weather = "SNOWSTORM";
    twin.game.env.weather = "CLEAR";
    storm.rig.update(0.1, ts2);
    twin.rig.update(0.1, ts2);
  }
  const s100 = storm.rig.debug(), c100 = twin.rig.debug();
  assert.equal(s100.stdInstances - c100.stdInstances, capsDrifts);
  assert.equal(s100.glowInstances - c100.glowInstances, weatherGlow);
  assert.equal(snap(storm.rig)[0].mats.length, s100.stdInstances);
  // After the storm clears, output is bit-identical to a never-stormed rig.
  assert.equal(dRecovered.storm, 0);
  assert.equal(dRecovered.spindriftInstances, 0);
  assert.equal(dRecovered.auroraInstances, 0);
  assert.equal(dRecovered.dropped, 0);
  assert.deepEqual(snap(stormRig.rig), snap(clearRig.rig), "clean storm recovery restores exact instances");
  assert.ok(dClear.stdInstances > 0);
  // Ramp rates are gradual.
  assert.equal(approach(0, 1, 0.1, 5.0, 3.2), 0.1 / 5.0);
  assert.equal(approach(1, 0, 0.1, 5.0, 3.2), 1 - 0.1 / 3.2);
});

// ---- Aurora curtains -------------------------------------------------------
test("AURORA fades in undulating mint/violet curtains on a dedicated additive pool only", () => {
  const { rig, game } = makeRig();
  let ts = 12000;
  // METEORS is polar night but never draws aurora.
  game.env.weather = "METEORS";
  for (let i = 0; i < 40; i++) { ts += 100; rig.update(0.1, ts); }
  let d = rig.debug();
  assert.equal(d.aurora, 0);
  assert.equal(d.auroraInstances, 0);
  assert.equal(d.day.night, 1, "METEORS still forces polar night");
  assert.equal(rig.meshes[2].visible, false);

  game.env.weather = "AURORA";
  for (let i = 0; i < 30; i++) { ts += 100; rig.update(0.1, ts); }
  d = rig.debug();
  const expected = AURORA_RIBBONS.length * AURORA_COLS * AURORA_BANDS;
  assert.equal(d.aurora, 1);
  assert.equal(d.auroraInstances, expected);
  assert.equal(d.auroraInstances, 288);
  assert.equal(rig.meshes[2].visible, true);
  assert.ok(Math.abs(rig.mats[2].opacity - 0.55) < 1e-9);
  assert.equal(d.day.day, 0);
  assert.equal(d.day.night, 1);
  assert.equal(d.storm, 0);
  assert.equal(d.spindriftInstances, 0);
  assert.equal(d.dropped, 0);
  assert.ok(AURORA_RIBBONS.every((r) => /^#[0-9a-f]{6}$/i.test(r.color)));
  const before = rig.meshes[2].mats.slice(0, 8).map((t) => [t.x, t.y, t.z]);
  ts += 500;
  rig.update(0.5, ts);
  const after = rig.meshes[2].mats.slice(0, 8).map((t) => [t.x, t.y, t.z]);
  assert.notDeepEqual(before, after, "aurora curtains undulate over time");

  game.env.weather = "CLEAR";
  for (let i = 0; i < 60; i++) { ts += 100; rig.update(0.1, ts); }
  d = rig.debug();
  assert.equal(d.aurora, 0);
  assert.equal(d.auroraInstances, 0);
  assert.equal(rig.meshes[2].visible, false);
  assert.equal(rig.mats[2].opacity, 0);
  assert.equal(d.dropped, 0);
  const dayNow = arcticDayNow(ts);
  assert.ok(Math.abs(d.day.night - dayNow.night) < 1e-9, "CLEAR returns to the day/night cycle");
});

// ---- Self-gating / theme bleed ---------------------------------------------
test("rig is inert outside ARCTIC arena and leaves zero instances in every other theme", () => {
  const { rig, game, scene } = makeRig();
  assert.equal(scene.children.length, 4, "three instanced pools (matte, glow, aurora) + sky-celestial group (worm#382)");
  assert.deepEqual(rig.debug().pools, { std: 3200, glow: 640, aurora: 288 });
  for (const theme of ["CYBER", "GARDEN", "VOLCANO", "CHRISTMAS", "DESERT"]) {
    game.env.theme = theme;
    game.env.weather = "SNOWSTORM";
    rig.update(0.1, 1000);
    const d = rig.debug();
    assert.equal(d.active, false, `${theme} inactive`);
    assert.equal(d.stdInstances, 0);
    assert.equal(d.glowInstances, 0);
    assert.equal(d.auroraInstances, 0);
    for (const m of rig.meshes) assert.equal(m.visible, false);
    assert.equal(rig.mats[2].opacity, 0);
    assert.equal(d.clock, 0);
  }
  game.env.theme = "ARCTIC";
  game.env.weather = "AURORA";
  rig.update(0.1, 1000);
  assert.equal(rig.debug().active, true);
  assert.ok(rig.debug().stdInstances > 0);
  assert.equal(rig.meshes[0].visible, true);
  game.sandbox = true;
  rig.update(0.1, 1100);
  assert.equal(rig.debug().active, false);
  assert.equal(rig.debug().stdInstances, 0);
});

test("sandbox mode consumes live streamed anchors and never borrows arena fallbacks", () => {
  const sa = makeAnchors();
  sa.cableLower[0] = { id: "lift-station", kind: "station", x: -30, y: 2.4, z: 20 };
  sa.cableLower.n = 1;
  sa.cableUpper[0] = { id: "observatory-dome", kind: "dome", x: 10, y: 6.4, z: 20 };
  sa.cableUpper.n = 1;
  sa.dome[0] = { id: "observatory-dome", x: 10, y: 0, z: 20, pivotY: 5.2, radius: 1.1 };
  sa.dome.n = 1;
  sa.chimneys[0] = { x: -27, z: 18, topY: 3.4, phase: 1 };
  sa.chimneys.n = 1;
  sa.beacon[0] = { id: "radio-mast", x: -12, z: -8, y: 0, tipY: 6.5, phase: 2 };
  sa.beacon.n = 1;
  const { rig, game } = makeRig({ sandbox: true, sandboxAnchors: sa });
  step(rig, 20);
  const d = rig.debug();
  assert.equal(d.active, true);
  assert.ok(d.stdInstances > 0, "streamed outpost renders");
  assert.ok(d.glowInstances > 0);
  assert.equal(d.gondolaA.x, 0, "sandbox omits the streamed aerial lift");
  // Evict every streamed pool: still active, but zero instances — aria
  // fallbacks (dome/beacon/cable at origin) must not leak into Sandbox.
  for (const k of ["cableUpper", "cableLower", "dome", "chimneys", "beacon", "floes"]) sa[k].n = 0;
  sa.gen += 1;
  step(rig, 1);
  const e = rig.debug();
  assert.equal(e.active, true);
  assert.equal(e.stdInstances, 0);
  assert.equal(e.glowInstances, 0);
  game.env.theme = "CYBER";
  rig.update(0.1, 5000);
  assert.equal(rig.debug().active, false);
});

test("sandbox mode excludes the streamed aerial lift even with cable anchors", () => {
  const sa = makeAnchors();
  for (const k of ["pylons", "dome", "floes", "cabins", "chimneys", "beacon", "wildlife"]) sa[k].n = 0;
  sa.cableLower[0] = { id: "lift-station", kind: "station", x: -30, y: 2.4, z: 20 };
  sa.cableLower.n = 1;
  sa.cableUpper[0] = { id: "observatory-dome", kind: "dome", x: 10, y: 6.4, z: 20 };
  sa.cableUpper.n = 1;
  const { rig } = makeRig({ sandbox: true, sandboxAnchors: sa });
  step(rig, 20);
  const d = rig.debug();
  assert.equal(d.stdInstances, 0, "no cable spans or cabin bodies");
  assert.equal(d.glowInstances, 0, "no cabin windows or beacons");
  assert.equal(d.gondolaA.x, 0);
  assert.equal(d.gondolaB.x, 0);
});

// ---- Theme exit / re-entry / pause / visibility resume ---------------------
test("theme exit and re-entry reset state cleanly; pause and visibility resume never jump", () => {
  const { rig, game } = makeRig();
  game.env.weather = "SNOWSTORM";
  let ts = step(rig, 120, 0.1, 20000);
  let d = rig.debug();
  assert.ok(d.clock > 10);
  assert.ok(d.storm > 0.99);
  assert.ok(d.towerStage > 5);
  // Pause: zero dt advances nothing.
  const paused = d;
  for (let i = 0; i < 10; i++) rig.update(0, ts);
  d = rig.debug();
  assert.equal(d.clock, paused.clock);
  assert.equal(d.domeAngle, paused.domeAngle);
  assert.equal(d.gondolaA.x, paused.gondolaA.x);
  assert.equal(d.towerStage, paused.towerStage);
  // Visibility resume with a huge dt is clamped to 0.1s (no teleport).
  rig.update(30, ts + 30000);
  d = rig.debug();
  assert.ok(Math.abs(d.clock - (paused.clock + 0.1)) < 1e-9, `dt clamp (${d.clock})`);
  const cableA = prepareCable(CABLE.upper, CABLE.lower, CABLE_OFF);
  const expected = {};
  sampleGondola(cableA, paused.clock + 0.1, 0, expected);
  assert.ok(Math.abs(d.gondolaA.x - expected.x) < 1e-6);

  // Exit to another theme: everything hidden and cleared.
  game.env.theme = "CYBER";
  rig.update(0.1, ts + 30100);
  d = rig.debug();
  assert.equal(d.active, false);
  assert.equal(d.clock, 0);
  assert.equal(d.storm, 0);
  assert.equal(d.aurora, 0);
  assert.equal(d.stdInstances + d.glowInstances + d.auroraInstances, 0);
  for (const m of rig.meshes) { assert.equal(m.visible, false); assert.equal(m.count, 0); }
  assert.equal(rig.mats[2].opacity, 0);
  // Re-enter ARCTIC on CLEAR: fresh clock, no residual storm/aurora.
  game.env.theme = "ARCTIC";
  game.env.weather = "CLEAR";
  rig.update(0.1, ts + 30200);
  d = rig.debug();
  assert.equal(d.active, true);
  assert.ok(Math.abs(d.clock - 0.1) < 1e-9);
  assert.equal(d.storm, 0);
  assert.equal(d.aurora, 0);
  assert.equal(d.spindriftInstances, 0);
  assert.equal(d.auroraInstances, 0);
  assert.ok(Math.abs(d.domeAngle - 0.1 * DOME_SWEEP_RATE) < 1e-9);
  assert.ok(d.stdInstances > 0 && d.glowInstances > 0);
  assert.equal(d.dropped, 0);
});

test("missing/stale anchors fall back safely with no stale instances", () => {
  const { rig, anchors } = makeRig();
  step(rig, 30, 0.1, 25000);
  for (const k of ["cableUpper", "cableLower", "dome", "floes", "chimneys", "beacon"]) anchors[k].n = 0;
  anchors.gen++;
  rig.update(0.1, 26000);
  const d = rig.debug();
  assert.equal(d.clock, 0.1);
  assert.equal(d.floes, 0);
  assert.equal(d.smokePuffs, 0);
  assert.ok(d.stdInstances > 0, "outpost still draws from its static templates");
  assert.equal(d.dropped, 0);
});

// ---- Pool hygiene / source contracts --------------------------------------
test("pools never overflow in any weather and instance data stays finite", () => {
  const { rig, game } = makeRig();
  let ts = 30000;
  for (const weather of ["CLEAR", "SNOW", "SNOWSTORM", "FOG", "AURORA", "METEORS", "SNOWSTORM"]) {
    game.env.weather = weather;
    for (let i = 0; i < 80; i++) {
      ts += 100;
      rig.update(0.1, ts);
      const d = rig.debug();
      assert.equal(d.dropped, 0, `no dropped instances under ${weather}`);
      assert.ok(d.stdInstances <= d.pools.std && d.glowInstances <= d.pools.glow && d.auroraInstances <= d.pools.aurora);
    }
  }
  for (const m of rig.meshes) {
    for (let i = 0; i < m.count; i++) {
      const t = m.mats[i];
      assert.ok(Number.isFinite(t.x + t.y + t.z + t.sx + t.sy + t.sz));
    }
  }
});

test("arctic rig modules are deterministic, DOM-free, and update() allocates no objects", () => {
  for (const [name, src] of Object.entries(SRC)) {
    assert.ok(!/\bDate\.now\b|\bperformance\.now\b/.test(src), `${name} deterministic`);
    assert.ok(!/\bMath\.random\b/.test(src), `${name} avoids nondeterministic randomness`);
    assert.ok(!/\b(document|window|localStorage)\s*[.[]/.test(src) &&
      !/\b(setTimeout|setInterval|requestAnimationFrame)\s*\(/.test(src), `${name} stays DOM/timer free`);
  }
  const start = SRC["arctic.js"].indexOf("  function update(dt, ts) {");
  const end = SRC["arctic.js"].indexOf("  function debug() {");
  assert.ok(start > 0 && end > start);
  const updateBody = SRC["arctic.js"].slice(start, end);
  assert.ok(!/\bnew\s|\bObject\.|\bArray\.|\.map\(|\.filter\(|\.slice\(/.test(updateBody),
    "update body creates no objects/arrays (scratch objects + pools only)");
  assert.match(RENDERER_SRC, /arcticRig\.update\(dt,\s*ts\)/);
  assert.match(RENDERER_SRC, /resetArcticDay\([^)]+\)/);
  assert.match(RENDERER_SRC, /resetArcticAnchors\(arenaArcticAnchors\)/);
  assert.ok(!/Math\.random/.test(RENDERER_SRC.slice(RENDERER_SRC.indexOf("createArcticRig"), RENDERER_SRC.indexOf("createArcticRig") + 200)));
});

// ---- worm#382 sky-backdrop celestials ---------------------------------------
test("sun/moon ride a distant sky-backdrop arc instead of voxel blocks in the scene", () => {
  const { rig } = makeRig();
  assert.ok(rig.celestials, "rig builds the shared sky-celestial layer");
  assert.equal(rig.celestials.sun.visible, false, "celestials start hidden");
  try {
    // Noon: sun rides high on the far arc, moon hidden.
    setArcticDayPhase(0.25);
    rig.update(0.1, 2000);
    const sun = rig.celestials.sun;
    const moon = rig.celestials.moon;
    assert.ok(sun.visible, "noon sun is up");
    assert.ok(sun.position.y > 24, `noon sun rides high: y=${sun.position.y}`);
    const dist = Math.hypot(sun.position.x, sun.position.y, sun.position.z);
    assert.ok(dist > 100, `sun sits on the far backdrop, not in the scene (dist ${dist.toFixed(1)})`);
    assert.equal(sun.material.color.hex, 0xfff3c4, "sun carries the day-cycle sunGlow tint");
    assert.equal(sun.scale.x, 15);
    assert.equal(moon.visible, false, "noon hides the moon");
    const dNoon = rig.debug().celestial;
    assert.ok(dNoon && dNoon.sun.visible && !dNoon.moon.visible, "debug surface mirrors the billboards");
    assert.ok(Math.abs(dNoon.sun.y - sun.position.y) < 1e-9 && Math.abs(dNoon.sun.alpha - 1) < 1e-9);

    // Post-sunset: sun below the horizon band, moon rises opposite.
    setArcticDayPhase(0.6);
    rig.update(0.1, 2100);
    assert.equal(sun.visible, false, "sun hides below the horizon band");
    assert.ok(moon.visible, "moon rises opposite the sun");
    assert.ok(moon.position.y > 12, `moon rides high: y=${moon.position.y}`);
    assert.equal(moon.material.color.hex, 0xdbeafe, "moon carries the moonGlow tint");

    // Sunrise band: the disc fades in softly instead of popping.
    setArcticDayPhase(0.005);
    rig.update(0.1, 2200);
    assert.ok(sun.visible, "rising sun shows");
    assert.ok(sun.material.opacity > 0 && sun.material.opacity < 1,
      `horizon fade-in alpha (${sun.material.opacity})`);
  } finally {
    setArcticDayPhase(null);
  }
});

test("polar night, sandbox and theme exit hide the celestial billboards", () => {
  const { rig, game } = makeRig();
  for (const weather of ["AURORA", "METEORS"]) {
    game.env.weather = weather;
    rig.update(0.1, 3000);
    assert.equal(rig.celestials.sun.visible, false, `${weather} polar night hides the sun`);
    assert.equal(rig.celestials.moon.visible, false, `${weather} polar night hides the moon`);
  }
  game.env.weather = "CLEAR";
  setArcticDayPhase(0.25);
  try {
    rig.update(0.1, 3100);
    assert.ok(rig.celestials.sun.visible, "CLEAR returns to the day cycle");
    // Theme exit hides them with everything else.
    game.env.theme = "CYBER";
    rig.update(0.1, 3200);
    assert.equal(rig.debug().active, false);
    assert.equal(rig.celestials.sun.visible, false, "theme exit hides the sun");
    assert.equal(rig.celestials.moon.visible, false, "theme exit hides the moon");
  } finally {
    setArcticDayPhase(null);
    game.env.theme = "ARCTIC";
  }
  // Sandbox keeps parity with the old rig: no sky celestials at all.
  const sa = makeAnchors();
  const sb = makeRig({ sandbox: true, sandboxAnchors: sa });
  step(sb.rig, 5, 0.1, 4000);
  assert.equal(sb.rig.celestials.sun.visible, false, "sandbox hides the sun");
  assert.equal(sb.rig.celestials.moon.visible, false, "sandbox hides the moon");
});

test("the voxel sun/moon crosses are gone from the rig source and glow pool", () => {
  const src = SRC["arctic.js"];
  assert.ok(!src.includes("drawRaw(true, sx"), "no voxel sun cross in the glow pool");
  assert.ok(!src.includes("drawRaw(true, mx"), "no voxel moon cross in the glow pool");
  assert.ok(src.includes("celestials.setSun(") && src.includes("celestials.setMoon("),
    "celestials are placed through the shared sky-backdrop layer");
  const { rig } = makeRig();
  setArcticDayPhase(0.25); // noon — the old code hung its 4.8/2.7 cubes at z=-60 here
  try {
    rig.update(0.1, 5000);
  } finally {
    setArcticDayPhase(null);
  }
  const glow = rig.meshes[1];
  for (let i = 0; i < glow.count; i++) {
    const m = glow.mats[i];
    assert.ok(!(m.z <= -59 && m.sz >= 2),
      `no far big-block glow instance left (z=${m.z}, sz=${m.sz})`);
  }
});

test("reactive profiles drive aurora, spindrift and expiry", () => {
  const { rig, game } = makeRig();
  game.env.weather = "CLEAR";
  rig.update(0.1, 1000);
  const rest = rig.debug();
  rig.react(1000, { kind: "aurora", power: 0.8, durationMs: 500 });
  rig.update(0.1, 1100);
  const lit = rig.debug();
  assert.equal(lit.reactionKind, "aurora");
  assert.ok(lit.aurora > rest.aurora);
  rig.react(1100, { kind: "spindrift", power: 1, durationMs: 500 });
  rig.update(0.1, 1200);
  const drift = rig.debug();
  assert.equal(drift.reactionKind, "spindrift");
  assert.ok(drift.storm > lit.storm);
  rig.update(0.1, 2000);
  assert.equal(rig.debug().reaction, 0);
  assert.equal(rig.debug().reactionKind, "");
});
