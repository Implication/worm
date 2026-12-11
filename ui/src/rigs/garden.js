// Zen GARDEN living layer (worm#55) — the garden's per-frame animation rig.
//
// The streamed window (renderer.js) draws the STATIC garden kit: torii,
// ishidoro stone lanterns, sakura/maple/bonsai canopies, taiko bridges,
// raked sand, stepping stones, moss mounds, and the water slabs. What this
// rig adds is everything that must MOVE with the weather:
//   - koi circling the koi ponds (orange/white on dark water; glowing on
//     clear nights),
//   - rain ripples spreading across the ponds (storm = chop),
//   - bamboo swaying in the wind (storm gusts bend the groves),
//   - lantern flames that breathe, burn warmer when wet, and flicker in a
//     storm,
//   - snow settling on lantern caps, torii beams and bridge rails,
//   - sakura petals drifting as the signature particle,
//   - fireflies over clear nights,
//   - the pond itself glowing as an ambient light source after dark.
//
// Gating mirrors the citylife contract: the layer mounts ONLY when the
// theme is GARDEN and the resolved architecture carries `garden: { style:
// "zen" }` — zero bleed into CYBER/MATRIX/ARCADE/DEFAULT (worm#93 lesson).
// All pools are persistent InstancedMeshes; update() is allocation-free.
// Focus follows cam.target exactly like the weather rig (issue #57), so the
// garden lives wherever the camera looks in the streamed world.

import { effectiveWeather } from "../data.js";

export function createGardenRig(THREE, ctx) {
  const { box, dummy, scene, game, tmpColor, cam, tune, anchors, arenaAnchors } = ctx;

  // --- geometries: crisp voxel world kit + circular water ripples ----------
  const rippleGeo = new THREE.RingGeometry(0.42, 0.50, 20);
  rippleGeo.rotateX(-Math.PI / 2);

  // --- pools ---------------------------------------------------------------
  const matKoi = new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0.06 });
  const matRipple = new THREE.MeshBasicMaterial({ fog: false, toneMapped: false, transparent: true, opacity: 0.72, side: THREE.DoubleSide });
  const matBamboo = new THREE.MeshStandardMaterial({ roughness: 0.72, metalness: 0.02 });
  const matFlame = new THREE.MeshBasicMaterial({ fog: false, toneMapped: false });
  const matCap = new THREE.MeshStandardMaterial({ color: "#f4f8fb", roughness: 0.88 });
  const matPetal = new THREE.MeshStandardMaterial({ roughness: 0.72, metalness: 0 });
  const matFly = new THREE.MeshBasicMaterial({ fog: false, toneMapped: false });
  const matLife = new THREE.MeshStandardMaterial({ roughness: 0.58, metalness: 0.06 });

  const KOI_MAX = 32;          // 2 instances each: body + tail
  const RIPPLE_MAX = 24;
  const BAMBOO_MAX = 360;
  const FLAME_MAX = 128;
  const CAP_MAX = 512;
  const PETAL_MAX = 160;
  const FLY_MAX = 40;
  const FROG_MAX = 14;         // 3 parts each: body + left eye + right eye
  const DRAGONFLY_MAX = 10;    // 3 parts each: body + 2 wings
  const BIRD_MAX = 8;          // 3 parts each: body + 2 wings
  const VISITOR_MAX = 8;       // 5 parts each: kimono, obi, head, hair, rain wagasa parasol
  const LIFE_MAX = FROG_MAX * 3 + DRAGONFLY_MAX * 3 + BIRD_MAX * 3 + VISITOR_MAX * 5;

  const koi = new THREE.InstancedMesh(box, matKoi, KOI_MAX * 2);
  const ripples = new THREE.InstancedMesh(rippleGeo, matRipple, RIPPLE_MAX);
  const bamboo = new THREE.InstancedMesh(box, matBamboo, BAMBOO_MAX);
  const flames = new THREE.InstancedMesh(box, matFlame, FLAME_MAX);
  const caps = new THREE.InstancedMesh(box, matCap, CAP_MAX);
  const petals = new THREE.InstancedMesh(box, matPetal, PETAL_MAX);
  const flies = new THREE.InstancedMesh(box, matFly, FLY_MAX);
  const wildlife = new THREE.InstancedMesh(box, matLife, LIFE_MAX);
  for (const m of [koi, ripples, bamboo, flames, caps, petals, flies, wildlife]) {
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.frustumCulled = false;
    m.count = 0;
    scene.add(m);
  }

  const KOI_COL = ["#f97316", "#f8fafc", "#ef4444", "#fbbf24", "#fb923c"];
  const PETAL_COL = ["#f9a8d4", "#fbcfe8", "#fda4af"];
  const KIMONO_COL = ["#2b4560", "#7c2d3e", "#355c4c", "#4c3b66", "#8c5230", "#2f5259"];
  const OBI_COL = ["#e8b85a", "#f9a8d4", "#d94336", "#f8fafc", "#fbbf24", "#e2e8f0"];
  const PARASOL_COL = ["#d94336", "#f6efe4", "#3b6e5c", "#f48fb1"];
  // Arena estate strolling routes (visitors walk in through the 4 gates and
  // along the estate veranda, torii, sand garden, and koi pond promenade).
  const ARENA_PATHS = [
    [20.2, 0.0, 12.6, 0.0],     // entering East security gate & Torii
    [13.0, 1.0, 10.2, 9.6],     // strolling east path toward koi pond
    [-20.4, 0.0, -12.6, 0.0],   // entering West security gate
    [-9.6, 17.6, -9.6, 11.4],   // entering South security gate into sand garden
    [-6.0, -9.2, 4.8, -9.2],    // strolling along north estate veranda
    [14.0, -17.4, 13.4, -10.8], // entering North-East security gate by bamboo
  ];

  // --- eased state ---------------------------------------------------------
  let snowCover = 0;           // 0..1 buildup, eases toward weather target
  let tSec = 0;                // rig-local clock (seconds)
  const stats = { on: false, koi: 0, ripples: 0, bamboo: 0, flames: 0, caps: 0, petals: 0, flies: 0, frogs: 0, birds: 0, people: 0, wildlife: 0, cover: 0, trees: 0, lanterns: 0 };

  function hideAll() {
    koi.count = ripples.count = bamboo.count = flames.count = caps.count = petals.count = flies.count = wildlife.count = 0;
    stats.on = false; stats.koi = stats.ripples = stats.bamboo = stats.flames = stats.caps = stats.petals = stats.flies = stats.frogs = stats.birds = stats.people = stats.wildlife = 0;
  }

  function update(dt, ts) {
    tSec += dt;
    const w = effectiveWeather(game.env.theme, game.env.weather);
    const sandboxOn = game.sandbox && game.env.theme === "GARDEN" &&
      !!(game.arch && game.arch.garden && game.arch.garden.style === "zen");
    const arenaOn = !game.sandbox && game.env.theme === "GARDEN" && !!arenaAnchors;
    const active = sandboxOn ? anchors : arenaOn ? arenaAnchors : null;
    if (!active) {
      hideAll();
      // Snow eases out even while hidden so re-entry never pops.
      snowCover += (0 - snowCover) * Math.min(1, dt * 0.6);
      return;
    }
    stats.on = true;

    // Worm-independent focus: camera target in sandbox, board center in arena.
    const fx = game.sandbox ? cam.target.x : 0;
    const fz = game.sandbox ? cam.target.z : 0;
    const weather = game.env.weather;
    const wet = w.residue === "wet";
    const night = weather === "CLEAR" || weather === "FIREFLIES";
    const storm = weather === "STORM";
    const windy = (w.wind || 0) + (storm ? 1.2 : 0);

    // Snow buildup eases toward the registry target (tuner override rides on
    // top, same contract as the citylife rig).
    const target = tune && tune.snowCover != null ? tune.snowCover : (w.snowCover || 0);
    snowCover += (target - snowCover) * Math.min(1, dt * 0.5);

    // --- koi ----------------------------------------------------------------
    // Each fish circles a home pond cell on a Lissajous ellipse; sits cleanly
    // above the opaque water slab surface in both Sandbox and Arena.
    let ki = 0;
    const wN = active.waters.n;
    const koiGlow = night ? 1.45 : wet ? 1.15 : 1.05;
    const surfOff = game.sandbox ? 0.115 : 0.025;
    if (wN > 0) {
      const koiWant = Math.min(KOI_MAX, game.sandbox ? KOI_MAX : Math.max(10, wN));
      for (let i = 0; i < koiWant; i++) {
        const a = active.waters[(i * 7 + 3) % wN];
        const dx = a.x - fx, dz = a.z - fz;
        if (dx * dx + dz * dz > 900) continue;               // 30-cell cull
        const ph = i * 2.399963;                              // golden-angle spread
        const sp = 0.24 + (i % 5) * 0.045 + (storm ? 0.2 : 0);
        const rx = (game.sandbox ? 0.55 : 0.65) + (i % 3) * (game.sandbox ? 0.35 : 0.28);
        const rz = (game.sandbox ? 0.45 : 0.45) + ((i + 1) % 3) * (game.sandbox ? 0.30 : 0.22);
        const px = a.x + Math.cos(tSec * sp + ph) * rx;
        const pz = a.z + Math.sin(tSec * sp * 1.31 + ph) * rz;
        const heading = Math.atan2(-Math.sin(tSec * sp + ph) * rx * sp,
          Math.cos(tSec * sp * 1.31 + ph) * rz * sp * 1.31);
        const y = a.gy + surfOff + 0.045;
        // body — yaw faces the swim direction (velocity = d/dt of the ellipse)
        dummy.position.set(px, y, pz);
        dummy.rotation.set(0, heading, 0);
        dummy.scale.set(0.25, 0.10, 0.54);
        dummy.updateMatrix();
        koi.setMatrixAt(ki * 2, dummy.matrix);
        tmpColor.set(KOI_COL[i % KOI_COL.length]).multiplyScalar(koiGlow);
        koi.setColorAt(ki * 2, tmpColor);
        // tail (trailing fin behind the body, wags with the swim)
        dummy.position.set(
          px - Math.sin(heading) * 0.31 + Math.sin(tSec * 6 + ph) * 0.05,
          y, pz - Math.cos(heading) * 0.31);
        dummy.rotation.set(0, heading + Math.sin(tSec * 6 + ph) * 0.55, 0);
        dummy.scale.set(0.12, 0.08, 0.20);
        dummy.updateMatrix();
        koi.setMatrixAt(ki * 2 + 1, dummy.matrix);
        tmpColor.set(i % 3 === 0 ? "#f8fafc" : KOI_COL[i % KOI_COL.length]).multiplyScalar(koiGlow);
        koi.setColorAt(ki * 2 + 1, tmpColor);
        ki++;
      }
    }
    koi.count = ki * 2;
    if (koi.instanceColor) koi.instanceColor.needsUpdate = true;
    koi.instanceMatrix.needsUpdate = true;
    stats.koi = ki;

    // --- rain ripples / pond chop -------------------------------------------
    // Stateless: ripple k lives on water anchor k, its life is a function of
    // the clock. Rain rate scales the active count; storms speed everything
    // up (chop) and widen the rings.
    let ri = 0;
    if (w.rain > 0 && wN > 0) {
      const want = Math.min(RIPPLE_MAX, Math.round(w.rain * (storm ? 20 : 13)));
      const speed = storm ? 1.9 : 1.0;
      const maxR = storm ? 1.15 : 0.85;
      for (let k = 0; k < want; k++) {
        const a = active.waters[(k * 13 + 5) % wN];
        const dx = a.x - fx, dz = a.z - fz;
        if (dx * dx + dz * dz > 784) continue;             // 28-cell cull
        const life = (tSec * speed * 0.85 + k * 0.618) % 1;
        const r = 0.18 + life * maxR * 1.15;
        dummy.position.set(a.x, a.gy + surfOff + 0.015, a.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(r, 1, r);
        dummy.updateMatrix();
        ripples.setMatrixAt(ri, dummy.matrix);
        // Fade: bright circular ring at birth, dissolving into the pond water.
        tmpColor.set("#b4daf2").lerp(WATER_COL, life * 0.92);
        ripples.setColorAt(ri, tmpColor);
        ri++;
      }
    }
    ripples.count = ri;
    if (ripples.instanceColor) ripples.instanceColor.needsUpdate = true;
    ripples.instanceMatrix.needsUpdate = true;
    stats.ripples = ri;

    // --- bamboo sway ---------------------------------------------------------
    // Groves bend with wind; storm gusts add a faster secondary oscillation.
    let bi = 0;
    const windAmp = 0.014 + windy * 0.022;
    for (let n = 0; n < active.bamboos.n && bi < BAMBOO_MAX; n++) {
      const a = active.bamboos[n];
      const dx = a.x - fx, dz = a.z - fz;
      if (dx * dx + dz * dz > 1024) continue;              // 32-cell cull
      const stalks = a.stalks;
      for (let s = 0; s < stalks; s++) {
        if (bi >= BAMBOO_MAX) break;
        const ph = a.phase + s * 1.9;
        const sway = Math.sin(tSec * (1.1 + windy * 0.35) + ph) * windAmp +
          (storm ? Math.sin(tSec * 3.1 + ph * 2) * 0.028 : 0);
        const h = a.h * (0.82 + ((s * 37 + a.phase * 11) % 17) / 100 * 0.36);
        dummy.position.set(a.x + a.ox[s], a.gy + h / 2, a.z + a.oz[s]);
        dummy.rotation.set(sway * 0.7, 0, sway);
        dummy.scale.set(0.085, h, 0.085);
        dummy.updateMatrix();
        bamboo.setMatrixAt(bi, dummy.matrix);
        tmpColor.set(BAMBOO_COL[(s + (a.phase | 0)) % BAMBOO_COL.length]);
        if (snowCover > 0.05) tmpColor.lerp(SNOW_COL, snowCover * 0.25);
        bamboo.setColorAt(bi, tmpColor);
        bi++;
      }
    }
    bamboo.count = bi;
    if (bamboo.instanceColor) bamboo.instanceColor.needsUpdate = true;
    bamboo.instanceMatrix.needsUpdate = true;
    stats.bamboo = bi;

    // --- lantern flames -------------------------------------------------------
    // The flame box sits in the lantern's fire chamber (renderer stores the
    // exact flame position). Breathing baseline; wet weather burns hotter and
    // brighter; storms flicker with dropouts; clear nights glow warm and calm.
    let fi = 0;
    for (let n = 0; n < active.lanterns.n && fi < FLAME_MAX; n++) {
      const a = active.lanterns[n];
      const dx = a.x - fx, dz = a.z - fz;
      if (dx * dx + dz * dz > 1156) continue;              // 34-cell cull
      let col = "#ffb454", inten = 1;
      if (night) { col = "#ffcf7d"; inten = 1.15; }
      else if (wet) { col = "#ff9d3c"; inten = 1.25; }
      if (storm) {
        const f = Math.sin(tSec * 17 + a.phase * 31) * Math.sin(tSec * 7.3 + a.phase);
        inten *= 0.72 + 0.28 * f;
        if (f < -0.86) inten *= 0.35;                      // occasional gutter
      } else {
        inten *= 0.92 + 0.08 * Math.sin(tSec * 2.2 + a.phase * 7);
      }
      dummy.position.set(a.fx, a.fy, a.fz);
      dummy.rotation.set(0, 0, 0);
      const s = 0.17 * inten;
      dummy.scale.set(s, s * 1.15, s);
      dummy.updateMatrix();
      flames.setMatrixAt(fi, dummy.matrix);
      tmpColor.set(col).multiplyScalar(Math.max(0.3, inten));
      flames.setColorAt(fi, tmpColor);
      fi++;
    }
    flames.count = fi;
    if (flames.instanceColor) flames.instanceColor.needsUpdate = true;
    flames.instanceMatrix.needsUpdate = true;
    stats.flames = fi;

    // --- snow caps -------------------------------------------------------------
    // Lantern kasa, torii kasagi beams and bridge rails collect snow as
    // snowCover eases up (worm#55: "white on bridge rails + lantern caps").
    let ci = 0;
    if (snowCover > 0.02) {
      const cv = Math.min(1, snowCover);
      for (let n = 0; n < active.lanterns.n && ci < CAP_MAX; n++) {
        const a = active.lanterns[n];
        const dx = a.x - fx, dz = a.z - fz;
        if (dx * dx + dz * dz > 1156) continue;
        dummy.position.set(a.x, a.capY + 0.045, a.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(0.46, 0.07 * cv + 0.015, 0.46);
        dummy.updateMatrix();
        caps.setMatrixAt(ci++, dummy.matrix);
      }
      for (let n = 0; n < active.torii.n && ci < CAP_MAX; n++) {
        const a = active.torii[n];
        const dx = a.x - fx, dz = a.z - fz;
        if (dx * dx + dz * dz > 1156) continue;
        dummy.position.set(a.x, a.beamY + 0.05, a.z);
        dummy.rotation.set(0, a.axis === 0 ? 0 : Math.PI / 2, 0);
        dummy.scale.set(a.span + 0.34, 0.06 * cv + 0.012, 0.24);
        dummy.updateMatrix();
        caps.setMatrixAt(ci++, dummy.matrix);
      }
      for (let n = 0; n < active.bridges.n && ci < CAP_MAX; n++) {
        const a = active.bridges[n];
        const dx = a.x - fx, dz = a.z - fz;
        if (dx * dx + dz * dz > 784) continue;
        for (let r = 0; r < 2 && ci < CAP_MAX; r++) {
          const off = r === 0 ? -0.34 : 0.34;
          dummy.position.set(
            a.x + (a.axis === 0 ? 0 : off), a.gy + 0.62, a.z + (a.axis === 0 ? off : 0));
          dummy.rotation.set(0, a.axis === 0 ? 0 : Math.PI / 2, 0);
          dummy.scale.set(a.axis === 0 ? 0.9 : 0.07, 0.06 * cv + 0.012, a.axis === 0 ? 0.07 : 0.9);
          dummy.updateMatrix();
          caps.setMatrixAt(ci++, dummy.matrix);
        }
      }
      // Pagoda eave snow — five tiers per landmark. The tier formula mirrors
      // writeTowerKits (segH * (0.5 + 0.5*taper), setback 1 - k*0.16, eave
      // overhang 1.32) so the caps land exactly on the drawn eaves.
      for (let n = 0; n < active.pagodas.n && ci < CAP_MAX; n++) {
        const a = active.pagodas[n];
        const dx = a.x - fx, dz = a.z - fz;
        if (dx * dx + dz * dz > 1600) continue;            // 40-cell cull (landmark)
        const segH = a.h / 5;
        let topY = a.gy;
        for (let k = 0; k < 5 && ci < CAP_MAX; k++) {
          const h = Math.max(0.18, segH * (0.5 + 0.5 * a.taper));
          const setback = 1 - k * 0.16;
          const eW = Math.max(0.14, a.fw * setback * (0.62 + 0.38 * a.taper)) * 1.32;
          const eD = Math.max(0.14, a.fh * setback * (0.62 + 0.38 * a.taper)) * 1.32;
          dummy.position.set(a.x, topY + h + 0.06, a.z);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(eW, 0.07 * cv + 0.01, eD);
          dummy.updateMatrix();
          caps.setMatrixAt(ci++, dummy.matrix);
          topY += h;
        }
      }
    }
    caps.count = ci;
    caps.instanceMatrix.needsUpdate = true;
    stats.caps = ci;

    // --- sakura petals -----------------------------------------------------------
    // Signature particle: focus-relative closed-form drift so petals always
    // surround the camera without per-petal spawn state. Density follows the
    // weather — PETALS weather is the full blizzard of pink, snow kills them.
    const dens = weather === "PETALS" ? 1 : weather === "RAIN" ? 0.5 :
      weather === "CLEAR" ? 0.38 : weather === "FOG" || weather === "WETFOG" ? 0.3 :
      storm ? 0.16 : 0;
    const pWant = Math.round(PETAL_MAX * dens);
    const span = 26;
    for (let i = 0; i < pWant; i++) {
      const ph = i * 0.6180339887;
      // Deterministic home offset inside a focus-centered box, wrapped so the
      // drift always surrounds the camera without spawn state.
      let ox = ((i * 2654435761 % 1000) / 1000 - 0.5) * span + Math.sin(tSec * 0.7 + ph * 9) * 1.6;
      let oz = ((i * 40503 % 1000) / 1000 - 0.5) * span + Math.cos(tSec * 0.6 + ph * 7) * 1.4;
      ox = ((ox % span) + span * 1.5) % span - span / 2;
      oz = ((oz % span) + span * 1.5) % span - span / 2;
      const py = 8.5 - ((tSec * (0.55 + (i % 5) * 0.14) + ph * 14) % 9);
      dummy.position.set(fx + ox, py, fz + oz);
      dummy.rotation.set(ph * 5 + tSec * 1.4, ph * 3, ph * 7 + tSec * 0.9);
      dummy.scale.set(0.055, 0.02, 0.075);
      dummy.updateMatrix();
      petals.setMatrixAt(i, dummy.matrix);
      tmpColor.set(PETAL_COL[i % PETAL_COL.length]);
      petals.setColorAt(i, tmpColor);
    }
    petals.count = pWant;
    if (petals.instanceColor) petals.instanceColor.needsUpdate = true;
    petals.instanceMatrix.needsUpdate = true;
    stats.petals = pWant;

    // --- fireflies -----------------------------------------------------------------
    // Clear nights (and the FIREFLIES profile): slow orbits around trees and
    // lanterns, hard on/off blink, warm yellow-green. Two-pass hosts: trees
    // first, lanterns as fallback — a window whose trees all sit beyond the
    // cull radius still gets fireflies from its lanterns (allocation-free).
    const flyOn = night || weather === "FIREFLIES";
    let li = 0;
    stats.trees = active.trees.n;
    stats.lanterns = active.lanterns.n;
    if (flyOn) {
      for (let pass = 0; pass < 2 && li === 0; pass++) {
        const hosts = pass === 0 ? active.trees : active.lanterns;
        for (let i = 0; i < FLY_MAX && li < FLY_MAX && hosts.n > 0; i++) {
          const a = hosts[i % hosts.n];
          const dx = a.x - fx, dz = a.z - fz;
          if (dx * dx + dz * dz > 900) continue;
          const ph = i * 1.87;
          const blink = Math.sin(tSec * (1.6 + (i % 4) * 0.5) + ph * 5);
          if (blink < -0.25) continue;                        // dark phase
          const orb = 0.5 + (i % 5) * 0.3;
          dummy.position.set(
            a.x + Math.cos(tSec * 0.5 + ph) * orb,
            a.gy + 0.7 + Math.sin(tSec * 0.9 + ph * 3) * 0.45,
            a.z + Math.sin(tSec * 0.42 + ph) * orb);
          dummy.rotation.set(0, 0, 0);
          const s = 0.045 * (0.6 + 0.4 * Math.max(0, blink));
          dummy.scale.set(s, s, s);
          dummy.updateMatrix();
          flies.setMatrixAt(li, dummy.matrix);
          tmpColor.set(i % 3 === 0 ? "#fde68a" : "#d9f99d").multiplyScalar(0.8 + 0.5 * Math.max(0, blink));
          flies.setColorAt(li, tmpColor);
          li++;
        }
      }
    }
    flies.count = li;
    if (flies.instanceColor) flies.instanceColor.needsUpdate = true;
    flies.instanceMatrix.needsUpdate = true;
    stats.flies = li;

    // --- independent garden life: hopping frogs, dragonflies, soaring birds,
    // and strolling kimono visitors (100% worm-independent, Arena + Sandbox).
    let wi = 0, frogCount = 0, birdCount = 0, peopleCount = 0;
    const calmWeather = !storm && weather !== "SNOW" && weather !== "SNOWSTORM";
    const needParasol = wet || weather === "SNOW" || weather === "SNOWSTORM";

    // 1. Hopping garden frogs: mostly around the mossy garden (near trees &
    // stone lanterns), with only a couple by the pond so the koi fish stand out.
    if (weather !== "SNOW" && weather !== "SNOWSTORM") {
      const placeFrog = (ax, az, gy, i, radiusBase) => {
        const dx = ax - fx, dz = az - fz;
        if (dx * dx + dz * dz > 784) return false;
        const ph = i * 1.93;
        const cycle = (tSec * 0.85 + ph) % 2.1; // 1.4s sit, 0.7s lively hop
        const hopIdx = Math.floor((tSec * 0.85 + ph) / 2.1);
        const hopU = cycle > 1.4 ? (cycle - 1.4) / 0.7 : 0;
        const a0 = ((hopIdx * 137 + i * 31) % 360) * 0.01745;
        const a1 = (((hopIdx + 1) * 137 + i * 31) % 360) * 0.01745;
        const r0 = radiusBase + (i % 3) * 0.35;
        const x0 = ax + Math.cos(a0) * r0, z0 = az + Math.sin(a0) * r0;
        const x1 = ax + Math.cos(a1) * r0, z1 = az + Math.sin(a1) * r0;
        const px = x0 + (x1 - x0) * hopU;
        const pz = z0 + (z1 - z0) * hopU;
        const hopY = hopU > 0 ? 4 * hopU * (1 - hopU) * 0.82 : 0;
        const yaw = Math.atan2(x1 - x0, z1 - z0);
        const baseY = gy + 0.13 + hopY;
        dummy.position.set(px, baseY, pz);
        dummy.rotation.set(hopU > 0 ? -0.28 : 0, yaw, 0);
        dummy.scale.set(0.36, 0.22, 0.40);
        dummy.updateMatrix();
        wildlife.setMatrixAt(wi, dummy.matrix);
        tmpColor.set(i % 2 === 0 ? "#4ade80" : "#22c55e");
        wildlife.setColorAt(wi++, tmpColor);
        const fwdX = Math.sin(yaw) * 0.12, fwdZ = Math.cos(yaw) * 0.12;
        const rgtX = Math.cos(yaw) * 0.11, rgtZ = -Math.sin(yaw) * 0.11;
        for (const side of [-1, 1]) {
          dummy.position.set(px + fwdX + rgtX * side, baseY + 0.14, pz + fwdZ + rgtZ * side);
          dummy.rotation.set(0, yaw, 0);
          dummy.scale.set(0.11, 0.11, 0.11);
          dummy.updateMatrix();
          wildlife.setMatrixAt(wi, dummy.matrix);
          tmpColor.set("#f8fafc");
          wildlife.setColorAt(wi++, tmpColor);
        }
        return true;
      };
      // Only 2–3 frogs at the pond so the koi remain the focal point
      const pondWant = wN > 0 ? Math.min(2, wN) : 0;
      for (let i = 0; i < pondWant && wi + 3 <= LIFE_MAX; i++) {
        const a = active.waters[(i * 7 + 1) % wN];
        if (placeFrog(a.x, a.z, a.gy + surfOff, i, 0.55)) frogCount++;
      }
      // Remaining frogs hop around the mossy garden near trees & stone lanterns
      const gardenWant = FROG_MAX - pondWant;
      const tN = active.trees.n, lN = active.lanterns.n;
      for (let i = 0; i < gardenWant && wi + 3 <= LIFE_MAX; i++) {
        const useLantern = (i % 3 === 0 && lN > 0) || tN === 0;
        const host = useLantern
          ? (lN > 0 ? active.lanterns[(i * 2) % lN] : null)
          : (tN > 0 ? active.trees[(i * 3 + 1) % tN] : null);
        if (!host) continue;
        if (placeFrog(host.x, host.z, host.gy, pondWant + i, 1.05)) frogCount++;
      }
    }

    // 2. Darting dragonflies over ponds & lotus pads
    if (calmWeather && wN > 0) {
      const dfWant = Math.min(DRAGONFLY_MAX, Math.max(5, wN));
      for (let i = 0; i < dfWant && wi + 3 <= LIFE_MAX; i++) {
        const a = active.waters[(i * 5 + 1) % wN];
        const dx = a.x - fx, dz = a.z - fz;
        if (dx * dx + dz * dz > 784) continue;
        const ph = i * 2.13;
        const segT = tSec * (0.75 + (i % 3) * 0.18) + ph;
        const px = a.x + Math.cos(segT * 0.65) * 1.15;
        const pz = a.z + Math.sin(segT * 0.92 + ph) * 0.95;
        const py = a.gy + 0.58 + Math.sin(tSec * 2.6 + ph) * 0.16;
        const yaw = Math.atan2(-Math.sin(segT * 0.65) * 0.65, Math.cos(segT * 0.92 + ph) * 0.92);
        const flap = Math.sin(tSec * 28 + ph) * 0.42;
        dummy.position.set(px, py, pz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(0.05, 0.05, 0.30);
        dummy.updateMatrix();
        wildlife.setMatrixAt(wi, dummy.matrix);
        tmpColor.set(i % 2 === 0 ? "#34d399" : "#38bdf8");
        wildlife.setColorAt(wi++, tmpColor);
        for (const side of [-1, 1]) {
          dummy.position.set(px + Math.cos(yaw) * side * 0.11, py + 0.03, pz - Math.sin(yaw) * side * 0.11);
          dummy.rotation.set(0, yaw, side * (0.25 + flap));
          dummy.scale.set(0.24, 0.016, 0.07);
          dummy.updateMatrix();
          wildlife.setMatrixAt(wi, dummy.matrix);
          tmpColor.set("#e2f5f0");
          wildlife.setColorAt(wi++, tmpColor);
        }
      }
    }

    // 3. Soaring voxel garden birds (cranes / swallows) circling overhead
    if (!storm) {
      for (let i = 0; i < BIRD_MAX && wi + 3 <= LIFE_MAX; i++) {
        const ph = i * 1.618;
        const sp = 0.24 + (i % 4) * 0.05;
        const rx = 10.5 + (i % 3) * 4.5;
        const rz = 8.5 + ((i + 1) % 3) * 4.0;
        const ang = tSec * sp + ph;
        const px = fx + Math.cos(ang) * rx;
        const pz = fz + Math.sin(ang * 1.25 + ph) * rz;
        const py = 5.6 + (i % 4) * 1.15 + Math.sin(tSec * 0.9 + ph) * 0.55;
        const yaw = Math.atan2(-Math.sin(ang) * rx * sp, Math.cos(ang * 1.25 + ph) * rz * sp * 1.25);
        const flap = Math.sin(tSec * (5.5 + (i % 3)) + ph * 4) * 0.55;
        const isCrane = i % 3 === 0;
        const bodyCol = isCrane ? "#f8fafc" : "#3b4754";
        const wingCol = isCrane ? "#e2e8f0" : "#526273";
        dummy.position.set(px, py, pz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(isCrane ? 0.14 : 0.10, isCrane ? 0.12 : 0.09, isCrane ? 0.44 : 0.28);
        dummy.updateMatrix();
        wildlife.setMatrixAt(wi, dummy.matrix);
        tmpColor.set(bodyCol);
        wildlife.setColorAt(wi++, tmpColor);
        for (const side of [-1, 1]) {
          const wLen = isCrane ? 0.42 : 0.26;
          dummy.position.set(px + Math.cos(yaw) * side * (wLen * 0.52), py + 0.02 + Math.sin(flap) * 0.08, pz - Math.sin(yaw) * side * (wLen * 0.52));
          dummy.rotation.set(0, yaw, side * flap);
          dummy.scale.set(wLen, 0.03, isCrane ? 0.16 : 0.11);
          dummy.updateMatrix();
          wildlife.setMatrixAt(wi, dummy.matrix);
          tmpColor.set(wingCol);
          wildlife.setColorAt(wi++, tmpColor);
        }
        birdCount++;
      }
    }

    // 4. Strolling estate visitors in traditional kimono / yukata (with rain wagasa)
    const vCount = game.sandbox
      ? Math.min(VISITOR_MAX, active.lanterns.n > 0 ? Math.min(6, active.lanterns.n) : 0)
      : ARENA_PATHS.length;
    for (let i = 0; i < vCount && wi + 5 <= LIFE_MAX; i++) {
      let px, pz, py, yaw;
      if (!game.sandbox) {
        const [x0, z0, x1, z1] = ARENA_PATHS[i];
        const ph = i * 1.37;
        const cyc = (tSec * 0.11 + ph) % 2;
        const u = cyc <= 1 ? cyc : 2 - cyc;
        const dir = cyc <= 1 ? 1 : -1;
        px = x0 + (x1 - x0) * u;
        pz = z0 + (z1 - z0) * u;
        py = -0.5;
        yaw = Math.atan2((x1 - x0) * dir, (z1 - z0) * dir);
      } else {
        const a = active.lanterns[(i * 3) % active.lanterns.n];
        const dx = a.x - fx, dz = a.z - fz;
        if (dx * dx + dz * dz > 900) continue;
        const ph = i * 2.1;
        const ang = tSec * 0.34 + ph;
        const rad = 1.6 + (i % 3) * 0.7;
        px = a.x + Math.cos(ang) * rad;
        pz = a.z + Math.sin(ang) * rad;
        py = a.gy;
        yaw = Math.atan2(-Math.sin(ang), Math.cos(ang));
      }
      const stepBob = Math.abs(Math.sin(tSec * 5.2 + i * 2.3)) * 0.045;
      // Kimono robe body
      dummy.position.set(px, py + 0.34 + stepBob, pz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(0.28, 0.64, 0.24);
      dummy.updateMatrix();
      wildlife.setMatrixAt(wi, dummy.matrix);
      tmpColor.set(KIMONO_COL[i % KIMONO_COL.length]);
      wildlife.setColorAt(wi++, tmpColor);
      // Obi waist sash
      dummy.position.set(px, py + 0.36 + stepBob, pz);
      dummy.scale.set(0.30, 0.12, 0.26);
      dummy.updateMatrix();
      wildlife.setMatrixAt(wi, dummy.matrix);
      tmpColor.set(OBI_COL[i % OBI_COL.length]);
      wildlife.setColorAt(wi++, tmpColor);
      // Head
      dummy.position.set(px, py + 0.78 + stepBob, pz);
      dummy.scale.set(0.22, 0.22, 0.22);
      dummy.updateMatrix();
      wildlife.setMatrixAt(wi, dummy.matrix);
      tmpColor.set("#f3d2b3");
      wildlife.setColorAt(wi++, tmpColor);
      // Dark hair cap / bun
      dummy.position.set(px, py + 0.90 + stepBob, pz);
      dummy.scale.set(0.24, 0.10, 0.24);
      dummy.updateMatrix();
      wildlife.setMatrixAt(wi, dummy.matrix);
      tmpColor.set("#1f1b18");
      wildlife.setColorAt(wi++, tmpColor);
      // Traditional wagasa paper parasol in rain/snow
      if (needParasol) {
        dummy.position.set(px + 0.06, py + 1.10 + stepBob, pz);
        dummy.rotation.set(0.12, yaw, 0.10);
        dummy.scale.set(0.68, 0.08, 0.68);
        dummy.updateMatrix();
        wildlife.setMatrixAt(wi, dummy.matrix);
        tmpColor.set(PARASOL_COL[i % PARASOL_COL.length]);
        wildlife.setColorAt(wi++, tmpColor);
      }
      peopleCount++;
    }

    wildlife.count = wi;
    if (wildlife.instanceColor) wildlife.instanceColor.needsUpdate = true;
    wildlife.instanceMatrix.needsUpdate = true;
    stats.frogs = frogCount;
    stats.birds = birdCount;
    stats.people = peopleCount;
    stats.wildlife = wi;

    // --- pond as ambient light ---------------------------------------------------
    // The koi pond is the garden's light show after dark: emissive water lifts
    // on clear/firefly nights, mirrors the sky when wet, keeps a faint glow
    // otherwise. Storms darken it under the chop.
    const mw = ctx.matWater;
    if (mw) {
      const eT = night ? 0.6 : wet ? 0.34 : storm ? 0.18 : 0.24;
      mw.emissiveIntensity += (eT - mw.emissiveIntensity) * Math.min(1, dt * 2);
      const rT = wet ? 0.08 : 0.18;
      mw.roughness += (rT - mw.roughness) * Math.min(1, dt * 2);
    }

    stats.cover = +snowCover.toFixed(3);
  }

  const WATER_COL = new THREE.Color("#16324a");
  const SNOW_COL = new THREE.Color("#eef4f8");
  const BAMBOO_COL = ["#4d7c3a", "#5f8f42", "#6a994e"];

  return {
    update,
    debug: () => ({ ...stats }),
    mats: [matKoi, matRipple, matBamboo, matFlame, matCap, matPetal, matFly, matLife],
    meshes: { koi, ripples, bamboo, flames, caps, petals, flies, wildlife },
  };
}