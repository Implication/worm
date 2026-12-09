// CYBER hurricane storm rig: turns HURRICANE-in-CYBER into a machine storm.
// Gated on theme === "CYBER" && weather === "HURRICANE" — every other theme
// keeps the stock HURRICANE look (rain + fog + skyclouds drama).
//
// Layers (all instanced, pooled, zero per-frame allocations):
//   1. A Wizard-of-Oz-scale tornado on the horizon: a stacked/segmented
//      funnel (unit-cylinder instances, stepped radii), neon edge rings,
//      slow sway and counter-rotating segments. fog:false so it reads
//      massive across the storm fog instead of dissolving into it.
//   2. Huge orbiting debris field around the funnel — dark steel slabs and
//      neon data shards at wizard scale, plus glitching "data shard" boxes
//      that teleport and flash (cybernetic storm identity).
//   3. 2-4 baby cyber-twisters roaming the mid-ground environment ring
//      (r=18..60 around the origin, never inside the arena bounds): compact
//      rotating dust vortices kicking up dull rock debris, plain and natural
//      — no emissive/neon at twister scale (Dusk review: the jagged neon
//      read badly small). The cyber identity lives on the big tornado only.
//      VISUAL ONLY — gameplay, movement, sensors and structures are never
//      touched; nothing can be knocked over.
//   4. Street-level wind streaks swirling cyclonically around the board,
//      gust-modulated, so the wind feels physical at ground level.
// The rig owns its own light particle systems; the shared precipitation
// particle code in renderer.js is untouched.

// Funnel constants: placed far out on the horizon (outside the cloud deck
// band r 68-104 it punches through the storm clouds, which reads correct).
const TORN_POS = { x: -52, z: -70 };        // r ≈ 87, behind the board from the default camera
const TORN_SEGS = 14;
const TORN_H = 46;
const TORN_R0 = 3.2, TORN_R1 = 15.5;
const TORN_RINGS = [2, 5, 8, 11, 13];       // segment indices carrying a neon edge ring
const DEBRIS_N = 72;
const SHARD_N = 24;
const TWISTERS = 3;
const TW_SEGS = 7;
const TW_DEB_PER = 16;
const STREAK_N = 56;
// Twisters live OUT in the environment: a mid-ground ring r=18..60 around the
// origin (near/around the tornado's zone), never inside the arena bounds
// (|x| <= COLS/2 = 11, |z| <= ROWS/2 = 8). Waypoints are ring samples.
const TW_RING_IN = 18, TW_RING_OUT = 60;
// Dull rock/dust palette for the baby twisters — plain and natural, no
// emissive, no neon (the cyber identity lives on the big horizon tornado).
const ROCK = ["#4b5563", "#3f4756", "#57534e", "#44403c"];
const NEON = ["#22d3ee", "#ec4899", "#a5b4fc", "#67e8f9"];
const STEEL = ["#131c33", "#1e293b", "#0b1226"];

export function createHurricaneStorm(THREE, ctx) {
  const { box, dummy, scene, game, tmpColor } = ctx;

  const group = new THREE.Group();
  group.visible = false;
  scene.add(group);

  // ---- geometry (rig-owned; disposed by dispose()) ------------------------
  const unitCyl = new THREE.CylinderGeometry(1, 1, 1, 7, 1, false);
  const geos = [unitCyl];

  // ---- materials ----------------------------------------------------------
  const funnelMat = new THREE.MeshStandardMaterial({
    color: 0x0b1226, roughness: 0.9, metalness: 0.15, flatShading: true,
    emissive: 0x0e7490, emissiveIntensity: 0.14, fog: false,
  });
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, fog: false, transparent: true, opacity: 0.55,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const debrisMat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
  const shardMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, fog: false, transparent: true, opacity: 0.8,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const twFunnelMat = new THREE.MeshStandardMaterial({
    color: 0x4b5563, roughness: 0.95, metalness: 0.0, flatShading: true, fog: false,
  });
  const twDebMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.95, metalness: 0.0, fog: false,
  });
  const streakMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, fog: false, transparent: true, opacity: 0.3,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const mats = [funnelMat, ringMat, debrisMat, shardMat, twFunnelMat, twDebMat, streakMat];

  // ---- instanced meshes (7 draw calls total) --------------------------------
  const funnel = new THREE.InstancedMesh(unitCyl, funnelMat, TORN_SEGS);
  funnel.frustumCulled = false;
  funnel.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(funnel);

  const rings = new THREE.InstancedMesh(unitCyl, ringMat, TORN_RINGS.length);
  rings.frustumCulled = false;
  rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  rings.renderOrder = 2;
  group.add(rings);

  const debris = new THREE.InstancedMesh(box, debrisMat, DEBRIS_N);
  debris.frustumCulled = false;
  debris.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(debris);

  const shards = new THREE.InstancedMesh(box, shardMat, SHARD_N);
  shards.frustumCulled = false;
  shards.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  shards.renderOrder = 3;
  group.add(shards);

  const twFunnel = new THREE.InstancedMesh(unitCyl, twFunnelMat, TWISTERS * TW_SEGS);
  twFunnel.frustumCulled = false;
  twFunnel.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(twFunnel);

  const twDeb = new THREE.InstancedMesh(box, twDebMat, TWISTERS * TW_DEB_PER);
  twDeb.frustumCulled = false;
  twDeb.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  twDeb.renderOrder = 4;
  group.add(twDeb);

  const streaks = new THREE.InstancedMesh(box, streakMat, STREAK_N);
  streaks.frustumCulled = false;
  streaks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  streaks.renderOrder = 5;
  group.add(streaks);

  // ---- static per-instance colors (set once; never touched per frame) ------
  for (let i = 0; i < DEBRIS_N; i++) {
    const roll = (i * 37) % 100;
    if (roll < 55) tmpColor.set(STEEL[i % STEEL.length]);
    else tmpColor.set(NEON[(i * 7) % NEON.length]).multiplyScalar(0.85);
    debris.setColorAt(i, tmpColor);
  }
  if (debris.instanceColor) debris.instanceColor.needsUpdate = true;
  for (let i = 0; i < TORN_RINGS.length; i++) {
    tmpColor.set(i % 2 ? "#ec4899" : "#22d3ee");
    rings.setColorAt(i, tmpColor);
  }
  if (rings.instanceColor) rings.instanceColor.needsUpdate = true;
  for (let i = 0; i < SHARD_N; i++) {
    tmpColor.set(i % 3 === 0 ? "#ec4899" : i % 3 === 1 ? "#22d3ee" : "#e0f2fe");
    shards.setColorAt(i, tmpColor);
  }
  if (shards.instanceColor) shards.instanceColor.needsUpdate = true;
  for (let i = 0; i < TWISTERS * TW_DEB_PER; i++) {
    tmpColor.set(ROCK[i % ROCK.length]);
    twDeb.setColorAt(i, tmpColor);
  }
  if (twDeb.instanceColor) twDeb.instanceColor.needsUpdate = true;
  for (let i = 0; i < STREAK_N; i++) {
    tmpColor.set(i % 4 === 3 ? "#ec4899" : i % 2 ? "#67e8f9" : "#22d3ee");
    streaks.setColorAt(i, tmpColor);
  }
  if (streaks.instanceColor) streaks.instanceColor.needsUpdate = true;

  // ---- dynamic state (pre-allocated; update() never allocates) -------------
  const segState = Array.from({ length: TORN_SEGS }, (_, i) => {
    const t = i / (TORN_SEGS - 1);
    return {
      r: TORN_R0 + (TORN_R1 - TORN_R0) * Math.pow(t, 0.85),
      y: (TORN_H / TORN_SEGS) * (i + 0.5),
      spin: 0, phase: i * 0.7,
    };
  });
  const segH = TORN_H / TORN_SEGS;

  const debState = Array.from({ length: DEBRIS_N }, (_, i) => {
    const big = i % 6 === 0;
    return {
      a: Math.random() * Math.PI * 2,
      R: (big ? 16 : 8) + Math.random() * (big ? 16 : 14),
      y: 1 + Math.random() * 42,
      w: (0.16 + Math.random() * 0.2) * (i % 2 ? 1 : -1) * (14 / 20),
      s: big ? 1.6 + Math.random() * 1.8 : 0.6 + Math.random() * 1.1,
      bob: Math.random() * Math.PI * 2,
      tumble: 0.4 + Math.random() * 1.4,
    };
  });

  const shardState = Array.from({ length: SHARD_N }, () => ({
    x: 0, y: 0, z: 0, t: 0, life: 0.3 + Math.random(), h: 1.5 + Math.random() * 3,
  }));
  function respawnShard(s) {
    const a = Math.random() * Math.PI * 2;
    const R = 4 + Math.random() * 22;
    s.x = Math.cos(a) * R;
    s.z = Math.sin(a) * R;
    s.y = 1 + Math.random() * 43;
    s.t = 0;
    s.life = 0.25 + Math.random() * 1.1;
    s.h = 1.2 + Math.random() * 3.4;
  }
  for (const s of shardState) { respawnShard(s); s.t = Math.random() * s.life; }

  // Twisters roam in POLAR coordinates inside the annulus r=18..60 around the
  // origin — mid-ground environment, never inside the arena bounds
  // (|x| <= 11, |z| <= 8). Polar motion guarantees r >= TW_RING_IN at all
  // times (straight-line waypoints could chord through the arena interior),
  // so max(|x|,|z|) >= 18/√2 ≈ 12.7 > 11 always holds.
  const twState = Array.from({ length: TWISTERS }, (_, i) => ({
    a: (i / TWISTERS) * Math.PI * 2 + Math.random() * 0.8,
    r: TW_RING_IN + Math.random() * (TW_RING_OUT - TW_RING_IN),
    da: (0.02 + Math.random() * 0.05) * (i % 2 ? 1 : -1),
    dr: (Math.random() - 0.5) * 0.8,
    retarget: 1 + Math.random() * 2,
    x: 0, z: 0, spin: Math.random() * Math.PI * 2,
  }));
  function retargetTwister(tw) {
    tw.da = (0.02 + Math.random() * 0.05) * (Math.random() < 0.5 ? 1 : -1);
    tw.dr = (Math.random() - 0.5) * 0.8;
    tw.retarget = 2.5 + Math.random() * 3;
  }
  for (const tw of twState) {
    tw.x = Math.cos(tw.a) * tw.r;
    tw.z = Math.sin(tw.a) * tw.r;
  }

  const twDebState = Array.from({ length: TWISTERS * TW_DEB_PER }, () => ({
    a: Math.random() * Math.PI * 2, R: 0.35 + Math.random() * 0.95,
    y: Math.random() * 1.9, rise: 0.4 + Math.random() * 0.7,
    w: 2.2 + Math.random() * 2.4,
  }));

  const streakState = Array.from({ length: STREAK_N }, (_, i) => ({
    a: Math.random() * Math.PI * 2,
    R: 2 + Math.random() * 13,
    y: 0.12 + Math.random() * 1.3,
    w: 0.4 + Math.random() * 0.7,
    len: 0.7 + Math.random() * 1.5,
    phase: Math.random() * Math.PI * 2,
  }));

  let active = false;

  function update(dt, ts, flash) {
    active = game.env.theme === "CYBER" && game.env.weather === "HURRICANE";
    group.visible = active;
    if (!active) return;

    const t = ts * 0.001;
    const f = flash > 0.01 ? flash : 0;

    // Global cyclonic gust envelope — drives streaks + debris swirl.
    const gust = 1 + 0.45 * Math.sin(t * 0.7) + 0.25 * Math.sin(t * 2.3 + 1.7);

    // ---- distant tornado: stepped funnel + sway + counter-rotation --------
    for (let i = 0; i < TORN_SEGS; i++) {
      const s = segState[i];
      s.spin = t * (1.5 - 0.07 * i) * (i % 2 ? 1 : -1) * 0.55;
      const swayW = 0.6 + i * 0.28;
      dummy.position.set(
        TORN_POS.x + Math.sin(t * 0.35 + s.phase) * swayW * 0.4,
        s.y,
        TORN_POS.z + Math.cos(t * 0.28 + s.phase * 1.3) * swayW * 0.4);
      dummy.rotation.set(0, s.spin, 0);
      dummy.scale.set(s.r, segH * 1.04, s.r);
      dummy.updateMatrix();
      funnel.setMatrixAt(i, dummy.matrix);
    }
    funnel.instanceMatrix.needsUpdate = true;
    funnelMat.emissiveIntensity = 0.14 + f * 0.5;

    for (let k = 0; k < TORN_RINGS.length; k++) {
      const i = TORN_RINGS[k];
      const s = segState[i];
      const swayW = 0.6 + i * 0.28;
      dummy.position.set(
        TORN_POS.x + Math.sin(t * 0.35 + s.phase) * swayW * 0.4,
        segH * i,
        TORN_POS.z + Math.cos(t * 0.28 + s.phase * 1.3) * swayW * 0.4);
      dummy.rotation.set(0, s.spin * 0.8, 0);
      dummy.scale.set(s.r * 1.14, 0.22, s.r * 1.14);
      dummy.updateMatrix();
      rings.setMatrixAt(k, dummy.matrix);
    }
    rings.instanceMatrix.needsUpdate = true;
    ringMat.opacity = 0.45 + 0.2 * Math.sin(t * 2.1) + f * 0.35;

    // ---- huge orbiting debris (Wizard-of-Oz scale) -------------------------
    for (let i = 0; i < DEBRIS_N; i++) {
      const d = debState[i];
      d.a += d.w * gust * dt;
      const bobY = Math.sin(t * 0.6 + d.bob) * 1.4;
      dummy.position.set(
        TORN_POS.x + Math.cos(d.a) * d.R,
        d.y + bobY,
        TORN_POS.z + Math.sin(d.a) * d.R);
      dummy.rotation.set(t * d.tumble, d.a, t * d.tumble * 0.7);
      dummy.scale.setScalar(d.s);
      dummy.updateMatrix();
      debris.setMatrixAt(i, dummy.matrix);
    }
    debris.instanceMatrix.needsUpdate = true;

    // ---- glitching data shards: teleport + flash envelope ------------------
    for (let i = 0; i < SHARD_N; i++) {
      const s = shardState[i];
      s.t += dt;
      if (s.t > s.life) respawnShard(s);
      const since = s.t;
      const flashK = Math.max(0, 1 - since * 7);   // spike right after a glitch jump
      dummy.position.set(TORN_POS.x + s.x, s.y, TORN_POS.z + s.z);
      dummy.rotation.set(0, s.x * 0.3, 0);
      dummy.scale.set(0.16 + flashK * 0.5, s.h * (1 + flashK * 1.6), 0.16 + flashK * 0.5);
      dummy.updateMatrix();
      shards.setMatrixAt(i, dummy.matrix);
    }
    shards.instanceMatrix.needsUpdate = true;
    shardMat.opacity = 0.55 + f * 0.4;

    // ---- baby twisters roaming the environment ring (polar, r >= 18) ------
    for (let ti = 0; ti < TWISTERS; ti++) {
      const tw = twState[ti];
      tw.spin += dt * 9;
      tw.retarget -= dt;
      if (tw.retarget <= 0) retargetTwister(tw);
      tw.a += tw.da * dt * (0.8 + 0.4 * gust);
      tw.r += tw.dr * dt;
      if (tw.r < TW_RING_IN) { tw.r = TW_RING_IN; tw.dr = Math.abs(tw.dr); }
      else if (tw.r > TW_RING_OUT) { tw.r = TW_RING_OUT; tw.dr = -Math.abs(tw.dr); }
      tw.x = Math.cos(tw.a) * tw.r;
      tw.z = Math.sin(tw.a) * tw.r;
      const tilt = Math.sin(t * 1.3 + ti * 2.1) * 0.08;
      for (let si = 0; si < TW_SEGS; si++) {
        const r = 0.24 + si * 0.15;
        dummy.position.set(
          tw.x + Math.sin(tw.spin + si * 0.9) * 0.05 * si + tilt * si * 0.3,
          0.14 + si * 0.24,
          tw.z + Math.cos(tw.spin + si * 0.9) * 0.05 * si);
        dummy.rotation.set(tilt, tw.spin * (1.7 - si * 0.12), 0);
        dummy.scale.set(r, 0.27, r);
        dummy.updateMatrix();
        twFunnel.setMatrixAt(ti * TW_SEGS + si, dummy.matrix);
      }
      // Kicked-up rock debris spiralling up around the vortex (plain dust,
      // no glow — see Dusk review note at the top of this file).
      for (let di = 0; di < TW_DEB_PER; di++) {
        const p = twDebState[ti * TW_DEB_PER + di];
        p.a += p.w * gust * dt;
        p.y += p.rise * dt;
        if (p.y > 2.1) { p.y = 0.08; p.R = 0.35 + Math.random() * 0.95; }
        const spread = 1 + p.y * 0.35;
        dummy.position.set(
          tw.x + Math.cos(p.a) * p.R * spread,
          p.y,
          tw.z + Math.sin(p.a) * p.R * spread);
        dummy.rotation.set(0, p.a, 0);
        const sc = 0.09 + 0.05 * Math.sin(t * 6 + di);
        dummy.scale.set(sc, sc, sc);
        dummy.updateMatrix();
        twDeb.setMatrixAt(ti * TW_DEB_PER + di, dummy.matrix);
      }
    }
    twFunnel.instanceMatrix.needsUpdate = true;
    twDeb.instanceMatrix.needsUpdate = true;

    // ---- street-level wind streaks (cyclonic swirl, gust-modulated) --------
    for (let i = 0; i < STREAK_N; i++) {
      const s = streakState[i];
      s.a += s.w * gust * dt;
      const R = s.R + Math.sin(t * 0.9 + s.phase) * 1.6;
      dummy.position.set(Math.cos(s.a) * R, s.y + Math.sin(t * 1.7 + s.phase) * 0.12, Math.sin(s.a) * R);
      dummy.rotation.set(0, -s.a, 0);   // tangential to the swirl
      dummy.scale.set(s.len * (0.8 + 0.4 * gust), 0.045, 0.07);
      dummy.updateMatrix();
      streaks.setMatrixAt(i, dummy.matrix);
    }
    streaks.instanceMatrix.needsUpdate = true;
    streakMat.opacity = 0.22 + 0.1 * gust * 0.5 + f * 0.2;
  }

  function debug() {
    const out = {
      active, groupVisible: group.visible,
      theme: game.env.theme, weather: game.env.weather,
      tornadoSegs: TORN_SEGS, rings: TORN_RINGS.length,
      debris: DEBRIS_N, shards: SHARD_N,
      twisters: TWISTERS, twisterDebris: TWISTERS * TW_DEB_PER,
      streaks: STREAK_N,
      twRingIn: TW_RING_IN, twRingOut: TW_RING_OUT,
      // Twister material audit (Dusk review: no emissive/neon at twister
      // scale). funnelMat stays MeshStandardMaterial with emissive 0x000000;
      // twDebMat is plain MeshStandardMaterial, NOT additive blending.
      twFunnelEmissive: "#" + twFunnelMat.emissive.getHexString(),
      twFunnelEmissiveI: twFunnelMat.emissiveIntensity,
      twDebAdditive: twDebMat.blending === THREE.AdditiveBlending,
      twDebTransparent: !!twDebMat.transparent,
      twFunnelColor: "#" + twFunnelMat.color.getHexString(),
      twisterPos: [], tornadoTop: null, onScreen: 0,
    };
    for (const tw of twState) out.twisterPos.push([+tw.x.toFixed(2), +tw.z.toFixed(2)]);
    const v = new THREE.Vector3(TORN_POS.x, TORN_H * 0.5, TORN_POS.z);
    out.tornadoTop = [+TORN_POS.x, +TORN_H, +TORN_POS.z];
    if (ctx.camera) {
      v.project(ctx.camera);
      if (v.x >= -1 && v.x <= 1 && v.y >= -1 && v.z < 1) out.onScreen++;
    }
    return out;
  }

  function dispose() {
    for (const g of geos) g.dispose();
    group.removeFromParent();
  }

  return { group, mats, update, debug, dispose, get active() { return active; } };
}