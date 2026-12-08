// Sky cloud rig: three decks of drifting voxel clouds with weather-reactive
// neon underglow. Each theme tints the decks from its own palette; the weather
// registry drives color, density, drift speed and storm flashes (rainColor
// wins over the palette accent so LAVARAIN/AURORA/PETALS repaint the sky).
// CYBER adds tangential data-stream streaks. Clouds orbit outside r>=26 so
// they never intersect the camera shell (~r 17, y ~15).
import { THEME_PALETTES, WEATHER_REGISTRY } from '../data.js';

// deck: n clouds, y/r bands, angular speed (rad/s), opacity, palette tint mix,
// darkness. The decks sit LOW (y 3.5-12, r 34-62): the isometric play camera
// crops everything above ~18° below horizontal at the default 41° elevation,
// so tall clouds would never be seen. A horizon-hugging bank weaves through
// the ring2/ring3 towers and landmark bases (hazy depth at any angle) and
// reads as a full cloud bank when the player orbits down toward the skyline.
const DECKS = [
  { n: 10, y: [3.5, 6.5], r: [34, 44], spd: 0.014, op: 0.95, mix: 0.45, dark: 1.50 },
  { n: 11, y: [6.0, 9.5], r: [40, 52], spd: 0.010, op: 0.88, mix: 0.32, dark: 1.40 },
  { n: 12, y: [8.5, 12.0], r: [46, 62], spd: 0.006, op: 0.72, mix: 0.28, dark: 1.35 },
];
const STREAK_N = 7;

export function createSkyClouds(THREE, { box, dummy, scene, game, camera }) {
  const WHITE = new THREE.Color("#ffffff");
  const group = new THREE.Group();
  scene.add(group);

  // ---- cloud clusters: each is 3-5 offset slabs; slab[0] is the main deck
  const clouds = [];
  DECKS.forEach((d, di) => {
    for (let i = 0; i < d.n; i++) {
      const wide = di === 2 ? 1.5 : 1; // haze deck slabs are broad and flat
      const sx = (3.2 + Math.random() * 3.3) * wide;
      const sy = 0.55 + Math.random() * 0.4;
      const sz = (2.2 + Math.random() * 1.6) * (di === 2 ? 1.4 : 1);
      const nSlabs = 3 + ((Math.random() * 3) | 0);
      const slabs = [{ ox: 0, oy: 0, oz: 0, sx, sy, sz }];
      for (let s = 1; s < nSlabs; s++) {
        const k = 0.45 + Math.random() * 0.3;
        slabs.push({
          ox: (Math.random() - 0.5) * sx * 0.9,
          oy: (Math.random() - 0.5) * 0.7,
          oz: (Math.random() - 0.5) * sz * 1.1,
          sx: sx * k, sy: sy * (0.6 + Math.random() * 0.5), sz: sz * k,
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
      });
    }
  });
  const streaks = [];
  for (let i = 0; i < STREAK_N; i++) {
    streaks.push({
      a: Math.random() * Math.PI * 2,
      r: 36 + Math.random() * 22,
      y: 7 + Math.random() * 6,
      sx: 6 + Math.random() * 7,
      spd: 0.04 + Math.random() * 0.03,
      phase: Math.random() * Math.PI * 2,
    });
  }

  // ---- materials + instanced meshes (5 draw calls total)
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
  const bodyMeshes = DECKS.map((d, di) => {
    const count = clouds.reduce((s, c) => s + (c.deck === di ? c.slabs.length : 0), 0);
    const m = new THREE.InstancedMesh(box, bodyMats[di], count);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.frustumCulled = false;
    group.add(m);
    return m;
  });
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
  streakMesh.visible = false;
  group.add(streakMesh);

  // ---- look state: recomputed when theme or weather changes
  let lookKey = "";
  const baseBody = DECKS.map(() => new THREE.Color());
  const glowTints = clouds.map(() => new THREE.Color());
  let baseGlowOp = 0.15, baseCrownOp = 0.45, speedMul = 1, sinkY = 0;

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

    // Bodies: theme-tinted dark slabs, aged by weather — snow whitens, heavy
    // rain darkens, dense fog pulls them into the murk, eerie dims everything.
    DECKS.forEach((d, di) => {
      const c = baseBody[di].set(pal.bg).lerp(tint, d.mix).multiplyScalar(d.dark);
      if (snowy) c.lerp(snowC, 0.32);
      if (rain > 0.3) c.multiplyScalar(1 - 0.22 * rain);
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
  }

  function update(dt, ts, flash) {
    const key = game.env.theme + "|" + game.env.weather;
    if (key !== lookKey) applyLook();
    const f = flash > 0.01 ? flash : 0;

    // Storm lightning lifts the whole cast: bodies brighten, underglow spikes.
    for (let di = 0; di < DECKS.length; di++) {
      bodyMats[di].color.copy(baseBody[di]);
      if (f) bodyMats[di].color.lerp(WHITE, f * 0.28);
    }
    glowMat.opacity = baseGlowOp + f * 0.55;
    crownMat.opacity = baseCrownOp + f * 0.4;
    streakMesh.visible = game.env.theme === "CYBER";

    // Tangential drift + gentle bob; slab offsets ride the cloud's yaw.
    const cursor = [0, 0, 0];
    for (const c of clouds) {
      c.a += DECKS[c.deck].spd * speedMul * dt;
      const bob = Math.sin(ts * 0.00045 + c.phase) * 0.18;
      const cx = Math.cos(c.a) * c.r, cz = Math.sin(c.a) * c.r, cy = c.y + bob + sinkY;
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

    if (streakMesh.visible) {
      for (let i = 0; i < STREAK_N; i++) {
        const s = streaks[i];
        s.a += s.spd * speedMul * dt;
        dummy.position.set(Math.cos(s.a) * s.r, s.y + Math.sin(ts * 0.0006 + s.phase) * 0.3, Math.sin(s.a) * s.r);
        dummy.rotation.set(0, -s.a, 0); // tangential to the orbit
        dummy.scale.set(s.sx, 0.07, 0.22);
        dummy.updateMatrix();
        streakMesh.setMatrixAt(i, dummy.matrix);
      }
      streakMesh.instanceMatrix.needsUpdate = true;
    }
  }

  function debug() {
    // Screen-space audit: project the first few crowns + report material state.
    const out = {
      crownOp: +crownMat.opacity.toFixed(3), glowOp: +glowMat.opacity.toFixed(3),
      streakVis: streakMesh.visible,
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

  return { group, mats: [...bodyMats, glowMat, crownMat, streakMat], update, debug };
}