import { DUSK_SKY_STOPS } from "./dusk-tables.js";

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const DUSK_SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const DUSK_SKY_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uFogColor;
  uniform vec3 uSunDir;
  uniform vec3 uMoonDir;
  uniform float uCloudOpacity;
  uniform float uSunsetStrength;
  uniform float uStarStrength;

  varying vec3 vDir;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float amp = 0.5;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      v += amp * vnoise(p);
      p = rot * p * 2.04 + vec2(13.7, 7.3);
      amp *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vDir);
    // Shift horizon reference to match the r=170 fogged far-ground rim seen from the DUSK diorama camera.
    float h = clamp(dir.y + 0.026, -0.18, 1.0);
    float up = max(h, 0.0);

    // Smooth atmospheric zenith-to-horizon twilight ramp (plum-indigo -> violet -> dusty mauve), linear RGB.
    vec3 zenith = pow(vec3(0.090, 0.055, 0.155), vec3(2.2));
    vec3 midSky = pow(vec3(0.200, 0.130, 0.285), vec3(2.2));
    vec3 mauve  = pow(vec3(0.490, 0.360, 0.505), vec3(2.2));
    vec3 col = mix(mauve, midSky, smoothstep(0.02, 0.11, up));
    col = mix(col, zenith, smoothstep(0.08, 0.28, up));

    // Directional dusty rose-peach sunset glow hugging the right horizon behind the chapel.
    vec3 sunDir = normalize(uSunDir);
    float sunAz = max(dot(normalize(vec3(dir.x, 0.0, dir.z)), normalize(vec3(sunDir.x, 0.0, sunDir.z))), 0.0);
    float sunBand = exp(-pow((h - 0.052) / 0.068, 2.0));
    float wideGlow = pow(sunAz, 1.8) * sunBand;
    float coreGlow = pow(sunAz, 5.0) * exp(-pow((h - 0.036) / 0.042, 2.0));
    vec3 rosePeach = pow(vec3(0.86, 0.58, 0.56), vec3(2.2));
    vec3 warmCore  = pow(vec3(0.95, 0.72, 0.58), vec3(2.2));
    col += rosePeach * wideGlow * 0.55 * uSunsetStrength;
    col += warmCore * coreGlow * 0.38 * uSunsetStrength;

    // Subtle cool plum deepening opposite the sunset so the moon sits in serene twilight.
    col *= mix(1.0, 0.86, smoothstep(0.02, 0.14, up) * (1.0 - sunAz * 0.75));

    // Layered FBM drifting twilight cloud wisps with warm rose undersides facing the sunset.
    float cloudMask = smoothstep(0.015, 0.058, h) * (1.0 - smoothstep(0.28, 0.65, h));
    float cloudDensity = 0.0;
    if (cloudMask > 0.002) {
      vec2 cp = dir.xz / max(0.09, h + 0.08);
      vec2 drift1 = vec2(uTime * 0.014, uTime * 0.005);
      vec2 drift2 = vec2(uTime * 0.008, -uTime * 0.004);
      float n1 = fbm(cp * vec2(0.75, 1.25) + drift1);
      float n2 = fbm(cp * vec2(1.7, 2.4) + drift2 + vec2(4.2, 9.1));
      float shape = smoothstep(0.42, 0.78, n1 * 0.72 + n2 * 0.38);
      cloudDensity = shape * cloudMask * uCloudOpacity;
      float litEdge = smoothstep(0.42, 0.78, n2) * (0.28 + 0.72 * pow(sunAz, 1.3)) * uSunsetStrength;
      vec3 cloudDark = pow(vec3(0.18, 0.12, 0.25), vec3(2.2));
      vec3 cloudLit  = pow(mix(vec3(0.72, 0.50, 0.58), vec3(0.92, 0.68, 0.58), pow(sunAz, 1.4)), vec3(2.2));
      vec3 cloudCol = mix(cloudDark, cloudLit, clamp(litEdge * 0.90 + (1.0 - smoothstep(0.02, 0.11, h)) * 0.32, 0.0, 1.0));
      col = mix(col, cloudCol, cloudDensity * 0.82);
    }

    // Sparse, subtle twinkling pinpoint stars in the clear upper twilight sky.
    if (h > 0.045 && uStarStrength > 0.01) {
      vec2 sp = dir.xz / max(0.22, h + 0.18);
      vec2 cell = floor(sp * 36.0);
      vec2 local = fract(sp * 36.0) - 0.5;
      float rnd = hash21(cell);
      if (rnd > 0.952) {
        vec2 offset = (vec2(hash21(cell + 17.3), hash21(cell + 31.7)) - 0.5) * 0.60;
        float sd = length(local - offset);
        float twinkle = 0.72 + 0.28 * sin(uTime * (1.2 + rnd * 2.5) + rnd * 91.7);
        float bright = smoothstep(0.14, 0.015, sd) * smoothstep(0.045, 0.10, h);
        bright *= (1.0 - cloudDensity * 1.15) * (1.0 - wideGlow * 0.85) * uStarStrength * twinkle;
        vec3 starTint = pow(mix(vec3(0.88, 0.86, 1.0), vec3(1.0, 0.93, 0.86), hash21(cell + 5.1)), vec3(2.2));
        col += starTint * max(bright, 0.0) * 0.92;
      }
    }

    // Physically-shaded 3D crescent moon with soft Mie halo (unlit face stays transparent to sky).
    vec3 mDir = normalize(uMoonDir);
    float mCos = clamp(dot(dir, mDir), -1.0, 1.0);
    float mAng = acos(mCos);
    float halo = exp(-mAng * 18.0) * 0.28 + exp(-mAng * 6.5) * 0.085;
    vec3 haloCol = pow(vec3(0.90, 0.84, 0.92), vec3(2.2));
    col += haloCol * halo * (1.0 - cloudDensity * 0.50);

    float mRad = 0.0235;
    if (mAng < mRad * 1.06) {
      vec3 worldUp = vec3(0.0, 1.0, 0.0);
      vec3 mRight = normalize(cross(mDir, worldUp));
      vec3 mUp = cross(mRight, mDir);
      vec2 uv = vec2(dot(dir - mDir, mRight), dot(dir - mDir, mUp)) / mRad;
      float r2 = dot(uv, uv);
      float discAlpha = 1.0 - smoothstep(0.90, 1.03, sqrt(r2));
      if (discAlpha > 0.001 && r2 < 1.06) {
        vec3 nLocal = vec3(uv, sqrt(max(0.0, 1.0 - min(r2, 1.0))));
        // Crisp waxing crescent lit from lower-right limb facing the sunset glow (matches dusk_target.jpg).
        vec3 lLocal = normalize(vec3(0.76, -0.52, -0.39));
        float ndl = dot(nLocal, lLocal);
        float lit = smoothstep(-0.04, 0.24, ndl);
        float limb = 0.86 + 0.14 * nLocal.z;
        vec3 moonCol = pow(mix(vec3(0.92, 0.86, 0.90), vec3(1.0, 0.97, 0.90), smoothstep(0.0, 0.72, ndl)), vec3(2.2)) * limb;
        float mBlend = discAlpha * lit * (1.0 - cloudDensity * 0.60);
        col = mix(col, moonCol, mBlend);
      }
    }

    // Seamless blend into exact live scene.fog.color right above the far-ground edge (zero stripe at any angle).
    float fogBlend = 1.0 - smoothstep(0.004, 0.048, h);
    col = mix(col, uFogColor, fogBlend);

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const SKY_WEATHER_PROFILES = Object.freeze({
  CLEAR:     { cloud: 0.42, sunset: 1.00, stars: 0.85 },
  FOG:       { cloud: 0.56, sunset: 0.55, stars: 0.25 },
  WETFOG:    { cloud: 0.54, sunset: 0.52, stars: 0.22 },
  EERIE:     { cloud: 0.52, sunset: 0.35, stars: 0.45 },
  RAIN:      { cloud: 0.70, sunset: 0.28, stars: 0.14 },
  STORM:     { cloud: 0.78, sunset: 0.22, stars: 0.10 },
  PETALS:    { cloud: 0.40, sunset: 1.12, stars: 0.70 },
  FIREFLIES: { cloud: 0.34, sunset: 0.55, stars: 1.00 },
  SNOW:      { cloud: 0.58, sunset: 0.40, stars: 0.35 },
  METEORS:   { cloud: 0.28, sunset: 0.45, stars: 1.25 },
});

/**
 * Create the 3D procedural GLSL twilight sky dome for DUSK arena view.
 * @param {any} THREE
 */
export function createDuskSkyDome(THREE) {
  if (!THREE || !THREE.ShaderMaterial || !THREE.SphereGeometry || !THREE.Mesh) return null;
  const geo = new THREE.SphereGeometry(280, 40, 24);
  const fogColor = new THREE.Color("#957c91");
  const sunDir = new THREE.Vector3(-0.20, 0.040, -0.979).normalize();
  const moonDir = new THREE.Vector3(-0.802, 0.048, -0.596).normalize();
  const uniforms = {
    uTime: { value: 0 },
    uFogColor: { value: fogColor },
    uSunDir: { value: sunDir },
    uMoonDir: { value: moonDir },
    uCloudOpacity: { value: SKY_WEATHER_PROFILES.CLEAR.cloud },
    uSunsetStrength: { value: SKY_WEATHER_PROFILES.CLEAR.sunset },
    uStarStrength: { value: SKY_WEATHER_PROFILES.CLEAR.stars },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: DUSK_SKY_VERT,
    fragmentShader: DUSK_SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    toneMapped: true,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "dusk-sky-dome";
  mesh.renderOrder = -1000;
  mesh.frustumCulled = false;
  mesh.visible = false;

  let elapsed = 0;
  function update(dt, liveFogColor, weatherId) {
    elapsed += Math.max(0, Math.min(0.25, dt || 0.016));
    uniforms.uTime.value = elapsed;
    if (liveFogColor) {
      if (typeof liveFogColor === "object" && "r" in liveFogColor) uniforms.uFogColor.value.copy(liveFogColor);
      else uniforms.uFogColor.value.set(liveFogColor);
    }
    const prof = SKY_WEATHER_PROFILES[weatherId] || SKY_WEATHER_PROFILES.CLEAR;
    const k = 1 - Math.exp(-Math.max(0.016, Math.min(0.25, dt || 0.016)) * 2.2);
    uniforms.uCloudOpacity.value += (prof.cloud - uniforms.uCloudOpacity.value) * k;
    uniforms.uSunsetStrength.value += (prof.sunset - uniforms.uSunsetStrength.value) * k;
    uniforms.uStarStrength.value += (prof.stars - uniforms.uStarStrength.value) * k;
  }

  function dispose() {
    if (geo.dispose) geo.dispose();
    if (mat.dispose) mat.dispose();
  }

  return { mesh, update, dispose };
}

/** Legacy static 16:9 twilight canvas texture fallback (kept for backwards compatibility). */
export function createDuskSkyTexture(THREE) {
  if (typeof document === "undefined") return null;
  const W = 1024;
  const H = 576;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const gradient = ctx.createLinearGradient(0, 0, 0, H);
  for (const [offset, color] of DUSK_SKY_STOPS) gradient.addColorStop(offset, color);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, W, H);

  const hazeWash = ctx.createLinearGradient(0, 0, 0, H * 0.24);
  hazeWash.addColorStop(0, "rgba(26, 15, 42, 0.22)");
  hazeWash.addColorStop(0.46, "rgba(149, 124, 145, 0.10)");
  hazeWash.addColorStop(0.75, "rgba(149, 124, 145, 1.0)");
  hazeWash.addColorStop(1, "rgba(149, 124, 145, 1.0)");
  ctx.fillStyle = hazeWash;
  ctx.fillRect(0, 0, W, H * 0.24);
  ctx.fillStyle = "#957c91";
  ctx.fillRect(0, H * 0.23, W, H * 0.77);

  const sunset = document.createElement("canvas");
  sunset.width = W;
  sunset.height = H;
  const sctx = sunset.getContext("2d");
  if (!sctx) return null;
  const horizontal = sctx.createLinearGradient(0, 0, W, 0);
  horizontal.addColorStop(0, "rgba(26, 13, 38, 0)");
  horizontal.addColorStop(0.68, "rgba(234, 156, 162, 0.24)");
  horizontal.addColorStop(1, "rgba(238, 184, 152, 0.46)");
  sctx.fillStyle = horizontal;
  sctx.fillRect(0, 0, W, H);
  sctx.globalCompositeOperation = "destination-in";
  const mask = sctx.createLinearGradient(0, 0, 0, H);
  mask.addColorStop(0, "rgba(0,0,0,0)");
  mask.addColorStop(0.125, "rgba(0,0,0,0.82)");
  mask.addColorStop(0.172, "rgba(0,0,0,0)");
  mask.addColorStop(1, "rgba(0,0,0,0)");
  sctx.fillStyle = mask;
  sctx.fillRect(0, 0, W, H);
  ctx.drawImage(sunset, 0, 0);

  const rnd = makeRng(25809);
  for (let i = 0; i < 20; i++) {
    const cx = rnd() * W;
    const cy = H * (0.045 + rnd() * 0.095);
    const rx = 64 + rnd() * 128;
    const ry = 3 + rnd() * 7;
    const warm = Math.max(0, Math.min(1, (cx / W - 0.35) / 0.65));
    const r = Math.round(145 + warm * 92);
    const g = Math.round(122 + warm * 50);
    const b = Math.round(154 + warm * 6);
    const alpha = 0.04 + warm * 0.07 + rnd() * 0.03;
    ctx.save();
    if (ctx.translate && ctx.scale) {
      ctx.translate(cx, cy);
      ctx.scale(rx, ry);
      const wg = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      wg.addColorStop(0, `rgba(${r},${g},${b},${alpha.toFixed(3)})`);
      wg.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = wg;
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  const moonCX = Math.round(W * 0.29);
  const moonCY = Math.round(H * 0.068);
  const moonDrawSize = 68;
  for (let i = 0; i < 56; i++) {
    const sx = rnd() * W;
    const sy = Math.pow(rnd(), 1.45) * H * 0.115;
    if (Math.hypot(sx - moonCX, sy - moonCY) < 32) continue;
    const alpha = (0.16 + rnd() * 0.42) * (1 - Math.max(0, (sx / W - 0.55) / 0.45) * 0.65);
    ctx.fillStyle = `rgba(248,244,255,${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(sx, sy, 0.55 + rnd() * 0.9, 0, Math.PI * 2);
    ctx.fill();
  }

  const moon = document.createElement("canvas");
  moon.width = 160;
  moon.height = 160;
  const mctx = moon.getContext("2d");
  if (!mctx) return null;
  const halo = mctx.createRadialGradient(72, 86, 8, 78, 82, 72);
  halo.addColorStop(0, "rgba(255, 248, 232, 0.28)");
  halo.addColorStop(1, "rgba(236, 218, 218, 0)");
  mctx.fillStyle = halo;
  mctx.fillRect(0, 0, 160, 160);
  const litDisc = mctx.createRadialGradient(64, 96, 6, 80, 80, 34);
  litDisc.addColorStop(0, "#fffdf5");
  litDisc.addColorStop(1, "#dfd0dc");
  mctx.fillStyle = litDisc;
  mctx.beginPath();
  mctx.arc(80, 80, 28, 0, Math.PI * 2);
  mctx.fill();
  mctx.globalCompositeOperation = "destination-out";
  const cut = mctx.createRadialGradient(90, 68, 20, 90, 68, 28);
  cut.addColorStop(0, "rgba(0,0,0,1)");
  cut.addColorStop(1, "rgba(0,0,0,0)");
  mctx.fillStyle = cut;
  mctx.beginPath();
  mctx.arc(90, 68, 28, 0, Math.PI * 2);
  mctx.fill();
  ctx.save();
  ctx.globalAlpha = 0.94;
  ctx.drawImage(moon, moonCX - moonDrawSize / 2, moonCY - moonDrawSize / 2, moonDrawSize, moonDrawSize);
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  if (THREE.SRGBColorSpace) texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  return texture;
}
