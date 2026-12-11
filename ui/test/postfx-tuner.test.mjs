// Post-processing + tuner contracts (worm#60). Pure-module tests: no DOM,
// no real WebGL — three.js is stubbed at the class level exactly like the
// rig tests stub THREE, and the renderer is a recording fake.
//
// Coverage:
//   • postfx profiles — SNOWSTORM crisp/overcast, EERIE crushed horror,
//     CLEAR neutral, mood lerp, hexLerp purity.
//   • bypass logic — software GL / WebGL2-less / ?postfx=0 all fall back to
//     direct renderer.render; ?postfx=1 force-overrides.
//   • pass graph — one render() issues exactly scene→bright→blurH→blurV→
//     q1→q2→screen with the right target kinds.
//   • tuner param flow — setParam overrides converge into live uniforms;
//     resetParams restores profile baselines; jolt decays.
//   • buildPreset — valid JSON, finite numbers, hex colors.
//   • weather rig — per-weather layer budgets, emitters, validate(), and
//     allocation-free steady state (stable counts across frames).
import test from "node:test";
import assert from "node:assert/strict";
import { resolvePostProfile, hexLerp, isSoftwareGL, POSTFX_PROFILES } from "../src/postfx.js";
import { createPostFx } from "../src/postfx.js";
import { buildPreset } from "../src/tuner.js";
import { createWeatherFx } from "../src/rigs/weatherfx.js";

// ---------------------------------------------------------------------------
// THREE stubs (class-shape only — same pattern as the rig unit tests).
// ---------------------------------------------------------------------------

class FakeColor {
  constructor(c) { this.r = 1; this.g = 1; this.b = 1; if (c !== undefined) this.set(c); }
  set(c) {
    if (typeof c === "number") {
      this.r = ((c >> 16) & 255) / 255; this.g = ((c >> 8) & 255) / 255; this.b = (c & 255) / 255;
    } else if (typeof c === "string") {
      const h = c.replace("#", "");
      this.r = parseInt(h.slice(0, 2), 16) / 255;
      this.g = parseInt(h.slice(2, 4), 16) / 255;
      this.b = parseInt(h.slice(4, 6), 16) / 255;
    }
    return this;
  }
  setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; return this; }
  copy(c) { this.r = c.r; this.g = c.g; this.b = c.b; return this; }
  lerp(c, k) { this.r += (c.r - this.r) * k; this.g += (c.g - this.g) * k; this.b += (c.b - this.b) * k; return this; }
  lerpColors(a, b, k) { this.r = a.r + (b.r - a.r) * k; this.g = a.g + (b.g - a.g) * k; this.b = a.b + (b.b - a.b) * k; return this; }
  multiplyScalar(s) { this.r *= s; this.g *= s; this.b *= s; return this; }
  getHexString() {
    const q = (v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0");
    return q(this.r) + q(this.g) + q(this.b);
  }
}

class FakeMeshBasicMaterial {
  constructor(o = {}) {
    this.color = new FakeColor(o.color);
    this.opacity = o.opacity !== undefined ? o.opacity : 1;
    this.transparent = !!o.transparent;
    this.blending = o.blending;
    this.toneMapped = o.toneMapped !== undefined ? o.toneMapped : true;
    this.depthWrite = o.depthWrite !== undefined ? o.depthWrite : true;
    this.fog = true;
  }
  dispose() { this.disposed = true; }
}

class FakeInstancedMesh {
  constructor(geo, mat, max) {
    this.geometry = geo; this.material = mat;
    this.maxCount = max; this.count = max;
    this.instanceMatrix = { setUsage() {}, needsUpdate: false };
    this.instanceColor = null;
    this.frustumCulled = true; this.renderOrder = 0;
  }
  setMatrixAt() {}
  setColorAt() { if (!this.instanceColor) this.instanceColor = { needsUpdate: false }; }
}

const THREE_STUB = {
  Color: FakeColor,
  MeshBasicMaterial: FakeMeshBasicMaterial,
  MeshStandardMaterial: FakeMeshBasicMaterial,
  InstancedMesh: FakeInstancedMesh,
  Scene: class { constructor() { this.children = []; } add() {} },
  OrthographicCamera: class {},
  PlaneGeometry: class { dispose() { this.disposed = true; } },
  ShaderMaterial: class { constructor(o = {}) { Object.assign(this, o); } dispose() { this.disposed = true; } },
  Mesh: class { constructor(g, m) { this.geometry = g; this.material = m; } },
  WebGLRenderTarget: class {
    constructor(w, h, opts = {}) {
      this.width = w; this.height = h; this.opts = opts;
      this.texture = { generateMipmaps: true, type: opts.type, minFilter: opts.minFilter, magFilter: opts.magFilter };
    }
    setSize(w, h) { this.width = w; this.height = h; }
    dispose() { this.disposed = true; }
  },
  Vector2: class { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } },
  Vector3: class { constructor(x = 1, y = 1, z = 1) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } },
  LinearFilter: 1006,
  HalfFloatType: 1016,
  UnsignedByteType: 1009,
  AdditiveBlending: 2,
  NormalBlending: 1,
};

/** Recording renderer fake: tracks setRenderTarget order + capability probe. */
function fakeRenderer(swRenderer) {
  const targetLog = [];
  let current = undefined;
  const UNMASKED_RENDERER = 37446;   // WEBGL_debug_renderer_info.UNMASKED_RENDERER_WEBGL
  return {
    targetLog,
    getContext() {
      return {
        MAX_SAMPLES: 36167,
        getExtension: (n) => (n === "WEBGL_debug_renderer_info" ? { UNMASKED_RENDERER_WEBGL: UNMASKED_RENDERER } : null),
        getParameter: (p) => (p === UNMASKED_RENDERER ? swRenderer : p === 36167 ? 4 : 0),
      };
    },
    extensions: { has: () => false },
    setRenderTarget(rt) { current = rt; },
    render() { targetLog.push(current === undefined ? null : current); },
  };
}

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

test("SNOWSTORM grades crisp overcast-white, never muddy", () => {
  const p = resolvePostProfile("SNOWSTORM");
  assert.ok(p.brightness > 0, "snowstorm lifts brightness");
  assert.ok(p.contrast >= 1, "snowstorm keeps/raises contrast");
  assert.ok(p.saturation <= 1.1, "snowstorm is desaturated-cool, not vivid");
  const tint = p.tint.replace("#", "");
  const r = parseInt(tint.slice(0, 2), 16), g = parseInt(tint.slice(2, 4), 16), b = parseInt(tint.slice(4, 6), 16);
  assert.ok(b >= r && g >= r, "snowstorm tint is cool white (blue/green ≥ red)");
});

test("EERIE grades crushed sickly horror with all FX hooks active", () => {
  const p = resolvePostProfile("EERIE");
  assert.ok(p.saturation < 0.6, "eerie desaturates hard");
  assert.ok(p.brightness < 0, "eerie crushes brightness");
  assert.ok(p.grain > 0.04 && p.scanline > 0 && p.vignette > 0.2 && p.chromaticAberration > 0,
    "eerie arms grain + scanlines + vignette + aberration");
  const tint = p.tint.replace("#", "");
  const r = parseInt(tint.slice(0, 2), 16), g = parseInt(tint.slice(2, 4), 16), b = parseInt(tint.slice(4, 6), 16);
  assert.ok(g >= r && g >= b, "eerie tint is sickly green");
});

test("CLEAR + unknown weather resolve to the neutral baseline", () => {
  const d = POSTFX_PROFILES.DEFAULT;
  assert.equal(resolvePostProfile("CLEAR").brightness, d.brightness);
  assert.equal(resolvePostProfile("CLEAR").grain, 0);
  assert.equal(resolvePostProfile("NOT_A_WEATHER").tint, d.tint);
  assert.equal(d.chromaticAberration, 0, "horror FX default to zero");
});

test("mood blends toward the mood profile by k, exact at endpoints", () => {
  const clear = resolvePostProfile("CLEAR", null, 0);
  const inferno = resolvePostProfile("CLEAR", "INFERNO", 1);
  assert.notEqual(clear.tint, inferno.tint, "INFERNO mood shifts the grade");
  const mid = resolvePostProfile("CLEAR", "INFERNO", 0.5);
  const h = (x) => { const s = x.replace("#", ""); return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)]; };
  const [r0, g0, b0] = h(clear.tint), [r1, g1, b1] = h(inferno.tint), [rm, gm, bm] = h(mid.tint);
  assert.ok(Math.abs(rm - (r0 + r1) / 2) <= 1 && Math.abs(gm - (g0 + g1) / 2) <= 1 && Math.abs(bm - (b0 + b1) / 2) <= 1,
    "mid blend is the component-wise midpoint");
});

test("hexLerp is pure and exact at endpoints", () => {
  assert.equal(hexLerp("#000000", "#ffffff", 0), "#000000");
  assert.equal(hexLerp("#000000", "#ffffff", 1), "#ffffff");
  assert.equal(hexLerp("#000000", "#ffffff", 0.5), "#808080");
});

test("isSoftwareGL detects SwiftShader/llvmpipe/classic drivers only", () => {
  assert.equal(isSoftwareGL("SwiftShader"), true);
  assert.equal(isSoftwareGL("Google SwiftShader"), true);
  assert.equal(isSoftwareGL("llvmpipe (LLVM 15)"), true);
  assert.equal(isSoftwareGL("Microsoft Basic Render Driver"), true);
  assert.equal(isSoftwareGL("ANGLE (Apple, Apple M1 Pro, OpenGL 4.1)"), false);
  assert.equal(isSoftwareGL("ANGLE (NVIDIA, NVIDIA GeForce RTX 3080)"), false);
  assert.equal(isSoftwareGL(""), false);
});

// ---------------------------------------------------------------------------
// Bypass + pass graph + tuner param flow
// ---------------------------------------------------------------------------

test("software GL bypasses the pipeline (headless CI stays direct-render)", () => {
  const fx = createPostFx(THREE_STUB, fakeRenderer("SwiftShader"), { search: "" });
  assert.equal(fx.debug().enabled, false);
  assert.equal(fx.debug().bypassed, true);
  assert.match(fx.debug().reason, /software/i);
  const r = fakeRenderer("SwiftShader");
  const fx2 = createPostFx(THREE_STUB, r, { search: "" });
  fx2.render({}, {}, 1 / 60);
  assert.equal(r.targetLog.length, 1, "bypassed render issues exactly one direct draw");
  assert.equal(r.targetLog[0], null, "bypassed render draws straight to screen");
  fx.dispose(); fx2.dispose();
});

test("missing WebGL2 bypasses; ?postfx=0 disables; ?postfx=1 force-enables", () => {
  // Node has no WebGL2RenderingContext → the WebGL2 capability gate trips.
  const a = createPostFx(THREE_STUB, fakeRenderer("ANGLE (NVIDIA, GeForce)"), { search: "" });
  assert.equal(a.debug().enabled, false);
  assert.match(a.debug().reason, /webgl2/i);
  const b = createPostFx(THREE_STUB, fakeRenderer("ANGLE (NVIDIA, GeForce)"), { search: "?postfx=0" });
  assert.equal(b.debug().enabled, false);
  assert.match(b.debug().reason, /disabled/i);
  const c = createPostFx(THREE_STUB, fakeRenderer("SwiftShader"), { search: "?postfx=1" });
  assert.equal(c.debug().enabled, true, "force flag overrides software detection");
  a.dispose(); b.dispose(); c.dispose();
});

test("enabled pipeline: scene→bright→blurH→blurV→q1→q2→screen, MSAA scene target", () => {
  const r = fakeRenderer("ANGLE (NVIDIA, GeForce)");
  const fx = createPostFx(THREE_STUB, r, { search: "?postfx=1" });
  fx.setSize(1280, 720);
  r.targetLog.length = 0;
  fx.render({}, {}, 1 / 60);
  // 1 scene draw + bright + 2 blur passes + 2 quarter-res merges + final composite = 7.
  assert.equal(r.targetLog.length, 7);
  const [tScene, tBright, tH, tV, tQ1, tQ2, tScreen] = r.targetLog;
  assert.notEqual(tScene, null);
  assert.equal(tScene.opts.samples, 4, "scene target is 4×MSAA (razor voxel edges)");
  assert.ok(tScene.opts.depthBuffer, "scene target keeps depth");
  assert.notEqual(tBright, tScene);
  assert.notEqual(tH, tBright);
  assert.equal(tScreen, null, "final composite goes to the screen");
  assert.ok(tQ1.width <= tBright.width && tQ1.height <= tBright.height, "blur chain is quarter-res");
  fx.dispose();
});

test("setParam overrides converge into live uniforms; resetParams restores", () => {
  const r = fakeRenderer("ANGLE (NVIDIA, GeForce)");
  const fx = createPostFx(THREE_STUB, r, { search: "?postfx=1" });
  fx.setSize(800, 600);
  // params start pre-seeded with the CLEAR baseline (initial weatherId).
  const base = fx.params().bloomStrength;
  assert.ok(Math.abs(base - POSTFX_PROFILES.CLEAR.bloomStrength) < 0.001, "baseline is the CLEAR profile");
  fx.setParam("bloomStrength", 2.0);
  fx.setParam("grain", 0.15);
  for (let i = 0; i < 240; i++) fx.render({}, {}, 1 / 60);   // ease-out at 4/s
  assert.ok(Math.abs(fx.params().bloomStrength - 2.0) < 0.01, "override converges");
  assert.ok(Math.abs(fx.params().grain - 0.15) < 0.002, "horror override converges");
  fx.resetParams();
  for (let i = 0; i < 240; i++) fx.render({}, {}, 1 / 60);
  assert.ok(Math.abs(fx.params().bloomStrength - base) < 0.01, "reset returns to profile baseline");
  fx.dispose();
});

test("sync() re-targets the grade per weather; jolt decays to zero", () => {
  const r = fakeRenderer("ANGLE (NVIDIA, GeForce)");
  const fx = createPostFx(THREE_STUB, r, { search: "?postfx=1" });
  fx.setSize(800, 600);
  fx.sync("EERIE", null, 0);
  assert.equal(fx.debug().weather, "EERIE");
  fx.sync("SNOWSTORM", null, 0);
  assert.equal(fx.debug().weather, "SNOWSTORM");
  fx.jolt(1);
  assert.ok(fx.debug().jolt > 0.9);
  for (let i = 0; i < 300; i++) fx.render({}, {}, 1 / 60);
  assert.ok(fx.debug().jolt < 0.01, "jolt decays");
  fx.dispose();
});

// ---------------------------------------------------------------------------
// buildPreset (tuner "Copy Preset JSON")
// ---------------------------------------------------------------------------

test("buildPreset emits valid JSON with finite values and hex colors", () => {
  const t = resolvePostProfile("SNOWSTORM");
  const snapshot = {
    fogColor: "#0e1526", fogDensity: 0.0042, decorFog: true,
    ambColor: "#5b6b8f", ambI: 0.82, sunColor: "#9fb4d8", sunI: 1.15,
    fillColor: "#6d7fb0", fillI: 0.42,
    particleMul: 1.5, windSpeed: 2.6, snowCover: 1,
    fx: {
      bloomStrength: t.bloomStrength, bloomThreshold: t.bloomThreshold, bloomRadius: t.bloomRadius,
      brightness: t.brightness, contrast: t.contrast, saturation: t.saturation, tint: t.tint,
      grain: t.grain, scanline: t.scanline, vignette: t.vignette, chromaticAberration: t.chromaticAberration,
    },
    weather: "SNOWSTORM", theme: "CYBER",
  };
  const json = buildPreset(snapshot);
  const parsed = JSON.parse(json);   // throws on invalid JSON
  assert.equal(parsed.context.weather, "SNOWSTORM");
  assert.match(parsed.fog.color, /^#[0-9a-f]{6}$/);
  assert.match(parsed.grade.tint, /^#[0-9a-f]{6}$/);
  assert.equal(parsed.bloom.strength, t.bloomStrength);
  assert.equal(parsed.particles.countMultiplier, 1.5);
  for (const section of [parsed.fog, parsed.lights.ambient, parsed.lights.sun, parsed.lights.fill,
    parsed.bloom, parsed.grade, parsed.horrorFX, parsed.particles]) {
    for (const [k, v] of Object.entries(section)) {
      if (typeof v === "number") assert.ok(Number.isFinite(v), `${k} is finite`);
    }
  }
});

// ---------------------------------------------------------------------------
// Weather rig: multi-layer voxel particles (allocation-free, pooled)
// ---------------------------------------------------------------------------

function makeRigCtx(weather) {
  const dummy = {
    position: { set() {} }, rotation: { set() {} }, scale: { set() {} },
    updateMatrix() {}, matrix: {},
  };
  return {
    box: {}, dummy,
    scene: { add() {} },
    game: {
      env: { weather, theme: "CYBER" }, sandbox: false, rocks: [],
      worm: [{ x: 0, y: 0 }], seed: 7, chron: null,
    },
    tmpColor: new FakeColor("#ffffff"),
    cx: 0, cz: 0,
    cam: { target: { x: 0, z: 0 } },
    tune: undefined,
  };
}

test("weather rig: per-weather layer budgets configure on weather change", () => {
  const ctx = makeRigCtx("RAIN");
  const rig = createWeatherFx(THREE_STUB, ctx);
  rig.update(1 / 60, 1000);
  let d = rig.debug();
  assert.equal(d.layers.precip, 100, "RAIN: 0.5 × 200 base");
  assert.equal(rig.precipCount(), 100);
  assert.equal(d.layers.blizzard, 0);
  assert.equal(d.layers.sheets, 0, "RAIN rides no Layer B sheets");

  ctx.game.env.weather = "SNOWSTORM";
  rig.update(1 / 60, 1016);
  d = rig.debug();
  assert.equal(d.layers.blizzard, 900, "SNOWSTORM fills the blizzard pool");
  assert.ok(d.layers.sheets > 0, "SNOWSTORM squall sheets spawn");
  assert.ok(d.layers.sheetCells >= d.layers.sheets * 20, "sheets are voxel-cell blobs");

  ctx.game.env.weather = "CLEAR";
  for (let i = 0; i < 90; i++) rig.update(1 / 60, 1100 + i * 16);   // springback
  d = rig.debug();
  assert.equal(d.layers.precip, 0, "CLEAR springs precip back to zero");
  assert.equal(d.layers.blizzard, 0, "CLEAR springs blizzard back to zero");
  assert.equal(d.layers.sheets, 0, "CLEAR springs sheets back to zero");
});

test("weather rig: Layer C emitters (sparks, splashes, kick-up, debris)", () => {
  const ctx = makeRigCtx("RAIN");
  const rig = createWeatherFx(THREE_STUB, ctx);
  rig.update(1 / 60, 1000);
  for (let i = 0; i < 30; i++) {
    // Re-emit sparks every 10 frames so the additive pool is provably live
    // at the check (spark lifetimes are 0.3–0.6 s).
    if (i % 10 === 0) rig.sparkBurst(0, 1, 0, "#ffffff", 5, 1.2);
    rig.update(1 / 60, 1016 + i * 16);
  }
  rig.splashDrops(0, 0, 3, "#bcd7ff");
  rig.kickUp(0, 0, 1, 0, 2);
  rig.debrisBurst(0, 0, "#ff00aa", 4);
  rig.update(1 / 60, 1600);
  const d = rig.debug();
  assert.ok(d.layers.sparks > 0, "spark pool alive");
  assert.ok(d.layers.bits > 0, "burst-voxel pool alive (debris outlives 1 frame)");
  assert.ok(d.layers.bursts > 0, "bursts counted");
  assert.equal(rig.validate().ok, true, "no NaN/Inf anywhere after emission");
});

test("weather rig: rain landing stats advance; validate() stays clean", () => {
  const ctx = makeRigCtx("RAIN");
  const rig = createWeatherFx(THREE_STUB, ctx);
  for (let i = 0; i < 240; i++) rig.update(1 / 60, 1000 + i * 16);
  const d = rig.debug();
  assert.ok(d.landings > 0, "rain reaches the surface");
  const v = rig.validate();
  assert.equal(v.ok, true, v.bad.join(","));
});

test("weather rig: particleMul tuner scales budgets; windSpeed overrides", () => {
  const ctx = makeRigCtx("SNOW");
  ctx.tune = { particleMul: 0.5, windSpeed: null, snowCover: null };
  const rig = createWeatherFx(THREE_STUB, ctx);
  rig.update(1 / 60, 1000);
  assert.equal(rig.debug().layers.precip, 70, "SNOW 0.7 × 200 × 0.5");
  // The renderer mutates its tune object IN PLACE (applyTune) — the rig holds
  // the same reference, so tuner changes surface on the next frame's diff.
  ctx.tune.particleMul = 2;
  ctx.tune.windSpeed = 3.5;
  rig.update(1 / 60, 1016);
  assert.equal(rig.debug().layers.precip, 280, "tuner mul reconfigures on change");
  assert.equal(rig.debug().wind, 3.5, "tuner wind overrides registry");
});

test("weather rig: steady-state is allocation-free (stable counts across frames)", () => {
  const ctx = makeRigCtx("SNOWSTORM");
  const rig = createWeatherFx(THREE_STUB, ctx);
  for (let i = 0; i < 120; i++) rig.update(1 / 60, 1000 + i * 16);
  const counts1 = rig.layerCounts();
  for (let i = 0; i < 120; i++) rig.update(1 / 60, 3000 + i * 16);
  const counts2 = rig.layerCounts();
  // Steady state: counts hold at their pool caps (no per-frame pool churn).
  assert.ok(Math.abs(counts1.precip - counts2.precip) <= 2);
  assert.ok(Math.abs(counts1.blizzard - counts2.blizzard) <= 2);
  assert.equal(rig.validate().ok, true);
});

test("weather rig: fireBolt arms storm bolts + impact sparks", () => {
  const ctx = makeRigCtx("STORM");
  const rig = createWeatherFx(THREE_STUB, ctx);
  rig.update(1 / 60, 1000);
  rig.fireBolt();
  for (let i = 0; i < 60; i++) rig.update(1 / 60, 1016 + i * 16);
  const d = rig.debug();
  assert.ok(d.bolts > 0, "bolt fired");
  assert.equal(rig.validate().ok, true);
});

test("weather rig: scenic spectacles (AURORA/PETALS/FIREFLIES/EMBERFALL/METEORS) validate & spring back", () => {
  const ctx = makeRigCtx("AURORA");
  const rig = createWeatherFx(THREE_STUB, ctx);
  for (const wid of ["AURORA", "PETALS", "FIREFLIES", "EMBERFALL", "METEORS"]) {
    ctx.game.env.weather = wid;
    for (let i = 0; i < 45; i++) rig.update(1 / 60, 1000 + i * 16);
    const v = rig.validate();
    assert.equal(v.ok, true, `${wid} clean: ${v.bad.join(",")}`);
  }
  ctx.game.env.weather = "CLEAR";
  for (let i = 0; i < 90; i++) rig.update(1 / 60, 4000 + i * 16);
  const d = rig.debug();
  assert.equal(d.layers.precip, 0, "CLEAR springs precip back to 0");
  assert.equal(d.layers.sheets, 0, "CLEAR springs sheets back to 0");
  assert.equal(rig.validate().ok, true, "CLEAR clean after scenic cycle");
});