// Weather particle physics: landing splashes + ground residue/accumulation.
// Pooled and capped — splash droplets, transient ember glow spots, and one
// residue decal per ground cell (thin voxel layers on ground/rock top faces)
// that decay over ~30-60s so the city recovers. Driven by WEATHER_REGISTRY
// fields: residue ("wet"|"snow"|"lava"|"ash"|"petals"|"scorch"|"ember"),
// splash (boolean), meteor/ember settle hooks. No per-frame allocations in
// the hot path: all state lives in preallocated typed arrays / object pools.
import { COLS, ROWS, THEME_PALETTES } from "../data.js";

const GROUND_N = COLS * ROWS;
const SPLASH_MAX = 72;    // pooled droplets
const EMBER_MAX = 28;     // pooled transient glow spots
const RES_CAP = GROUND_N; // matte decals: at most one per cell

// Residue kind ids (0 = empty).
const T_WET = 1, T_SNOW = 2, T_LAVA = 3, T_ASH = 4, T_PETALS = 5, T_SCORCH = 6;
const TYPE_BY_NAME = { wet: T_WET, snow: T_SNOW, lava: T_LAVA, ash: T_ASH, petals: T_PETALS, scorch: T_SCORCH };
const TYPE_NAME = ["", "wet", "snow", "lava", "ash", "petals", "scorch"];
// Decay lifetimes in seconds (~30-60s window; snow lingers, scorch longest).
const LIFE = [0, 34, 52, 44, 40, 36, 58];

export function createWeatherFx(THREE, ctx) {
  const { box, dummy, scene, game, tmpColor, cx, cz } = ctx;

  // ---- Materials + instanced pools ------------------------------------
  const matMatte = new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0.04 });
  const matte = new THREE.InstancedMesh(box, matMatte, RES_CAP);
  matte.frustumCulled = false;
  matte.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  matte.count = 0;
  scene.add(matte);

  const matGlow = new THREE.MeshBasicMaterial({ toneMapped: false });
  const glow = new THREE.InstancedMesh(box, matGlow, RES_CAP + EMBER_MAX);
  glow.frustumCulled = false;
  glow.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  glow.count = 0;
  scene.add(glow);

  const matSplash = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85, toneMapped: false });
  const splash = new THREE.InstancedMesh(box, matSplash, SPLASH_MAX);
  splash.frustumCulled = false;
  splash.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  splash.count = 0;
  scene.add(splash);

  // ---- Residue field (one decal slot per ground cell) ------------------
  const resKind = new Uint8Array(GROUND_N);
  const resAmt = new Float32Array(GROUND_N);   // 0..1 intensity/accumulation
  const resY = new Float32Array(GROUND_N);     // surface height (ground=0, rock top)
  let activeRes = 0;

  // ---- Ember spots (transient ignition glow) ---------------------------
  const emberState = Array.from({ length: EMBER_MAX }, () => ({ alive: false, x: 0, y: 0, z: 0, life: 0, maxLife: 1, phase: 0, ci: 0 }));
  let emberCursor = 0;

  // ---- Splash droplets --------------------------------------------------
  const splashState = Array.from({ length: SPLASH_MAX }, () => ({ alive: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 1, size: 0.06, ci: 0 }));
  let splashCursor = 0;
  let splashBudget = 0;   // bursts allowed per frame (rate limiter)

  // Live particle palette, rebuilt only when the weather entry changes.
  let lastW = null;
  let fxColors = [new THREE.Color("#bcd7ff")];
  function rebuildColors(w) {
    lastW = w;
    const base = w.rainColor || "#bcd7ff";
    fxColors = [new THREE.Color(base), new THREE.Color(w.meteor ? "#ff7a2f" : base)];
  }

  // Precomputed residue colors (no string parsing in the hot path).
  const gridCol = new THREE.Color("#161e38");
  let lastGrid = "";
  const cSnowHi = new THREE.Color("#f8fafc"), cSnowLo = new THREE.Color("#c7d7ee");
  const cAsh = new THREE.Color("#9ca3af");
  const cPetal = new THREE.Color("#f9a8d4"), cPetalHi = new THREE.Color("#fdf2f8");
  const cScorch = new THREE.Color("#191310");
  const cLavaCold = new THREE.Color("#3b0d02"), cLavaHot = new THREE.Color("#ff8a3c");
  const cEmber = new THREE.Color("#fbbf24"), cEmberHot = new THREE.Color("#ff7a2f");

  const stats = { landings: 0, splashes: 0, deposits: 0, ignitions: 0 };

  function rockTop(rk) {
    const j = ((rk.x * 31 + rk.y * 17) % 7) / 7;
    return 0.55 + (1.05 + j * 0.15) / 2;   // matches the renderer's rock draw
  }

  function spawnSplash(x, y, z, power, ci) {
    const s = splashState[splashCursor];
    splashCursor = (splashCursor + 1) % SPLASH_MAX;
    const ang = Math.random() * Math.PI * 2;
    const lat = (0.4 + Math.random() * 0.8) * power;
    s.alive = true;
    s.x = x; s.y = y; s.z = z;
    s.vx = Math.cos(ang) * lat;
    s.vz = Math.sin(ang) * lat;
    s.vy = (1.1 + Math.random() * 1.3) * power;
    s.maxLife = s.life = 0.26 + Math.random() * 0.22;
    s.size = 0.05 + Math.random() * 0.045;
    s.ci = ci;
  }

  function spawnEmber(x, y, z, life, ci) {
    const e = emberState[emberCursor];
    emberCursor = (emberCursor + 1) % EMBER_MAX;
    e.alive = true;
    e.x = x; e.y = y; e.z = z;
    e.maxLife = e.life = life;
    e.phase = Math.random() * Math.PI * 2;
    e.ci = ci;
    stats.ignitions++;
  }

  // ---- Public hooks (called from the renderer's rain updater) -----------

  // A falling particle hit a surface at world (wx, wz).
  function onLand(wx, wz, w) {
    stats.landings++;
    if (w !== lastW) rebuildColors(w);
    const gx = Math.round(wx + cx), gz = Math.round(wz + cz);
    const onBoard = gx >= 0 && gx < COLS && gz >= 0 && gz < ROWS;
    let surfY = -0.5;               // off-board: the horizon plane
    if (onBoard) {
      surfY = 0;
      const rocks = game.rocks;
      for (let r = 0; r < rocks.length; r++) {
        if (rocks[r].x === gx && rocks[r].y === gz) { surfY = rockTop(rocks[r]); break; }
      }
    }
    // Residue deposit (ground/rock top faces only).
    if (onBoard && w.residue) {
      const t = TYPE_BY_NAME[w.residue];
      if (t) {
        const i = gz * COLS + gx;
        if (resKind[i] !== t) { resKind[i] = t; resAmt[i] = Math.min(1, resAmt[i] + 0.34); }
        else resAmt[i] = Math.min(1, resAmt[i] + 0.13);
        resY[i] = surfY;
        activeRes = 1;
        stats.deposits++;
      }
    }
    // Landing splash (rate-limited bursts; meteors hit harder).
    if (w.splash && splashBudget > 0 && Math.random() < 0.5) {
      splashBudget--;
      const n = w.meteor ? 5 : 3;
      const power = w.meteor ? 1.5 : (w.snow ? 0.7 : 1);
      for (let k = 0; k < n; k++) spawnSplash(wx, surfY + 0.05, wz, power, w.meteor && k === 0 ? 1 : 0);
      stats.splashes++;
    }
    // Meteor impacts also leave a brief ember glow on the scorch.
    if (w.meteor && Math.random() < 0.7) spawnEmber(wx, surfY + 0.08, wz, 1.6 + Math.random() * 1.2, 1);
  }

  // A rising particle touched back down at the floor (ember fall / fireflies):
  // brief ignition glow spots that fade — no spreading fire sim. Positions are
  // clamped onto the board so the glow always lands on a surface.
  function onSettle(wx, wz, w) {
    if (w.residue !== "ember") return;
    if (w !== lastW) rebuildColors(w);
    const gx = Math.min(COLS - 1, Math.max(0, Math.round(wx + cx)));
    const gz = Math.min(ROWS - 1, Math.max(0, Math.round(wz + cz)));
    if (Math.random() < 0.55) spawnEmber(gx - cx, 0.08, gz - cz, 1.3 + Math.random() * 1.4, 0);
  }

  // ---- Per-frame update --------------------------------------------------
  function update(dt, ts) {
    splashBudget = 4;

    // Residue decay.
    if (activeRes) {
      let any = 0;
      for (let i = 0; i < GROUND_N; i++) {
        const k = resKind[i];
        if (!k) continue;
        any = 1;
        resAmt[i] -= dt / LIFE[k];
        if (resAmt[i] <= 0) { resKind[i] = 0; resAmt[i] = 0; }
      }
      activeRes = any;
    }

    // Compaction: write live residue decals into the matte/glow meshes.
    let mi = 0, gi = 0;
    const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
    if (pal.grid !== lastGrid) { lastGrid = pal.grid; gridCol.set(pal.grid); }
    const rocks = game.rocks;
    for (let i = 0; i < GROUND_N; i++) {
      const k = resKind[i];
      if (!k || resAmt[i] <= 0.015) continue;
      const a = resAmt[i];
      const gx = i % COLS, gz = (i / COLS) | 0;
      let sy = resY[i];
      if (sy > 0.4) {
        // Residue perched on a rock: drop it if the rock is gone.
        let here = false;
        for (let r = 0; r < rocks.length; r++) if (rocks[r].x === gx && rocks[r].y === gz) { here = true; break; }
        if (!here) { resKind[i] = 0; resAmt[i] = 0; continue; }
      }
      const wx = gx - cx, wz = gz - cz;
      const hsh = ((gx * 73856093) ^ (gz * 19349663)) >>> 0;
      dummy.rotation.set(0, 0, 0);
      if (k === T_LAVA) {
        // Cooling puddle: bright orange when fresh, dark as amt decays.
        const fl = 0.82 + 0.18 * Math.sin(ts * 0.02 + (hsh % 97));
        tmpColor.copy(cLavaCold).lerp(cLavaHot, Math.min(1, a * 1.15)).multiplyScalar(fl);
        dummy.position.set(wx, sy + 0.028 + a * 0.03, wz);
        dummy.scale.set(0.9, 0.05 + a * 0.06, 0.9);
        dummy.updateMatrix();
        glow.setMatrixAt(gi, dummy.matrix);
        glow.setColorAt(gi, tmpColor);
        gi++;
      } else {
        let sx, sz;
        if (k === T_WET) {
          tmpColor.copy(gridCol).multiplyScalar(0.32 + 0.1 * (1 - a));
          sx = sz = 0.94; sy += 0.02; dummy.scale.set(sx, 0.04, sz);
        } else if (k === T_SNOW) {
          // Accumulation builds up: taller + whiter as amt grows.
          tmpColor.copy(cSnowLo).lerp(cSnowHi, a);
          sx = sz = 0.95; dummy.scale.set(sx, 0.035 + a * 0.16, sz);
          dummy.position.set(wx, sy + dummy.scale.y / 2, wz);
          dummy.updateMatrix();
          matte.setMatrixAt(mi, dummy.matrix);
          matte.setColorAt(mi, tmpColor);
          mi++;
          continue;
        } else if (k === T_ASH) {
          tmpColor.copy(cAsh).multiplyScalar(0.5 + 0.5 * a);
          sx = sz = 0.92; dummy.scale.set(sx, 0.035, sz);
        } else if (k === T_PETALS) {
          tmpColor.copy(cPetal).lerp(cPetalHi, ((hsh >> 3) % 100) / 140);
          sx = sz = 0.4 + 0.34 * (((hsh >> 5) % 100) / 100);
          dummy.scale.set(sx, 0.03, sz);
        } else { // scorch
          tmpColor.copy(cScorch).multiplyScalar(0.8 + 0.2 * a);
          sx = sz = 0.88; dummy.scale.set(sx, 0.035, sz);
        }
        dummy.position.set(wx, sy + dummy.scale.y / 2 + 0.005, wz);
        dummy.updateMatrix();
        matte.setMatrixAt(mi, dummy.matrix);
        matte.setColorAt(mi, tmpColor);
        mi++;
      }
    }
    // Ember spots: flicker + fade.
    for (let e = 0; e < EMBER_MAX; e++) {
      const s = emberState[e];
      if (!s.alive) continue;
      s.life -= dt;
      if (s.life <= 0) { s.alive = false; continue; }
      const k = s.life / s.maxLife;
      const fl = 0.6 + 0.4 * Math.sin(ts * 0.03 + s.phase);
      tmpColor.copy(s.ci === 1 ? cEmberHot : cEmber).multiplyScalar(fl * (0.4 + 0.6 * k));
      const sc = 0.05 + 0.07 * k;
      dummy.position.set(s.x, s.y, s.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(sc, sc * 0.6, sc);
      dummy.updateMatrix();
      glow.setMatrixAt(gi, dummy.matrix);
      glow.setColorAt(gi, tmpColor);
      gi++;
    }

    // Splash droplets: gravity + shrink.
    let si = 0;
    for (let s = 0; s < SPLASH_MAX; s++) {
      const p = splashState[s];
      if (!p.alive) continue;
      p.life -= dt;
      if (p.life <= 0 || p.y < -0.6) { p.alive = false; continue; }
      p.vy -= 13 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      const k = p.life / p.maxLife;
      const sc = p.size * (0.35 + 0.65 * k);
      tmpColor.copy(fxColors[p.ci] || fxColors[0]);
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(sc, sc, sc);
      dummy.updateMatrix();
      splash.setMatrixAt(si, dummy.matrix);
      splash.setColorAt(si, tmpColor);
      si++;
    }

    matte.count = mi;
    glow.count = gi;
    splash.count = si;
    if (mi) { matte.instanceMatrix.needsUpdate = true; if (matte.instanceColor) matte.instanceColor.needsUpdate = true; }
    if (gi) { glow.instanceMatrix.needsUpdate = true; if (glow.instanceColor) glow.instanceColor.needsUpdate = true; }
    if (si) { splash.instanceMatrix.needsUpdate = true; if (splash.instanceColor) splash.instanceColor.needsUpdate = true; }
  }

  // ---- Debug snapshot (probe-only; allocation is fine outside hot path) --
  function debug() {
    const byType = { wet: 0, snow: 0, lava: 0, ash: 0, petals: 0, scorch: 0 };
    let residue = 0, emberAlive = 0, splashAlive = 0;
    for (let i = 0; i < GROUND_N; i++) {
      const k = resKind[i];
      if (!k || resAmt[i] <= 0.015) continue;
      residue++;
      byType[TYPE_NAME[k]]++;
    }
    for (const e of emberState) if (e.alive) emberAlive++;
    for (const p of splashState) if (p.alive) splashAlive++;
    return {
      residue, byType, emberAlive, splashAlive,
      landings: stats.landings, splashes: stats.splashes,
      deposits: stats.deposits, ignitions: stats.ignitions,
    };
  }

  return { update, onLand, onSettle, debug, mats: [matMatte, matGlow, matSplash] };
}