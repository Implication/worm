// Living ARCTIC feature tests (issue #254 follow-up): polar day/night clock,
// ice-themed meteors, no trees, and rig-owned animatees still accounted for.
import test from "node:test";
import assert from "node:assert/strict";
import {
  ARCTIC_DAY_CYCLE, arcticDayLook, arcticDayNow, resetArcticDay, setArcticDayPhase,
} from "../src/arctic-day.js";
import { METEOR_STYLES, effectiveWeather } from "../src/data.js";
import { ARCTIC_ART } from "../src/decor/arctic.js";
import { CONIFERS, FAR_CONIFERS, PENGUINS } from "../src/decor/arctic-tables.js";
import { EXPEDITION_COUNTS, expeditionBoxes } from "../src/decor/arctic-expedition.js";

test("arctic day/night cycle has lit noon, dark midnight and warm twilight", () => {
  const morning = arcticDayLook(0.2);
  const noon = arcticDayLook(0.25);
  const dusk = arcticDayLook(0.46);
  const night = arcticDayLook(0.75);
  assert.ok(morning.day > 0.9, `morning should be lit, got day=${morning.day}`);
  assert.ok(noon.day > 0.99, `noon should be full day, got ${noon.day}`);
  assert.ok(dusk.sunEl > 0 && dusk.sunEl < 0.4, "dusk sits low on the horizon");
  assert.ok(dusk.twilight > 0.2, "dusk carries a warm twilight band");
  assert.ok(night.day < 0.05 && night.night > 0.95, "midnight is polar night");
  assert.ok(night.starAlpha > 0.8, "stars come out at midnight");
  assert.deepEqual(Object.keys(morning).includes("sunGlow"), true);
  assert.ok(morning.dayMul > night.dayMul * 3, "daylight drives light grading");
  assert.ok(ARCTIC_DAY_CYCLE >= 60000, "full cycle is long enough to watch");
});

test("arctic day clock anchors in daylight, advances, and supports phase override", () => {
  setArcticDayPhase(null);
  resetArcticDay(1000);
  const a = arcticDayNow(1000);
  assert.ok(a.phase > 0.15 && a.phase < 0.25, `starts at morning, got ${a.phase}`);
  assert.ok(a.day > 0.9, "starts sunlit");
  const b = arcticDayNow(1000 + ARCTIC_DAY_CYCLE * 0.5);
  assert.ok(Math.abs(b.phase - 0.7) < 0.02, `advances half a cycle, got ${b.phase}`);
  assert.ok(b.day < 0.1, "half a cycle later is night");
  setArcticDayPhase(0.25);
  assert.ok(arcticDayNow(12345).day > 0.99, "override holds noon");
  setArcticDayPhase(null);
  const c = arcticDayNow(1000 + ARCTIC_DAY_CYCLE * 0.5);
  assert.ok(Math.abs(c.phase - 0.7) < 0.02, "clearing override resumes the clock");
});

test("ARCTIC meteors use an ice-blue style matching the theme", () => {
  const style = METEOR_STYLES.ARCTIC;
  assert.ok(style, "ARCTIC meteor style exists");
  assert.equal(style.natural, true, "meteors fall naturally in ARCTIC weather");
  const hex = (v) => typeof v === "string" ? v : "#" + v.toString(16).padStart(6, "0");
  for (const key of ["holoA", "holoB", "trailA", "trailB", "flash", "sheet"]) {
    const n = parseInt(hex(style[key]).slice(1), 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    assert.ok(b >= r && b >= 150, `${key} should read blue/cyan, got ${hex(style[key])}`);
  }
  assert.ok(style.rings.length >= 3, "ice-blue meteor aura rings are configured");
  const w = effectiveWeather("ARCTIC", "METEORS");
  assert.equal(w.sheenKey, "arcticMeteor", "ARCTIC meteor residue has its own cold sheen");
});

test("ARCTIC has no trees; the polar plain is ice, wildlife and camps", () => {
  assert.equal(CONIFERS.length, 0);
  assert.equal(FAR_CONIFERS.length, 0);
  assert.equal(ARCTIC_ART.props.includes("conifer"), false);
  assert.equal(ARCTIC_ART.props.includes("coniferFar"), false);
  assert.equal(ARCTIC_ART.counts.conifer, undefined);
  assert.equal(ARCTIC_ART.counts.coniferFar, undefined);
  assert.equal(PENGUINS.length, 9, "cove penguins stay authored for the living rig");
});

test("rig-owned ARCTIC life stays in the art contract and static layer stays lean", () => {
  assert.equal(ARCTIC_ART.counts.gondola, 2, "two lift carriages are contracted");
  assert.equal(ARCTIC_ART.counts.weatherBalloon, 1, "weather balloon is contracted");
  assert.ok(ARCTIC_ART.counts.personRed + ARCTIC_ART.counts.personBlue + ARCTIC_ART.counts.personAmber >= 13,
    "residents remain accounted for after moving to the rig");
  assert.ok(ARCTIC_ART.counts.husky >= 4 && ARCTIC_ART.counts.dogSled === 1, "sled team remains contracted");
  assert.ok(ARCTIC_ART.counts.penguinEmperor >= 8, "rookery remains contracted");
  assert.ok(ARCTIC_ART.counts.seal >= 4 && ARCTIC_ART.counts.narwhal >= 2, "ice-sea wildlife remains contracted");
  assert.ok(EXPEDITION_COUNTS.weatherBalloon === 1);
  const boxes = expeditionBoxes();
  // Static layer no longer carries the 15 animated residents, 4 huskies, sled,
  // wildlife or balloon envelope; still dense architectural/ice mass.
  assert.ok(boxes.length >= 1000 && boxes.length < 1500, `static boxes=${boxes.length}`);
});
