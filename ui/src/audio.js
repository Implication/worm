// Synthesized SFX — tone.js rig per theme, raw WebAudio fallback.
import { THEME_REGISTRY, WEATHER_REGISTRY } from './data.js';
import { SYNTH_PROFILES, EAT_RECIPE } from './audio-profiles.js';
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

// Sandbox ambient cues (issue #62): strictly additive one-shots for the
// streamed world — phase-through shimmer, transit pass-by swell,
// district-boundary chime. New case branches only: the golden-locked tables
// (SYNTH_PROFILES / EAT_RECIPE in audio-profiles.js, THEME_REGISTRY[].audio)
// are never referenced for modification, and test/audio-golden stays green.
// Per-cue rate limits keep boundary flicker and rapid pass-bys from
// machine-gunning the one-shots (same pattern as the eat throttle).
const SANDBOX_CUES = { phase: 450, transit: 1400, district: 1400 };

// Per-source volume mixer (accessibility + dev tuning). Each sound event and a
// master level get an independent 0..1 trim, persisted to localStorage so
// dialed-in numbers survive reloads. Applied as a velocity multiplier at the
// trigger sites — the golden-locked synth profiles (SYNTH_PROFILES /
// EAT_RECIPE) are never touched, and every trim at 1 reproduces the current
// mix exactly (Tone's default attack velocity is 1, so trimming from 1 is a
// no-op until you move a slider).
const MIX_KEY = "***";
const MIX_SOURCES = ["eat", "death", "theme", "weather", "phase", "transit", "district", "reset", "ui"];
function clampVol(v) {
  const n = Number(v);
  if (!isFinite(n)) return 1;
  return Math.max(0, Math.min(1, n));
}

const sfx = {
  Tone: null,
  master: null,
  ready: false,
  rig: null,          // { cfg, bus, inst, uiSynth, noise, nodes[] }
  rigTheme: "",
  _dreamKey: "",      // non-empty while a dream-event rig override is active
  _lastEat: 0,
  _lastCue: {},                          // per-name throttle stamps (sandbox cues, issue #62)
  _cues: { phase: 0, transit: 0, district: 0 },   // fired-cue counters (headless probes)
  _src: "",                                       // sound name being played (fire() reads it)
  masterVol: 1,
  sourceVol: { eat: 1, death: 1, theme: 1, weather: 1, phase: 1, transit: 1, district: 1, reset: 1, ui: 1 },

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
    if (!this.ready) return;
    // Dream events own the rig while a sweep is active (issue #67): theme
    // changes queue until the dream resolves, then game.js re-calls setTheme
    // with the current theme and the rig rebuilds from it.
    if (this._dreamKey) return;
    if (themeId === this.rigTheme) return;
    const entry = THEME_REGISTRY[themeId] || THEME_REGISTRY.CYBER;
    this.buildRig(entry.audio || {}, themeId);
  },

  // Dream-event audio morph (issue #67): swap in the sweep's rig override
  // (DREAM_REGISTRY[].audio — same cfg shape as a theme's, so playRig needs
  // no changes and the golden-locked SYNTH_PROFILES voices are only ever
  // referenced, never modified). Pass null to resolve back to the theme rig.
  setDreamAudio(cfg, dreamId) {
    if (!this.ready) return;
    if (!cfg) {
      this._dreamKey = "";
      const entry = THEME_REGISTRY[game.env.theme] || THEME_REGISTRY.CYBER;
      this.buildRig(entry.audio || {}, game.env.theme);
      return;
    }
    this._dreamKey = "dream:" + (dreamId || "unknown");
    this.buildRig(cfg, this._dreamKey);
  },

  buildRig(cfg, key) {
    const T = this.Tone;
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
      this.rigTheme = key;
    } catch (e) { this.rig = null; this.rigTheme = ""; }
  },

  makeSynth(kind) {
    const T = this.Tone;
    // Soft-leaning voices throughout: low level, gentle envelopes, no
    // piercing highs — the pilot world should feel chill, not harsh.
    // Params are golden-locked in audio-profiles.js (test/audio-golden).
    const p = SYNTH_PROFILES[kind] || SYNTH_PROFILES.fat;
    return new T[p.class](p.params);
  },

  note(base, deg) { return this.Tone.Frequency(base).transpose(deg).toNote(); },

  // Sandbox cue counters (issue #62): headless probes read these to prove
  // the phase/transit/district triggers fire and throttle (fresh object —
  // debug-path allocation only, never the render hot path).
  cueState() { return { phase: this._cues.phase, transit: this._cues.transit, district: this._cues.district }; },

  // --- Per-source volume mixer (accessibility + dev tuning) ---
  // Restore persisted trims. Guarded so a node/test import (no localStorage)
  // never throws; corrupt/absent storage falls back to the defaults.
  loadMix() {
    if (typeof localStorage === "undefined") return;
    try {
      const raw = localStorage.getItem(MIX_KEY);
      if (!raw) return;
      const m = JSON.parse(raw);
      this.masterVol = clampVol(m.master);
      for (const k of MIX_SOURCES) if (m[k] !== undefined) this.sourceVol[k] = clampVol(m[k]);
    } catch (e) { /* keep defaults */ }
  },
  saveMix() {
    if (typeof localStorage === "undefined") return;
    try {
      const m = { master: this.masterVol };
      for (const k of MIX_SOURCES) m[k] = this.sourceVol[k];
      localStorage.setItem(MIX_KEY, JSON.stringify(m));
    } catch (e) { /* storage blocked/full -> in-memory only */ }
  },
  volOf(name) {
    const v = this.sourceVol[name];
    return typeof v === "number" ? v : 1;
  },
  // Combined linear trim for one source: per-source * master.
  gainFor(name) { return this.volOf(name) * this.masterVol; },
  setSourceVolume(name, v) {
    if (MIX_SOURCES.indexOf(name) < 0) return;
    this.sourceVol[name] = clampVol(v);
    this.saveMix();
  },
  setMasterVolume(v) {
    this.masterVol = clampVol(v);
    this.saveMix();
  },
  getMasterVolume() { return this.masterVol; },
  getSourceVolumes() {
    const out = { master: this.masterVol };
    for (const k of MIX_SOURCES) out[k] = this.sourceVol[k];
    return out;
  },

  fire(inst, note, dur, when = 0, vel) {
    const t = this.Tone.now() + when;
    // Velocity carries the per-source + master trim (gainFor); an omitted vel
    // and a trim of 1 both resolve to Tone's default attack of 1, so nothing
    // changes until a slider moves.
    const v = (vel === undefined ? 1 : vel) * this.gainFor(this._src);
    if (typeof inst.triggerAttackRelease === "function") {
      inst.triggerAttackRelease(note, dur, t, v);
    } else {
      inst.triggerAttack(note, t, v);
    }
  },

  play(name, opts = {}) {
    if (!sfxEnabled) return;
    this._src = name;
    // Rate-limit the eat ping-pong: at LLM/turbo step rates the worm outruns
    // the voice tail and overlapping eats smear into noise.
    if (name === "eat") {
      const now = performance.now();
      if (now - this._lastEat < EAT_RECIPE.throttleMs) return;
      this._lastEat = now;
    }
    // Sandbox ambient cues (issue #62): same throttle pattern, per-name.
    // The counter marks "cue passed the rate limit" — sound production
    // depends on rig/autoplay state, the trigger logic is what's probed.
    const cueThrottle = SANDBOX_CUES[name];
    if (cueThrottle !== undefined) {
      const now = performance.now();
      if (now - (this._lastCue[name] || 0) < cueThrottle) return;
      this._lastCue[name] = now;
      this._cues[name]++;
    }
    // Trimmed fully out (source or master at 0): the throttle/counter above
    // already ran, so probes still observe the trigger — just produce nothing.
    if (this.gainFor(name) <= 0) return;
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
        this.fire(rig.inst, this.note(base, scale[idx]), EAT_RECIPE.noteDur, 0, EAT_RECIPE.vel);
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
          try { rig.inst.triggerAttackRelease(notes, 0.5, T.now(), this.gainFor("theme")); }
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
            rig.noise.triggerAttackRelease(0.9, T.now(), this.gainFor("weather"));
            break;
          case "rumble":  // STORM: low thunder + noise
            this.fire(rig.inst, "C1", 0.8);
            rig.noise.triggerAttackRelease(0.7, T.now() + 0.1, this.gainFor("weather"));
            break;
          case "air":     // FOG: airy sustained hiss
            rig.noise.triggerAttackRelease(1.2, T.now(), this.gainFor("weather"));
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
      case "phase": {
        // Phase-through shimmer (issue #62): two high, soft sparkles —
        // shorter and quieter than the weather SNOW shimmer, because this
        // fires per phasing episode, not per weather change.
        this.fire(rig.inst, this.note(base, 19), 0.09, 0, 0.3);
        this.fire(rig.inst, this.note(base, 24), 0.13, 0.06, 0.24);
        break;
      }
      case "transit": {
        // Transit pass-by swell (issue #62): one low noise wash under the
        // monorail — the city's only moving traffic, heard as you glide past.
        rig.noise.triggerAttackRelease(1.2, T.now(), this.gainFor("transit"));
        break;
      }
      case "district": {
        // District-boundary chime (issue #62): two rising sines on the quiet
        // UI voice — crossing into/out of the origin neon district.
        this.fire(rig.uiSynth, this.note(base, 12), 0.28, 0, 0.5);
        this.fire(rig.uiSynth, this.note(base, 19), 0.4, 0.13, 0.42);
        break;
      }
      case "reset":
        this.fire(rig.inst, this.note(base, 0), 0.18, 0, 0.6);
        this.fire(rig.inst, this.note(base, 7), 0.3, 0.12, 0.55);
        break;
      case "ui":
      default:
        rig.uiSynth.triggerAttackRelease(this.note(base, 19), 0.04, T.now(), this.gainFor("ui"));
        break;
    }
  },

  // Raw-oscillator fallback (tone.js CDN unreachable): same events,
  // theme-tinted pitch via FALLBACK_PITCH. The mixer trim scales every beep
  // so per-source/master volume works in fallback mode too.
  playFallback(name, opts) {
    const p = FALLBACK_PITCH[game.env.theme] || 440;
    const step = Math.max(0, opts.step | 0);
    const at = (fn, ms) => setTimeout(fn, ms);
    const g = this.gainFor(name);
    const pt = (freq, dur, type, vol) => playTone(freq, dur, type, vol * g);
    switch (name) {
      case "eat":
        pt(p * (1 + (step % 8) * 0.12), 0.06, "triangle", 0.045);
        break;
      case "death":
        pt(220, 0.25, "sine", 0.05);
        at(() => pt(165, 0.35, "sine", 0.04), 120);
        break;
      case "theme":
        pt(p, 0.09, "sine", 0.045);
        at(() => pt(p * 1.5, 0.14, "sine", 0.04), 90);
        break;
      case "weather": {
        const w = (WEATHER_REGISTRY[game.env.weather] || {}).sound || "chime";
        if (w === "rumble") pt(80, 0.5, "sine", 0.05);
        else if (w === "swell") pt(300, 0.6, "sine", 0.035);
        else if (w === "air") pt(900, 0.6, "sine", 0.03);
        else if (w === "shimmer") [0, 1, 2].forEach(i => at(() => pt(p * 2 * (1 + i * 0.25), 0.08, "sine", 0.04), i * 110));
        else { pt(p, 0.1, "sine", 0.05); at(() => pt(p * 1.25, 0.14, "sine", 0.05), 120); }
        break;
      }
      case "phase":   // shimmer: two high sparkles (issue #62)
        pt(p * 2, 0.08, "sine", 0.035);
        at(() => pt(p * 2.52, 0.1, "sine", 0.03), 60);
        break;
      case "transit": // swell: one soft low wash (issue #62)
        pt(p * 0.75, 0.5, "sine", 0.03);
        break;
      case "district": // chime: two rising sines (issue #62)
        pt(p * 1.5, 0.22, "sine", 0.04);
        at(() => pt(p * 2, 0.3, "sine", 0.035), 120);
        break;
      case "reset":
        pt(p * 0.75, 0.08, "sine", 0.04);
        at(() => pt(p, 0.12, "sine", 0.04), 90);
        break;
      case "ui":
      default:
        pt(880, 0.03, "sine", 0.02);
        break;
    }
  },
};


// Restore persisted volume trims before the first play (no-op without
// localStorage, e.g. under node tests).
sfx.loadMix();


// Cross-module toggle (imported bindings are read-only, so flipping lives here).
function toggleSfx() { sfxEnabled = !sfxEnabled; return sfxEnabled; }

export { sfx, toggleSfx };
