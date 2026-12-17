// Per-theme resident character contract (issue #320 — CYBER HERO first).
// Pure modules only: blueprint shape, deterministic per-resident variation,
// state/mood pose coverage, heading mapping and reduced-motion stillness.
import test from "node:test";
import assert from "node:assert/strict";
import { ARCHETYPE_IDS, THEME_CASTS } from "../src/residents.js";
import { ALL_THEMES } from "../src/data.js";
import {
  CAST_BLUEPRINTS, characterBlueprintFor, characterVariation,
} from "../src/characters/blueprints.js";
import { castPose, castYawForDir } from "../src/characters/pose.js";
import { createCastCharacters } from "../src/characters/rig.js";

const STATES = ["IDLE", "WANDER", "SHELTER", "INVESTIGATE", "VISIT"];
const MOODS = ["CALM", "CURIOUS", "ALARMED", "DELIGHTED"];
const FINITE_FIELDS = [
  "yaw", "lift", "bodyY", "bodyPitch", "headYaw", "headPitch",
  "armLX", "armLZ", "armRX", "armRZ", "legLX", "legRX", "glow",
];

// Shared well-formedness checks for every CYBER cast blueprint: unique group
// ids, acyclic group graph, finite positive part boxes, valid tones, palette
// hex strings, enough parts and a gold crest part for deterministic variation.
function assertWellFormedCast(bp, minParts) {
  assert.ok(bp && typeof bp.id === "string" && bp.id.length > 0, "blueprint has an id");
  assert.ok(typeof bp.label === "string" && bp.label.length > 0, "blueprint has a label");
  const ids = bp.groups.map((g) => g.id);
  assert.equal(new Set(ids).size, ids.length, "group ids unique");
  for (const g of bp.groups) {
    assert.ok(Array.isArray(g.pivot) && g.pivot.length === 3 && g.pivot.every(Number.isFinite));
    if (g.parent !== null) assert.ok(ids.includes(g.parent), `parent ${g.parent} exists`);
  }
  // Acyclic: walking up from every group must terminate.
  for (const g of bp.groups) {
    let cur = g, hops = 0;
    while (cur.parent !== null) {
      cur = bp.groups.find((x) => x.id === cur.parent);
      assert.ok(cur && ++hops <= ids.length, "group graph is acyclic");
    }
  }
  assert.ok(bp.parts.length >= minParts, `at least ${minParts} parts, not a single recolored box`);
  for (const p of bp.parts) {
    assert.ok(ids.includes(p.group), `part group ${p.group} exists`);
    assert.ok(p.size.every((v) => Number.isFinite(v) && v > 0), "positive box size");
    assert.ok(p.offset.every(Number.isFinite), "finite offset");
    assert.ok(["shell", "trim", "accent", "gold"].includes(p.tone), `tone ${p.tone}`);
    if (p.rot !== undefined) {
      assert.ok(Array.isArray(p.rot) && p.rot.length === 3 && p.rot.every(Number.isFinite), "rot is 3 finite radians");
    }
  }
  for (const key of ["shell", "trim", "accent", "gold"]) {
    assert.match(bp.palette[key], /^#[0-9a-f]{6}$/i, `palette.${key} is a hex color`);
  }
  assert.ok(Array.isArray(bp.palette.accents) && bp.palette.accents.length >= 2, "variation accents available");
  assert.ok(bp.parts.some((p) => p.role === "crest" && p.tone === "gold"), "crest is a gold part");
}

// Signature of a blueprint's silhouette: sorted part size/offset triples, so
// two characters with the same boxes in a different order still collide.
function silhouetteSignature(bp) {
  return JSON.stringify(
    bp.parts.map((p) => [p.group, p.size.map((v) => v.toFixed(3)), p.offset.map((v) => v.toFixed(3))]).sort(),
  );
}

test("registry: all four CYBER archetypes have blueprints; everything else falls back to the box", () => {
  const bp = characterBlueprintFor("CYBER", "HERO");
  assert.ok(bp, "CYBER HERO blueprint exists");
  assert.equal(bp.id, "cyber-hero");
  assert.ok(typeof bp.label === "string" && bp.label.length > 0);
  const villain = characterBlueprintFor("CYBER", "VILLAIN");
  assert.ok(villain, "CYBER VILLAIN blueprint exists");
  assert.equal(villain.id, "cyber-villain");
  assert.notEqual(villain.id, bp.id, "blueprint ids are unique");
  const keeper = characterBlueprintFor("CYBER", "KEEPER");
  assert.ok(keeper, "CYBER KEEPER blueprint exists");
  assert.equal(keeper.id, "cyber-keeper");
  assert.notEqual(keeper.id, bp.id, "blueprint ids are unique");
  assert.notEqual(keeper.id, villain.id, "blueprint ids are unique");
  const anomaly = characterBlueprintFor("CYBER", "ANOMALY");
  assert.ok(anomaly, "CYBER ANOMALY blueprint exists");
  assert.equal(anomaly.id, "cyber-anomaly");
  const registered = ARCHETYPE_IDS.map((arch) => {
    const b = characterBlueprintFor("CYBER", arch);
    assert.ok(b, `CYBER/${arch} resolves a blueprint`);
    return b.id;
  });
  assert.equal(new Set(registered).size, registered.length, "all CYBER blueprint ids unique");
  for (const theme of ALL_THEMES) {
    if (theme === "CYBER") continue;
    for (const arch of ARCHETYPE_IDS) {
      assert.equal(characterBlueprintFor(theme, arch), null, `${theme}/${arch} has no cast character yet`);
    }
  }
  assert.equal(characterBlueprintFor("NOT_A_THEME", "HERO"), null);
  assert.equal(characterBlueprintFor("", ""), null);
  assert.equal(characterBlueprintFor(undefined, undefined), null);
  assert.deepEqual(Object.keys(CAST_BLUEPRINTS), ["CYBER"]);
});

test("blueprint: CYBER HERO is a well-formed box character with a distinct silhouette", () => {
  const bp = characterBlueprintFor("CYBER", "HERO");
  const ids = bp.groups.map((g) => g.id);
  assert.equal(new Set(ids).size, ids.length, "group ids unique");
  for (const g of bp.groups) {
    assert.ok(Array.isArray(g.pivot) && g.pivot.length === 3 && g.pivot.every(Number.isFinite));
    if (g.parent !== null) assert.ok(ids.includes(g.parent), `parent ${g.parent} exists`);
  }
  // Acyclic: walking up from every group must terminate.
  for (const g of bp.groups) {
    let cur = g, hops = 0;
    while (cur.parent !== null) {
      cur = bp.groups.find((x) => x.id === cur.parent);
      assert.ok(cur && ++hops <= ids.length, "group graph is acyclic");
    }
  }
  assert.ok(bp.parts.length >= 10, "a real character, not a single recolored box");
  for (const p of bp.parts) {
    assert.ok(ids.includes(p.group), `part group ${p.group} exists`);
    assert.ok(p.size.every((v) => Number.isFinite(v) && v > 0), "positive box size");
    assert.ok(p.offset.every(Number.isFinite), "finite offset");
    assert.ok(["shell", "trim", "accent", "gold"].includes(p.tone), `tone ${p.tone}`);
    if (p.rot !== undefined) {
      assert.ok(Array.isArray(p.rot) && p.rot.length === 3 && p.rot.every(Number.isFinite), "rot is 3 finite radians");
    }
  }
  assert.ok(bp.parts.some((p) => p.role === "crest" && p.tone === "gold"), "crest is a gold part");
  assert.ok(bp.parts.some((p) => p.rot && p.tone === "trim"), "sentai diamond plate uses rotated trim boxes");
  for (const key of ["shell", "trim", "accent", "gold"]) {
    assert.match(bp.palette[key], /^#[0-9a-f]{6}$/i, `palette.${key} is a hex color`);
  }
  assert.ok(bp.palette.accents.length >= 2, "variation accents available");
  // The base accent matches the CYBER HERO cast identity color.
  const heroColor = (THEME_CASTS.CYBER && THEME_CASTS.CYBER.HERO && THEME_CASTS.CYBER.HERO.color) || "";
  assert.equal(bp.palette.accent.toLowerCase(), heroColor.toLowerCase());
});

test("variation: deterministic per (seed, resident id) and bounded", () => {
  const bp = characterBlueprintFor("CYBER", "HERO");
  const a = characterVariation(1337, 0, bp);
  const b = characterVariation(1337, 0, bp);
  assert.deepEqual(a, b, "same seed + resident id ⇒ identical variation");
  const otherSeed = characterVariation(1338, 0, bp);
  const otherId = characterVariation(1337, 3, bp);
  assert.notDeepEqual(a, otherSeed, "different world seed varies the resident");
  assert.notDeepEqual(a, otherId, "different resident id varies the resident");
  for (const v of [a, otherSeed, otherId]) {
    assert.ok(bp.palette.accents.includes(v.accent), "accent from the blueprint palette");
    assert.ok(v.height >= 0.94 && v.height <= 1.06, `height bounded (${v.height})`);
    assert.ok(v.crest >= 0.8 && v.crest <= 1.3, `crest bounded (${v.crest})`);
    assert.ok(v.spark >= 0 && v.spark < 1, "spark phase in [0,1)");
  }
  // Non-finite inputs never throw or produce NaN fields.
  const junk = characterVariation(NaN, undefined, bp);
  assert.ok(junk.accent && Number.isFinite(junk.height) && Number.isFinite(junk.crest));
});

test("blueprint: CYBER VILLAIN is a well-formed box character distinct from HERO", () => {
  const villain = characterBlueprintFor("CYBER", "VILLAIN");
  const hero = characterBlueprintFor("CYBER", "HERO");
  assertWellFormedCast(villain, 20);
  assert.ok(villain.parts.length >= 20, `villain has ${villain.parts.length} parts (≥ 20)`);
  assert.notEqual(villain.id, hero.id, "villain id differs from hero");
  assert.notEqual(silhouetteSignature(villain), silhouetteSignature(hero), "villain silhouette differs from hero");
  assert.ok(villain.parts.some((p) => p.role === "crest"), "villain has a crest part for variation");
  const villainColor = (THEME_CASTS.CYBER && THEME_CASTS.CYBER.VILLAIN && THEME_CASTS.CYBER.VILLAIN.color) || "";
  assert.equal(villain.palette.accent.toLowerCase(), villainColor.toLowerCase());
});

test("variation: deterministic per (seed, resident id) and bounded for VILLAIN", () => {
  const villain = characterBlueprintFor("CYBER", "VILLAIN");
  const a = characterVariation(42, 7, villain);
  const b = characterVariation(42, 7, villain);
  assert.deepEqual(a, b, "same inputs ⇒ same variation");
  assert.notDeepEqual(a, characterVariation(43, 7, villain), "different seed varies");
  assert.ok(villain.palette.accents.includes(a.accent), "accent from villain palette");
  assert.ok(a.height >= 0.94 && a.height <= 1.06, `height bounded (${a.height})`);
  assert.ok(a.crest >= 0.8 && a.crest <= 1.3, `crest bounded (${a.crest})`);
  assert.ok(a.spark >= 0 && a.spark < 1, "spark phase in [0,1)");
});

test("blueprint: CYBER KEEPER is a well-formed box character distinct from HERO/VILLAIN", () => {
  const keeper = characterBlueprintFor("CYBER", "KEEPER");
  const hero = characterBlueprintFor("CYBER", "HERO");
  const villain = characterBlueprintFor("CYBER", "VILLAIN");
  assertWellFormedCast(keeper, 20);
  assert.ok(keeper.parts.length >= 20, `keeper has ${keeper.parts.length} parts (≥ 20)`);
  assert.notEqual(keeper.id, hero.id, "keeper id differs from hero");
  assert.notEqual(keeper.id, villain.id, "keeper id differs from villain");
  assert.notEqual(silhouetteSignature(keeper), silhouetteSignature(hero), "keeper silhouette differs from hero");
  assert.notEqual(silhouetteSignature(keeper), silhouetteSignature(villain), "keeper silhouette differs from villain");
  assert.ok(keeper.parts.some((p) => p.role === "crest"), "keeper has a crest part for variation");
  const keeperColor = (THEME_CASTS.CYBER && THEME_CASTS.CYBER.KEEPER && THEME_CASTS.CYBER.KEEPER.color) || "";
  assert.equal(keeper.palette.accent.toLowerCase(), keeperColor.toLowerCase());
});

test("variation: deterministic per (seed, resident id) and bounded for KEEPER", () => {
  const keeper = characterBlueprintFor("CYBER", "KEEPER");
  const a = characterVariation(99, 12, keeper);
  const b = characterVariation(99, 12, keeper);
  assert.deepEqual(a, b, "same inputs ⇒ same variation");
  assert.notDeepEqual(a, characterVariation(100, 12, keeper), "different seed varies");
  assert.ok(keeper.palette.accents.includes(a.accent), "accent from keeper palette");
  assert.ok(a.height >= 0.94 && a.height <= 1.06, `height bounded (${a.height})`);
  assert.ok(a.crest >= 0.8 && a.crest <= 1.3, `crest bounded (${a.crest})`);
  assert.ok(a.spark >= 0 && a.spark < 1, "spark phase in [0,1)");
});

test("blueprint: CYBER ANOMALY is a well-formed box character distinct from the rest", () => {
  const anomaly = characterBlueprintFor("CYBER", "ANOMALY");
  const others = ["HERO", "VILLAIN", "KEEPER"].map((arch) => characterBlueprintFor("CYBER", arch));
  assertWellFormedCast(anomaly, 20);
  assert.ok(anomaly.parts.length >= 20, `anomaly has ${anomaly.parts.length} parts (≥ 20)`);
  for (const other of others) {
    assert.notEqual(anomaly.id, other.id, `anomaly id differs from ${other.id}`);
    assert.notEqual(silhouetteSignature(anomaly), silhouetteSignature(other), `anomaly silhouette differs from ${other.id}`);
  }
  assert.ok(anomaly.parts.some((p) => p.role === "crest"), "anomaly has a crest part for variation");
  const anomalyColor = (THEME_CASTS.CYBER && THEME_CASTS.CYBER.ANOMALY && THEME_CASTS.CYBER.ANOMALY.color) || "";
  assert.equal(anomaly.palette.accent.toLowerCase(), anomalyColor.toLowerCase());
});

test("variation: deterministic per (seed, resident id) and bounded for ANOMALY", () => {
  const anomaly = characterBlueprintFor("CYBER", "ANOMALY");
  const a = characterVariation(2024, 33, anomaly);
  const b = characterVariation(2024, 33, anomaly);
  assert.deepEqual(a, b, "same inputs ⇒ same variation");
  assert.notDeepEqual(a, characterVariation(2025, 33, anomaly), "different seed varies");
  assert.ok(anomaly.palette.accents.includes(a.accent), "accent from anomaly palette");
  assert.ok(a.height >= 0.94 && a.height <= 1.06, `height bounded (${a.height})`);
  assert.ok(a.crest >= 0.8 && a.crest <= 1.3, `crest bounded (${a.crest})`);
  assert.ok(a.spark >= 0 && a.spark < 1, "spark phase in [0,1)");
});

test("pose: every state × mood × heading produces finite joint values", () => {
  for (const state of [...STATES, "UNKNOWN_STATE", undefined]) {
    for (const mood of [...MOODS, "UNKNOWN_MOOD", undefined]) {
      for (let dirIdx = 0; dirIdx < 4; dirIdx++) {
        for (const t of [0, 0.137, 1.5, 42.25]) {
          const p = castPose({ state, mood, dirIdx, t });
          for (const f of FINITE_FIELDS) assert.ok(Number.isFinite(p[f]), `${state}/${mood}/${f}=${p[f]}`);
        }
      }
    }
  }
});

test("heading: yaw maps DIRS (0=+x, 1=+y, 2=-x, 3=-y) to four distinct facings", () => {
  const yaws = [0, 1, 2, 3].map(castYawForDir);
  assert.equal(new Set(yaws.map((y) => y.toFixed(4))).size, 4, "four cardinal facings");
  assert.ok(Math.abs(yaws[0] - Math.PI / 2) < 1e-9, "right = +x");
  assert.ok(Math.abs(yaws[1]) < 1e-9, "down = +z");
  assert.ok(Math.abs(yaws[2] + Math.PI / 2) < 1e-9, "left = -x");
  assert.ok(Math.abs(Math.abs(yaws[3]) - Math.PI) < 1e-9, "up = -z");
  assert.ok(Number.isFinite(castYawForDir(undefined)), "missing heading is safe");
  assert.ok(Number.isFinite(castYawForDir(-3)), "negative heading wraps");
});

test("states: wander walks, shelter crouches, investigate scans, visit waves", () => {
  const wanderA = castPose({ state: "WANDER", dirIdx: 0, t: 0.1 });
  const wanderB = castPose({ state: "WANDER", dirIdx: 0, t: 0.45 });
  assert.ok(Math.abs(wanderA.legLX) > 0.05 || Math.abs(wanderB.legLX) > 0.05, "legs swing while walking");
  assert.equal(wanderA.legLX, -wanderA.legRX, "opposite leg phase");
  const idle = castPose({ state: "IDLE", dirIdx: 0, t: 0.1 });
  assert.ok(Math.abs(idle.legLX) < 0.06 && Math.abs(idle.legRX) < 0.06, "idle legs stay planted");

  const shelter = castPose({ state: "SHELTER", dirIdx: 0, t: 0.2 });
  assert.ok(shelter.bodyY < -0.15, "shelter crouches the body");
  assert.ok(shelter.armLZ < -2 && shelter.armRZ > 2, "shelter raises both arms");

  const invA = castPose({ state: "INVESTIGATE", dirIdx: 0, t: 0.2 });
  const invB = castPose({ state: "INVESTIGATE", dirIdx: 0, t: 1.1 });
  assert.notEqual(invA.headYaw, invB.headYaw, "investigate scans head left/right");
  assert.ok(invA.armRX < -1, "investigate points forward");

  const visitA = castPose({ state: "VISIT", dirIdx: 0, t: 0.2 });
  const visitB = castPose({ state: "VISIT", dirIdx: 0, t: 0.6 });
  assert.ok(visitA.armRZ > 2, "visit raises the greeting arm");
  assert.notEqual(visitA.armRZ, visitB.armRZ, "visit waves");

  const delighted = castPose({ state: "IDLE", mood: "DELIGHTED", dirIdx: 0, t: 0.3 });
  assert.ok(delighted.lift > 0, "delighted hops");
  assert.ok(delighted.glow > 1, "delighted glows brighter");
});

test("reduced motion: static pose per state, distinct across states", () => {
  const seen = new Set();
  for (const state of STATES) {
    const a = castPose({ state, mood: "CALM", dirIdx: 1, t: 0.21, reducedMotion: true });
    const b = castPose({ state, mood: "CALM", dirIdx: 1, t: 9.73, reducedMotion: true });
    assert.deepEqual(a, b, `${state} is time-independent under reduced motion`);
    const d = castPose({ state, mood: "DELIGHTED", dirIdx: 1, t: 0.21, reducedMotion: true });
    assert.equal(d.lift, 0, "no hop under reduced motion");
    seen.add(JSON.stringify([
      a.bodyY.toFixed(3), a.armLX.toFixed(3), a.armLZ.toFixed(3), a.armRX.toFixed(3),
      a.armRX.toFixed(3), a.headYaw.toFixed(3),
    ]));
  }
  assert.equal(seen.size, STATES.length, "each state keeps its own still pose");
  const shelter = castPose({ state: "SHELTER", dirIdx: 0, t: 0, reducedMotion: true });
  assert.ok(shelter.bodyY < -0.15, "shelter still crouches when reduced");
});

// ---- rig: own animation clock, read-only on residents ----------------------

function fakeTHREE() {
  class Vec3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    setScalar(v) { this.x = v; this.y = v; this.z = v; return this; }
  }
  class Color {
    constructor(value) { this.value = value; }
    set(value) { this.value = value; return this; }
  }
  class Node {
    constructor() {
      this.children = [];
      this.position = new Vec3();
      this.rotation = new Vec3();
      this.scale = new Vec3(1, 1, 1);
      this.visible = true;
    }
    add(child) { this.children.push(child); }
  }
  class Mesh extends Node {
    constructor(box, material) { super(); this.box = box; this.material = material; }
  }
  class MeshStandardMaterial {
    constructor(opts = {}) {
      Object.assign(this, opts);
      this.color = new Color(opts.color);
      this.emissive = new Color(opts.emissive);
    }
  }
  return { Group: Node, Mesh, MeshStandardMaterial };
}

function makeRig(nowRef) {
  const THREE = fakeTHREE();
  const scene = { added: [], add(o) { this.added.push(o); } };
  const game = { env: { theme: "CYBER", speed: "NORMAL" }, residents: { seed: 1337 }, llmDrive: null };
  const rig = createCastCharacters(THREE, {
    box: {}, scene, game, cx: 0, cz: 0,
    reducedMotion: () => false,
    now: () => nowRef.t,
  });
  const resident = {
    id: 0, archetype: "HERO", state: "WANDER", mood: "CALM", dirIdx: 0,
    pos: Object.freeze({ x: 10, y: -4 }),
  };
  Object.freeze(resident);
  return { rig, game, resident };
}

test("rig: animation clock is its own wall clock, never driven by sim speed", () => {
  const now = { t: 5000 };
  const { rig, game, resident } = makeRig(now);
  rig.claim(resident);
  rig.update();
  assert.equal(rig.debug().clock, 0, "first frame anchors the clock");

  // 60 frames at 60 Hz = 1 real second.
  for (let i = 0; i < 60; i++) { now.t += 1000 / 60; rig.claim(resident); rig.update(); }
  const oneSecond = rig.debug().clock;
  assert.ok(Math.abs(oneSecond - 1) < 1e-6, `clock is real-time (${oneSecond})`);

  // Worm speed setting / LLM drive / sim ticks do not stretch the clock.
  game.env.speed = "TURBO";
  game.llmDrive = { speedMul: 3.2 };
  for (let i = 0; i < 60; i++) { now.t += 1000 / 60; rig.claim(resident); rig.update(); }
  const turboSecond = rig.debug().clock - oneSecond;
  assert.ok(Math.abs(turboSecond - 1) < 1e-6, `turbo is still 1x animation (${turboSecond})`);
  assert.equal(rig.debug().live.length, 1, "hero drawn");
});

test("rig: stalled frames / clock jumps never speed up or rewind animation", () => {
  const now = { t: 1000 };
  const { rig, resident } = makeRig(now);
  rig.claim(resident);
  rig.update();

  // A 30 s stall (tab backgrounded): at most one 0.1 s step.
  now.t += 30_000;
  rig.claim(resident);
  rig.update();
  const afterJump = rig.debug().clock;
  assert.ok(afterJump <= 0.1 + 1e-9, `stall step clamped (${afterJump})`);

  // Normal frames resume at real time (1 s over 60 frames).
  for (let i = 0; i < 60; i++) { now.t += 1000 / 60; rig.claim(resident); rig.update(); }
  assert.ok(Math.abs(rig.debug().clock - (afterJump + 1)) < 1e-6, "resumes 1x after the jump");

  // Backwards / non-finite clocks never rewind or corrupt the clock.
  const before = rig.debug().clock;
  now.t -= 5000; rig.claim(resident); rig.update();
  now.t = NaN; rig.claim(resident); rig.update();
  assert.equal(rig.debug().clock, before, "clock is monotonic and finite");
});

test("rig: claim/update are read-only on the resident and drop claims each frame", () => {
  const now = { t: 0 };
  const { rig, resident } = makeRig(now);
  assert.equal(rig.claim(resident), true, "CYBER HERO claims the rig");
  now.t = 16;
  rig.update();
  assert.equal(rig.debug().live.length, 1);

  // No claim this frame (e.g. theme switched): slot hides cleanly.
  now.t = 32;
  rig.update();
  assert.equal(rig.debug().live.length, 0, "slot hides when unclaimed");
});

// ---- rig: scale and ground hooks for arena/pedestrian mode -------------------

test("rig: scaleFor and groundAt hooks control size and height", () => {
  const now = { t: 0 };
  const THREE = fakeTHREE();
  const scene = { added: [], add(o) { this.added.push(o); } };
  const game = { env: { theme: "CYBER", speed: "NORMAL" }, residents: { seed: 1337 }, llmDrive: null };
  const rig = createCastCharacters(THREE, {
    box: {}, scene, game, cx: 0, cz: 0,
    reducedMotion: () => false,
    now: () => now.t,
    scaleFor: () => 0.16,
    groundAt: (x, y) => 1.5,
  });
  const resident = {
    id: 0, archetype: "HERO", state: "WANDER", mood: "CALM", dirIdx: 0,
    pos: Object.freeze({ x: 10, y: -4 }),
  };
  Object.freeze(resident);
  rig.claim(resident);
  rig.update();
  const live = rig.debug().live;
  assert.equal(live.length, 1);
  const slot = rig.debug();
  const group = scene.added.find(g => g.name === "cast-" + live[0].id);
  assert.ok(group, "slot group exists");
  assert.equal(group.scale.x, 0.16, "scale hook applied");
  assert.equal(group.scale.y, 0.16);
  assert.equal(group.scale.z, 0.16);
  // Position.y = ground + lift * scale (pose.lift is small for WANDER/CALM)
  // Exact value depends on pose.lift at t=0, but we can verify the formula holds
  const pose = castPose({ state: "WANDER", mood: "CALM", dirIdx: 0, t: 0, reducedMotion: false });
  const expectedY = 1.5 + pose.lift * 0.16;
  assert.ok(Math.abs(group.position.y - expectedY) < 1e-9, `position.y = ground + lift*scale (${group.position.y} vs ${expectedY})`);
});

test("rig: no hooks means sandbox parity (scale=1, ground=0.06)", () => {
  const now = { t: 0 };
  const THREE = fakeTHREE();
  const scene = { added: [], add(o) { this.added.push(o); } };
  const game = { env: { theme: "CYBER", speed: "NORMAL" }, residents: { seed: 1337 }, llmDrive: null };
  const rig = createCastCharacters(THREE, {
    box: {}, scene, game, cx: 0, cz: 0,
    reducedMotion: () => false,
    now: () => now.t,
  });
  const resident = {
    id: 0, archetype: "HERO", state: "WANDER", mood: "CALM", dirIdx: 0,
    pos: Object.freeze({ x: 10, y: -4 }),
  };
  Object.freeze(resident);
  rig.claim(resident);
  rig.update();
  const live = rig.debug().live;
  assert.equal(live.length, 1);
  const group = scene.added.find(g => g.name === "cast-" + live[0].id);
  assert.ok(group, "slot group exists");
  assert.equal(group.scale.x, 1, "default scale is 1");
  assert.equal(group.scale.y, 1);
  assert.equal(group.scale.z, 1);
  const pose = castPose({ state: "WANDER", mood: "CALM", dirIdx: 0, t: 0, reducedMotion: false });
  const expectedY = 0.06 + pose.lift;
  assert.ok(Math.abs(group.position.y - expectedY) < 1e-9, `sandbox parity position.y (${group.position.y} vs ${expectedY})`);
});

test("rig: cadence and claim tests still pass with scale applied", () => {
  const now = { t: 1000 };
  const THREE = fakeTHREE();
  const scene = { added: [], add(o) { this.added.push(o); } };
  const game = { env: { theme: "CYBER", speed: "NORMAL" }, residents: { seed: 1337 }, llmDrive: null };
  const rig = createCastCharacters(THREE, {
    box: {}, scene, game, cx: 0, cz: 0,
    reducedMotion: () => false,
    now: () => now.t,
    scaleFor: () => 0.16,
  });
  const resident = {
    id: 0, archetype: "HERO", state: "WANDER", mood: "CALM", dirIdx: 0,
    pos: Object.freeze({ x: 10, y: -4 }),
  };
  Object.freeze(resident);

  // Clock anchors at first frame
  rig.claim(resident);
  rig.update();
  assert.equal(rig.debug().clock, 0, "first frame anchors the clock");

  // 60 frames at 60 Hz = 1 real second (scaled rig still steps correctly)
  for (let i = 0; i < 60; i++) { now.t += 1000 / 60; rig.claim(resident); rig.update(); }
  const oneSecond = rig.debug().clock;
  assert.ok(Math.abs(oneSecond - 1) < 1e-6, `clock is real-time with scale (${oneSecond})`);

  // Slot is drawn
  assert.equal(rig.debug().live.length, 1, "hero drawn with scale");
});
