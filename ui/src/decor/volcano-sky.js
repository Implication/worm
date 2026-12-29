// Procedural GLSL tropical-volcanic sky dome for VOLCANO (modeled on dusk-sky.js).
// Eliminates the flat dark-void CLEAR sky by rendering a smooth zenith-to-horizon
// tropical azure / golden-haze gradient, drifting trade-wind clouds, and sun glow
// that blends seamlessly into scene.fog.color across every VOLCANO weather state.

const VOLCANO_SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const VOLCANO_SKY_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uFogColor;
  uniform vec3 uZenithColor;
  uniform vec3 uMidColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uSunDir;
  uniform float uSunStrength;
  uniform float uCloudOpacity;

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
      p = rot * p * 2.02 + vec2(11.3, 5.7);
      amp *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vDir);
    float h = clamp(dir.y + 0.02, -0.18, 1.0);
    float up = max(h, 0.0);

    // Smooth tropical zenith -> mid-sky -> warm coastal horizon ramp.
    vec3 col = mix(uHorizonColor, uMidColor, smoothstep(0.015, 0.16, up));
    col = mix(col, uZenithColor, smoothstep(0.14, 0.52, up));

    // Directional warm tropical sun glow & disc positioned cleanly above the visible horizon.
    vec3 sunDir = normalize(uSunDir);
    float sunDot = max(dot(dir, sunDir), 0.0);
    float sunAz = max(dot(normalize(vec3(dir.x, 0.0, dir.z)), normalize(vec3(sunDir.x, 0.0, sunDir.z))), 0.0);
    float horizonGlow = pow(sunAz, 2.0) * exp(-pow((h - 0.055) / 0.075, 2.0)) * 0.42;
    float sunHalo = pow(sunDot, 10.0) * 0.38 + pow(sunDot, 54.0) * 0.65;
    float sunDisc = smoothstep(0.9986, 0.9996, sunDot);
    vec3 sunWarm = vec3(1.0, 0.86, 0.64);
    vec3 peachHaze = vec3(0.96, 0.72, 0.54);
    col += peachHaze * horizonGlow * uSunStrength;
    col += sunWarm * (sunHalo + sunDisc * 1.5) * uSunStrength;

    // Trade-wind tropical cloud bands visible from the standard horizon tilt.
    float cloudMask = smoothstep(0.018, 0.068, h) * (1.0 - smoothstep(0.28, 0.60, h));
    if (cloudMask > 0.002 && uCloudOpacity > 0.01) {
      vec2 cp = dir.xz / max(0.09, h + 0.075);
      vec2 drift = vec2(uTime * 0.014, uTime * 0.004);
      float n1 = fbm(cp * vec2(0.75, 1.15) + drift);
      float n2 = fbm(cp * vec2(1.7, 2.2) + drift * 1.35 + vec2(3.7, 8.2));
      float shape = smoothstep(0.42, 0.76, n1 * 0.72 + n2 * 0.36);
      float dens = shape * cloudMask * uCloudOpacity;
      vec3 cloudLight = mix(uHorizonColor * 1.25, vec3(1.0, 0.94, 0.84), 0.65 * uSunStrength);
      vec3 cloudShade = mix(uMidColor * 0.68, uHorizonColor * 0.82, 0.40);
      vec3 cloudCol = mix(cloudShade, cloudLight, clamp(n2 * 0.85 + pow(sunAz, 1.6) * 0.45, 0.0, 1.0));
      col = mix(col, cloudCol, dens * 0.84);
    }

    // Seamless blend into exact live scene.fog.color at the ocean horizon.
    float fogBlend = 1.0 - smoothstep(0.002, 0.048, h);
    col = mix(col, uFogColor, fogBlend);

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export const VOLCANO_SKY_PROFILES = Object.freeze({
  CLEAR:     { zenith: "#173c6b", mid: "#3a739e", horizon: "#8eb0c4", sun: 1.00, cloud: 0.62 },
  EMBERFALL: { zenith: "#1d1220", mid: "#3a1e2b", horizon: "#613330", sun: 0.32, cloud: 0.58 },
  ASHFALL:   { zenith: "#2a2733", mid: "#453f4d", horizon: "#665c6b", sun: 0.22, cloud: 0.72 },
  LAVARAIN:  { zenith: "#240e14", mid: "#471b1d", horizon: "#783124", sun: 0.25, cloud: 0.68 },
  METEORS:   { zenith: "#140b18", mid: "#2e1218", horizon: "#521c18", sun: 0.18, cloud: 0.36 },
  FOG:       { zenith: "#334247", mid: "#4c5c61", horizon: "#6b7b7e", sun: 0.15, cloud: 0.76 },
  RAIN:      { zenith: "#112536", mid: "#1f3d52", horizon: "#365c70", sun: 0.14, cloud: 0.80 },
  STORM:     { zenith: "#101424", mid: "#1d223b", horizon: "#333957", sun: 0.08, cloud: 0.88 },
  EERIE:     { zenith: "#121c1e", mid: "#202e30", horizon: "#324447", sun: 0.10, cloud: 0.64 },
});

/**
 * Create the 3D procedural GLSL sky dome for VOLCANO.
 * @param {any} THREE
 */
export function createVolcanoSkyDome(THREE) {
  if (!THREE || !THREE.ShaderMaterial || !THREE.SphereGeometry || !THREE.Mesh) return null;
  const geo = new THREE.SphereGeometry(260, 40, 24);
  const p0 = VOLCANO_SKY_PROFILES.CLEAR;
  const uniforms = {
    uTime: { value: 0 },
    uFogColor: { value: new THREE.Color("#6e8fa8") },
    uZenithColor: { value: new THREE.Color(p0.zenith) },
    uMidColor: { value: new THREE.Color(p0.mid) },
    uHorizonColor: { value: new THREE.Color(p0.horizon) },
    uSunDir: { value: new THREE.Vector3(-0.35, 0.095, -0.93).normalize() },
    uSunStrength: { value: p0.sun },
    uCloudOpacity: { value: p0.cloud },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VOLCANO_SKY_VERT,
    fragmentShader: VOLCANO_SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    toneMapped: true,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "volcano-sky-dome";
  mesh.renderOrder = -1000;
  mesh.frustumCulled = false;
  mesh.visible = false;

  const targetZenith = new THREE.Color(p0.zenith);
  const targetMid = new THREE.Color(p0.mid);
  const targetHorizon = new THREE.Color(p0.horizon);
  let elapsed = 0;

  function update(dt, liveFogColor, weatherId) {
    elapsed += Math.max(0, Math.min(0.25, dt || 0.016));
    uniforms.uTime.value = elapsed;
    if (liveFogColor) {
      if (typeof liveFogColor === "object" && "r" in liveFogColor) uniforms.uFogColor.value.copy(liveFogColor);
      else uniforms.uFogColor.value.set(liveFogColor);
    }
    const prof = VOLCANO_SKY_PROFILES[weatherId] || VOLCANO_SKY_PROFILES.CLEAR;
    const k = 1 - Math.exp(-Math.max(0.016, Math.min(0.25, dt || 0.016)) * 2.5);
    targetZenith.set(prof.zenith);
    targetMid.set(prof.mid);
    targetHorizon.set(prof.horizon);
    uniforms.uZenithColor.value.lerp(targetZenith, k);
    uniforms.uMidColor.value.lerp(targetMid, k);
    uniforms.uHorizonColor.value.lerp(targetHorizon, k);
    uniforms.uSunStrength.value += (prof.sun - uniforms.uSunStrength.value) * k;
    uniforms.uCloudOpacity.value += (prof.cloud - uniforms.uCloudOpacity.value) * k;
  }

  function dispose() {
    if (geo.dispose) geo.dispose();
    if (mat.dispose) mat.dispose();
  }

  return { mesh, uniforms, update, dispose };
}
