// Weather particle physics: landing ground-glow flashes + ground residue.
// Landings light up the surface like the worm's platform-hit floor ripple:
// a quick additive glow patch at the impact point that expands and fades —
// no flying droplets. Pooled and capped: one residue decal per ground cell
// (thin voxel layers on ground/rock top faces) decaying over ~30-60s so the
// city recovers. Driven by WEATHER_REGISTRY fields: residue
// ("wet"|"snow"|"lava"|"ash"|"petals"|"scorch"|"ember"), splash (boolean),
// meteor/ember settle hooks. No per-frame allocations in the hot path: all
// state lives in preallocated typed arrays / object pools.
import { COLS, ROWS, THEME_PALETTES, WEATHER_REGISTRY } from "../data.js";
import { cellAt, SAND_HALF, SAFE_RADIUS } from "../sandbox.js";
import { overlayOf, OV } from "../chronicle.js";

const GROUND_N = COLS * ROWS;
const FLASH_MAX = 36;    // pooled ground glow flashes
const EMBER_MAX = 28;    // pooled transient glow spots
const BOLT_SLOTS = 2;    // concurrent arena lightning bolts
const BOLT_SEG_MAX = 24; // segment instances per bolt slot (column + branches)
const RES_CAP = GROUND_N; // matte decals: at most one per cell

// Residue kind ids (0 = empty).
const T_WET = 1, T_SNOW = 2, T_LAVA = 3, T_ASH = 4, T_PETALS = 5, T_SCORCH = 6;
const TYPE_BY_NAME = { wet: T_WET, snow: T_SNOW, lava: T_LAVA, ash: T_ASH, petals: T_PETALS, scorch: T_SCORCH };
const TYPE_NAME = ["", "wet", "snow", "lava", "ash", "petals", "scorch"];
// Decay lifetimes in seconds (~30-60s window; snow lingers, scorch longest).
const LIFE = [0, 34, 52, 44, 40, 36, 58];
// Ground-flash tint per residue kind — same "surface lights up and fades"
// read as the worm's platform-hit ripple, tinted per weather (rain = cool
// blue-white, snow = soft white, lava = orange, …). Index 0 = fallback.
const FLASH_HEX = ["#bcd7ff", "#bcd7ff", "#dfe9ff", "#ff8a3c", "#9aa3b2", "#f9a8d4", "#ff7a2f"];

// Per-residue-kind brightness gain from carry (index = kind id). Wet sheen
// patches are dark by nature and need the most lift; lava puddles are
// self-luminous (glow mesh) and scorch marks stay as-is.
const CARRY_GAIN = [0, 0.55, 0.30, 0, 0.3, 0.3, 0];

export function createWeatherFx(THREE, ctx) {
  const { box, dummy, scene, game, tmpColor, cx, cz, cam, trail } = ctx;

  // Precomputed per-cell CARRY coefficient: the arena's neon district (CYBER
  // torii + magenta signage) sits to the NORTH, so the wet treatment historically
  // read strongest there and faded on the far side (Dusk: "emphasize the
  // non-magenta parts"). Cells get a 0..1 lift based on world z — 0 at/behind
  // board center, smoothstep-ramped to 1 at the south edge — so residue on the
  // side away from the gate stays readable. Theme-agnostic by construction.
  const carry = new Float32Array(GROUND_N);
  for (let gz = 0; gz < ROWS; gz++) {
    const t = Math.max(0, Math.min(1, ((gz - cz) + 1) / 8));
    const s = t * t * (3 - 2 * t);   // smoothstep taper
    for (let gx = 0; gx < COLS; gx++) carry[gz * COLS + gx] = s;
  }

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

  // Landing flashes: flat additive quads hugging the surface — the ground
  // itself lights up (same read as the eat/death floor ripple), expanding
  // and fading instead of throwing particles into the air.
  const matFlash = new THREE.MeshBasicMaterial({
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  const flash = new THREE.InstancedMesh(box, matFlash, FLASH_MAX);
  flash.frustumCulled = false;
  flash.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  flash.count = 0;
  scene.add(flash);

  // Arena lightning: jagged emissive voxel columns from the sky deck down to
  // a ground impact point, with short branches. Fired in sync with the
  // renderer's global flash spike so the whole scene lights up as the bolt
  // strikes. Additive, fog-immune (reads through storm murk), theme-aware
  // tint resolved at strike time (weather rainColor, else theme head accent).
  const boltMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, fog: false, transparent: true, opacity: 0.95,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  });
  const boltMesh = new THREE.InstancedMesh(box, boltMat, BOLT_SLOTS * BOLT_SEG_MAX);
  boltMesh.frustumCulled = false;
  boltMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  boltMesh.count = 0;
  boltMesh.renderOrder = 6;
  scene.add(boltMesh);

  // ---- Residue field (one decal slot per ground cell) ------------------
  const resKind = new Uint8Array(GROUND_N);
  const resAmt = new Float32Array(GROUND_N);   // 0..1 intensity/accumulation
  const resY = new Float32Array(GROUND_N);     // surface height (ground=0, rock top)
  let activeRes = 0;

  // ---- Ember spots (transient ignition glow) ---------------------------
  const emberState = Array.from({ length: EMBER_MAX }, () => ({ alive: false, x: 0, y: 0, z: 0, life: 0, maxLife: 1, phase: 0, ci: 0 }));
  let emberCursor = 0;

  // ---- Ground glow flashes ----------------------------------------------
  const flashState = Array.from({ length: FLASH_MAX }, () => ({ alive: false, x: 0, y: 0, z: 0, life: 0, maxLife: 1, size: 1 }));
  let flashCursor = 0;
  let flashBudget = 0;   // flashes allowed per frame (rate limiter)

  // ---- Arena lightning bolts (pooled; no per-frame allocations) ----------
  const cWhite = new THREE.Color("#ffffff");
  const boltCol = new THREE.Color("#22d3ee");
  const boltSlots = Array.from({ length: BOLT_SLOTS }, () => ({
    active: false, t: 0, life: 0.3, n: 0,
    segs: Array.from({ length: BOLT_SEG_MAX }, () => ({ mx: 0, my: 0, mz: 0, len: 1, bright: 1 })),
  }));

  // Active flash tint + power, rebuilt only when the weather entry changes.
  let lastW = null;
  const flashCol = new THREE.Color("#bcd7ff");
  let flashPower = 1;
  function rebuildColors(w) {
    lastW = w;
    const t = TYPE_BY_NAME[w.residue] || 0;
    flashCol.set(FLASH_HEX[t] || (w.meteor ? "#ff7a2f" : w.rainColor || "#bcd7ff"));
    flashPower = w.meteor ? 1.5 : (w.snow ? 0.9 : 1);
  }

  // Precomputed residue colors (no string parsing in the hot path).
  const gridCol = new THREE.Color("#161e38");
  let lastGrid = "";
  // Snow residue reads bright white (Dusk: snow should reflect its whiteness
  // in the lighting) — near-white hi + cool-white lo instead of grey-blue.
  const cSnowHi = new THREE.Color("#ffffff"), cSnowLo = new THREE.Color("#dce9f9");
  const cAsh = new THREE.Color("#9ca3af");
  const cPetal = new THREE.Color("#f9a8d4"), cPetalHi = new THREE.Color("#fdf2f8");
  const cScorch = new THREE.Color("#191310");
  const cLavaCold = new THREE.Color("#3b0d02"), cLavaHot = new THREE.Color("#ff8a3c");
  const cEmber = new THREE.Color("#fbbf24"), cEmberHot = new THREE.Color("#ff7a2f");

  const stats = { landings: 0, flashes: 0, deposits: 0, ignitions: 0, bolts: 0 };

  function rockTop(rk) {
    const j = ((rk.x * 31 + rk.y * 17) % 7) / 7;
    return 0.55 + (1.05 + j * 0.15) / 2;   // matches the renderer's rock draw
  }

  // Sandbox terrain surface at cell (gx, gz): solid block top or the streamed
  // floor. Matches the renderer's block draw (h = 0.9 + v*0.45, top = h-0.02)
  // and the World Scribe structures (worm#66): obelisks/ruins report their
  // own heights so weather lands on the surface actually drawn.
  function sandboxSurface(gx, gz) {
    const c = cellAt(game.seed, gx, gz, game.chron);
    if (!c.solid) return 0;
    const ov = game.chron ? overlayOf(game.chron, gx, gz, SAFE_RADIUS) : null;
    if (ov && ov.code === OV.OBELISK) return 2.1 + ov.h * 1.7 - 0.02;
    if (ov && ov.code === OV.RUIN) return 0.45 + ov.h * 0.8 - 0.02;
    return 0.88 + c.variant * 0.45;
  }

  // True when cell (gx, gz) lies inside the streamed terrain window around
  // the CAMERA focus — outside it there is no rendered surface to light up.
  // (Issue #57: the window streams around the camera, not the head; in
  // follow mode the focus trails the head, so play is unchanged.)
  function inSandWindow(gx, gz) {
    const fx = Math.round(cam.target.x + cx), fz = Math.round(cam.target.z + cz);
    return Math.abs(gx - fx) <= SAND_HALF && Math.abs(gz - fz) <= SAND_HALF;
  }

  function spawnFlash(x, y, z, power) {
    const f = flashState[flashCursor];
    flashCursor = (flashCursor + 1) % FLASH_MAX;
    f.alive = true;
    f.x = x; f.y = y; f.z = z;
    f.maxLife = f.life = 0.3 + Math.random() * 0.18;
    f.size = (0.55 + Math.random() * 0.25) * flashPower * (power || 1);
    stats.flashes++;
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
    if (game.sandbox) {
      // Sandbox: the surface is the streamed terrain, not the arena board.
      // Issue #62: residue deposits ride the world-coordinate trail field
      // (torus ring buffer, sandbox.js) so wet/snow/lava/ash/petals/scorch
      // tint the sandGround tiles exactly like the arena's residue decals —
      // the material sheen (RESIDUE_SHEEN on matSand) still carries the wet
      // read on top. Deposits are window-independent: the ring buffer is
      // bounded by design, and panning back reveals residue still decaying.
      if (w.residue && trail) trail.depositResidue(gx, gz, w.residue);
      // Outside the window there is no rendered ground: skip the glows.
      if (!inSandWindow(gx, gz)) return;
      const surfY = sandboxSurface(gx, gz);
      if (w.splash && !w.flash && flashBudget > 0 && Math.random() < 0.55) {
        flashBudget--;
        spawnFlash(wx, surfY + 0.05, wz);
      }
      if (w.meteor && Math.random() < 0.7) spawnEmber(wx, surfY + 0.08, wz, 1.6 + Math.random() * 1.2, 1);
      return;
    }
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
    // Ground light-up at the impact point (rate-limited; meteors hit harder).
    // Storm/hurricane skip the per-drop flash: there the voxel bolt (and its
    // impact glow) owns the light show — random white drops read as failed
    // lightning (Dusk review of PR #44).
    if (w.splash && !w.flash && flashBudget > 0 && Math.random() < 0.55) {
      flashBudget--;
      spawnFlash(wx, surfY + 0.05, wz);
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
    if (game.sandbox) {
      // No board clamping in sandbox — settle where the ember actually is,
      // on the terrain surface, and only inside the rendered window.
      const gx = Math.round(wx + cx), gz = Math.round(wz + cz);
      if (!inSandWindow(gx, gz)) return;
      if (Math.random() < 0.55) spawnEmber(wx, sandboxSurface(gx, gz) + 0.08, wz, 1.3 + Math.random() * 1.4, 0);
      return;
    }
    const gx = Math.min(COLS - 1, Math.max(0, Math.round(wx + cx)));
    const gz = Math.min(ROWS - 1, Math.max(0, Math.round(wz + cz)));
    if (Math.random() < 0.55) spawnEmber(gx - cx, 0.08, gz - cz, 1.3 + Math.random() * 1.4, 0);
  }

  // Lightning strike (called by the renderer exactly when it fires the global
  // flash spike, so bolt + scene-wide light-up are synced). The impact point
  // is a random board cell in the arena — or a point near the head in
  // sandbox — the bolt hits the world, not the worm — and fires a strong
  // ground glow flash AT the impact, tying the landing light to the bolt.
  function fireBolt() {
    const w = WEATHER_REGISTRY[game.env.weather] || WEATHER_REGISTRY.CLEAR;
    if (!w.flash) return;
    let b = null;
    for (const s of boltSlots) if (!s.active) { b = s; break; }
    if (!b) return;
    // Color resolution mirrors the sky rig: the weather's rainColor when it
    // has one (hurricane steel), else the theme's head accent (cyan on
    // CYBER, orange on VOLCANO, green on MATRIX...), lifted toward white.
    const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
    boltCol.set(w.rainColor || pal.head || "#22d3ee").lerp(cWhite, 0.45);
    let ix, iz, surfY = 0;
    if (game.sandbox) {
      // Sandbox: strike near the head, not at the old arena board — the
      // storm belongs to the world the worm is exploring.
      const head = game.worm && game.worm[0];
      if (!head) return;
      const gx = head.x + (((Math.random() * 41) | 0) - 20);
      const gz = head.y + (((Math.random() * 41) | 0) - 20);
      ix = gx - cx; iz = gz - cz;
      surfY = sandboxSurface(gx, gz);
    } else {
      const gx = (Math.random() * COLS) | 0, gz = (Math.random() * ROWS) | 0;
      ix = gx - cx; iz = gz - cz;
      const rocks = game.rocks;
      for (let r = 0; r < rocks.length; r++) {
        if (rocks[r].x === gx && rocks[r].y === gz) { surfY = rockTop(rocks[r]); break; }
      }
    }
    const topY = 12.5 + Math.random() * 1.5;
    const nMain = 9 + ((Math.random() * 3) | 0);
    b.n = 0;
    let px = ix + (Math.random() - 0.5) * 2.5, pz = iz + (Math.random() - 0.5) * 2.5;
    const jitter = 0.9;
    for (let s = 0; s < nMain && b.n < BOLT_SEG_MAX; s++) {
      const y0 = topY + (surfY - topY) * (s / nMain);
      const y1 = topY + (surfY - topY) * ((s + 1) / nMain);
      const nx = s === nMain - 1 ? ix : px + (Math.random() - 0.5) * 2 * jitter;
      const nz = s === nMain - 1 ? iz : pz + (Math.random() - 0.5) * 2 * jitter;
      const seg = b.segs[b.n++];
      seg.mx = (px + nx) / 2; seg.my = (y0 + y1) / 2; seg.mz = (pz + nz) / 2;
      seg.len = Math.hypot(nx - px, y1 - y0, nz - pz) + 0.05;
      seg.bright = 0.6 + Math.random() * 0.4;
      px = nx; pz = nz;
    }
    // 1-2 short branches kicking out from mid-column.
    const nBr = 1 + ((Math.random() * 2) | 0);
    for (let br = 0; br < nBr; br++) {
      const src = b.segs[1 + ((Math.random() * Math.max(1, nMain - 2)) | 0)];
      let bx = src.mx, by = src.my, bz = src.mz;
      const dirX = Math.random() < 0.5 ? -1 : 1, dirZ = (Math.random() - 0.5) * 2;
      const nSeg = 3 + ((Math.random() * 2) | 0);
      for (let s = 0; s < nSeg && b.n < BOLT_SEG_MAX; s++) {
        const nx = bx + dirX * (0.5 + Math.random() * 0.7);
        const nz = bz + dirZ * (0.4 + Math.random() * 0.6);
        const ny = by - (0.6 + Math.random() * 0.9);
        const seg = b.segs[b.n++];
        seg.mx = (bx + nx) / 2; seg.my = (by + ny) / 2; seg.mz = (bz + nz) / 2;
        seg.len = Math.hypot(nx - bx, ny - by, nz - bz) + 0.04;
        seg.bright = 0.4 + Math.random() * 0.35;
        bx = nx; by = ny; bz = nz;
      }
    }
    b.active = true;
    b.t = 0;
    b.life = 0.24 + Math.random() * 0.1;   // ~0.15-0.3s: brief, quick fade
    stats.bolts++;
    // Ground light-up at the impact point — the bolt's own landing glow.
    spawnFlash(ix, surfY + 0.05, iz, 2.4);
  }

  // ---- Per-frame update --------------------------------------------------
  function update(dt, ts) {
    flashBudget = 5;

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
      // Carry lift: residue on the far (non-neon) side of the arena gets a
      // brightness boost so the wet treatment carries there too (Dusk review).
      const lift = 1 + CARRY_GAIN[k] * carry[i];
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
          tmpColor.copy(gridCol).multiplyScalar((0.32 + 0.1 * (1 - a)) * lift);
          sx = sz = 0.94; sy += 0.02; dummy.scale.set(sx, 0.04, sz);
        } else if (k === T_SNOW) {
          // Accumulation builds up: taller + whiter as amt grows.
          tmpColor.copy(cSnowLo).lerp(cSnowHi, a).multiplyScalar(lift);
          sx = sz = 0.95; dummy.scale.set(sx, 0.035 + a * 0.16, sz);
          dummy.position.set(wx, sy + dummy.scale.y / 2, wz);
          dummy.updateMatrix();
          matte.setMatrixAt(mi, dummy.matrix);
          matte.setColorAt(mi, tmpColor);
          mi++;
          continue;
        } else if (k === T_ASH) {
          tmpColor.copy(cAsh).multiplyScalar((0.5 + 0.5 * a) * lift);
          sx = sz = 0.92; dummy.scale.set(sx, 0.035, sz);
        } else if (k === T_PETALS) {
          tmpColor.copy(cPetal).lerp(cPetalHi, ((hsh >> 3) % 100) / 140).multiplyScalar(lift);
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

    // Ground glow flashes: expand + fade flat on the surface (additive quads,
    // brightness decays quadratically — a quick light-up, then gone, matching
    // the floor ripple's energy decay).
    let fi = 0;
    for (let f = 0; f < FLASH_MAX; f++) {
      const p = flashState[f];
      if (!p.alive) continue;
      p.life -= dt;
      if (p.life <= 0) { p.alive = false; continue; }
      const k = p.life / p.maxLife;          // 1 at impact → 0 at fade-out
      const sc = p.size * (1.75 - k * 1.15); // patch grows as it dims
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(sc, 0.02, sc);
      dummy.updateMatrix();
      flash.setMatrixAt(fi, dummy.matrix);
      tmpColor.copy(flashCol).multiplyScalar(k * k * 0.9);
      flash.setColorAt(fi, tmpColor);
      fi++;
    }

    // Arena bolts: double-blink envelope then quick fade (synced with the
    // renderer's global flash spike, which fires them).
    let bi = 0;
    for (const b of boltSlots) {
      if (!b.active) continue;
      b.t += dt;
      if (b.t > b.life) { b.active = false; continue; }
      const t = b.t;
      const blink = t < 0.05 ? 1 : t < 0.1 ? 0.15 : t < 0.17 ? 0.9 : 1;
      const fade = t < b.life * 0.55 ? 1 : Math.max(0, 1 - (t - b.life * 0.55) / (b.life * 0.45));
      const env = blink * fade;
      for (let s = 0; s < b.n; s++) {
        const sg = b.segs[s];
        dummy.position.set(sg.mx, sg.my, sg.mz);
        dummy.rotation.set(0, 0, 0);
        const th = 0.11 * (0.5 + env * 0.5);
        dummy.scale.set(th, sg.len * 1.12, th);
        dummy.updateMatrix();
        boltMesh.setMatrixAt(bi, dummy.matrix);
        tmpColor.copy(boltCol).multiplyScalar(env * sg.bright);
        boltMesh.setColorAt(bi, tmpColor);
        bi++;
      }
    }
    boltMesh.count = bi;

    matte.count = mi;
    glow.count = gi;
    flash.count = fi;
    if (mi) { matte.instanceMatrix.needsUpdate = true; if (matte.instanceColor) matte.instanceColor.needsUpdate = true; }
    if (gi) { glow.instanceMatrix.needsUpdate = true; if (glow.instanceColor) glow.instanceColor.needsUpdate = true; }
    if (fi) { flash.instanceMatrix.needsUpdate = true; if (flash.instanceColor) flash.instanceColor.needsUpdate = true; }
    if (bi) { boltMesh.instanceMatrix.needsUpdate = true; if (boltMesh.instanceColor) boltMesh.instanceColor.needsUpdate = true; }
  }

  // ---- Debug snapshot (probe-only; allocation is fine outside hot path) --
  function debug() {
    const byType = { wet: 0, snow: 0, lava: 0, ash: 0, petals: 0, scorch: 0 };
    let residue = 0, emberAlive = 0, flashAlive = 0, farCells = 0;
    let boltsActive = 0, boltSegs = 0;
    let carrySum = 0, carryN = 0, carryNear = 0, carryFar = 0;
    for (const b of boltSlots) if (b.active) { boltsActive++; boltSegs += b.n; }
    // Coverage audit: residue cells farther than 8 from the worm head —
    // weather must mark the whole world, not a worm-shaped patch.
    let hx = 0, hy = 0;
    if (game.worm && game.worm.length) { hx = game.worm[0].x; hy = game.worm[0].y; }
    for (let i = 0; i < GROUND_N; i++) {
      const k = resKind[i];
      if (!k || resAmt[i] <= 0.015) continue;
      residue++;
      byType[TYPE_NAME[k]]++;
      carrySum += carry[i]; carryN++;
      if (carry[i] < 0.1) carryNear++;
      else if (carry[i] > 0.5) carryFar++;
      const dx = (i % COLS) - hx, dz = ((i / COLS) | 0) - hy;
      if (dx * dx + dz * dz > 64) farCells++;
    }
    for (const e of emberState) if (e.alive) emberAlive++;
    for (const p of flashState) if (p.alive) flashAlive++;
    return {
      residue, byType, emberAlive, flashAlive, farCells,
      boltsActive, boltSegs,
      // Mean carry coefficient over live residue cells — >0 proves the
      // far-side (non-magenta) brightness lift is actually reaching marks.
      carryAvg: carryN ? +(carrySum / carryN).toFixed(3) : 0,
      // Split counts: carryNear = magenta/gate side (lift ~0), carryFar =
      // the side away from the torii (lift >= ~0.55x kind gain applied).
      carryNear, carryFar,
      landings: stats.landings, flashes: stats.flashes,
      deposits: stats.deposits, ignitions: stats.ignitions, bolts: stats.bolts,
    };
  }

  return { update, onLand, onSettle, fireBolt, debug, mats: [matMatte, matGlow, matFlash, boltMat] };
}
