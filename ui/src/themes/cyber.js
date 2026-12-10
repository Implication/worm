// CYBER cartridge (worm#59): everything the renderer core used to know about
// the CYBER theme now lives here — the neon district decor, the pocket light
// spots, the reactive floor, the neural spine, city life and the worm-side
// cyber rig. The renderer only calls the ThemeRig hooks below; it never
// compares theme ids.
import { COLS, ROWS } from '../data.js';
import { defineThemeCartridge } from './contract.js';
import * as cyberDecor from '../decor/cyber.js';
import { createCyberRig } from '../rigs/cyber.js';
import { createCityLife } from '../rigs/citylife.js';

const GROUND_N = COLS * ROWS;

// Landmark light spots (moved verbatim from renderer.js): avenue at the
// torii, portal cross street, tallest-tower base (east side, clear footprint).
const POCKET_SPOTS = [[5.5, -20.2], [0, -10.9], [-11, -16.2]];

export default defineThemeCartridge({
  id: "CYBER",

  // Arena decor: the neon district, plus the registry handles the engine
  // treats generically — pocket light spots, shakeable structures and snow
  // surfaces (both views of the live cityBlocks registry), ambient-actor
  // slots. decor/cyber.js rebuilds its singleton registries on every call,
  // so round-trips through another theme always hand back fresh handles.
  buildArenaDecor(ctx) {
    cyberDecor.build(ctx);
    return {
      lights: POCKET_SPOTS,
      structures: cyberDecor.cityBlocks,
      snowSurfaces: cyberDecor.cityBlocks,
      actors: {},   // populated by createRig (cityLife ambient actor)
    };
  },

  createRig(THREE, ctx, contract) {
    const { scene, game, head, BODY_MAX, dummy, tmpColor, segPos, burst, eerieHash } = ctx;
    // Dispose scope: everything these constructors add at build time
    // (cyberRig adds one scene group plus the head-mounted scanner rig;
    // cityLife adds its trains/traffic/drones/peds/sparks groups). The
    // diff keeps dispose honest without the rig modules tracking adds.
    const sceneBefore = new Set(scene.children);
    const cyberRig = createCyberRig(THREE, ctx);
    const cityLife = createCityLife(THREE, ctx);
    const rigAdds = scene.children.filter((o) => !sceneBefore.has(o));
    // The cartridge rig IS the active theme: stand both layers up. The
    // modules create them hidden and the renderer used to flip visibility
    // per theme — existence now implies visibility.
    cyberRig.group.visible = true;
    cyberRig.headRig.visible = true;
    contract.actors.cityLife = cityLife;

    // ---- Reactive floor (moved verbatim from renderer.js) ----------------
    const trailEnergy = new Float32Array(GROUND_N); // decay field
    const ripples = [];  // expanding square shockwaves (eat / death)
    const cyberTrail = new THREE.Color("#22d3ee");
    const cyberTrace = new THREE.Color("#155e75");

    function updateFloor(dt, ts) {
      // Decay the trail field, deposit under the head, expand eat/death
      // ripples as square wavefronts.
      const decay = Math.exp(-dt / 0.22);
      for (let i = 0; i < GROUND_N; i++) trailEnergy[i] = trailEnergy[i] > 0.004 ? trailEnergy[i] * decay : 0;
      if (game.worm.length) {
        const h0 = game.worm[0];
        if (h0.x >= 0 && h0.x < COLS && h0.y >= 0 && h0.y < ROWS) trailEnergy[h0.y * COLS + h0.x] = 1;
      }
      for (let r = ripples.length - 1; r >= 0; r--) {
        const rp = ripples[r];
        const rad = (ts - rp.t) / 90;
        if (rad > 5) { ripples.splice(r, 1); continue; }
        const ring = Math.max(1, Math.floor(rad));
        for (let dy = -ring; dy <= ring; dy++) {
          for (let dx = -ring; dx <= ring; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
            const gx = rp.x + dx, gy = rp.y + dy;
            if (gx < 0 || gx >= COLS || gy < 0 || gy >= ROWS) continue;
            const e = 1 - rad / 5;
            if (e > trailEnergy[gy * COLS + gx]) trailEnergy[gy * COLS + gx] = e;
          }
        }
      }
    }

    function tintGroundTile(i, x, y, color) {
      // Circuit traces + grates baked into the tile hash, plus the
      // worm's fading neon trail (hot near the head, cool as it dies).
      const hsh = ((x * 73856093) ^ (y * 19349663)) >>> 0;
      if ((hsh & 15) === 0) color.lerp(cyberTrace, 0.3);
      else if (hsh % 17 === 0) color.multiplyScalar(0.86);
      const te = trailEnergy[i];
      if (te > 0.01) color.lerp(cyberTrail, te * 0.55);
    }

    function addRipple(gx, gy) {
      ripples.push({ x: gx, y: gy, t: performance.now() });
    }

    function onChew() {
      cyberRig.state.surgeUntil = performance.now() + 520;
    }

    function countTrail() {
      let c = 0;
      for (let i = 0; i < GROUND_N; i++) if (trailEnergy[i] > 0.01) c++;
      return c;
    }

    // ---- Neural-link spine + TURBO tail sparks (moved verbatim) ----------
    function updateSpine(dt, ts, bodyCount, n, wormEerie) {
      if (bodyCount <= 0) { cyberRig.spine.count = 0; return; }
      const surge = ts < cyberRig.state.surgeUntil ? 0.8 : 0;
      let si = 0;
      for (let i = 1; i < n && si < BODY_MAX; i++) {
        const sp = segPos[i];
        if (!sp) continue;
        const t = i / Math.max(1, n - 1);
        const s = 0.84 - 0.3 * t;
        dummy.position.set(sp.x, s + 0.03, sp.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(0.14, 0.05, s * 0.62);
        dummy.updateMatrix();
        cyberRig.spine.setMatrixAt(si, dummy.matrix);
        if (wormEerie) {
          // Failing exposed wiring: dead stretches, sickly crimson /
          // pale-white flicker, rare overbright spark moments — stepped
          // hashes, never the smooth cyan wave.
          const hsh = eerieHash((((ts * 0.02 + i * 13) | 0) * 131 + i * 911) | 0);
          if (hsh < 0.5) tmpColor.setRGB(0.05, 0.07, 0.06);        // dead wire
          else if (hsh < 0.78) tmpColor.setRGB(0.5, 0.1, 0.12);    // sickly crimson
          else if (hsh < 0.95) tmpColor.setRGB(0.62, 0.66, 0.55);  // pale sickly white
          else tmpColor.setRGB(1.5, 1.45, 1.2);                    // spark arc
        } else {
          const wave = 0.3 + 0.7 * Math.max(0, Math.sin(ts * 0.006 - i * 0.55)) + surge;
          tmpColor.setRGB(0.13 * wave, 0.83 * wave, 0.93 * wave);
        }
        cyberRig.spine.setColorAt(si, tmpColor);
        si++;
      }
      cyberRig.spine.count = si;
      cyberRig.spine.instanceMatrix.needsUpdate = true;
      if (cyberRig.spine.instanceColor) cyberRig.spine.instanceColor.needsUpdate = true;
      // TURBO: the tail drags pink sparks.
      if (game.env.speed === "TURBO" && n > 2) {
        cyberRig.state.sparkTimer -= dt;
        if (cyberRig.state.sparkTimer <= 0) {
          cyberRig.state.sparkTimer = 0.07;
          const tail = game.worm[n - 1];
          burst(tail.x, tail.y, "#f472b6", 2, 0.6);
        }
      } else cyberRig.state.sparkTimer = 0;
    }

    function update(dt, ts) {
      cityLife.update(dt, ts);
      cyberRig.update(dt, ts);
    }

    function dispose() {
      for (const obj of rigAdds) scene.remove(obj);
      head.remove(cyberRig.headRig);
      for (const m of cyberRig.mats) m.dispose();
      for (const m of cityLife.mats) m.dispose();
    }

    function debug() {
      return {
        groupVisible: cyberRig.group.visible,
        headVisible: cyberRig.headRig.visible,
        spineCount: cyberRig.spine.count,
        reticleCount: cyberRig.reticles.count,
        portalsVisible: cyberRig.portalGroup.visible,
        trailAlive: countTrail(),
        city: cityLife.debug(),
      };
    }

    return {
      update, updateSpine, updateFloor, tintGroundTile, addRipple,
      onChew, countTrail, dispose, debug,
      cyber: cyberRig, city: cityLife,
    };
  },
});