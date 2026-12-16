// worm#257 (N4) — ARCTIC lofi frost voice + weather-reactive mountain breeze.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { THEME_REGISTRY, WEATHER_REGISTRY } from "../src/data.js";
import { SYNTH_PROFILES } from "../src/audio-profiles.js";
import { AMBIENT_BEDS, ambientBedConfig, ambientTarget } from "../src/audio-ambient.js";

const src = readFileSync(new URL("../src/audio.js", import.meta.url), "utf8");
const mainSrc = readFileSync(new URL("../src/main.js", import.meta.url), "utf8");

test("ARCTIC wires the new lofiFrost voice in the D4/F4 pentatonic register", () => {
  const a = THEME_REGISTRY.ARCTIC.audio;
  assert.equal(a.synth, "lofiFrost");
  assert.equal(a.base, "D4");
  assert.deepEqual(a.scale, [0, 3, 5, 7, 10], "D minor pentatonic: D4 F4 G4 A4 C5");
  assert.equal(a.death, "bellDown");
  assert.ok(a.fx.rev >= 0.5, "keeps the airy ARCTIC reverb tail");
});

test("lofiFrost is a warm muted felt-piano/Rhodes voice, never a metallic ping", () => {
  const p = SYNTH_PROFILES.lofiFrost;
  assert.equal(p.class, "FMSynth");
  assert.equal(p.params.oscillator.type, "sine");
  assert.equal(p.params.modulation.type, "sine");
  assert.ok(p.params.modulationIndex <= 1.0, "low FM index avoids harsh metallic partials");
  assert.ok(p.params.envelope.attack >= 0.02, "warm attack, not a transient click");
  assert.ok(p.params.envelope.decay >= 0.7, "gentle bloom");
  assert.ok(p.params.envelope.release >= 1.0, "long soft release");
  assert.ok(p.params.volume <= -12, "sits softly in the mix");
  assert.ok(p.params.envelope.attack > SYNTH_PROFILES.bell.params.envelope.attack);
  assert.ok(p.params.modulationIndex < SYNTH_PROFILES.bell.params.modulationIndex);
});

test("legacy bell stays untouched for its unrelated holiday themes", () => {
  assert.deepEqual(SYNTH_PROFILES.bell, {
    class: "FMSynth",
    params: { harmonicity: 3, modulationIndex: 8, envelope: { attack: 0.004, decay: 0.5, sustain: 0, release: 0.6 }, volume: -16 },
  });
  for (const id of ["DIWALI", "NEWYEAR", "EASTER", "JULY4"]) {
    assert.equal(THEME_REGISTRY[id].audio.synth, "bell", `${id} keeps legacy bell`);
  }
  for (const key of ["musicbox", "eerie", "gong", "square", "lofiKoto", "pluck", "tideDrum", "membrane", "warm", "fat"]) {
    assert.ok(SYNTH_PROFILES[key], `${key} voice must remain available`);
  }
});

test("ARCTIC ambient bed is a pink-noise low-passed mountain breeze", () => {
  const bed = ambientBedConfig("ARCTIC");
  assert.ok(bed);
  assert.equal(bed.noise, "pink");
  assert.equal(bed.filter.type, "lowpass");
  assert.equal(bed.filter.rolloff, -12);
  assert.ok(bed.filter.frequency >= 1000, "airy high-altitude default cutoff");
  assert.equal(ambientBedConfig("DEFAULT"), null);
});

test("ARCTIC breeze deepens in SNOWSTORM and quiets to crisp calm on CLEAR/AURORA", () => {
  const a = AMBIENT_BEDS.ARCTIC.weather;
  assert.equal(a.CLEAR.gain, a.AURORA.gain);
  assert.equal(a.CLEAR.cutoff, a.AURORA.cutoff);
  assert.ok(a.SNOWSTORM.gain > a.SNOW.gain);
  assert.ok(a.SNOW.gain > a.CLEAR.gain);
  assert.ok(a.SNOWSTORM.cutoff < a.CLEAR.cutoff, "storm bed is deeper/duller than calm air");
  assert.ok(a.SNOWSTORM.gain > a.CLEAR.gain);
  for (const w of THEME_REGISTRY.ARCTIC.weatherSupport) {
    assert.ok(a[w], `supported ARCTIC weather ${w} has a breeze profile`);
  }
});

test("every ARCTIC breeze weather key is a real weather", () => {
  for (const w of Object.keys(AMBIENT_BEDS.ARCTIC.weather)) {
    assert.ok(WEATHER_REGISTRY[w], `${w} exists in WEATHER_REGISTRY`);
  }
});

test("ambientTarget silences inactive rigs, scales with masterVol and falls back cleanly", () => {
  assert.equal(ambientTarget("DEFAULT", "CLEAR", true, 1), null);
  assert.deepEqual(ambientTarget("ARCTIC", "SNOWSTORM", false, 1), { gain: 0, cutoff: 780 });
  assert.equal(ambientTarget("ARCTIC", "CLEAR", true, 0).gain, 0);
  assert.equal(ambientTarget("ARCTIC", "CLEAR", true, 0.5).gain, AMBIENT_BEDS.ARCTIC.weather.CLEAR.gain * 0.5);
  assert.deepEqual(ambientTarget("ARCTIC", "NOT_A_WEATHER", true, 1), {
    gain: AMBIENT_BEDS.ARCTIC.base.gain,
    cutoff: AMBIENT_BEDS.ARCTIC.base.cutoff,
  });
});

test("GARDEN ambient bed values are unchanged", () => {
  const g = AMBIENT_BEDS.GARDEN;
  assert.equal(g.noise, "pink");
  assert.deepEqual(g.filter, { type: "lowpass", frequency: 620, rolloff: -12 });
  assert.deepEqual(g.base, { gain: 0.018, cutoff: 420 });
  assert.deepEqual(g.weather.RAIN, { gain: 0.048, cutoff: 620 });
  assert.deepEqual(g.weather.STORM, { gain: 0.048, cutoff: 820 });
  assert.deepEqual(g.weather.WETFOG, { gain: 0.048, cutoff: 620 });
});

test("audio.js builds beds from the ambient config, stops old noise on rebuild and exposes the probe", () => {
  assert.match(src, /import \{ ambientBedConfig, ambientTarget \} from '\.\/audio-ambient\.js'/);
  assert.match(src, /const bed = ambientBedConfig\(key\);/);
  assert.match(src, /ambientTarget\(this\.rigTheme, game\.env\.weather, active, this\.masterVol\)/);
  assert.match(src, /oldNoise\.stop\(\)[\s\S]{0,220}for \(const n of this\.rig\.nodes\)/);
  assert.match(src, /!this\._dreamKey/);
  assert.match(src, /sfxEnabled && running/);
  assert.match(mainSrc, /window\.__audioAmbient = \(\) => sfx\.ambientDebug\(\)/);
});
