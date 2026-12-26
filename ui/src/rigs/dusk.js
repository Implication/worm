// DUSK living rig (issue #259): cozy-gothic twilight animation layer over the
// O1 dusk-anchors contract. All pools are preallocated once; update() is
// allocation-free and strictly gated to game.env.theme === "DUSK".
import { effectiveWeather } from "../data.js";
import { drawDuskWeather } from "./dusk-weather.js";
import { createDuskSandboxLife } from "./dusk-priests.js";

const TAU = Math.PI * 2;
const MAX_DT = 0.25;
const BOARD_HALF_X = 11.2;
const BOARD_HALF_Z = 8.2;

const MAX_GLOW = 384;
const MAX_CORE = 32;
const MAX_WILLOW = 192;
const MAX_LIFE = 256;
const MAX_MIST = 128;
const MAX_CAP = 128;
const MAX_LEAF = 128;
const MAX_SHEEN = 96;
const MAX_HALO = 256;
const MAX_ROUTE = 64;

const PROCESSION_COUNT = 6;
const VALLEY_WALKERS = 6;
const GLIDING_RAVENS = 4;
const WILLOW_FRONDS = 8;
const MIST_BASE_CLEAR = 0.34;

const AMBER = 0xfbbf24;
const GOLD = 0xfde68a;
const ROSE = 0xfda4af;
const VIOLET = 0xa78bfa;
const RAVEN_BODY = 0x1b1724;
const RAVEN_WING = 0x2a2336;
const RAVEN_BEAK = 0x6f647a;
const CLOAK_DARK = 0x24192f;
const CLOAK_TRIM = 0x3f2d4c;
const WILLOW_A = 0x7c8665;
const WILLOW_B = 0x637356;
const WILLOW_WET = 0x4d5d50;

const { sin, cos, abs, min, max, sqrt, atan2 } = Math;

function easeLinear(cur, target, step) {
  if (cur < target) return cur + step >= target ? target : cur + step;
  if (cur > target) return cur - step <= target ? target : cur - step;
  return cur;
}

function insideBoard(x, z) {
  return abs(x) < BOARD_HALF_X && abs(z) < BOARD_HALF_Z;
}

function hasSandboxAnchors(a) {
  return !!(a && ((a.items && a.items.length) || a.gate?.n || a.chapel?.n ||
    a.lanterns?.n || a.roosts?.n || a.surfaces?.n || a.mist?.n ||
    a.skeletons?.n || a.deadTrees?.n));
}

function segmentClipsBoard(ax, az, bx, bz, hx, hz) {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dz = bz - az;
  for (let i = 0; i < 4; i++) {
    const p = i === 0 ? -dx : i === 1 ? dx : i === 2 ? -dz : dz;
    const q = i === 0 ? ax + hx : i === 1 ? hx - ax : i === 2 ? az + hz : hz - az;
    if (p === 0) { if (q < 0) return false; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
    else { if (r < t0) return false; if (r < t1) t1 = r; }
  }
  return t0 <= t1;
}

function makeSoftTexture(THREE, kind) {
  if (typeof document === "undefined" || typeof THREE.CanvasTexture !== "function") return null;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const c = canvas.getContext("2d");
  if (!c) return null;
  c.clearRect(0, 0, size, size);
  if (kind === "mist") {
    const puffs = [
      [64, 64, 52, 0.42],
      [42, 58, 38, 0.28],
      [88, 68, 40, 0.26],
      [58, 44, 34, 0.22],
      [74, 84, 36, 0.20],
    ];
    for (const [px, py, pr, a] of puffs) {
      const g = c.createRadialGradient(px, py, 0, px, py, pr);
      g.addColorStop(0.0, `rgba(255,255,255,${a})`);
      g.addColorStop(0.45, `rgba(255,255,255,${(a * 0.45).toFixed(3)})`);
      g.addColorStop(1.0, "rgba(255,255,255,0)");
      c.fillStyle = g;
      c.beginPath();
      c.arc(px, py, pr, 0, TAU);
      c.fill();
    }
  } else {
    // Smooth Gaussian-like radial light pool with zero hard edge.
    const g = c.createRadialGradient(64, 64, 0, 64, 64, 62);
    g.addColorStop(0.0, "rgba(255,255,255,0.92)");
    g.addColorStop(0.18, "rgba(255,255,255,0.52)");
    g.addColorStop(0.45, "rgba(255,255,255,0.18)");
    g.addColorStop(0.75, "rgba(255,255,255,0.04)");
    g.addColorStop(1.0, "rgba(255,255,255,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function makeFlatPlane(THREE, fallback) {
  if (typeof THREE.PlaneGeometry !== "function") return fallback;
  const geo = new THREE.PlaneGeometry(1, 1);
  if (typeof geo.rotateX === "function") geo.rotateX(-Math.PI / 2);
  return geo;
}

/**
 * Create the DUSK twilight chapel & graveyard live rig.
 * @param {any} THREE
 * @param {{
 *   box: any,
 *   dummy?: any,
 *   scene: any,
 *   game: any,
 *   tmpColor?: any,
 *   cam?: any,
 *   cx?: number,
 *   cz?: number,
 *   tune?: any,
 *   anchors?: any,
 *   arenaAnchors?: any,
 *   reducedMotion?: () => boolean,
 * }} ctx
 */
export function createDuskRig(THREE, ctx) {
  const { box, scene, game } = ctx;
  const dummy = ctx.dummy || new THREE.Object3D();
  const tmpColor = ctx.tmpColor || new THREE.Color();
  const anchors = ctx.anchors || null;
  const arenaAnchors = ctx.arenaAnchors || null;
  const isReduced = typeof ctx.reducedMotion === "function" ? ctx.reducedMotion : () => false;
  const addBlend = THREE.AdditiveBlending != null ? { blending: THREE.AdditiveBlending } : {};

  const radialTex = makeSoftTexture(THREE, "glow");
  const mistTex = makeSoftTexture(THREE, "mist");
  const textures = [radialTex, mistTex].filter(Boolean);
  const flatGeo = makeFlatPlane(THREE, box);

  const matGlow = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, transparent: true, opacity: 0.34, depthWrite: false, ...addBlend });
  const matCore = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  const matWillow = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.84, metalness: 0.02 });
  const matLife = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.62, metalness: 0.1 });
  const matMist = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: mistTex ? 0.34 : 0.12,
    depthWrite: false, fog: true, ...(mistTex ? { map: mistTex } : {}),
  });
  const matCap = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88, metalness: 0.02 });
  const matLeaf = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.76, metalness: 0.02 });
  const matSheen = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: radialTex ? 0.42 : 0.10,
    depthWrite: false, toneMapped: false, ...(radialTex ? { map: radialTex } : {}), ...addBlend,
  });
  const mats = [matGlow, matCore, matWillow, matLife, matMist, matCap, matLeaf, matSheen];

  const pools = [];
  function makePool(name, material, limit, geometry = box) {
    const mesh = new THREE.InstancedMesh(geometry, material, limit);
    mesh.name = name;
    mesh.visible = false;
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (typeof mesh.setColorAt === "function") {
      mesh.setColorAt(0, tmpColor.setHex(0xffffff).multiplyScalar(1));
      if (mesh.instanceColor && typeof mesh.instanceColor.setUsage === "function") {
        mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      }
    }
    pools.push(mesh);
    scene.add(mesh);
    return mesh;
  }

  const glowPool = makePool("duskRigGlow", matGlow, MAX_GLOW);
  const corePool = makePool("duskRigLanternCores", matCore, MAX_CORE);
  const willowPool = makePool("duskRigWillows", matWillow, MAX_WILLOW);
  const lifePool = makePool("duskRigRavens", matLife, MAX_LIFE);
  const mistPool = makePool("duskRigMist", matMist, MAX_MIST, flatGeo);
  const capPool = makePool("duskRigSnowCaps", matCap, MAX_CAP);
  const leafPool = makePool("duskRigLeaves", matLeaf, MAX_LEAF);
  const sheenPool = makePool("duskRigSheen", matSheen, MAX_SHEEN, flatGeo);
  const haloPool = makePool("duskRigHalos", matSheen, MAX_HALO, flatGeo);
  const weatherPools = { mist: mistPool, leaves: leafPool, caps: capPool, glow: glowPool, sheen: sheenPool };

  // Preallocated waypoint polyline & sorting buffers (rebuilt only on gen change).
  const wpOrder = new Int32Array(32);
  const routeX = new Float64Array(MAX_ROUTE);
  const routeY = new Float64Array(MAX_ROUTE);
  const routeZ = new Float64Array(MAX_ROUTE);
  const routeS = new Float64Array(MAX_ROUTE);
  const gravePerchIdx = new Int32Array(6);
  let routeN = 0, routeLen = 0, gravePerchN = 0;
  let bellX = 0, bellY = 8, bellZ = -20, hasBell = false;

  // Rig clock, anchor cache, and smooth eased weather state (reused per frame).
  let tSec = 0, lastGen = -1, lastActiveRef = null, lastSandboxMode = null, currentWeather = "";
  let reactionUntil = 0, reactionPower = 0, reactionKind = "fireflies", reactionNow = 0, reactionKindNow = "";
  let statActive = false, statProcession = 0, statValleyWalkers = 0, statLanternGlow = 0, statGlassGlow = 0;
  let statCottageGlow = 0, statRavens = 0, statFronds = 0;
  const wState = {
    tSec: 0, motion: 1, reduced: false,
    fogAmt: 0, wetAmt: 0, stormAmt: 0, petalAmt: 0, snowAmt: 0, fireflyAmt: 0, eerieAmt: 0,
    hasBell: false, bellX: 0, bellZ: -20,
    sandbox: false, focusX: 0, focusZ: 0,
  };
  const wOut = { mist: 0, valleyMist: 0, smoke: 0, leaves: 0, caps: 0, fireflies: 0, sheen: 0, lightning: 0, stormFlash: 0 };

  function put(mesh, x, y, z, sx, sy, sz, hex, yaw = 0, pitch = 0, roll = 0, gain = 1) {
    const limit = mesh.limit != null ? mesh.limit : mesh.instanceMatrix.count;
    if (mesh.count >= limit) return;
    dummy.position.set(x, y, z);
    dummy.rotation.set(pitch, yaw, roll, "YXZ");
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    const idx = mesh.count;
    mesh.setMatrixAt(idx, dummy.matrix);
    mesh.setColorAt(idx, tmpColor.setHex(hex).multiplyScalar(gain));
    mesh.count = idx + 1;
  }

  const sandboxLife = createDuskSandboxLife(put, {
    life: lifePool, cores: corePool, glow: glowPool, willows: willowPool, halos: haloPool, sheen: sheenPool,
  }, {
    game, cam: ctx.cam, cx: ctx.cx || 0, cz: ctx.cz || 0,
  });

  function hideAll() {
    sandboxLife.reset();
    for (let i = 0; i < pools.length; i++) {
      pools[i].count = 0;
      pools[i].visible = false;
    }
    wState.fogAmt = wState.wetAmt = wState.stormAmt = 0;
    wState.petalAmt = wState.snowAmt = wState.fireflyAmt = wState.eerieAmt = 0;
    wOut.mist = wOut.valleyMist = wOut.smoke = wOut.leaves = wOut.caps = wOut.fireflies = wOut.sheen = wOut.lightning = wOut.stormFlash = 0;
    currentWeather = "";
    reactionUntil = 0; reactionPower = 0; reactionKind = "fireflies"; reactionNow = 0; reactionKindNow = "";
    lastGen = -1;
    lastActiveRef = null;
    routeN = routeLen = gravePerchN = 0;
    hasBell = false;
    statActive = false;
    statProcession = statValleyWalkers = statLanternGlow = statGlassGlow = statCottageGlow = statRavens = statFronds = 0;
  }

  function reset() {
    hideAll();
    tSec = 0;
  }

  function pushRoutePt(x, y, z) {
    if (routeN >= MAX_ROUTE) return;
    if (routeN > 0) {
      const dx = x - routeX[routeN - 1], dy = y - routeY[routeN - 1], dz = z - routeZ[routeN - 1];
      const d = sqrt(dx * dx + dy * dy + dz * dz);
      if (d < 0.05) return;
      routeLen += d;
    }
    routeX[routeN] = x;
    routeY[routeN] = y;
    routeZ[routeN] = z;
    routeS[routeN] = routeLen;
    routeN++;
  }

  function pushSafeSegment(ax, ay, az, bx, by, bz) {
    const padX = BOARD_HALF_X + 0.8, padZ = BOARD_HALF_Z + 0.8;
    if (!segmentClipsBoard(ax, az, bx, bz, padX, padZ)) { pushRoutePt(bx, by, bz); return; }
    const rX = BOARD_HALF_X + 2.2, rZ = BOARD_HALF_Z + 2.2, my = (ay + by) * 0.5;
    if (abs(az) >= padZ && abs(bz) >= padZ && az * bz > 0) {
      const ez = az >= 0 ? max(rZ, az) : min(-rZ, az);
      pushRoutePt(ax, ay, ez); pushRoutePt(bx, by, ez); pushRoutePt(bx, by, bz);
    } else if (abs(ax) >= padX && abs(bx) >= padX && ax * bx > 0) {
      const ex = ax >= 0 ? max(rX, ax) : min(-rX, ax);
      pushRoutePt(ex, ay, az); pushRoutePt(ex, by, bz); pushRoutePt(bx, by, bz);
    } else if (ax * bx < 0) {
      const ez = (az + bz >= 0 ? 1 : -1) * rZ;
      const sx = ax >= 0 ? rX : -rX, ex = bx >= 0 ? rX : -rX;
      if (abs(az) < padZ) pushRoutePt(sx, ay, az);
      pushRoutePt(sx, ay, ez); pushRoutePt(ex, by, ez);
      if (abs(bz) < padZ) pushRoutePt(ex, by, bz);
      pushRoutePt(bx, by, bz);
    } else if (az * bz < 0) {
      const ex = (ax + bx >= 0 ? 1 : -1) * rX;
      const sz = az >= 0 ? rZ : -rZ, ez = bz >= 0 ? rZ : -rZ;
      if (abs(ax) < padX) pushRoutePt(ax, ay, sz);
      pushRoutePt(ex, ay, sz); pushRoutePt(ex, by, ez);
      if (abs(bx) < padX) pushRoutePt(bx, by, ez);
      pushRoutePt(bx, by, bz);
    } else {
      pushRoutePt((ax + bx >= 0 ? 1 : -1) * rX, my, (az + bz >= 0 ? 1 : -1) * rZ);
      pushRoutePt(bx, by, bz);
    }
  }

  function rebuildFromAnchors(active) {
    lastGen = active.gen | 0;
    lastActiveRef = active;
    routeN = routeLen = gravePerchN = 0;
    hasBell = false;
    if (game.sandbox) return;

    const chapel = active.chapel;
    if (chapel) {
      for (let i = 0; i < chapel.n; i++) {
        const c = chapel[i];
        if (c.kind === "belltower") {
          bellX = c.x;
          bellY = c.towerY != null ? c.towerY : c.y + 8;
          bellZ = c.z;
          hasBell = true;
          break;
        }
      }
    }

    const lanterns = active.lanterns;
    const n = lanterns ? min(lanterns.n, wpOrder.length) : 0;
    for (let i = 0; i < n; i++) wpOrder[i] = i;
    for (let i = 1; i < n; i++) {
      const key = wpOrder[i];
      const keyWp = lanterns[key].waypoint != null ? lanterns[key].waypoint : key;
      let j = i - 1;
      while (j >= 0 && (lanterns[wpOrder[j]].waypoint != null ? lanterns[wpOrder[j]].waypoint : wpOrder[j]) > keyWp) {
        wpOrder[j + 1] = wpOrder[j];
        j--;
      }
      wpOrder[j + 1] = key;
    }

    let started = false, prevX = 0, prevY = 0, prevZ = 0;
    for (let i = 0; i < n; i++) {
      const l = lanterns[wpOrder[i]];
      if (insideBoard(l.x, l.z)) continue;
      if (!started) { pushRoutePt(l.x, l.y + 0.55, l.z); started = true; }
      else pushSafeSegment(prevX, prevY, prevZ, l.x, l.y + 0.55, l.z);
      prevX = l.x; prevY = l.y + 0.55; prevZ = l.z;
    }
    if (active.gate && active.gate.n > 0) {
      const g = active.gate[0];
      if (!started) { pushRoutePt(g.x, g.y + 0.55, g.z + 1.2); started = true; }
      else pushSafeSegment(prevX, prevY, prevZ, g.x, g.y + 0.55, g.z + 1.2);
      prevX = g.x; prevY = g.y + 0.55; prevZ = g.z + 1.2;
    }
    if (hasBell) pushSafeSegment(prevX, prevY, prevZ, bellX + 1.8, bellY - 4.4, bellZ + 3.2);

    const surfaces = active.surfaces;
    if (surfaces) {
      for (let i = 0; i < surfaces.n && gravePerchN < gravePerchIdx.length; i++) {
        const s = surfaces[i];
        if ((s.kind === "grave-headstone" || s.kind === "grave-cross") && !insideBoard(s.x, s.z) && i % 5 === 0) {
          gravePerchIdx[gravePerchN++] = i;
        }
      }
    }
  }

  function sampleRouteAt(dist) {
    if (routeN === 0) return -1;
    let d = routeLen > 0.001 ? dist % routeLen : dist;
    if (d < 0) d += routeLen;
    let idx = 0;
    while (idx + 1 < routeN - 1 && routeS[idx + 1] < d) idx++;
    return idx;
  }

  function drawProcession(motion) {
    if (routeN < 2 || routeLen < 0.5) return;
    const speed = 1.05 * motion;
    const baseGain = 0.88 + wState.eerieAmt * 0.2 + wState.fogAmt * 0.14;
    for (let i = 0; i < PROCESSION_COUNT; i++) {
      const dist = (tSec * speed + (i / PROCESSION_COUNT) * routeLen) % routeLen;
      const seg = sampleRouteAt(dist);
      if (seg < 0) continue;
      const s0 = routeS[seg], s1 = routeS[seg + 1];
      const u = s1 > s0 ? (dist - s0) / (s1 - s0) : 0;
      const x = routeX[seg] + (routeX[seg + 1] - routeX[seg]) * u;
      const y = routeY[seg] + (routeY[seg + 1] - routeY[seg]) * u;
      const z = routeZ[seg] + (routeZ[seg + 1] - routeZ[seg]) * u;
      const yaw = atan2(routeX[seg + 1] - routeX[seg], routeZ[seg + 1] - routeZ[seg]);
      const bob = sin(tSec * 1.9 + i * 2.1) * 0.07 * motion;
      const flick = 0.86 + 0.14 * sin(tSec * 4.3 + i * 3.7);
      const lX = x + sin(yaw) * 0.22, lZ = z + cos(yaw) * 0.22, lY = y + 0.42 + bob;

      put(lifePool, x, y + 0.12 + bob * 0.35, z, 0.34, 0.72, 0.28, CLOAK_DARK, yaw);
      put(lifePool, x, y + 0.54 + bob * 0.35, z, 0.24, 0.22, 0.22, CLOAK_TRIM, yaw);
      put(corePool, lX, lY, lZ, 0.13, 0.17, 0.13, GOLD, yaw, 0, 0, baseGain * flick);
      put(glowPool, lX, lY, lZ, 0.26, 0.3, 0.26, AMBER, 0, 0, 0, 0.42 * baseGain * flick);
      statProcession++;
    }
  }

  function drawValleyWalkers(active, motion) {
    // Slow-moving lantern-bearers gliding along lower valley paths/cottages toward the cliff foot.
    const vp = active.valleyPaths;
    const vl = active.valley;
    const usePaths = !!(vp && vp.n >= 2);
    const useCottages = !usePaths && !!(vl && vl.n >= 2);
    const gain = 0.72 + wState.fogAmt * 0.22 + wState.eerieAmt * 0.24;
    for (let i = 0; i < VALLEY_WALKERS; i++) {
      let x = 0, y = -13.2, z = 0, yaw = 0;
      if (usePaths) {
        const idx = i % vp.n;
        const nxt = (idx + 1) % vp.n;
        const u = 0.5 + 0.5 * sin(tSec * (0.09 + (i % 3) * 0.02) * motion + i * 1.3);
        const a = vp[idx], b = vp[nxt];
        x = a.x + (b.x - a.x) * u;
        y = (a.y != null ? a.y : -14) + 0.8 + (b.y != null ? b.y - (a.y != null ? a.y : -14) : 0) * u;
        z = a.z + (b.z - a.z) * u;
        yaw = atan2(b.x - a.x, b.z - a.z);
      } else if (useCottages) {
        const idx = (i * 2) % vl.n;
        const nxt = (idx + 1) % vl.n;
        const u = 0.5 + 0.5 * sin(tSec * (0.08 + (i % 3) * 0.018) * motion + i * 1.7);
        const a = vl[idx], b = vl[nxt];
        x = a.x + (b.x - a.x) * u;
        y = (a.y != null ? a.y : -14) + 0.8;
        z = a.z + (b.z - a.z) * u;
        yaw = atan2(b.x - a.x, b.z - a.z);
      } else {
        const ang = (i / VALLEY_WALKERS) * TAU + tSec * 0.022 * motion;
        const r = 45 + (i % 3) * 3.5;
        x = cos(ang) * r;
        z = sin(ang) * r;
        yaw = atan2(-sin(ang), cos(ang));
      }
      const bob = sin(tSec * 1.7 + i * 2.4) * 0.06 * motion;
      const flick = 0.84 + 0.16 * sin(tSec * 3.9 + i * 2.7);
      put(lifePool, x, y + bob * 0.4, z, 0.3, 0.72, 0.26, CLOAK_DARK, yaw);
      put(corePool, x + sin(yaw) * 0.2, y + 0.34 + bob, z + cos(yaw) * 0.2, 0.18, 0.22, 0.18, GOLD, yaw, 0, 0, gain * flick);
      put(glowPool, x + sin(yaw) * 0.2, y + 0.34 + bob, z + cos(yaw) * 0.2, 0.4, 0.44, 0.4, AMBER, 0, 0, 0, 0.62 * gain * flick);
      statValleyWalkers++;
    }
  }

  function wetHalo(x, y, z, size, ry = 0, groundY = 0.04) {
    const amount = game.sandbox ? wState.wetAmt : 0;
    if (amount <= 0.01) return;
    // Soft ground-hugging damp light reflections instead of floating sphere orbs.
    const gy = min(y - 0.15, groundY);
    put(glowPool, x, y, z, 0.24, 0.28, 0.24, ROSE, ry, 0, 0, amount * 0.18);
    put(haloPool, x, gy, z, size * 4.2, 1, size * 4.2, AMBER, ry, 0, 0, amount * 0.42);
    put(haloPool, x, gy + 0.01, z, size * 6.8, 1, size * 6.8, VIOLET, ry, 0, 0, amount * 0.28);
  }

  function drawBreathingLights(active) {
    const breathe = 0.78 + 0.22 * sin(tSec * 1.35);
    const stormDip = 1 - wState.stormAmt * 0.22;
    const nightBoost = 1 + wState.eerieAmt * 0.32 + wState.fireflyAmt * 0.24 + wState.fogAmt * 0.18;

    const lanterns = active.lanterns;
    if (lanterns) {
      for (let i = 0; i < lanterns.n; i++) {
        const l = lanterns[i];
        const flick = 0.82 + 0.18 * sin(tSec * 3.7 + i * 1.73) * sin(tSec * 1.6 + i * 0.91);
        // Compact halo nested inside the iron lantern cage (avoids blocky yellow dice up close).
        const s = 0.24 + 0.05 * flick;
        put(glowPool, l.x, l.y + 1.86, l.z, s, s * 1.08, s, AMBER, 0, 0, 0, 0.36 * flick * nightBoost * stormDip);
        if (game.sandbox) {
          const groundCol = wState.eerieAmt > 0.25 ? 0xc4b5fd : AMBER;
          put(haloPool, l.x, l.y + 0.04, l.z, 2.8, 1, 2.8, groundCol, 0, 0, 0, (0.28 + wState.wetAmt * 0.22) * flick);
          wetHalo(l.x, l.y + 1.86, l.z, 0.62, 0, l.y + 0.045);
        } else {
          wetHalo(l.x, l.y + 1.86, l.z, 0.55);
        }
        statLanternGlow++;
      }
    }
    if (active.valleyGraveyards) {
      for (let i = 0; i < active.valleyGraveyards.n; i++) {
        const vg = active.valleyGraveyards[i];
        const flick = 0.78 + 0.22 * sin(tSec * 2.8 + i * 2.1);
        put(glowPool, vg.x, vg.lanternY != null ? vg.lanternY : vg.y + 1.9, vg.z, 0.34, 0.38, 0.34, AMBER, 0, 0, 0, 0.52 * flick * nightBoost);
        statLanternGlow++;
      }
    }
    const chapel = active.chapel;
    if (chapel) {
      for (let i = 0; i < chapel.n; i++) {
        const c = chapel[i];
        if (c.kind !== "stainedGlass") continue;
        const isSide = c.id.indexOf("side") !== -1, isTower = c.id.indexOf("tower") !== -1;
        const col = isSide ? VIOLET : c.id.indexOf("left") !== -1 ? ROSE : AMBER;
        const pulse = (0.76 + 0.24 * sin(tSec * 0.95 + i * 1.4)) * nightBoost * stormDip;
        put(glowPool,
          (c.glassX != null ? c.glassX : c.x) + (isSide ? 0.04 : 0),
          c.glassY != null ? c.glassY : c.y + 2.0,
          (c.glassZ != null ? c.glassZ : c.z) + (isSide ? 0 : 0.04),
          isSide ? 0.10 : isTower ? 0.52 : 0.42,
          isTower ? 0.80 : 0.78,
          isSide ? 0.42 : 0.10, col, c.ry || 0, 0, 0, 0.34 * pulse);
        wetHalo(
          (c.glassX != null ? c.glassX : c.x) + (isSide ? 0.04 : 0),
          c.glassY != null ? c.glassY : c.y + 2.0,
          (c.glassZ != null ? c.glassZ : c.z) + (isSide ? 0 : 0.04),
          isTower ? 0.85 : 0.62, c.ry || 0, (c.y || 0) + 0.05);
        statGlassGlow++;
      }
    }
    if (active.surfaces) {
      for (let i = 0; i < active.surfaces.n; i++) {
        const s = active.surfaces[i];
        if (s.kind !== "cottage-roof") continue;
        const pulse = (0.72 + 0.28 * sin(tSec * 0.65 + i * 2.3)) * breathe * nightBoost;
        const ry = s.ry || 0;
        put(glowPool, s.x + sin(ry) * (s.d * 0.44), s.y + 1.15, s.z + cos(ry) * (s.d * 0.44), 0.42, 0.48, 0.14, i % 2 ? ROSE : AMBER, ry, 0, 0, 0.32 * pulse);
        statCottageGlow++;
      }
    }
    if (active.valley) {
      for (let i = 0; i < active.valley.n; i++) {
        const v = active.valley[i];
        const pulse = 0.72 + 0.28 * sin(tSec * 0.7 + i * 1.9);
        put(glowPool,
          v.glassX != null ? v.glassX : v.x,
          v.glassY != null ? v.glassY : v.y + 0.95,
          v.glassZ != null ? v.glassZ : v.z,
          0.52, 0.42, 0.52, i % 2 ? AMBER : GOLD, v.ry || 0, 0, 0, 0.34 * pulse);
        statCottageGlow++;
      }
    }
  }

  function drawPerchedRaven(x, y, z, yaw, phase, motion) {
    const bob = sin(tSec * 1.8 + phase) * 0.02 * motion;
    const headYaw = yaw + sin(tSec * 0.85 + phase * 1.7) * 0.42 * motion;
    const wingLift = sin(tSec * 0.55 + phase) > 0.94 ? 0.14 * motion : 0;
    put(lifePool, x, y + 0.14 + bob, z, 0.26, 0.22, 0.38, RAVEN_BODY, yaw);
    put(lifePool, x + sin(yaw) * 0.16, y + 0.3 + bob, z + cos(yaw) * 0.16, 0.16, 0.15, 0.16, RAVEN_BODY, headYaw);
    put(lifePool, x + sin(headYaw) * 0.25, y + 0.3 + bob, z + cos(headYaw) * 0.25, 0.06, 0.05, 0.12, RAVEN_BEAK, headYaw);
    put(lifePool, x - sin(yaw) * 0.24, y + 0.12 + bob, z - cos(yaw) * 0.24, 0.18, 0.06, 0.22, RAVEN_WING, yaw, -0.22);
    if (wingLift > 0.01) put(lifePool, x, y + 0.22 + bob, z, 0.58, 0.05, 0.24, RAVEN_WING, yaw, 0, wingLift);
    statRavens++;
  }

  function drawRavens(active, motion) {
    if (active.gate && active.gate.n > 0) {
      const g = active.gate[0], ry = g.ry || 0, cr = cos(ry), sr = sin(ry);
      const py = g.archY != null ? g.archY + 0.12 : g.y + 3.92;
      drawPerchedRaven(g.x - 1.95 * cr, py, g.z + 1.95 * sr, ry + 0.35, 0.4, motion);
      drawPerchedRaven(g.x + 1.95 * cr, py, g.z - 1.95 * sr, ry - 0.4, 2.2, motion);
    }
    if (active.surfaces) {
      for (let i = 0; i < gravePerchN; i++) {
        const s = active.surfaces[gravePerchIdx[i]];
        drawPerchedRaven(s.x, s.surfaceY, s.z, (s.ry || 0) + 0.5, i * 1.9 + 1.1, motion);
      }
    }
    const baseY = hasBell ? bellY + 2.8 : 13.5;
    const cx = hasBell ? bellX * 0.4 : 0, cz = hasBell ? bellZ * 0.5 : -6;
    for (let i = 0; i < GLIDING_RAVENS; i++) {
      const ph = i * 1.57 + 0.3;
      const sp = (0.14 + (i % 3) * 0.025) * (0.85 + 0.15 * motion) * (1 + wState.stormAmt * 0.35);
      const rx = 18 + (i % 2) * 5, rz = 12 + ((i + 1) % 2) * 5, ang = tSec * sp + ph;
      const x = cx + cos(ang) * rx, z = cz + sin(ang + sin(ang * 0.5) * 0.25) * rz;
      const yaw = atan2(-sin(ang) * rx, cos(ang) * rz);
      const y = baseY + i * 0.85 + sin(tSec * 0.6 + ph) * 0.7;
      const cycle = (tSec * 0.45 + i * 0.37) % 1;
      const flap = cycle < 0.34 ? sin(tSec * 8.2 + i * 2.1) * 0.55 * motion : 0.06 * sin(tSec * 1.4 + ph);
      const bank = -sin(ang) * 0.16, cs = cos(yaw), sn = sin(yaw);
      put(lifePool, x, y, z, 0.22, 0.12, 0.48, RAVEN_BODY, yaw, 0, bank);
      put(lifePool, x - cs * 0.48, y + flap * 0.2, z + sn * 0.48, 0.84, 0.05, 0.24, RAVEN_WING, yaw, 0, bank + 0.12 + flap);
      put(lifePool, x + cs * 0.48, y + flap * 0.2, z - sn * 0.48, 0.84, 0.05, 0.24, RAVEN_WING, yaw, 0, bank - 0.12 - flap);
      put(lifePool, x - sn * 0.34, y, z - cs * 0.34, 0.18, 0.05, 0.22, RAVEN_WING, yaw, 0, bank);
      statRavens++;
    }
  }

  function drawWillows(active, motion) {
    const willows = active.willows;
    if (!willows) return;
    const windAmp = (0.09 + wState.stormAmt * 0.34 + wState.wetAmt * 0.1 + wState.petalAmt * 0.06) * motion;
    const freq = 1.05 + wState.stormAmt * 1.65;
    const frondCol = wState.stormAmt > 0.35 || wState.wetAmt > 0.45 ? WILLOW_WET : WILLOW_A;
    for (let i = 0; i < willows.n; i++) {
      const w = willows[i], baseR = w.radius * 0.86, s = w.scale || 1, segLen = 0.72 * s;
      for (let f = 0; f < WILLOW_FRONDS; f++) {
        const ang = (w.ry || 0) + (f / WILLOW_FRONDS) * TAU, ph = i * 1.9 + f * 0.87;
        const swayX = sin(tSec * freq + ph) * windAmp + wState.stormAmt * 0.18;
        const swayZ = cos(tSec * freq * 0.82 + ph) * windAmp * 0.65;
        const lagX = sin(tSec * freq + ph - 0.55) * windAmp * 1.45 + wState.stormAmt * 0.24;
        const lagZ = cos(tSec * freq * 0.82 + ph - 0.55) * windAmp * 0.9;
        const ax = w.x + cos(ang) * baseR, az = w.z + sin(ang) * baseR;
        put(willowPool, ax + swayX * 0.18, w.canopyY - segLen * 0.5, az + swayZ * 0.18, 0.14 * s, segLen, 0.14 * s, frondCol, ang, swayZ * 0.7, swayX);
        put(willowPool, ax + lagX * 0.45, w.canopyY - segLen * 1.38, az + lagZ * 0.45, 0.1 * s, segLen * 0.92, 0.1 * s, WILLOW_B, ang, lagZ * 1.05, lagX * 1.35);
        statFronds += 2;
      }
    }
  }

  function update(dt, ts) {
    const safeDt = dt > 0 ? min(MAX_DT, dt) : 0;
    const env = game && game.env;
    const active = game && game.sandbox ? anchors : arenaAnchors;
    if (!env || env.theme !== "DUSK" || !active) {
      if (statActive || wState.fogAmt > 0 || wState.snowAmt > 0 || wState.stormAmt > 0 || wState.petalAmt > 0 || wState.fireflyAmt > 0 || wState.wetAmt > 0 || wState.eerieAmt > 0) {
        hideAll();
      }
      return;
    }
    const sandboxMode = !!game.sandbox;
    if (sandboxMode !== lastSandboxMode) {
      sandboxLife.reset();
      lastSandboxMode = sandboxMode;
    }
    if (game.sandbox && !hasSandboxAnchors(active)) {
      hideAll();
      return;
    }

    const reduced = !!isReduced();
    const motion = reduced ? 0.35 : 1.0;
    tSec += safeDt;
    statActive = true;
    if (active !== lastActiveRef || (active.gen | 0) !== lastGen) rebuildFromAnchors(active);

    currentWeather = env.weather || "CLEAR";
    const w = effectiveWeather("DUSK", currentWeather);
    const isFog = currentWeather === "FOG", isWetFog = currentWeather === "WETFOG";
    const isEerie = currentWeather === "EERIE", isStorm = currentWeather === "STORM";
    const isPetals = currentWeather === "PETALS", isSnow = currentWeather === "SNOW";
    const isFireflies = currentWeather === "FIREFLIES";
    const isWet = isStorm || isWetFog || currentWeather === "RAIN" || w.residue === "wet";

    wState.tSec = tSec;
    wState.motion = motion;
    wState.reduced = reduced;
    wState.hasBell = hasBell;
    wState.bellX = bellX;
    wState.bellZ = bellZ;
    wState.sandbox = !!game.sandbox;
    const camTarget = ctx.cam && ctx.cam.target;
    wState.focusX = camTarget && Number.isFinite(camTarget.x) ? camTarget.x : 0;
    wState.focusZ = camTarget && Number.isFinite(camTarget.z) ? camTarget.z : 0;
    reactionNow = ts < reactionUntil ? reactionPower : 0;
    reactionKindNow = ts < reactionUntil ? reactionKind : "";
    wState.fogAmt = easeLinear(wState.fogAmt, min(1, (isFog ? 1 : isWetFog ? 0.85 : isEerie ? 0.72 : MIST_BASE_CLEAR)
      + reactionNow * (reactionKindNow === "mist" ? 0.35 : reactionKindNow === "bell" ? 0.2 : 0)), safeDt * 0.9);
    wState.wetAmt = easeLinear(wState.wetAmt, isWet ? 1 : 0, safeDt * (isWet ? 0.95 : 1.9));
    wState.stormAmt = easeLinear(wState.stormAmt, isStorm ? 1 : 0, safeDt * (isStorm ? 1.1 : 2.0));
    wState.petalAmt = easeLinear(wState.petalAmt, isPetals ? 1 : 0, safeDt * (isPetals ? 0.9 : 1.8));
    wState.snowAmt = easeLinear(wState.snowAmt, isSnow ? 1 : 0, safeDt * (isSnow ? 0.52 : 2.0));
    wState.fireflyAmt = easeLinear(wState.fireflyAmt, min(1, (isFireflies ? 1 : 0) + (reactionKindNow === "fireflies" ? reactionNow : 0)), safeDt * (isFireflies ? 0.95 : 1.8));
    wState.eerieAmt = easeLinear(wState.eerieAmt, min(1, (isEerie ? 1 : 0) + (reactionKindNow === "bell" ? reactionNow : 0)), safeDt * (isEerie ? 1.0 : 1.8));

    for (let i = 0; i < pools.length; i++) pools[i].count = 0;
    statProcession = statValleyWalkers = statLanternGlow = statGlassGlow = statCottageGlow = statRavens = statFronds = 0;

    if (game.sandbox) {
      sandboxLife.update(active, wState, safeDt);
      drawBreathingLights(active);
    } else {
      drawProcession(motion);
      drawValleyWalkers(active, motion);
      drawBreathingLights(active);
      drawRavens(active, motion);
      drawWillows(active, motion);
    }
    drawDuskWeather(put, weatherPools, active, wState, wOut);

    for (let i = 0; i < pools.length; i++) {
      const m = pools[i];
      m.visible = m.count > 0;
      if (m.visible) {
        if (m.instanceMatrix) m.instanceMatrix.needsUpdate = true;
        if (m.instanceColor) m.instanceColor.needsUpdate = true;
      }
    }
  }

  function dispose() {
    hideAll();
    for (let i = 0; i < pools.length; i++) {
      scene.remove(pools[i]);
      if (typeof pools[i].dispose === "function") pools[i].dispose();
    }
    for (let i = 0; i < mats.length; i++) {
      if (typeof mats[i].dispose === "function") mats[i].dispose();
    }
    for (let i = 0; i < textures.length; i++) {
      if (typeof textures[i].dispose === "function") textures[i].dispose();
    }
    if (flatGeo !== box && typeof flatGeo.dispose === "function") flatGeo.dispose();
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
    reset,
    dispose,
    mats,
    meshes: { glow: glowPool, cores: corePool, willows: willowPool, life: lifePool, mist: mistPool, caps: capPool, leaves: leafPool, sheen: sheenPool, halos: haloPool },
    debug: () => {
      const sandboxStats = sandboxLife.debug();
      return {
      active: statActive, gen: lastGen, weather: currentWeather, clock: tSec,
      routePoints: routeN, routeLength: routeLen,
      procession: statProcession, valleyWalkers: statValleyWalkers, lanternGlow: statLanternGlow, glassGlow: statGlassGlow,
      cottageGlow: statCottageGlow, ravens: statRavens, fronds: statFronds,
      mist: wOut.mist, valleyMist: wOut.valleyMist, smoke: wOut.smoke, leaves: wOut.leaves, caps: wOut.caps, fireflies: wOut.fireflies,
      sheen: wOut.sheen, lightning: wOut.lightning, stormFlash: wOut.stormFlash,
      fogAmt: wState.fogAmt, wetAmt: wState.wetAmt, stormAmt: wState.stormAmt,
      petalAmt: wState.petalAmt, snowAmt: wState.snowAmt, fireflyAmt: wState.fireflyAmt, eerieAmt: wState.eerieAmt,
      reaction: +reactionNow.toFixed(3), reactionKind: reactionKindNow,
      counts: {
        glow: glowPool.count, cores: corePool.count, willows: willowPool.count, life: lifePool.count,
        mist: mistPool.count, caps: capPool.count, leaves: leafPool.count, sheen: sheenPool.count, halos: haloPool.count,
      },
      sandboxPriests: sandboxStats.priests,
      sandboxRavens: sandboxStats.ravens,
      priestSpeed: sandboxStats.priestSpeed,
      skeletonMotion: sandboxStats.skeletonMotion,
      deadTreeMotion: sandboxStats.deadTreeMotion,
      bloodAccents: sandboxStats.bloodAccents,
      anchorTargets: sandboxStats.anchorTargets,
      originFallbacks: sandboxStats.originFallbacks,
      sandboxFocusX: sandboxStats.focusX,
      sandboxFocusZ: sandboxStats.focusZ,
      };
    },
  };
}
