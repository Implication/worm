// Sky cloud rig: linear wind-drifted volumetric clouds for CYBER (synthetic
// holographic "fake sky" projection) and GARDEN (natural stepped cumulus).
import { THEME_PALETTES, WEATHER_REGISTRY } from '../data.js';

// CYBER synthetic sky decks: 3 skyline-framing layers drifting linearly with
// parallax across a 240-unit span. Sits right above the skyscraper roofline
// while fading smoothly out of the central arena sightline so clouds frame the
// city without ever obstructing the worm.
const C_SPAN = 240;
const DECKS = [
  { n: 14, y: [16.5, 20.0], spd: 2.0, op: 0.68, mix: 0.36, dark: 1.24 },
  { n: 16, y: [20.0, 24.0], spd: 2.8, op: 0.58, mix: 0.30, dark: 1.18 },
  { n: 14, y: [24.0, 28.5], spd: 3.7, op: 0.46, mix: 0.24, dark: 1.12 },
];
const RIBS_PER_CLOUD = 3; // stepped base, shoulder, and dome contour outlines
const STREAK_N = 9;
const DR_N = 56;          // cyberpunk data-rain columns
const BOLT_POOL = 3;      // concurrent lightning bolts
const BOLT_SEGS = 96;     // bolt segment instances (3 bolts x ~12 segs + splashes)

// Per-weather drama: wind multiplier, vertical churn, cast darkening and
// whether voxel lightning strikes. Anything with flash:true gets bolts.
const DRAMA = {
  STORM: 1.0, HURRICANE: 1.4, SNOWSTORM: 0.55, LAVARAIN: 0.7,
  ASHFALL: 0.45, METEORS: 0.65, EMBERFALL: 0.45, PETALS: 0.35,
  AURORA: 0.28, FIREFLIES: 0.18, RAIN: 0.25,
};

function detHash(i) {
  let h = (i * 2654435761) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function createSkyClouds(THREE, { box, dummy, scene, game, camera }) {
  const WHITE = new THREE.Color("#ffffff");
  const group = new THREE.Group();
  scene.add(group);

  // ---- CYBER volumetric holographic cloud clusters -------------------------
  // 7-puff sculpted cumulus silhouettes with 3-tier stepped contour outlines so
  // every cloud reads unmistakably as a cloud (never a lone floating square),
  // even in dark weathers like EERIE or STORM.
  const clouds = [];
  let seedIdx = 1;
  DECKS.forEach((d, di) => {
    for (let i = 0; i < d.n; i++) {
      const h1 = detHash(seedIdx++);
      const h2 = detHash(seedIdx++);
      const h3 = detHash(seedIdx++);
      const h4 = detHash(seedIdx++);
      const wide = di === 2 ? 1.3 : (di === 1 ? 1.12 : 1.0);
      const sx = (6.0 + h1 * 5.2) * wide;
      const sy = (1.3 + h2 * 0.85) * (di === 2 ? 0.7 : 1.0);
      const sz = (3.8 + h3 * 3.2) * wide;
      const slabs = [
        // Core stepped cumulus body + flanks + two rising domes + soft underside
        { ox: 0,           oy: 0,           oz: 0,           sx,            sy,            sz,            shade: 0.92 },
        { ox: -sx * 0.36,  oy: -sy * 0.14,  oz: sz * 0.12,   sx: sx * 0.60, sy: sy * 0.78, sz: sz * 0.72,   shade: 0.82 },
        { ox: sx * 0.37,   oy: -sy * 0.12,  oz: -sz * 0.10,  sx: sx * 0.56, sy: sy * 0.80, sz: sz * 0.68,   shade: 0.84 },
        { ox: -sx * 0.15,  oy: sy * 0.50,   oz: -sz * 0.06,  sx: sx * 0.54, sy: sy * 0.76, sz: sz * 0.58,   shade: 1.08 },
        { ox: sx * 0.20,   oy: sy * 0.40,   oz: sz * 0.14,   sx: sx * 0.42, sy: sy * 0.60, sz: sz * 0.48,   shade: 1.04 },
        { ox: -sx * 0.04,  oy: sy * 0.82,   oz: sz * 0.02,   sx: sx * 0.32, sy: sy * 0.48, sz: sz * 0.36,   shade: 1.12 },
        { ox: 0,           oy: -sy * 0.36,  oz: 0,           sx: sx * 0.82, sy: sy * 0.34, sz: sz * 0.78,   shade: 0.74 },
      ];
      // Stepped 3-tier contour ribs tracing the cloud's silhouette (wide base,
      // mid-shoulder, and upper dome crown) so dark weathers keep a subtle cloud outline.
      const ribs = [
        { ox: 0,           oy: -sy * 0.46, oz: 0,          sx: sx * 1.04, sy: 0.09, sz: sz * 0.92 },
        { ox: -sx * 0.06,  oy: sy * 0.22,  oz: sz * 0.04,  sx: sx * 0.72, sy: 0.08, sz: sz * 0.66 },
        { ox: -sx * 0.04,  oy: sy * 0.76,  oz: sz * 0.02,  sx: sx * 0.38, sy: 0.07, sz: sz * 0.40 },
      ];
      clouds.push({
        deck: di,
        idx: clouds.length,
        x: (h1 - 0.5) * C_SPAN,
        z: (h2 - 0.5) * C_SPAN,
        y: d.y[0] + h3 * (d.y[1] - d.y[0]),
        spdMul: 0.82 + h4 * 0.36,
        phase: h4 * Math.PI * 2,
        slabs,
        ribs,
      });
    }
  });

  // Linear sky light-streaks (high-altitude synthetic projection wind lines)
  const streaks = [];
  for (let i = 0; i < STREAK_N; i++) {
    const h1 = detHash(900 + i * 3);
    const h2 = detHash(901 + i * 3);
    const h3 = detHash(902 + i * 3);
    streaks.push({
      x: (h1 - 0.5) * C_SPAN,
      z: (h2 - 0.5) * C_SPAN,
      y: 28.0 + h3 * 12.0,
      sx: 10 + h1 * 12,
      spd: 7.0 + h2 * 5.0,
      phase: h3 * Math.PI * 2,
    });
  }

  const dataCols = [];
  for (let i = 0; i < DR_N; i++) {
    const h1 = detHash(1200 + i * 3);
    const h2 = detHash(1201 + i * 3);
    const h3 = detHash(1202 + i * 3);
    const a = h1 * Math.PI * 2;
    const r = 46 + h2 * 44;
    dataCols.push({
      x: Math.cos(a) * r, z: Math.sin(a) * r,
      y: 0.5 + h3 * 12.5,
      spd: 5 + h2 * 8,
      len: 1.8 + h1 * 1.4,
    });
  }

  // ---- materials + instanced meshes (fog-integrated holographic clouds) ----
  const bodyMats = DECKS.map(d => new THREE.MeshBasicMaterial({
    color: 0x101c30, fog: true, transparent: true, opacity: d.op, depthWrite: false,
  }));
  // Subtle 3-tier holographic cloud-silhouette contour ribs (fog:false keeps
  // the stepped cloud outline subtly legible even in dark STORM/EERIE weather).
  const glowMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, fog: false, transparent: true, opacity: 0.24,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  // Soft inner dome rim highlight (additive)
  const crownMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, fog: false, transparent: true, opacity: 0.20,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const streakMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, fog: true, transparent: true, opacity: 0.20,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const boltMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, fog: false, transparent: true, opacity: 0.9,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const dataMat = new THREE.MeshBasicMaterial({
    color: 0x22d3ee, fog: true, transparent: true, opacity: 0.28,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });

  const bodyMeshes = DECKS.map((d, di) => {
    const count = clouds.reduce((s, c) => s + (c.deck === di ? c.slabs.length : 0), 0);
    const m = new THREE.InstancedMesh(box, bodyMats[di], count);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.frustumCulled = false;
    group.add(m);
    return m;
  });
  {
    const jc = new THREE.Color();
    const cursor = [0, 0, 0];
    for (const c of clouds) {
      for (const s of c.slabs) {
        bodyMeshes[c.deck].setColorAt(cursor[c.deck]++, jc.setRGB(s.shade, s.shade, s.shade));
      }
    }
    for (const m of bodyMeshes) if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }

  const glowMesh = new THREE.InstancedMesh(box, glowMat, clouds.length * RIBS_PER_CLOUD);
  glowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  glowMesh.frustumCulled = false;
  glowMesh.renderOrder = 1;
  group.add(glowMesh);

  const crownMesh = new THREE.InstancedMesh(box, crownMat, clouds.length);
  crownMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  crownMesh.frustumCulled = false;
  crownMesh.renderOrder = 2;
  group.add(crownMesh);

  const streakMesh = new THREE.InstancedMesh(box, streakMat, STREAK_N);
  streakMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  streakMesh.frustumCulled = false;
  streakMesh.renderOrder = 3;
  group.add(streakMesh);

  const boltMesh = new THREE.InstancedMesh(box, boltMat, BOLT_SEGS);
  boltMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  boltMesh.frustumCulled = false;
  boltMesh.renderOrder = 5;
  boltMesh.visible = false;
  group.add(boltMesh);

  const dataMesh = new THREE.InstancedMesh(box, dataMat, DR_N);
  dataMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  dataMesh.frustumCulled = false;
  dataMesh.renderOrder = 5;
  dataMesh.visible = false;
  group.add(dataMesh);

  // ---- GARDEN independent voxel clouds: linear wind-drifted cumulus/stratus
  const gardenCloudGroup = new THREE.Group();
  gardenCloudGroup.visible = false;
  scene.add(gardenCloudGroup);
  const G_CLOUD_N = 28;
  const G_PUFFS_PER = 6;
  const gCloudMat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: true, transparent: true, opacity: 0.78, depthWrite: false });
  const gCloudMesh = new THREE.InstancedMesh(box, gCloudMat, G_CLOUD_N * G_PUFFS_PER);
  gCloudMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  gCloudMesh.frustumCulled = false;
  gardenCloudGroup.add(gCloudMesh);
  const G_SPAN = 180;
  const gClouds = [];
  for (let i = 0; i < G_CLOUD_N; i++) {
    const h1 = ((i * 2654435761) >>> 0) / 4294967296;
    const h2 = (((i + 17) * 2246822519) >>> 0) / 4294967296;
    const h3 = (((i + 53) * 3266489917) >>> 0) / 4294967296;
    const sx = 5.5 + h1 * 7.5;
    const sy = 1.1 + h2 * 1.1;
    const sz = 4.0 + h3 * 5.0;
    const puffs = [
      { ox: 0, oy: 0, oz: 0, sx, sy, sz, shade: 0.92 },
      { ox: -sx * 0.34, oy: -0.18, oz: sz * 0.14, sx: sx * 0.62, sy: sy * 0.76, sz: sz * 0.72, shade: 0.84 },
      { ox: sx * 0.36, oy: -0.14, oz: -sz * 0.12, sx: sx * 0.58, sy: sy * 0.78, sz: sz * 0.68, shade: 0.86 },
      { ox: -sx * 0.12, oy: sy * 0.44, oz: -sz * 0.08, sx: sx * 0.56, sy: sy * 0.68, sz: sz * 0.58, shade: 1.04 },
      { ox: sx * 0.18, oy: sy * 0.36, oz: sz * 0.16, sx: sx * 0.44, sy: sy * 0.56, sz: sz * 0.48, shade: 1.02 },
      { ox: 0, oy: -sy * 0.36, oz: 0, sx: sx * 0.86, sy: sy * 0.36, sz: sz * 0.82, shade: 0.76 },
    ];
    gClouds.push({
      x: (h1 - 0.5) * G_SPAN,
      z: (h2 - 0.5) * G_SPAN,
      y: 16.5 + h3 * 7.0,
      spd: 0.75 + h1 * 0.55,
      puffs,
    });
  }
  const _gcTop = new THREE.Color(), _gcTmp = new THREE.Color();
  const G_WEATHER = {
    CLEAR:     { count: 12, yOff: 3.0,  spd: 1.1, op: 0.55, col: "#edf3ec", flat: 1.0 },
    PETALS:    { count: 16, yOff: 1.8,  spd: 2.0, op: 0.64, col: "#f7ebf0", flat: 1.0 },
    RAIN:      { count: 24, yOff: -1.8, spd: 2.8, op: 0.82, col: "#5d7174", flat: 0.88 },
    STORM:     { count: 28, yOff: -3.2, spd: 5.4, op: 0.92, col: "#2b3940", flat: 0.82 },
    FOG:       { count: 22, yOff: -4.0, spd: 0.9, op: 0.62, col: "#859992", flat: 0.60 },
    WETFOG:    { count: 24, yOff: -3.6, spd: 1.3, op: 0.70, col: "#748b87", flat: 0.65 },
    SNOW:      { count: 24, yOff: -1.4, spd: 1.8, op: 0.80, col: "#cddce8", flat: 0.90 },
    SNOWSTORM: { count: 28, yOff: -2.6, spd: 4.8, op: 0.90, col: "#dbe8f2", flat: 0.84 },
    FIREFLIES: { count: 10, yOff: 3.4,  spd: 0.7, op: 0.44, col: "#314445", flat: 0.95 },
  };
  let gCloudClock = 0;

  // ---- look state: recomputed when theme or weather changes ----------------
  let lookKey = "";
  let cloudsEnabled = true;
  function setCloudsEnabled(v) { cloudsEnabled = !!v; }
  const baseBody = DECKS.map(() => new THREE.Color());
  const glowTints = clouds.map(() => new THREE.Color());
  let baseGlowOp = 0.22, baseCrownOp = 0.20, speedMul = 1, sinkY = 0;
  let drama = 0.1, flashWeather = false, dataRainVis = false;
  let boltColor = new THREE.Color("#ffffff");
  let boltPending = false, boltFlash = 0;
  let nextBoltAt = 1.2;
  const bolts = Array.from({ length: BOLT_POOL }, () => ({ active: false, t: 0, life: 0.5, segs: [] }));
  const _bc = new THREE.Color(), _cA = new THREE.Color(), _cB = new THREE.Color(), _cMix = new THREE.Color();
  const _cBodyA = new THREE.Color(), _cBodyB = new THREE.Color();
  const _vDebug = new THREE.Vector3();
  let dynCloudMode = 0;

  function paintCloudOutlines(i, color) {
    const baseIdx = i * RIBS_PER_CLOUD;
    glowMesh.setColorAt(baseIdx, color);
    glowMesh.setColorAt(baseIdx + 1, color);
    glowMesh.setColorAt(baseIdx + 2, color);
    crownMesh.setColorAt(i, color);
  }

  function applyLook() {
    const w = WEATHER_REGISTRY[game.env.weather] || WEATHER_REGISTRY.CLEAR;
    const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
    lookKey = game.env.theme + "|" + game.env.weather;

    const bg = new THREE.Color(pal.bg);
    const tint = new THREE.Color(pal.grid || pal.border || pal.bg).lerp(WHITE, 0.18);
    const accent = new THREE.Color(w.rainColor || pal.head || "#22d3ee");
    const accent2 = new THREE.Color(pal.border || pal.head || "#ec4899");
    const rain = w.rain || 0, fogMul = w.fogMul || 1;
    const glowy = !!w.glow, snowy = !!w.snow, dim = !!w.dim;
    const snowC = new THREE.Color("#dfe8f2");
    drama = DRAMA[game.env.weather] ?? 0.1;
    flashWeather = !!w.flash;
    if (flashWeather) boltPending = true;

    DECKS.forEach((d, di) => {
      const c = baseBody[di].set(pal.bg).lerp(tint, d.mix).multiplyScalar(d.dark);
      if (snowy) c.lerp(snowC, 0.34);
      if (rain > 0.3) c.multiplyScalar(1 - 0.18 * rain);
      c.multiplyScalar(1 - 0.14 * drama);
      if (fogMul >= 2) c.lerp(bg, Math.min(0.45, (fogMul - 1) / 8));
      // Keep a soft minimum visibility floor in dim/dark weather so the
      // stepped cloud body never vanishes into a lone floating square.
      if (dim) c.multiplyScalar(0.68);
      bodyMats[di].color.copy(c);
    });

    clouds.forEach((c, i) => {
      const t = glowTints[i].copy(i % 3 === 1 ? accent2 : accent);
      if (dim) t.multiplyScalar(0.62);
      paintCloudOutlines(i, t);
    });
    if (glowMesh.instanceColor) glowMesh.instanceColor.needsUpdate = true;
    if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
    // Always preserve a subtle outline floor (>= 0.16) even in dark weather.
    baseGlowOp = dim ? 0.18 : glowy ? 0.30 : rain > 0.5 ? 0.25 : 0.22;
    baseCrownOp = dim ? 0.16 : glowy ? 0.30 : rain > 0.5 ? 0.24 : 0.20;

    speedMul = 1 + rain * 1.1 + (w.speed || 0) / 10;
    sinkY = fogMul >= 2 ? -Math.min(2.2, (fogMul - 1) * 0.65) : 0;

    streakMat.color.copy(accent);
    streakMat.opacity = dim ? 0.08 : glowy ? 0.30 : 0.18;

    boltColor.set(w.rainColor || pal.head || "#22d3ee").lerp(WHITE, 0.45);
    boltMat.color.copy(boltColor);

    dataRainVis = game.env.theme === "CYBER" && rain > 0.15 && !dim;
    dataMat.color.set(pal.head || "#22d3ee");
    dataMat.opacity = 0.1 + 0.24 * rain;

    const wid = game.env.weather;
    dynCloudMode = wid === "AURORA" ? 1
      : wid === "PETALS" ? 2
      : wid === "FIREFLIES" ? 3
      : wid === "EMBERFALL" ? 4
      : wid === "METEORS" ? 5 : 0;
  }

  function spawnBolt() {
    const b = bolts.find(x => !x.active);
    if (!b) return;
    const c = clouds[(Math.random() * clouds.length) | 0];
    const cx = c.x, cz = c.z;
    const topY = c.y - c.slabs[0].sy * 0.5 + sinkY;
    const jitter = 1.1 + drama * 1.2;
    const nSeg = 7 + ((Math.random() * 4) | 0);
    b.segs = [];
    let px = cx + (Math.random() - 0.5) * 2, pz = cz + (Math.random() - 0.5) * 2;
    for (let s = 0; s < nSeg; s++) {
      const py = topY - (topY - 0.5) * ((s + 1) / nSeg);
      const nx = px + (Math.random() - 0.5) * 2 * jitter;
      const nz = pz + (Math.random() - 0.5) * 2 * jitter;
      b.segs.push({
        mx: (px + nx) / 2, my: (topY - (topY - 0.5) * (s / nSeg) + py) / 2, mz: (pz + nz) / 2,
        len: Math.hypot(nx - px, py - (topY - (topY - 0.5) * (s / nSeg)), nz - pz),
        bright: 0.55 + Math.random() * 0.45,
      });
      px = nx; pz = nz;
    }
    b.segs.push({ mx: px, my: 0.3, mz: pz, len: 0.12, bright: 1, splash: true });
    b.active = true;
    b.t = 0;
    b.life = 0.5;
    boltFlash = 1;
  }

  function update(dt, ts, flash) {
    // GARDEN independent weather-driven clouds (linear wind drift across open sky)
    const isGarden = game.env.theme === "GARDEN";
    gardenCloudGroup.visible = isGarden && cloudsEnabled;
    if (gardenCloudGroup.visible) {
      gCloudClock += dt;
      const gp = G_WEATHER[game.env.weather] || G_WEATHER.RAIN;
      const f = flash > 0.01 ? flash : 0;
      gCloudMat.opacity = gp.op;
      _gcTop.set(gp.col);
      if (f > 0) _gcTop.lerp(WHITE, Math.min(0.65, f * 0.55));
      const nUse = Math.min(G_CLOUD_N, gp.count);
      let gi = 0;
      const half = G_SPAN * 0.5;
      for (let i = 0; i < nUse; i++) {
        const c = gClouds[i];
        c.x += gp.spd * c.spd * dt;
        c.z += gp.spd * c.spd * 0.24 * dt;
        if (c.x > half) c.x -= G_SPAN;
        if (c.z > half) c.z -= G_SPAN;
        const cy = c.y + gp.yOff + Math.sin(gCloudClock * 0.25 + i) * 0.22;
        for (let p = 0; p < c.puffs.length; p++) {
          const pf = c.puffs[p];
          dummy.position.set(c.x + pf.ox, cy + pf.oy * gp.flat, c.z + pf.oz);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(pf.sx, pf.sy * gp.flat, pf.sz);
          dummy.updateMatrix();
          gCloudMesh.setMatrixAt(gi, dummy.matrix);
          _gcTmp.copy(_gcTop).multiplyScalar(pf.shade);
          gCloudMesh.setColorAt(gi, _gcTmp);
          gi++;
        }
      }
      gCloudMesh.count = gi;
      gCloudMesh.instanceMatrix.needsUpdate = true;
      if (gCloudMesh.instanceColor) gCloudMesh.instanceColor.needsUpdate = true;
    }

    // CYBER synthetic sky clouds (high-altitude linear parallax drift)
    group.visible = game.env.theme === "CYBER" && cloudsEnabled;
    if (!group.visible) return;
    const key = game.env.theme + "|" + game.env.weather;
    if (key !== lookKey) applyLook();
    const f = flash > 0.01 ? flash : 0;
    if (boltPending) { spawnBolt(); boltPending = false; }
    boltFlash = Math.max(0, boltFlash - dt * 3.2);

    const tSec = ts * 0.001;
    if (dynCloudMode === 1) {
      const breath = 0.5 + 0.5 * Math.sin(tSec * 0.55);
      _cBodyA.set("#0e2438");
      _cBodyB.set("#281030");
      _cA.set("#22d3ee");
      _cB.set("#ec4899");
      for (let di = 0; di < DECKS.length; di++) {
        bodyMats[di].color.copy(_cBodyA).lerp(_cBodyB, breath).multiplyScalar(0.95 + di * 0.08);
      }
      for (let i = 0; i < clouds.length; i++) {
        const split = 0.5 + 0.5 * Math.sin(clouds[i].x * 0.03 + tSec * 0.45);
        _cMix.copy(_cA).lerp(_cB, split);
        paintCloudOutlines(i, _cMix);
      }
      if (glowMesh.instanceColor) glowMesh.instanceColor.needsUpdate = true;
      if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
      glowMat.opacity = 0.26 + 0.10 * breath;
      crownMat.opacity = 0.24 + 0.10 * breath;
      streakMat.color.copy(_cA).lerp(_cB, 1 - breath);
      streakMat.opacity = 0.22 + 0.08 * breath;
    } else if (dynCloudMode === 2) {
      const gust = 0.5 + 0.5 * Math.sin(tSec * 0.9);
      _cBodyA.set("#301630");
      _cBodyB.set("#4c1d45");
      _cA.set("#f9a8d4");
      _cB.set("#fbcfe8");
      for (let di = 0; di < DECKS.length; di++) {
        bodyMats[di].color.copy(_cBodyA).lerp(_cBodyB, gust * 0.65 + di * 0.08);
      }
      for (let i = 0; i < clouds.length; i++) {
        const wave = 0.5 + 0.5 * Math.sin(clouds[i].x * 0.028 + tSec * 0.7);
        _cMix.copy(_cA).lerp(_cB, wave);
        paintCloudOutlines(i, _cMix);
      }
      if (glowMesh.instanceColor) glowMesh.instanceColor.needsUpdate = true;
      if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
      glowMat.opacity = 0.28 + 0.10 * gust;
      crownMat.opacity = 0.26 + 0.10 * gust;
      streakMat.color.set("#fbcfe8");
      streakMat.opacity = 0.22 + 0.08 * gust;
    } else if (dynCloudMode === 3) {
      const pulse = 0.5 + 0.5 * Math.sin(tSec * 1.05);
      _cBodyA.set("#101b30");
      _cBodyB.set("#261233");
      for (let di = 0; di < DECKS.length; di++) {
        bodyMats[di].color.copy(_cBodyA).lerp(_cBodyB, pulse * 0.7);
      }
      for (let i = 0; i < clouds.length; i++) {
        const wave = 0.5 + 0.5 * Math.sin(tSec * 1.25 + clouds[i].phase);
        if (i % 4 === 0) _cMix.set("#fde047").multiplyScalar(0.75 + 0.25 * wave);
        else {
          _cA.set("#22d3ee"); _cB.set("#ec4899");
          _cMix.copy(_cA).lerp(_cB, (i & 1) ? wave : 1 - wave);
        }
        paintCloudOutlines(i, _cMix);
      }
      if (glowMesh.instanceColor) glowMesh.instanceColor.needsUpdate = true;
      if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
      glowMat.opacity = 0.26 + 0.12 * pulse;
      crownMat.opacity = 0.24 + 0.10 * pulse;
      streakMat.color.set("#22d3ee").lerp(_cB.set("#ec4899"), pulse);
      streakMat.opacity = 0.22 + 0.10 * pulse;
    } else if (dynCloudMode === 4) {
      const flick = 0.5 + 0.5 * Math.sin(tSec * 5.2) * Math.cos(tSec * 2.7);
      _cBodyA.set("#210d09");
      _cBodyB.set("#3f150a");
      _cA.set("#ff5a1f");
      _cB.set("#fb923c");
      for (let di = 0; di < DECKS.length; di++) {
        bodyMats[di].color.copy(_cBodyA).lerp(_cBodyB, flick * 0.8);
      }
      for (let i = 0; i < clouds.length; i++) {
        const wv = 0.5 + 0.5 * Math.sin(tSec * 3.4 + clouds[i].phase * 2.1);
        _cMix.copy(_cA).lerp(_cB, wv);
        paintCloudOutlines(i, _cMix);
      }
      if (glowMesh.instanceColor) glowMesh.instanceColor.needsUpdate = true;
      if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
      glowMat.opacity = 0.30 + 0.14 * flick;
      crownMat.opacity = 0.28 + 0.12 * flick;
      streakMat.color.set("#fb923c");
      streakMat.opacity = 0.26 + 0.10 * flick;
    } else if (dynCloudMode === 5) {
      const pulse = 0.5 + 0.5 * Math.sin(tSec * 1.4);
      _cBodyA.set("#121226");
      _cBodyB.set("#26112f");
      _cA.set("#22d3ee");
      _cB.set("#ec4899");
      for (let di = 0; di < DECKS.length; di++) {
        bodyMats[di].color.copy(_cBodyA).lerp(_cBodyB, 0.4 + 0.35 * pulse);
      }
      for (let i = 0; i < clouds.length; i++) {
        const wv = 0.5 + 0.5 * Math.sin(tSec * 1.2 + clouds[i].phase);
        _cMix.copy(_cA).lerp(_cB, wv);
        paintCloudOutlines(i, _cMix);
      }
      if (glowMesh.instanceColor) glowMesh.instanceColor.needsUpdate = true;
      if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
      glowMat.opacity = 0.28 + 0.10 * pulse;
      crownMat.opacity = 0.26 + 0.10 * pulse;
      streakMat.color.copy(_cA).lerp(_cB, pulse);
      streakMat.opacity = 0.24 + 0.10 * pulse;
    } else {
      for (let di = 0; di < DECKS.length; di++) {
        bodyMats[di].color.copy(baseBody[di]);
        const lift = f * 0.28 + boltFlash * 0.14;
        if (lift) bodyMats[di].color.lerp(WHITE, lift);
      }
      glowMat.opacity = baseGlowOp + f * 0.36 + boltFlash * 0.28;
      crownMat.opacity = baseCrownOp + f * 0.30 + boltFlash * 0.24;
    }
    dataMesh.visible = dataRainVis;

    // Linear wind-driven parallax drift across the high sky span.
    // Smoothly shrink any cloud that gets close to the camera so clouds never
    // block the player's view of the worm.
    const cursor = [0, 0, 0];
    const windMul = 1 + drama * 1.35;
    const churn = 0.16 * (1 + drama * 0.8);
    const half = C_SPAN * 0.5;
    const camPos = camera && camera.position ? camera.position : null;
    for (const c of clouds) {
      const step = DECKS[c.deck].spd * c.spdMul * speedMul * windMul * dt;
      c.x += step;
      c.z += step * 0.22;
      if (c.x > half) c.x -= C_SPAN;
      if (c.z > half) c.z -= C_SPAN;

      const bob = Math.sin(ts * 0.00045 + c.phase) * churn;
      const cy = c.y + bob + sinkY;

      // Smoothly clear both the central arena sightline (r < 40) and immediate
      // camera proximity (dCam < 28) so clouds frame the skyline without ever
      // passing over or blocking the player's view of the worm.
      let visScale = 1;
      const rArena = Math.hypot(c.x, c.z);
      if (rArena < 42) visScale = Math.min(visScale, Math.max(0, (rArena - 28) / 14));
      if (camPos) {
        const dCam = Math.hypot(c.x - camPos.x, cy - camPos.y, c.z - camPos.z);
        if (dCam < 28) visScale = Math.min(visScale, Math.max(0, (dCam - 16) / 12));
      }

      const mesh = bodyMeshes[c.deck];
      for (const s of c.slabs) {
        dummy.position.set(c.x + s.ox * visScale, cy + s.oy * visScale, c.z + s.oz * visScale);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(s.sx * visScale, s.sy * visScale, s.sz * visScale);
        dummy.updateMatrix();
        mesh.setMatrixAt(cursor[c.deck]++, dummy.matrix);
      }

      // 3-tier stepped cloud-silhouette contour ribs (base, shoulder, dome).
      const ribBase = c.idx * RIBS_PER_CLOUD;
      for (let ri = 0; ri < RIBS_PER_CLOUD; ri++) {
        const rb = c.ribs[ri];
        dummy.position.set(c.x + rb.ox * visScale, cy + rb.oy * visScale, c.z + rb.oz * visScale);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(rb.sx * visScale, rb.sy * visScale, rb.sz * visScale);
        dummy.updateMatrix();
        glowMesh.setMatrixAt(ribBase + ri, dummy.matrix);
      }

      // Subtle mid-cloud holographic scan shimmer
      const m0 = c.slabs[0];
      const scanOff = Math.sin(tSec * 0.85 + c.phase) * m0.sy * 0.28;
      dummy.position.set(c.x, cy + scanOff * visScale, c.z);
      dummy.scale.set(m0.sx * 0.92 * visScale, 0.06 * visScale, m0.sz * 0.86 * visScale);
      dummy.updateMatrix();
      crownMesh.setMatrixAt(c.idx, dummy.matrix);
    }
    for (const m of bodyMeshes) m.instanceMatrix.needsUpdate = true;
    glowMesh.instanceMatrix.needsUpdate = true;
    crownMesh.instanceMatrix.needsUpdate = true;

    // Lightning bolts from linear clouds
    let boltCount = 0;
    if (flashWeather) {
      if (ts / 1000 > nextBoltAt) {
        spawnBolt();
        nextBoltAt = ts / 1000 + (2.2 + Math.random() * 3.2) / (0.5 + drama * 0.7);
      }
    }
    for (const b of bolts) {
      if (!b.active) continue;
      b.t += dt;
      if (b.t > b.life) { b.active = false; continue; }
      const t = b.t;
      const blink = t < 0.07 ? 1 : t < 0.14 ? 0.1 : t < 0.24 ? 0.85 : 1;
      const fade = t < 0.24 ? 1 : Math.max(0, 1 - (t - 0.24) / (b.life - 0.24));
      const env = blink * fade;
      for (const s of b.segs) {
        dummy.position.set(s.mx, s.my, s.mz);
        dummy.rotation.set(0, 0, 0);
        if (s.splash) dummy.scale.set(0.6 * env + 0.1, 0.12, 0.6 * env + 0.1);
        else dummy.scale.set(0.13 * (0.5 + env * 0.5), s.len * 1.15, 0.13 * (0.5 + env * 0.5));
        dummy.updateMatrix();
        boltMesh.setMatrixAt(boltCount, dummy.matrix);
        boltMesh.setColorAt(boltCount, _bc.copy(boltColor).multiplyScalar(env * s.bright));
        boltCount++;
      }
    }
    boltMesh.visible = boltCount > 0;
    if (boltCount) {
      boltMesh.instanceMatrix.needsUpdate = true;
      if (boltMesh.instanceColor) boltMesh.instanceColor.needsUpdate = true;
    }

    // Linear wind-stream streaks (aligned with the cloud wind vector)
    if (streakMesh.visible) {
      const windYaw = -Math.atan2(0.22, 1);
      for (let i = 0; i < STREAK_N; i++) {
        const s = streaks[i];
        const step = s.spd * speedMul * windMul * dt;
        s.x += step;
        s.z += step * 0.22;
        if (s.x > half) s.x -= C_SPAN;
        if (s.z > half) s.z -= C_SPAN;
        dummy.position.set(s.x, s.y + Math.sin(ts * 0.0006 + s.phase) * 0.28 + sinkY, s.z);
        dummy.rotation.set(0, windYaw, 0);
        dummy.scale.set(s.sx, 0.06, 0.18);
        dummy.updateMatrix();
        streakMesh.setMatrixAt(i, dummy.matrix);
      }
      streakMesh.instanceMatrix.needsUpdate = true;
    }

    // Cyberpunk data rain
    if (dataMesh.visible) {
      for (let i = 0; i < DR_N; i++) {
        const d = dataCols[i];
        d.y -= d.spd * (0.5 + drama * 0.6 + 0.5) * dt;
        if (d.y < 0.3) d.y = 12.5 + detHash(i + 77) * 3.0;
        dummy.position.set(d.x, d.y, d.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(0.07, d.len, 0.07);
        dummy.updateMatrix();
        dataMesh.setMatrixAt(i, dummy.matrix);
      }
      dataMesh.instanceMatrix.needsUpdate = true;
    }
  }

  function debug() {
    const out = {
      driftMode: "linear",
      minAltitude: DECKS[0].y[0],
      crownOp: +crownMat.opacity.toFixed(3), glowOp: +glowMat.opacity.toFixed(3),
      streakVis: streakMesh.visible, dataRainVis: dataMesh.visible,
      cloudCount: clouds.length, beaconCount: 0,
      outlineTiers: RIBS_PER_CLOUD,
      drama, flashWeather,
      boltsActive: bolts.filter(b => b.active).length,
      cloudsEnabled, groupVisible: group.visible,
      crownColors: [], onScreen: 0, total: clouds.length,
      samplePos: clouds.length ? { x: +clouds[0].x.toFixed(2), y: +clouds[0].y.toFixed(2), z: +clouds[0].z.toFixed(2) } : null,
    };
    for (let i = 0; i < clouds.length; i++) {
      const c = clouds[i];
      if (i < 6) out.crownColors.push('#' + glowTints[i].getHexString());
      _vDebug.set(c.x, c.y + c.slabs[0].sy * 0.5, c.z);
      if (camera) {
        _vDebug.project(camera);
        if (_vDebug.x >= -1 && _vDebug.x <= 1 && _vDebug.y >= -1 && _vDebug.z < 1) out.onScreen++;
      }
    }
    return out;
  }

  return {
    group, gardenCloudGroup, mats: [...bodyMats, glowMat, crownMat, streakMat, boltMat, dataMat, gCloudMat],
    update, debug, forceBolt: spawnBolt, setCloudsEnabled,
    get cloudsEnabled() { return cloudsEnabled; },
  };
}
