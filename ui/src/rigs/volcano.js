import { effectiveWeather } from "../data.js";
import { VOLCANO_TONGUE_PATH, tonguePathPoint, TONGUE_EAST, TONGUE_WEST, TONGUE_SOUTH } from "../volcano-seasons.js";
import { createTongueStory } from "../volcano-tongue.js";
import { createVolcanoHarbor } from "../volcano-harbor.js";
import { createVolcanoHarborDraw } from "./volcano-harbor.js";

const TAU = Math.PI * 2,
  gold = 0xfbbf24,
  core = 0xfde68a,
  ember = 0xe86a2c,
  foam = 0x7ca6b4;
const wood = 0x6b442a,
  drift = 0x4c372b,
  obsidian = 0x141218,
  slate = 0x35303a;
const coats = [0x40818a, 0xc37353, 0x7179a0, 0xb08d54];
const { sin, cos, abs, min, max, atan2 } = Math;
// last_shelf lane pick (0..2) mapped to named lateral lanes beside the live tongue.
const TONGUE_SHELF_LANES = [TONGUE_EAST, TONGUE_WEST, TONGUE_SOUTH];

/** Live island layer. Coordinates and rest transforms belong to the active anchor generation. */
export function createVolcanoRig(THREE, { box, dummy, scene, game, tmpColor, cam, anchors, arenaAnchors, reducedMotion }) {
  const ring = new THREE.RingGeometry(0.43, 0.5, 16);
  ring.rotateX(-Math.PI / 2);
  const matte = new THREE.MeshStandardMaterial({ roughness: 0.76 });
  const light = new THREE.MeshBasicMaterial({ toneMapped: false });
  const vapour = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.17, depthWrite: false });
  const water = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.58, depthWrite: false, side: THREE.DoubleSide });
  const mats = [matte, light, vapour, water];
  const pools = [];
  function pool(name, material, size, geo = box) {
    const m = new THREE.InstancedMesh(geo, material, size);
    m.name = name;
    m.visible = false;
    m.count = 0;
    m.frustumCulled = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.setColorAt(0, tmpColor.setHex(0xffffff));
    m.instanceColor.setUsage(THREE.DynamicDrawUsage);
    pools.push(m);
    scene.add(m);
    return m;
  }
  const blocks = pool("volcanoBlocks", matte, 4096),
    windows = pool("volcanoWindows", light, 1024);
  const caps = pool("volcanoAshCaps", matte, 1024),
    molten = pool("volcanoMagma", light, 1024);
  const plants = pool("volcanoPlants", matte, 4608),
    life = pool("volcanoLife", matte, 1200);
  const lamps = pool("volcanoLights", light, 1600),
    mist = pool("volcanoSteam", vapour, 1500);
  const rings = pool("volcanoSurf", water, 640, ring);
  // K4 (worm#191): the harbor crew + weather-response layer (lookout, coast
  // beacons, old pier, safe edge, skiff, inland lights, steam, hot sheen).
  const harborBlocks = pool("volcanoHarbor", matte, 384);
  let active = null,
    gen = -1,
    ashCover = 0,
    shake = 0,
    boats = 0,
    visitors = 0,
    birds = 0,
    bombs = 0,
    umbrellas = 0,
    crabs = 0;
  let t = 0,
    wet = false,
    storm = false,
    eruption = false,
    haze = false,
    fall = false,
    ash = false,
    wind = 0;
  let lastWeather = "",
    crater = null,
    watchTime = 0;
  let reactionUntil = 0, reactionPower = 0, reactionKind = "ember", reactionNow = 0, reactionKindNow = "";
  // K3 (worm#189): the tongue story machine (arena-only, pose-driven) and
  // its per-frame sample. null until a confirmed pose lands.
  let story = null;
  let flowState = null;
  /** @type {Record<string, number>} */
  const flowTmp = {};
  // K4 (worm#191): the harbor crew + weather machine (arena-only, pose-driven)
  // and its per-frame sample. null until a confirmed pose lands.
  let harbor = null;
  let harborState = null;
  function put(m, x, y, z, w, h, d, c, yaw = 0, roll = 0, gain = 1, pitch = 0) {
    if (m.count >= m.instanceMatrix.count) return;
    dummy.position.set(x, y, z);
    dummy.rotation.set(pitch, yaw, roll, "YXZ");
    dummy.scale.set(w, h, d);
    dummy.updateMatrix();
    m.setMatrixAt(m.count, dummy.matrix);
    m.setColorAt(m.count++, tmpColor.setHex(c).multiplyScalar(gain));
  }
  // K4: the harbor draw layer — a pure function of the sample + frame context,
  // writing only finite transforms into the harbor/lamp/steam pools.
  const harborDraw = createVolcanoHarborDraw({ put, pools: { blocks: harborBlocks, lights: lamps, mist } });
  function hideAll() {
    for (let i = 0; i < pools.length; i++) {
      pools[i].visible = false;
      pools[i].count = 0;
    }
    ashCover = shake = boats = visitors = birds = bombs = umbrellas = crabs = 0;
    reactionUntil = 0; reactionPower = 0; reactionKind = "ember"; reactionNow = 0; reactionKindNow = "";
    gen = -1;
    active = crater = null;
    lastWeather = "";
    // K3: theme-retire drops the story too — a re-entry re-snaps from the
    // next confirmed pose, never mid-animation.
    story = null;
    flowState = null;
    // K4: same for the harbor machine — a re-entry re-snaps from the next
    // confirmed pose, never mid-animation.
    harbor = null;
    harborState = null;
  }
  function houses(a) {
    // Derive from immutable coordinates, never from last frame's displaced matrix.
    for (let i = 0; i < a.blocks.n; i++) {
      const b = a.blocks[i];
      put(blocks, b.x + shake, b.y, b.z, b.sx, b.sy, b.sz, b.color, b.yaw);
    }
    for (let i = 0; i < a.windows.n; i++) {
      const b = a.windows[i];
      const flicker = storm
        ? sin(Math.floor(t * 13) + b.phase * 13) < -0.64
        : haze
          ? sin(b.phase * 19 + Math.floor(t * 0.65)) < 0.72
          : false;
      put(windows, b.x + shake, b.y, b.z, b.sx, b.sy, b.sz, b.kind === "dark" || flicker ? 0x302832 : b.color, b.yaw);
    }
    if (ashCover > 0)
      for (let i = 0; i < a.caps.n; i++) {
        const b = a.caps[i],
          size = 0.35 + 0.65 * ashCover;
        put(
          caps,
          b.x,
          b.y + 0.036 * ashCover,
          b.z,
          b.sx * size,
          0.074 * ashCover,
          b.sz * size,
          0xbcb6ca,
          b.yaw,
          0,
          0.48 + 0.52 * ashCover,
        );
      }
  }
  function greenery(a) {
    for (let i = 0; i < a.palms.n; i++) {
      const p = a.palms[i],
        h = p.sy,
        lean = 0.14 + wind * (0.045 + 0.032 * sin(t * 2 + p.phase));
      for (let j = 0; j < 5; j++) {
        const f = (j + 0.5) / 5;
        put(
          plants,
          p.x + h * lean * f * f,
          p.y + h * 0.15 * (j + 0.5),
          p.z,
          h * (0.09 - f * 0.04),
          h * 0.18,
          h * 0.078,
          j % 2 ? wood : drift,
          0,
          -lean * f * 2,
        );
      }
      const x = p.x + h * lean,
        y = p.y + 0.76 * h;
      for (let j = 0; j < 7; j++) {
        const r = p.phase + (j * TAU) / 7,
          dy = sin(t * 1.7 + r) * wind * 0.014;
        for (let k = 0; k < 2; k++) {
          const radius = h * (0.105 + k * 0.18);
          put(
            plants,
            x + sin(r) * radius,
            y + h * (0.07 - k * 0.045 + dy),
            p.z + cos(r) * radius,
            h * (0.115 - 0.03 * k),
            h * 0.045,
            h * 0.25,
            j % 2 ? 0x467a4e : 0x2d5a3c,
            r,
            0,
            1,
            k ? 0.66 + dy : -0.49 + dy,
          );
        }
      }
    }
    for (let i = 0; i < a.flora.n; i++) {
      const p = a.flora[i];
      for (let j = 0; j < 6; j++) {
        const r = p.phase + (j * TAU) / 6,
          h = p.sy * (j % 2 ? 0.6 : 0.9);
        put(
          plants,
          p.x + h * (sin(r) * 0.3 + wind * 0.022),
          p.y + h * 0.36,
          p.z + h * cos(r) * 0.3,
          h * 0.19,
          h * 0.15,
          h,
          j % 2 ? 0x508654 : 0x2d5a3c,
          r,
          0,
          1,
          -0.77 + 0.05 * sin(t + r),
        );
      }
    }
  }
  function glow(a) {
    // K3 single-owner handoff: while the tongue story owns the flow lanes,
    // the baked K1 stills must not double-draw them (A/B tested).
    const live = !!flowState && (flowState.season === "AUTUMN_OVERFLOW" || flowState.headF > 0.002 || flowState.bandF > 0.002 || flowState.contactF > 0.002);
    for (let i = 0; i < a.magma.n; i++) {
      const b = a.magma[i];
      if (live && (b.kind === "tongue" || b.kind === "delta")) continue;
      const pulse = 0.5 + 0.33 * sin(t * (haze ? 0.53 : 1.7) + b.phase) + 0.17 * sin(t * 3.1 + b.phase * 2);
      let gain = (eruption ? 1.18 + pulse * 0.92 : fall ? 0.9 + pulse * 0.58 : haze ? 0.49 + pulse * 0.39 : 0.67 + pulse * 0.42)
        + reactionNow * (reactionKindNow === "eruption" ? 0.9 : reactionKindNow === "ash" ? 0.15 : 0.35);
      // Summer seam: warm pressure rides ONLY the head-kind anchors —
      // never the whole mountain (no global pulse).
      if (flowState && b.kind === "head") gain *= 1 + flowState.seam * 0.55;
      put(molten, b.x, b.y, b.z, b.sx, b.sy, b.sz, b.color === 0xffffff ? ember : b.color, b.yaw, 0, gain);
      if (wet && i % 3 === 0) {
        const f = (t * 0.63 + b.phase) % 1;
        put(mist, b.x + wind * f * 0.19, b.y + f * 0.74, b.z, 0.22 + f * 0.42, 0.13 + f * 0.29, 0.28, 0xc1c5c8);
      }
    }
    for (let i = 0; i < a.lanterns.n; i++) {
      const b = a.lanterns[i],
        r = t * 0.52 + b.phase;
      put(lamps, b.x, b.y, b.z, b.sx, b.sy, b.sz, b.color, b.yaw, 0, (fall ? 1.46 : 1.05) + 0.12 * sin(t * 4 + b.phase));
      if (b.kind === "beacon")
        for (let j = 1; j <= 6; j++) {
          put(
            mist,
            b.x + sin(r) * j * 0.61,
            b.y,
            b.z + cos(r) * j * 0.61,
            0.15 + j * 0.11,
            0.14 + j * 0.045,
            0.63,
            core,
            r,
            0,
            1.4 - j * 0.16,
          );
        }
      if (i % 2 === 0) {
        const q = r * 3;
        put(
          lamps,
          b.x + cos(q) * 0.38,
          b.y + 0.16 + sin(q * 2) * 0.18,
          b.z + sin(q) * 0.38,
          0.045,
          0.028,
          0.062,
          core,
          q,
          sin(t * 21),
        );
      }
    }
  }
  // K3 (worm#189): the live tongue layer on existing pools. The incandescent
  // line rides VOLCANO_TONGUE_PATH behind the confirmed head; the cooled
  // segment darkens into a faceted basalt band; the contact beat fans a
  // brief mist over the sea terminus; last_shelf persists as an older dark
  // band beside the new one. Arena-only, pose-driven — never camera-driven.
  function flow(s) {
    if (!s || !s.active) return;
    const HOT = 44;
    if (s.headF > 0.004) {
      for (let i = 0; i < HOT; i++) {
        const f = (i / (HOT - 1)) * s.headF;
        tonguePathPoint(f, flowTmp, 0);
        const heat = i / (HOT - 1);
        const c = heat > 0.66 ? core : heat > 0.33 ? 0xff9a3c : ember;
        put(molten, flowTmp.x, flowTmp.y + 0.03, flowTmp.z, 0.16, 0.07, 0.26, c, atan2(flowTmp.nx, flowTmp.nz), 0, 0.8 + heat * 0.6);
      }
      tonguePathPoint(s.headF, flowTmp, 0);
      put(molten, flowTmp.x, flowTmp.y + 0.05, flowTmp.z, 0.22, 0.1, 0.3, 0xfff2c8, atan2(flowTmp.nx, flowTmp.nz), 0, 1.5);
    }
    // Cooled band behind the retreating head: dark faceted basalt.
    if (s.bandF > s.headF + 0.004) {
      const COOL = 40;
      for (let i = 0; i < COOL; i++) {
        const f = s.headF + (i / (COOL - 1)) * (s.bandF - s.headF);
        tonguePathPoint(f, flowTmp, 0);
        put(molten, flowTmp.x, flowTmp.y + 0.02, flowTmp.z, 0.2 + (i % 3) * 0.05, 0.08, 0.24,
          0x2a2028, atan2(flowTmp.nx, flowTmp.nz) + (i % 5) * 0.13, 0, 1);
      }
    }
    // The older cooled shelf beside the new band (bounded lane choice).
    if (s.oldBand) {
      const lane = TONGUE_SHELF_LANES[s.oldBand.lane] ?? TONGUE_EAST;
      const OLD = 30;
      for (let i = 0; i < OLD; i++) {
        const f = i / (OLD - 1);
        tonguePathPoint(f, flowTmp, lane);
        put(molten, flowTmp.x, flowTmp.y + 0.015, flowTmp.z, 0.18, 0.07, 0.22,
          0x1d1720, atan2(flowTmp.nx, flowTmp.nz) + i * 0.21, 0, 1);
      }
    }
    // Contact: a short steam fan over the sea terminus, drifting seaward.
    if (s.contactF > 0.002) {
      const term = VOLCANO_TONGUE_PATH[VOLCANO_TONGUE_PATH.length - 1];
      for (let j = 0; j < 10; j++) {
        const ph = (j / 10 + (1 - s.contactF)) % 1;
        const spread = 0.3 + ph * 1.5;
        put(mist, term.x + spread * 0.55 + ((j % 3) - 1) * 0.22, term.y + 0.08 + ph * 1.15,
          term.z + spread * 0.3 + (j % 2) * 0.3 - 0.15,
          0.22 + ph * 0.5, 0.18 + ph * 0.4, 0.22 + ph * 0.5, 0xd8dde2, ph * 2, 0, s.contactF * (1 - ph * 0.65));
      }
    }
  }
  function steam(a) {
    for (let i = 0; i < a.vents.n; i++) {
      const v = a.vents[i],
        peak = v.kind === "crater",
        jet = v.kind === "geyser";
      const n = peak ? 8 : 4,
        lift = peak ? (eruption || storm ? 6 : 3.4) : jet ? 1.3 + 2.5 * max(0, sin(t * 1.6 + v.phase)) ** 8 : 1.26;
      for (let j = 0; j < n; j++) {
        const f = (t * (peak ? 0.23 : 0.48) + j / n + v.phase) % 1;
        const w = (peak ? 0.72 : jet ? 0.22 : 0.14) * (1 + f * 1.9) * (wet ? 1.32 : 1);
        const x = v.x + f * f * (0.48 + wind * 0.34) * lift * 0.53;
        put(
          mist,
          x,
          v.y + f * lift,
          v.z + 0.13 * sin(f * 5 + v.phase),
          w,
          w * 0.83,
          w,
          peak ? (storm ? 0x635971 : 0x91838b) : 0xc5ccd1,
          f * 2,
        );
        if (peak && j % 2 === 0)
          put(lamps, x + 0.3 * sin(j + t), v.y + f * lift, v.z + 0.36 * cos(j), 0.064, 0.09, 0.06, gold, 0, 0, 1 - f * 0.67);
      }
      if (!peak) continue;
      if (storm && sin(t * 5.3 + v.phase) > 0.79) {
        for (let j = 0; j < 7; j++)
          put(
            lamps,
            v.x + 0.13 * j + 0.12 * (j % 2),
            v.y + 1 + j * 0.39,
            v.z,
            0.07,
            0.49,
            0.09,
            j % 2 ? 0xffce8f : 0xe6deff,
            0,
            j % 2 ? 0.27 : -0.58,
            1.65,
          );
      }
      if (!eruption || v !== crater) continue;
      put(mist, v.x, v.y + 0.24, v.z, v.sx * 3, 0.68, v.sx * 3, ember, 0, 0, 1.6);
      for (let j = 0; j < 8; j++) {
        const f = (t * 0.31 + j * 0.125) % 1,
          r = j * 2.4 + v.phase;
        const range = (game.sandbox ? 5 : 9) + (j % 4);
        const x = v.x + sin(r) * range * f,
          z = v.z + cos(r) * range * f;
        const y = v.y * (1 - f) + f * -0.16 + 4 * f * (1 - f) * (4 + (j % 3));
        const size = 0.26 - 0.12 * f;
        put(lamps, x, y, z, size, size, size, f < 0.56 ? core : f < 0.86 ? ember : 0x873623, r, t * 3);
        bombs++;
        for (let k = 1; k <= 3; k++) {
          const u = max(0, f - k * 0.018);
          put(
            lamps,
            v.x + sin(r) * range * u,
            v.y * (1 - u) - u * 0.16 + 4 * u * (1 - u) * (4 + (j % 3)),
            v.z + cos(r) * range * u,
            size * 0.57,
            size * 0.58,
            size * 0.57,
            ember,
            r,
            0,
            1 - k * 0.19,
          );
        }
        if (f > 0.94) put(rings, x, -0.09, z, (f - 0.94) * 26, 1, (f - 0.94) * 26, ember);
      }
    }
  }
  function sea(a) {
    for (let i = 0; i < a.waters.n; i++) {
      const b = a.waters[i],
        spring = b.kind === "spring";
      const f = (t * (storm ? 1.5 : wet ? 0.95 : 0.39) + b.phase) % 1;
      const size = (0.16 + f * 0.79) * min(b.sx, b.sz, 2.6);
      put(rings, b.x, b.y + 0.026, b.z, size, 1, size * (spring || wet ? 1 : 0.65), spring ? 0x8ac8bf : foam, 0, 0, 1 - f * 0.77);
      if (haze && (spring || i % 5 === 0))
        put(mist, b.x + 0.34 * sin(t * 0.39 + b.phase), b.y + 0.29, b.z, 2.6, 0.38, 1.2, 0xa7aea0);
    }
    boats = min(10, a.lanes.n);
    for (let i = 0; i < boats; i++) {
      const b = a.lanes[i],
        q = t * 0.21 + b.phase,
        f = sin(q),
        yaw = Math.atan2(b.sx, b.sz) + (cos(q) < 0 ? Math.PI : 0);
      const x = b.x + f * b.sx,
        z = b.z + f * b.sz,
        y = b.y + 0.13 + (storm ? 0.13 : 0.036) * sin(t * (storm ? 4 : 1.8) + b.phase);
      const dx = sin(yaw),
        dz = cos(yaw);
      put(life, x, y, z, 0.58, 0.22, 1.54, drift, yaw);
      for (let side = -1; side <= 1; side += 2) {
        put(life, x + side * 0.29 * dz, y + 0.13, z - side * 0.29 * dx, 0.09, 0.16, 1.45, wood, yaw);
        put(life, x + side * 0.76 * dx, y + 0.07, z + side * 0.76 * dz, 0.38, 0.18, 0.25, wood, yaw);
      }
      put(life, x - 0.12 * dx, y + 0.32, z - 0.12 * dz, 0.43, 0.45, 0.55, wood, yaw);
      put(lamps, x - 0.12 * dx, y + 0.4, z - 0.12 * dz, 0.46, 0.16, 0.57, core, yaw);
      put(life, x - 0.12 * dx, y + 0.62, z - 0.12 * dz, 0.65, 0.09, 0.76, 0x376360, yaw);
      put(life, x + 0.64 * dx, y + 0.34, z + 0.64 * dz, 0.06, 0.58, 0.06, drift, yaw);
      put(lamps, x + 0.64 * dx, y + 0.65, z + 0.64 * dz, 0.15, 0.18, 0.15, gold);
      for (let k = 0; k < 3; k++) {
        const s = (t * 0.62 + k / 3 + b.phase) % 1;
        put(
          rings,
          x - dx * (0.72 + s),
          b.y + 0.035,
          z - dz * (0.72 + s),
          0.42 + s,
          1,
          0.26 + s * 0.5,
          foam,
          yaw,
          0,
          1 - 0.78 * s,
        );
      }
    }
  }
  function residents(a) {
    visitors = min(18, a.paths.n);
    umbrellas = wet ? visitors : 0;
    for (let i = 0; i < visitors; i++) {
      const b = a.paths[i],
        q = watchTime * 0.48 + b.phase;
      const x = b.x + b.sx * sin(q),
        z = b.z + b.sz * sin(q),
        y = b.y;
      const yaw =
        eruption && crater ? Math.atan2(crater.x - x, crater.z - z) : Math.atan2(b.sx, b.sz) + (cos(q) < 0 ? Math.PI : 0);
      const step = eruption ? 0 : sin(t * 7 + i) * 0.065;
      for (let side = -1; side <= 1; side += 2)
        put(
          life,
          x + side * (cos(yaw) * 0.063 + sin(yaw) * step),
          y + 0.09,
          z + side * (cos(yaw) * step - sin(yaw) * 0.063),
          0.085,
          0.18,
          0.11,
          slate,
          yaw,
        );
      put(life, x, y + 0.31, z, 0.25, 0.32, 0.19, coats[i % 4], yaw);
      put(life, x, y + 0.56, z, 0.19, 0.2, 0.19, 0xdca67b, yaw);
      put(life, x, y + 0.67, z, 0.24, 0.09, 0.23, obsidian, yaw);
      put(lamps, x + 0.2 * cos(yaw), y + 0.27 + step, z - 0.2 * sin(yaw), 0.11, 0.14, 0.11, haze || ash ? core : gold);
      if (wet) {
        put(life, x, y + 0.77, z, 0.04, 0.24, 0.04, drift);
        put(life, x, y + 0.9, z, 0.59, 0.08, 0.59, coats[(i + 1) % 4], yaw);
        put(life, x, y + 0.97, z, 0.32, 0.07, 0.32, 0xd99769, yaw);
      }
    }
    birds = min(12, a.vents.n * 2);
    for (let i = 0; i < birds; i++) {
      const v = i < 4 && crater ? crater : a.vents[(i * 7) % a.vents.n],
        r = t * (0.28 + 0.036 * (i % 3)) + i * 2.4;
      const x = v.x + sin(r) * (2 + (i % 4)),
        z = v.z + cos(r) * (2 + (i % 4)),
        y = v.y + 2 + 0.42 * (i % 5) + sin(r * 2) * 0.37;
      put(life, x, y, z, 0.11, 0.1, 0.36, 0xd3cbc1, r + Math.PI / 2);
      for (let side = -1; side <= 1; side += 2)
        put(
          life,
          x + side * 0.23 * sin(r),
          y + 0.07 * sin(t * 6 + i),
          z + side * 0.23 * cos(r),
          0.42,
          0.053,
          0.15,
          0xaab9bd,
          r - Math.PI / 2,
          0.19 + side * 0.51 * sin(t * 6 + i),
        );
    }
    crabs = min(20, a.magma.n);
    for (let i = 0; i < crabs; i++) {
      const b = a.magma[(i * 17) % a.magma.n],
        x = b.x + sin(t * 1.7 + b.phase) * 0.22,
        y = b.y + b.sy / 2 + 0.09,
        z = b.z + 0.29;
      put(life, x, y, z, 0.24, 0.13, 0.17, obsidian);
      for (let side = -1; side <= 1; side += 2)
        put(lamps, x + side * 0.15, y + 0.05 * sin(t * 9 + side), z + 0.08, 0.086, 0.076, 0.1, ember);
    }
  }
  function update(dt, ts) {
    if (game.env.theme !== "VOLCANO" || (game.sandbox && game.arch?.volcano?.style !== "archipelago")) {
      if (active) hideAll();
      return;
    }
    const a = game.sandbox ? anchors : arenaAnchors;
    if (a !== active || gen !== a.gen) {
      if (a !== active) hideAll();
      active = a;
      gen = a.gen;
      crater = null;
      let best = Infinity;
      for (let i = 0; i < a.vents.n; i++) {
        const v = a.vents[i];
        if (v.kind !== "crater") continue;
        const d = game.sandbox ? (v.x - cam.target.x) ** 2 + (v.z - cam.target.z) ** 2 : -v.sx;
        if (d < best) {
          best = d;
          crater = v;
        }
      }
    }
    const id = game.env.weather;
    if (id !== lastWeather) {
      lastWeather = id;
      wind = effectiveWeather("VOLCANO", id).wind ?? 0.35;
      storm = id === "STORM";
      wet = storm || id === "RAIN";
      haze = id === "FOG" || id === "EERIE";
      eruption = id === "LAVARAIN";
      ash = id === "ASHFALL";
      fall = id === "EMBERFALL";
      matte.roughness = wet ? 0.26 : 0.76;
    }
    t = ts * 0.001;
    reactionNow = ts < reactionUntil ? reactionPower : 0;
    reactionKindNow = ts < reactionUntil ? reactionKind : "";
    bombs = 0;
    // K3: the confirmed pose stream drives the tongue story (arena only —
    // the landmark lane never exists in sandbox). No pose, no story.
    flowState = null;
    harborState = null;
    if (!game.sandbox && game.landmarkView && typeof game.landmarkView.pose === "function") {
      const pose = game.landmarkView.pose();
      if (pose) {
        if (!story) story = createTongueStory({ seed: game.seed | 0, reducedMotion: reducedMotion || (() => false) });
        story.observe(pose, ts);
        flowState = story.sample(ts);
        // K4 (worm#191): harbor crews + local weather response — same pose gate
        // (arena only). The machine owns progress; the draw layer only shows it.
        if (!harbor) harbor = createVolcanoHarbor({ seed: game.seed | 0, reducedMotion: reducedMotion || (() => false) });
        harbor.observePose(pose, ts);
        harbor.observeLocalWeather(id, ts);
        harborState = harbor.sample(ts);
      }
    }
    if (!eruption) watchTime += dt;
    ashCover = ash ? min(1, ashCover + dt * 0.42) : max(0, ashCover - dt * 0.62);
    shake = (eruption ? 0.042 * sin(37 * t) * max(0, sin(1.2 * t)) ** 6 : storm ? 0.014 * sin(24 * t) : 0)
      + reactionNow * (reactionKindNow === "eruption" ? 0.025 : 0.008) * sin(31 * t);
    for (let i = 0; i < pools.length; i++) pools[i].count = 0;
    houses(a);
    greenery(a);
    glow(a);
    steam(a);
    sea(a);
    residents(a);
    flow(flowState);
    // K4: the harbor layer draws only with a confirmed pose (harborState).
    if (harborState) harborDraw.draw({ t, wind, storm, wet, ashCover, eruption, fall, haze }, harborState, a);
    for (let i = 0; i < pools.length; i++) {
      const m = pools[i];
      m.visible = m.count > 0;
      if (m.visible) {
        m.instanceMatrix.needsUpdate = true;
        m.instanceColor.needsUpdate = true;
      }
    }
  }
  function dispose() {
    hideAll();
    for (const m of pools) {
      scene.remove(m);
      m.dispose();
    }
    ring.dispose();
  }
  function react(ts, profile) {
    if (!profile) return;
    reactionUntil = ts + profile.durationMs;
    reactionPower = profile.power;
    reactionKind = profile.kind;
  }
  return {
    update,
    react,
    hideAll,
    mats,
    dispose,
    debug: () => ({
      gen,
      ashCover,
      shake,
      reaction: +reactionNow.toFixed(3),
      reactionKind: reactionKindNow,
      boats,
      visitors,
      birds,
      bombs,
      umbrellas,
      crabs,
      caps: caps.count,
      blocks: blocks.count,
      windows: windows.count,
      steam: mist.count,
      magma: molten.count,
      surf: rings.count,
      plants: plants.count,
      lights: lamps.count,
      // K3 flow probes (evidence): story state + whether the flow layer drew.
      flow: story ? story.debug() : null,
      flowLive: !!flowState,
      // K4 harbor probes (evidence): machine state + whether the harbor layer drew.
      harbor: harbor ? harbor.debug() : null,
      harborLive: !!harborState,
    }),
  };
}
