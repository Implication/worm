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

import { WEATHER_REGISTRY } from "../data.js";

export function createGardenRig(THREE, ctx) {
  const { box, dummy, scene, game, tmpColor, cam, tune, anchors } = ctx;

  // --- pools ---------------------------------------------------------------
  const matKoi = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.05 });
  const matRipple = new THREE.MeshBasicMaterial({ fog: false, toneMapped: false });
  const matBamboo = new THREE.MeshStandardMaterial({ roughness: 0.72, metalness: 0.02 });
  const matFlame = new THREE.MeshBasicMaterial({ fog: false, toneMapped: false });
  const matCap = new THREE.MeshStandardMaterial({ color: "#f4f8fb", roughness: 0.9 });
  const matPetal = new THREE.MeshStandardMaterial({ roughness: 0.75, metalness: 0 });
  const matFly = new THREE.MeshBasicMaterial({ fog: false, toneMapped: false });

  const KOI_MAX = 24;          // 2 instances each: body + tail
  const RIPPLE_MAX = 20;
  const BAMBOO_MAX = 320;
  const FLAME_MAX = 128;
  const CAP_MAX = 512;
  const PETAL_MAX = 140;
  const FLY_MAX = 36;

  const koi = new THREE.InstancedMesh(box, matKoi, KOI_MAX * 2);
  const ripples = new THREE.InstancedMesh(box, matRipple, RIPPLE_MAX);
  const bamboo = new THREE.InstancedMesh(box, matBamboo, BAMBOO_MAX);
  const flames = new THREE.InstancedMesh(box, matFlame, FLAME_MAX);
  const caps = new THREE.InstancedMesh(box, matCap, CAP_MAX);
  const petals = new THREE.InstancedMesh(box, matPetal, PETAL_MAX);
  const flies = new THREE.InstancedMesh(box, matFly, FLY_MAX);
  for (const m of [koi, ripples, bamboo, flames, caps, petals, flies]) {
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.frustumCulled = false;
    m.count = 0;
    scene.add(m);
  }

  const KOI_COL = ["#fb923c", "#f8fafc", "#fb923c", "#fda4af"];
  const PETAL_COL = ["#f9a8d4", "#fbcfe8", "#fda4af"];

  // --- eased state ---------------------------------------------------------
  let snowCover = 0;           // 0..1 buildup, eases toward weather target
  let tSec = 0;                // rig-local clock (seconds)
  const stats = { on: false, koi: 0, ripples: 0, bamboo: 0, flames: 0, caps: 0, petals: 0, flies: 0, cover: 0, trees: 0, lanterns: 0 };

  function hideAll() {
    koi.count = ripples.count = bamboo.count = flames.count = caps.count = petals.count = flies.count = 0;
    stats.on = false; stats.koi = stats.ripples = stats.bamboo = stats.flames = stats.caps = stats.petals = stats.flies = 0;
  }

  function update(dt, ts) {
    tSec += dt;
    const w = WEATHER_REGISTRY[game.env.weather] || WEATHER_REGISTRY.CLEAR;
    const on = game.sandbox && game.env.theme === "GARDEN" &&
      game.arch && game.arch.garden && game.arch.garden.style === "zen";
    if (!on || !anchors || !anchors.waters || anchors.waters.n === 0) {
      hideAll();
      // Snow eases out even while hidden so re-entry never pops.
      snowCover += (0 - snowCover) * Math.min(1, dt * 0.6);
      return;
    }
    stats.on = true;

    const fx = cam.target.x, fz = cam.target.z;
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
    // Each fish circles a home pond cell on a Lissajous ellipse; fish beyond
    // the culling radius hide. Clear nights brighten the scales (the pond is
    // the garden's ambient light show).
    let ki = 0;
    const wN = anchors.waters.n;
    const koiGlow = night ? 1.45 : wet ? 1.1 : 1;
    for (let i = 0; i < KOI_MAX; i++) {
      const a = anchors.waters[(i * 7 + 3) % wN];
      const dx = a.x - fx, dz = a.z - fz;
      if (dx * dx + dz * dz > 900) continue;               // 30-cell cull
      const ph = i * 2.399963;                              // golden-angle spread
      const sp = 0.24 + (i % 5) * 0.045 + (storm ? 0.2 : 0);
      const rx = 0.9 + (i % 3) * 0.55, rz = 0.7 + ((i + 1) % 3) * 0.5;
      const px = a.x + Math.cos(tSec * sp + ph) * rx;
      const pz = a.z + Math.sin(tSec * sp * 1.31 + ph) * rz;
      const heading = Math.atan2(-Math.sin(tSec * sp + ph) * rx * sp,
        Math.cos(tSec * sp * 1.31 + ph) * rz * sp * 1.31);
      const y = a.gy + 0.055;
      // body — yaw faces the swim direction (velocity = d/dt of the ellipse)
      dummy.position.set(px, y, pz);
      dummy.rotation.set(0, Math.atan2(-Math.sin(tSec * sp + ph) * rx * sp,
        Math.cos(tSec * sp * 1.31 + ph) * rz * sp * 1.31), 0);
      dummy.scale.set(0.16, 0.07, 0.34);
      dummy.updateMatrix();
      koi.setMatrixAt(ki * 2, dummy.matrix);
      tmpColor.set(KOI_COL[i % KOI_COL.length]).multiplyScalar(koiGlow);
      koi.setColorAt(ki * 2, tmpColor);
      // tail (small trailing fin behind the body, wags with the swim)
      dummy.position.set(
        px - Math.sin(heading) * 0.19 + Math.sin(tSec * 6 + ph) * 0.035,
        y, pz - Math.cos(heading) * 0.19);
      dummy.rotation.set(0, heading + Math.sin(tSec * 6 + ph) * 0.5, 0);
      dummy.scale.set(0.07, 0.05, 0.12);
      dummy.updateMatrix();
      koi.setMatrixAt(ki * 2 + 1, dummy.matrix);
      tmpColor.set(i % 3 === 0 ? "#f8fafc" : KOI_COL[i % KOI_COL.length]).multiplyScalar(koiGlow);
      koi.setColorAt(ki * 2 + 1, tmpColor);
      ki++;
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
    if (w.rain > 0) {
      const want = Math.min(RIPPLE_MAX, Math.round(w.rain * (storm ? 20 : 13)));
      const speed = storm ? 1.9 : 1.0;
      const maxR = storm ? 1.15 : 0.85;
      for (let k = 0; k < want; k++) {
        const a = anchors.waters[(k * 13 + 5) % wN];
        const dx = a.x - fx, dz = a.z - fz;
        if (dx * dx + dz * dz > 784) continue;             // 28-cell cull
        const life = (tSec * speed * 0.85 + k * 0.618) % 1;
        const r = 0.12 + life * maxR;
        dummy.position.set(a.x, a.gy + 0.125, a.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(r, 0.012, r);
        dummy.updateMatrix();
        ripples.setMatrixAt(ri, dummy.matrix);
        // Fade: bright ring at birth, dissolving into the water color.
        tmpColor.set("#9fc9e8").lerp(WATER_COL, life * 0.9);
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
    for (let n = 0; n < anchors.bamboos.n && bi < BAMBOO_MAX; n++) {
      const a = anchors.bamboos[n];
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
        tmpColor.set(BAMBOO_COL[(s + a.phase) % BAMBOO_COL.length]);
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
    for (let n = 0; n < anchors.lanterns.n && fi < FLAME_MAX; n++) {
      const a = anchors.lanterns[n];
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
      for (let n = 0; n < anchors.lanterns.n && ci < CAP_MAX; n++) {
        const a = anchors.lanterns[n];
        const dx = a.x - fx, dz = a.z - fz;
        if (dx * dx + dz * dz > 1156) continue;
        dummy.position.set(a.x, a.capY + 0.045, a.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(0.46, 0.07 * cv + 0.015, 0.46);
        dummy.updateMatrix();
        caps.setMatrixAt(ci++, dummy.matrix);
      }
      for (let n = 0; n < anchors.torii.n && ci < CAP_MAX; n++) {
        const a = anchors.torii[n];
        const dx = a.x - fx, dz = a.z - fz;
        if (dx * dx + dz * dz > 1156) continue;
        dummy.position.set(a.x, a.beamY + 0.05, a.z);
        dummy.rotation.set(0, a.axis === 0 ? 0 : Math.PI / 2, 0);
        dummy.scale.set(a.span + 0.34, 0.06 * cv + 0.012, 0.24);
        dummy.updateMatrix();
        caps.setMatrixAt(ci++, dummy.matrix);
      }
      for (let n = 0; n < anchors.bridges.n && ci < CAP_MAX; n++) {
        const a = anchors.bridges[n];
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
      for (let n = 0; n < anchors.pagodas.n && ci < CAP_MAX; n++) {
        const a = anchors.pagodas[n];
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
    stats.trees = anchors.trees.n;
    stats.lanterns = anchors.lanterns.n;
    if (flyOn) {
      for (let pass = 0; pass < 2 && li === 0; pass++) {
        const hosts = pass === 0 ? anchors.trees : anchors.lanterns;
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
    mats: [matKoi, matRipple, matBamboo, matFlame, matCap, matPetal, matFly],
    meshes: { koi, ripples, bamboo, flames, caps, petals, flies },
  };
}