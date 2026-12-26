// issue #251 — theme-native weather recovery for the Christmas village.
//
//   • SNOW / SNOWSTORM settle a soft snow blanket on the chalet roofs, the
//     stall awnings and the fir crowns; CLEAR thaws it cleanly back to rest.
//   • The chalet chimneys give off gentle curling steam, day or night — the
//     village stays a warm sanctuary while the weather works on the roofs.
//   • Leaving CHRISTMAS restores the rest transforms immediately: no blanket,
//     no puffs, zero bleed into the next theme.
//
// The pools are preallocated once; update() is allocation-free and driven by
// the elapsed clock; the rig is self-gating like every other theme rig.
// Placement reads the same anchor pools the folk rig and the signature-shot
// collector use (streamed in Sandbox, authored in the Arena), so the snow
// always lands on whatever village is actually on screen.
import { resolveThemeWeather } from "../data.js";

const SLAB_COLOR = "#f1f5f9";
const SLAB_MAX = 64;          // worst case: 12 chalets + 12 stalls + 8 firs × 2
const SLAB_TH = 0.13;         // full-depth snow slab (world units)

// Template tops (blueprints/christmas.json + the static snow caps): the
// anchors' roofY / awningY / crownY ARE these heights × the placement scale,
// so a slab resting on them lands exactly on the art's own snow line. Sizes
// are the template surface extents with a safety inset — a slab may undershoot
// a roof, never overhang it.
const TOP_CHALET = 4.58;      // chalet ridge cap top (4.4 + 0.18 static snow)
const TOP_STALL = 2.6;        // awning upper-tier cap top
const TOP_FIR = 3.1;          // fir canopy top tier
const CHALET_SLAB = { w: 2.0, d: 1.3 };   // ridge 2.5 × 1.6, inset
const STALL_SLAB = { w: 1.5, d: 2.6 };    // awning 1.9 × 3.45, inset
const STALL_AWNING_DX = -1.1; // the arena awning hangs off-centre in the template
const FIR_CAP = { w: 0.5, d: 0.5 };       // top tier 0.44 wide, snow overhang
const FIR_TIER = { w: 1.1, d: 1.1, dy: 0.72 }; // second tier 1.24 wide, 0.72 below crown
// Kit (Sandbox) facades are parametric — centred and conservative.
const KIT_STALL_SLAB = { w: 1.4, d: 2.2 };
const KIT_FIR = { capW: 0.8, tierW: 1.3, tierDy: 0.18 }; // tierDy × h

// --- weather easing --------------------------------------------------------
// Linear rates, not exponentials: a blanket that actually arrives (and a
// thaw that actually finishes) inside a watching session.
const SETTLE_RATE = 1 / 38;   // s to a full blanket in SNOW
const STORM_MUL = 1.7;        // SNOWSTORM settles faster
const THAW_RATE = 1 / 20;     // s to a clean thaw on CLEAR
const STAGGER = 0.3;          // per-slab phase spread — surfaces settle in
                              // golden-ratio order, never as one sheet

// --- chimney smoke ----------------------------------------------------------
const CHIM_MAX = 24;
const CHIM_EVERY = 1.5;       // s between puffs per chimney
const CHIM_LIFE = 5.0;        // s a puff hangs around
const CHIM_RISE = 0.5;        // units/sec — a curl, not a plume

/** Smoothstep clamped to 0..1. @param {number} x @returns {number} */
function smooth01(x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  return x * x * (3 - 2 * x);
}

/**
 * @param {any} THREE
 * @param {{box: any, scene: any, game: any, anchors?: any, arenaAnchors?: any,
 *   reducedMotion?: () => boolean}} ctx
 *   `anchors`: the streamed Sandbox pool; `arenaAnchors`: the authored Arena
 *   pool. Exactly one is read per frame, whichever mode the world is in.
 */
export function createChristmasWeather(THREE, ctx) {
  const { box, scene, game, anchors = null, arenaAnchors = null } = ctx;
  const reducedMotion = ctx.reducedMotion || (() => false);

  // ---- Snow slab pool -----------------------------------------------------
  const slabMat = new THREE.MeshStandardMaterial({
    color: SLAB_COLOR, roughness: 1.0, metalness: 0.0,
  });
  const slabMesh = new THREE.InstancedMesh(box, slabMat, SLAB_MAX);
  slabMesh.frustumCulled = false;
  slabMesh.count = 0;
  slabMesh.name = "xmas-weather-snow";
  scene.add(slabMesh);

  // Preallocated placement records — rebuilt in place every frame, never
  // re-allocated. `top` is the surface the slab rests on; the thickness grows
  // upward from it as coverage builds.
  const slabs = [];
  for (let i = 0; i < SLAB_MAX; i++) {
    slabs.push({ x: 0, z: 0, sx: 0, sy: 0, sz: 0, top: 0, delay: 0 });
  }
  let slabCount = 0;   // placements written this frame

  // ---- Chimney smoke pool --------------------------------------------------
  const smokeMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 1.0, metalness: 0.0,
    transparent: true, opacity: 0.5, depthWrite: false,
  });
  const smokeMesh = new THREE.InstancedMesh(box, smokeMat, CHIM_MAX);
  smokeMesh.frustumCulled = false;
  smokeMesh.count = 0;
  smokeMesh.name = "xmas-weather-chimney";
  scene.add(smokeMesh);

  const puffs = [];
  for (let i = 0; i < CHIM_MAX; i++) {
    puffs.push({ active: false, age: 0, x: 0, y: 0, z: 0, seed: 0, phase: 0 });
  }
  const chimTimers = new Float32Array(12);   // chalet pool capacity
  let chimCursor = 0;
  let spawnCount = 0;

  // ---- Scratch -------------------------------------------------------------
  const unitQ = new THREE.Quaternion();
  const unitS = new THREE.Vector3(1, 1, 1);
  const tmpP = new THREE.Vector3();
  const tmpM = new THREE.Matrix4();
  const col = new THREE.Color();

  // ---- State ---------------------------------------------------------------
  let cover = 0;          // 0..1 global blanket coverage
  let src = "off";        // "arena" | "sandbox" | "off"
  let weatherId = "off";
  let reactionUntil = 0, reactionPower = 0, reactionKind = "festiveAurora", reactionNow = 0, reactionKindNow = "", smokeBoost = 0;

  function hideAll() {
    if (slabMesh.count !== 0) slabMesh.count = 0;
    if (smokeMesh.count !== 0) smokeMesh.count = 0;
    for (const p of puffs) p.active = false;
    chimTimers.fill(0);
    if (cover !== 0) cover = 0;
    reactionUntil = 0; reactionPower = 0; reactionKind = "festiveAurora"; reactionNow = 0; reactionKindNow = ""; smokeBoost = 0;
  }

  /**
   * Rebuild the slab placements from the active anchor pool (in place).
   * @param {any} pool
   */
  function placeSlabs(pool) {
    let n = 0;
    const sandbox = !!game.sandbox;
    const ch = pool.chalets;
    const st = pool.stalls;
    const fi = pool.firs;

    for (let i = 0; i < ch.n && n < SLAB_MAX; i++) {
      const a = ch[i];
      // Arena encodes placement scale in roofY; Sandbox kit slabs already
      // use their own conservative dimensions and ground-based anchors.
      const s = sandbox ? 1 : (a.roofY - a.gy) / TOP_CHALET;
      const rec = slabs[n++];
      rec.x = a.x;
      rec.z = a.z;
      rec.top = a.roofY;
      rec.sx = CHALET_SLAB.w * s;
      rec.sy = SLAB_TH;
      rec.sz = CHALET_SLAB.d * s;
      rec.delay = ((n * 0.6180339887498949) % 1) * STAGGER;
    }
    for (let i = 0; i < st.n && n < SLAB_MAX; i++) {
      const a = st[i];
      // Arena stall anchors put gy on the counter (1.34·s), not the ground;
      // remove that offset before deriving the placement scale. Sandbox anchors
      // already use ground height and their own parametric slab size.
      const s = sandbox ? 1 : (a.awningY - a.gy) / (TOP_STALL - 1.34);
      const rec = slabs[n++];
      if (sandbox) {
        rec.x = a.x;
        rec.z = a.z;
      } else {
        // The arena awning hangs off-centre (-x) in the template; rotate the
        // offset with the stall's facing so the slab follows it.
        const d = (a.facing * Math.PI) / 180;
        const ox = STALL_AWNING_DX * s;
        rec.x = a.x + ox * Math.cos(d);
        rec.z = a.z - ox * Math.sin(d);
      }
      rec.top = a.awningY;
      const w = sandbox ? KIT_STALL_SLAB : STALL_SLAB;
      rec.sx = w.w * s;
      rec.sy = SLAB_TH;
      rec.sz = w.d * s;
      rec.delay = ((n * 0.6180339887498949) % 1) * STAGGER;
    }
    for (let i = 0; i < fi.n && n + 1 < SLAB_MAX; i++) {
      const a = fi[i];
      // Arena anchors: crownY is the template canopy top. Kit anchors: crownY
      // is a framing point (~0.7·h); the kit canopy top sits at ~gy + h.
      const top = sandbox ? a.gy + a.h : a.crownY;
      const s = sandbox ? 1 : (a.crownY - a.gy) / TOP_FIR;
      const cap = slabs[n++];
      cap.x = a.x;
      cap.z = a.z;
      cap.top = top + 0.06;
      cap.sx = (sandbox ? KIT_FIR.capW : FIR_CAP.w * s);
      cap.sy = SLAB_TH;
      cap.sz = (sandbox ? KIT_FIR.capW : FIR_CAP.d * s);
      cap.delay = ((n * 0.6180339887498949) % 1) * STAGGER;
      if (n >= SLAB_MAX) break;
      const tier = slabs[n++];
      tier.x = a.x;
      tier.z = a.z;
      tier.top = top - (sandbox ? KIT_FIR.tierDy * a.h : FIR_TIER.dy * s) + 0.06;
      tier.sx = (sandbox ? KIT_FIR.tierW : FIR_TIER.w * s);
      tier.sy = SLAB_TH;
      tier.sz = (sandbox ? KIT_FIR.tierW : FIR_TIER.d * s);
      tier.delay = ((n * 0.6180339887498949) % 1) * STAGGER;
    }
    slabCount = n;
  }

  /** Draw the slabs at the current coverage (packed, allocation-free). */
  function writeSlabs() {
    let drawn = 0;
    const span = 1 - STAGGER;
    for (let i = 0; i < slabCount; i++) {
      const rec = slabs[i];
      const c = smooth01((cover - rec.delay) / span);
      if (c <= 0.001) continue;
      const th = rec.sy * c;
      tmpM.compose(
        tmpP.set(rec.x, rec.top + th / 2, rec.z),
        unitQ,
        unitS.set(rec.sx, th, rec.sz),
      );
      slabMesh.setMatrixAt(drawn, tmpM);
      drawn++;
    }
    slabMesh.count = drawn;
    slabMesh.instanceMatrix.needsUpdate = true;
  }

  /**
   * One curling puff from a chimney. Ring-scans the pool for a free slot.
   * @param {any} a chalet anchor
   * @param {number} ci chimney index (stagger + phase seed)
   */
  function spawnPuff(a, ci) {
    for (let k = 0; k < CHIM_MAX; k++) {
      const i = (chimCursor + k) % CHIM_MAX;
      const p = puffs[i];
      if (p.active) continue;
      chimCursor = (i + 1) % CHIM_MAX;
      spawnCount++;
      p.active = true;
      p.age = 0;
      p.x = (Number.isFinite(a.chimneyX) ? a.chimneyX : a.x);
      p.y = a.chimneyY + 0.12;
      p.z = (Number.isFinite(a.chimneyZ) ? a.chimneyZ : a.z);
      p.seed = Math.abs(Math.sin(ci * 127.1 + spawnCount * 311.7) * 43758.5453) % 1;
      p.phase = ci * 1.7;
      return;
    }
  }

  /** Age, curl and draw the chimney puffs. */
  function stepSmoke(dt, pool) {
    const ch = pool.chalets;
    const n = Math.min(ch.n, chimTimers.length);
    for (let i = 0; i < n; i++) {
      const a = ch[i];
      chimTimers[i] += dt * (1 + smokeBoost * 2.2);
      if (a.hasChimney === false || !Number.isFinite(a.chimneyY)) {
        chimTimers[i] = 0;
        continue;
      }
      if (chimTimers[i] >= CHIM_EVERY) {
        chimTimers[i] -= CHIM_EVERY;
        spawnPuff(a, i);
      }
    }
    let drawn = 0;
    for (let i = 0; i < CHIM_MAX; i++) {
      const p = puffs[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= CHIM_LIFE) { p.active = false; continue; }
      // Gentle rise with a slow curl — steam off a chimney, not a plume.
      p.y += CHIM_RISE * (0.85 + 0.3 * p.seed) * dt;
      p.x += Math.sin(p.age * 1.1 + p.phase) * 0.14 * dt;
      p.z += Math.cos(p.age * 0.9 + p.phase) * 0.1 * dt;
      const t = p.age / CHIM_LIFE;
      const sc = (0.14 + 0.34 * Math.sin(Math.PI * t)) * (1 - 0.25 * t);
      tmpM.compose(
        tmpP.set(p.x, p.y, p.z),
        unitQ,
        unitS.set(sc, sc, sc),
      );
      smokeMesh.setMatrixAt(drawn, tmpM);
      const grey = 0.84 + 0.12 * p.seed;
      if (reactionKindNow === "hearth") col.setRGB(grey, grey * 0.78, grey * 0.52);
      else if (reactionKindNow === "festiveAurora") col.setRGB(grey * 0.72, grey, grey * 0.88);
      else col.setRGB(grey, grey, grey * 1.02);
      smokeMesh.setColorAt(drawn, col);
      drawn++;
    }
    smokeMesh.count = drawn;
    smokeMesh.instanceMatrix.needsUpdate = true;
    if (smokeMesh.instanceColor) smokeMesh.instanceColor.needsUpdate = true;
  }

  /**
   * @param {number} dt   seconds since last frame
   * @param {number} ts   absolute elapsed milliseconds (renderer clock convention)
   */
  function update(dt, ts) {
    if (game.env.theme !== "CHRISTMAS") {
      hideAll();
      src = "off";
      weatherId = "off";
      return;
    }

    const pool = game.sandbox ? anchors : arenaAnchors;
    src = game.sandbox ? "sandbox" : "arena";
    if (!pool) {
      if (slabMesh.count !== 0) slabMesh.count = 0;
      if (smokeMesh.count !== 0) smokeMesh.count = 0;
      return;
    }

    // Weather resolution follows the theme contract: an unsupported weather
    // falls back to the theme hint (CHRISTMAS hint is SNOW), exactly like
    // applyWeatherLook does for fog and light.
    weatherId = resolveThemeWeather(game.env.theme, game.env.weather);
    reactionNow = ts < reactionUntil ? reactionPower : 0;
    reactionKindNow = ts < reactionUntil ? reactionKind : "";
    smokeBoost = reactionKindNow === "festiveAurora" ? reactionNow : reactionKindNow === "hearth" ? reactionNow * 0.65 : 0;
    const reactionCover = reactionKindNow === "gale" ? reactionNow * 0.8 : 0;
    const snowy = weatherId === "SNOW" || weatherId === "SNOWSTORM" || reactionCover > 0;
    const reduced = reducedMotion();
    const dts = dt > 0 ? Math.min(0.1, dt) : 0;

    if (!reduced) {
      if (snowy) {
        const rate = SETTLE_RATE * (weatherId === "SNOWSTORM" || reactionKindNow === "gale" ? STORM_MUL : 1);
        cover = Math.min(1, cover + rate * dts + reactionCover * dts);
      } else {
        cover = Math.max(0, cover - THAW_RATE * dts);
      }
    }

    placeSlabs(pool);
    writeSlabs();

    if (reduced) {
      // Reduced motion: the village holds still — no particles, no easing.
      if (smokeMesh.count !== 0) smokeMesh.count = 0;
      return;
    }
    stepSmoke(dts, pool);
  }

  /** Compact live state for the headless harness (cf. __xmasTrainDebug). */
  function debug() {
    let activePuffs = 0;
    for (const p of puffs) if (p.active) activePuffs++;
    const pool = src === "off" ? null : (game.sandbox ? anchors : arenaAnchors);
    return {
      theme: game.env.theme,
      src,
      weather: weatherId,
      cover: Math.round(cover * 10000) / 10000,
      reaction: +reactionNow.toFixed(3),
      reactionKind: reactionKindNow,
      smokeBoost: +smokeBoost.toFixed(3),
      slabs: slabCount,
      slabInstances: slabMesh.count,
      puffs: activePuffs,
      chimneys: pool ? pool.chalets.n : 0,
      slabCapacity: SLAB_MAX,
      smokeCapacity: CHIM_MAX,
    };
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
    debug,
    slabMesh,
    smokeMesh,
    mats: [slabMat, smokeMat],
  };
}