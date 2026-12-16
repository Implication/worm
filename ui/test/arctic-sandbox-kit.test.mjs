// issue #256 (M3 part 2) — ARCTIC glacier-outpost Sandbox kit, signature
// candidate and spectator roster. Pure modules: no DOM, no three.js.
import test from "node:test";
import assert from "node:assert/strict";
import { ARCH_REGISTRY, resolveArchitecture, structureAt } from "../src/architecture.js";
import { sandboxSkin } from "../src/data.js";
import { collectSignatureCandidates, SIG_TTL_SANDBOX, SIG_TTL_ARENA } from "../src/signature-shots.js";
import { SPECTATOR_WORLDS } from "../src/spectator.js";
import { readFileSync } from "node:fs";

const ARCTIC = resolveArchitecture("ARCTIC", null);
const SEED = 1337;
const T0 = 1000;

function pool(records, cap = 8) {
  const arr = Array.from({ length: cap }, () => ({ x: 0, y: 0, z: 0, kind: "", id: "" }));
  records.forEach((r, i) => Object.assign(arr[i], r));
  arr.n = records.length;
  return arr;
}

test("resolveArchitecture('ARCTIC') ships the outpost kit + glacier skin", () => {
  assert.equal(ARCTIC.id, "ARCTIC");
  assert.equal(ARCTIC.arctic?.style, "glacier-outpost");
  assert.deepEqual(ARCTIC.structures.map((b) => b.id),
    ["stilt-cabin", "prism-arch", "radio-mast", "glacial-ridge"]);
  assert.deepEqual(ARCTIC.landmarks.map((b) => b.id), ["observatory-ridge", "lift-station"]);
  assert.ok(sandboxSkin("ARCTIC").groundY, "ARCTIC must carry terraced strata");
  assert.equal(ARCH_REGISTRY.ARCTIC.arctic.style, "glacier-outpost");
});

test("ARCTIC kit is isolated: no other theme gains the arctic layer", () => {
  for (const theme of ["CYBER", "GARDEN", "VOLCANO", "CHRISTMAS", "HALLOWEEN"]) {
    assert.equal(resolveArchitecture(theme, null).arctic, null, `${theme} leaked arctic layer`);
  }
});

test("structureAt places every ARCTIC facade in positive and negative chunks", () => {
  const seenPos = new Set(), seenNeg = new Set();
  for (let y = 0; y < 300; y += 3) for (let x = 0; x < 300; x += 3) {
    const st = structureAt(SEED, x, y, ARCTIC);
    if (st) seenPos.add(st.id);
  }
  for (let y = -400; y < -100; y += 2) for (let x = -400; x < -100; x += 2) {
    const st = structureAt(SEED, x, y, ARCTIC);
    if (st) seenNeg.add(st.id);
  }
  const all = ["stilt-cabin", "prism-arch", "radio-mast", "glacial-ridge", "observatory-ridge", "lift-station"];
  for (const id of all) {
    assert.ok(seenPos.has(id), `positive chunks missing ${id}`);
    assert.ok(seenNeg.has(id), `negative chunks missing ${id}`);
  }
});

function arcticInput(over = {}) {
  return {
    theme: "ARCTIC", sandbox: true, now: T0, generation: 5,
    subject: { x: 0, y: 0.4, z: 0 }, focus: { x: 20, z: 0 },
    cx: 10, cz: 0, window: { ox: 10, oy: 0, half: 30 },
    arctic: {
      station: pool([{ x: 20, y: 2.4, z: 0, kind: "station", id: "lift-station" }]),
      dome: pool([{ x: 0, y: 0, z: 0, kind: "dome", id: "observatory-dome" }]),
    },
    ...over,
  };
}

test("ARCTIC signature: bounded station-to-observatory ascent candidate", () => {
  const out = collectSignatureCandidates(arcticInput());
  assert.equal(out.length, 1);
  const r = out[0];
  assert.ok(Object.isFrozen(out) && Object.isFrozen(r) && Object.isFrozen(r.frame));
  assert.equal(r.theme, "ARCTIC");
  assert.equal(r.kind, "ascent");
  assert.ok(r.id.startsWith("sig:arctic:ascent:"));
  assert.equal(r.generation, 5);
  assert.ok(r.frame.dist >= 20 && r.frame.dist <= 40);
});

test("ARCTIC signature: suppressed when either anchor is missing or evicted", () => {
  const cases = [
    { station: pool([]), dome: pool([{ x: 0, z: 0, kind: "dome" }]) },
    { station: pool([{ x: 20, z: 0, kind: "station" }]), dome: pool([]) },
  ];
  for (const arctic of cases) {
    assert.equal(collectSignatureCandidates(arcticInput({ arctic })).length, 0);
  }
  assert.equal(collectSignatureCandidates(arcticInput({
    window: { ox: 100, oy: 100, half: 12 },
  })).length, 0, "anchors outside the loaded window are suppressed");
  assert.equal(collectSignatureCandidates(arcticInput({
    arctic: { station: pool([{ x: 5, y: 0, z: 0, kind: "station" }]), dome: pool([{ x: 0, z: 0, kind: "dome" }]) },
  })).length, 0, "too-close span is suppressed");
});

test("spectator roster includes ARCTIC", () => {
  assert.ok(SPECTATOR_WORLDS.includes("ARCTIC"));
});

test("ARCTIC signature: geometry composes station foreground toward ridge dome", () => {
  const out = collectSignatureCandidates(arcticInput({
    arctic: {
      station: pool([{ x: 20, y: 2.4, z: 0, kind: "station", id: "lift-station" }]),
      dome: pool([{ x: 0, y: 0, z: 0, kind: "dome", id: "observatory-dome" }]),
    },
  }));
  assert.equal(out.length, 1);
  const r = out[0];
  const span = 20;
  assert.ok(Math.abs(r.frame.az - Math.atan2(20, 0)) < 1e-12);
  assert.equal(r.frame.el, 0.42);
  assert.equal(r.frame.dist, 20);
  assert.ok(Math.abs(r.x - (0 + 20 * 0.58)) < 1e-12);
  assert.ok(Math.abs(r.y - (2.4 + 1.8)) < 1e-12);
  assert.ok(Math.abs(r.z - 0) < 1e-12);
  assert.ok(Math.abs(r.radius - (span / 2 + 4)) < 1e-12);
  assert.equal(r.expiresAt - T0, SIG_TTL_SANDBOX);
});

test("ARCTIC signature: picks station nearest focus then its nearest dome", () => {
  const out = collectSignatureCandidates(arcticInput({
    focus: { x: 18, z: 0 },
    arctic: {
      station: pool([
        { x: -80, y: 1, z: 0, kind: "station" },
        { x: 20, y: 2, z: 0, kind: "station" },
      ]),
      dome: pool([
        { x: 0, y: 0, z: 0, kind: "dome" },
        { x: 30, y: 0, z: 0, kind: "dome" },
      ]),
    },
  }));
  assert.equal(out.length, 1);
  assert.ok(out[0].id.startsWith("sig:arctic:ascent:20:"));
  // Station (20,0) pairs with dome (30,0), not the dome nearer focus.
  assert.equal(out[0].x, 30 + (20 - 30) * 0.58);
});

test("ARCTIC signature: generation bumps stamp records while ID stays anchor-stable", () => {
  const a = collectSignatureCandidates(arcticInput({ generation: 11 }));
  const b = collectSignatureCandidates(arcticInput({ generation: 12 }));
  assert.equal(a.length, 1);
  assert.equal(b.length, 1);
  assert.equal(a[0].id, b[0].id);
  assert.equal(a[0].generation, 11);
  assert.equal(b[0].generation, 12);
});

test("ARCTIC signature: expiry horizon — sandbox 6s, arena 30s", () => {
  const sand = collectSignatureCandidates(arcticInput({ sandbox: true }));
  assert.equal(sand[0].expiresAt - T0, SIG_TTL_SANDBOX);
  const arena = collectSignatureCandidates(arcticInput({ sandbox: false }));
  assert.equal(arena[0].expiresAt - T0, SIG_TTL_ARENA);
});

test("ARCTIC signature: window eviction suppresses, revisit restores the same anchor ID", () => {
  const before = collectSignatureCandidates(arcticInput());
  assert.equal(before.length, 1);
  const evicted = collectSignatureCandidates(arcticInput({
    window: { ox: 900, oy: 900, half: 20 },
  }));
  assert.deepEqual([...evicted], []);
  const revisited = collectSignatureCandidates(arcticInput({
    window: { ox: 10, oy: 0, half: 30 },
    generation: 9,
  }));
  assert.equal(revisited.length, 1);
  assert.equal(revisited[0].id, before[0].id);
  assert.equal(revisited[0].generation, 9);
});

test("ARCTIC signature: non-finite anchors suppress rather than fabricating at origin", () => {
  const out = collectSignatureCandidates(arcticInput({
    arctic: {
      station: pool([{ x: NaN, y: 2, z: 0, kind: "station" }]),
      dome: pool([{ x: 0, y: 0, z: 0, kind: "dome" }]),
    },
  }));
  assert.deepEqual([...out], []);
});

test("ARCTIC signature: deterministic and read-only", () => {
  const input = arcticInput();
  const stationBefore = JSON.stringify(input.arctic.station);
  const domeBefore = JSON.stringify(input.arctic.dome);
  const a = collectSignatureCandidates(input);
  const b = collectSignatureCandidates(input);
  assert.deepEqual(a[0], b[0]);
  assert.equal(JSON.stringify(input.arctic.station), stationBefore);
  assert.equal(JSON.stringify(input.arctic.dome), domeBefore);
});

test("ARCTIC renderer kit replaces city chrome and handles every authored facade", () => {
  const src = readFileSync(new URL("../src/renderer.js", import.meta.url), "utf8");
  assert.match(src, /const districts = !volcanoKitOn && !arcticKitOn && districtActive\(obs\)/);
  const facades = new Set([
    ...ARCTIC.structures.flatMap((b) => b.facades),
    ...ARCTIC.landmarks.flatMap((b) => b.facades),
  ]);
  const setMatch = src.match(/const ARCTIC_KIT_FACADES = new Set\(\[([^\]]+)\]\);/);
  assert.ok(setMatch, "ARCTIC_KIT_FACADES set must exist");
  const painted = new Set([...setMatch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  for (const f of facades) assert.ok(painted.has(f), `facade ${f} missing from ARCTIC_KIT_FACADES`);
  for (const f of painted) {
    assert.ok(src.includes(`s.facade === "${f}"`), `facade ${f} has no arctic kit writer branch`);
  }
  // The ground-tier ARCTIC palette must not fall through to the dark WATER dim.
  assert.match(src, /else if \(arcticKitOn\) \{[\s\S]{0,180}band === BAND\.WATER/);
});

test("inactive christmas kit leaves the shared garden/arctic pools intact", () => {
  const src = readFileSync(new URL("../src/renderer.js", import.meta.url), "utf8");
  const start = src.indexOf("function writeChristmasKit()");
  assert.ok(start >= 0, "writeChristmasKit must exist");
  const end = src.indexOf("\n      }", start);
  const guard = src.slice(start, end);
  assert.ok(guard.includes("if (!xmasKitOn) return;"), "inactive christmas kit must return without touching sandGarden");
  assert.ok(!guard.includes("sandGarden.count"), "writeChristmasKit must not clear the shared ARCTIC/GARDEN kit pool");

  const kitSrc = readFileSync(new URL("../src/engine/kits/christmas-kit.js", import.meta.url), "utf8");
  assert.ok(kitSrc.includes("if (!xmasKitOn) return;"), "christmas-kit module must return early without clearing shared pools");
  assert.ok(!kitSrc.includes("solidPool.clear()"), "christmas-kit module must not clear the shared ARCTIC/GARDEN pool");
});

test("fog weather hides sandbox glow layers (windows, neon strips, steam)", () => {
  const src = readFileSync(new URL("../src/renderer.js", import.meta.url), "utf8");
  const m = src.match(/function applyDecorFog\(on\) \{([\s\S]*?)\n      \}/);
  assert.ok(m, "applyDecorFog must exist");
  for (const mat of ["matSandGlow", "matWindow", "matPlume"]) {
    assert.ok(m[1].includes(mat), `${mat} must follow decorFog`);
  }
  assert.match(m[1], /m\.fog = on/);
});
