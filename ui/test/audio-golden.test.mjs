// Golden lock on the approved sound: every theme's audio profile, every synth
// voice, and the eat cadence. CI fails if any value drifts. Update these
// goldens ONLY with Dusk's explicit sign-off (PR #40 = the CYBER eat
// signature tuning conversation: legato, not staccato; rev 0.16. Issue
// #253 = the CHRISTMAS hearth voice: lofiHearth at A3, signed off after a
// browser audition that moved it down a minor third from C4).
import test from "node:test";
import assert from "node:assert/strict";
import { THEME_REGISTRY } from "../src/data.js";
import { SYNTH_PROFILES, EAT_RECIPE } from "../src/audio-profiles.js";

const THEME_AUDIO_GOLDEN = {
  CYBER: { synth: "fat", scale: [0, 2, 4, 7, 9], base: "C3", fx: { rev: 0.16, del: 0.1 }, death: "sub" },
  MATRIX: { synth: "square", scale: [0, 3, 5, 7, 10], base: "C4", fx: { rev: 0.12, del: 0.3 }, death: "glitch" },
  GARDEN: { synth: "lofiKoto", scale: [0, 2, 5, 7, 9], base: "D4", fx: { rev: 0.52, del: 0.18 }, death: "pluckDown" },
  VOLCANO: { synth: "tideDrum", scale: [0, 3, 5, 7, 10], base: "A2", fx: { rev: 0.32, del: 0.08 }, death: "pluckDown" },
  ARCTIC: { synth: "lofiFrost", scale: [0, 3, 5, 7, 10], base: "D4", fx: { rev: 0.56, del: 0.16 }, death: "bellDown" },
  DESERT: { synth: "warm", scale: [0, 2, 4, 7, 9], base: "D3", fx: { rev: 0.35, del: 0.2 }, death: "warmDown" },
  DUSK: { synth: "lofiVesper", scale: [0, 2, 3, 5, 7, 9, 10], base: "D3", fx: { rev: 0.52, del: 0.18 }, death: "bellDown" },
  CHRISTMAS: { synth: "lofiHearth", scale: [0, 2, 4, 7, 9], base: "A3", fx: { rev: 0.52, del: 0.16 }, death: "bellDown" },
  HALLOWEEN: { synth: "eerie", scale: [0, 3, 5, 7, 10], base: "A3", fx: { rev: 0.55, del: 0.3 }, death: "warmDown" },
  THANKSGIVING: { synth: "warm", scale: [0, 2, 4, 7, 9], base: "C3", fx: { rev: 0.25, del: 0.1 }, death: "warmDown" },
  LUNAR: { synth: "gong", scale: [0, 2, 4, 7, 9], base: "D3", fx: { rev: 0.5, del: 0.2 }, death: "rumble" },
  DIWALI: { synth: "bell", scale: [0, 2, 4, 7, 9], base: "D4", fx: { rev: 0.55, del: 0.25 }, death: "bellDown" },
  NEWYEAR: { synth: "bell", scale: [0, 2, 4, 7, 9], base: "C5", fx: { rev: 0.4, del: 0.2 }, death: "bellDown" },
  VALENTINE: { synth: "musicbox", scale: [0, 2, 4, 7, 9], base: "F4", fx: { rev: 0.45, del: 0.15 }, death: "bellDown" },
  STPATRICK: { synth: "pluck", scale: [0, 2, 4, 7, 9], base: "G3", fx: { rev: 0.3, del: 0.1 }, death: "pluckDown" },
  EASTER: { synth: "bell", scale: [0, 2, 4, 7, 9], base: "G4", fx: { rev: 0.5, del: 0.1 }, death: "bellDown" },
  JULY4: { synth: "bell", scale: [0, 2, 4, 7, 9], base: "C4", fx: { rev: 0.45, del: 0.25 }, death: "bellDown" },
};

const SYNTH_GOLDEN = {
  musicbox: { class: "FMSynth", params: { harmonicity: 4.2, modulationIndex: 12, envelope: { attack: 0.002, decay: 0.28, sustain: 0, release: 0.4 }, volume: -17 } },
  eerie: { class: "FMSynth", params: { harmonicity: 0.5, modulationIndex: 2, envelope: { attack: 0.06, decay: 0.5, sustain: 0.25, release: 0.9 }, volume: -18 } },
  gong: { class: "FMSynth", params: { harmonicity: 2.7, modulationIndex: 16, envelope: { attack: 0.004, decay: 1.1, sustain: 0, release: 1.2 }, volume: -15 } },
  square: { class: "Synth", params: { oscillator: { type: "triangle" }, envelope: { attack: 0.004, decay: 0.1, sustain: 0, release: 0.08 }, volume: -15 } },
  lofiKoto: { class: "FMSynth", params: { harmonicity: 2.0, modulationIndex: 1.6, oscillator: { type: "sine" }, modulation: { type: "triangle" }, envelope: { attack: 0.012, decay: 0.42, sustain: 0.06, release: 0.85 }, modulationEnvelope: { attack: 0.008, decay: 0.18, sustain: 0, release: 0.25 }, volume: -13 } },
  lofiHearth: { class: "FMSynth", params: { harmonicity: 1.4, modulationIndex: 2.2, oscillator: { type: "sine" }, modulation: { type: "sine" }, envelope: { attack: 0.018, decay: 0.95, sustain: 0.1, release: 1.35 }, modulationEnvelope: { attack: 0.006, decay: 0.42, sustain: 0, release: 0.5 }, volume: -13 }, filter: { type: "lowpass", frequency: 2400, Q: 0.5 } },
  pluck: { class: "PluckSynth", params: { attackNoise: 0.2, dampening: 2000, release: 1.2, volume: -11 } },
  membrane: { class: "MembraneSynth", params: { pitchDecay: 0.03, octaves: 3, envelope: { attack: 0.002, decay: 0.34, sustain: 0.01, release: 0.35 }, volume: -10 } },
  tideDrum: { class: "MembraneSynth", params: { pitchDecay: 0.018, octaves: 0.65, envelope: { attack: 0.009, decay: 0.42, sustain: 0.01, release: 0.46 }, volume: -15 } },
  lofiFrost: { class: "FMSynth", params: { harmonicity: 1, modulationIndex: 0.9, oscillator: { type: "sine" }, modulation: { type: "sine" }, envelope: { attack: 0.024, decay: 0.78, sustain: 0.04, release: 1.15 }, modulationEnvelope: { attack: 0.02, decay: 0.3, sustain: 0, release: 0.45 }, volume: -13 } },
  lofiVesper: { class: "FMSynth", params: { harmonicity: 1.2, modulationIndex: 1.1, oscillator: { type: "sine" }, modulation: { type: "sine" }, envelope: { attack: 0.035, decay: 1.05, sustain: 0.06, release: 1.45 }, modulationEnvelope: { attack: 0.025, decay: 0.48, sustain: 0, release: 0.65 }, volume: -14 }, filter: { type: "lowpass", frequency: 1900, Q: 0.4 } },
  bell: { class: "FMSynth", params: { harmonicity: 3, modulationIndex: 8, envelope: { attack: 0.004, decay: 0.5, sustain: 0, release: 0.6 }, volume: -16 } },
  warm: { class: "AMSynth", params: { harmonicity: 2, envelope: { attack: 0.02, decay: 0.25, sustain: 0.35, release: 0.55 }, volume: -13 } },
  fat: { class: "MonoSynth", params: { oscillator: { type: "triangle" }, detune: 6, envelope: { attack: 0.008, decay: 0.16, sustain: 0.18, release: 0.28 }, filterEnvelope: { attack: 0.008, decay: 0.22, sustain: 0.4, release: 0.28, baseFrequency: 150, octave: 1.8 }, volume: -14 } },
};

test("theme set matches the golden (new themes need a conscious golden entry)", () => {
  assert.deepEqual(
    Object.keys(THEME_REGISTRY).sort(),
    Object.keys(THEME_AUDIO_GOLDEN).sort(),
    "theme set drifted — add the new theme's audio profile to the golden deliberately",
  );
});

test("theme audio profiles match the golden", () => {
  for (const [theme, golden] of Object.entries(THEME_AUDIO_GOLDEN)) {
    assert.deepEqual(
      THEME_REGISTRY[theme].audio,
      golden,
      `${theme} audio profile drifted — sound changes need Dusk sign-off; update the golden in this test`,
    );
  }
});

test("synth voices match the golden", () => {
  assert.deepEqual(Object.keys(SYNTH_PROFILES).sort(), Object.keys(SYNTH_GOLDEN).sort());
  for (const [kind, golden] of Object.entries(SYNTH_GOLDEN)) {
    assert.equal(SYNTH_PROFILES[kind].class, golden.class, `${kind} voice class drifted`);
    assert.deepEqual(
      SYNTH_PROFILES[kind].params,
      golden.params,
      `${kind} voice params drifted — sound changes need Dusk sign-off; update the golden in this test`,
    );
    // A voice's rolloff is part of its sound, so it is locked alongside the
    // params. Voices without a declared filter match on undefined both sides.
    assert.deepEqual(
      SYNTH_PROFILES[kind].filter,
      golden.filter,
      `${kind} voice rolloff drifted — sound changes need Dusk sign-off; update the golden in this test`,
    );
  }
});

test("eat cadence matches the golden", () => {
  assert.deepEqual(EAT_RECIPE, { noteDur: 0.16, vel: 0.85, throttleMs: 160 }, "eat cadence drifted — needs Dusk sign-off");
});