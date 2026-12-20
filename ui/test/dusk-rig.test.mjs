import test from "node:test";
import assert from "node:assert/strict";
import { makeDuskAnchors, writeDuskAnchors, resetDuskAnchors } from "../src/decor/dusk-anchors.js";
import { createDuskRig } from "../src/rigs/dusk.js";

function makeMockThree(stats) {
  class Batch {
    instanceMatrix = { setUsage() {} };
    instanceColor = { setUsage() {} };
    poses = [];
    colors = [];
    visible = false;
    count = 0;
    constructor(_geometry, material, limit) {
      stats.instancedMeshCreates++;
      this.limit = limit;
      this.material = material;
    }
    setMatrixAt(i, m) {
      assert.ok(i >= 0 && i < this.limit, `index ${i} out of bounds for ${this.name} (${this.limit})`);
      assert.ok(m.every(Number.isFinite), `non-finite matrix in ${this.name}`);
      this.poses[i] = m.slice();
    }
    setColorAt(i, c) {
      assert.ok(Number.isFinite(c.hex) && Number.isFinite(c.gain), `non-finite color in ${this.name}`);
      this.colors[i] = [c.hex, c.gain];
    }
    dispose() {
      this.disposed = true;
    }
  }
  class Material {
    constructor(options) {
      stats.materialCreates++;
      Object.assign(this, options);
    }
    dispose() {
      this.disposed = true;
    }
  }
  return {
    InstancedMesh: Batch,
    MeshStandardMaterial: Material,
    MeshBasicMaterial: Material,
    DynamicDrawUsage: 1,
    AdditiveBlending: 2,
  };
}

function makeFixture({ reduced = false } = {}) {
  const stats = { instancedMeshCreates: 0, materialCreates: 0 };
  const THREE = makeMockThree(stats);
  const sceneMeshes = [];
  const removed = [];
  const arenaAnchors = makeDuskAnchors();
  writeDuskAnchors(arenaAnchors);

  const game = {
    sandbox: false,
    env: { theme: "DUSK", weather: "CLEAR" },
  };
  const dummy = {
    position: { v: [0, 0, 0], set(x, y, z) { this.v[0] = x; this.v[1] = y; this.v[2] = z; } },
    rotation: { v: [0, 0, 0], set(x, y, z, order) { assert.equal(order, "YXZ"); this.v[0] = x; this.v[1] = y; this.v[2] = z; } },
    scale: { v: [1, 1, 1], set(x, y, z) { this.v[0] = x; this.v[1] = y; this.v[2] = z; } },
    matrix: [0, 0, 0, 0, 0, 0, 1, 1, 1],
    updateMatrix() {
      this.matrix[0] = this.position.v[0];
      this.matrix[1] = this.position.v[1];
      this.matrix[2] = this.position.v[2];
      this.matrix[3] = this.rotation.v[0];
      this.matrix[4] = this.rotation.v[1];
      this.matrix[5] = this.rotation.v[2];
      this.matrix[6] = this.scale.v[0];
      this.matrix[7] = this.scale.v[1];
      this.matrix[8] = this.scale.v[2];
    },
  };
  const tmpColor = {
    hex: 0,
    gain: 1,
    setHex(hex) { this.hex = hex; this.gain = 1; return this; },
    multiplyScalar(g) { this.gain = g; return this; },
  };

  let reducedFlag = reduced;
  const rig = createDuskRig(THREE, {
    box: {},
    dummy,
    scene: {
      add(m) { sceneMeshes.push(m); },
      remove(m) { removed.push(m); },
    },
    game,
    tmpColor,
    arenaAnchors,
    reducedMotion: () => reducedFlag,
  });

  function step(weather, dt = 0.1, count = 1) {
    game.env.weather = weather;
    let out;
    for (let i = 0; i < count; i++) {
      rig.update(dt, 1000 + i * dt * 1000);
      out = rig.debug();
    }
    return out;
  }

  return {
    rig, stats, sceneMeshes, removed, arenaAnchors, game, step,
    setReduced(v) { reducedFlag = v; },
  };
}

test("preallocates pools once and runs allocation-free finite updates", () => {
  const { rig, stats, sceneMeshes, step } = makeFixture();
  const initialMeshes = stats.instancedMeshCreates;
  const initialMats = stats.materialCreates;
  assert.equal(initialMeshes, 8);
  assert.equal(initialMats, 8);
  assert.equal(sceneMeshes.length, 8);

  const first = step("CLEAR", 0.1, 1);
  assert.equal(first.active, true);
  assert.ok(first.procession >= 4);
  assert.ok(first.valleyWalkers >= 4, "slow-moving valley lantern-bearers active in CLEAR");
  assert.ok(first.lanternGlow >= 10);
  assert.ok(first.glassGlow >= 4);
  assert.ok(first.cottageGlow >= 4);
  assert.ok(first.ravens >= 6);
  assert.ok(first.fronds >= 32);
  assert.ok(first.mist > 0, "persistent twilight base mist active even in CLEAR");
  assert.ok(first.valleyMist > 0, "haunted graveyard ground-mist tendrils active in CLEAR");
  assert.ok(first.smoke > 0, "subtle chimney smoke wisps rising from valley cottages");

  // Run 200 updates across weather states; no new meshes or materials may be created.
  for (let i = 0; i < 200; i++) rig.update(0.05, i * 50);
  assert.equal(stats.instancedMeshCreates, initialMeshes);
  assert.equal(stats.materialCreates, initialMats);
});

test("procession lantern cores stay clear of the playable 22x16 arena", () => {
  const { rig, step } = makeFixture();
  for (let i = 0; i < 80; i++) {
    step("CLEAR", 0.25, 1);
    const cores = rig.meshes.cores;
    for (let c = 0; c < cores.count; c++) {
      const [x, , z] = cores.poses[c];
      assert.ok(
        Math.abs(x) >= 11.2 || Math.abs(z) >= 8.2,
        `procession core intruded playable board at (${x.toFixed(2)}, ${z.toFixed(2)})`,
      );
    }
  }
});

test("weather cycle CLEAR -> FOG -> PETALS -> STORM -> SNOW -> EERIE -> CLEAR recovers cleanly", () => {
  const { rig, step } = makeFixture();
  const clearRest = step("CLEAR", 0.1, 20);
  assert.equal(clearRest.caps, 0);
  assert.equal(clearRest.leaves, 0);
  assert.equal(clearRest.sheen, 0);
  assert.equal(clearRest.lightning, 0);
  assert.equal(clearRest.fireflies, 0);
  assert.equal(clearRest.snowAmt, 0);
  assert.equal(clearRest.stormAmt, 0);

  const fog = step("FOG", 0.1, 20);
  assert.equal(fog.fogAmt, 1);
  assert.ok(fog.mist >= clearRest.mist);

  const petals = step("PETALS", 0.1, 20);
  assert.equal(petals.petalAmt, 1);
  assert.ok(petals.leaves > 40, "drifting + settled autumn leaves");

  // STORM activates wet slate sheen, stronger willow sway, and calm distant sheet-lightning.
  let maxWillowTiltStorm = 0;
  let sawLightning = false;
  for (let i = 0; i < 95; i++) {
    const d = step("STORM", 0.1, 1);
    const willows = rig.meshes.willows;
    for (let w = 0; w < willows.count; w++) {
      maxWillowTiltStorm = Math.max(maxWillowTiltStorm, Math.abs(willows.poses[w][5]));
    }
    if (d.lightning > 0 && d.stormFlash > 0 && d.stormFlash <= 0.6) sawLightning = true;
  }
  const storm = rig.debug();
  assert.equal(storm.stormAmt, 1);
  assert.ok(storm.sheen > 0);
  assert.ok(sawLightning, "calm sheet-lightning silhouette should appear in STORM");

  const snow = step("SNOW", 0.1, 30);
  assert.equal(snow.snowAmt, 1);
  assert.ok(snow.caps >= 20, "snow caps rest on gate arch, headstones, and roofs");
  // Verify gable roof snow caps sit pitched (not flat horizontal floating slabs).
  let pitchedCaps = 0;
  for (let c = 0; c < rig.meshes.caps.count; c++) {
    const rz = Math.abs(rig.meshes.caps.poses[c][5]);
    if (rz > 0.45 && rz < 0.55) pitchedCaps++;
  }
  assert.ok(pitchedCaps >= 12, `expected pitched snow slabs on chapel + cottages, got ${pitchedCaps}`);

  // Verify stationary/procession lantern glow halos stay compact inside cages,
  // and distant valley walker halos stay soft and restrained.
  const glow = rig.meshes.glow;
  const vStart = snow.procession;
  const lStart = vStart + snow.valleyWalkers;
  for (let g = 0; g < vStart; g++) {
    assert.ok(glow.poses[g][6] <= 0.35, `procession halo too wide: ${glow.poses[g][6]}`);
  }
  for (let g = vStart; g < lStart; g++) {
    assert.ok(glow.poses[g][6] <= 0.45, `valley walker halo too wide: ${glow.poses[g][6]}`);
  }
  for (let g = lStart; g < lStart + snow.lanternGlow; g++) {
    assert.ok(glow.poses[g][6] <= 0.35, `lantern halo cube too wide: ${glow.poses[g][6]}`);
  }

  const fireflies = step("FIREFLIES", 0.1, 20);
  assert.equal(fireflies.fireflyAmt, 1);
  assert.ok(fireflies.fireflies > 10);

  const eerie = step("EERIE", 0.1, 20);
  assert.equal(eerie.eerieAmt, 1);
  assert.equal(eerie.lightning, 0, "EERIE remains a calm moonlit sanctuary with zero flashes");
  assert.equal(eerie.stormFlash, 0);
  assert.ok(eerie.mist > 0);

  // Return to CLEAR: every weather overlay eases cleanly to 0 and willow sway calms down.
  const recovered = step("CLEAR", 0.1, 30);
  assert.equal(recovered.stormAmt, 0);
  assert.equal(recovered.wetAmt, 0);
  assert.equal(recovered.petalAmt, 0);
  assert.equal(recovered.snowAmt, 0);
  assert.equal(recovered.fireflyAmt, 0);
  assert.equal(recovered.eerieAmt, 0);
  assert.equal(recovered.caps, 0);
  assert.equal(recovered.leaves, 0);
  assert.equal(recovered.sheen, 0);
  assert.equal(recovered.lightning, 0);
  assert.equal(recovered.fireflies, 0);
  assert.equal(recovered.fogAmt, 0.34);

  let maxWillowTiltClear = 0;
  const willows = rig.meshes.willows;
  for (let w = 0; w < willows.count; w++) {
    maxWillowTiltClear = Math.max(maxWillowTiltClear, Math.abs(willows.poses[w][5]));
  }
  assert.ok(
    maxWillowTiltStorm > maxWillowTiltClear * 1.8,
    `expected willow storm bend (${maxWillowTiltStorm}) >> clear sway (${maxWillowTiltClear})`,
  );
});

test("reducedMotion suppresses sheet-lightning in STORM", () => {
  const { step } = makeFixture({ reduced: true });
  for (let i = 0; i < 120; i++) {
    const d = step("STORM", 0.1, 1);
    assert.equal(d.lightning, 0);
    assert.equal(d.stormFlash, 0);
  }
});

test("theme gating, anchor generation rebuild, re-entry, and dispose cleanly reset pools", () => {
  const { rig, sceneMeshes, removed, arenaAnchors, game, step } = makeFixture();
  step("SNOW", 0.1, 25);
  assert.ok(rig.debug().caps > 0);

  // Leaving DUSK hides every pool and clears eased weather state.
  game.env.theme = "CYBER";
  rig.update(0.1, 2000);
  assert.equal(rig.debug().active, false);
  assert.equal(rig.debug().snowAmt, 0);
  assert.equal(rig.debug().valleyWalkers, 0);
  assert.equal(rig.debug().smoke, 0);
  assert.equal(rig.debug().valleyMist, 0);
  assert.ok(sceneMeshes.every((m) => m.count === 0 && !m.visible));

  // Re-entry with bumped anchor generation rebuilds cleanly without stale snow caps.
  resetDuskAnchors(arenaAnchors);
  writeDuskAnchors(arenaAnchors);
  game.env.theme = "DUSK";
  const reentry = step("CLEAR", 0.1, 1);
  assert.equal(reentry.active, true);
  assert.equal(reentry.gen, arenaAnchors.gen);
  assert.equal(reentry.caps, 0);

  // reset() zeroes clock and hides pools.
  rig.reset();
  assert.equal(rig.debug().clock, 0);
  assert.ok(sceneMeshes.every((m) => m.count === 0 && !m.visible));

  // dispose() removes and disposes all pools and materials.
  rig.dispose();
  assert.equal(removed.length, sceneMeshes.length);
  assert.ok(sceneMeshes.every((m) => m.disposed));
  assert.ok(rig.mats.every((m) => m.disposed));
});
