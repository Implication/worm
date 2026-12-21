// Golden audio profiles — Dusk-approved sound values, extracted from

export const SYNTH_PROFILES = {
  // BLOSSOM_MIGRATION dream: bright short-decay tine sparkle (legacy
  // holiday voice, kept for the dream rig — issue #343).
  musicbox: { class: "FMSynth", params: { harmonicity: 4.2, modulationIndex: 12, envelope: { attack: 0.002, decay: 0.28, sustain: 0, release: 0.4 }, volume: -17 } },
  // NEON_BLACKOUT dream: dark subharmonic organ bloom — moody, never a
  // scare sting (legacy holiday voice, kept for the dream rig — issue #343).
  eerie: { class: "FMSynth", params: { harmonicity: 0.5, modulationIndex: 2, envelope: { attack: 0.06, decay: 0.5, sustain: 0.25, release: 0.9 }, volume: -18 } },
  // GLITCH_ECLIPSE dream: soft digital blips (legacy MATRIX voice, kept for
  // the dream rig — issue #343).
  square: { class: "Synth", params: { oscillator: { type: "triangle" }, envelope: { attack: 0.004, decay: 0.1, sustain: 0, release: 0.08 }, volume: -15 } },
  // GARDEN: warm lofi koto/kalimba pluck — soft woody attack, gentle bloom
  lofiKoto: { class: "FMSynth", params: { harmonicity: 2.0, modulationIndex: 1.6, oscillator: { type: "sine" }, modulation: { type: "triangle" }, envelope: { attack: 0.012, decay: 0.42, sustain: 0.06, release: 0.85 }, modulationEnvelope: { attack: 0.008, decay: 0.18, sustain: 0, release: 0.25 }, volume: -13 } },
  // CHRISTMAS: tape-dusted Rhodes/celesta hearth voice (issue #253). Sine
  // carrier keeps it round; the modulation index is high only for the first
  // ~0.4s so the bell bloom is transient and the note settles onto its
  // fundamental instead of ringing. `filter` is the mellow high-frequency
  // rolloff that keeps the bloom from ever getting piercing.
  lofiHearth: {
    class: "FMSynth",
    params: {
      harmonicity: 1.4, modulationIndex: 2.2,
      oscillator: { type: "sine" }, modulation: { type: "sine" },
      envelope: { attack: 0.018, decay: 0.95, sustain: 0.1, release: 1.35 },
      modulationEnvelope: { attack: 0.006, decay: 0.42, sustain: 0, release: 0.5 },
      volume: -13,
    },
    filter: { type: "lowpass", frequency: 2400, Q: 0.5 },
  },
  // VOLCANO: short mallet attack, narrow pitch bend and a soft resonant tail.
  tideDrum: { class: "MembraneSynth", params: { pitchDecay: 0.018, octaves: 0.65, envelope: { attack: 0.009, decay: 0.42, sustain: 0.01, release: 0.46 }, volume: -15 } },
  membrane: { class: "MembraneSynth", params: { pitchDecay: 0.03, octaves: 3, envelope: { attack: 0.002, decay: 0.34, sustain: 0.01, release: 0.35 }, volume: -10 } },
  // ARCTIC: muted felt-piano / soft Rhodes-celesta — warm attack, gentle
  // bloom, low modulation index so the partials never ping.
  lofiFrost: { class: "FMSynth", params: { harmonicity: 1, modulationIndex: 0.9, oscillator: { type: "sine" }, modulation: { type: "sine" }, envelope: { attack: 0.024, decay: 0.78, sustain: 0.04, release: 1.15 }, modulationEnvelope: { attack: 0.02, decay: 0.3, sustain: 0, release: 0.45 }, volume: -13 } },
  // DUSK: felt-organ/Rhodes bloom with a low, soft-edged twilight tail.
  lofiVesper: {
    class: "FMSynth",
    params: {
      harmonicity: 1.2, modulationIndex: 1.1,
      oscillator: { type: "sine" }, modulation: { type: "sine" },
      envelope: { attack: 0.035, decay: 1.05, sustain: 0.06, release: 1.45 },
      modulationEnvelope: { attack: 0.025, decay: 0.48, sustain: 0, release: 0.65 },
      volume: -14,
    },
    filter: { type: "lowpass", frequency: 1900, Q: 0.4 },
  },
  // DUSK: soft AM pad-plucks
  warm: { class: "AMSynth", params: { harmonicity: 2, envelope: { attack: 0.02, decay: 0.25, sustain: 0.35, release: 0.55 }, volume: -13 } },
  // CYBER: mellow filtered lead — legato, notes ring and connect (PR #40, "THAT'S THE SOUND")
  fat: { class: "MonoSynth", params: { oscillator: { type: "triangle" }, detune: 6, envelope: { attack: 0.008, decay: 0.16, sustain: 0.18, release: 0.28 }, filterEnvelope: { attack: 0.008, decay: 0.22, sustain: 0.4, release: 0.28, baseFrequency: 150, octave: 1.8 }, volume: -14 } },
};

// Eat ping-pong cadence + rate limit (PR #40 approved values).
export const EAT_RECIPE = { noteDur: 0.16, vel: 0.85, throttleMs: 160 };