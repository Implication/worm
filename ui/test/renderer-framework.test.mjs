import test from "node:test";
import assert from "node:assert/strict";

import { createInstancedPool } from "../src/engine/instanced-pool.js";
import { rayHitsBox, createLandmarkSiteController } from "../src/engine/landmark-site-controller.js";
import { writeZenGardenKit } from "../src/engine/kits/garden-kit.js";
import { writeChristmasKit } from "../src/engine/kits/christmas-kit.js";
import { writeTowerKits } from "../src/engine/kits/tower-kits.js";
import { createFairyAnimator } from "../src/engine/fairy-lights.js";

function makeFakeColor(initial = "#ffffff") {
  const c = { r: 1, g: 1, b: 1, hex: 0xffffff };
  c.set = (v) => {
    if (typeof v === "number") c.hex = v;
    else if (typeof v === "string") c.hex = parseInt(v.replace("#", ""), 16);
    else if (v && typeof v === "object" && "r" in v) {
      c.r = v.r; c.g = v.g; c.b = v.b; c.hex = v.hex ?? 0xffffff;
      return c;
    }
    c.r = ((c.hex >> 16) & 255) / 255;
    c.g = ((c.hex >> 8) & 255) / 255;
    c.b = (c.hex & 255) / 255;
    return c;
  };
  c.setRGB = (r, g, b) => { c.r = r; c.g = g; c.b = b; return c; };
  c.copy = (o) => { c.r = o.r; c.g = o.g; c.b = o.b; c.hex = o.hex; return c; };
  c.multiplyScalar = (s) => { c.r *= s; c.g *= s; c.b *= s; return c; };
  c.lerp = (o, t) => {
    c.r += (o.r - c.r) * t;
    c.g += (o.g - c.g) * t;
    c.b += (o.b - c.b) * t;
    return c;
  };
  c.set(initial);
  return c;
}

function makeFakeDummy() {
  const d = {
    position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    rotation: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    scale: { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    matrix: null,
    updateMatrix() {
      this.matrix = {
        p: [this.position.x, this.position.y, this.position.z],
        r: [this.rotation.x, this.rotation.y, this.rotation.z],
        s: [this.scale.x, this.scale.y, this.scale.z],
      };
    },
  };
  return d;
}

function makeFakeMesh(capacity) {
  return {
    capacity,
    count: 0,
    disposed: false,
    instanceMatrix: { count: capacity, needsUpdate: false },
    instanceColor: { needsUpdate: false },
    matrices: [],
    colors: [],
    setMatrixAt(i, m) { this.matrices[i] = m; },
    setColorAt(i, c) { this.colors[i] = { r: c.r, g: c.g, b: c.b }; },
    dispose() { this.disposed = true; },
  };
}

test("InstancedPool tracks cursor, clamps capacity, commits flags, clears, and disposes", () => {
  const mesh = makeFakeMesh(2);
  const dummy = makeFakeDummy();
  const scratchColor = makeFakeColor();
  const horizon = makeFakeColor("#101010");
  const pool = createInstancedPool(mesh, 3, { dummy, scratchColor });

  assert.equal(pool.count, 0);
  assert.equal(pool.capacity, 2);
  assert.equal(pool.remaining(), 2);

  pool.begin();
  assert.equal(pool.pushBox(1, 2, 3, 4, 5, 6, "#ff0000"), true);
  assert.equal(pool.pushTaperedBox(2, 3, 4, 1, 1, 1, "#00ff00", 0.5, 0.5, horizon), true);
  // Capacity overflow is silently clamped, never out-of-bounds
  assert.equal(pool.pushBox(9, 9, 9, 1, 1, 1, "#0000ff"), false);

  assert.equal(pool.count, 2);
  assert.equal(pool.remaining(), 0);

  pool.commit();
  assert.equal(mesh.count, 2);
  assert.equal(mesh.instanceMatrix.needsUpdate, true);
  assert.equal(mesh.instanceColor.needsUpdate, true);
  assert.deepEqual(mesh.matrices[0].p, [1, 2, 3]);
  assert.equal(mesh.matrices.length, 2);

  // Subsequent smaller frame resets count cleanly (no ghost tail)
  mesh.instanceMatrix.needsUpdate = false;
  pool.begin();
  pool.pushBox(0, 0, 0, 1, 1, 1, "#ffffff");
  pool.commit();
  assert.equal(mesh.count, 1);
  assert.equal(mesh.instanceMatrix.needsUpdate, true);

  pool.clear();
  assert.equal(mesh.count, 0);
  assert.equal(pool.count, 0);

  pool.dispose();
  assert.equal(mesh.disposed, true);
});

test("rayHitsBox detects interior hits, misses, and endpoint slab clamping", () => {
  // Ray from (0, 5, 10) to (0, 0, 0) crosses box centered at (0, 2.5, 5)
  assert.equal(rayHitsBox(0, 5, 10, 0, -5, -10, -1, 0, 4, 1, 5, 6), true);
  // Parallel ray offset in X misses
  assert.equal(rayHitsBox(5, 5, 10, 0, -5, -10, -1, 0, 4, 1, 5, 6), false);
  // Box beyond segment endpoint (t > 0.96) does not trigger cutaway
  assert.equal(rayHitsBox(0, 5, 10, 0, -5, -10, -1, -2, -2, 1, 0.1, -0.5), false);
});

test("LandmarkSiteController caches anchors per (theme, seed, arch), computes cutaway, and isolates unrelated themes", () => {
  let calls = 0;
  const ctrl = createLandmarkSiteController({
    theme: "CYBER",
    archMatches: (arch) => !!arch?.cyberSite,
    findSite: ({ seed }) => {
      calls++;
      return { x: 10, y: 10, gy: 0, seed };
    },
    footprint: { hw: 2, hh: 2 },
    height: 8,
  });

  const baseGame = {
    sandbox: true,
    seed: 1337,
    env: { theme: "CYBER" },
    arch: { cyberSite: true },
    worm: [{ x: 10, y: 10 }],
  };
  const camera = { position: { x: 0, y: 12, z: 20 } };
  const inWin = () => true;

  // Worm overlaps footprint -> cutaway true, cached across frames
  const st1 = ctrl.frameState({ cutawayEnabled: true, game: baseGame, camera, cx: 0, cz: 0, storyInWindow: inWin });
  assert.equal(st1.anchor.seed, 1337);
  assert.equal(st1.cut, true);
  assert.equal(calls, 1);

  const st2 = ctrl.frameState({ cutawayEnabled: true, game: baseGame, camera, cx: 0, cz: 0, storyInWindow: inWin });
  assert.equal(st2, st1); // zero allocation: same object reused
  assert.equal(calls, 1);

  // Cutaway disabled -> cut false
  const stOff = ctrl.frameState({ cutawayEnabled: false, game: baseGame, camera, cx: 0, cz: 0, storyInWindow: inWin });
  assert.equal(stOff.cut, false);

  // Seed change invalidates cache
  const stNew = ctrl.frameState({
    cutawayEnabled: true,
    game: { ...baseGame, seed: 4242, worm: [{ x: 40, y: 40 }] },
    camera,
    cx: 0,
    cz: 0,
    storyInWindow: inWin,
  });
  assert.equal(stNew.anchor.seed, 4242);
  assert.equal(stNew.cut, false);
  assert.equal(calls, 2);

  // Unrelated theme -> inactive
  const stOther = ctrl.frameState({
    cutawayEnabled: true,
    game: { ...baseGame, env: { theme: "GARDEN" } },
    camera,
    cx: 0,
    cz: 0,
    storyInWindow: inWin,
  });
  assert.equal(stOther.anchor, null);
  assert.equal(stOther.cut, false);

  // Only the camera ray crosses the site. Re-entering must re-resolve it.
  const frame = { cutawayEnabled: true, game: baseGame, camera, cx: 0, cz: 0, storyInWindow: inWin };
  baseGame.worm[0].y = 0;
  camera.position.x = 10;
  assert.equal(ctrl.frameState(frame).cut, true);
  baseGame.sandbox = false;
  assert.equal(ctrl.frameState(frame).anchor, null);
  baseGame.sandbox = true;
  assert.equal(ctrl.frameState(frame).cut, true);
  assert.equal(calls, 4);
  assert.equal(ctrl.frameState({ ...frame, storyInWindow: () => false }).cut, false);
});

test("extracted kit writers emit deterministic instances and clean up on inactive themes", () => {
  const dummy = makeFakeDummy();
  const scratchColor = makeFakeColor();
  const horizon = makeFakeColor("#101420");
  const gardenMesh = makeFakeMesh(256);
  const glowMesh = makeFakeMesh(128);
  const gardenPool = createInstancedPool(gardenMesh, 256, { dummy, scratchColor });
  const glowPool = createInstancedPool(glowMesh, 128, { dummy, scratchColor });

  const xmasAnchors = { firs: Array.from({ length: 4 }, () => ({ x: 0, z: 0, gy: 0, h: 0, crownY: 0, star: 0, starY: 0, lights: 0 })) };
  xmasAnchors.firs.n = 0;

  // CHRISTMAS kit emits chalet + greatfir + fills star anchor
  writeChristmasKit({
    game: { seed: 1337, env: { theme: "CHRISTMAS" }, arch: { christmas: { style: "alpine-market" } } },
    structSlots: [
      { facade: "chalet", ax: 4, ay: 4, fw: 3, fh: 3, height: 4, gy: 0, taper: 1 },
      { facade: "greatfir", ax: 8, ay: 8, fw: 3, fh: 3, height: 5, gy: 0, taper: 1 },
    ],
    structSlotCount: 2,
    cx: 0,
    cz: 0,
    horizonColor: horizon,
    scratchColor,
    solidPool: gardenPool,
    glowPool,
    christmasAnchors: xmasAnchors,
  });
  assert.deepEqual([gardenMesh.count, glowMesh.count], [30, 19]);
  assert.equal(xmasAnchors.firs[0].starY, 5.16);
  assert.equal(xmasAnchors.firs.n, 1);
  assert.equal(xmasAnchors.firs[0].star, 1);
  // issue #251: the kit records its breathing window glow — the chalet's four
  // windows, with the fog-blended base colour captured at write time.
  const warmWin = glowMesh.userData.warmWindows;
  assert.ok(Array.isArray(warmWin), "kit must record warm window instances");
  assert.equal(warmWin.length, 4, "the chalet contributes its four windows");
  for (const rec of warmWin) {
    assert.ok(rec.instance >= 0 && rec.instance < glowMesh.count, "instance in range");
    assert.ok(rec.r > 0 && rec.g > 0 && rec.b > 0, "base colour captured");
    assert.ok(rec.phase >= -6.2832 && rec.phase <= 6.2832, "phase in range");
  }

  // Inactive theme leaves the shared GARDEN/ARCTIC pool intact (#257).
  const prevSolid = gardenMesh.count;
  const prevGlow = glowMesh.count;
  writeChristmasKit({
    game: { seed: 1337, env: { theme: "ARCTIC" }, arch: {} },
    structSlots: [],
    structSlotCount: 0,
    cx: 0,
    cz: 0,
    horizonColor: horizon,
    solidPool: gardenPool,
    glowPool,
    christmasAnchors: xmasAnchors,
  });
  assert.equal(gardenMesh.count, prevSolid);
  assert.equal(glowMesh.count, prevGlow);

  // GARDEN kit emits teahouse + lantern and records lantern anchor
  const gardenAnchors = {
    pagodas: Object.assign(Array.from({ length: 4 }, () => ({})), { n: 0 }),
    torii: Object.assign(Array.from({ length: 4 }, () => ({})), { n: 0 }),
    lanterns: Object.assign(Array.from({ length: 4 }, () => ({})), { n: 0 }),
    bamboos: Object.assign(Array.from({ length: 4 }, () => ({ ox: [0, 0, 0, 0], oz: [0, 0, 0, 0] })), { n: 0 }),
    trees: Object.assign(Array.from({ length: 4 }, () => ({})), { n: 0 }),
    waters: Object.assign([], { n: 0 }),
    bridges: Object.assign([], { n: 0 }),
  };
  writeZenGardenKit({
    game: { seed: 1337, env: { theme: "GARDEN" }, arch: { garden: { style: "zen" } } },
    structSlots: [
      { facade: "teahouse", ax: 2, ay: 2, fw: 3, fh: 3, height: 3, gy: 0, taper: 1 },
      { facade: "lantern", ax: 6, ay: 6, fw: 1, fh: 1, height: 2, gy: 0, taper: 1 },
    ],
    structSlotCount: 2,
    cx: 0,
    cz: 0,
    horizonColor: horizon,
    scratchColor,
    solidPool: gardenPool,
    glowPool,
    gardenAnchors,
  });
  assert.deepEqual([gardenMesh.count, glowMesh.count], [22, 3]);
  assert.equal(gardenAnchors.lanterns[0].capY, 1.56);
  assert.equal(gardenAnchors.lanterns.n, 1);

  // Tower kit emits tower + strip + cap + window instances without throwing
  const towersPool = createInstancedPool(makeFakeMesh(64), 64, { dummy, scratchColor });
  const towerCutPool = createInstancedPool(makeFakeMesh(64), 64, { dummy, scratchColor });
  const capsPool = createInstancedPool(makeFakeMesh(64), 64, { dummy, scratchColor });
  const stripsPool = createInstancedPool(makeFakeMesh(128), 128, { dummy, scratchColor });
  const windowsPool = createInstancedPool(makeFakeMesh(256), 256, { dummy, scratchColor });
  const cablesPool = createInstancedPool(makeFakeMesh(32), 32, { dummy, scratchColor });

  writeTowerKits({
    ts: 1000,
    game: { seed: 1337, env: { theme: "CYBER", weather: "CLEAR" }, arch: null, ledger: null },
    tune: null,
    volcanoKitOn: false,
    volcanoKit: null,
    cyberCity: true,
    cx: 0,
    cz: 0,
    dummy,
    tmpColor: makeFakeColor(),
    sandCapC: makeFakeColor("#dce9ff"),
    sandGlowC: makeFakeColor(),
    sandWinC: makeFakeColor(),
    sandStructBody: makeFakeColor(),
    sandStructEdge: makeFakeColor(),
    horizonColor: horizon,
    coatTints: [null],
    towerSlots: [{ x: 2, y: 2, gy: 0, w: 1, h: 4, yaw: 0, r: 0.4, g: 0.5, b: 0.6, taper: 1, strips: 2, h2: 123 }],
    towerCount: 1,
    cutMark: new Uint8Array(4),
    structSlots: [{ facade: "grid", ax: 10, ay: 10, fw: 2, fh: 2, height: 6, gy: 0, taper: 1, tiers: 2, isLandmark: false, damaged: false, beacon: true }],
    structSlotCount: 1,
    structCutMark: new Uint8Array(4),
    tallIdxBuf: new Int16Array(64),
    gardenKitFacades: new Set(["torii"]),
    xmasKitFacades: new Set(["chalet"]),
    arcticKitFacades: new Set(["stilt-cabin"]),
    pools: { towers: towersPool, towerCut: towerCutPool, caps: capsPool, strips: stripsPool, windows: windowsPool, cables: cablesPool },
  });
  assert.deepEqual([towersPool, capsPool, stripsPool, windowsPool, cablesPool].map(p => p.mesh.count), [3, 1, 3, 84, 0]);
  assert.deepEqual(towersPool.mesh.matrices[0], { p: [2, 1.98, 2], r: [0, 0, 0], s: [1, 4, 1] });
  assert.deepEqual(capsPool.mesh.matrices[0].p, [2, 4.035, 2]);
});

test("Christmas kit publishes surface anchors from its authored geometry", () => {
  const dummy = makeFakeDummy();
  const scratchColor = makeFakeColor();
  const horizon = makeFakeColor("#101420");
  const solidPool = createInstancedPool(makeFakeMesh(1024), 1024, { dummy, scratchColor });
  const glowPool = createInstancedPool(makeFakeMesh(256), 256, { dummy, scratchColor });
  const slots = (n, extra = {}) => Object.assign(
    Array.from({ length: n }, () => ({ x: 0, z: 0, gy: 0, ...extra })), { n: 0 });
  const christmasAnchors = {
    chalets: slots(3, { doorZ: 0, roofY: 0, chimneyX: 0, chimneyY: 0, chimneyZ: 0 }),
    stalls: slots(1, { facing: 0, awningY: 0, phase: 0 }),
    station: slots(1, { deckY: 0, canopyY: 0, signX: 0, signY: 0, signZ: 0, berthX: 0, berthZ: 0, facing: 0 }),
    firs: slots(1, { h: 0, crownY: 0, star: 0, starY: 0, lights: 0 }),
  };
  writeChristmasKit({
    game: { seed: 1337, env: { theme: "CHRISTMAS" }, arch: { christmas: { style: "alpine-market" } } },
    structSlots: [
      { facade: "chalet", ax: 4, ay: 4, fw: 3, fh: 3, height: 4, gy: 2, taper: 1 },
      { facade: "stall", ax: 8, ay: 8, fw: 2, fh: 2, height: 2, gy: 1, taper: 1 },
      { facade: "workshop", ax: 12, ay: 12, fw: 2, fh: 2, height: 3, gy: 0, taper: 1 },
      { facade: "station", ax: 4, ay: 12, fw: 3, fh: 3, height: 3, gy: 0, taper: 1 },
      { facade: "greatfir", ax: 12, ay: 4, fw: 3, fh: 3, height: 5, gy: 0, taper: 1 },
    ],
    structSlotCount: 5, cx: 0, cz: 0, horizonColor: horizon, scratchColor,
    solidPool, glowPool, christmasAnchors,
  });
  assert.equal(christmasAnchors.chalets.n, 2);
  const chalet = christmasAnchors.chalets[0];
  assert.ok(Math.abs(chalet.roofY - 4.87) < 1e-9, "roof anchor is the snow-cap top");
  assert.ok(Math.abs(chalet.chimneyY - 4.91) < 1e-9, "chimney anchor is the stack cap top");
  assert.notEqual(chalet.chimneyZ, chalet.z, "chimney anchor includes its authored Z offset");
  assert.equal(christmasAnchors.chalets[1].hasChimney, false, "workshop has no chimney stack");
  assert.equal(christmasAnchors.chalets[1].chimneyY, null);
  assert.equal(christmasAnchors.stalls.n, 1);
  assert.ok(Math.abs(christmasAnchors.stalls[0].awningY - 2.6) < 1e-9,
    "stall anchor is the awning snow-cap top");
  assert.equal(christmasAnchors.stalls[0].x, 8.5);
  assert.equal(christmasAnchors.stalls[0].z, 8.5);
  assert.equal(christmasAnchors.station.n, 1);
  assert.equal(christmasAnchors.firs.n, 1);
});

test("sandbox Christmas lights use the fairy pool and halo, not glow boxes", () => {
  const dummy = makeFakeDummy();
  const scratchColor = makeFakeColor();
  const horizon = makeFakeColor("#101420");
  const solidMesh = makeFakeMesh(256);
  const glowMesh = makeFakeMesh(128);
  const fairyMesh = makeFakeMesh(256);
  fairyMesh.geometry = { isSphereGeometry: true };
  const solidPool = createInstancedPool(solidMesh, 256, { dummy, scratchColor });
  const glowPool = createInstancedPool(glowMesh, 128, { dummy, scratchColor });
  const fairyPool = createInstancedPool(fairyMesh, 256, { dummy, scratchColor });
  const halo = {
    items: [],
    colors: [],
    begin() { this.items = []; },
    add(x, y, z, color) { this.items.push({ x, y, z, color }); return this.items.length - 1; },
    setColor(index, color) { this.colors[index] = { r: color.r, g: color.g, b: color.b }; },
    commit() { this.committed = true; },
  };
  const anchors = { firs: Object.assign(Array.from({ length: 2 }, () => ({})), { n: 0 }) };

  const fairyAnimator = writeChristmasKit({
    game: { seed: 1337, env: { theme: "CHRISTMAS" }, arch: { christmas: { style: "alpine-market" } } },
    structSlots: [
      { facade: "chalet", ax: 4, ay: 4, fw: 3, fh: 3, height: 4, gy: 0, taper: 1 },
      { facade: "greatfir", ax: 12, ay: 12, fw: 3, fh: 3, height: 5, gy: 0, taper: 1 },
    ],
    structSlotCount: 2,
    cx: 0,
    cz: 0,
    horizonColor: horizon,
    solidPool,
    glowPool,
    fairyPool,
    fairyHalo: halo,
    scratchColor,
    christmasAnchors: anchors,
  });

  assert.ok(fairyMesh.count >= 40, `expected rounded bulbs and cables, got ${fairyMesh.count}`);
  assert.equal(glowMesh.count, 4, "only warm window glow should remain in the glow pool");
  assert.ok(halo.items.length >= 25, "bulbs need a soft halo");
  assert.equal(halo.committed, true);
  assert.ok(fairyMesh.matrices.some((m) => m && (m.r[1] !== 0 || m.r[2] !== 0)),
    "tree cable segments need real 3D orientation");
  assert.equal(anchors.firs[0].lights, 24);

  assert.ok(fairyAnimator, "fairy kit must return its shared animator");
  const before = fairyMesh.colors.map((c) => ({ r: c.r, g: c.g, b: c.b }));
  const haloBefore = halo.items.map((item) => {
    const c = scratchColor.set(item.color);
    return { r: c.r, g: c.g, b: c.b };
  });
  fairyAnimator.update(700);
  let litMoved = 0;
  let wireMoved = 0;
  for (const part of fairyMesh.userData.fairyParts) {
    const c = fairyMesh.colors[part.instance];
    const b = before[part.instance];
    const delta = Math.abs(c.r - b.r) + Math.abs(c.g - b.g) + Math.abs(c.b - b.b);
    if (part.kind === "wire") wireMoved += delta > 1e-4 ? 1 : 0;
    else if (delta > 1e-4) litMoved++;
  }
  assert.ok(litMoved > 0, "sandbox bulbs and icicles must twinkle");
  assert.equal(wireMoved, 0, "sandbox cables must stay fixed");
  assert.ok(halo.colors.some((c, i) => {
    const b = haloBefore[i];
    return b && (Math.abs(c.r - b.r) + Math.abs(c.g - b.g) + Math.abs(c.b - b.b) > 1e-4);
  }), "sandbox halos must follow the fairy animation");
});

test("fairy lights use the renderer millisecond clock without strobing", () => {
  const mesh = makeFakeMesh(1);
  const animator = createFairyAnimator({
    mesh,
    parts: [{ kind: "bulb", instance: 0, color: "#ffffff", x: 0, y: 0, z: 0, phase: 0 }],
    scratchColor: makeFakeColor(),
  });

  animator.update(1000);
  const first = { ...mesh.colors[0] };
  animator.update(1016.7);
  const next = { ...mesh.colors[0] };
  const frameDelta = Math.abs(first.r - next.r) + Math.abs(first.g - next.g)
    + Math.abs(first.b - next.b);

  assert.ok(frameDelta < 0.02,
    `one 16.7 ms frame changed the bulb by ${frameDelta}; lights are strobing`);
});

test("fairy sparkle stays continuous through its former threshold", () => {
  const mesh = makeFakeMesh(1);
  const phase = (Math.PI / 2 - 2.3) / 3.1;
  const animator = createFairyAnimator({
    mesh,
    parts: [{ kind: "bulb", instance: 0, color: "#ffffff", x: 0, y: 0, z: 0, phase }],
    scratchColor: makeFakeColor(),
  });

  let previous = null;
  let maxDelta = 0;
  for (let frame = 0; frame <= 240; frame++) {
    animator.update(1000 + frame * (1000 / 60));
    const color = mesh.colors[0];
    if (previous) {
      const delta = Math.abs(color.r - previous.r) + Math.abs(color.g - previous.g)
        + Math.abs(color.b - previous.b);
      maxDelta = Math.max(maxDelta, delta);
    }
    previous = { ...color };
  }

  assert.ok(maxDelta < 0.02,
    `sparkle crossed a threshold with a ${maxDelta} RGB frame delta`);
});

test("fairy icicles keep a gentle per-frame cadence", () => {
  const mesh = makeFakeMesh(1);
  const animator = createFairyAnimator({
    mesh,
    parts: [{ kind: "icicle", instance: 0, color: "#ffffff", x: 0, y: 0, z: 0, drip: 0 }],
    scratchColor: makeFakeColor(),
  });

  let previous = null;
  let maxDelta = 0;
  for (let frame = 0; frame <= 240; frame++) {
    animator.update(1000 + frame * (1000 / 60));
    const color = mesh.colors[0];
    if (previous) {
      const delta = Math.abs(color.r - previous.r) + Math.abs(color.g - previous.g)
        + Math.abs(color.b - previous.b);
      maxDelta = Math.max(maxDelta, delta);
    }
    previous = { ...color };
  }

  assert.ok(maxDelta < 0.02,
    `icicle changed by ${maxDelta} RGB units in one frame`);
});
