// Arctic living rig (issue #255): an animated layer over the glacier-outpost
// diorama. It owns the aerial lift cycle, observatory dome sweep, radio beacon
// pulse, bobbing fjord floes + wildlife, chimney smoke, and weather-reactive
// snowstorm / aurora curtains. Geometry ownership is split with the static
// layer: floes and the dome aperture/telescope are drawn here, everything else
// static lives in decor/arctic*.js. Update is allocation-free.
import { ARCTIC_PAL as P, PROPS, CABLE, COVE, DOME } from "../decor/arctic-tables.js";
import { EXPEDITION_PROPS } from "../decor/arctic-expedition-tables.js";
import {
  ICE_FISHER, FISHING_ROD, ICE_HOLE, GONDOLA_RIDERS, TOWER_TIER, TOWER_TOP,
  BALLOON_AIR, BALLOON_PKG, TOWER_TIERS, TOWER_TIER_TIME, TOWER_TIER_H,
} from "./arctic-props.js";
import { createArcticLife } from "./arctic-life.js";
import {
  CABLE_OFF, DOME_SWEEP_RATE, GONDOLA_CYCLE, GONDOLA_MIN_S, GONDOLA_MAX_S,
  approach, prepareCable, sampleGondola, sampleRoute, beaconPulse,
  STORM_TABLES, AURORA_RIBBONS, AURORA_COLS, AURORA_BANDS,
} from "./arctic-motion.js";
import { arcticDayLook, arcticDayNow } from "../arctic-day.js";
import { createSkyCelestials } from "../decor/sky-celestials.js";

const STD_MAX = 3200;
const GLOW_MAX = 640;
// worm#382: sun/moon billboard scales on the far celestial arc (~149 units
// out), sized so the disc reads ~1.5° across with a soft ~5° halo.
const SUN_BACKDROP_SCALE = 15;
const MOON_BACKDROP_SCALE = 9.5;
const AURORA_MAX = AURORA_RIBBONS.length * AURORA_COLS * AURORA_BANDS;
const SPINDRIFT_COUNT = 36;
const SMOKE_PUFFS = 4;
const DOME_FALLBACK = Object.freeze({
  id: "observatory-dome", x: DOME.x, y: DOME.baseY, z: DOME.z,
  pivotY: DOME.pivotY, radius: DOME.radius,
});
const DOME_SLITS = [
  { y: 0.29, h: 0.56, r: 1.67 },
  { y: 0.89, h: 0.52, r: 1.39 },
  { y: 1.44, h: 0.46, r: 1.09 },
  { y: 1.93, h: 0.41, r: 0.79 },
  { y: 2.36, h: 0.35, r: 0.49 },
];

export function createArcticRig(THREE, ctx) {
  const { box, scene, game } = ctx;
  const arenaAnchors = ctx.anchors;
  const sandboxAnchors = ctx.sandboxAnchors || (ctx.sandboxMode ? ctx.anchors : null);
  let anchors = arenaAnchors;
  const sandboxMode = () => game.sandbox === true;

  const matStd = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.82, metalness: 0.04,
  });
  const matGlow = new THREE.MeshBasicMaterial({
    color: 0xffffff, toneMapped: false,
  });
  const matAurora = new THREE.MeshBasicMaterial({
    color: 0xffffff, fog: false, toneMapped: false, transparent: true,
    opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const stdMesh = new THREE.InstancedMesh(box, matStd, STD_MAX);
  const glowMesh = new THREE.InstancedMesh(box, matGlow, GLOW_MAX);
  const auroraMesh = new THREE.InstancedMesh(box, matAurora, AURORA_MAX);
  for (const m of [stdMesh, glowMesh, auroraMesh]) {
    m.frustumCulled = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.count = 0;
    scene.add(m);
  }
  auroraMesh.visible = false;
  auroraMesh.renderOrder = 4;

  // worm#382: sun/moon are soft sky-backdrop billboards (shared pattern in
  // decor/sky-celestials.js), not voxel blocks hanging in the scene. Null
  // without Sprite support — callers treat the layer as optional.
  const celestials = createSkyCelestials(THREE);
  if (celestials) scene.add(celestials.group);

  // --- Template compilation -------------------------------------------------
  const TEMPLATE_SRC = Object.assign({}, PROPS, EXPEDITION_PROPS, {
    IceFisher: ICE_FISHER,
    FishingRod: FISHING_ROD,
    IceHole: ICE_HOLE,
    gondolaRiders: GONDOLA_RIDERS,
    towerTier: TOWER_TIER,
    towerTop: TOWER_TOP,
    balloonAir: BALLOON_AIR,
    balloonPkg: BALLOON_PKG,
  });
  const TEMPLATES = {};
  for (const [name, tmpl] of Object.entries(TEMPLATE_SRC)) {
    TEMPLATES[name] = tmpl.map((rel) => {
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(rel.x, rel.y + rel.sy / 2, rel.z),
        new THREE.Quaternion(),
        new THREE.Vector3(rel.sx, rel.sy, rel.sz),
      );
      return { m, color: new THREE.Color(rel.c), glow: rel.k === "g" };
    });
  }

  const v = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const eul = new THREE.Euler();
  const quat = new THREE.Quaternion();
  const parentM = new THREE.Matrix4();
  const outM = new THREE.Matrix4();
  const col = new THREE.Color();
  const routeOut = { x: 0, z: 0, dx: 0, dz: 0 };
  const pA = { x: 0, z: 0 };
  const pB = { x: 0, z: 0 };
  const pC = { x: 0, z: 0 };
  const pD = { x: 0, z: 0 };
  let si = 0, gi = 0, ai = 0;
  let dropped = 0;

  function putMatrix(layerGlow, matrix, color) {
    if (layerGlow) {
      if (gi >= GLOW_MAX) { dropped++; return; }
      glowMesh.setMatrixAt(gi, matrix);
      glowMesh.setColorAt(gi, color);
      gi++;
    } else {
      if (si >= STD_MAX) { dropped++; return; }
      stdMesh.setMatrixAt(si, matrix);
      stdMesh.setColorAt(si, color);
      si++;
    }
  }

  function drawRaw(layerGlow, x, y, z, sx, sy, sz, color, yaw = 0, pitch = 0, roll = 0) {
    v.set(x, y, z);
    eul.set(pitch, yaw, roll, "YXZ");
    quat.setFromEuler(eul);
    scl.set(sx, sy, sz);
    outM.compose(v, quat, scl);
    putMatrix(layerGlow, outM, color);
  }

  function drawAurora(x, y, z, sx, sy, sz, color, yaw = 0) {
    if (ai >= AURORA_MAX) { dropped++; return; }
    v.set(x, y, z);
    eul.set(0, yaw, 0, "YXZ");
    quat.setFromEuler(eul);
    scl.set(sx, sy, sz);
    outM.compose(v, quat, scl);
    auroraMesh.setMatrixAt(ai, outM);
    auroraMesh.setColorAt(ai, color);
    ai++;
  }

  /** Draw a prop template. Base y = py; pitch/roll/lift pivot at the base. */
  function drawProp(name, px, py, pz, yaw, s = 1, pitch = 0, roll = 0, lift = 0, sy = null, dx = 0, dz = 0) {
    const parts = TEMPLATES[name];
    if (!parts) return;
    const sc = sy != null ? sy : s;
    v.set(px + dx, py + lift, pz + dz);
    eul.set(pitch, yaw, roll, "YXZ");
    quat.setFromEuler(eul);
    scl.set(s, sc, s);
    parentM.compose(v, quat, scl);
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      outM.multiplyMatrices(parentM, part.m);
      putMatrix(part.glow, outM, part.color);
    }
  }

  function localPoint(px, pz, yaw, lx, lz, out) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    out.x = px + lx * c + lz * s;
    out.z = pz - lx * s + lz * c;
    return out;
  }

  // --- Entity state (allocated once) ---------------------------------------
  const life = createArcticLife();
  const { penguins, seals, narwhals, walkers, fishers, terns, dogRoute } = life;
  let dogDist = life.dogDist;
  const floeLift = new Float64Array(24);

  const motionInfo = {
    penguin: [0, 0, 0], penguinFloe: 0, floeBob0: 0,
    walker: [0, 0], dog: [0, 0], balloon: [0, 0, 0],
    gondola: [0, 0, 0], gondolaB: [0, 0, 0], narwhal: [0, 0, 0],
    tern: [0, 0, 0], terns: terns.length,
  };
  const day = {
    phase: 0, sunEl: 0, day: 0, night: 0, twilight: 0,
    sunColor: "", ambColor: "", fillColor: "", nightBg: "", duskBg: "",
    sunGlow: "", moonGlow: "", dayMul: 0, sunMul: 0, fillMul: 0, starAlpha: 0,
  };

  let lastGen = -1;
  let wasActive = false;
  let t = 0;
  let storm = 0;
  let aurora = 0;
  let smokeCount = 0;
  let spindriftCount = 0;
  let floeCount = 0;
  let lastPulse = 0;
  let reactionUntil = 0, reactionPower = 0, reactionKind = "aurora", reactionNow = 0, reactionKindNow = "";
  let domAngle = 0;
  let cableA = prepareCable(CABLE.upper, CABLE.lower, CABLE_OFF);
  let cableB = prepareCable(CABLE.upper, CABLE.lower, -CABLE_OFF);
  const gA = { x: 0, y: 0, z: 0, yaw: 0, s: 0, progress: 0, dir: 1, moving: false, dwell: false };
  const gB = { x: 0, y: 0, z: 0, yaw: 0, s: 0, progress: 0, dir: 1, moving: false, dwell: false };

  function resolveCable() {
    const sandbox = anchors === sandboxAnchors;
    const up = anchors && anchors.cableUpper && anchors.cableUpper.n > 0 ? anchors.cableUpper[0] : null;
    const lo = anchors && anchors.cableLower && anchors.cableLower.n > 0 ? anchors.cableLower[0] : null;
    const upper = up && up.id ? up : (sandbox ? null : CABLE.upper);
    const lower = lo && lo.id ? lo : (sandbox ? null : CABLE.lower);
    if (!upper || !lower) { cableA = null; cableB = null; return; }
    cableA = prepareCable(upper, lower, CABLE_OFF);
    cableB = prepareCable(upper, lower, -CABLE_OFF);
  }

  function resetState() {
    t = 0;
    dogDist = life.dogDist;
    storm = 0;
    aurora = 0;
    smokeCount = 0;
    spindriftCount = 0;
    floeCount = 0;
    lastPulse = 0;
    reactionUntil = 0; reactionPower = 0; reactionKind = "aurora"; reactionNow = 0; reactionKindNow = "";
    domAngle = 0;
    motionInfo.gondola[0] = motionInfo.gondola[1] = motionInfo.gondola[2] = 0;
    motionInfo.gondolaB[0] = motionInfo.gondolaB[1] = motionInfo.gondolaB[2] = 0;
    motionInfo.penguinFloe = 0;
    motionInfo.floeBob0 = 0;
  }

  function updateMesh() {
    stdMesh.count = si;
    glowMesh.count = gi;
    auroraMesh.count = ai;
    auroraMesh.visible = ai > 0;
    matAurora.opacity = 0.55 * aurora;
    if (si) {
      stdMesh.instanceMatrix.needsUpdate = true;
      if (stdMesh.instanceColor) stdMesh.instanceColor.needsUpdate = true;
    }
    if (gi) {
      glowMesh.instanceMatrix.needsUpdate = true;
      if (glowMesh.instanceColor) glowMesh.instanceColor.needsUpdate = true;
    }
    if (ai) {
      auroraMesh.instanceMatrix.needsUpdate = true;
      if (auroraMesh.instanceColor) auroraMesh.instanceColor.needsUpdate = true;
    }
  }

  // worm#382: the sun/moon ride a distant celestial arc as soft additive
  // billboards on the sky backdrop instead of 5-cube voxel crosses floating
  // in the scene. Same angular path as the old blocks (cos/sin arc behind the
  // diorama), pushed out to ~149 units so they read as sky, with alpha fading
  // through the horizon band so discs rise/set softly.
  function drawSunMoonStars(polarNight) {
    if (celestials) {
      if (polarNight) {
        celestials.hide();
      } else {
        const theta = day.phase * Math.PI * 2;
        const sunEl = Math.sin(theta);
        const sunAlpha = sunEl > -0.06 ? Math.min(1, (sunEl + 0.06) / 0.12) : 0;
        celestials.setSun(
          Math.cos(theta) * 112,
          8 + Math.max(-0.06, sunEl) * 20,
          -98 - Math.max(0, sunEl) * 7,
          day.sunGlow, SUN_BACKDROP_SCALE, sunAlpha,
        );
        const mt = theta + Math.PI;
        const moonEl = -sunEl;
        const moonAlpha = moonEl > 0.02 ? Math.min(1, (moonEl - 0.02) / 0.12) : 0;
        celestials.setMoon(
          Math.cos(mt) * 112,
          8 + Math.max(0, moonEl) * 20,
          -98 - Math.max(0, moonEl) * 7,
          day.moonGlow, MOON_BACKDROP_SCALE, moonAlpha,
        );
      }
    }
    const starAlpha = polarNight ? 0.95 : day.starAlpha;
    if (starAlpha > 0.02) {
      for (let i = 0; i < 56; i++) {
        const az = (i / 56) * Math.PI * 2 + (i % 5) * 0.17;
        const el = 0.16 + ((i * 37) % 53) / 53 * 1.05;
        const r = 74;
        const x = Math.cos(az) * Math.cos(el) * r;
        const y = 4 + Math.sin(el) * 18;
        const z = -60 - Math.abs(Math.cos(az)) * 6;
        const sz = 0.22 + ((i * 13) % 5) * 0.07;
        col.set("#e0f2fe").multiplyScalar(0.35 + 0.65 * starAlpha);
        drawRaw(true, x, y, z, sz, sz, sz, col);
      }
    }
  }

  function drawFloes() {
    const fl = anchors && anchors.floes;
    const n = fl ? Math.min(fl.n, floeLift.length) : 0;
    floeCount = n;
    for (let i = 0; i < n; i++) {
      const f = fl[i];
      const w = t * 0.7 + i * 0.91;
      const bob = Math.sin(w) * 0.045 + Math.sin(w * 0.63 + 1.3) * 0.025
        + storm * Math.sin(t * 1.6 + i) * 0.02;
      const roll = Math.sin(w * 1.2) * 0.025 + storm * Math.sin(t * 1.7 + i) * 0.02;
      const yaw = f.yaw + Math.sin(t * 0.25 + i * 0.6) * 0.025;
      floeLift[i] = bob;
      if (i === 0) motionInfo.floeBob0 = bob;
      const base = f.y - 0.25 + bob;
      col.set(P.ICE_M);
      drawRaw(false, f.x, base, f.z, f.w * 0.92, 0.2, f.d * 0.92, col, yaw, 0, roll);
      col.set(P.ICE_L);
      drawRaw(false, f.x, base + 0.12, f.z, f.w, 0.16, f.d, col, yaw, 0, roll);
      col.set(P.SNOW_L);
      drawRaw(false, f.x, base + 0.195, f.z, f.w * 0.76, 0.11, f.d * 0.76, col, yaw, 0, roll);
    }
  }

  function drawGondola(g, cabinIdx) {
    const sway = storm * (0.055 * Math.sin(t * 1.8 + 0.4) + 0.02 * Math.sin(t * 2.7));
    const pitch = storm * 0.015 * Math.sin(t * 1.3 + cabinIdx * 1.9);
    drawProp("gondola", g.x, g.y, g.z, g.yaw, 1, pitch, sway);
    drawProp("gondolaRiders", g.x, g.y, g.z, g.yaw, 1, pitch, sway);
    if (cabinIdx === 0) {
      motionInfo.gondola[0] = g.x; motionInfo.gondola[1] = g.y; motionInfo.gondola[2] = g.z;
    } else {
      motionInfo.gondolaB[0] = g.x; motionInfo.gondolaB[1] = g.y; motionInfo.gondolaB[2] = g.z;
    }
  }

  function drawDome() {
    const da = anchors && anchors.dome && anchors.dome.n > 0 ? anchors.dome[0] : null;
    const d = da && da.id === "observatory-dome" ? da : DOME_FALLBACK;
    domAngle = t * DOME_SWEEP_RATE;
    const sa = Math.sin(domAngle), ca = Math.cos(domAngle);
    for (let i = 0; i < DOME_SLITS.length; i++) {
      const seg = DOME_SLITS[i];
      const px = d.x + sa * seg.r, pz = d.z + ca * seg.r;
      col.set(P.BRASS_L);
      drawRaw(false, px, d.pivotY + seg.y, pz, 0.44, seg.h, 0.13, col, domAngle);
      col.set(P.STEEL_D);
      drawRaw(false, px + sa * 0.05, d.pivotY + seg.y, pz + ca * 0.05, 0.28, seg.h * 0.91, 0.1, col, domAngle);
    }
    const telY = d.pivotY + 0.95;
    const tr = 1.35;
    col.set(P.BRASS);
    drawRaw(false, d.x + sa * tr, telY, d.z + ca * tr, 0.28, 0.28, 1.25, col, domAngle);
    col.set(P.AMBER_L).multiplyScalar(0.85);
    drawRaw(true, d.x + sa * (tr + 0.68), telY, d.z + ca * (tr + 0.68), 0.2, 0.2, 0.08, col, domAngle);
    col.set(P.STEEL_D);
    drawRaw(false, d.x, telY - 0.12, d.z, 0.55, 0.24, 0.55, col, domAngle);
  }

  function drawSmoke() {
    const ch = anchors && anchors.chimneys;
    const n = ch ? ch.n : 0;
    smokeCount = 0;
    for (let i = 0; i < n; i++) {
      const c = ch[i];
      const phase = c.phase != null ? c.phase : c.x * 0.37 + c.z * 0.23;
      for (let k = 0; k < SMOKE_PUFFS; k++) {
        const age = (((t * 0.19 + k * 0.25 + phase * 0.1) % 1) + 1) % 1;
        const rise = age * 3.0;
        const drift = age * age * (0.8 + 2.0 * storm);
        const x = c.x + drift * 0.9 + Math.sin(t * 0.9 + phase + k * 1.7) * 0.22 * age;
        const z = c.z - drift * 0.25 + Math.cos(t * 0.8 + phase + k * 1.3) * 0.18 * age;
        const size = (0.16 + 0.3 * age) * (1 - 0.35 * age * age);
        col.set(age < 0.5 ? "#c9d6e2" : "#e4edf4").multiplyScalar((0.82 - 0.3 * age) * (1 - 0.2 * storm));
        drawRaw(false, x, c.topY + 0.12 + rise, z, size, size * 0.9, size, col);
        smokeCount++;
      }
    }
  }

  function drawBeacon() {
    const bcn = anchors && anchors.beacon && anchors.beacon.n > 0 ? anchors.beacon[0] : null;
    const has = !!(bcn && bcn.id === "beacon");
    const bx = has ? bcn.x : 20.2;
    const bz = has ? bcn.z : -5.2;
    const tipY = has ? bcn.tipY : 7.02;
    const phase = has ? bcn.phase || 0 : 0;
    lastPulse = beaconPulse(t, phase);
    const hs = 0.36 + 0.42 * lastPulse;
    col.set(P.BEACON).multiplyScalar(0.35 + 0.55 * lastPulse);
    drawRaw(true, bx, tipY - 0.26, bz, hs, hs, hs, col);
  }

  function drawWeather() {
    // Snowstorm: frosty roof caps, leeward drifts, warm window glow, spindrift.
    if (storm > 0.015) {
      const k = storm;
      for (let i = 0; i < STORM_TABLES.caps.length; i++) {
        const c = STORM_TABLES.caps[i];
        const sy = c.h * k;
        if (sy < 0.01) continue;
        const s = 0.86 + 0.14 * k;
        col.set(c.color);
        drawRaw(false, c.x, c.y + (c.off + c.h * 0.5) * k, c.z, c.w * s, sy, c.d * s, col, c.yaw);
      }
      for (let i = 0; i < STORM_TABLES.drifts.length; i++) {
        const dr = STORM_TABLES.drifts[i];
        const sy = dr.h * k;
        if (sy < 0.01) continue;
        const s = 0.8 + 0.2 * k;
        col.set(dr.color);
        drawRaw(false, dr.x, dr.y + sy * 0.5, dr.z, dr.w * s, sy, dr.d * s, col, dr.yaw);
      }
      for (let i = 0; i < STORM_TABLES.windows.length; i++) {
        const w = STORM_TABLES.windows[i];
        const b = 0.95 + 0.6 * k + 0.12 * k * Math.sin(t * 2.2 + i * 0.7);
        col.set(w.color).multiplyScalar(b);
        drawRaw(true, w.x, w.y, w.z, w.w, w.h, w.d, col, w.yaw);
      }
    }
    // Slanted snow streaks racing along the wind, strongest during SNOWSTORM.
    if (storm > 0.015) {
      const n = Math.round(SPINDRIFT_COUNT * Math.min(1, storm * 1.25));
      for (let i = 0; i < n; i++) {
        const speed = 5.5 + (i % 4) * 0.9;
        const span = 86;
        const q = ((((i * 17.3 + t * speed) % span) + span) % span) - span / 2;
        const x = q * 0.92;
        const lane = i % 11;
        const z = -24 + lane * 5.2 - q * 0.15;
        const y = 0.5 + (i % 5) * 0.33 + Math.sin(t * 1.1 + i) * 0.12;
        const len = 1.4 + (i % 4) * 0.55;
        col.set("#e8f2fb").multiplyScalar(0.35 + 0.45 * storm);
        drawRaw(true, x, y, z, len, 0.14, 0.4, col, 0.16);
        spindriftCount++;
      }
    } else {
      spindriftCount = 0;
    }
    // Aurora: undulating mint/violet curtains on a dedicated additive batch.
    if (aurora > 0.01) {
      for (let r = 0; r < AURORA_RIBBONS.length; r++) {
        const rib = AURORA_RIBBONS[r];
        const step = rib.len / (AURORA_COLS - 1);
        const bandH = rib.height / AURORA_BANDS;
        for (let c = 0; c < AURORA_COLS; c++) {
          const q = c / (AURORA_COLS - 1);
          const edge = 0.55 + 0.45 * Math.sin(q * Math.PI);
          const wave = Math.sin(c * 0.42 + t * rib.spd + rib.ph);
          const wave2 = Math.sin(c * 0.21 - t * rib.spd * 0.6 + rib.ph * 1.7);
          const bx = (q - 0.5) * rib.len + wave2 * 0.6;
          for (let b = 0; b < AURORA_BANDS; b++) {
            const x = bx + rib.lean * (b / AURORA_BANDS) + wave * 0.25;
            const sy = (bandH * 1.35) * edge * (0.9 + 0.18 * Math.sin(c * 0.7 + t * rib.spd * 1.7 + rib.ph));
            const y = rib.y + wave * rib.amp + b * bandH + sy * 0.5;
            col.set(rib.color).multiplyScalar((0.85 - b * 0.2) * edge);
            drawAurora(x, y, rib.z - b * 0.35, step * 1.2, sy, 0.55, col);
          }
        }
      }
    }
  }

  function drawSandboxDome(d) {
    domAngle = t * DOME_SWEEP_RATE;
    const sa = Math.sin(domAngle), ca = Math.cos(domAngle);
    for (let i = 0; i < DOME_SLITS.length; i++) {
      const seg = DOME_SLITS[i];
      const px = d.x + sa * seg.r, pz = d.z + ca * seg.r;
      col.set(P.BRASS_L);
      drawRaw(false, px, d.pivotY + seg.y, pz, 0.44, seg.h, 0.13, col, domAngle);
      col.set(P.STEEL_D);
      drawRaw(false, px + sa * 0.05, d.pivotY + seg.y, pz + ca * 0.05, 0.28, seg.h * 0.91, 0.1, col, domAngle);
    }
    const telY = d.pivotY + 0.95;
    const tr = 1.35;
    col.set(P.BRASS);
    drawRaw(false, d.x + sa * tr, telY, d.z + ca * tr, 0.28, 0.28, 1.25, col, domAngle);
    col.set(P.AMBER_L).multiplyScalar(0.85);
    drawRaw(true, d.x + sa * (tr + 0.68), telY, d.z + ca * (tr + 0.68), 0.2, 0.2, 0.08, col, domAngle);
    col.set(P.STEEL_D);
    drawRaw(false, d.x, telY - 0.12, d.z, 0.55, 0.24, 0.55, col, domAngle);
  }

  // Streamed Sandbox path: draws ONLY from live window anchors — no authored
  // origin fallbacks (dome/beacon/cable) while roaming negative chunks.
  function updateSandbox() {
    stdMesh.visible = true;
    glowMesh.visible = true;
    auroraMesh.visible = false;
    matAurora.opacity = 0;
    smokeCount = 0; spindriftCount = 0;
    drawFloes();
    drawSmoke();
    const dm = anchors && anchors.dome;
    const dn = dm ? Math.min(dm.n, 4) : 0;
    for (let i = 0; i < dn; i++) drawSandboxDome(dm[i]);
    const bcn = anchors && anchors.beacon;
    const bn = bcn ? Math.min(bcn.n, 8) : 0;
    for (let i = 0; i < bn; i++) {
      const b = bcn[i];
      const pulse = beaconPulse(t, b.phase || 0);
      const hs = 0.36 + 0.42 * pulse;
      col.set(P.BEACON).multiplyScalar(0.35 + 0.55 * pulse);
      drawRaw(true, b.x, (b.tipY || (b.y + 0.8)) - 0.26, b.z, hs, hs, hs, col);
      lastPulse = pulse;
    }
    // The streamed aerial lift is arena-only: sandbox windows rebuild as the
    // player roams, so a re-paired cable made the cabins pop between stations.
  }

  function update(dt, ts) {
    const sandbox = sandboxMode();
    const active = !!(game.env && game.env.theme === "ARCTIC" && (!sandbox || !!sandboxAnchors));
    if (!active) {
      if (wasActive) resetState();
      wasActive = false;
      lastGen = -1;
      stdMesh.count = 0; glowMesh.count = 0; auroraMesh.count = 0;
      stdMesh.visible = false; glowMesh.visible = false; auroraMesh.visible = false;
      matAurora.opacity = 0;
      if (celestials) celestials.hide();
      si = 0; gi = 0; ai = 0;
      return;
    }
    if (!wasActive) {
      resetState();
      wasActive = true;
      lastGen = -1;
    }
    anchors = sandbox ? sandboxAnchors : arenaAnchors;
    const gen = anchors && anchors.gen;
    if (gen !== lastGen) {
      lastGen = gen;
      resetState();
      resolveCable();
    }
    const dts = dt > 0 ? Math.min(0.1, dt) : 0;
    t += dts;
    si = 0; gi = 0; ai = 0; dropped = 0;
    smokeCount = 0; spindriftCount = 0;
    stdMesh.visible = true;
    glowMesh.visible = true;

    const weather = game.env.weather;
    reactionNow = ts < reactionUntil ? reactionPower : 0;
    reactionKindNow = ts < reactionUntil ? reactionKind : "";
    const stormTarget = weather === "SNOWSTORM" ? 1
      : reactionKindNow === "spindrift" ? reactionNow * 0.65
        : reactionKindNow === "ice" ? reactionNow * 0.9 : 0;
    const auroraTarget = weather === "AURORA" ? 1
      : reactionKindNow === "aurora" ? reactionNow
        : reactionKindNow === "ice" ? reactionNow * 0.4 : 0;
    storm = approach(storm, stormTarget, dts, 5.0, 3.2);
    aurora = approach(aurora, auroraTarget, dts, 2.4, 2.8);
    if (sandbox) {
      // Sandbox keeps the old parity: no sky celestials, just the outpost.
      if (celestials) celestials.hide();
      updateSandbox();
      updateMesh();
      return;
    }
    const polarNight = weather === "AURORA" || weather === "METEORS";
    if (polarNight) {
      arcticDayLook(0.75, day);
      day.day = 0; day.night = 1; day.starAlpha = 1;
    } else {
      arcticDayNow(ts, day);
    }

    drawSunMoonStars(polarNight);
    drawFloes();

    // --- Penguins: cove floes, rookery shelf, foreground colony ------------
    for (const e of penguins) {
      const w = t * e.spd + e.ph;
      let x = e.x + Math.cos(w) * e.rad + Math.sin(w * 0.37 + 1.1) * e.rad * 0.45;
      let z = e.z + Math.sin(w * 1.13) * e.rad * 0.85 + Math.cos(w * 0.61) * e.rad * 0.3;
      if (e.rookery) {
        x = Math.max(e.minX, Math.min(e.maxX, x));
        z = Math.max(e.minZ, Math.min(e.maxZ, z));
      } else if (e.cove) {
        const dx = (x - COVE.x) / (COVE.rx * 1.02);
        const dz = (z - COVE.z) / (COVE.rz * 1.02);
        if (dx * dx + dz * dz > 1.0) {
          x = e.x + (x - e.x) * 0.4;
          z = e.z + (z - e.z) * 0.4;
        }
      }
      const dx = -Math.sin(w) * 1.0;
      const dz = Math.cos(w * 1.13) * 1.13;
      const yaw = Math.atan2(dx, dz);
      const waddle = Math.sin(w * 2.4) * (e.chick ? 0.2 : 0.14);
      const hop = Math.abs(Math.sin(w * (e.chick ? 3.6 : 2.2))) * (e.chick ? 0.11 : 0.035);
      let liftFloor = 0;
      if (e.cove && floeCount) {
        const fl = anchors.floes;
        for (let j = 0; j < floeCount; j++) {
          const f = fl[j];
          const fx = x - f.x, fz = z - f.z;
          if (fx * fx + fz * fz < f.r * f.r) { liftFloor = floeLift[j]; break; }
        }
      }
      drawProp(e.name, x, e.baseY + liftFloor + hop, z, yaw, e.s, 0, waddle);
      if (e === penguins[0]) {
        motionInfo.penguin[0] = x; motionInfo.penguin[1] = e.baseY + liftFloor + hop; motionInfo.penguin[2] = z;
        motionInfo.penguinFloe = liftFloor;
      }
    }

    // --- Seals, narwhals, walkers -------------------------------------------
    for (const e of seals) {
      if (e.swimming) {
        const w = t * 0.7 + e.ph;
        const x = e.x + Math.cos(w * 0.6) * 0.45;
        const z = e.z + Math.sin(w * 0.6) * 0.35;
        const bob = Math.sin(w * 2.0) * 0.07;
        drawProp(e.name, x, e.baseY + bob, z, e.deg + Math.cos(w * 0.6) * 0.5, e.s, Math.sin(w * 2.0) * 0.08);
      } else {
        const w = t * 0.85 + e.ph;
        const sway = Math.sin(w) * (e.pup ? 0.5 : 0.28);
        const bob = Math.abs(Math.sin(w * 0.8)) * 0.035;
        const x = e.x + Math.cos(w * 0.5) * 0.08;
        const z = e.z + Math.sin(w * 0.5) * 0.05;
        drawProp(e.name, x, e.baseY + bob, z, e.deg + sway, e.s, 0, Math.sin(w * 1.6) * 0.07);
      }
    }
    for (const e of narwhals) {
      const ph = e.ph + t * e.spd;
      const rise = 0.5 + 0.5 * Math.sin(ph);
      const breath = Math.pow(rise, 2.2);
      const x = e.x + Math.cos(ph * 0.35) * 0.55;
      const z = e.z + Math.sin(ph * 0.35) * 0.45;
      const y = e.baseY - 0.5 + breath * 1.45;
      if (breath > 0.01) drawProp("narwhal", x, y, z, e.deg + Math.sin(ph * 0.35) * 0.28, e.s, -Math.cos(ph) * 0.42);
      if (e === narwhals[0]) {
        motionInfo.narwhal[0] = x; motionInfo.narwhal[1] = y; motionInfo.narwhal[2] = z;
      }
    }
    for (const e of walkers) {
      const activeBeat = ((t * 0.08 + e.ph * 0.13) % 1) < 0.84;
      if (activeBeat) e.d += e.speed * dts;
      sampleRoute(e.route, e.d, routeOut);
      const yaw = Math.atan2(routeOut.dx, routeOut.dz);
      const step = t * e.stepHz * Math.PI * 2 + e.ph;
      const bob = activeBeat ? Math.abs(Math.sin(step)) * 0.055 : 0;
      const roll = activeBeat ? Math.sin(step) * 0.055 : 0;
      drawProp(e.name, routeOut.x, 0.02 + bob, routeOut.z, yaw, e.s, 0, roll);
      if (e === walkers[0]) { motionInfo.walker[0] = routeOut.x; motionInfo.walker[1] = routeOut.z; }
    }

    // --- Ice fishers + camp clutter on the frozen foreground shelf ----------
    drawProp("tentTeal", -16.4, 0.02, 35.7, 0.5, 0.78);
    drawProp("crateStack", -8.4, 0.02, 37.0, 0.3, 0.55);
    for (const e of fishers) {
      const bob = Math.sin(t * 0.9 + e.ph) * 0.035;
      const yaw = e.yaw;
      localPoint(e.x, e.z, yaw, 0, 1.08, pA);
      drawProp("IceHole", pA.x, e.y + 0.012, pA.z, yaw, 1);
      drawProp("IceFisher", e.x, e.y, e.z, yaw, 1, bob * 0.25, Math.sin(t * 0.7 + e.ph) * 0.02, bob);
      localPoint(e.x, e.z, yaw, 0, 0.46, pB);
      const rodPitch = 0.72 + Math.sin(t * 1.4 + e.ph) * 0.07;
      drawProp("FishingRod", pB.x, e.y + 1.06, pB.z, yaw, 1, rodPitch, Math.sin(t * 0.8 + e.ph) * 0.05);
      const tipLocalZ = 0.46 + Math.sin(rodPitch) * 1.9;
      const tipY = e.y + 1.06 + Math.cos(rodPitch) * 1.9;
      localPoint(e.x, e.z, yaw, 0, tipLocalZ, pC);
      localPoint(e.x, e.z, yaw, 0, (tipLocalZ + 1.08) / 2, pD);
      col.set(P.STEEL_L).multiplyScalar(0.85);
      drawRaw(false, pD.x, (tipY + e.y) / 2, pD.z, 0.03, Math.max(0.05, tipY - e.y), 0.03, col);
    }

    // --- Dog-sled team running the outer trail ------------------------------
    dogDist += dts * 2.35;
    sampleRoute(dogRoute, dogDist, routeOut);
    const dogYaw = Math.atan2(routeOut.dx, routeOut.dz);
    motionInfo.dog[0] = routeOut.x; motionInfo.dog[1] = routeOut.z;
    drawProp("dogSled", routeOut.x, 0.02 + Math.abs(Math.sin(t * 5.0)) * 0.025, routeOut.z, dogYaw, 1,
      Math.sin(t * 5.0 + 0.7) * 0.02, Math.sin(t * 5.0) * 0.025);
    const DOG_SLOTS = [[-0.46, 1.65], [0.46, 1.72], [-0.46, 2.75], [0.46, 2.82]];
    for (let i = 0; i < DOG_SLOTS.length; i++) {
      const [lx, lz] = DOG_SLOTS[i];
      localPoint(routeOut.x, routeOut.z, dogYaw, lx, lz, pA);
      const step = t * 5.0 * Math.PI + i * 1.4;
      drawProp("husky", pA.x, 0.02, pA.z, dogYaw + Math.sin(step * 0.25) * 0.08, i & 1 ? 0.95 : 1.0,
        Math.sin(step + 0.5) * 0.04, Math.sin(step) * 0.05, Math.abs(Math.sin(step)) * 0.07);
    }
    localPoint(routeOut.x, routeOut.z, dogYaw, 0, -1.55, pB);
    const mStep = t * 5.4 * Math.PI;
    drawProp("personAmber", pB.x, 0.02 + Math.abs(Math.sin(mStep)) * 0.06, pB.z, dogYaw, 1, 0, Math.sin(mStep) * 0.06);

    // --- Aerial lift: two cabins loop the full cable, easing + dwelling ------
    sampleGondola(cableA, t, 0, gA);
    sampleGondola(cableB, t, 0.5, gB);
    drawGondola(gA, 0);
    drawGondola(gB, 1);

    // --- Observatory dome aperture + telescope (slow sweep) -----------------
    drawDome();

    // --- Chimney smoke + pulsing radio/roof beacons -------------------------
    drawSmoke();
    drawBeacon();
    const build = Math.min(TOWER_TIERS, t / TOWER_TIER_TIME);
    const bcn = anchors && anchors.beacon && anchors.beacon.n > 0 ? anchors.beacon[0] : null;
    const hasBcn = !!(bcn && bcn.id === "beacon");
    const tx = hasBcn ? bcn.x : 20.2;
    const tz = hasBcn ? bcn.z : -5.2;
    const tipY = hasBcn ? bcn.tipY : 7.02;
    const phase = hasBcn ? bcn.phase || 0 : 0;
    let topY = tipY;
    for (let i = 0; i < TOWER_TIERS; i++) {
      const k = Math.min(1, Math.max(0, build - i));
      if (k <= 0) break;
      const y = tipY + 0.05 + i * TOWER_TIER_H;
      const s = 0.55 + 0.45 * k;
      drawProp("towerTier", tx, y, tz, 0, s, 0, 0, (1 - k) * 0.22);
      if (i === 3 || i === 6 || i === 8) {
        col.set(P.TIMBER_L);
        drawRaw(false, tx, y + 0.02, tz, 1.18, 0.08, 1.05, col);
      }
      topY = y + TOWER_TIER_H * k;
    }
    if (build >= 1) {
      drawProp("towerTop", tx, tipY + 0.05 + (TOWER_TIERS - 1) * TOWER_TIER_H, tz, 0, 1);
      const halo = 0.2 + 0.22 * beaconPulse(t, phase + 1.3);
      col.set(P.BEACON).multiplyScalar(0.3 + 0.45 * beaconPulse(t, phase + 1.3));
      drawRaw(true, tx, tipY + 0.05 + (TOWER_TIERS - 1) * TOWER_TIER_H + 2.87, tz, halo, halo, halo, col);
    } else if (build > 0) {
      const blink = 0.55 + 0.45 * Math.sin(t * 3.4);
      col.set(P.BEACON).multiplyScalar(0.6 + 0.4 * blink);
      drawRaw(true, tx, topY + 0.12, tz, 0.22, 0.22, 0.22, col);
    }

    // --- Weather balloon drifting across the whole outpost ------------------
    const phB = t * 0.16;
    const bx = Math.sin(phB) * 27 + Math.sin(t * 0.07 + 1.0) * 8;
    const bz = -2 + Math.cos(t * 0.13) * 20;
    const by = 14.5 + Math.sin(t * 0.4) * 0.8 + Math.cos(t * 0.11) * 1.8;
    const bDx = Math.cos(phB) * 27 * 0.16 + Math.cos(t * 0.07 + 1.0) * 8 * 0.07;
    const bDz = -Math.sin(t * 0.13) * 20 * 0.13;
    const bYaw = Math.atan2(bDx, bDz);
    const bRoll = Math.sin(t * 0.5) * 0.05;
    motionInfo.balloon[0] = bx; motionInfo.balloon[1] = by; motionInfo.balloon[2] = bz;
    drawProp("balloonAir", bx, by, bz, bYaw, 1, Math.sin(t * 0.35 + 1) * 0.03, bRoll);
    localPoint(bx, bz, bYaw, 0, -0.55, pA);
    drawProp("balloonPkg", pA.x, by - 1.85, pA.z, bYaw, 1, 0, -bRoll * 0.7);
    col.set(P.STEEL_L);
    drawRaw(false, bx, by - 0.95, bz, 0.055, 1.85, 0.055, col);

    // --- Soft voxel cloud puffs ---------------------------------------------
    for (let i = 0; i < 5; i++) {
      const spd = 0.22 + (i % 3) * 0.08;
      const x = (((i * 23 + t * spd + 80) % 160) + 160) % 160 - 80;
      const y = 18 + (i % 3) * 2.6;
      const z = -52 - (i % 2) * 6;
      col.set(i % 2 ? "#e8f2fc" : "#f3f9ff").multiplyScalar(0.14 + 0.86 * day.day);
      drawRaw(true, x, y, z, 8.0 + (i % 2) * 1.8, 1.8, 3.0, col);
      drawRaw(true, x - 2.8, y - 0.45, z + 0.15, 4.6, 1.3, 2.5, col);
      drawRaw(true, x + 2.4, y + 0.9, z - 0.1, 4.4, 1.6, 2.4, col);
      drawRaw(true, x - 0.8, y + 1.4, z, 3.2, 1.5, 2.3, col);
    }

    // --- Arctic terns wheeling across the sky -------------------------------
    for (let i = 0; i < terns.length; i++) {
      const e = terns[i];
      const ang = t * e.spd + e.ph;
      const x = Math.cos(ang) * e.rx;
      const z = -5 + Math.sin(ang) * e.rz;
      const y = e.y + Math.sin(t * 0.55 + e.ph) * 0.7;
      const dx = -Math.sin(ang) * e.rx;
      const dz = Math.cos(ang) * e.rz;
      const yaw = Math.atan2(dx, dz);
      const bank = Math.sin(ang) * e.bank;
      const flap = Math.sin(t * 7.2 + e.ph * 2.1);
      if (i === 0) { motionInfo.tern[0] = x; motionInfo.tern[1] = y; motionInfo.tern[2] = z; }
      col.set(P.STEEL_L);
      drawRaw(false, x, y, z, 0.22, 0.12, 0.52, col, yaw, 0, bank);
      localPoint(x, z, yaw, -0.42, 0, pA);
      localPoint(x, z, yaw, 0.42, 0, pB);
      col.set(P.SNOW_L);
      drawRaw(false, pA.x, y + flap * 0.18, pA.z, 0.62, 0.045, 0.24, col, yaw, 0, bank + 0.28 + flap * 0.4);
      drawRaw(false, pB.x, y + flap * 0.18, pB.z, 0.62, 0.045, 0.24, col, yaw, 0, bank - 0.28 - flap * 0.4);
      drawRaw(false, x, y, z + 0.3, 0.08, 0.08, 0.22, col, yaw, 0, 0);
    }

    drawWeather();
    updateMesh();
  }

  function debug() {
    const bcn = anchors && anchors.beacon && anchors.beacon.n > 0 ? anchors.beacon[0] : null;
    const sandbox = sandboxMode();
    const active = !!(game.env && game.env.theme === "ARCTIC" && (!sandbox || !!sandboxAnchors));
    return {
      active,
      stdInstances: si,
      glowInstances: gi,
      auroraInstances: ai,
      spindriftInstances: spindriftCount,
      smokePuffs: smokeCount,
      floes: floeCount,
      dropped,
      pools: { std: STD_MAX, glow: GLOW_MAX, aurora: AURORA_MAX },
      weather: game.env ? game.env.weather : null,
      storm,
      aurora,
      reaction: +reactionNow.toFixed(3),
      reactionKind: reactionKindNow,
      domeAngle: domAngle,
      beaconPulse: lastPulse,
      gondolaA: {
        x: gA.x, y: gA.y, z: gA.z, progress: gA.progress, s: gA.s,
        dir: gA.dir, moving: gA.moving, dwell: gA.dwell,
      },
      gondolaB: {
        x: gB.x, y: gB.y, z: gB.z, progress: gB.progress, s: gB.s,
        dir: gB.dir, moving: gB.moving, dwell: gB.dwell,
      },
      cycle: { travel: 16, dwell: 2.8, total: GONDOLA_CYCLE, minS: GONDOLA_MIN_S, maxS: GONDOLA_MAX_S },
      penguins: penguins.length,
      seals: seals.length,
      narwhals: narwhals.length,
      walkers: walkers.length,
      fishers: fishers.length,
      towerStage: Math.min(TOWER_TIERS, t / TOWER_TIER_TIME),
      towerAnchor: bcn && bcn.id === "beacon" ? { x: bcn.x, z: bcn.z, tipY: bcn.tipY } : null,
      clock: t,
      motion: motionInfo,
      day: { phase: day.phase, day: day.day, night: day.night },
      celestial: celestials ? {
        sun: {
          visible: celestials.sun.visible,
          x: celestials.sun.position.x, y: celestials.sun.position.y, z: celestials.sun.position.z,
          alpha: celestials.sun.material.opacity,
        },
        moon: {
          visible: celestials.moon.visible,
          x: celestials.moon.position.x, y: celestials.moon.position.y, z: celestials.moon.position.z,
          alpha: celestials.moon.material.opacity,
        },
      } : null,
    };
  }

  function react(ts, profile) {
    if (!profile) return;
    reactionUntil = ts + profile.durationMs;
    reactionPower = profile.power;
    reactionKind = profile.kind;
  }

  return {
    update, debug,
    react,
    mats: [matStd, matGlow, matAurora],
    meshes: [stdMesh, glowMesh, auroraMesh],
    celestials,
  };
}
