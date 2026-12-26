import test from "node:test";
import assert from "node:assert/strict";
import { makeDuskAnchors, writeDuskAnchors, resetDuskAnchors } from "../src/decor/dusk-anchors.js";
import { makeDuskSandboxAnchors, populateDuskSandboxAnchors, resetDuskSandboxAnchors } from "../src/engine/kits/dusk-kit.js";
import { resolveArchitecture } from "../src/architecture.js";
import { cellBlocked } from "../src/sandbox.js";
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
    SphereGeometry: class {},
  };
}

function makeFixture({ reduced = false, sandbox = false } = {}) {
  const stats = { instancedMeshCreates: 0, materialCreates: 0 };
  const THREE = makeMockThree(stats);
  const sceneMeshes = [];
  const removed = [];
  const arenaAnchors = makeDuskAnchors();
  writeDuskAnchors(arenaAnchors);

  const game = {
    sandbox,
    env: { theme: "DUSK", weather: "CLEAR" },
  };
  const cam = { target: { x: 0, z: 0 } };
  const sandboxAnchors = sandbox ? makeDuskSandboxAnchors() : null;
  if (sandbox) {
    const arch = resolveArchitecture("DUSK", null);
    game.seed = 1337;
    game.arch = resolveArchitecture("CYBER", null);
    game.renderArch = arch;
    populateDuskSandboxAnchors(sandboxAnchors, {
      seed: game.seed, arch, x0: -36, y0: -36, width: 72, height: 72, cx: 0, cz: 0,
    });
  }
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
    anchors: sandboxAnchors,
    arenaAnchors,
    cam,
    cx: 0,
    cz: 0,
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
    rig, stats, sceneMeshes, removed, arenaAnchors, sandboxAnchors, game, cam, step,
    setReduced(v) { reducedFlag = v; },
  };
}

test("preallocates pools once and runs allocation-free finite updates", () => {
  const { rig, stats, sceneMeshes, step } = makeFixture();
  const initialMeshes = stats.instancedMeshCreates;
  const initialMats = stats.materialCreates;
  assert.equal(initialMeshes, 9);
  assert.equal(initialMats, 8);
  assert.equal(sceneMeshes.length, 9);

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

test("DUSK Sandbox streams a living rig without arena or origin fallbacks", () => {
  const { rig, step, sandboxAnchors } = makeFixture({ sandbox: true });
  const first = step("CLEAR", 0.1, 2);
  assert.equal(first.active, true);
  assert.equal(first.gen, sandboxAnchors.gen);
  assert.ok(first.sandboxPriests >= 6 && first.sandboxPriests <= 10,
    `expected 6-10 roaming priests, got ${first.sandboxPriests}`);
  assert.equal(first.procession, 0, "arena procession must not run in Sandbox");
  assert.equal(first.valleyWalkers, 0, "arena valley walkers must not run in Sandbox");
  assert.ok(first.lanternGlow > 0, "live Sandbox lanterns should breathe");
  assert.ok(first.counts.sheen >= 8, "missing calm hand-lantern ground pools");
  assert.ok(first.sandboxRavens > 0, "live Sandbox roosts should produce ravens");
  assert.equal(first.originFallbacks, 0, "no arena/origin fallback geometry");
  assert.equal(first.routePoints, 0, "arena route must not be rebuilt for Sandbox");
});

test("DUSK Sandbox weather stays on the streamed camera window", () => {
  const { rig, step, cam, sandboxAnchors, game } = makeFixture({ sandbox: true });
  cam.target.x = -120;
  cam.target.z = -90;
  populateDuskSandboxAnchors(sandboxAnchors, {
    seed: game.seed, arch: game.renderArch, x0: -156, y0: -126,
    width: 72, height: 72, cx: 0, cz: 0,
  });
  const nearFocus = (mesh) => {
    for (const pose of mesh.poses.slice(0, mesh.count)) {
      assert.ok(Math.abs(pose[0] + 120) < 68 && Math.abs(pose[2] + 90) < 68,
        `weather geometry escaped the streamed window: ${pose[0]}, ${pose[2]}`);
    }
  };

  const wet = step("WETFOG", 0.1, 30);
  assert.equal(wet.wetAmt, 1);
  assert.ok(wet.mist > 0);
  assert.ok(wet.sheen > 0);
  const wetGlowColors = new Set(rig.meshes.glow.colors.slice(0, rig.meshes.glow.count).map((c) => c[0]));
  assert.ok(wetGlowColors.has(0xfda4af), "WETFOG needs a rose inner halo");
  const wetHaloColors = new Set(rig.meshes.halos.colors.slice(0, rig.meshes.halos.count).map((c) => c[0]));
  assert.ok(wetHaloColors.has(0xa78bfa), "WETFOG needs violet outer mist-scatter halos");
  const wetMistColors = new Set(rig.meshes.mist.colors.slice(0, rig.meshes.mist.count).map((c) => c[0]));
  assert.ok(wetMistColors.has(0x8a7188), "WETFOG mist must use the requested muted palette");
  assert.ok(rig.meshes.glow.count < rig.meshes.glow.limit,
    "WETFOG halos exceeded the bounded glow pool");
  assert.ok(rig.meshes.halos.count < rig.meshes.halos.limit,
    "WETFOG halos exceeded the bounded halo pool");
  nearFocus(rig.meshes.mist);
  nearFocus(rig.meshes.sheen);
  nearFocus(rig.meshes.halos);

  step("PETALS", 0.1, 25);
  nearFocus(rig.meshes.leaves);
  step("FIREFLIES", 0.1, 25);
  nearFocus(rig.meshes.glow);
  for (let i = 0; i < 100; i++) step("STORM", 0.1, 1);
  nearFocus(rig.meshes.sheen);
});

test("DUSK Sandbox EERIE adds restrained motion and recovers cleanly", () => {
  const { rig, step } = makeFixture({ sandbox: true });
  const clear = step("CLEAR", 0.1, 20);
  const eerie = step("EERIE", 0.1, 30);
  assert.equal(eerie.eerieAmt, 1);
  assert.ok(eerie.priestSpeed < clear.priestSpeed * 0.7,
    "EERIE priests should visibly slow down");
  assert.ok(eerie.skeletonMotion > 0, "missing articulated skeleton motion");
  assert.ok(eerie.deadTreeMotion > 0, "missing dead-tree torsion");
  assert.ok(eerie.bloodAccents > 0, "missing blood-red robe accents");
  const glowColors = new Set(rig.meshes.glow.colors.slice(0, rig.meshes.glow.count).map((c) => c[0]));
  assert.ok(glowColors.has(0xc4b5fd), "missing ghostly violet hand-lantern glow");
  assert.ok(!glowColors.has(0x7f1d1d), "EERIE lanterns should be violet-amber, not blood-red");
  const robeColors = new Set(rig.meshes.life.colors.slice(0, rig.meshes.life.count).map((c) => c[0]));
  assert.ok(robeColors.has(0x7f1d1d) && robeColors.has(0x991b1b), "missing blood-stained hems and sleeves");

  const recovered = step("CLEAR", 0.1, 40);
  assert.equal(recovered.eerieAmt, 0);
  assert.equal(recovered.skeletonMotion, 0);
  assert.equal(recovered.deadTreeMotion, 0);
  assert.equal(recovered.bloodAccents, 0);
});

test("DUSK Sandbox priests stay on open cells and recycle into a moved window", () => {
  const { rig, step, cam, sandboxAnchors, game } = makeFixture({ sandbox: true });
  const clergy = () => {
    const life = rig.meshes.life;
    const poses = [];
    for (let i = 0; i < life.count; i++) {
      if (life.colors[i] && life.colors[i][0] === 0x24192f) poses.push(life.poses[i]);
    }
    return poses;
  };

  for (let i = 0; i < 160; i++) {
    step("CLEAR", 0.05, 1);
    const poses = clergy();
    assert.ok(poses.length > 0, "no roaming priests rendered");
    for (const [x, , z] of poses) {
      assert.equal(cellBlocked(game.seed, Math.round(x), Math.round(z), game.chron,
        game.env.obstacles, game.arch, game.ledger), false,
      `priest walked into a blocked cell at ${x.toFixed(2)}, ${z.toFixed(2)}`);
    }
  }

  cam.target.x = -120;
  cam.target.z = -90;
  populateDuskSandboxAnchors(sandboxAnchors, {
    seed: game.seed, arch: game.renderArch, x0: -156, y0: -126,
    width: 72, height: 72, cx: 0, cz: 0,
  });
  for (let i = 0; i < 160; i++) step("CLEAR", 0.05, 1);
  assert.ok(rig.debug().anchorTargets > 0, "priests did not choose graveyard/lantern pause targets");
  const moved = clergy();
  assert.ok(moved.length >= 6, "priest population did not refill after camera streaming");
  for (const [x, , z] of moved) {
    assert.ok(Math.abs(x + 120) < 40 && Math.abs(z + 90) < 40,
      `priest remained behind the old window at ${x.toFixed(2)}, ${z.toFixed(2)}`);
  }
});

test("DUSK Sandbox with no live anchors draws no fallback rig", () => {
  const { rig, sandboxAnchors, step } = makeFixture({ sandbox: true });
  resetDuskSandboxAnchors(sandboxAnchors);
  const debug = step("STORM", 0.1, 100);
  assert.equal(debug.sandboxPriests, 0);
  assert.equal(debug.sandboxRavens, 0);
  assert.equal(debug.originFallbacks, 0);
  for (const [name, mesh] of Object.entries(rig.meshes)) {
    assert.equal(mesh.count, 0, `${name} rendered without live anchors`);
    assert.equal(mesh.visible, false, `${name} stayed visible without live anchors`);
  }
});

test("reactive profiles drive fireflies and bell response", () => {
  const { rig, game } = makeFixture();
  game.env.weather = "CLEAR";
  rig.update(0.1, 1000);
  const rest = rig.debug();
  rig.react(1000, { kind: "fireflies", power: 0.8, durationMs: 500 });
  rig.update(0.1, 1100);
  const lit = rig.debug();
  assert.equal(lit.reactionKind, "fireflies");
  assert.ok(lit.fireflyAmt > rest.fireflyAmt);
  rig.react(1100, { kind: "bell", power: 1, durationMs: 500 });
  rig.update(0.1, 1200);
  const bell = rig.debug();
  assert.equal(bell.reactionKind, "bell");
  assert.ok(bell.eerieAmt > lit.eerieAmt);
  rig.update(0.1, 2000);
  assert.equal(rig.debug().reaction, 0);
  assert.equal(rig.debug().reactionKind, "");
});
