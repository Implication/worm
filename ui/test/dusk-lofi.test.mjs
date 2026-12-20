import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { THEME_REGISTRY, WEATHER_REGISTRY } from "../src/data.js";
import { SYNTH_PROFILES } from "../src/audio-profiles.js";
import { AMBIENT_BEDS, ambientBedConfig, ambientTarget } from "../src/audio-ambient.js";

const src = readFileSync(new URL("../src/audio.js", import.meta.url), "utf8");

test("DUSK uses the approved lofiVesper Dorian voice", () => {
  const audio = THEME_REGISTRY.DUSK.audio;
  assert.equal(audio.synth, "lofiVesper");
  assert.equal(audio.base, "D3");
  assert.deepEqual(audio.scale, [0, 2, 3, 5, 7, 9, 10]);
  assert.equal(audio.death, "bellDown");
  assert.deepEqual(audio.fx, { rev: 0.52, del: 0.18 });
});

test("lofiVesper is a soft felt-organ/Rhodes bloom with a warm rolloff", () => {
  const voice = SYNTH_PROFILES.lofiVesper;
  assert.equal(voice.class, "FMSynth");
  assert.equal(voice.params.oscillator.type, "sine");
  assert.equal(voice.params.modulation.type, "sine");
  assert.ok(voice.params.modulationIndex <= 1.5);
  assert.ok(voice.params.envelope.attack >= 0.03);
  assert.ok(voice.params.envelope.decay >= 0.9);
  assert.ok(voice.params.envelope.release >= 1.2);
  assert.equal(voice.filter.type, "lowpass");
  assert.ok(voice.filter.frequency <= 2200);
  assert.ok(voice.params.volume <= -13);
});

test("legacy warm and unrelated theme voices stay intact", () => {
  assert.deepEqual(SYNTH_PROFILES.warm, {
    class: "AMSynth",
    params: { harmonicity: 2, envelope: { attack: 0.02, decay: 0.25, sustain: 0.35, release: 0.55 }, volume: -13 },
  });
  for (const id of ["DESERT", "THANKSGIVING"]) {
    assert.equal(THEME_REGISTRY[id].audio.synth, "warm");
  }
  for (const key of ["musicbox", "eerie", "gong", "square", "lofiKoto", "lofiHearth", "pluck", "tideDrum", "membrane", "lofiFrost", "bell", "fat"]) {
    assert.ok(SYNTH_PROFILES[key], `${key} must remain available`);
  }
});

test("DUSK has a hushed twilight-mist bed for every supported weather", () => {
  const bed = ambientBedConfig("DUSK");
  assert.ok(bed);
  assert.equal(bed.noise, "brown");
  assert.equal(bed.filter.type, "lowpass");
  assert.equal(bed.filter.rolloff, -12);
  for (const weather of THEME_REGISTRY.DUSK.weatherSupport) {
    assert.ok(WEATHER_REGISTRY[weather], `${weather} exists`);
    assert.ok(bed.weather[weather], `${weather} has a DUSK bed profile`);
  }
  assert.equal(ambientBedConfig("DEFAULT"), null);
});

test("DUSK mist swells in fog, rain, storm and eerie weather without getting harsh", () => {
  const weather = AMBIENT_BEDS.DUSK.weather;
  for (const id of ["FOG", "RAIN", "STORM", "EERIE"]) {
    assert.ok(weather[id].gain > weather.CLEAR.gain, `${id} swells above CLEAR`);
    assert.ok(weather[id].cutoff < weather.CLEAR.cutoff, `${id} stays low-passed`);
  }
  assert.ok(weather.PETALS.gain <= weather.CLEAR.gain + 0.003);
  assert.ok(AMBIENT_BEDS.DUSK.base.gain < 0.02);
  assert.ok(weather.STORM.gain < 0.04);
});

test("DUSK ambient targets honor mute, master trim and unknown weather fallback", () => {
  assert.deepEqual(ambientTarget("DUSK", "STORM", false, 1), {
    gain: 0,
    cutoff: AMBIENT_BEDS.DUSK.weather.STORM.cutoff,
  });
  assert.equal(ambientTarget("DUSK", "CLEAR", true, 0).gain, 0);
  assert.equal(
    ambientTarget("DUSK", "CLEAR", true, 0.5).gain,
    AMBIENT_BEDS.DUSK.weather.CLEAR.gain * 0.5,
  );
  assert.deepEqual(ambientTarget("DUSK", "NOT_A_WEATHER", true, 1), {
    gain: AMBIENT_BEDS.DUSK.base.gain,
    cutoff: AMBIENT_BEDS.DUSK.base.cutoff,
  });
});

test("the existing rig path builds, mutes and disposes DUSK beds generically", () => {
  assert.match(src, /const bed = ambientBedConfig\(key\);/);
  assert.match(src, /ambientTarget\(this\.rigTheme, game\.env\.weather, active, this\.masterVol\)/);
  assert.match(src, /oldNoise\.stop\(\)[\s\S]{0,220}for \(const n of this\.rig\.nodes\)/);
  assert.match(src, /!this\._dreamKey/);
  assert.match(src, /sfxEnabled && running/);
});
