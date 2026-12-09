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
//   3. 6-8 baby tornadoes scattered around the city ring (r=18..60 around
//      the origin, never inside the arena bounds |x|<=11, |z|<=8): mini
//      versions of the big funnel's stacked/segmented construction — varied
//      heights/widths (tall+thin and short+wide), varied segment counts, a
//      few slightly tilted — each kicking up spiralling rock debris. PLAIN
//      dull rock per Dusk's retraction: no emissive, no neon, no jagged
//      glowing lines at twister scale. The cyber identity lives on the big
//      tornado only. VISUAL ONLY — gameplay/sensors/structures untouched.
//      (Dusk round 3: the neon blue/pink wind-streak system was REMOVED —
//      "color lines of shit ... get rid of those ... more baby tornado
//      versions of the big tornado".)
// The rig owns its own particle systems; the shared precipitation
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
const TWISTERS = 7;
const MAX_TW_SEGS = 11;
const TW_DEB_PER = 12;
// Twisters live OUT in the environment: a mid-ground ring r=18..60 around the
// origin (near/around the tornado's zone), never inside the arena bounds
// (|x| <= 11, |z| <= 8). Scattered spots — four in the forward arc that the
// default camera looks through (bearing ~232°, same side as the big tornado),
// three further around the ring for depth when orbiting.
const TW_RING_IN = 18, TW_RING_OUT = 60;
const TW_SPOTS = [
  { a: 3.75, r: 26 }, { a: 3.98, r: 34 }, { a: 4.19, r: 45 }, { a: 4.40, r: 55 },
  { a: 2.10, r: 30 }, { a: 2.90, r: 42 }, { a: 5.40, r: 38 },
];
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
  const mats = [funnelMat, ringMat, debrisMat, shardMat, twFunnelMat, twDebMat];

  // ---- instanced meshes (6 draw calls total) --------------------------------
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

  const twFunnel = new THREE.InstancedMesh(unitCyl, twFunnelMat, TWISTERS * MAX_TW_SEGS);
  twFunnel.frustumCulled = false;
  twFunnel.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(twFunnel);

  const twDeb = new THREE.InstancedMesh(box, twDebMat, TWISTERS * TW_DEB_PER);
  twDeb.frustumCulled = false;
  twDeb.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  twDeb.renderOrder = 4;
  group.add(twDeb);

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

  // Baby tornadoes roam in POLAR coordinates inside the annulus r=18..60
  // around the origin — mid-ground environment, never inside the arena bounds
  // (|x| <= 11, |z| <= 8). Polar motion guarantees r >= TW_RING_IN at all
  // times (straight-line waypoints could chord through the arena interior),
  // so max(|x|,|z|) >= 18/√2 ≈ 12.7 > 11 always holds.
  // Each twister is a mini version of the big funnel's stacked/segmented
  // construction: per-twister profile (segment count, height, radii, tilt)
  // precomputed once — no clones, no per-frame allocations.
  const TW_PROFILES = [
    { segs: 9, h: 8.5, r0: 0.50, r1: 2.2, tilt: 0.00, spin: 1.6 },  // tall + thin
    { segs: 6, h: 4.2, r0: 0.70, r1: 2.9, tilt: 0.18, spin: 2.2 },  // short + wide, tilted
    { segs: 11, h: 9.5, r0: 0.40, r1: 1.7, tilt: -0.12, spin: 1.3 }, // tallest, thin, leaned
    { segs: 7, h: 5.5, r0: 0.60, r1: 2.4, tilt: 0.00, spin: 1.9 },
    { segs: 5, h: 3.4, r0: 0.80, r1: 2.6, tilt: 0.22, spin: 2.6 },  // stubby, tilted
    { segs: 8, h: 7.0, r0: 0.50, r1: 2.0, tilt: 0.00, spin: 1.7 },
    { segs: 10, h: 8.0, r0: 0.45, r1: 1.9, tilt: -0.20, spin: 1.4 }, // tall, leaned the other way
  ];
  const twState = Array.from({ length: TWISTERS }, (_, i) => {
    const spot = TW_SPOTS[i % TW_SPOTS.length];
    const p = TW_PROFILES[i % TW_PROFILES.length];
    const segH = p.h / p.segs;
    // Precompute the stepped funnel (same construction as the big tornado:
    // radius eases from r0 to r1 along the height).
    const segR = new Float32Array(MAX_TW_SEGS);
    const segY = new Float32Array(MAX_TW_SEGS);
    for (let si = 0; si < p.segs; si++) {
      const t = si / (p.segs - 1);
      segR[si] = p.r0 + (p.r1 - p.r0) * Math.pow(t, 0.85);
      segY[si] = segH * (si + 0.5);
    }
    return {
      a: spot.a, r: spot.r,
      da: (0.015 + Math.random() * 0.03) * (i % 2 ? 1 : -1),
      dr: (Math.random() - 0.5) * 0.5,
      retarget: 1 + Math.random() * 2,
      x: 0, z: 0, spin: Math.random() * Math.PI * 2,
      segs: p.segs, h: p.h, segH, tilt: p.tilt, spinRate: p.spin,
      segR, segY,
    };
  });
  function retargetTwister(tw) {
    tw.da = (0.015 + Math.random() * 0.03) * (Math.random() < 0.5 ? 1 : -1);
    tw.dr = (Math.random() - 0.5) * 0.5;
    tw.retarget = 3 + Math.random() * 4;
  }
  for (const tw of twState) {
    tw.x = Math.cos(tw.a) * tw.r;
    tw.z = Math.sin(tw.a) * tw.r;
  }

  // Debris kick-up per twister: orbit radius and rise ceiling scale with the
  // twister's own size so tall thin vortices throw higher, wider ones wider.
  const twDebState = Array.from({ length: TWISTERS * TW_DEB_PER }, (_, idx) => {
    const tw = twState[idx % TWISTERS];
    const baseR = tw.segR[tw.segs - 1];
    return {
      a: Math.random() * Math.PI * 2,
      R: baseR * (0.7 + Math.random() * 1.3),
      y: Math.random() * tw.h * 0.35,
      yMax: tw.h * (0.35 + Math.random() * 0.35),
      rise: 0.5 + Math.random() * 0.9 + tw.h * 0.05,
      w: 1.8 + Math.random() * 2.2,
      sc: 0.07 + Math.random() * 0.07 + tw.h * 0.006,
    };
  });

  let active = false;

  function update(dt, ts, flash) {
    active = game.env.theme === "CYBER" && game.env.weather === "HURRICANE";
    group.visible = active;
    if (!active) return;

    const t = ts * 0.001;
    const f = flash > 0.01 ? flash : 0;

    // Global cyclonic gust envelope — drives debris swirl + twister drift.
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

    // ---- baby tornadoes roaming the environment ring (polar, r >= 18) ------
    // Same stacked/segmented construction as the big funnel, at city scale:
    // stepped radii, per-segment counter-spin, gentle sway and a fixed lean
    // per twister. Plain dull rock — no emissive, no neon (Dusk retraction).
    for (let ti = 0; ti < TWISTERS; ti++) {
      const tw = twState[ti];
      tw.spin += dt * tw.spinRate * 4.5;
      tw.retarget -= dt;
      if (tw.retarget <= 0) retargetTwister(tw);
      tw.a += tw.da * dt * (0.8 + 0.4 * gust);
      tw.r += tw.dr * dt;
      if (tw.r < TW_RING_IN) { tw.r = TW_RING_IN; tw.dr = Math.abs(tw.dr); }
      else if (tw.r > TW_RING_OUT) { tw.r = TW_RING_OUT; tw.dr = -Math.abs(tw.dr); }
      tw.x = Math.cos(tw.a) * tw.r;
      tw.z = Math.sin(tw.a) * tw.r;
      // Lean grows with height (fixed direction per twister) + slow sway.
      const leanX = Math.cos(tw.spin * 0.05) * tw.tilt;
      const leanZ = Math.sin(tw.spin * 0.05) * tw.tilt;
      for (let si = 0; si < tw.segs; si++) {
        const sway = 0.035 * si;
        dummy.position.set(
          tw.x + Math.sin(tw.spin + si * 0.9) * sway + leanX * tw.segY[si],
          tw.segY[si],
          tw.z + Math.cos(tw.spin + si * 0.9) * sway + leanZ * tw.segY[si]);
        dummy.rotation.set(0, tw.spin * (1.7 - si * 0.09) * (si % 2 ? 1 : -1), 0);
        dummy.scale.set(tw.segR[si], tw.segH * 1.05, tw.segR[si]);
        dummy.updateMatrix();
        twFunnel.setMatrixAt(ti * MAX_TW_SEGS + si, dummy.matrix);
      }
      // Kicked-up rock debris spiralling up around the vortex (plain dust,
      // no glow — see Dusk review note at the top of this file). Ceiling and
      // spread scale with the twister's own height/width.
      for (let di = 0; di < TW_DEB_PER; di++) {
        const p = twDebState[ti * TW_DEB_PER + di];
        p.a += p.w * gust * dt;
        p.y += p.rise * dt;
        if (p.y > p.yMax) { p.y = 0.06 + Math.random() * 0.2; p.R = tw.segR[tw.segs - 1] * (0.7 + Math.random() * 1.3); }
        const spread = 1 + (p.y / tw.h) * 0.5;
        dummy.position.set(
          tw.x + Math.cos(p.a) * p.R * spread,
          p.y,
          tw.z + Math.sin(p.a) * p.R * spread);
        dummy.rotation.set(0, p.a, 0);
        const sc = p.sc * (0.85 + 0.25 * Math.sin(t * 6 + di));
        dummy.scale.set(sc, sc, sc);
        dummy.updateMatrix();
        twDeb.setMatrixAt(ti * TW_DEB_PER + di, dummy.matrix);
      }
    }
    twFunnel.instanceMatrix.needsUpdate = true;
    twDeb.instanceMatrix.needsUpdate = true;
  }

  function debug() {
    const out = {
      active, groupVisible: group.visible,
      theme: game.env.theme, weather: game.env.weather,
      tornadoSegs: TORN_SEGS, rings: TORN_RINGS.length,
      debris: DEBRIS_N, shards: SHARD_N,
      twisters: TWISTERS, twisterDebris: TWISTERS * TW_DEB_PER,
      // Wind-streak particle system REMOVED per Dusk round-3 review
      // ("color lines of shit ... get rid of those"). Assert streaks === 0.
      streaks: 0,
      twRingIn: TW_RING_IN, twRingOut: TW_RING_OUT,
      // Twister material audit (Dusk review: no emissive/neon at twister
      // scale). funnelMat stays MeshStandardMaterial with emissive 0x000000;
      // twDebMat is plain MeshStandardMaterial, NOT additive blending.
      twFunnelEmissive: "#" + twFunnelMat.emissive.getHexString(),
      twFunnelEmissiveI: twFunnelMat.emissiveIntensity,
      twDebAdditive: twDebMat.blending === THREE.AdditiveBlending,
      twDebTransparent: !!twDebMat.transparent,
      twFunnelColor: "#" + twFunnelMat.color.getHexString(),
      twisterPos: [], twisterProfiles: [], twisterOnScreen: 0,
      tornadoTop: null, onScreen: 0,
    };
    for (const tw of twState) {
      out.twisterPos.push([+tw.x.toFixed(2), +tw.z.toFixed(2)]);
      const rec = { segs: tw.segs, h: tw.h, tilt: tw.tilt, r: +tw.r.toFixed(1) };
      if (ctx.camera) {
        const pv = new THREE.Vector3(tw.x, tw.h * 0.5, tw.z).project(ctx.camera);
        rec.ndc = [+pv.x.toFixed(2), +pv.y.toFixed(2)];
      }
      out.twisterProfiles.push(rec);
    }
    const v = new THREE.Vector3(TORN_POS.x, TORN_H * 0.5, TORN_POS.z);
    out.tornadoTop = [+TORN_POS.x, +TORN_H, +TORN_POS.z];
    if (ctx.camera) {
      v.project(ctx.camera);
      if (v.x >= -1 && v.x <= 1 && v.y >= -1 && v.z < 1) out.onScreen++;
      // Count twisters visible from the current camera (mid-funnel height).
      for (const tw of twState) {
        v.set(tw.x, tw.h * 0.5, tw.z).project(ctx.camera);
        if (v.x >= -1 && v.x <= 1 && v.y >= -1 && v.z < 1) out.twisterOnScreen++;
      }
    }
    return out;
  }

  function dispose() {
    for (const g of geos) g.dispose();
    group.removeFromParent();
  }

  return { group, mats, update, debug, dispose, get active() { return active; } };
}