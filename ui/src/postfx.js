// Voxel-faithful post-processing (worm#60): thresholded bloom + weather/mood
// color grading + horror FX hooks, built ONLY on three.js core classes.
//
// Why hand-rolled: three is CDN-loaded at runtime (renderer.js
// VOXEL_CDN_SOURCES) with no npm dependency and no import map, so the
// examples/jsm addons (EffectComposer/UnrealBloomPass — bare `three`
// imports) cannot load. Core-class passes (WebGLRenderTarget +
// ShaderMaterial fullscreen quads) keep the bundle dependency-free and the
// look under direct control.
//
// Voxel identity rules:
//   - Bloom is THRESHOLD-gated with a soft knee: pixels below the luminance
//     threshold contribute exactly zero, so normal voxels and their edges are
//     bit-identical to a direct render. Only emissives (neon signs, glowing
//     eyes, sparks, lava/embers, bright snow glints) bloom.
//   - The scene render target keeps MSAA (samples=4 when the driver allows),
//     so voxel edges stay razor-sharp through the pipeline.
//   - Grading is a per-weather/mood profile (SNOWSTORM = crisp overcast
//     white; EERIE = crushed sickly desaturated horror + grain/scanlines/
//     vignette/chromatic aberration + glitch jolts on power surges).
//
// Safety fallbacks (issue acceptance): any of these bypasses straight to
// `renderer.render` — software GL (SwiftShader/llvmpipe — headless CI stays
// fast and deterministic), missing WebGL2, RT/pipeline failure at runtime,
// or `?postfx=0`. `?postfx=1` force-enables even under software GL (dev /
// headless pipeline verification).

// ---------------------------------------------------------------------------
// Pure data + helpers (node-testable: no DOM, no three at import time).
// ---------------------------------------------------------------------------

// Effective composite params. `tint` is a hex string; everything else numeric.
// bloomThreshold is a LINEAR luminance cutoff (soft-knee below it) — kept
// high by default so only true emissives pass.
export const POSTFX_PROFILES = {
  // Neutral baseline: bloom on emissives only, no grading, no horror FX.
  DEFAULT: { bloomStrength: 0.55, bloomThreshold: 0.85, bloomRadius: 0.45, brightness: 0, contrast: 1.0, saturation: 1.0, tint: "#ffffff", grain: 0, scanline: 0, vignette: 0, chromaticAberration: 0 },
  CLEAR: { bloomStrength: 0.5, bloomThreshold: 0.88, bloomRadius: 0.45, brightness: 0, contrast: 1.0, saturation: 1.0, tint: "#ffffff", grain: 0, scanline: 0, vignette: 0, chromaticAberration: 0 },
  RAIN: { bloomStrength: 0.55, bloomThreshold: 0.85, bloomRadius: 0.45, brightness: 0, contrast: 1.01, saturation: 0.97, tint: "#e8f0fa", grain: 0.008, scanline: 0, vignette: 0.03, chromaticAberration: 0 },
  // Crisp overcast white (Dusk): cool lift + gentle contrast, snow glints
  // bloom (threshold drops slightly), never a milky smudge.
  SNOW: { bloomStrength: 0.6, bloomThreshold: 0.82, bloomRadius: 0.5, brightness: 0.02, contrast: 1.04, saturation: 0.96, tint: "#f2f7fd", grain: 0.008, scanline: 0, vignette: 0.03, chromaticAberration: 0 },
  SNOWSTORM: { bloomStrength: 0.6, bloomThreshold: 0.8, bloomRadius: 0.5, brightness: 0.03, contrast: 1.07, saturation: 0.93, tint: "#eef4fb", grain: 0.014, scanline: 0, vignette: 0.06, chromaticAberration: 0 },
  STORM: { bloomStrength: 0.6, bloomThreshold: 0.82, bloomRadius: 0.5, brightness: 0, contrast: 1.06, saturation: 0.9, tint: "#dfe8f2", grain: 0.015, scanline: 0, vignette: 0.12, chromaticAberration: 0 },
  HURRICANE: { bloomStrength: 0.6, bloomThreshold: 0.8, bloomRadius: 0.55, brightness: 0, contrast: 1.08, saturation: 0.86, tint: "#ccd9e6", grain: 0.02, scanline: 0, vignette: 0.16, chromaticAberration: 0 },
  // Murk weathers: desaturate + tighten, faint grain so the fog reads filmic.
  FOG: { bloomStrength: 0.45, bloomThreshold: 0.88, bloomRadius: 0.4, brightness: 0, contrast: 0.97, saturation: 0.85, tint: "#c9d6de", grain: 0.022, scanline: 0, vignette: 0.1, chromaticAberration: 0 },
  WETFOG: { bloomStrength: 0.5, bloomThreshold: 0.86, bloomRadius: 0.45, brightness: 0, contrast: 1.0, saturation: 0.88, tint: "#c2d2dc", grain: 0.018, scanline: 0, vignette: 0.08, chromaticAberration: 0 },
  // EERIE horror profile (hooks 0 by default elsewhere): crushed sickly
  // desaturated grade + film grain + faint CRT scanlines + dark vignette +
  // chromatic aberration; power-surge glitch jolts ride the brokenCity
  // strobe via jolt().
  EERIE: { bloomStrength: 0.62, bloomThreshold: 0.76, bloomRadius: 0.55, brightness: -0.02, contrast: 1.17, saturation: 0.5, tint: "#9db894", grain: 0.055, scanline: 0.045, vignette: 0.24, chromaticAberration: 0.0016 },
  // Fire/ash weathers: lower threshold so embers/lava/meteors glow harder.
  LAVARAIN: { bloomStrength: 0.75, bloomThreshold: 0.72, bloomRadius: 0.5, brightness: 0, contrast: 1.04, saturation: 1.02, tint: "#ffd9c4", grain: 0.012, scanline: 0, vignette: 0.06, chromaticAberration: 0 },
  EMBERFALL: { bloomStrength: 0.78, bloomThreshold: 0.70, bloomRadius: 0.54, brightness: 0, contrast: 1.05, saturation: 1.06, tint: "#ffdcc2", grain: 0.012, scanline: 0, vignette: 0.05, chromaticAberration: 0 },
  METEORS: { bloomStrength: 0.86, bloomThreshold: 0.66, bloomRadius: 0.58, brightness: 0, contrast: 1.08, saturation: 1.05, tint: "#ffd2be", grain: 0.014, scanline: 0, vignette: 0.08, chromaticAberration: 0 },
  ASHFALL: { bloomStrength: 0.5, bloomThreshold: 0.86, bloomRadius: 0.45, brightness: 0, contrast: 1.02, saturation: 0.8, tint: "#d8d8d4", grain: 0.02, scanline: 0, vignette: 0.06, chromaticAberration: 0 },
  PETALS: { bloomStrength: 0.58, bloomThreshold: 0.80, bloomRadius: 0.48, brightness: 0.01, contrast: 1.02, saturation: 1.08, tint: "#ffe8f3", grain: 0, scanline: 0, vignette: 0.03, chromaticAberration: 0 },
  FIREFLIES: { bloomStrength: 0.90, bloomThreshold: 0.64, bloomRadius: 0.58, brightness: 0, contrast: 1.04, saturation: 1.08, tint: "#fff8db", grain: 0.008, scanline: 0, vignette: 0.03, chromaticAberration: 0 },
  AURORA: { bloomStrength: 0.82, bloomThreshold: 0.68, bloomRadius: 0.60, brightness: 0, contrast: 1.05, saturation: 1.12, tint: "#f0faff", grain: 0, scanline: 0, vignette: 0.04, chromaticAberration: 0 },
};

// Reactive-mood grading overlays (data.js MOODS): blended over the weather
// profile by the mood morph factor k, so a held event tints the grade without
// replacing the weather treatment.
export const MOOD_PROFILES = {
  THINKING: { tint: "#a78bfa", saturation: 1.07, contrast: 1.03, brightness: 0.005 },
  STRAINED: { tint: "#fbbf24", saturation: 1.04, contrast: 1.06 },
  INFERNO: { tint: "#ff5a3c", saturation: 0.94, contrast: 1.13, brightness: -0.015, vignette: 0.08 },
};

/** Param keys that blend numerically between profiles. */
const NUMERIC_KEYS = ["bloomStrength", "bloomThreshold", "bloomRadius", "brightness", "contrast", "saturation", "grain", "scanline", "vignette", "chromaticAberration"];

function hexToRgb(hex) {
  const h = (hex || "#ffffff").replace("#", "");
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}
function rgbToHex(r, g, b) {
  const c = (v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0");
  return "#" + c(r) + c(g) + c(b);
}
/** Per-channel RGB lerp of two "#rrggbb" strings → "#rrggbb" (pure). */
export function hexLerp(a, b, k) {
  const ca = hexToRgb(a), cb = hexToRgb(b);
  return rgbToHex(ca[0] + (cb[0] - ca[0]) * k, ca[1] + (cb[1] - ca[1]) * k, ca[2] + (cb[2] - ca[2]) * k);
}

/**
 * Resolve the effective grading profile for a (weather, mood) pair.
 * Pure: weather profile, then the mood overlay blended in by moodK (0..1).
 * Unknown weathers fall back to DEFAULT; k=0 or no mood = pure weather.
 */
export function resolvePostProfile(weatherId, moodId, moodK) {
  const out = {};
  mergeProfileInto(out, weatherId, moodId, moodK);
  return out;
}

/** Allocation-free variant: merge the resolved profile into `out` (factory). */
function mergeProfileInto(out, weatherId, moodId, moodK) {
  const base = POSTFX_PROFILES[weatherId] || POSTFX_PROFILES.DEFAULT;
  for (const k of Object.keys(base)) out[k] = base[k];
  const k = moodId && moodK > 0 ? Math.min(1, moodK) : 0;
  if (k > 0) {
    const m = MOOD_PROFILES[moodId];
    if (m) {
      for (const key of NUMERIC_KEYS) {
        if (typeof m[key] === "number") out[key] = out[key] + (m[key] - out[key]) * k;
      }
      if (typeof m.tint === "string") out.tint = hexLerp(out.tint, m.tint, k);
    }
  }
}

/**
 * Software-GL detection for the CI-safe bypass: SwiftShader / llvmpipe /
 * Microsoft basic render report as software rasterizers. Headless Chromium
 * (CI, --dump-dom probes) lands here, so postfx must never run there.
 */
export function isSoftwareGL(unmaskedRenderer) {
  if (!unmaskedRenderer) return false;
  return /swiftshader|llvmpipe|softpipe|software|basic render|microsoft/i.test(String(unmaskedRenderer));
}

// ---------------------------------------------------------------------------
// Factory (browser-only; three core classes, passed in like every rig).
// ---------------------------------------------------------------------------

const VERT = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

// Threshold + soft knee: below (threshold - knee) the contribution is
// exactly zero → non-emissive voxels are untouched, edges stay crisp.
const FRAG_BRIGHT = `
uniform sampler2D tScene;
uniform float uThreshold;
uniform float uKnee;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tScene, vUv).rgb;
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float soft = clamp(lum - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1e-4);
  float contrib = max(soft, lum - uThreshold) / max(lum, 1e-4);
  gl_FragColor = vec4(c * contrib, 1.0);
}`;

// Separable 5-tap Gaussian (linear-sample 9-tap equivalent).
const FRAG_BLUR = `
uniform sampler2D tInput;
uniform vec2 uDirection;
varying vec2 vUv;
void main() {
  vec4 sum = texture2D(tInput, vUv) * 0.227027;
  vec2 off1 = uDirection * 1.3846153846;
  vec2 off2 = uDirection * 3.2307692308;
  sum += (texture2D(tInput, vUv + off1) + texture2D(tInput, vUv - off1)) * 0.3162162162;
  sum += (texture2D(tInput, vUv + off2) + texture2D(tInput, vUv - off2)) * 0.0702702703;
  gl_FragColor = sum;
}`;

// Composite: additive threshold bloom → grade → vignette → scanlines →
// grain → chromatic aberration + glitch jolts → linear-to-sRGB encode.
// The scene RT holds LINEAR values (three does not convert when rendering
// into a render target), so grading happens in linear and the encode is the
// final step — visually consistent with the direct-render bypass path.
const FRAG_FINAL = `
uniform sampler2D tScene;
uniform sampler2D tBloomA;
uniform sampler2D tBloomB;
uniform float uBloomStrength;
uniform float uBloomRadius;
uniform float uBrightness;
uniform float uContrast;
uniform float uSaturation;
uniform vec3 uTint;
uniform float uGrain;
uniform float uScanline;
uniform float uVignette;
uniform float uCA;
uniform float uJolt;
uniform float uJoltBand;
uniform float uJoltWidth;
uniform float uTime;
uniform vec2 uRes;
varying vec2 vUv;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 toSRGB(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

void main() {
  vec2 uv = vUv;
  // Power-surge glitch: brief horizontal band displacement + CA amplification.
  float jolt = uJolt;
  if (jolt > 0.001) {
    float d = abs(uv.y - uJoltBand);
    if (d < uJoltWidth) {
      float band = hash12(vec2(floor(uv.y * 90.0), floor(uTime * 24.0)));
      uv.x += (band - 0.5) * 0.08 * jolt * (1.0 - d / uJoltWidth);
    }
  }
  // Chromatic aberration: radial RGB separation, amplified while jolting.
  vec2 dir = uv - 0.5;
  float ca = uCA * (1.0 + jolt * 6.0);
  vec3 col;
  col.r = texture2D(tScene, uv + dir * ca).r;
  col.g = texture2D(tScene, uv).g;
  col.b = texture2D(tScene, uv - dir * ca).b;
  // Additive bloom: below-threshold pixels contribute exactly zero.
  vec3 bloom = mix(texture2D(tBloomA, uv).rgb, texture2D(tBloomB, uv).rgb, uBloomRadius);
  col += bloom * uBloomStrength;
  // Grade (linear space): lift → contrast → saturation → tint.
  col += uBrightness;
  col = (col - 0.5) * uContrast + 0.5;
  float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(lum), col, uSaturation);
  col *= uTint;
  // Dark vignette (aspect-corrected radial; identity at uVignette = 0).
  float aspect = uRes.x / max(uRes.y, 1.0);
  float rd = length(dir * vec2(aspect, 1.0)) * 1.35;
  col *= 1.0 - uVignette * smoothstep(0.55, 1.35, rd);
  // Faint CRT/analog scanlines with a very slow roll.
  float sl = 0.5 + 0.5 * sin(uv.y * uRes.y * 3.14159265 + uTime * 1.5);
  col *= 1.0 - uScanline * sl;
  // Subtle film grain (per-pixel, time-animated hash).
  float g = hash12(uv * uRes + fract(uTime) * 173.0);
  col += (g - 0.5) * uGrain;
  gl_FragColor = vec4(toSRGB(col), 1.0);
}`;

/**
 * createPostFx(THREE, renderer, opts)
 * opts: { search } — optional query string override (default: live
 * location.search); tests may pass "" to avoid DOM access.
 * Returns { render, sync, jolt, setParam, resetParams, params, setSize,
 * debug, dispose, enabled }.
 */
export function createPostFx(THREE, renderer, opts) {
  const search = opts && opts.search !== undefined ? opts.search
    : (typeof location !== "undefined" ? location.search : "");
  const q = new URLSearchParams(search);
  const forceOn = q.get("postfx") === "1";
  const forceOff = q.get("postfx") === "0";

  // ---- Capability probe + bypass decision -------------------------------
  let bypassed = false, reason = "";
  let unmasked = "";
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    if (ext) unmasked = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || "");
  } catch (e) { /* extension unavailable — treat as unknown hardware */ }
  const isWebGL2 = typeof WebGL2RenderingContext !== "undefined" && renderer.getContext() instanceof WebGL2RenderingContext;
  let maxSamples = 0;
  try { maxSamples = renderer.getContext().getParameter(renderer.getContext().MAX_SAMPLES) || 0; } catch (e) { maxSamples = 0; }

  if (forceOff) { bypassed = true; reason = "disabled (?postfx=0)"; }
  else if (!forceOn && isSoftwareGL(unmasked)) { bypassed = true; reason = "software GL (" + unmasked.slice(0, 48) + ")"; }
  else if (!forceOn && !isWebGL2) { bypassed = true; reason = "WebGL2 unavailable"; }

  let enabled = !bypassed;
  let halfFloat = false;
  try {
    halfFloat = !!(renderer.extensions.has("EXT_color_buffer_float") || renderer.extensions.has("EXT_color_buffer_half_float"));
  } catch (e) { halfFloat = false; }
  const samples = !bypassed && maxSamples >= 4 ? 4 : 0;

  // ---- Live state ---------------------------------------------------------
  let weatherId = "CLEAR", moodId = null, moodK = 0;
  let lastSyncKey = "";
  const target = { ...POSTFX_PROFILES.DEFAULT };   // preallocated, no per-frame churn
  const params = { ...POSTFX_PROFILES.DEFAULT };   // lerped toward target every frame
  const user = {};                                  // tuner overrides (null-ish = follow profile)
  let joltEnv = 0, joltBand = 0.5, joltWidth = 0.08;
  let timeAcc = 0;
  let lastErr = "";

  function recomputeTarget() {
    mergeProfileInto(target, weatherId, moodId, moodK);
    for (const k of Object.keys(user)) {
      if (user[k] !== null && user[k] !== undefined && k in target) target[k] = user[k];
    }
  }
  recomputeTarget();
  Object.assign(params, target);

  // ---- Render targets + fullscreen quad (lazy; first setSize/render) ------
  let sceneRT = null, brightRT = null, blurHRT = null, blurVRT = null, blurQ1RT = null, blurQ2RT = null;
  let quadScene = null, quadCam = null, quadMesh = null;
  let matBright = null, matBlur = null, matFinal = null;
  let rtW = 0, rtH = 0;
  const rtType = halfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;

  function makeRT(w, h, depth, msaa) {
    const rt = new THREE.WebGLRenderTarget(Math.max(2, w | 0), Math.max(2, h | 0), {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      type: rtType,
      depthBuffer: !!depth,
      samples: msaa || 0,
    });
    rt.texture.generateMipmaps = false;
    return rt;
  }

  function ensureTargets(w, h) {
    if (rtW === w && rtH === h && sceneRT) return;
    rtW = w; rtH = h;
    const hw = Math.max(2, w >> 1), hh = Math.max(2, h >> 1);
    const qw = Math.max(2, w >> 2), qh = Math.max(2, h >> 2);
    if (!sceneRT) {
      sceneRT = makeRT(w, h, true, samples);
      brightRT = makeRT(hw, hh, false, 0);
      blurHRT = makeRT(hw, hh, false, 0);
      blurVRT = makeRT(hw, hh, false, 0);
      blurQ1RT = makeRT(qw, qh, false, 0);
      blurQ2RT = makeRT(qw, qh, false, 0);
    } else {
      sceneRT.setSize(w, h);
      brightRT.setSize(hw, hh);
      blurHRT.setSize(hw, hh);
      blurVRT.setSize(hw, hh);
      blurQ1RT.setSize(qw, qh);
      blurQ2RT.setSize(qw, qh);
    }
  }

  function ensureQuad() {
    if (quadScene) return;
    quadScene = new THREE.Scene();
    quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const geo = new THREE.PlaneGeometry(2, 2);
    matBright = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG_BRIGHT,
      uniforms: { tScene: { value: null }, uThreshold: { value: 0.85 }, uKnee: { value: 0.25 } },
      depthTest: false, depthWrite: false,
    });
    matBlur = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG_BLUR,
      uniforms: { tInput: { value: null }, uDirection: { value: new THREE.Vector2(0, 0) } },
      depthTest: false, depthWrite: false,
    });
    matFinal = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG_FINAL,
      uniforms: {
        tScene: { value: null }, tBloomA: { value: null }, tBloomB: { value: null },
        uBloomStrength: { value: 0.55 }, uBloomRadius: { value: 0.45 },
        uBrightness: { value: 0 }, uContrast: { value: 1 }, uSaturation: { value: 1 },
        uTint: { value: new THREE.Vector3(1, 1, 1) },
        uGrain: { value: 0 }, uScanline: { value: 0 }, uVignette: { value: 0 }, uCA: { value: 0 },
        uJolt: { value: 0 }, uJoltBand: { value: 0.5 }, uJoltWidth: { value: 0.08 },
        uTime: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) },
      },
      depthTest: false, depthWrite: false,
    });
    quadMesh = new THREE.Mesh(geo, matBright);
    quadMesh.frustumCulled = false;
    quadScene.add(quadMesh);
  }

  // ---- Public API ----------------------------------------------------------

  /** Weather/mood sync — called every frame by the renderer (cheap diff). */
  function sync(wId, mId, mK) {
    const key = wId + "|" + mId + "|" + (mK || 0).toFixed(3);
    if (key === lastSyncKey) return;
    lastSyncKey = key;
    weatherId = wId; moodId = mId; moodK = mK || 0;
    recomputeTarget();
  }

  /** Power-surge glitch jolt (EERIE strobe / lightning spike). */
  function jolt(strength) {
    if (!enabled || bypassed) return;
    joltEnv = Math.max(joltEnv, Math.min(1, strength || 0.5));
    joltBand = 0.2 + Math.random() * 0.6;
    joltWidth = 0.04 + Math.random() * 0.08;
  }

  /** Tuner override: set one effective param (bloomStrength, grain, …). */
  function setParam(key, value) {
    if (!(key in params)) return false;
    user[key] = value;
    recomputeTarget();
    return true;
  }
  function resetParams() {
    for (const k of Object.keys(user)) delete user[k];
    recomputeTarget();
  }
  function paramsSnapshot() {
    return {
      bloomStrength: +params.bloomStrength.toFixed(3),
      bloomThreshold: +params.bloomThreshold.toFixed(3),
      bloomRadius: +params.bloomRadius.toFixed(3),
      brightness: +params.brightness.toFixed(3),
      contrast: +params.contrast.toFixed(3),
      saturation: +params.saturation.toFixed(3),
      tint: params.tint,
      grain: +params.grain.toFixed(4),
      scanline: +params.scanline.toFixed(4),
      vignette: +params.vignette.toFixed(3),
      chromaticAberration: +params.chromaticAberration.toFixed(5),
    };
  }

  function setSize(w, h) {
    if (bypassed || !enabled) return;
    try { ensureQuad(); ensureTargets(Math.max(2, w | 0), Math.max(2, h | 0)); } catch (e) { fail(e); }
  }

  function fail(e) {
    // Runtime pipeline failure → permanent, silent fallback to direct render.
    enabled = false;
    bypassed = true;
    lastErr = String((e && e.message) || e);
    reason = reason || "pipeline error: " + lastErr.slice(0, 80);
  }

  function render(scene, camera, dt) {
    if (!enabled || bypassed || !sceneRT) {
      // Direct-render bypass (CI-safe path): make sure no stale RT is bound.
      try { renderer.setRenderTarget(null); } catch (e) { /* context already gone */ }
      renderer.render(scene, camera);
      return;
    }
    const step = dt > 0 ? Math.min(dt, 0.1) : 1 / 60;
    timeAcc += step;
    // Envelope decay + profile easing (allocation-free: scalar lerps).
    joltEnv *= Math.exp(-step * 5.0);
    if (joltEnv < 0.002) joltEnv = 0;
    const ease = 1 - Math.exp(-step * 4.0);
    params.bloomStrength += (target.bloomStrength - params.bloomStrength) * ease;
    params.bloomThreshold += (target.bloomThreshold - params.bloomThreshold) * ease;
    params.bloomRadius += (target.bloomRadius - params.bloomRadius) * ease;
    params.brightness += (target.brightness - params.brightness) * ease;
    params.contrast += (target.contrast - params.contrast) * ease;
    params.saturation += (target.saturation - params.saturation) * ease;
    params.grain += (target.grain - params.grain) * ease;
    params.scanline += (target.scanline - params.scanline) * ease;
    params.vignette += (target.vignette - params.vignette) * ease;
    params.chromaticAberration += (target.chromaticAberration - params.chromaticAberration) * ease;
    const tintNow = hexToRgb(params.tint);
    const tintWant = hexToRgb(target.tint);
    params.tint = rgbToHex(
      tintNow[0] + (tintWant[0] - tintNow[0]) * ease,
      tintNow[1] + (tintWant[1] - tintNow[1]) * ease,
      tintNow[2] + (tintWant[2] - tintNow[2]) * ease);

    try {
      ensureQuad();
      // 1) Scene → MSAA RT.
      renderer.setRenderTarget(sceneRT);
      renderer.render(scene, camera);
      // 2) Threshold bloom extraction (half res).
      quadMesh.material = matBright;
      matBright.uniforms.tScene.value = sceneRT.texture;
      matBright.uniforms.uThreshold.value = params.bloomThreshold;
      renderer.setRenderTarget(brightRT);
      renderer.render(quadScene, quadCam);
      // 3) Separable blur at half res, then quarter res (wide radius).
      quadMesh.material = matBlur;
      const hw = brightRT.width, hh = brightRT.height;
      matBlur.uniforms.tInput.value = brightRT.texture;
      matBlur.uniforms.uDirection.value.set(1.2 / hw, 0);
      renderer.setRenderTarget(blurHRT);
      renderer.render(quadScene, quadCam);
      matBlur.uniforms.tInput.value = blurHRT.texture;
      matBlur.uniforms.uDirection.value.set(0, 1.2 / hh);
      renderer.setRenderTarget(blurVRT);
      renderer.render(quadScene, quadCam);
      const qw = blurQ1RT.width, qh = blurQ1RT.height;
      matBlur.uniforms.tInput.value = blurVRT.texture;
      matBlur.uniforms.uDirection.value.set(1.6 / qw, 0);
      renderer.setRenderTarget(blurQ1RT);
      renderer.render(quadScene, quadCam);
      matBlur.uniforms.tInput.value = blurQ1RT.texture;
      matBlur.uniforms.uDirection.value.set(0, 1.6 / qh);
      renderer.setRenderTarget(blurQ2RT);
      renderer.render(quadScene, quadCam);
      // 4) Composite + grade → screen.
      quadMesh.material = matFinal;
      const fu = matFinal.uniforms;
      fu.tScene.value = sceneRT.texture;
      fu.tBloomA.value = blurVRT.texture;
      fu.tBloomB.value = blurQ2RT.texture;
      fu.uBloomStrength.value = params.bloomStrength;
      fu.uBloomRadius.value = params.bloomRadius;
      fu.uBrightness.value = params.brightness;
      fu.uContrast.value = params.contrast;
      fu.uSaturation.value = params.saturation;
      const tint = hexToRgb(params.tint);
      fu.uTint.value.set(tint[0], tint[1], tint[2]);
      fu.uGrain.value = params.grain;
      fu.uScanline.value = params.scanline;
      fu.uVignette.value = params.vignette;
      fu.uCA.value = params.chromaticAberration;
      fu.uJolt.value = joltEnv;
      fu.uJoltBand.value = joltBand;
      fu.uJoltWidth.value = joltWidth;
      fu.uTime.value = timeAcc;
      fu.uRes.value.set(sceneRT.width, sceneRT.height);
      renderer.setRenderTarget(null);
      renderer.render(quadScene, quadCam);
    } catch (e) {
      fail(e);
      try { renderer.setRenderTarget(null); } catch (e2) { /* context gone */ }
      renderer.render(scene, camera);
    }
  }

  function debug() {
    return {
      enabled: enabled && !bypassed,
      bypassed,
      reason,
      lastError: lastErr,
      samples,
      halfFloat,
      weather: weatherId,
      mood: moodId,
      moodK: +moodK.toFixed(3),
      jolt: +joltEnv.toFixed(3),
      rt: sceneRT ? { w: sceneRT.width, h: sceneRT.height } : null,
      params: paramsSnapshot(),
    };
  }

  function dispose() {
    for (const rt of [sceneRT, brightRT, blurHRT, blurVRT, blurQ1RT, blurQ2RT]) {
      if (rt) rt.dispose();
    }
    sceneRT = brightRT = blurHRT = blurVRT = blurQ1RT = blurQ2RT = null;
    rtW = rtH = 0;
    if (quadMesh) { quadMesh.geometry.dispose(); quadMesh = null; }
    for (const m of [matBright, matBlur, matFinal]) if (m) m.dispose();
    matBright = matBlur = matFinal = null;
    quadScene = null; quadCam = null;
  }

  return {
    render, sync, jolt, setParam, resetParams,
    params: paramsSnapshot,
    setSize, debug, dispose,
    get enabled() { return enabled && !bypassed; },
  };
}