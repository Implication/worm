import { cellBlocked, groundYAt, SAND_HALF } from "../sandbox.js";

const TAU = Math.PI * 2;
const PRIEST_COUNT = 10;
const SPAWN_R = 24;
const RECYCLE_R = SAND_HALF - 2;
const MAX_OBSTACLES = 1024;
const WALK_SPEED = 1.0;

const CLOAK_DARK = 0x24192f;
const CLOAK_TRIM = 0x3f2d4c;
const CLOAK_IRON = 0x1b1622;
const AMBER = 0xfbbf24;
const GOLD = 0xfde68a;
const RAVEN_BODY = 0x1b1724;
const RAVEN_WING = 0x2a2336;
const RAVEN_BEAK = 0x6f647a;
const BONE = 0xd8cfc2;
const SKULL = 0xb5a8b2;
const BONE_DARK = 0x8f8490;
const BLOOD = 0x7f1d1d;
const BLOOD_LIGHT = 0x991b1b;
const GHOST = 0xc4b5fd;
const ROSE = 0xfda4af;
const VIOLET = 0xa78bfa;
const TREE_TIMBER = 0x3b2b35;
const TREE_WET = 0x4d5d50;

const { sin, cos, abs, min, max, sqrt, atan2 } = Math;

function random(state) {
  let t = state.rng = (state.rng + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function angleDelta(from, to) {
  let d = (to - from) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
}

function putLocal(put, pool, x, z, y, c, s, ox, oy, oz, sx, sy, sz, color, yaw, pitch = 0, roll = 0, gain = 1) {
  put(pool, x + ox * c + oz * s, y + oy, z - ox * s + oz * c,
    sx, sy, sz, color, yaw, pitch, roll, gain);
}

function wetHalo(put, glowPool, haloPool, x, y, z, size, amount, yaw = 0, groundY = 0.04) {
  if (amount <= 0.01) return;
  // Soft ground-hugging damp reflection rings (no floating faceted orbs).
  put(glowPool, x, y, z, 0.22, 0.24, 0.22, ROSE, yaw, 0, 0, amount * 0.16);
  put(haloPool, x, groundY, z, size * 6.5, 1, size * 6.5, AMBER, yaw, 0, 0, amount * 0.38);
  put(haloPool, x, groundY + 0.01, z, size * 10.5, 1, size * 10.5, VIOLET, yaw, 0, 0, amount * 0.26);
}

function hasLifeAnchors(a) {
  return !!(a && ((a.items && a.items.length) || a.gate?.n || a.chapel?.n ||
    a.lanterns?.n || a.roosts?.n || a.surfaces?.n || a.skeletons?.n || a.deadTrees?.n));
}

/**
 * Sandbox-only DUSK inhabitants. Coordinates use the renderer's decentered
 * world space; simulation lookups convert them back through cx/cz.
 */
export function createDuskSandboxLife(put, pools, ctx) {
  const { game } = ctx;
  const lifePool = pools.life;
  const corePool = pools.cores;
  const glowPool = pools.glow;
  const haloPool = pools.halos || glowPool;
  const sheenPool = pools.sheen || glowPool;
  const willowPool = pools.willows;
  const cam = ctx.cam || null;
  const cx = ctx.cx || 0;
  const cz = ctx.cz || 0;

  const priests = Array.from({ length: PRIEST_COUNT }, (_, i) => ({
    rng: (0x340 + i * 0x9e3779b9) | 0,
    x: 0, z: 0, tx: 0, tz: 0, yaw: 0, speed: WALK_SPEED,
    gait: i * 0.17, idle: i * 0.23, moving: false, active: false,
  }));
  const obstacleX = new Float64Array(MAX_OBSTACLES);
  const obstacleZ = new Float64Array(MAX_OBSTACLES);
  const obstacleHW = new Float64Array(MAX_OBSTACLES);
  const obstacleHD = new Float64Array(MAX_OBSTACLES);
  const obstacleC = new Float64Array(MAX_OBSTACLES);
  const obstacleS = new Float64Array(MAX_OBSTACLES);
  const pauseAnchors = [];
  let obstacleCount = 0;

  let initialized = false;
  let lastActive = null;
  let lastGen = -1;
  let focusX = 0, focusZ = 0;
  let previousFocusX = 0, previousFocusZ = 0;
  let travelX = 0, travelZ = 0;
  let focusReady = false;
  let priestCount = 0, ravenCount = 0;
  let priestSpeed = 0, skeletonMotion = 0, deadTreeMotion = 0, bloodAccents = 0;
  let anchorTargets = 0;
  let speedSum = 0, speedCount = 0;

  function resolveFocus() {
    const target = cam && cam.target;
    if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.z)) {
      focusReady = false;
      return false;
    }
    focusX = target.x;
    focusZ = target.z;
    focusReady = true;
    return true;
  }

  function isBlockedKind(kind) {
    return kind === "tombstone" || kind === "cross" || kind === "dead-tree" ||
      kind === "cypress" || kind === "fence" || kind === "iron-fence" ||
      kind === "wall" || kind === "low-wall" || kind === "mausoleum" ||
      kind === "crypt" || kind === "chapel" || kind === "gate";
  }

  function cacheObstacle(a) {
    if (obstacleCount >= MAX_OBSTACLES) return;
    const scale = a.scale || 1;
    const yaw = a.yaw != null ? a.yaw : a.ry || 0;
    const i = obstacleCount++;
    obstacleX[i] = a.x;
    obstacleZ[i] = a.z;
    obstacleHW[i] = max(0.18, (a.w || 1) * scale * 0.5 + 0.16);
    obstacleHD[i] = max(0.18, (a.d || 1) * scale * 0.5 + 0.16);
    obstacleC[i] = cos(yaw);
    obstacleS[i] = sin(yaw);
  }

  function syncObstacles(active) {
    obstacleCount = 0;
    pauseAnchors.length = 0;
    const items = active && active.items;
    if (items && items.length) {
      for (let i = 0; i < items.length; i++) {
        const a = items[i];
        const kind = a.kind === "scatter" ? a.variant : a.kind;
        if (isBlockedKind(kind)) cacheObstacle(a);
        if (kind === "tombstone" || kind === "cross" || kind === "lantern") pauseAnchors.push(a);
      }
      return;
    }
    const surfaces = active && active.surfaces;
    if (!surfaces) return;
    for (let i = 0; i < surfaces.n; i++) {
      const a = surfaces[i];
      if (a.kind === "grave-headstone" || a.kind === "grave-cross" || a.kind === "grave-crypt") {
        cacheObstacle(a);
        pauseAnchors.push(a);
      }
    }
  }

  function blocked(x, z) {
    if (Number.isFinite(game.seed)) {
      const gx = Math.round(x + cx), gz = Math.round(z + cz);
      if (cellBlocked(game.seed, gx, gz, game.chron, game.env && game.env.obstacles, game.arch, game.ledger)) {
        return true;
      }
    }
    for (let i = 0; i < obstacleCount; i++) {
      const dx = x - obstacleX[i], dz = z - obstacleZ[i];
      const lx = dx * obstacleC[i] - dz * obstacleS[i];
      const lz = dx * obstacleS[i] + dz * obstacleC[i];
      if (abs(lx) < obstacleHW[i] && abs(lz) < obstacleHD[i]) return true;
    }
    return false;
  }

  function groundY(x, z) {
    if (!Number.isFinite(game.seed)) return 0;
    return groundYAt(game.seed, Math.round(x + cx), Math.round(z + cz), game.strata || null);
  }

  function pickSpot(p, minR, maxR, leading) {
    let base = random(p) * TAU;
    if (leading) {
      if (travelX !== 0 || travelZ !== 0) base = atan2(travelZ, travelX);
      else base = atan2(focusZ - p.z, focusX - p.x);
    }
    for (let tries = 0; tries < 18; tries++) {
      const spread = leading ? (random(p) - 0.5) * 1.8 : 0;
      const angle = base + spread;
      const radius = minR + sqrt(random(p)) * (maxR - minR);
      const x = focusX + cos(angle) * radius;
      const z = focusZ + sin(angle) * radius;
      if (abs(x - focusX) > RECYCLE_R - 1 || abs(z - focusZ) > RECYCLE_R - 1) continue;
      if (!blocked(x, z)) {
        p.x = x; p.z = z; p.tx = x; p.tz = z;
        p.yaw = random(p) * TAU;
        p.moving = false;
        p.idle = 0.3 + random(p) * 1.4;
        p.active = true;
        return true;
      }
      if (!leading) base = random(p) * TAU;
    }
    p.active = false;
    return false;
  }

  function pickTarget(p) {
    if (pauseAnchors.length && random(p) < 0.35) {
      let nearby = null, seen = 0;
      for (let i = 0; i < pauseAnchors.length; i++) {
        const a = pauseAnchors[i];
        const dx = a.x - p.x, dz = a.z - p.z;
        const distance = sqrt(dx * dx + dz * dz);
        if (distance > 1.2 && distance < 16) {
          seen++;
          if (random(p) * seen < 1) nearby = a;
        }
      }
      if (nearby) {
        for (let tries = 0; tries < 6; tries++) {
          const angle = random(p) * TAU;
          const distance = 1.4 + random(p) * 1.8;
          const x = nearby.x + cos(angle) * distance;
          const z = nearby.z + sin(angle) * distance;
          if (abs(x - focusX) > RECYCLE_R - 2 || abs(z - focusZ) > RECYCLE_R - 2 || blocked(x, z)) continue;
          p.tx = x; p.tz = z; p.moving = true;
          anchorTargets++;
          return true;
        }
      }
    }
    for (let tries = 0; tries < 14; tries++) {
      const angle = random(p) * TAU;
      const distance = 2.5 + random(p) * 4.5;
      const x = p.x + cos(angle) * distance;
      const z = p.z + sin(angle) * distance;
      if (abs(x - focusX) > RECYCLE_R - 2 || abs(z - focusZ) > RECYCLE_R - 2) continue;
      if (blocked(x, z)) continue;
      p.tx = x; p.tz = z;
      p.moving = true;
      return true;
    }
    p.moving = false;
    p.idle = 0.5 + random(p) * 1.2;
    return false;
  }

  function initialize() {
    initialized = true;
    previousFocusX = focusX;
    previousFocusZ = focusZ;
    travelX = travelZ = 0;
    for (let i = 0; i < priests.length; i++) {
      const p = priests[i];
      p.rng = (0x340 + i * 0x9e3779b9) | 0;
      p.speed = WALK_SPEED * (0.84 + random(p) * 0.24);
      p.gait = random(p);
      pickSpot(p, i < 4 ? 2.5 : 5, i < 4 ? 14 : SPAWN_R, false);
    }
  }

  function recycle(p) {
    return pickSpot(p, 20, RECYCLE_R - 2, true);
  }

  function stepPriest(p, dt, st) {
    if (!p.active) return;
    if (!p.moving) {
      p.idle -= dt;
      if (p.idle <= 0) pickTarget(p);
      return;
    }
    const dx = p.tx - p.x, dz = p.tz - p.z;
    const distance = sqrt(dx * dx + dz * dz);
    if (distance <= 0.12) {
      p.x = p.tx; p.z = p.tz;
      p.moving = false;
      p.idle = 1.1 + random(p) * 2.4;
      return;
    }
    const eerieSlow = 1 - st.eerieAmt * 0.48;
    const motionScale = st.reduced ? 0.65 : 1;
    const step = min(distance, p.speed * eerieSlow * motionScale * dt);
    const nx = p.x + (dx / distance) * step;
    const nz = p.z + (dz / distance) * step;
    if (blocked(nx, nz)) {
      p.moving = false;
      p.idle = 0.4 + random(p) * 0.8;
      return;
    }
    p.x = nx; p.z = nz;
    p.yaw += angleDelta(p.yaw, atan2(dx, dz)) * min(1, dt * 5);
    p.gait = (p.gait + dt * 2.1) % 1;
  }

  function drawPriest(p, st) {
    if (!p.active) return;
    const moving = p.moving ? 1 : 0.25;
    const bob = sin(st.tSec * 1.9 + p.gait * TAU) * 0.045 * st.motion * moving;
    const ground = groundY(p.x, p.z);
    const y = ground + 0.02 + bob;
    const cs = cos(p.yaw), sn = sin(p.yaw);
    const sway = sin(st.tSec * 2.2 + p.gait * TAU) * 0.04 * st.motion * moving;
    const flicker = 0.86 + 0.14 * sin(st.tSec * 4.1 + p.gait * TAU);
    const lanternX = p.x + sn * 0.34 + cs * (0.14 + sway);
    const lanternZ = p.z + cs * 0.34 - sn * (0.14 + sway);
    const eerie = st.eerieAmt > 0.01;
    const wet = st.wetAmt || 0;
    // Layered gothic lantern-bearer: flared robe, torso, shoulder mantle, hood, arm + hanging lantern.
    put(lifePool, p.x, y + 0.24, p.z, 0.42, 0.48, 0.38, CLOAK_DARK, p.yaw);
    put(lifePool, p.x, y + 0.62, p.z, 0.30, 0.34, 0.26, CLOAK_DARK, p.yaw);
    put(lifePool, p.x, y + 0.80, p.z, 0.44, 0.14, 0.34, CLOAK_TRIM, p.yaw);
    put(lifePool, p.x, y + 1.00, p.z, 0.24, 0.24, 0.24, CLOAK_TRIM, p.yaw);
    put(lifePool, p.x - sn * 0.10, y + 1.08, p.z - cs * 0.10, 0.20, 0.12, 0.18, CLOAK_TRIM, p.yaw);
    put(lifePool, p.x + sn * 0.19 + cs * 0.14, y + 0.72, p.z + cs * 0.19 - sn * 0.14, 0.10, 0.10, 0.34, CLOAK_TRIM, p.yaw);
    put(lifePool, lanternX, y + 0.70, lanternZ, 0.18, 0.05, 0.18, CLOAK_IRON, p.yaw);
    put(lifePool, lanternX, y + 0.48, lanternZ, 0.18, 0.05, 0.18, CLOAK_IRON, p.yaw);
    put(sheenPool, lanternX, ground + 0.035, lanternZ, eerie ? 2.8 : 2.3, 1, eerie ? 2.8 : 2.3,
      eerie ? GHOST : AMBER, p.yaw, 0, 0, (eerie ? 0.36 : 0.28 + wet * 0.2) * flicker);
    put(corePool, lanternX, y + 0.59, lanternZ, 0.12, 0.17, 0.12, eerie ? GHOST : GOLD, p.yaw, 0, 0, flicker);
    put(glowPool, lanternX, y + 0.59, lanternZ, 0.24, 0.28, 0.24, eerie ? GHOST : AMBER, 0, 0, 0, (eerie ? 0.58 : 0.44) * flicker);
    wetHalo(put, glowPool, haloPool, lanternX, y + 0.59, lanternZ, 0.34, wet, p.yaw, ground + 0.045);
    speedSum += p.speed * (1 - st.eerieAmt * 0.48) * (st.reduced ? 0.65 : 1);
    speedCount++;
    if (eerie) {
      const sideX = cs * 0.22, sideZ = -sn * 0.22;
      put(lifePool, p.x, y + 0.10, p.z, 0.44, 0.14, 0.40, BLOOD, p.yaw, 0, 0, 0.85);
      put(lifePool, p.x + sn * 0.16, y + 0.36, p.z + cs * 0.16, 0.20, 0.28, 0.10, BLOOD, p.yaw, 0, 0, 0.85);
      put(lifePool, p.x + sideX, y + 0.64, p.z + sideZ, 0.09, 0.22, 0.12, BLOOD_LIGHT, p.yaw, 0, 0, 0.9);
      put(lifePool, p.x - sideX, y + 0.64, p.z - sideZ, 0.09, 0.22, 0.12, BLOOD_LIGHT, p.yaw, 0, 0, 0.9);
      bloodAccents++;
    }
    priestCount++;
  }

  function drawRaven(x, y, z, yaw, phase, st, gliding) {
    const bob = sin(st.tSec * 1.8 + phase) * 0.025 * st.motion;
    if (!gliding) {
      put(lifePool, x, y + 0.14 + bob, z, 0.26, 0.22, 0.38, RAVEN_BODY, yaw);
      put(lifePool, x + sin(yaw) * 0.16, y + 0.3 + bob, z + cos(yaw) * 0.16, 0.16, 0.15, 0.16, RAVEN_BODY, yaw);
      put(lifePool, x + sin(yaw) * 0.25, y + 0.3 + bob, z + cos(yaw) * 0.25, 0.06, 0.05, 0.12, RAVEN_BEAK, yaw);
      put(lifePool, x - sin(yaw) * 0.24, y + 0.12 + bob, z - cos(yaw) * 0.24, 0.18, 0.06, 0.22, RAVEN_WING, yaw, -0.22);
      ravenCount++;
      return;
    }
    const flap = sin(st.tSec * 7.2 + phase) * 0.42 * st.motion;
    const cs = cos(yaw), sn = sin(yaw);
    put(lifePool, x, y + bob, z, 0.22, 0.12, 0.48, RAVEN_BODY, yaw);
    put(lifePool, x - cs * 0.48, y + flap * 0.2 + bob, z + sn * 0.48, 0.84, 0.05, 0.24, RAVEN_WING, yaw, 0, flap);
    put(lifePool, x + cs * 0.48, y + flap * 0.2 + bob, z - sn * 0.48, 0.84, 0.05, 0.24, RAVEN_WING, yaw, 0, -flap);
    ravenCount++;
  }

  function drawRavens(active, st) {
    const roosts = active.roosts;
    if (!roosts) return;
    const count = min(roosts.n, 8);
    for (let i = 0; i < count; i++) {
      const r = roosts[i];
      const y = r.perchY != null ? r.perchY : r.canopyY != null ? r.canopyY : r.y + 2.2;
      drawRaven(r.x, y + 0.18, r.z, r.ry || 0, i * 1.7, st, false);
      if (i < 4) {
        const angle = st.tSec * (0.18 + i * 0.025) * st.motion + i * 1.9;
        const x = r.x + cos(angle) * (2.4 + i * 0.35);
        const z = r.z + sin(angle) * (2.0 + i * 0.3);
        drawRaven(x, y + 2.2 + sin(angle * 2) * 0.35, z, atan2(-sin(angle), cos(angle)), i, st, true);
      }
    }
  }

  function drawEerie(active, st) {
    const amount = st.eerieAmt;
    if (amount <= 0.01) return;
    const motion = amount * st.motion;
    const skeletons = active.skeletons;
    const skeletonN = skeletons ? min(skeletons.n, 8) : 0;
    for (let i = 0; i < skeletonN; i++) {
      const a = skeletons[i];
      const scale = a.scale || 1;
      const yaw = a.ry || 0, c = cos(yaw), s = sin(yaw);
      const sway = sin(st.tSec * 2.1 + i * 1.7) * 0.24 * motion;
      const lift = (0.5 + 0.5 * sin(st.tSec * 1.6 + i)) * 0.14 * motion;
      const y = a.y || 0;
      skeletonMotion = max(skeletonMotion, abs(sway) + lift);
      put(sheenPool, a.x, y + 0.03, a.z, 2.2 * scale, 1, 2.2 * scale, GHOST, yaw, 0, 0, 0.24 * amount);
      putLocal(put, willowPool, a.x, a.z, y, c, s, 0, 0.12 + lift, -0.46 * scale,
        0.24 * scale, 0.11 * scale, 0.26 * scale, SKULL, yaw + sway);
      putLocal(put, glowPool, a.x, a.z, y, c, s, -0.06 * scale, 0.19 + lift, -0.48 * scale,
        0.055 * scale, 0.04, 0.055 * scale, GHOST, yaw + sway, 0, 0, 0.72 * amount);
      putLocal(put, glowPool, a.x, a.z, y, c, s, 0.06 * scale, 0.19 + lift, -0.48 * scale,
        0.055 * scale, 0.04, 0.055 * scale, GHOST, yaw + sway, 0, 0, 0.72 * amount);
      putLocal(put, willowPool, a.x, a.z, y, c, s, 0, 0.04, -0.30 * scale,
        0.15 * scale, 0.06 * scale, 0.12 * scale, BONE_DARK, yaw);
      putLocal(put, willowPool, a.x, a.z, y, c, s, 0, 0.045, 0.02 * scale,
        0.065 * scale, 0.055 * scale, 0.52 * scale, BONE, yaw);
      for (let r = 0; r < 3; r++) {
        putLocal(put, willowPool, a.x, a.z, y, c, s, 0, 0.055, (-0.15 + r * 0.11) * scale,
          (0.34 - r * 0.03) * scale, 0.05 * scale, 0.055 * scale, BONE, yaw + sway * 0.5);
      }
      putLocal(put, willowPool, a.x, a.z, y, c, s, -0.28 * scale, 0.05 + lift, -0.01 * scale,
        0.065 * scale, 0.05 * scale, 0.42 * scale, BONE, yaw + sway * 1.1, sway * 0.8, 0);
      putLocal(put, willowPool, a.x, a.z, y, c, s, 0.28 * scale, 0.05 + lift, -0.01 * scale,
        0.065 * scale, 0.05 * scale, 0.42 * scale, BONE, yaw - sway * 1.1, -sway * 0.8, 0);
      putLocal(put, willowPool, a.x, a.z, y, c, s, -0.14 * scale, 0.04, 0.48 * scale,
        0.07 * scale, 0.055 * scale, 0.44 * scale, BONE, yaw + sway * 0.6);
      putLocal(put, willowPool, a.x, a.z, y, c, s, 0.14 * scale, 0.04, 0.48 * scale,
        0.07 * scale, 0.055 * scale, 0.44 * scale, BONE, yaw - sway * 0.6);
    }

    const trees = active.deadTrees;
    const treeN = trees ? min(trees.n, 12) : 0;
    for (let i = 0; i < treeN; i++) {
      const a = trees[i];
      const scale = a.scale || 1;
      const yaw = a.ry || 0, c = cos(yaw), s = sin(yaw);
      const sway = sin(st.tSec * 1.15 + i * 1.3) * 0.26 * motion;
      const lag = sin(st.tSec * 1.15 + i * 1.3 - 0.55) * 0.34 * motion;
      const y = a.y || 0;
      deadTreeMotion = max(deadTreeMotion, abs(sway) + abs(lag));
      putLocal(put, willowPool, a.x, a.z, y, c, s, 0, 0.75 * scale, 0,
        0.20 * scale, 1.50 * scale, 0.20 * scale, TREE_WET, yaw, sway * 0.25, lag * 0.25);
      putLocal(put, willowPool, a.x, a.z, y, c, s, -0.30 * scale, 1.18 * scale, 0,
        0.70 * scale, 0.13 * scale, 0.13 * scale, TREE_TIMBER, yaw + sway, sway, lag);
      putLocal(put, willowPool, a.x, a.z, y, c, s, 0.28 * scale, 1.42 * scale, 0,
        0.62 * scale, 0.12 * scale, 0.12 * scale, TREE_TIMBER, yaw - sway, -sway, -lag);
      putLocal(put, willowPool, a.x, a.z, y, c, s, 0, 0.10, 0,
        0.70 * scale, 0.16, 0.60 * scale, TREE_WET, yaw);
    }
  }

  function update(active, st, dt) {
    priestCount = 0;
    ravenCount = 0;
    priestSpeed = 0;
    skeletonMotion = 0;
    deadTreeMotion = 0;
    bloodAccents = 0;
    speedSum = 0;
    speedCount = 0;
    if (!active || !resolveFocus()) return;
    if (st.sandbox && !hasLifeAnchors(active)) return;
    if (!initialized || active !== lastActive || (active.gen | 0) !== lastGen) {
      syncObstacles(active);
      lastActive = active;
      lastGen = active.gen | 0;
      if (!initialized) initialize();
    }
    const dfx = focusX - previousFocusX, dfz = focusZ - previousFocusZ;
    const travel = sqrt(dfx * dfx + dfz * dfz);
    if (travel > 0.05) {
      travelX = dfx / travel;
      travelZ = dfz / travel;
      previousFocusX = focusX;
      previousFocusZ = focusZ;
    }
    for (let i = 0; i < priests.length; i++) {
      const p = priests[i];
      if (!p.active) {
        if (initialized) pickSpot(p, 3, SPAWN_R, false);
        continue;
      }
      if (abs(p.x - focusX) > RECYCLE_R || abs(p.z - focusZ) > RECYCLE_R) {
        recycle(p);
        continue;
      }
      stepPriest(p, dt, st);
      drawPriest(p, st);
    }
    priestSpeed = speedCount > 0 ? speedSum / speedCount : 0;
    drawEerie(active, st);
    drawRavens(active, st);
  }

  function reset() {
    initialized = false;
    lastActive = null;
    lastGen = -1;
    focusReady = false;
    obstacleCount = 0;
    pauseAnchors.length = 0;
    anchorTargets = 0;
    priestCount = 0;
    ravenCount = 0;
    priestSpeed = 0;
    skeletonMotion = 0;
    deadTreeMotion = 0;
    bloodAccents = 0;
    for (let i = 0; i < priests.length; i++) priests[i].active = false;
  }

  return {
    update,
    reset,
    debug: () => ({
      priests: priestCount,
      ravens: ravenCount,
      priestSpeed,
      skeletonMotion,
      deadTreeMotion,
      bloodAccents,
      anchorTargets,
      originFallbacks: 0,
      focusX: focusReady ? focusX : null,
      focusZ: focusReady ? focusZ : null,
    }),
  };
}
