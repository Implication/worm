// CYBER worm-side rig: steam vents, WRAP portals, data-core reticles,
// neural spine, cybernetic head rig. Theme-gated by the renderer.
import { COLS, ROWS } from '../data.js';

export function createCyberRig(THREE, ctx) {
  const { box, dummy, scene, game, cx, cz, head, BODY_MAX } = ctx;
    // ---- CYBER rig: worm-side animated layers (theme-gated) -------------
    const cyber = { group: new THREE.Group(), mats: [] };
    scene.add(cyber.group);
    cyber.group.visible = false;

    // Steam vents: rising, expanding voxel plumes at street corners.
    const STEAM_MAX = 24;
    const steamMat = new THREE.MeshBasicMaterial({ color: 0x94a3b8, fog: false, transparent: true, opacity: 0.16 });
    const steam = new THREE.InstancedMesh(box, steamMat, STEAM_MAX);
    steam.frustumCulled = false;
    steam.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    cyber.group.add(steam);
    const STEAM_VENTS = [[17.5, 13], [-17.5, -13], [-16, 13.5], [18, -12.5]];
    const steamState = Array.from({ length: STEAM_MAX }, (_, i) => ({
      vent: STEAM_VENTS[i % STEAM_VENTS.length], t: Math.random(), rate: 0.28 + Math.random() * 0.2,
    }));
    // Issue #57: the vents are FIXED world-coordinate district props (street
    function updateSteam(dt) {
      steam.visible = !game.sandbox;
      if (!steam.visible) return;
      for (let i = 0; i < STEAM_MAX; i++) {
        const p = steamState[i];
        p.t += dt * p.rate;
        if (p.t > 1) p.t -= 1;
        const k = p.t;
        dummy.position.set(p.vent[0] * 0.8 + Math.sin(k * 7 + i) * 0.35 * k, 0.15 + k * 3.4, p.vent[1] * 0.8 + Math.cos(k * 5 + i) * 0.3 * k);
        dummy.rotation.set(0, k * 2, 0);
        const s = 0.18 + k * 0.5;
        dummy.scale.set(s, s * 0.8, s);
        dummy.updateMatrix();
        steam.setMatrixAt(i, dummy.matrix);
      }
      steam.instanceMatrix.needsUpdate = true;
    }

    // WRAP portals: translucent edge emitters + sliding scanline pulses.
    const portalMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee, fog: false, transparent: true, opacity: 0.16,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const scanMat = new THREE.MeshBasicMaterial({
      color: 0x9beffb, fog: false, transparent: true, opacity: 0.55,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    cyber.mats.push(portalMat, scanMat);
    const portalGroup = new THREE.Group();
    cyber.group.add(portalGroup);
    const halfW = COLS / 2 + 0.35, halfH = ROWS / 2 + 0.35;
    const scans = [];
    for (const horiz of [true, false]) {
      for (const side of [-1, 1]) {
        const strip = new THREE.Mesh(box, portalMat);
        if (horiz) { strip.scale.set(COLS + 0.7, 1.1, 0.1); strip.position.set(0, 0.55, side * halfH); }
        else { strip.scale.set(0.1, 1.1, ROWS + 0.7); strip.position.set(side * halfW, 0.55, 0); }
        portalGroup.add(strip);
        const scan = new THREE.Mesh(box, scanMat);
        if (horiz) { scan.scale.set(0.7, 1.15, 0.14); }
        else { scan.scale.set(0.14, 1.15, 0.7); }
        portalGroup.add(scan);
        scans.push({ mesh: scan, horiz, side, phase: Math.random() * Math.PI * 2 });
      }
    }

    // Targeting reticles under every data-core pickup.
    const RET_MAX = 64;
    const reticleMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee, fog: false, transparent: true, opacity: 0.45,
      blending: THREE.AdditiveBlending, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    cyber.mats.push(reticleMat);
    const reticles = new THREE.InstancedMesh(box, reticleMat, RET_MAX);
    reticles.frustumCulled = false;
    reticles.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    cyber.group.add(reticles);

    // Neural-link spine: pulsing energy strip along the worm's back.
    const spineMat = new THREE.MeshBasicMaterial({ fog: false, toneMapped: false });
    const spine = new THREE.InstancedMesh(box, spineMat, BODY_MAX);
    spine.frustumCulled = false;
    spine.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    spine.count = 0;
    cyber.group.add(spine);
    const state = { surgeUntil: 0, surgePower: 0, surgeKind: "surge", sparkTimer: 0 };
  

    // Cybernetic head rig: chassis plating, visor with scanner glint,
    // side vents, antennae. Parented to the head so it rides all face anim.
    const cyberHead = new THREE.Group();
    cyberHead.visible = false;
    head.add(cyberHead);
    const matGun = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.75, roughness: 0.32 });
    const matVisor = new THREE.MeshBasicMaterial({ color: 0x22d3ee, fog: false, toneMapped: false });
    const matGlint = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, toneMapped: false });
    const matTip = new THREE.MeshBasicMaterial({ color: 0xec4899, fog: false, toneMapped: false });
    cyber.mats.push(matGun, matVisor, matGlint, matTip);
    const chassis = new THREE.Mesh(box, matGun);
    chassis.scale.set(0.99, 0.66, 0.72);
    chassis.position.set(0, 0.02, -0.12);
    cyberHead.add(chassis);
    const crown = new THREE.Mesh(box, matGun);
    crown.scale.set(0.7, 0.1, 0.62);
    crown.position.set(0, 0.36, -0.1);
    cyberHead.add(crown);
    const visor = new THREE.Mesh(box, matVisor);
    visor.scale.set(0.78, 0.09, 0.06);
    visor.position.set(0, 0.33, 0.5);
    cyberHead.add(visor);
    const glint = new THREE.Mesh(box, matGlint);
    glint.scale.set(0.1, 0.11, 0.07);
    glint.position.set(0, 0.33, 0.53);
    cyberHead.add(glint);
    const jaw = new THREE.Mesh(box, matGun);
    jaw.scale.set(0.56, 0.14, 0.12);
    jaw.position.set(0, -0.3, 0.46);
    cyberHead.add(jaw);
    const vents = [];
    for (const side of [-1, 1]) {
      const vent = new THREE.Mesh(box, matGun);
      vent.scale.set(0.08, 0.34, 0.42);
      vent.position.set(0.5 * side, 0.02, -0.05);
      cyberHead.add(vent);
      const slit = new THREE.Mesh(box, matVisor);
      slit.scale.set(0.02, 0.22, 0.05);
      slit.position.set(0.55 * side, 0.02, -0.05);
      cyberHead.add(slit);
      const ant = new THREE.Mesh(box, matGun);
      ant.scale.set(0.035, 0.3, 0.035);
      ant.position.set(0.3 * side, 0.52, -0.22);
      cyberHead.add(ant);
      const tip = new THREE.Mesh(box, matTip);
      tip.scale.set(0.06, 0.06, 0.06);
      tip.position.set(0.3 * side, 0.7, -0.22);
      cyberHead.add(tip);
      vents.push({ slit, tip });
    }

    function updateCyberRig(dt, ts) {
      if (!cyber.group.visible) {
        state.surgeUntil = 0; state.surgePower = 0; state.surgeKind = "surge";
        return;
      }
      updateSteam(dt);
      const activeSurge = ts < state.surgeUntil ? state.surgePower : 0;
      const blackout = activeSurge > 0 && state.surgeKind === "blackout";
      // Sandbox has no wrap edges, so the portal emitters stay hidden.
      portalGroup.visible = game.env.walls === "WRAP" && !game.sandbox;
      if (portalGroup.visible) {
        for (const s of scans) {
          const k = Math.sin(ts * (0.0009 + activeSurge * (blackout ? -0.0005 : 0.0025)) + s.phase);
          s.mesh.position.x = s.horiz ? k * (COLS / 2) : s.side * halfW;
          s.mesh.position.z = s.horiz ? s.side * halfH : k * (ROWS / 2);
        }
      }
      // Reticles under data-core pickups: pulsing square outlines on the floor.
      let ri = 0;
      for (const f of game.foods) {
        if (f.shape !== "datacore" || ri + 4 > RET_MAX) continue;
        const w = 0.85 + 0.14 * Math.sin(ts * 0.005 + f.phase);
        const wx = f.x - cx, wz = f.y - cz;
        const bars = [[0, -w, w * 2, 0.09], [0, w, w * 2, 0.09], [-w, 0, 0.09, w * 2], [w, 0, 0.09, w * 2]];
        for (const [dx, dz, sx, sz] of bars) {
          dummy.position.set(wx + dx, 0.03, wz + dz);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(sx, 0.02, sz);
          dummy.updateMatrix();
          reticles.setMatrixAt(ri++, dummy.matrix);
        }
      }
      reticles.count = ri;
      reticles.instanceMatrix.needsUpdate = true;
      // Head rig scanner + vent pulse.
      if (cyberHead.visible) {
        glint.position.x = 0.33 * Math.sin(ts * 0.004);
        const pulse = (0.6 + 0.4 * Math.sin(ts * 0.008)) * (blackout ? 1 - activeSurge * 0.65 : 1 + activeSurge * 0.9);
        matVisor.color.setRGB(0.13 * pulse + 0.05, 0.83 * pulse, 0.93 * pulse);
        for (const v of vents) v.tip.scale.setScalar(0.05 + 0.02 * pulse);
      }
    }


    function react(ts, profile) {
      if (!profile) return;
      state.surgeUntil = ts + profile.durationMs;
      state.surgePower = profile.power;
      state.surgeKind = profile.kind;
    }

  return {
    state,
    group: cyber.group, headRig: cyberHead, mats: cyber.mats,
    spine, reticles, portalGroup,
    update: updateCyberRig,
    react,
  };
}
