// Sky cloud rig: dense decks of drifting voxel clouds with cybernetic detail
// (panel jitter, beacon masts), a weather drama system (wind, swirl, dark
// cast), voxel lightning for flash weathers, and a cyberpunk data-rain layer
// for CYBER/MATRIX. Each theme tints the decks from its own palette; the
// weather registry drives color, density, drift speed and storm drama.
// Clouds orbit outside r>=26 so they never intersect the camera shell (~r 17).
import { THEME_PALETTES, WEATHER_REGISTRY } from '../data.js';

// deck: n clouds, y/r bands, angular speed (rad/s), opacity, palette tint mix,
// darkness. The decks ride OUT (r >= 68 after the hurricane swirl swing) and
// low (y 4-13.5): the tallest structure anywhere in the district — ring3 haze
// blocks included — tops out near r 58, so a bank out here hugs the horizon
// without a single slab intersecting the skyline. The old r 34-62 band wove
// straight through the ring2/ring3 towers and the landmark bases. The whole
// rig is CYBER-gated (group.visible) and honors the HUD clouds toggle; other
// themes run cloud-free for now.
const DECKS = [
  { n: 14, y: [4.0, 7.0], r: [68, 80], spd: 0.014, op: 0.95, mix: 0.45, dark: 1.50 },
  { n: 16, y: [6.5, 10.0], r: [76, 92], spd: 0.010, op: 0.88, mix: 0.32, dark: 1.40 },
  { n: 18, y: [9.0, 13.5], r: [86, 104], spd: 0.006, op: 0.72, mix: 0.28, dark: 1.35 },
];
const STREAK_N = 7;
const DR_N = 56;          // cyberpunk data-rain columns
const BOLT_POOL = 3;      // concurrent lightning bolts
const BOLT_SEGS = 96;     // bolt segment instances (3 bolts x ~12 segs + splashes)
const CYBER_THEMES = ["CYBER", "MATRIX"];

// Per-weather drama: wind multiplier, swirl (hurricane), cast darkening and
// whether voxel lightning strikes. Anything with flash:true gets bolts.
const DRAMA = {
  STORM: 1.0, HURRICANE: 1.4, SNOWSTORM: 0.55, LAVARAIN: 0.7,
  ASHFALL: 0.45, METEORS: 0.65, EMBERFALL: 0.45, PETALS: 0.35,
  AURORA: 0.28, FIREFLIES: 0.18, RAIN: 0.25,
};

export function createSkyClouds(THREE, { box, dummy, scene, game, camera }) {
  const WHITE = new THREE.Color("#ffffff");
  const group = new THREE.Group();
  scene.add(group);

  // ---- cloud clusters: 4-6 offset slabs; slab[0] is the main deck.
  // Per-slab brightness jitter gives the mechanical "panel" read.
  const clouds = [];
  DECKS.forEach((d, di) => {
    for (let i = 0; i < d.n; i++) {
      const wide = di === 2 ? 1.5 : 1; // haze deck slabs are broad and flat
      const sx = (3.2 + Math.random() * 3.3) * wide;
      const sy = 0.55 + Math.random() * 0.4;
      const sz = (2.2 + Math.random() * 1.6) * (di === 2 ? 1.4 : 1);
      const nSlabs = 4 + ((Math.random() * 3) | 0);
      const slabs = [{ ox: 0, oy: 0, oz: 0, sx, sy, sz }];
      for (let s = 1; s < nSlabs; s++) {
        const k = 0.42 + Math.random() * 0.34;
        slabs.push({
          ox: (Math.random() - 0.5) * sx * (s === 1 ? 1.15 : 0.95),
          oy: (Math.random() - 0.5) * 0.8,
          oz: (Math.random() - 0.5) * sz * 1.2,
          sx: sx * k, sy: sy * (0.55 + Math.random() * 0.55), sz: sz * k,
        });
      }
      clouds.push({
        deck: di, idx: clouds.length,
        a: Math.random() * Math.PI * 2,
        r: d.r[0] + Math.random() * (d.r[1] - d.r[0]),
        y: d.y[0] + Math.random() * (d.y[1] - d.y[0]),
        rot: Math.random() * Math.PI,
        phase: Math.random() * Math.PI * 2,
        slabs,
        beacon: Math.random() < 0.35,
        mastH: 0.7 + Math.random() * 1.1,
        blinkPhase: Math.random() * Math.PI * 2,
      });
    }
  });
  const beaconClouds = clouds.filter(c => c.beacon);
  const streaks = [];
  for (let i = 0; i < STREAK_N; i++) {
    streaks.push({
      a: Math.random() * Math.PI * 2,
      r: 58 + Math.random() * 28,
      y: 8.5 + Math.random() * 6,
      sx: 6 + Math.random() * 7,
      spd: 0.04 + Math.random() * 0.03,
      phase: Math.random() * Math.PI * 2,
    });
  }
  const dataCols = [];
  for (let i = 0; i < DR_N; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = 60 + Math.random() * 32;
    dataCols.push({
      x: Math.cos(a) * r, z: Math.sin(a) * r,
      y: 0.5 + Math.random() * 9.5,
      spd: 5 + Math.random() * 8,
      len: 1.8 + Math.random() * 1.4,
    });
  }

  // ---- materials + instanced meshes (10 draw calls, all instanced)
  const bodyMats = DECKS.map(d => new THREE.MeshBasicMaterial({
    color: 0x101828, fog: false, transparent: true, opacity: d.op,
  }));
  const glowMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, fog: false, transparent: true, opacity: 0.15,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  // Crowns use normal blending so weather tints (lava orange, aurora green)
  // read as their true color instead of shifting on the dark navy body.
  const crownMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, fog: false, transparent: true, opacity: 0.45, depthWrite: false,
  });
  const streakMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, fog: false, transparent: true, opacity: 0.22,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const mastMat = new THREE.MeshBasicMaterial({ color: 0x16202e, fog: false });
  const beaconMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, fog: false, transparent: true, opacity: 0.95,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const boltMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, fog: false, transparent: true, opacity: 0.9,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const dataMat = new THREE.MeshBasicMaterial({
    color: 0x22d3ee, fog: false, transparent: true, opacity: 0.3,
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
  // Static per-slab brightness jitter (multiplies the weather body tint).
  {
    const jc = new THREE.Color();
    const cursor = [0, 0, 0];
    for (const c of clouds) {
      for (const s of c.slabs) {
        const v = 0.82 + Math.random() * 0.36;
        bodyMeshes[c.deck].setColorAt(cursor[c.deck]++, jc.setRGB(v, v, v));
      }
    }
    for (const m of bodyMeshes) if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }
  // Two accent slabs per cloud: an additive underglow (visible from horizon
  // level) and a normal-blended neon crown on top (visible from the default
  // top-down play camera, true-color).
  const glowMesh = new THREE.InstancedMesh(box, glowMat, clouds.length);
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
  // Beacon masts + warning lights on ~1/3 of the clouds: the cybernetic
  // "these are structures, not weather" read.
  const mastMesh = new THREE.InstancedMesh(box, mastMat, beaconClouds.length);
  mastMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mastMesh.frustumCulled = false;
  group.add(mastMesh);
  const beaconMesh = new THREE.InstancedMesh(box, beaconMat, beaconClouds.length);
  beaconMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  beaconMesh.frustumCulled = false;
  beaconMesh.renderOrder = 4;
  group.add(beaconMesh);
  // Lightning bolts + cyberpunk data rain.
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
  // (never orbiting the scene like CYBER), driven directly by weather state.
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

  // ---- look state: recomputed when theme or weather changes
  let lookKey = "";
  // HUD toggle (renderer persists the preference). The rig is CYBER-gated
  // on top of this: other themes never draw clouds, toggle or no toggle.
  let cloudsEnabled = true;
  function setCloudsEnabled(v) { cloudsEnabled = !!v; }
  const baseBody = DECKS.map(() => new THREE.Color());
  const glowTints = clouds.map(() => new THREE.Color());
  let baseGlowOp = 0.15, baseCrownOp = 0.45, speedMul = 1, sinkY = 0;
  let drama = 0.1, flashWeather = false, dataRainVis = false;
  let boltColor = new THREE.Color("#ffffff");
  let boltPending = false, boltFlash = 0;
  let nextBoltAt = 1.2;
  const bolts = Array.from({ length: BOLT_POOL }, () => ({ active: false, t: 0, life: 0.5, segs: [] }));
  // Preallocated per-frame scratch colors (zero allocations in update())
  const _bc = new THREE.Color(), _cA = new THREE.Color(), _cB = new THREE.Color(), _cMix = new THREE.Color();
  const _cBodyA = new THREE.Color(), _cBodyB = new THREE.Color();
  let dynCloudMode = 0; // 0=static, 1=AURORA, 2=PETALS, 3=FIREFLIES, 4=EMBERFALL, 5=METEORS

  function applyLook() {
    const w = WEATHER_REGISTRY[game.env.weather] || WEATHER_REGISTRY.CLEAR;
    const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
    lookKey = game.env.theme + "|" + game.env.weather;

    const bg = new THREE.Color(pal.bg);
    // Bodies tint from the theme's grid color lifted toward white: a
    // desaturated storm-steel cast, not a palette-accent wash — the neon
    // lives in the crowns, the clouds stay heavy and rain-dark.
    const tint = new THREE.Color(pal.grid || pal.border || pal.bg).lerp(WHITE, 0.14);
    const accent = new THREE.Color(w.rainColor || pal.head || "#22d3ee");
    const accent2 = new THREE.Color(pal.border || pal.head || "#22d3ee");
    const rain = w.rain || 0, fogMul = w.fogMul || 1;
    const glowy = !!w.glow, snowy = !!w.snow, dim = !!w.dim;
    const snowC = new THREE.Color("#dfe8f2");
    drama = DRAMA[game.env.weather] ?? 0.1;
    flashWeather = !!w.flash;
    if (flashWeather) boltPending = true; // strike soon after a storm switch

    // Bodies: theme-tinted dark slabs, aged by weather — snow whitens, heavy
    // rain darkens, dense fog pulls them into the murk, eerie dims everything.
    // Drama darkens the cast further for storm/hurricane weight.
    DECKS.forEach((d, di) => {
      const c = baseBody[di].set(pal.bg).lerp(tint, d.mix).multiplyScalar(d.dark);
      if (snowy) c.lerp(snowC, 0.32);
      if (rain > 0.3) c.multiplyScalar(1 - 0.22 * rain);
      c.multiplyScalar(1 - 0.2 * drama);
      if (fogMul >= 2) c.lerp(bg, Math.min(0.55, (fogMul - 1) / 7));
      if (dim) c.multiplyScalar(0.55);
      bodyMats[di].color.copy(c);
    });

    // Underglow + crown: weather color wins over the palette accent; every
    // third cloud carries the secondary tint so decks read layered.
    clouds.forEach((c, i) => {
      const t = glowTints[i].copy(i % 3 === 1 ? accent2 : accent);
      if (dim) t.multiplyScalar(0.4);
      glowMesh.setColorAt(i, t);
      crownMesh.setColorAt(i, t);
    });
    if (glowMesh.instanceColor) glowMesh.instanceColor.needsUpdate = true;
    if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
    baseGlowOp = dim ? 0.06 : glowy ? 0.4 : rain > 0.5 ? 0.3 : 0.22;
    baseCrownOp = dim ? 0.1 : glowy ? 0.7 : rain > 0.5 ? 0.55 : 0.45;

    speedMul = 1 + rain * 1.2 + (w.speed || 0) / 10;
    sinkY = fogMul >= 2 ? -Math.min(2.2, (fogMul - 1) * 0.7) : 0;

    // Streaks: cyber data streams take the weather color too.
    streakMat.color.copy(accent);
    streakMat.opacity = dim ? 0.06 : glowy ? 0.4 : 0.22;

    // Lightning color works on ANY palette: the weather's rainColor when it
    // has one (hurricane steel), else the theme's head accent (cyan on CYBER,
    // orange on VOLCANO, green on MATRIX...).
    boltColor.set(w.rainColor || pal.head || "#22d3ee").lerp(WHITE, 0.45);
    boltMat.color.copy(boltColor);

    // Cyberpunk data-rain layer: CYBER/MATRIX only, when it's wet enough.
    dataRainVis = CYBER_THEMES.includes(game.env.theme) && rain > 0.15 && !dim;
    dataMat.color.set(pal.head || "#22d3ee");
    dataMat.opacity = 0.1 + 0.26 * rain;

    // Dynamic breathing/animated cloud modes for scenic weather spectacles.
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
    const cx = Math.cos(c.a) * c.r, cz = Math.sin(c.a) * c.r;
    const topY = c.y - c.slabs[0].sy * 0.5;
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
    b.segs.push({ mx: px, my: 0.3, mz: pz, len: 0.12, bright: 1, splash: true }); // ground splash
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

    // CYBER-only rig + user toggle: hide the whole group and skip the work
    // (lookKey goes stale, so re-enabling re-tints on the next frame).
    group.visible = game.env.theme === "CYBER" && cloudsEnabled;
    if (!group.visible) return;
    const key = game.env.theme + "|" + game.env.weather;
    if (key !== lookKey) applyLook();
    const f = flash > 0.01 ? flash : 0;
    if (boltPending) { spawnBolt(); boltPending = false; }
    boltFlash = Math.max(0, boltFlash - dt * 3.2);

    // Storm lightning lifts the whole cast; scenic weathers breathe cloud
    // bodies, underglows, crowns, and streaks in sync with the whole scene.
    const tSec = ts * 0.001;
    if (dynCloudMode === 1) {
      // AURORA: refined cyan <-> magenta breathing matching CYBER's palette
      const breath = 0.5 + 0.5 * Math.sin(tSec * 0.55);
      _cBodyA.set("#0e2438");
      _cBodyB.set("#281030");
      _cA.set("#22d3ee");
      _cB.set("#ec4899");
      for (let di = 0; di < DECKS.length; di++) {
        bodyMats[di].color.copy(_cBodyA).lerp(_cBodyB, breath).multiplyScalar(0.95 + di * 0.1);
      }
      for (let i = 0; i < clouds.length; i++) {
        const split = 0.5 + 0.5 * Math.sin(clouds[i].a * 2.0 + tSec * 0.45);
        _cMix.copy(_cA).lerp(_cB, split);
        glowMesh.setColorAt(i, _cMix);
        crownMesh.setColorAt(i, _cMix);
      }
      if (glowMesh.instanceColor) glowMesh.instanceColor.needsUpdate = true;
      if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
      glowMat.opacity = 0.36 + 0.16 * breath;
      crownMat.opacity = 0.56 + 0.14 * breath;
      streakMat.color.copy(_cA).lerp(_cB, 1 - breath);
      streakMat.opacity = 0.24 + 0.10 * breath;
    } else if (dynCloudMode === 2) {
      // PETALS: soft sakura-pink clouds pulsing gently with wind gusts
      const gust = 0.5 + 0.5 * Math.sin(tSec * 0.9);
      _cBodyA.set("#301630");
      _cBodyB.set("#4c1d45");
      _cA.set("#f9a8d4");
      _cB.set("#fbcfe8");
      for (let di = 0; di < DECKS.length; di++) {
        bodyMats[di].color.copy(_cBodyA).lerp(_cBodyB, gust * 0.65 + di * 0.1);
      }
      for (let i = 0; i < clouds.length; i++) {
        const wave = 0.5 + 0.5 * Math.sin(clouds[i].a * 1.5 + tSec * 0.7);
        _cMix.copy(_cA).lerp(_cB, wave);
        glowMesh.setColorAt(i, _cMix);
        crownMesh.setColorAt(i, _cMix);
      }
      if (glowMesh.instanceColor) glowMesh.instanceColor.needsUpdate = true;
      if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
      glowMat.opacity = 0.42 + 0.16 * gust;
      crownMat.opacity = 0.66 + 0.14 * gust;
      streakMat.color.set("#fbcfe8");
      streakMat.opacity = 0.28 + 0.12 * gust;
    } else if (dynCloudMode === 3) {
      // FIREFLIES (CYBER): twilight clouds tinted cyan/magenta with warm gold accents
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
        glowMesh.setColorAt(i, _cMix);
        crownMesh.setColorAt(i, _cMix);
      }
      if (glowMesh.instanceColor) glowMesh.instanceColor.needsUpdate = true;
      if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
      glowMat.opacity = 0.42 + 0.20 * pulse;
      crownMat.opacity = 0.58 + 0.16 * pulse;
      streakMat.color.set("#22d3ee").lerp(_cB.set("#ec4899"), pulse);
      streakMat.opacity = 0.24 + 0.14 * pulse;
    } else if (dynCloudMode === 4) {
      // EMBERFALL: dark volcanic clouds underlit with flickering furnace amber-red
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
        glowMesh.setColorAt(i, _cMix);
        crownMesh.setColorAt(i, _cMix);
      }
      if (glowMesh.instanceColor) glowMesh.instanceColor.needsUpdate = true;
      if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
      glowMat.opacity = 0.54 + 0.26 * flick;
      crownMat.opacity = 0.68 + 0.20 * flick;
      streakMat.color.set("#fb923c");
      streakMat.opacity = 0.34 + 0.16 * flick;
    } else if (dynCloudMode === 5) {
      // METEORS (CYBER): dark cyber-indigo clouds underlit with cyan/magenta
      // holographic glow matching the background rock landmark.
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
        glowMesh.setColorAt(i, _cMix);
        crownMesh.setColorAt(i, _cMix);
      }
      if (glowMesh.instanceColor) glowMesh.instanceColor.needsUpdate = true;
      if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
      glowMat.opacity = 0.44 + 0.16 * pulse;
      crownMat.opacity = 0.60 + 0.14 * pulse;
      streakMat.color.copy(_cA).lerp(_cB, pulse);
      streakMat.opacity = 0.30 + 0.12 * pulse;
    } else {
      for (let di = 0; di < DECKS.length; di++) {
        bodyMats[di].color.copy(baseBody[di]);
        const lift = f * 0.28 + boltFlash * 0.14;
        if (lift) bodyMats[di].color.lerp(WHITE, lift);
      }
      glowMat.opacity = baseGlowOp + f * 0.55 + boltFlash * 0.4;
      crownMat.opacity = baseCrownOp + f * 0.4 + boltFlash * 0.35;
    }
    dataMesh.visible = dataRainVis;

    // Tangential drift + gentle bob; slab offsets ride the cloud's yaw.
    // Drama adds wind (faster orbits), taller churn and hurricane swirl.
    const cursor = [0, 0, 0];
    const windMul = 1 + drama * 1.6;
    const churn = 0.18 * (1 + drama * 0.9);
    const swirl = drama >= 1 ? 3.0 : 0;
    for (const c of clouds) {
      c.a += DECKS[c.deck].spd * speedMul * windMul * dt;
      const bob = Math.sin(ts * 0.00045 + c.phase) * churn;
      const rEff = c.r + (swirl ? Math.sin(ts * 0.0016 + c.phase * 2.3) * swirl : 0);
      const cx = Math.cos(c.a) * rEff, cz = Math.sin(c.a) * rEff, cy = c.y + bob + sinkY;
      const cosR = Math.cos(c.rot), sinR = Math.sin(c.rot);
      const mesh = bodyMeshes[c.deck];
      for (const s of c.slabs) {
        dummy.position.set(
          cx + s.ox * cosR - s.oz * sinR,
          cy + s.oy,
          cz + s.ox * sinR + s.oz * cosR);
        dummy.rotation.set(0, c.rot, 0);
        dummy.scale.set(s.sx, s.sy, s.sz);
        dummy.updateMatrix();
        mesh.setMatrixAt(cursor[c.deck]++, dummy.matrix);
      }
      // Underglow slab rides the main deck's underside; neon crown caps it.
      const m0 = c.slabs[0];
      dummy.position.set(cx, cy + m0.oy - m0.sy / 2 - 0.12, cz);
      dummy.rotation.set(0, c.rot, 0);
      dummy.scale.set(m0.sx * 1.06, 0.14, m0.sz * 1.06);
      dummy.updateMatrix();
      glowMesh.setMatrixAt(c.idx, dummy.matrix);
      dummy.position.set(cx, cy + m0.oy + m0.sy / 2 + 0.06, cz);
      dummy.scale.set(m0.sx * 0.88, 0.24, m0.sz * 0.88);
      dummy.updateMatrix();
      crownMesh.setMatrixAt(c.idx, dummy.matrix);
    }
    for (const m of bodyMeshes) m.instanceMatrix.needsUpdate = true;
    glowMesh.instanceMatrix.needsUpdate = true;
    crownMesh.instanceMatrix.needsUpdate = true;

    // Beacon masts + blinking warning lights ride their clouds.
    for (let i = 0; i < beaconClouds.length; i++) {
      const c = beaconClouds[i];
      const cx = Math.cos(c.a) * c.r, cz = Math.sin(c.a) * c.r;
      const m0 = c.slabs[0];
      const topY = c.y + m0.oy + m0.sy / 2 + sinkY;
      dummy.position.set(cx, topY + c.mastH / 2, cz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(0.09, c.mastH, 0.09);
      dummy.updateMatrix();
      mastMesh.setMatrixAt(i, dummy.matrix);
      dummy.position.set(cx, topY + c.mastH + 0.09, cz);
      dummy.scale.set(0.18, 0.18, 0.18);
      dummy.updateMatrix();
      beaconMesh.setMatrixAt(i, dummy.matrix);
      // Sharp aviation-style pulse: mostly dark, snaps bright.
      const pulse = Math.sin(ts * 0.003 + c.blinkPhase) > 0.72 ? 1 : 0.12;
      beaconMesh.setColorAt(i, _bc.copy(boltColor).multiplyScalar(pulse));
    }
    mastMesh.instanceMatrix.needsUpdate = true;
    beaconMesh.instanceMatrix.needsUpdate = true;
    if (beaconMesh.instanceColor) beaconMesh.instanceColor.needsUpdate = true;

    // Lightning: double-blink envelope, additive segments along a jagged
    // cloud-to-street path. Schedule only for flash weathers.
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

    if (streakMesh.visible) {
      for (let i = 0; i < STREAK_N; i++) {
        const s = streaks[i];
        s.a += s.spd * speedMul * windMul * dt;
        dummy.position.set(Math.cos(s.a) * s.r, s.y + Math.sin(ts * 0.0006 + s.phase) * 0.3, Math.sin(s.a) * s.r);
        dummy.rotation.set(0, -s.a, 0); // tangential to the orbit
        dummy.scale.set(s.sx, 0.07, 0.22);
        dummy.updateMatrix();
        streakMesh.setMatrixAt(i, dummy.matrix);
      }
      streakMesh.instanceMatrix.needsUpdate = true;
    }

    // Cyberpunk data rain: thin light columns falling from the deck band to
    // the streets, speed and density scale with the weather's wetness.
    if (dataMesh.visible) {
      for (let i = 0; i < DR_N; i++) {
        const d = dataCols[i];
        d.y -= d.spd * (0.5 + drama * 0.6 + 0.5) * dt;
        if (d.y < 0.3) d.y = 8.5 + Math.random() * 2.5;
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
    // Screen-space audit: project the first few crowns + report material state.
    const out = {
      crownOp: +crownMat.opacity.toFixed(3), glowOp: +glowMat.opacity.toFixed(3),
      streakVis: streakMesh.visible, dataRainVis: dataMesh.visible,
      cloudCount: clouds.length, beaconCount: beaconClouds.length,
      drama, flashWeather,
      boltsActive: bolts.filter(b => b.active).length,
      cloudsEnabled, groupVisible: group.visible,
      crownColors: [], onScreen: 0, total: clouds.length,
    };
    const v = new THREE.Vector3();
    for (let i = 0; i < clouds.length; i++) {
      const c = clouds[i];
      if (i < 6) out.crownColors.push('#' + glowTints[i].getHexString());
      v.set(Math.cos(c.a) * c.r, c.y + c.slabs[0].sy / 2 + 0.06, Math.sin(c.a) * c.r);
      if (camera) {
        v.project(camera);
        if (v.x >= -1 && v.x <= 1 && v.y >= -1 && v.z < 1) out.onScreen++;
      }
    }
    return out;
  }

  return {
    group, gardenCloudGroup, mats: [...bodyMats, glowMat, crownMat, streakMat, mastMat, beaconMat, boltMat, dataMat, gCloudMat],
    update, debug, forceBolt: spawnBolt, setCloudsEnabled,
    get cloudsEnabled() { return cloudsEnabled; },
  };
}