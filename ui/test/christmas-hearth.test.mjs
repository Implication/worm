// worm#253 (M4) — CHRISTMAS lofi hearth celesta/Rhodes voice + winter-night bed.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { THEME_REGISTRY, DREAM_REGISTRY, WEATHER_REGISTRY } from "../src/data.js";
import { SYNTH_PROFILES } from "../src/audio-profiles.js";
import { AMBIENT_BEDS, ambientBedConfig, ambientTarget } from "../src/audio-ambient.js";

const src = readFileSync(new URL("../src/audio.js", import.meta.url), "utf8");

test("CHRISTMAS wires lofiHearth in a warm A3 register with gentle fx", () => {
  const a = THEME_REGISTRY.CHRISTMAS.audio;
  assert.equal(a.synth, "lofiHearth");
  assert.equal(a.base, "A3", "a minor third below the C4 first cut — Dusk's audition call");
  assert.deepEqual(a.scale, [0, 2, 4, 7, 9], "major pentatonic keeps it festive");
  assert.equal(a.death, "bellDown", "the Christmas bell death identity is unchanged");
  assert.ok(a.fx.rev >= 0.5, "gentle reverb tail");
  assert.ok(a.fx.del >= 0.12 && a.fx.del <= 0.2, "delay present but never splashy");
});

test("lofiHearth is a warm Rhodes/celesta bloom, not a bright tine", () => {
  const p = SYNTH_PROFILES.lofiHearth;
  assert.equal(p.class, "FMSynth");
  assert.equal(p.params.oscillator.type, "sine", "sine carrier keeps it round");
  assert.equal(p.params.modulation.type, "sine", "sine modulator — no harsh upper partials");
  assert.ok(p.params.envelope.attack >= 0.015, "soft attack, never a click");
  assert.ok(p.params.envelope.decay >= 0.9, "long warm bloom");
  assert.ok(p.params.envelope.release >= 1.2, "long tail");
  assert.ok(p.params.volume <= -12, "sits softly in the mix");
});

test("lofiHearth's bloom is transient — it settles onto the fundamental", () => {
  const p = SYNTH_PROFILES.lofiHearth;
  // The modulation envelope must collapse well before the amplitude envelope,
  // otherwise the bell colour rings on and reads as a musicbox tine.
  assert.ok(p.params.modulationEnvelope.decay < p.params.envelope.decay * 0.5,
    "FM colour outlives the bloom — would ring like the legacy musicbox");
  assert.equal(p.params.modulationEnvelope.sustain, 0, "no sustained FM colour");
  // Brighter than lofiFrost on the attack, but far below the legacy musicbox.
  assert.ok(p.params.modulationIndex > SYNTH_PROFILES.lofiFrost.params.modulationIndex);
  assert.ok(p.params.modulationIndex < SYNTH_PROFILES.musicbox.params.modulationIndex);
});

test("lofiHearth declares a mellow high-frequency rolloff", () => {
  const f = SYNTH_PROFILES.lofiHearth.filter;
  assert.ok(f, "voice must own its rolloff so nothing piercing survives");
  assert.equal(f.type, "lowpass");
  assert.ok(f.frequency >= 1800 && f.frequency <= 3200, "mellow, not muffled");
  assert.ok(f.Q <= 1.0, "no resonant peak — a peaked filter would add the hiss we are removing");
});

test("legacy musicbox stays untouched for the BLOSSOM_MIGRATION dream", () => {
  assert.deepEqual(SYNTH_PROFILES.musicbox, {
    class: "FMSynth",
    params: { harmonicity: 4.2, modulationIndex: 12, envelope: { attack: 0.002, decay: 0.28, sustain: 0, release: 0.4 }, volume: -17 },
  });
  // The voice outlived its holiday themes (issue #343): the dream rig is its
  // only remaining consumer, so the golden now pins the dream instead.
  assert.equal(DREAM_REGISTRY.BLOSSOM_MIGRATION.audio.synth, "musicbox", "the dream keeps the legacy voice");
});

test("CHRISTMAS bed is a brown-noise hearth, warmer than the ARCTIC breeze", () => {
  const bed = ambientBedConfig("CHRISTMAS");
  assert.ok(bed);
  assert.equal(bed.noise, "brown", "brown noise keeps energy low — warmth, not hiss");
  assert.equal(bed.filter.type, "lowpass");
  assert.equal(bed.filter.rolloff, -12);
  assert.ok(bed.filter.frequency < AMBIENT_BEDS.ARCTIC.filter.frequency,
    "must not read as open high-altitude air");
});

test("CHRISTMAS bed covers every weather the theme supports", () => {
  const bed = AMBIENT_BEDS.CHRISTMAS;
  for (const w of THEME_REGISTRY.CHRISTMAS.weatherSupport) {
    assert.ok(WEATHER_REGISTRY[w], `${w} exists in WEATHER_REGISTRY`);
    assert.ok(bed.weather[w], `CHRISTMAS bed has no shaping for supported weather ${w}`);
  }
});

test("CHRISTMAS bed deepens into SNOWSTORM and quiets on a clear night", () => {
  const w = AMBIENT_BEDS.CHRISTMAS.weather;
  assert.ok(w.SNOWSTORM.gain > w.SNOW.gain, "storm is fuller than a snowfall");
  assert.ok(w.SNOW.gain > w.CLEAR.gain, "snowfall is fuller than a clear night");
  assert.ok(w.SNOWSTORM.cutoff < w.CLEAR.cutoff, "storm deepens rather than getting brighter");
  const calm = Math.min(w.CLEAR.gain, w.AURORA.gain);
  assert.ok(w.SNOWSTORM.gain <= calm * 4, "storm never dominates the mix");
  assert.ok(w.CLEAR.gain <= 0.012 && w.AURORA.gain <= 0.012, "clear nights stay quiet");
});

test("ambientTarget silences and scales the hearth bed correctly", () => {
  assert.deepEqual(ambientTarget("CHRISTMAS", "SNOWSTORM", false, 1), { gain: 0, cutoff: 400 });
  assert.equal(ambientTarget("CHRISTMAS", "SNOW", true, 0).gain, 0);
  assert.equal(
    ambientTarget("CHRISTMAS", "SNOW", true, 0.5).gain,
    AMBIENT_BEDS.CHRISTMAS.weather.SNOW.gain * 0.5,
  );
  assert.deepEqual(ambientTarget("CHRISTMAS", "NOT_A_WEATHER", true, 1), {
    gain: AMBIENT_BEDS.CHRISTMAS.base.gain,
    cutoff: AMBIENT_BEDS.CHRISTMAS.base.cutoff,
  });
});

test("audio.js builds the voice rolloff and disposes it with the rig", () => {
  assert.match(src, /const voiceProfile = SYNTH_PROFILES\[cfg\.synth \|\| "fat"\];/);
  assert.match(src, /new T\.Filter\(voiceProfile\.filter\)/);
  assert.match(src, /inst\.connect\(voiceFilter\); voiceFilter\.connect\(bus\)/);
  assert.match(src, /if \(voiceFilter\) nodes\.push\(voiceFilter\);/,
    "rolloff node must be in the disposed node list or it leaks across theme switches");
});
