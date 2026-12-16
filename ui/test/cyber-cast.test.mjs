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

const STATES = ["IDLE", "WANDER", "SHELTER", "INVESTIGATE", "VISIT"];
const MOODS = ["CALM", "CURIOUS", "ALARMED", "DELIGHTED"];
const FINITE_FIELDS = [
  "yaw", "lift", "bodyY", "bodyPitch", "headYaw", "headPitch",
  "armLX", "armLZ", "armRX", "armRZ", "legLX", "legRX", "glow",
];

test("registry: CYBER HERO has a blueprint; everything else falls back to the box", () => {
  const bp = characterBlueprintFor("CYBER", "HERO");
  assert.ok(bp, "CYBER HERO blueprint exists");
  assert.equal(bp.id, "cyber-hero");
  assert.ok(typeof bp.label === "string" && bp.label.length > 0);
  for (const theme of ALL_THEMES) {
    if (theme === "CYBER") continue;
    for (const arch of ARCHETYPE_IDS) {
      assert.equal(characterBlueprintFor(theme, arch), null, `${theme}/${arch} has no cast character yet`);
    }
  }
  for (const arch of ARCHETYPE_IDS) {
    if (arch === "HERO") continue;
    assert.equal(characterBlueprintFor("CYBER", arch), null, `CYBER/${arch} still on the box path`);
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
