import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ARCH_REGISTRY, defaultArchitecture, resolveArchitecture, structureAt,
} from "../src/architecture.js";
import { sandboxSkin, THEME_REGISTRY } from "../src/data.js";
import {
  makeDuskSandboxAnchors, populateDuskSandboxAnchors, writeDuskHorizon, writeDuskKit,
} from "../src/engine/kits/dusk-kit.js";

const SEED = 1337;
const DUSK = resolveArchitecture("DUSK", null);

function fakePool() {
  return {
    count: 0,
    begin() { this.count = 0; },
    clear() { this.count = 0; },
    commit() {},
    pushBox() { this.count++; return true; },
    pushTaperedBox(...args) {
      this.count++;
      (this.boxes ||= []).push(args);
      return true;
    },
  };
}

function anchorsFor(x0, y0, width = 72, height = 72, cx = x0 + width / 2, cz = y0 + height / 2) {
  const anchors = makeDuskSandboxAnchors();
  populateDuskSandboxAnchors(anchors, {
    seed: SEED, arch: DUSK, x0, y0, width, height, cx, cz,
  });
  return anchors;
}

test("DUSK ships an isolated valley-graveyard render layer", () => {
  assert.equal(DUSK.id, "DUSK");
  assert.equal(DUSK.dusk?.style, "valley-graveyard");
  assert.equal(DUSK.props.pct, 0);
  assert.deepEqual(DUSK.structures.map((b) => b.id), [
    "tombstone", "cross", "dead-tree", "cypress", "skeleton", "iron-fence",
    "low-wall", "lantern", "mausoleum",
  ]);
  assert.deepEqual(DUSK.landmarks.map((b) => b.id), ["chapel", "gate"]);
  assert.equal(ARCH_REGISTRY.DUSK.dusk.style, "valley-graveyard");
  assert.equal(defaultArchitecture().dusk, null);
  assert.equal(defaultArchitecture().structures.length, 0);
  for (const theme of ["DEFAULT", "CYBER", "GARDEN", "CHRISTMAS", "ARCTIC"]) {
    assert.equal(resolveArchitecture(theme, null).dusk, null, `${theme} inherited DUSK`);
  }
});

test("DUSK placement is deterministic in negative chunks and keeps the spawn clearing", () => {
  const seen = new Set();
  for (let sy = -30; sy < 30; sy++) {
    for (let sx = -30; sx < 30; sx++) {
      const x = sx * DUSK.slot, y = sy * DUSK.slot;
      const a = structureAt(SEED, x, y, DUSK);
      const b = structureAt(SEED, x, y, DUSK);
      assert.deepEqual(a, b);
      if (!a) continue;
      seen.add(a.id);
      assert.equal(a.ax <= 3 && a.ax + a.fw - 1 >= -3 && a.ay <= 3 && a.ay + a.fh - 1 >= -3, false);
    }
  }
  for (const id of ["tombstone", "cross", "dead-tree", "cypress", "skeleton", "iron-fence", "low-wall", "lantern", "mausoleum", "chapel", "gate"]) {
    assert.ok(seen.has(id), `missing ${id}`);
  }
});

test("streamed DUSK anchors repopulate deterministically and expire with the window", () => {
  const anchors = makeDuskSandboxAnchors();
  const populate = (x0, y0, width = 72, height = 72) => populateDuskSandboxAnchors(anchors, {
    seed: SEED, arch: DUSK, x0, y0, width, height, cx: x0 + width / 2, cz: y0 + height / 2,
  });
  populate(-36, -36);
  assert.ok(anchors.items.length > 0);
  assert.ok(anchors.gen > 0);
  assert.ok(anchors.items.every((a) => a.gen === anchors.gen));
  const ids = anchors.items.map((a) => a.id);
  const poolNames = ["gate", "chapel", "lanterns", "roosts", "mist", "surfaces", "skeletons", "deadTrees"];
  const poolIds = () => Object.fromEntries(poolNames.map((name) => [name,
    anchors[name].slice(0, anchors[name].n).map((a) => a.id)]));
  const firstPools = poolIds();
  const firstGen = anchors.gen;
  populate(500, 500, 16, 16);
  assert.equal(anchors.items.some((a) => ids.includes(a.id)), false);
  for (const name of poolNames) {
    assert.ok(anchors[name].slice(0, anchors[name].n).every((a) => a.gen === anchors.gen),
      `${name} retained a stale generation`);
    assert.equal(anchors[name].slice(0, anchors[name].n).some((a) => firstPools[name].includes(a.id)), false,
      `${name} retained an evicted anchor`);
  }
  populate(-36, -36);
  assert.deepEqual(anchors.items.map((a) => a.id), ids);
  assert.deepEqual(poolIds(), firstPools);
  assert.notEqual(anchors.gen, firstGen);
});

test("DUSK scatter never writes into SAFE_RADIUS", () => {
  const anchors = anchorsFor(-8, -8, 16, 16);
  for (const a of anchors.items) {
    if (a.kind === "scatter") {
      assert.equal(Math.abs(a.wx) <= 3 && Math.abs(a.wz) <= 3, false);
    }
  }
});

test("DUSK kit writes voxels and horizon hills without touching simulation chunks", () => {
  const solidPool = fakePool(), glowPool = fakePool(), horizonPool = fakePool();
  const anchors = anchorsFor(-36, -36);
  writeDuskKit({
    game: { env: { theme: "DUSK", weather: "FOG" }, sandbox: true, seed: SEED, renderArch: DUSK },
    anchors, cx: 0, cz: 0, horizonColor: { r: 0.4, g: 0.35, b: 0.45 },
    solidPool, glowPool, horizonPool,
  });
  assert.ok(solidPool.count > 0);
  assert.ok(glowPool.count > 0);
  assert.ok(horizonPool.count > 0);
  const source = readFileSync(new URL("../src/sandbox.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /dusk-kit|DUSK_KIT|renderArch/);
});

test("DUSK bone skeletons use a low horizontal ivory/parchment profile", () => {
  const anchors = anchorsFor(-36, -36);
  const skeleton = anchors.items.find((a) => a.kind === "scatter" && a.variant === "skeleton");
  assert.ok(skeleton, "missing skeleton anchor");
  const solidPool = fakePool();
  writeDuskKit({
    game: { env: { theme: "DUSK", weather: "FOG" }, sandbox: true, seed: SEED, renderArch: DUSK },
    anchors: Object.assign(makeDuskSandboxAnchors(), {
      items: [{ ...skeleton, x: 0, z: 0, gy: 0, yaw: 0, scale: 1 }],
    }),
    cx: 0, cz: 0, horizonColor: { r: 0.4, g: 0.35, b: 0.45 },
    solidPool, glowPool: fakePool(), horizonPool: fakePool(),
  });
  const boneBoxes = solidPool.boxes.filter((box) =>
    box[6] !== "#405747" && box[6] !== "#120b1d");
  assert.equal(solidPool.boxes.some((box) => box[6] === "#405747"), false,
    "skeleton must not sit on a rectangular moss slab");
  assert.ok(boneBoxes.length >= 6);
  for (const box of boneBoxes) {
    const [, y, , sx, sy, sz, color] = box;
    assert.ok(Math.max(sx, sz) >= sy * 2, `${color} bone must lie horizontally`);
    assert.ok(y + sy / 2 <= 0.24, `${color} bone must hug the ground`);
  }
  assert.ok(boneBoxes.some((box) => box[6] === "#d8cfc2"), "missing ivory bones");
  assert.ok(boneBoxes.some((box) => box[6] === "#b5a8b2"), "missing parchment skull");

  // Rotating by 90 deg must rigidly rotate local offsets (skull & eyes travel together).
  const rotPool = fakePool();
  writeDuskKit({
    game: { env: { theme: "DUSK", weather: "FOG" }, sandbox: true, seed: SEED, renderArch: DUSK },
    anchors: Object.assign(makeDuskSandboxAnchors(), {
      items: [{ ...skeleton, x: 0, z: 0, gy: 0, yaw: Math.PI / 2, scale: 1 }],
    }),
    cx: 0, cz: 0, horizonColor: { r: 0.4, g: 0.35, b: 0.45 },
    solidPool: rotPool, glowPool: fakePool(), horizonPool: fakePool(),
  });
  const skull = rotPool.boxes.find((b) => b[6] === "#b5a8b2");
  const eyes = rotPool.boxes.filter((b) => b[6] === "#120b1d");
  assert.ok(skull && eyes.length === 2, "missing rotated skull or eyes");
  assert.ok(skull[0] < -0.35 && Math.abs(skull[2]) < 0.05, "skull offset did not rotate with yaw");
  for (const eye of eyes) {
    assert.ok(Math.hypot(eye[0] - skull[0], eye[2] - skull[2]) < 0.12,
      "eye socket detached from rotated skull");
  }
});

test("inactive DUSK kit leaves the other theme pools alone", () => {
  const solidPool = fakePool(), glowPool = fakePool(), horizonPool = fakePool();
  solidPool.count = 7; glowPool.count = 5; horizonPool.count = 3;
  writeDuskKit({
    game: { env: { theme: "CYBER", weather: "CLEAR" }, sandbox: true, seed: SEED },
    anchors: makeDuskSandboxAnchors(), cx: 0, cz: 0,
    solidPool, glowPool, horizonPool,
  });
  assert.equal(solidPool.count, 7);
  assert.equal(glowPool.count, 5);
  assert.equal(horizonPool.count, 3);
});

test("DUSK registry aliases draw their intended fence and wall geometry", () => {
  const writeKind = (kind) => {
    const anchors = makeDuskSandboxAnchors();
    anchors.items = [{ gen: 1, kind, x: 0, z: 0, gy: 0, w: 1, d: 1, h: 1, scale: 1 }];
    const solidPool = fakePool();
    writeDuskKit({
      game: { env: { theme: "DUSK" }, sandbox: true, seed: SEED, renderArch: DUSK },
      anchors, solidPool, glowPool: fakePool(), horizonPool: fakePool(),
    });
    return solidPool.count;
  };
  assert.equal(writeKind("iron-fence"), 5);
  assert.equal(writeKind("low-wall"), 3);
});

test("DUSK defaults to fog and uses a muted, non-glowing sandbox skin", () => {
  assert.equal(THEME_REGISTRY.DUSK.weatherHint, "FOG");
  const skin = sandboxSkin("DUSK");
  assert.equal(skin.glowProps, false);
  assert.notEqual(skin.traceTile, "#4c1d95");
  assert.match(skin.traceTile, /^#[0-9a-f]{6}$/i);
  assert.equal(skin.groundY, undefined, "render-only kit must not add terrain strata");
});

test("DUSK streamed pools expose skeletons, dead trees, lanterns and live mist", () => {
  const anchors = anchorsFor(-36, -36);
  assert.ok(anchors.skeletons.n > 0, "missing bone-skeleton anchors");
  assert.ok(anchors.deadTrees.n > 0, "missing dead-tree/cypress anchors");
  assert.ok(anchors.roosts.n > 0, "missing tree perch anchors");
  assert.ok(anchors.lanterns.n > 0, "missing lantern anchors");
  assert.ok(anchors.mist.n > 0, "missing valley mist anchors");
  assert.ok(anchors.items.some((a) => a.kind === "skeleton" || a.variant === "skeleton"),
    "missing bone-skeleton scatter");
  assert.ok(anchors.surfaces.slice(0, anchors.surfaces.n).some((a) =>
    a.kind === "grave-headstone" || a.kind === "grave-cross" || a.kind === "grave-crypt"),
  "missing living-rig grave surfaces");
  assert.ok(anchors.mist.slice(0, anchors.mist.n).every((a) => a.axis === "x" || a.axis === "z"),
    "mist banks must match the weather consumer axis contract");
  assert.ok(anchors.mist.slice(0, anchors.mist.n).every((a) => a.gen === anchors.gen));
  assert.ok(anchors.deadTrees.slice(0, anchors.deadTrees.n).every((a) => Number.isFinite(a.x) && Number.isFinite(a.z)));
});

test("DUSK horizon and mist follow a negative streamed focus", () => {
  const writes = [];
  const pool = fakePool();
  pool.pushTaperedBox = (...args) => { writes.push(args); pool.count++; return true; };
  writeDuskHorizon(pool, SEED, 0, 0, { r: 0.4, g: 0.35, b: 0.45 }, -120, -90);
  assert.ok(writes.length > 0);
  for (const w of writes) {
    assert.ok([w[0], w[1], w[2], w[3], w[4], w[5]].every(Number.isFinite), "non-finite hill transform");
    assert.ok(w[1] > 0, `hill fell below ground: ${w[1]}`);
    assert.ok(Math.abs(w[0] + 120) < 60, `hill escaped focus: ${w[0]}`);
    assert.ok(Math.abs(w[2] + 90) < 60, `hill escaped focus: ${w[2]}`);
  }
  const anchors = anchorsFor(-156, -126, 72, 72, 0, 0);
  const mistWrites = [];
  const mistPool = fakePool();
  mistPool.pushTaperedBox = (...args) => { mistWrites.push(args); mistPool.count++; return true; };
  writeDuskKit({
    game: { env: { theme: "DUSK", weather: "FOG" }, sandbox: true, seed: SEED, renderArch: DUSK },
    anchors, cx: 0, cz: 0, horizonColor: { r: 0.4, g: 0.35, b: 0.45 },
    solidPool: fakePool(), glowPool: fakePool(), horizonPool: fakePool(), mistPool,
    focusX: -120, focusZ: -90,
  });
  assert.equal(mistWrites.length, anchors.mist.n);
  assert.ok(mistWrites.every((w) => Math.abs(w[0] + 120) < 60 && Math.abs(w[2] + 90) < 60));
});

test("DUSK horizon hills stay invariant in relative offset as the streamed window moves", () => {
  const capture = (fx, fz) => {
    const writes = [];
    const pool = fakePool();
    pool.pushTaperedBox = (...args) => { writes.push(args); pool.count++; return true; };
    writeDuskHorizon(pool, SEED, 0, 0, { r: 0.4, g: 0.35, b: 0.45 }, fx, fz);
    return writes.map((w) => [
      +(w[0] - fx).toFixed(4), +w[1].toFixed(4), +(w[2] - fz).toFixed(4),
      +w[3].toFixed(4), +w[4].toFixed(4), +w[5].toFixed(4), w[6], +w[7].toFixed(4),
    ]);
  };
  const atOrigin = capture(0, 0);
  const afterStep = capture(3, 0);
  const atNegative = capture(-120, -90);
  assert.ok(atOrigin.length >= 30, "expected overlapping horizon rings");
  assert.deepEqual(afterStep, atOrigin, "hills shifted on 3-cell window rebuild");
  assert.deepEqual(atNegative, atOrigin, "hills shifted at negative chunk coordinates");
});
