// Dedicated 3D Three.js visual rig for arena creative modes:
// 1. ROCKFALL: pulsing landing warning rings + top-down block drop animation.
// 2. CUBE3D: translucent wireframe glass cube, active altitude slice frame
//    tracking the worm head's Z layer, and vertical plumb-line beacons under
//    the worm head and 3D fruits so the worm is always readable inside the box.
// 3. Worm FX: subtle head aura ring matching active fruit buff color.

import { CUBE3D_BOUNDS, isCube3D } from "./arena-3d.js";
import { createArena3DEnclosure, resolveArena3DTheme } from "./arena-3d-themes.js";
import { activeWormFx, powerupFruitVisual } from "./arena-fx.js";

const WARN_MAX = 8;
const PLUMB_FRUIT_MAX = 8;
const POWERUP_FRUIT_MAX = 12;

/**
 * Create the arena 3D visual rig and attach its group to `scene`.
 * @param {any} THREE
 * @param {any} scene
 * @param {number} cx
 * @param {number} cz
 */
export function createArena3DRig(THREE, scene, cx, cz) {
  const root = new THREE.Group();
  scene.add(root);

  // ---- 1. ROCKFALL landing warning reticles --------------------------------
  const warnGroup = new THREE.Group();
  root.add(warnGroup);
  const warnGeo = new THREE.RingGeometry(0.24, 0.44, 4);
  warnGeo.rotateX(-Math.PI / 2);
  warnGeo.rotateY(Math.PI / 4);
  const warnMat = new THREE.MeshBasicMaterial({
    color: 0xf97316, transparent: true, opacity: 0.85,
    side: THREE.DoubleSide, depthWrite: false,
  });
  const warnMeshes = [];
  for (let i = 0; i < WARN_MAX; i++) {
    const m = new THREE.Mesh(warnGeo, warnMat.clone());
    m.visible = false;
    warnGroup.add(m);
    warnMeshes.push(m);
  }

  // ---- 2. CUBE3D theme enclosure + altitude slice + plumb lines -----------
  const cubeGroup = new THREE.Group();
  cubeGroup.name = "arena-3d-cube";
  cubeGroup.visible = false;
  root.add(cubeGroup);

  let enclosure = null;
  let enclosureKey = null;
  function syncEnclosure(themeId, variantId, active) {
    if (!active) {
      if (enclosure) {
        cubeGroup.remove(enclosure.group);
        enclosure.dispose();
        enclosure = null;
        enclosureKey = null;
      }
      return;
    }
    const spec = resolveArena3DTheme(themeId, variantId);
    const nextKey = `${spec.themeId}:${spec.variantId}`;
    if (enclosure && enclosureKey === nextKey) return;
    if (enclosure) {
      cubeGroup.remove(enclosure.group);
      enclosure.dispose();
    }
    enclosure = createArena3DEnclosure(THREE, spec.themeId, { cx, cz, variantId: spec.variantId });
    enclosureKey = nextKey;
    cubeGroup.add(enclosure.group);
  }

  const wX = CUBE3D_BOUNDS.xMax - CUBE3D_BOUNDS.xMin + 1;
  const wY = CUBE3D_BOUNDS.yMax - CUBE3D_BOUNDS.yMin + 1;
  const midX = (CUBE3D_BOUNDS.xMin + CUBE3D_BOUNDS.xMax) * 0.5 - cx;
  const midZ = (CUBE3D_BOUNDS.yMin + CUBE3D_BOUNDS.yMax) * 0.5 - cz;

  // Active altitude slice frame: horizontal glowing rectangle hugging the cage
  // walls at the worm head's current vertical layer so height is unmistakable.
  const sliceBoxGeo = new THREE.BoxGeometry(wX + 0.08, 0.04, wY + 0.08);
  const sliceEdgesGeo = new THREE.EdgesGeometry(sliceBoxGeo);
  const sliceMat = new THREE.LineBasicMaterial({
    color: 0x22d3ee, transparent: true, opacity: 0.9,
  });
  const sliceFrame = new THREE.LineSegments(sliceEdgesGeo, sliceMat);
  sliceFrame.position.set(midX, 1.5, midZ);
  cubeGroup.add(sliceFrame);

  // Vertical plumb-line + floor shadow disc under the worm head.
  const plumbGeo = new THREE.CylinderGeometry(0.03, 0.03, 1, 6);
  const headPlumbMat = new THREE.MeshBasicMaterial({
    color: 0x22d3ee, transparent: true, opacity: 0.55, depthWrite: false,
  });
  const headPlumb = new THREE.Mesh(plumbGeo, headPlumbMat);
  cubeGroup.add(headPlumb);

  const shadowDotGeo = new THREE.CircleGeometry(0.36, 16);
  shadowDotGeo.rotateX(-Math.PI / 2);
  const headShadowMat = new THREE.MeshBasicMaterial({
    color: 0x22d3ee, transparent: true, opacity: 0.55, depthWrite: false,
  });
  const headShadow = new THREE.Mesh(shadowDotGeo, headShadowMat);
  headShadow.position.y = 0.03;
  cubeGroup.add(headShadow);

  // Plumb-lines + floor markers under each 3D fruit.
  const fruitPlumbMat = new THREE.MeshBasicMaterial({
    color: 0xf472b6, transparent: true, opacity: 0.4, depthWrite: false,
  });
  const fruitPlumbs = [];
  const fruitShadows = [];
  for (let i = 0; i < PLUMB_FRUIT_MAX; i++) {
    const p = new THREE.Mesh(plumbGeo, fruitPlumbMat);
    p.visible = false;
    cubeGroup.add(p);
    fruitPlumbs.push(p);

    const s = new THREE.Mesh(shadowDotGeo, fruitPlumbMat);
    s.position.y = 0.035;
    s.scale.setScalar(0.75);
    s.visible = false;
    cubeGroup.add(s);
    fruitShadows.push(s);
  }

  // ---- 3. Worm fruit-effect head aura ring ---------------------------------
  const auraGeo = new THREE.RingGeometry(0.55, 0.78, 24);
  auraGeo.rotateX(-Math.PI / 2);
  const auraMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8, transparent: true, opacity: 0.0,
    side: THREE.DoubleSide, depthWrite: false,
  });
  const auraRing = new THREE.Mesh(auraGeo, auraMat);
  auraRing.visible = false;
  root.add(auraRing);

  // ---- 4. Distinct Power-Up Fruit Beacons (only when fruitEffects is ON) ---
  const puGroup = new THREE.Group();
  root.add(puGroup);
  const puRingGeo = new THREE.RingGeometry(0.42, 0.56, 20);
  puRingGeo.rotateX(-Math.PI / 2);
  const puCrystalGeo = new THREE.OctahedronGeometry(0.22, 0);
  const puWireSrcGeo = new THREE.BoxGeometry(0.68, 0.68, 0.68);
  const puWireGeo = new THREE.EdgesGeometry(puWireSrcGeo);
  puWireSrcGeo.dispose();
  const puSlots = [];
  for (let i = 0; i < POWERUP_FRUIT_MAX; i++) {
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8, transparent: true, opacity: 0.8,
      side: THREE.DoubleSide, depthWrite: false,
    });
    const ring = new THREE.Mesh(puRingGeo, ringMat);
    ring.visible = false;
    puGroup.add(ring);

    const crystalMat = new THREE.MeshBasicMaterial({
      color: 0xf472b6, transparent: true, opacity: 0.9, depthWrite: false,
    });
    const crystal = new THREE.Mesh(puCrystalGeo, crystalMat);
    crystal.visible = false;
    puGroup.add(crystal);

    const wireMat = new THREE.LineBasicMaterial({
      color: 0x22d3ee, transparent: true, opacity: 0.85,
    });
    const wire = new THREE.LineSegments(puWireGeo, wireMat);
    wire.visible = false;
    puGroup.add(wire);

    puSlots.push({ ring, ringMat, crystal, crystalMat, wire, wireMat });
  }

  // Track smoothed drop Y per rock coordinate+spawnTick so newly spawned
  // ROCKFALL blocks drop cleanly from the sky.
  const dropAnim = new Map();

  function rockDropY(rock, currentTick, dt) {
    if (rock.spawnTick == null) return 0.55 + (rock.z || 0);
    const key = `${rock.x},${rock.y},${rock.spawnTick}`;
    let cur = dropAnim.get(key);
    if (cur === undefined) {
      cur = (currentTick - rock.spawnTick <= 1) ? 8.5 : 0.55;
    }
    const target = 0.55 + (rock.z || 0);
    if (cur > target) {
      cur = Math.max(target, cur - dt * 26);
    }
    dropAnim.set(key, cur);
    return cur;
  }

  function update(game, pal, headPos, ts, dt) {
    const cube = isCube3D({ sandbox: game.sandbox, obstacles: game.env.obstacles });
    const variantId = (game.env && game.env.cubeEnclosure) || (game.arena && game.arena.cubeEnclosure) || null;
    syncEnclosure(game.env.theme, variantId, cube);
    cubeGroup.visible = cube;

    // 1. ROCKFALL warning reticles
    const drops = (!game.sandbox && game.arena && Array.isArray(game.arena.pendingDrops))
      ? game.arena.pendingDrops : [];
    for (let i = 0; i < WARN_MAX; i++) {
      const m = warnMeshes[i];
      if (i < drops.length) {
        const d = drops[i];
        const urgency = 1 - (d.warnTicks / Math.max(1, d.totalWarn || 5));
        const pulse = 0.78 + 0.3 * Math.sin(ts * (0.012 + urgency * 0.018));
        m.visible = true;
        m.position.set(d.x - cx, 0.05, d.y - cz);
        m.scale.setScalar(pulse * (0.85 + urgency * 0.25));
        m.rotation.z = ts * 0.002;
        m.material.color.set(urgency > 0.6 ? "#ef4444" : "#f97316");
        m.material.opacity = 0.45 + urgency * 0.45;
      } else {
        m.visible = false;
      }
    }

    // Prune stale drop animation keys if map grows.
    if (dropAnim.size > 48) dropAnim.clear();

    // 2. CUBE3D visibility aids + animated enclosure
    if (cube) {
      const themeColors = enclosure ? enclosure.spec.colors : {};
      const aids = enclosure ? enclosure.spec.aids : {};
      sliceMat.color.set(themeColors.accent || pal.head || "#22d3ee");
      if (typeof aids.sliceOpacity === "number") sliceMat.opacity = aids.sliceOpacity;
      headPlumbMat.color.set(themeColors.plumb || pal.head || "#22d3ee");
      if (typeof aids.plumbOpacity === "number") headPlumbMat.opacity = aids.plumbOpacity;
      headShadowMat.color.set(themeColors.plumb || pal.head || "#22d3ee");
      fruitPlumbMat.color.set(themeColors.fruit || pal.food || "#f472b6");
      if (enclosure && typeof enclosure.update === "function") {
        enclosure.update(ts, dt, { headPos, game });
      }

      if (headPos) {
        const hy = Math.max(0.1, headPos.y);
        sliceFrame.position.y = hy;
        headPlumb.visible = hy > 0.35;
        headPlumb.position.set(headPos.x, hy * 0.5, headPos.z);
        headPlumb.scale.set(1, hy, 1);
        headShadow.visible = true;
        headShadow.position.set(headPos.x, 0.03, headPos.z);
      } else {
        headPlumb.visible = false;
        headShadow.visible = false;
      }

      const foods = game.foods || [];
      for (let i = 0; i < PLUMB_FRUIT_MAX; i++) {
        const p = fruitPlumbs[i];
        const s = fruitShadows[i];
        if (i < foods.length) {
          const f = foods[i];
          const fy = (f.z || 0) + 0.4;
          const fx = f.x - cx, fz = f.y - cz;
          p.visible = fy > 0.45;
          p.position.set(fx, fy * 0.5, fz);
          p.scale.set(1, fy, 1);
          s.visible = true;
          s.position.set(fx, 0.035, fz);
        } else {
          p.visible = false;
          s.visible = false;
        }
      }
    }

    // 3. Worm FX head aura ring
    const fx = !game.sandbox && game.fruitEffects ? activeWormFx(game.arena, game.tick) : null;
    if (fx && headPos) {
      auraRing.visible = true;
      auraRing.position.set(headPos.x, Math.max(0.06, headPos.y - 0.35), headPos.z);
      const pulse = 1 + Math.sin(ts * 0.012) * 0.16;
      auraRing.scale.setScalar(pulse);
      auraMat.color.set(fx.auraColor || pal.head || "#38bdf8");
      auraMat.opacity = 0.55 * (0.4 + 0.6 * fx.progress);
    } else {
      auraRing.visible = false;
    }

    // 4. Distinct Power-Up Fruit Beacons (only active when fruitEffects is ON)
    const showPowerups = !game.sandbox && !!game.fruitEffects;
    const foods = showPowerups ? (game.foods || []) : [];
    for (let i = 0; i < POWERUP_FRUIT_MAX; i++) {
      const slot = puSlots[i];
      if (i < foods.length) {
        const f = foods[i];
        const vis = powerupFruitVisual(f.shape, ts + (f.phase || 0) * 400);
        if (!vis) {
          slot.ring.visible = false;
          slot.crystal.visible = false;
          slot.wire.visible = false;
          continue;
        }
        const fxPos = f.x - cx;
        const fzPos = f.y - cz;
        const baseY = cube ? (f.z || 0) : 0;
        const tSpin = ts * vis.spinSpeed + (f.phase || 0);

        // Glowing halo ring around the power-up fruit
        slot.ring.visible = true;
        slot.ringMat.color.set(vis.color);
        if (vis.pulseMode === "wave") {
          const w = ((ts * 0.0014 + (f.phase || 0)) % 1);
          slot.ring.position.set(fxPos, baseY + 0.14, fzPos);
          slot.ring.rotation.set(0, tSpin, 0);
          slot.ring.scale.setScalar(0.65 + w * 0.95);
          slot.ringMat.opacity = (1 - w) * 0.85;
        } else if (vis.pulseMode === "tilt") {
          slot.ring.position.set(fxPos, baseY + 0.36, fzPos);
          slot.ring.rotation.set(0.55, tSpin * 1.4, 0.35);
          slot.ring.scale.setScalar(1.0 + Math.sin(ts * 0.01) * 0.12);
          slot.ringMat.opacity = 0.85;
        } else if (vis.pulseMode === "rise") {
          const r = ((ts * 0.0012 + (f.phase || 0)) % 1);
          slot.ring.position.set(fxPos, baseY + 0.08 + r * 0.72, fzPos);
          slot.ring.rotation.set(0, tSpin, 0);
          slot.ring.scale.setScalar(0.95 - r * 0.25);
          slot.ringMat.opacity = (1 - r) * 0.85;
        } else {
          slot.ring.position.set(fxPos, baseY + 0.12, fzPos);
          slot.ring.rotation.set(0, tSpin, 0);
          slot.ring.scale.setScalar(0.95 + Math.sin(ts * 0.006 + (f.phase || 0)) * 0.15);
          slot.ringMat.opacity = 0.78;
        }

        // Floating geometric beacon above or framing the fruit
        if (vis.beacon === "wirebox") {
          slot.crystal.visible = false;
          slot.wire.visible = true;
          slot.wireMat.color.set(vis.accent);
          slot.wire.position.set(fxPos, baseY + 0.42 + Math.sin(ts * 0.005) * 0.06, fzPos);
          slot.wire.rotation.set(tSpin * 0.5, tSpin, 0);
        } else {
          slot.wire.visible = false;
          slot.crystal.visible = true;
          slot.crystalMat.color.set(vis.accent);
          const hoverY = baseY + 0.95 + Math.sin(ts * 0.007 + (f.phase || 0)) * 0.12;
          slot.crystal.position.set(fxPos, hoverY, fzPos);
          slot.crystal.rotation.set(vis.beacon === "diamond" ? 0.5 : 0, tSpin * 1.3, 0);
          const s = vis.beacon === "orb" ? 0.85 : 1.05;
          slot.crystal.scale.set(s, vis.beacon === "crystal" ? 1.35 : s, s);
        }
      } else {
        slot.ring.visible = false;
        slot.crystal.visible = false;
        slot.wire.visible = false;
      }
    }
  }

  function dispose() {
    warnGeo.dispose();
    warnMat.dispose();
    for (const m of warnMeshes) m.material.dispose();
    if (enclosure) {
      cubeGroup.remove(enclosure.group);
      enclosure.dispose();
      enclosure = null;
      enclosureKey = null;
    }
    sliceBoxGeo.dispose();
    sliceEdgesGeo.dispose();
    sliceMat.dispose();
    plumbGeo.dispose();
    headPlumbMat.dispose();
    shadowDotGeo.dispose();
    headShadowMat.dispose();
    fruitPlumbMat.dispose();
    auraGeo.dispose();
    auraMat.dispose();
    puRingGeo.dispose();
    puCrystalGeo.dispose();
    puWireGeo.dispose();
    for (const s of puSlots) {
      s.ringMat.dispose();
      s.crystalMat.dispose();
      s.wireMat.dispose();
    }
    scene.remove(root);
  }

  return { rockDropY, update, dispose };
}
