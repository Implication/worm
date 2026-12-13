// Voxel debris rig (worm#218): the 3D binding for the pure debris physics
// core (src/debris-physics.js). Owns the instanced chunk mesh, the world
// adapter (sandbox cellAt → ground/structure-top sampling), the weather
// coupling (onset bursts, vortex/gust fields, meteor blasts) and the
// collision → ledger damage lane wiring. Everything deterministic lives in
// the core; this file only adds presentation + bounded driver calls.
//
// Contract highlights:
//   * SANDBOX-ONLY lane (like weather-coats): the ledger targets streamed
//     architecture slots, so fields/spawns/impacts no-op outside sandbox.
//   * 2D fallback never loads this rig (renderer.js only builds it inside
//     initVoxel3D); prefers-reduced-motion edge-triggers a full reset and
//     keeps the rig inert.
//   * Teardown: world identity change (seed/theme/sandbox) resets pools +
//     lane; weather end lets fields expire (short ttl refresh) and the pool
//     drains to zero within chunk lifetimes.
//   * Zero per-frame allocations in the hot path: the pool, fields and event
//     buffer are preallocated in the core; the mesh is one InstancedMesh at
//     the hard cap; instance writes reuse dummy/tmpColor.

import { createDebrisPhysics, createImpactLane, DEBRIS_MAX, FIELD_MAX, DK_CHUNK, DK_RUBBLE, EV_SHATTER } from "../debris-physics.js";
import { selectVortexSources, createTornadoRipper, RIP_RADIUS_MAX } from "../tornado-coupling.js";
import { cellAt, districtActive, towerAt } from "../sandbox.js";
import { hashCell } from "../chronicle.js";
import { hasArchitecture, placedAt } from "../architecture.js";
import { THEME_PALETTES, effectiveWeather } from "../data.js";
import { createRng } from "../rng.js";

// Destructive-weather profiles: which force fields the lane injects and how
// many structures the onset burst tears at (mirrors the PEAK_IMPACT_* budget
// in weather-coats.js so the visible breakage matches the ledger burst).
//
// worm#221 `strike` sub-profiles: how a falling projectile of that weather
// (LAVARAIN blob, EMBERFALL cinder) transfers into the world through the
// physics.strike primitive. Whether a weather strikes AT ALL is decided by
// the EFFECTIVE weather entry's `strikes` flag (VOLCANO theme overrides in
// data.js) — so the same weather id in another theme never damages through
// this seam. STORM/HURRICANE destruction rides the vortex/gust/onset
// fields above (already theme-agnostic L1 wiring).
const WEATHER_PROFILES = Object.freeze({
  HURRICANE: Object.freeze({ vortexR: 10, vortexLift: 7.5, vortexSwirl: 11, gustPower: 0, onsetChunks: 5, onsetPer: 4 }),
  STORM: Object.freeze({ vortexR: 8, vortexLift: 4.0, vortexSwirl: 6.5, gustPower: 5.0, onsetChunks: 3, onsetPer: 3 }),
  SNOWSTORM: Object.freeze({ vortexR: 7, vortexLift: 2.5, vortexSwirl: 4.0, gustPower: 6.0, gustDowndraft: -2.0, onsetChunks: 4, onsetPer: 3 }),
  METEORS: Object.freeze({ blastRadius: 6.5, blastPower: 9.5, blastSpawn: 5 }),
  // Volcanic downpour: hot blobs chip the harbor on impact + a light thermal
  // shudder. Onset tears a small cluster when the front arrives.
  LAVARAIN: Object.freeze({
    gustPower: 2.2, onsetChunks: 2, onsetPer: 3,
    strike: Object.freeze({ minInterval: 0.35, chunks: 2, rubble: 2, blastRadius: 2.2, blastPower: 2.2,
      speedMin: 1.6, speedMax: 3.4, upMin: 2.2, upMax: 4.4, sizeMin: 0.14, sizeMax: 0.3 }),
  }),
  // Ember furnace: a gentle thermal column (fire-whirl lift) + cinder pops
  // that chip structures. No onset burst — EMBERFALL is VOLCANO's baseline
  // hint, and the calm-harbor contract says arrival must not pre-break the
  // skyline; the damage accrues live while the front runs instead.
  EMBERFALL: Object.freeze({
    vortexR: 5, vortexLift: 1.6, vortexSwirl: 2.8,
    strike: Object.freeze({ minInterval: 0.5, chunks: 1, rubble: 1, blastRadius: 1.6, blastPower: 1.2,
      speedMin: 1.4, speedMax: 2.6, upMin: 1.6, upMax: 3.0, sizeMin: 0.1, sizeMax: 0.2 }),
  }),
});
const FIELD_TTL = 0.45;          // s — refreshed every frame while weather holds
const BLAST_COOLDOWN = 0.3;      // s between meteor blasts (rate limiter)
const METEOR_DIRECT_SPEED = 8.0; // impact speed the meteor body itself writes at the struck slot
const ONSET_SCAN_SLOTS = 3;      // ±slots around the focus scanned for onset
const ONSET_SALT = 0x4d3b9a27;   // slot-ranking salt (positional variety)
const STRIKE_SPARK = "#ff4a1f";  // molten contact flash for weather strikes

/**
 * @param {any} THREE runtime-loaded three module
 * @param {{ box: any, dummy: any, scene: any, game: any, tmpColor: any,
 *   cx: number, cz: number, cam: any, tune?: any,
 *   reducedMotion?: () => boolean,
 *   spark?: (x: number, y: number, z: number, hex: string, n: number, power: number) => void }} ctx
 */
export function createVoxelDebrisRig(THREE, ctx) {
  const { box, dummy, scene, game, tmpColor, cx, cz, cam } = ctx;
  const reducedMotion = typeof ctx.reducedMotion === "function" ? ctx.reducedMotion : () => false;
  const spark = typeof ctx.spark === "function" ? ctx.spark : null;

  // ---- world adapter: one cellAt per flying chunk, zero-alloc out param ----
  const sampleOut = { ground: 0, top: null };
  const world = {
    sample(x, z, out) {
      const gx = Math.round(x + cx), gz = Math.round(z + cz);
      const c = cellAt(game.seed, gx, gz, game.chron, game.env.obstacles, game.arch, game.ledger);
      if (!c.solid) { out.ground = 0; out.top = null; return; }
      if (c.struct) {
        // Live structure (ledger/spec): ground AND structure top — impacts
        // here are ledger-damageable (the lane reads the same slot state).
        out.ground = c.struct.height;
        out.top = c.struct.height;
        return;
      }
      if (districtActive(game.env.obstacles) && !hasArchitecture(game.arch)) {
        // District tower: collision surface only (no ledger slot → the lane
        // never writes for these; chunks bounce off the roof).
        const h = towerAt(game.seed, gx, gz).h - 0.02;
        out.ground = h; out.top = null;
        return;
      }
      // Filler block: terrain, ground only.
      out.ground = 0.88 + c.variant * 0.45;
      out.top = null;
    },
  };

  const physics = createDebrisPhysics({ seed: game.seed | 0, world });
  const lane = createImpactLane({ ledger: game.ledger });
  // Binding-side seeded jitter (colors/onset variety) — never Math.random.
  const jitterRng = createRng((game.seed | 0) ^ 0x51d3b15);

  // ---- mesh: one instanced pool at the hard cap ----------------------------
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0.06 });
  const mesh = new THREE.InstancedMesh(box, mat, DEBRIS_MAX);
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.count = 0;
  scene.add(mesh);

  // ---- driver state ----------------------------------------------------------
  let lastSeed = NaN, lastTheme = "", lastSandbox = null;
  let lastWeather = "";
  let lastReduced = false;
  let blastAccum = 0;
  let strikeAccum = 0;
  let oceanAccum = 0;
  const OCEAN_COOLDOWN = 1.6;
  const stats = { impacts: 0, shatters: 0, writes: 0, collapses: 0, blasts: 0, onsetBursts: 0, chunksSpawned: 0, strikes: 0, struckStructures: 0, oceanImpacts: 0, oceanFloods: 0, rips: 0, directMeteorWrites: 0 };

  // ---- tornado funnel coupling (worm#219) ----------------------------------
  // The renderer attaches the CYBER hurricane rig's live twister list via
  // attachTornadoField(); the visible funnels themselves become the vortex
  // force sources (nearest-first, capped at FIELD_MAX-1 so the gust keeps a
  // slot) and rip roof chunks off live structures inside their reach —
  // the chunks get whirled up and flung into neighbours, where the existing
  // impact lane writes real-time ledger DAMAGE/COLLAPSE. Buffers are
  // preallocated; the per-frame path never allocates.
  let tornadoField = null;
  const srcBuf = Array.from({ length: FIELD_MAX }, () => ({ x: 0, z: 0, radius: 0, lift: 0, swirl: 0 }));
  const selBuf = Array.from({ length: FIELD_MAX }, () => ({ src: null, d: 0 }));
  const ripSrcBuf = new Array(FIELD_MAX).fill(null);
  const ripper = createTornadoRipper({ seed: game.seed | 0 });
  let lastTwistCount = 0;

  function structAt(gx, gz) {
    const c = cellAt(game.seed, gx, gz, game.chron, game.env.obstacles, game.arch, game.ledger);
    return c.struct ? { height: c.struct.height } : null;
  }

  // Map live twisters → vortex sources from their own funnel geometry.
  function twisterSources(profile) {
    const tws = tornadoField ? tornadoField() : null;
    if (!tws || !tws.length) return 0;
    const n = Math.min(tws.length, FIELD_MAX - 1);
    for (let i = 0; i < n; i++) {
      const tw = tws[i];
      if (!tw || !Number.isFinite(tw.x) || !Number.isFinite(tw.z)) continue;
      const topR = tw.segR && tw.segs ? tw.segR[tw.segs - 1] : 1.5;
      const sizeK = Math.max(0.6, Math.min(1.35, (tw.h || 6) / 8));
      const s = srcBuf[i];
      s.x = tw.x; s.z = tw.z;
      s.radius = Math.max(3.5, Math.min(RIP_RADIUS_MAX, topR * 3.2));
      s.lift = profile.vortexLift * sizeK;
      s.swirl = profile.vortexSwirl * sizeK;
    }
    return n;
  }

  function attachTornadoField(getter) {
    tornadoField = typeof getter === "function" ? getter : null;
  }

  // ---- meteor shockwave rings (worm#219) ----------------------------------
  // Pooled additive rings that expand + fade from the impact point so the
  // blast reads as a travelling pressure wave, not just a spark pop.
  const SHOCK_N = 4;
  const shockGeo = THREE.RingGeometry ? new THREE.RingGeometry(0.62, 0.78, 28) : box;
  const shockMats = [];
  const shocks = [];
  for (let i = 0; i < SHOCK_N; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: 0x67e8f9, transparent: true, opacity: 0, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
    });
    const m = THREE.Mesh ? new THREE.Mesh(shockGeo, mat) : { position: { set() {} }, scale: { set() {} }, rotation: { x: 0 }, visible: false, renderOrder: 0 };
    m.visible = false;
    m.rotation.x = -Math.PI / 2;
    m.renderOrder = 7;
    scene.add(m);
    shockMats.push(mat);
    shocks.push({ mesh: m, mat, t: 0, dur: 0.55, r0: 0.5, r1: 6.5, alive: false });
  }
  let shockCursor = 0;
  function spawnShock(x, y, z, hex) {
    const s = shocks[shockCursor];
    shockCursor = (shockCursor + 1) % SHOCK_N;
    if (hex) s.mat.color.set(hex);
    s.alive = true; s.t = 0;
    s.mesh.position.set(x, y, z);
    s.mesh.visible = true;
  }
  function updateShocks(dt) {
    for (const s of shocks) {
      if (!s.alive) continue;
      s.t += dt;
      const p = s.t / s.dur;
      if (p >= 1) { s.alive = false; s.mesh.visible = false; s.mat.opacity = 0; continue; }
      const e = 1 - Math.pow(1 - p, 3); // ease-out expansion
      const sc = s.r0 + (s.r1 - s.r0) * e;
      s.mesh.scale.set(sc, sc, 1);
      s.mat.opacity = 0.85 * (1 - p);
    }
  }

  // Reused per-frame read out (zero-allocation instance loop).
  const slotOut = { x: 0, y: 0, z: 0, size: 0, life: 0, maxLife: 0, rot: 0, r: 0, g: 0, b: 0, kind: 0, st: 0 };

  function palette() {
    return THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
  }

  // Building-concrete read: theme rock color, lightly jittered per chunk.
  // worm#219: under a CYBER blizzard torn chunks read ICE-LADEN — blended
  // toward a frosty blue-white so SNOWSTORM debris is visually distinct
  // from hurricane/summer chunks (the physical wind/ice damage tell).
  const ICE_TINT = { r: 0.74, g: 0.87, b: 1.0 };
  function chunkColor() {
    const pal = palette();
    tmpColor.set(pal.rock != null ? pal.rock : "#475569");
    const j = 0.86 + jitterRng.next() * 0.28;
    let r = Math.min(1, tmpColor.r * j), g = Math.min(1, tmpColor.g * j), b = Math.min(1, tmpColor.b * j);
    if (game.env.weather === "SNOWSTORM" && game.env.theme === "CYBER") {
      const k = 0.45;
      r = r * (1 - k) + ICE_TINT.r * k;
      g = g * (1 - k) + ICE_TINT.g * k;
      b = b * (1 - k) + ICE_TINT.b * k;
    }
    return { r, g, b };
  }

  // Rubble: darker, desaturated chips torn off at impact points.
  function rubbleColor() {
    const pal = palette();
    tmpColor.set(pal.rock != null ? pal.rock : "#475569");
    const j = 0.55 + jitterRng.next() * 0.25;
    return { r: Math.min(1, tmpColor.r * j), g: Math.min(1, tmpColor.g * j), b: Math.min(1, tmpColor.b * j) };
  }

  // Full teardown: pools, lane cooldowns, mesh, weather/onset state.
  function hardReset() {
    physics.reset();
    lane.reset();
    ripper.reset();
    mesh.count = 0;
    lastWeather = "";
    blastAccum = 0;
    strikeAccum = 0;
    oceanAccum = 0;
    lastTwistCount = 0;
    for (const s of shocks) { s.alive = false; s.mesh.visible = false; }
  }

  // World identity resync (theme hop / world reset / sandbox flip).
  function resync() {
    const seed = game.seed | 0;
    const theme = game.env.theme;
    const sandbox = !!game.sandbox;
    if (seed === lastSeed && theme === lastTheme && sandbox === lastSandbox) return;
    lastSeed = seed; lastTheme = theme; lastSandbox = sandbox;
    hardReset();
  }

  // ---- onset burst: tear a bounded cluster of structures at front arrival --
  function onsetBurst(profile) {
    const a = game.arch;
    if (!a) return;
    const S = a.slot;
    const fsx = Math.floor((cam.target.x + cx) / S);
    const fsy = Math.floor((cam.target.z + cz) / S);
    /** @type {{sx: number, sy: number, gx: number, gz: number, h: number, rank: number}[]} */
    const candidates = [];
    for (let sy = fsy - ONSET_SCAN_SLOTS; sy <= fsy + ONSET_SCAN_SLOTS; sy++) {
      for (let sx = fsx - ONSET_SCAN_SLOTS; sx <= fsx + ONSET_SCAN_SLOTS; sx++) {
        // Slot-center cell: authored downtown cores stay immune (placedAt).
        const ccx = sx * S + (S >> 1), ccy = sy * S + (S >> 1);
        if (placedAt(a, ccx, ccy)) continue;
        const c = cellAt(game.seed, ccx, ccy, game.chron, game.env.obstacles, a, game.ledger);
        if (!c.struct) continue;
        candidates.push({
          sx, sy, gx: ccx, gz: ccy, h: c.struct.height,
          rank: hashCell((game.seed | 0) ^ ONSET_SALT, sx, sy),
        });
      }
    }
    candidates.sort((p, q) => p.rank - q.rank); // stable; ties keep scan order
    const col = chunkColor();
    let spawned = 0;
    for (const cand of candidates.slice(0, profile.onsetChunks)) {
      const wx = cand.gx + 0.5 - cx, wz = cand.gz + 0.5 - cz;
      const n = physics.spawnBurst(wx, cand.h + 0.25, wz, profile.onsetPer, {
        speedMin: 1.2, speedMax: 3.0, upMin: 3.2, upMax: 6.0,
        sizeMin: 0.16, sizeMax: 0.34,
        lifeMin: 2.6, lifeMax: 4.4,
        r: col.r, g: col.g, b: col.b, kind: DK_CHUNK,
      });
      spawned += n;
      if (spark) {
        const pal = palette();
        spark(wx, cand.h + 0.3, wz, pal.head != null ? pal.head : "#ffd27a", 3, 0.8);
      }
    }
    stats.onsetBursts++;
    stats.chunksSpawned += spawned;
  }

  // ---- per-frame weather coupling (sandbox-only, bounded) --------------------
  function driveWeather(dt, ts) {
    const weather = game.env.weather;
    const profile = WEATHER_PROFILES[weather];
    if (weather !== lastWeather) {
      // Front arrival: tear the onset cluster; front departure: nothing —
      // fields expire on their short ttl and the pool drains by lifetime.
      if (profile && profile.onsetChunks) onsetBurst(profile);
      lastWeather = weather;
    }
    if (!profile) return;
    const fx = cam.target.x, fz = cam.target.z;
    if (profile.vortexR) {
      // worm#219: in CYBER during HURRICANE the visible tornado funnels
      // themselves drive the vortex field (nearest-first, capped) and rip
      // roof chunks off live structures inside their reach. Without a
      // coupled field (other themes / rig inactive) the L1 camera-centered
      // vortex keeps the destruction lane alive.
      let coupled = 0;
      if (weather === "HURRICANE" && game.env.theme === "CYBER") {
        const n = twisterSources(profile);
        if (n > 0) {
          coupled = selectVortexSources(srcBuf, fx, fz, FIELD_MAX - 1, selBuf, n);
          for (let i = 0; i < coupled; i++) {
            const s = selBuf[i].src;
            ripSrcBuf[i] = s;
            physics.addVortex(s.x, s.z, s.radius, s.lift, s.swirl, FIELD_TTL);
          }
          const rip = ripper.ripStep(physics, ripSrcBuf, {
            dt, count: coupled, structAt, cx, cz, tick: game.tick, color: chunkColor,
          });
          if (rip && rip.spawned > 0) {
            stats.chunksSpawned += rip.spawned;
            stats.rips += rip.ripped.length;
          }
        }
      }
      lastTwistCount = coupled;
      if (!coupled) physics.addVortex(fx, fz, profile.vortexR, profile.vortexLift, profile.vortexSwirl, FIELD_TTL);
    }
    if (profile.gustPower) {
      // Gust direction rotates slowly with the render clock (presentation
      // only — the core stays clock-free; ledger writes never read it).
      const ang = ts * 0.00035;
      physics.addGust(Math.cos(ang), profile.gustDowndraft || 0, Math.sin(ang), profile.gustPower, FIELD_TTL);
    }
  }

  // ---- collision events → ledger writes + secondary rubble/sparks ------------
  function consumeEvents(count) {
    for (let e = 0; e < count; e++) {
      const ev = physics.events[e];
      const wx = ev.x, wy = ev.y, wz = ev.z;
      const cellX = Math.round(wx + cx), cellY = Math.round(wz + cz);
      const res = lane.impact({
        seed: game.seed | 0, arch: game.arch, cellX, cellY,
        speed: ev.speed, t: game.tick,
      });
      if (res) {
        stats.writes++;
        if (res.kind === "COLLAPSE") stats.collapses++;
      }
      // Secondary rubble: the impact tears pieces off instead of reading as
      // "fake smoke" — small dark chunks + (optionally) additive sparks.
      const rc = rubbleColor();
      const rubbleN = ev.kind === EV_SHATTER ? 4 : 2;
      stats.chunksSpawned += physics.spawnBurst(wx, wy, wz, rubbleN, {
        speedMin: 0.8, speedMax: 2.2, upMin: 1.2, upMax: 3.0,
        sizeMin: 0.07, sizeMax: 0.16,
        lifeMin: 1.1, lifeMax: 2.2,
        r: rc.r, g: rc.g, b: rc.b, kind: DK_RUBBLE,
      });
      if (spark && (ev.kind === EV_SHATTER || e === 0)) {
        const pal = palette();
        spark(wx, wy + 0.15, wz, pal.head != null ? pal.head : "#ffd27a", ev.kind === EV_SHATTER ? 5 : 2, ev.kind === EV_SHATTER ? 1.1 : 0.7);
      }
      if (ev.kind === EV_SHATTER) stats.shatters++; else stats.impacts++;
    }
  }

  // ---- public: worm building-contact burst (worm#204 × worm#218) ------------
  function wormImpact(wx, height, wz, large = false) {
    if (!game.sandbox || reducedMotion()) return;
    const col = chunkColor();
    const y = Math.max(0.4, Math.min(height, 1.4));
    const n = physics.spawnBurst(wx, y, wz, large ? 10 : 6, {
      speedMin: large ? 1.8 : 1.2, speedMax: large ? 4.2 : 2.8,
      upMin: large ? 3.2 : 2.2, upMax: large ? 6.4 : 4.4,
      sizeMin: large ? 0.30 : 0.22, sizeMax: large ? 0.56 : 0.40,
      lifeMin: 1.8, lifeMax: 3.4,
      r: col.r, g: col.g, b: col.b, kind: DK_CHUNK,
    });
    stats.chunksSpawned += n;
    if (spark) {
      const pal = palette();
      spark(wx, y + 0.2, wz, pal.head != null ? pal.head : "#ffd27a", large ? 7 : 4, large ? 1.25 : 0.9);
    }
  }

  // ---- public: meteor impact hook (wired from weatherfx's landing seam) -----
  function meteorImpact(wx, wz) {
    if (!game.sandbox || reducedMotion()) return;
    if (blastAccum > 0) return; // rate limiter: bounded blasts under METEORS
    blastAccum = BLAST_COOLDOWN;
    const gx = Math.round(wx + cx), gz = Math.round(wz + cz);
    const c = cellAt(game.seed, gx, gz, game.chron, game.env.obstacles, game.arch, game.ledger);
    const surf = c.solid ? (c.struct ? c.struct.height : 0.88 + c.variant * 0.45) : 0;
    const profile = WEATHER_PROFILES.METEORS;
    const col = chunkColor();
    const r = physics.blast(wx, surf + 0.3, wz, profile.blastRadius, profile.blastPower, {
      spawn: profile.blastSpawn,
      speedMin: 1.6, speedMax: 3.6, upMin: 3.0, upMax: 6.2,
      sizeMin: 0.12, sizeMax: 0.28,
      r: col.r, g: col.g, b: col.b, kind: DK_CHUNK,
    });
    stats.blasts++;
    stats.chunksSpawned += r.spawned;
    // worm#219: the meteor BODY writes live structural damage at the
    // struck slot (not just secondary chunk collisions) — buildings break
    // ON hit. The lane keeps its own per-slot cooldown + authored-core
    // immunity; METEOR_DIRECT_SPEED is above DAMAGE_STRONG_SPEED (2-pt
    // DAMAGE on intact, COLLAPSE on already-damaged).
    if (c.struct) {
      const res = lane.impact({
        seed: game.seed | 0, arch: game.arch, cellX: gx, cellY: gz,
        speed: METEOR_DIRECT_SPEED, t: game.tick,
      });
      if (res) {
        stats.writes++;
        stats.directMeteorWrites++;
        if (res.kind === "COLLAPSE") stats.collapses++;
      }
      // Roof rubble: the strike shears chunks off the struck rooftop.
      stats.chunksSpawned += physics.spawnBurst(wx, surf + 0.5, wz, 4, {
        speedMin: 1.4, speedMax: 3.4, upMin: 2.6, upMax: 5.4,
        sizeMin: 0.14, sizeMax: 0.3, lifeMin: 1.6, lifeMax: 3.2,
        r: col.r, g: col.g, b: col.b, kind: DK_CHUNK,
      });
    }
    // Shockwave ring at the impact point (pooled, additive, expand+fade).
    const pal = palette();
    spawnShock(wx, surf + 0.06, wz, pal.head != null ? pal.head : "#67e8f9");
    if (spark) {
      spark(wx, surf + 0.3, wz, pal.body != null ? pal.body : "#ff7a2f", 6, 1.3);
    }
  }

  // ---- public: weather strike hook (wired from weatherfx's landing seam) ----
  // worm#221: a LAVARAIN blob / EMBERFALL cinder lands at world (wx, wz).
  // Gated on the EFFECTIVE weather entry's `strikes` flag (VOLCANO-only in
  // data.js) so the seam is theme-isolated, then rate-limited so a
  // full-screen downpour can't machine-gun the ledger (the lane's per-slot
  // cooldown + per-frame write cap bound writes further).
  function weatherStrike(wx, wz) {
    if (!game.sandbox || reducedMotion()) return false;
    const weather = game.env.weather;
    const w = effectiveWeather(game.env.theme, weather);
    if (!w || !w.strikes) return false;
    const profile = WEATHER_PROFILES[weather];
    const s = profile && profile.strike;
    if (!s) return false;
    if (strikeAccum > 0) return false;
    strikeAccum = s.minInterval;
    const col = chunkColor();
    const res = physics.strike(wx, wz, { ...s, r: col.r, g: col.g, b: col.b });
    if (!res) return false;
    stats.strikes++;
    if (res.struckStructure) stats.struckStructures++;
    stats.chunksSpawned += res.spawned;
    if (spark) spark(wx, res.surf + 0.18, wz, STRIKE_SPARK, res.struckStructure ? 5 : 3, 1.0);
    return true;
  }

  // ---- public: ocean meteor surge / coastal flooding (worm#221) -------------
  // When a VOLCANO meteor drops into the surrounding ocean, the wave surge
  // shifts coastal debris and applies bounded water damage/flooding (COAT
  // "water" + DAMAGE) to up to 2 nearby built coastal structures.
  function oceanImpact(wx, wz) {
    if (!game.sandbox || game.env.theme !== "VOLCANO" || reducedMotion()) return false;
    if (oceanAccum > 0) return false;
    oceanAccum = OCEAN_COOLDOWN;
    stats.oceanImpacts++;
    const gx = Math.round(wx + cx), gz = Math.round(wz + cz);
    const col = chunkColor();
    const r = physics.blast(wx, 0.25, wz, 5.5, 6.5, {
      spawn: 4, speedMin: 1.4, speedMax: 3.2, upMin: 2.2, upMax: 4.8,
      sizeMin: 0.14, sizeMax: 0.28, r: col.r, g: col.g, b: col.b, kind: DK_CHUNK,
    });
    stats.chunksSpawned += r.spawned;
    if (game.ledger && typeof game.ledger.append === "function") {
      let flooded = 0;
      const seen = new Set();
      for (let dz = -5; dz <= 5 && flooded < 2; dz++) {
        for (let dx = -5; dx <= 5 && flooded < 2; dx++) {
          const sx = gx + dx, sz = gz + dz;
          const c = cellAt(game.seed, sx, sz, game.chron, game.env.obstacles, game.arch, game.ledger);
          if (!c.solid || !c.struct || c.struct.authored) continue;
          const key = `${c.struct.slotX ?? sx},${c.struct.slotZ ?? sz}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const rx = c.struct.slotX ?? sx, rz = c.struct.slotZ ?? sz;
          game.ledger.append("COAT", rx, rz, { surface: "water", depth: 0.78 });
          if (!c.struct.damaged) {
            game.ledger.append("DAMAGE", rx, rz, { amount: 1 });
            stats.writes++;
          }
          flooded++;
          stats.oceanFloods++;
        }
      }
    }
    if (spark) spark(wx, 0.2, wz, "#7ca6b4", 5, 1.1);
    return true;
  }

  // ---- per-frame update -------------------------------------------------------
  function update(dt, ts) {
    resync();
    // Reduced motion: edge-trigger a full teardown, then stay inert (the 2D
    // fallback never reaches here — the rig only exists inside initVoxel3D).
    const reduced = reducedMotion();
    if (reduced && !lastReduced) hardReset();
    lastReduced = reduced;
    if (reduced) { mesh.count = 0; return; }
    if (blastAccum > 0) blastAccum -= dt;
    if (strikeAccum > 0) strikeAccum -= dt;
    if (oceanAccum > 0) oceanAccum -= dt;

    let eventCount = 0;
    if (game.sandbox) {
      driveWeather(dt, ts);
      lane.beginStep();
      eventCount = physics.step(dt);
      consumeEvents(eventCount);
    } else {
      // Arena: no streamed slots to damage — keep the lane dark and drain.
      physics.clearFields();
      if (physics.aliveCount()) physics.step(dt);
    }
    updateShocks(dt);   // worm#219: meteor shockwave rings animate in both modes

    // ---- write instances (compacted; life-fade shrink in the last quarter) --
    let n = 0;
    for (let i = 0; i < DEBRIS_MAX; i++) {
      const s = physics.readSlot(i, slotOut);
      if (!s) continue;
      const fade = Math.min(1, s.life / (s.maxLife * 0.25));
      const sc = s.size * (0.4 + 0.6 * fade);
      dummy.position.set(s.x, s.y, s.z);
      dummy.rotation.set(s.rot * 0.7, s.rot, s.rot * 0.4);
      dummy.scale.set(sc, sc * (s.kind === DK_RUBBLE ? 0.8 : 1), sc);
      dummy.updateMatrix();
      mesh.setMatrixAt(n, dummy.matrix);
      tmpColor.setRGB(s.r, s.g, s.b);
      mesh.setColorAt(n, tmpColor);
      n++;
    }
    mesh.count = n;
    if (n) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  function debug() {
    const snap = physics.snapshot();
    return {
      ...snap,
      weather: game.env.weather,
      profile: !!WEATHER_PROFILES[game.env.weather],
      sandbox: !!game.sandbox,
      reduced: reducedMotion(),
      lane: lane.snapshot(),
      stats: { ...stats },
      // worm#219 coupling mirrors: twister-driven vortices active this
      // frame + roof rips + direct meteor writes + live shockwaves.
      twisterVortices: lastTwistCount,
      tornadoCoupled: lastTwistCount > 0,
      ripper: ripper.debug(),
      shocksAlive: shocks.reduce((a, s) => a + (s.alive ? 1 : 0), 0),
      digest: physics.digest(),
    };
  }

  function dispose() {
    scene.remove(mesh);
    mesh.dispose();
    mat.dispose();
    for (const s of shocks) { scene.remove(s.mesh); s.mesh.visible = false; }
    for (const m of shockMats) m.dispose();
    if (shockGeo !== box && typeof shockGeo.dispose === "function") shockGeo.dispose();
  }

  return { update, reset: hardReset, meteorImpact, wormImpact, weatherStrike, oceanImpact, attachTornadoField, debug, dispose, physics, lane, mats: [mat, ...shockMats], mesh };
}