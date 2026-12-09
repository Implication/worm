// Synthesized SFX — tone.js rig per theme, raw WebAudio fallback.
import { THEME_REGISTRY, WEATHER_REGISTRY } from './data.js';
import { game } from './game.js';

let audioCtx = null;
let sfxEnabled = true;

// Fallback primitive (also used when the tone.js CDN is unreachable).
function playTone(freq, dur = 0.08, type = "sine", vol = 0.08) {
  if (!sfxEnabled) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    gain.gain.setValueAtTime(vol, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + dur);
  } catch (e) {}
}

const AUDIO_CDN_SOURCES = [
  "https://cdn.jsdelivr.net/npm/tone@15.1.22/build/Tone.js",
  "https://unpkg.com/tone@15.1.22/build/Tone.js",
];

function loadToneScript(urls) {
  return new Promise((resolve) => {
    if (!urls.length) return resolve(null);
    const s = document.createElement("script");
    s.src = urls[0];
    s.onload = () => resolve(window.Tone || null);
    s.onerror = () => { s.remove(); loadToneScript(urls.slice(1)).then(resolve); };
    document.head.appendChild(s);
  });
}

// Fallback pitches so even the beep mode keeps a per-theme character.
const FALLBACK_PITCH = { CYBER: 440, MATRIX: 392, GARDEN: 523, VOLCANO: 220, ARCTIC: 659, DUSK: 349, CHRISTMAS: 523, HALLOWEEN: 220, THANKSGIVING: 262, LUNAR: 147, DIWALI: 294, NEWYEAR: 523, VALENTINE: 349, STPATRICK: 196, EASTER: 392, JULY4: 262 };

const sfx = {
  Tone: null,
  master: null,
  ready: false,
  rig: null,          // { cfg, bus, inst, uiSynth, noise, nodes[] }
  rigTheme: "",
  _lastEat: 0,

  async init() {
    this.Tone = await loadToneScript(AUDIO_CDN_SOURCES);
    if (!this.Tone) return;   // fallback mode: playTone beeps
    const T = this.Tone;
    try {
      // Master bus: gentle level + safety compressor so nothing ever
      // clips or blasts, whatever the theme rig throws at it.
      const master = new T.Gain(-10);
      const comp = new T.Compressor({ threshold: -18, ratio: 8, attack: 0.004, release: 0.18 });
      master.connect(comp);
      comp.toDestination();
      this.master = master;
      const resume = () => { T.start(); };
      document.addEventListener("pointerdown", resume, { once: true });
      document.addEventListener("keydown", resume, { once: true });
      this.ready = true;
      this.setTheme(game.env.theme);
    } catch (e) { this.ready = false; }
  },

  // Rebuild the instrument + fx chain for a theme. Adding a theme with an
  // `audio` registry entry is all it takes to get its own sound.
  setTheme(themeId) {
    if (!this.ready || themeId === this.rigTheme) return;
    const T = this.Tone;
    const entry = THEME_REGISTRY[themeId] || THEME_REGISTRY.CYBER;
    const cfg = entry.audio || {};
    const fx = cfg.fx || {};
    try {
      if (this.rig) for (const n of this.rig.nodes) { try { n.dispose(); } catch (e) {} }
      const bus = new T.Gain(1);
      const rev = new T.Reverb({ decay: 1.4 + (fx.rev || 0) * 2.4, wet: fx.rev ?? 0.3 });
      const del = new T.FeedbackDelay({ delayTime: 0.24, feedback: 0.32, wet: fx.del ?? 0.12 });
      bus.connect(this.master);
      bus.connect(rev); rev.connect(this.master);
      bus.connect(del); del.connect(this.master);
      const inst = this.makeSynth(cfg.synth || "fat");
      inst.connect(bus);
      const uiSynth = new T.Synth({ oscillator: { type: "sine" }, envelope: { attack: 0.002, decay: 0.04, sustain: 0, release: 0.05 }, volume: -30 });
      uiSynth.connect(this.master);
      const noise = new T.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.03, decay: 0.5, sustain: 0.05, release: 0.3 }, volume: -26 });
      noise.connect(bus);
      this.rig = { cfg, bus, inst, uiSynth, noise, nodes: [bus, rev, del, inst, uiSynth, noise] };
      this.rigTheme = themeId;
    } catch (e) { this.rig = null; this.rigTheme = ""; }
  },

  makeSynth(kind) {
    const T = this.Tone;
    // Soft-leaning voices throughout: low level, gentle envelopes, no
    // piercing highs — the pilot world should feel chill, not harsh.
    switch (kind) {
      case "musicbox": // CHRISTMAS/VALENTINE: bright short-decay tine sparkle
        return new T.FMSynth({ harmonicity: 4.2, modulationIndex: 12, envelope: { attack: 0.002, decay: 0.28, sustain: 0, release: 0.4 }, volume: -17 });
      case "eerie":    // HALLOWEEN: dark subharmonic organ bloom — moody, never a scare sting
        return new T.FMSynth({ harmonicity: 0.5, modulationIndex: 2, envelope: { attack: 0.06, decay: 0.5, sustain: 0.25, release: 0.9 }, volume: -18 });
      case "gong":     // LUNAR: deep metallic bloom with a long tail
        return new T.FMSynth({ harmonicity: 2.7, modulationIndex: 16, envelope: { attack: 0.004, decay: 1.1, sustain: 0, release: 1.2 }, volume: -15 });
      case "square":   // MATRIX: soft digital blips
        return new T.Synth({ oscillator: { type: "triangle" }, envelope: { attack: 0.004, decay: 0.1, sustain: 0, release: 0.08 }, volume: -15 });
      case "pluck":    // GARDEN: marimba/harp plucks
        return new T.PluckSynth({ attackNoise: 0.2, dampening: 2000, release: 1.2, volume: -11 });
      case "membrane": // VOLCANO: deep thuds
        return new T.MembraneSynth({ pitchDecay: 0.03, octaves: 3, envelope: { attack: 0.002, decay: 0.34, sustain: 0.01, release: 0.35 }, volume: -10 });
      case "bell":     // ARCTIC: crystalline FM bells
        return new T.FMSynth({ harmonicity: 3, modulationIndex: 8, envelope: { attack: 0.004, decay: 0.5, sustain: 0, release: 0.6 }, volume: -16 });
      case "warm":     // DUSK: soft AM pad-plucks
        return new T.AMSynth({ harmonicity: 2, envelope: { attack: 0.02, decay: 0.25, sustain: 0.35, release: 0.55 }, volume: -13 });
      case "fat":
      default:         // CYBER: mellow filtered lead
        return new T.MonoSynth({ oscillator: { type: "triangle" }, detune: 6, envelope: { attack: 0.008, decay: 0.16, sustain: 0.25, release: 0.35 }, filterEnvelope: { attack: 0.008, decay: 0.22, sustain: 0.4, release: 0.35, baseFrequency: 150, octave: 1.8 }, volume: -14 });
    }
  },

  note(base, deg) { return this.Tone.Frequency(base).transpose(deg).toNote(); },

  fire(inst, note, dur, when = 0, vel) {
    const t = this.Tone.now() + when;
    if (typeof inst.triggerAttackRelease === "function") {
      if (vel !== undefined) inst.triggerAttackRelease(note, dur, t, vel);
      else inst.triggerAttackRelease(note, dur, t);
    } else {
      inst.triggerAttack(note, t, vel);
    }
  },

  play(name, opts = {}) {
    if (!sfxEnabled) return;
    // Rate-limit the eat ping-pong: at LLM/turbo step rates the worm outruns
    // the voice tail and overlapping eats smear into noise.
    if (name === "eat") {
      const now = performance.now();
      if (now - this._lastEat < 160) return;
      this._lastEat = now;
    }
    try {
      if (this.ready && this.rig) {
        if (this.Tone.context.state === "suspended") this.Tone.start();
        this.playRig(name, opts);
      } else {
        this.playFallback(name, opts);
      }
    } catch (e) { /* audio must never break the game */ }
  },

  playRig(name, opts) {
    const T = this.Tone, rig = this.rig, cfg = rig.cfg;
    const base = cfg.base || "C4";
    const scale = cfg.scale || [0, 2, 4, 7, 9];
    const step = Math.max(0, opts.step | 0);
    switch (name) {
      case "eat": {
        // Continuous ping-pong run up and back down the scale: collecting
        // keeps the harmony moving forever, without ever climbing into
        // shrill highs.
        const cycle = scale.length * 2;
        const pos = step % cycle;
        const idx = pos < scale.length ? pos : cycle - 1 - pos;
        this.fire(rig.inst, this.note(base, scale[idx]), 0.16, 0, 0.85);
        break;
      }
      case "death": {
        // Gentle sighs, not scares: soft falling phrases, no noise bursts.
        switch (cfg.death) {
          case "glitch":   // MATRIX: three-note digital sigh
            ["C5", "G#4", "D4"].forEach((n, i) => this.fire(rig.inst, n, 0.12, i * 0.09, 0.6));
            break;
          case "pluckDown":
            this.fire(rig.inst, this.note(base, 7), 0.3, 0, 0.7);
            this.fire(rig.inst, this.note(base, 0), 0.5, 0.16, 0.6);
            break;
          case "rumble":
            this.fire(rig.inst, "C1", 0.6, 0, 0.7);
            this.fire(rig.inst, "C1", 0.8, 0.25, 0.5);
            break;
          case "bellDown":
            this.fire(rig.inst, this.note(base, 0), 0.5, 0, 0.6);
            this.fire(rig.inst, this.note(base, -5), 0.8, 0.2, 0.5);
            break;
          case "warmDown":
            this.fire(rig.inst, this.note(base, 0), 0.4, 0, 0.6);
            this.fire(rig.inst, this.note(base, -4), 0.7, 0.18, 0.5);
            break;
          case "sub":
          default:         // CYBER: soft falling sigh
            this.fire(rig.inst, this.note(base, 0), 0.4, 0, 0.7);
            this.fire(rig.inst, this.note(base, -5), 0.6, 0.16, 0.55);
            break;
        }
        break;
      }
      case "theme": {
        // Chord built from the theme's own scale — the world announces itself.
        const notes = [this.note(base, scale[0]), this.note(base, scale[2 % scale.length]), this.note(base, scale[4 % scale.length])];
        // Sustaining voices can't take overlapping monophonic notes: the
        // collided releases leave a held drone under the eat run. Give them a
        // short arpeggio whose notes never overlap; non-sustaining rigs (pluck,
        // membrane, zero-sustain synths) keep the full chord.
        const sustains = ((rig.inst.envelope && rig.inst.envelope.sustain) || 0) > 0.05;
        if (sustains) {
          notes.forEach((n, i) => this.fire(rig.inst, n, 0.14, 0.02 + i * 0.17));
        } else if (typeof rig.inst.triggerAttackRelease === "function") {
          try { rig.inst.triggerAttackRelease(notes, 0.5); }
          catch (e) {
            // Monophonic rigs reject note arrays; re-fire staggered forward so
            // the failed attempt's consumed time base can't strand the envelope.
            notes.forEach((n, i) => this.fire(rig.inst, n, 0.5, 0.05 + i * 0.07));
          }
        } else {
          this.fire(rig.inst, notes[0], 0.5);
        }
        break;
      }
      case "weather": {
        const w = (WEATHER_REGISTRY[game.env.weather] || {}).sound || "chime";
        switch (w) {
          case "swell":   // RAIN: soft noise wash
            rig.noise.triggerAttackRelease(0.9);
            break;
          case "rumble":  // STORM: low thunder + noise
            this.fire(rig.inst, "C1", 0.8);
            rig.noise.triggerAttackRelease(0.7, T.now() + 0.1);
            break;
          case "air":     // FOG: airy sustained hiss
            rig.noise.triggerAttackRelease(1.2);
            break;
          case "shimmer": // SNOW: three high sparkles
            [12, 16, 19].forEach((d, i) => this.fire(rig.inst, this.note(base, d), 0.25, i * 0.13, 0.5));
            break;
          case "chime":
          default:        // CLEAR: soft lift
            this.fire(rig.inst, this.note(base, 0), 0.3, 0, 0.6);
            this.fire(rig.inst, this.note(base, 4), 0.4, 0.14, 0.6);
            break;
        }
        break;
      }
      case "reset":
        this.fire(rig.inst, this.note(base, 0), 0.18, 0, 0.6);
        this.fire(rig.inst, this.note(base, 7), 0.3, 0.12, 0.55);
        break;
      case "ui":
      default:
        rig.uiSynth.triggerAttackRelease(this.note(base, 19), 0.04);
        break;
    }
  },

  // Raw-oscillator fallback (tone.js CDN unreachable): same events,
  // theme-tinted pitch via FALLBACK_PITCH.
  playFallback(name, opts) {
    const p = FALLBACK_PITCH[game.env.theme] || 440;
    const step = Math.max(0, opts.step | 0);
    const at = (fn, ms) => setTimeout(fn, ms);
    switch (name) {
      case "eat":
        playTone(p * (1 + (step % 8) * 0.12), 0.06, "triangle", 0.045);
        break;
      case "death":
        playTone(220, 0.25, "sine", 0.05);
        at(() => playTone(165, 0.35, "sine", 0.04), 120);
        break;
      case "theme":
        playTone(p, 0.09, "sine", 0.045);
        at(() => playTone(p * 1.5, 0.14, "sine", 0.04), 90);
        break;
      case "weather": {
        const w = (WEATHER_REGISTRY[game.env.weather] || {}).sound || "chime";
        if (w === "rumble") playTone(80, 0.5, "sine", 0.05);
        else if (w === "swell") playTone(300, 0.6, "sine", 0.035);
        else if (w === "air") playTone(900, 0.6, "sine", 0.03);
        else if (w === "shimmer") [0, 1, 2].forEach(i => at(() => playTone(p * 2 * (1 + i * 0.25), 0.08, "sine", 0.04), i * 110));
        else { playTone(p, 0.1, "sine", 0.05); at(() => playTone(p * 1.25, 0.14, "sine", 0.05), 120); }
        break;
      }
      case "reset":
        playTone(p * 0.75, 0.08, "sine", 0.04);
        at(() => playTone(p, 0.12, "sine", 0.04), 90);
        break;
      case "ui":
      default:
        playTone(880, 0.03, "sine", 0.02);
        break;
    }
  },
};


// Cross-module toggle (imported bindings are read-only, so flipping lives here).
function toggleSfx() { sfxEnabled = !sfxEnabled; return sfxEnabled; }

export { sfx, toggleSfx };
