//! Chill, catalog-driven WebAudio rig — zero external files, pure synthesis.
//!
//! Signal chain (built once on the first user gesture, see [`Audio::unlock`]):
//!
//! ```text
//! per-voice gain ─┬─> theme bus (gain = 10^(level_db/20)) ─> master (~-10 dB)
//!                 │            │                                  │
//!                 │            ├─> convolver (procedural IR) ─> wet ─┤
//!                 │            │                                     v
//!                 │            └─> delay ─> echo ──────────────> DynamicsCompressor ─> destination
//!                 └────────────────────> delay ─> feedback ─┐ (loop)
//! ```
//!
//! Everything is gentle by design (Dusk: "less harsh sounds … more chill"):
//! exponential envelopes never ramp to exact zero, the compressor keeps the
//! whole mix under a soft ceiling, and every failure path is non-fatal —
//! audio is juice, never a hard dependency.
//!
//! Theme/atmosphere character comes from `catalog.rs` ([`catalog::AudioDef`]):
//! voice kind, pentatonic scale, reverb/delay mix, bus level and death-phrase
//! style. No gameplay coupling lives here.

use web_sys::{
    AudioBuffer, AudioBufferSourceNode, AudioContext, AudioParam, BiquadFilterType,
    ConvolverNode, DelayNode, DynamicsCompressorNode, GainNode, OscillatorNode,
    OscillatorType,
};

use crate::catalog::{self, AudioDef};

/// Legacy oscillator shape for [`Audio::tone`] (kept for app.rs call sites).
#[derive(Clone, Copy)]
pub enum Tone {
    Sine,
    Triangle,
}

impl Tone {
    fn osc_type(self) -> OscillatorType {
        match self {
            Tone::Sine => OscillatorType::Sine,
            Tone::Triangle => OscillatorType::Triangle,
        }
    }
}

/// Persistent node graph. Every node is kept alive in a Rust handle on purpose:
/// WebAudio garbage-collects effect nodes that no JavaScript reference holds
/// while nothing is playing, which would silently break the chain between notes.
/// A few fields (compressor/convolver/delay/echo) are never read from Rust — they
/// exist purely as JS-reference holders for the persistent graph — hence the
/// dead_code allow.
#[allow(dead_code)]
#[derive(Clone)]
struct Rig {
    bus: GainNode,
    master: GainNode,
    compressor: DynamicsCompressorNode,
    convolver: ConvolverNode,
    wet: GainNode,
    delay: DelayNode,
    feedback: GainNode,
    echo: GainNode,
    noise: AudioBuffer,
}

/// One ambient weather bed (looping filtered-noise source + fade gain + LFOs).
#[derive(Clone)]
struct WeatherBed {
    src: AudioBufferSourceNode,
    gain: GainNode,
    lfos: Vec<OscillatorNode>,
}

pub struct Audio {
    ctx: Option<AudioContext>,
    enabled: bool,
    rig: Option<Rig>,
    bed: Option<WeatherBed>,
}

impl Audio {
    pub fn new() -> Self {
        Audio {
            ctx: None,
            enabled: true,
            rig: None,
            bed: None,
        }
    }

    /// Flip the mute state; returns the new state (true = on).
    /// Muting also fades out any live weather bed so "off" really means off.
    pub fn toggle(&mut self) -> bool {
        self.enabled = !self.enabled;
        if !self.enabled {
            if let (Some(ctx), Some(bed)) = (self.ctx.clone(), self.bed.take()) {
                stop_bed(&ctx, &bed);
            }
        }
        self.enabled
    }

    /// One short enveloped oscillator note (legacy primitive). Routed through
    /// the rig's compressed master when available so even old call sites stay
    /// gentle. All failures are non-fatal: audio is juice, never a hard dependency.
    pub fn tone(&mut self, freq: f32, dur: f32, tone: Tone, vol: f32) {
        if !self.enabled {
            return;
        }
        let ctx = match &self.ctx {
            Some(c) => c.clone(),
            None => return, // not unlocked by a gesture yet
        };
        let now = ctx.current_time();
        let dur = (dur as f64).max(0.02);
        let osc = match ctx.create_oscillator() {
            Ok(o) => o,
            Err(_) => return,
        };
        let gain = match ctx.create_gain() {
            Ok(g) => g,
            Err(_) => return,
        };
        osc.set_type(tone.osc_type());
        if osc.frequency().set_value_at_time(freq, now).is_err() {
            return;
        }
        envelope(&gain.gain(), now, 0.008, dur, vol);
        let _ = osc.connect_with_audio_node(&gain);
        match &self.rig {
            Some(rig) => {
                let _ = gain.connect_with_audio_node(&rig.master);
            }
            None => {
                let _ = gain.connect_with_audio_node(&ctx.destination());
            }
        }
        let _ = osc.start_with_when(now);
        let _ = osc.stop_with_when(now + dur + 0.05);
    }

    /// Create (or resume) the audio context and build the chill rig. Must be
    /// called from a user gesture handler; browsers keep the context
    /// suspended otherwise.
    pub fn unlock(&mut self) {
        if let Some(ctx) = &self.ctx {
            let _ = ctx.resume();
            return;
        }
        match AudioContext::new() {
            Ok(ctx) => {
                let _ = ctx.resume();
                self.ctx = Some(ctx);
                self.build_rig();
            }
            Err(e) => {
                web_sys::console::warn_1(&format!("audio unavailable: {e:?}").into());
            }
        }
    }

    /// Pentatonic "collect" ping: one soft note per pickup. Successive notes
    /// walk up the theme scale and back down (ping-pong), so collecting plays
    /// as a gentle melodic line instead of the same harsh repeat.
    pub fn eat(&mut self, theme: &str, step: usize) {
        if !self.enabled {
            return;
        }
        let (Some(ctx), Some(rig)) = (self.ctx.clone(), self.rig.clone()) else {
            return;
        };
        let def = catalog::theme(theme).audio;
        apply_theme(&rig, &def, ctx.current_time());
        let deg = pingpong(step, def.scale.len());
        let midi = def.base_midi + def.scale.get(deg).copied().unwrap_or(0);
        let when = ctx.current_time() + 0.02;
        play_voice(
            &ctx,
            &rig.bus,
            &rig.noise,
            def.voice,
            midi_to_hz(midi),
            when,
            0.09,
            0.16,
        );
    }

    /// Gentle falling 3-4 note phrase in the theme's death style. Never a
    /// noise-burst sting, never a scare sound — just a soft descend to the root.
    pub fn death(&mut self, theme: &str) {
        if !self.enabled {
            return;
        }
        let (Some(ctx), Some(rig)) = (self.ctx.clone(), self.rig.clone()) else {
            return;
        };
        let def = catalog::theme(theme).audio;
        apply_theme(&rig, &def, ctx.current_time());
        let (count, spacing, decay_scale, voice_override) = death_phrase(def.death);
        let voice = voice_override.unwrap_or(def.voice);
        let when0 = ctx.current_time() + 0.02;
        for i in 0..count {
            // Descend from the top degree down to the root (resolved, calm).
            let deg = (count - 1 - i).min(def.scale.len() - 1);
            let midi = def.base_midi + def.scale.get(deg).copied().unwrap_or(0);
            let when = when0 + i as f64 * spacing;
            play_voice(
                &ctx,
                &rig.bus,
                &rig.noise,
                voice,
                midi_to_hz(midi),
                when,
                0.25 * decay_scale,
                0.15,
            );
        }
    }

    /// Soft 2-3 note chord (scale degrees 0/2/4) when a world/theme changes.
    pub fn theme_sting(&mut self, theme: &str) {
        if !self.enabled {
            return;
        }
        let (Some(ctx), Some(rig)) = (self.ctx.clone(), self.rig.clone()) else {
            return;
        };
        let def = catalog::theme(theme).audio;
        apply_theme(&rig, &def, ctx.current_time());
        let when0 = ctx.current_time() + 0.02;
        for (i, deg) in [0usize, 2, 4].into_iter().enumerate() {
            let midi = def.base_midi + def.scale.get(deg).copied().unwrap_or(0);
            let when = when0 + i as f64 * 0.03; // tiny stagger avoids phase-stacking
            play_voice(
                &ctx,
                &rig.bus,
                &rig.noise,
                def.voice,
                midi_to_hz(midi),
                when,
                0.9,
                0.12,
            );
        }
    }

    /// Ambient signature for an atmosphere (`none|swell|rumble|air|shimmer|
    /// crackle|wind`). A quiet, smooth filtered-noise bed fades in; the previous
    /// bed fades out. Loops are permitted here — they stay low and gentle.
    pub fn weather(&mut self, atmos: &str) {
        if !self.enabled {
            return;
        }
        if let (Some(ctx), Some(bed)) = (self.ctx.clone(), self.bed.take()) {
            stop_bed(&ctx, &bed);
        }
        let kind = catalog::atmosphere(atmos).sound;
        if kind == "none" {
            return;
        }
        let (Some(ctx), Some(rig)) = (self.ctx.clone(), self.rig.clone()) else {
            return;
        };
        let when = ctx.current_time() + 0.02;
        if let Some(bed) = start_bed(&ctx, &rig, kind, when) {
            self.bed = Some(bed);
        }
    }

    /// Neutral soft blip (run reset / world reload). No theme color.
    pub fn reset(&mut self) {
        if !self.enabled {
            return;
        }
        let (Some(ctx), Some(rig)) = (self.ctx.clone(), self.rig.clone()) else {
            return;
        };
        let when = ctx.current_time() + 0.02;
        if let (Ok(osc), Ok(g)) = (ctx.create_oscillator(), ctx.create_gain()) {
            osc.set_type(OscillatorType::Sine);
            let _ = osc.frequency().set_value_at_time(440.0, when);
            envelope(&g.gain(), when, 0.01, 0.12, 0.1);
            let _ = osc.connect_with_audio_node(&g);
            let _ = g.connect_with_audio_node(&rig.bus);
            let _ = osc.start_with_when(when);
            let _ = osc.stop_with_when(when + 0.2);
        }
    }

    /// Build the persistent chain: bus -> master -> compressor -> destination,
    /// plus reverb (convolver + procedural impulse) and feedback-delay sends.
    /// Best-effort: any failure leaves `rig` unset and every event stays silent
    /// (tone() then falls back to a direct connection).
    fn build_rig(&mut self) {
        let Some(ctx) = self.ctx.clone() else { return };
        let nodes = (
            ctx.create_gain(),          // bus
            ctx.create_gain(),          // master
            ctx.create_dynamics_compressor(), // compressor
            ctx.create_convolver(),     // convolver
            ctx.create_gain(),          // wet
            ctx.create_delay(),         // delay
            ctx.create_gain(),          // feedback
            ctx.create_gain(),          // echo
            make_noise(&ctx, 2.0),      // shared white-noise buffer
        );
        let (Ok(bus), Ok(master), Ok(compressor), Ok(convolver), Ok(wet), Ok(delay), Ok(feedback), Ok(echo), noise) =
            nodes
        else {
            web_sys::console::warn_1(&"audio rig build failed".into());
            return;
        };
        let Some(noise) = noise else {
            web_sys::console::warn_1(&"audio noise buffer failed".into());
            return;
        };

        // master ~ -10 dB; compressor keeps everything under a soft ceiling.
        let _ = master.gain().set_value(0.316);
        let _ = compressor.threshold().set_value(-18.0);
        let _ = compressor.knee().set_value(24.0); // soft knee
        let _ = compressor.ratio().set_value(8.0);
        let _ = compressor.attack().set_value(0.01);
        let _ = compressor.release().set_value(0.3);

        // Main path.
        let _ = bus.connect_with_audio_node(&master);
        let _ = master.connect_with_audio_node(&compressor);
        let _ = compressor.connect_with_audio_node(&ctx.destination());

        // Reverb send: bus -> convolver -> wet -> master.
        let _ = bus.connect_with_audio_node(&convolver);
        let _ = convolver.connect_with_audio_node(&wet);
        let _ = wet.connect_with_audio_node(&master);

        // Feedback delay: bus -> delay -> echo -> master, delay -> feedback -> delay.
        let _ = bus.connect_with_audio_node(&delay);
        let _ = delay.connect_with_audio_node(&echo);
        let _ = echo.connect_with_audio_node(&master);
        let _ = delay.connect_with_audio_node(&feedback);
        let _ = feedback.connect_with_audio_node(&delay);
        let _ = delay.delay_time().set_value(0.25);
        let _ = echo.gain().set_value(0.45);

        // Neutral defaults; per-theme values are applied on each event.
        let _ = bus.gain().set_value(0.25); // ~ -12 dB
        let _ = wet.gain().set_value(0.25);
        let _ = feedback.gain().set_value(0.15);

        // Procedural impulse response (~2 s exponentially decaying noise).
        if let Some(ir) = make_ir(&ctx, 2.0) {
            convolver.set_buffer(Some(&ir));
        }
        convolver.set_normalize(true);

        self.rig = Some(Rig {
            bus,
            master,
            compressor,
            convolver,
            wet,
            delay,
            feedback,
            echo,
            noise,
        });
    }
}

impl Default for Audio {
    fn default() -> Self {
        Self::new()
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// MIDI note -> Hz (60 = C4 = 261.63, 69 = A4 = 440).
fn midi_to_hz(m: i32) -> f32 {
    440.0 * 2f32.powf((m as f32 - 69.0) / 12.0)
}

/// Ping-pong index over `len` degrees: 0,1,2,..,len-1,..,2,1,0,.. so a run of
/// pickups climbs the scale then falls back instead of repeating one note.
fn pingpong(step: usize, len: usize) -> usize {
    if len <= 1 {
        return 0;
    }
    let period = 2 * len - 2;
    let s = step % period;
    if s < len {
        s
    } else {
        period - s
    }
}

/// Click-free attack/decay envelope. Ramps down exponentially to 0.001
/// (never to exact zero — WebAudio throws on exponential ramps to 0).
fn envelope(param: &AudioParam, when: f64, attack: f64, dur: f64, peak: f32) {
    let dur = dur.max(attack + 0.02);
    let peak = peak.max(0.002);
    let _ = param.set_value_at_time(0.001, when);
    let _ = param.linear_ramp_to_value_at_time(peak, when + attack);
    let _ = param.exponential_ramp_to_value_at_time(0.001, when + dur);
}

/// Fade a bed gain in from silence to `peak` over `secs`.
fn fade_in(param: &AudioParam, when: f64, peak: f32, secs: f64) {
    let _ = param.set_value_at_time(0.001, when);
    let _ = param.linear_ramp_to_value_at_time(peak, when + secs);
}

/// Start a sine LFO at `rate` Hz whose scaled output modulates `param`
/// (a-rate). Returns the oscillator so callers that outlive it can stop it;
/// one-shot callers may drop the handle (a playing source retains itself).
fn lfo_to_param(
    ctx: &AudioContext,
    rate: f64,
    depth: f32,
    param: &AudioParam,
    when: f64,
) -> Option<OscillatorNode> {
    let lfo = ctx.create_oscillator().ok()?;
    lfo.set_type(OscillatorType::Sine);
    let _ = lfo.frequency().set_value(rate as f32);
    let depth_gain = ctx.create_gain().ok()?;
    let _ = depth_gain.gain().set_value(depth);
    let _ = depth_gain.connect_with_audio_param(param);
    let _ = lfo.start_with_when(when);
    Some(lfo)
}

/// Deterministic xorshift32 -> f32 in [0, 1). Audio doesn't need crypto RNG.
struct Rng(u32);

impl Rng {
    fn next(&mut self) -> f32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        (x >> 8) as f32 / 16_777_216.0
    }
}

/// Stereo white-noise buffer (loopable) for gong bursts and weather beds.
fn make_noise(ctx: &AudioContext, seconds: f32) -> Option<AudioBuffer> {
    let sr = ctx.sample_rate();
    let len = (sr * seconds) as u32;
    if len == 0 {
        return None;
    }
    let buf = ctx.create_buffer(2, len, sr).ok()?;
    let n = len as usize;
    let mut rng = Rng(0x9E37_79B9);
    let mut left = vec![0f32; n];
    let mut right = vec![0f32; n];
    for i in 0..n {
        left[i] = rng.next() * 2.0 - 1.0;
        right[i] = rng.next() * 2.0 - 1.0;
    }
    let _ = buf.copy_to_channel(&left, 0);
    let _ = buf.copy_to_channel(&right, 1);
    Some(buf)
}

/// Stereo reverb impulse: exponentially decaying noise with a short tail fade
/// (no click at the end). ~`seconds` long.
fn make_ir(ctx: &AudioContext, seconds: f32) -> Option<AudioBuffer> {
    let sr = ctx.sample_rate();
    let len = (sr * seconds) as u32;
    if len == 0 {
        return None;
    }
    let buf = ctx.create_buffer(2, len, sr).ok()?;
    let n = len as usize;
    let mut rng = Rng(0x1A2B_3C4D);
    let mut left = vec![0f32; n];
    let mut right = vec![0f32; n];
    for i in 0..n {
        let t = i as f32 / n as f32;
        let env = (-5.0 * t).exp() * ((1.0 - t) * 8.0).min(1.0);
        left[i] = (rng.next() * 2.0 - 1.0) * env;
        right[i] = (rng.next() * 2.0 - 1.0) * env;
    }
    let _ = buf.copy_to_channel(&left, 0);
    let _ = buf.copy_to_channel(&right, 1);
    Some(buf)
}

/// Point the shared bus/wet/feedback gains at this theme's settings (smoothly,
/// so mid-tail theme changes don't click). Feedback is capped below 0.6 to
/// avoid a runaway delay loop.
fn apply_theme(rig: &Rig, def: &AudioDef, now: f64) {
    let bus_gain = 10f32.powf(def.level_db / 20.0);
    let _ = rig.bus.gain().set_target_at_time(bus_gain, now, 0.03);
    let _ = rig.wet.gain().set_target_at_time(def.reverb.clamp(0.0, 1.0), now, 0.05);
    let _ = rig
        .feedback
        .gain()
        .set_target_at_time(def.delay.clamp(0.0, 0.55), now, 0.05);
}

/// Dispatch a synthesized note of the catalog's voice kind into `dest`.
fn play_voice(
    ctx: &AudioContext,
    dest: &GainNode,
    noise: &AudioBuffer,
    kind: &str,
    freq: f32,
    when: f64,
    dur: f64,
    vol: f32,
) {
    match kind {
        "pluck" => voice_pluck(ctx, dest, freq, when, dur, vol),
        "bell" => voice_bell(ctx, dest, freq, when, dur, vol),
        "membrane" => voice_membrane(ctx, dest, freq, when, dur, vol),
        "warm" => voice_warm(ctx, dest, freq, when, dur, vol),
        "musicbox" => voice_musicbox(ctx, dest, freq, when, dur, vol),
        "eerie" => voice_eerie(ctx, dest, freq, when, dur, vol),
        "gong" => voice_gong(ctx, dest, noise, freq, when, dur, vol),
        // "triangle" and any unknown kind fall back to the plain oscillator.
        _ => voice_triangle(ctx, dest, freq, when, dur, vol),
    }
}

/// Plain triangle oscillator with a soft envelope.
fn voice_triangle(
    ctx: &AudioContext,
    dest: &GainNode,
    freq: f32,
    when: f64,
    dur: f64,
    vol: f32,
) {
    if let (Ok(osc), Ok(g)) = (ctx.create_oscillator(), ctx.create_gain()) {
        osc.set_type(OscillatorType::Triangle);
        let _ = osc.frequency().set_value_at_time(freq, when);
        envelope(&g.gain(), when, 0.012, dur, vol);
        let _ = osc.connect_with_audio_node(&g);
        let _ = g.connect_with_audio_node(dest);
        let _ = osc.start_with_when(when);
        let _ = osc.stop_with_when(when + dur + 0.05);
    }
}

/// Triangle through a ~2 kHz lowpass with a fast exponential decay.
fn voice_pluck(
    ctx: &AudioContext,
    dest: &GainNode,
    freq: f32,
    when: f64,
    dur: f64,
    vol: f32,
) {
    if let (Ok(osc), Ok(lp), Ok(g)) = (
        ctx.create_oscillator(),
        ctx.create_biquad_filter(),
        ctx.create_gain(),
    ) {
        osc.set_type(OscillatorType::Triangle);
        let _ = osc.frequency().set_value_at_time(freq, when);
        lp.set_type(BiquadFilterType::Lowpass);
        let _ = lp.frequency().set_value(2000.0);
        let _ = lp.q().set_value(0.7);
        envelope(&g.gain(), when, 0.004, dur * 0.85, vol);
        let _ = osc.connect_with_audio_node(&lp);
        let _ = lp.connect_with_audio_node(&g);
        let _ = g.connect_with_audio_node(dest);
        let _ = osc.start_with_when(when);
        let _ = osc.stop_with_when(when + dur + 0.05);
    }
}

/// Sine fundamental plus a quiet 2x harmonic, long decay.
fn voice_bell(
    ctx: &AudioContext,
    dest: &GainNode,
    freq: f32,
    when: f64,
    dur: f64,
    vol: f32,
) {
    if let (Ok(o1), Ok(o2), Ok(g), Ok(g2)) = (
        ctx.create_oscillator(),
        ctx.create_oscillator(),
        ctx.create_gain(),
        ctx.create_gain(),
    ) {
        o1.set_type(OscillatorType::Sine);
        o2.set_type(OscillatorType::Sine);
        let _ = o1.frequency().set_value_at_time(freq, when);
        let _ = o2.frequency().set_value_at_time(freq * 2.0, when);
        let _ = g2.gain().set_value(0.3); // quiet harmonic
        envelope(&g.gain(), when, 0.008, dur, vol);
        let _ = o1.connect_with_audio_node(&g);
        let _ = o2.connect_with_audio_node(&g2);
        let _ = g2.connect_with_audio_node(&g);
        let _ = g.connect_with_audio_node(dest);
        let _ = o1.start_with_when(when);
        let _ = o1.stop_with_when(when + dur + 0.1);
        let _ = o2.start_with_when(when);
        let _ = o2.stop_with_when(when + dur + 0.1);
    }
}

/// Low sine with a downward pitch glide (soft "thoom").
fn voice_membrane(
    ctx: &AudioContext,
    dest: &GainNode,
    freq: f32,
    when: f64,
    dur: f64,
    vol: f32,
) {
    if let (Ok(osc), Ok(g)) = (ctx.create_oscillator(), ctx.create_gain()) {
        osc.set_type(OscillatorType::Sine);
        let f = osc.frequency();
        let _ = f.set_value_at_time(freq, when);
        let _ = f.exponential_ramp_to_value_at_time(freq * 0.5, when + dur * 0.7);
        envelope(&g.gain(), when, 0.01, dur, vol);
        let _ = osc.connect_with_audio_node(&g);
        let _ = g.connect_with_audio_node(dest);
        let _ = osc.start_with_when(when);
        let _ = osc.stop_with_when(when + dur + 0.05);
    }
}

/// Two slightly detuned triangles through a lowpass — a warm pad-like note.
fn voice_warm(
    ctx: &AudioContext,
    dest: &GainNode,
    freq: f32,
    when: f64,
    dur: f64,
    vol: f32,
) {
    if let (Ok(o1), Ok(o2), Ok(lp), Ok(g)) = (
        ctx.create_oscillator(),
        ctx.create_oscillator(),
        ctx.create_biquad_filter(),
        ctx.create_gain(),
    ) {
        o1.set_type(OscillatorType::Triangle);
        o2.set_type(OscillatorType::Triangle);
        let _ = o1.frequency().set_value_at_time(freq, when);
        let _ = o2.frequency().set_value_at_time(freq, when);
        let _ = o1.detune().set_value(-6.0);
        let _ = o2.detune().set_value(6.0);
        lp.set_type(BiquadFilterType::Lowpass);
        let _ = lp.frequency().set_value(1200.0);
        let _ = lp.q().set_value(0.6);
        envelope(&g.gain(), when, 0.03, dur, vol);
        let _ = o1.connect_with_audio_node(&lp);
        let _ = o2.connect_with_audio_node(&lp);
        let _ = lp.connect_with_audio_node(&g);
        let _ = g.connect_with_audio_node(dest);
        let _ = o1.start_with_when(when);
        let _ = o1.stop_with_when(when + dur + 0.05);
        let _ = o2.start_with_when(when);
        let _ = o2.stop_with_when(when + dur + 0.05);
    }
}

/// High sine with a very fast decay — a music-box tine.
fn voice_musicbox(
    ctx: &AudioContext,
    dest: &GainNode,
    freq: f32,
    when: f64,
    dur: f64,
    vol: f32,
) {
    if let (Ok(osc), Ok(g)) = (ctx.create_oscillator(), ctx.create_gain()) {
        osc.set_type(OscillatorType::Sine);
        let _ = osc.frequency().set_value_at_time(freq, when);
        envelope(&g.gain(), when, 0.002, dur * 0.5, vol);
        let _ = osc.connect_with_audio_node(&g);
        let _ = g.connect_with_audio_node(dest);
        let _ = osc.start_with_when(when);
        let _ = osc.stop_with_when(when + dur * 0.5 + 0.05);
    }
}

/// Detuned sine pair under a slow tremolo (LFO on a dedicated gain so the
/// modulation stays positive and never clicks against the envelope).
fn voice_eerie(
    ctx: &AudioContext,
    dest: &GainNode,
    freq: f32,
    when: f64,
    dur: f64,
    vol: f32,
) {
    if let (Ok(o1), Ok(o2), Ok(trem), Ok(g)) = (
        ctx.create_oscillator(),
        ctx.create_oscillator(),
        ctx.create_gain(),
        ctx.create_gain(),
    ) {
        o1.set_type(OscillatorType::Sine);
        o2.set_type(OscillatorType::Sine);
        let _ = o1.frequency().set_value_at_time(freq, when);
        let _ = o2.frequency().set_value_at_time(freq, when);
        let _ = o1.detune().set_value(-9.0);
        let _ = o2.detune().set_value(9.0);
        let _ = trem.gain().set_value(0.7); // base; LFO swings ~0.4..1.0
        let lfo = lfo_to_param(ctx, 3.5, 0.3, &trem.gain(), when);
        envelope(&g.gain(), when, 0.05, dur, vol);
        let _ = o1.connect_with_audio_node(&trem);
        let _ = o2.connect_with_audio_node(&trem);
        let _ = trem.connect_with_audio_node(&g);
        let _ = g.connect_with_audio_node(dest);
        let _ = o1.start_with_when(when);
        let _ = o1.stop_with_when(when + dur + 0.05);
        let _ = o2.start_with_when(when);
        let _ = o2.stop_with_when(when + dur + 0.05);
        // Stop the tremolo LFO with the note so it isn't left running forever.
        if let Some(lfo) = lfo {
            let _ = lfo.stop_with_when(when + dur + 0.05);
        }
    }
}

/// Bandpass-filtered noise burst plus a long low sine tail.
// web-sys marks `AudioBufferSourceNode::stop_with_when` #[deprecated] with no
// spec basis (an IDL quirk — `OscillatorNode::stop` is not deprecated); it is
// the only way to halt a looping noise burst, so the lint is allowed here.
#[allow(deprecated)]
fn voice_gong(
    ctx: &AudioContext,
    dest: &GainNode,
    noise: &AudioBuffer,
    freq: f32,
    when: f64,
    dur: f64,
    vol: f32,
) {
    // Shimmering noise burst through a bandpass.
    if let (Ok(src), Ok(bp), Ok(envb)) = (
        ctx.create_buffer_source(),
        ctx.create_biquad_filter(),
        ctx.create_gain(),
    ) {
        src.set_buffer(Some(noise));
        src.set_loop(true);
        bp.set_type(BiquadFilterType::Bandpass);
        let center = (freq * 4.0).clamp(200.0, 3000.0);
        let _ = bp.frequency().set_value(center);
        let _ = bp.q().set_value(1.2);
        envelope(&envb.gain(), when, 0.005, dur * 0.6, vol * 0.7);
        let _ = src.connect_with_audio_node(&bp);
        let _ = bp.connect_with_audio_node(&envb);
        let _ = envb.connect_with_audio_node(dest);
        let _ = src.start_with_when(when);
        let _ = src.stop_with_when(when + dur + 0.1);
    }
    // Long low sine tail.
    if let (Ok(osc), Ok(g)) = (ctx.create_oscillator(), ctx.create_gain()) {
        osc.set_type(OscillatorType::Sine);
        let _ = osc.frequency().set_value_at_time(freq, when);
        envelope(&g.gain(), when, 0.012, dur * 1.4, vol);
        let _ = osc.connect_with_audio_node(&g);
        let _ = g.connect_with_audio_node(dest);
        let _ = osc.start_with_when(when);
        let _ = osc.stop_with_when(when + dur * 1.4 + 0.1);
    }
}

/// Map a catalog death style to (note count, spacing s, decay scale, voice
/// override). Every phrase is a soft descent — never a sting.
fn death_phrase(style: &str) -> (usize, f64, f64, Option<&'static str>) {
    match style {
        "sub" => (3, 0.30, 2.0, Some("membrane")),
        "blipdown" => (4, 0.14, 0.8, None),
        "pluckdown" => (4, 0.16, 1.0, Some("pluck")),
        "rumble" => (3, 0.34, 2.2, Some("membrane")),
        "belldown" => (3, 0.26, 1.8, Some("bell")),
        "warmdown" => (3, 0.24, 1.6, Some("warm")),
        "boxdown" => (4, 0.15, 1.0, Some("musicbox")),
        "eeredown" => (3, 0.28, 1.8, Some("eerie")),
        "chimedown" => (3, 0.26, 1.8, Some("bell")),
        "gondown" => (2, 0.40, 2.4, Some("gong")),
        _ => (3, 0.22, 1.4, None),
    }
}

/// Build one ambient weather bed: looping noise -> filters -> (tremolo) ->
/// fade gain -> theme bus. Quiet and smooth by construction.
fn start_bed(ctx: &AudioContext, rig: &Rig, kind: &str, when: f64) -> Option<WeatherBed> {
    let src = ctx.create_buffer_source().ok()?;
    src.set_buffer(Some(&rig.noise));
    src.set_loop(true);
    let fade = ctx.create_gain().ok()?;
    let mut lfos: Vec<OscillatorNode> = Vec::new();
    let peak: f32;
    match kind {
        "swell" => {
            let lp = ctx.create_biquad_filter().ok()?;
            lp.set_type(BiquadFilterType::Lowpass);
            let _ = lp.frequency().set_value(480.0);
            let _ = lp.q().set_value(0.5);
            let trem = ctx.create_gain().ok()?;
            let _ = trem.gain().set_value(0.72);
            if let Some(lfo) = lfo_to_param(ctx, 0.08, 0.32, &trem.gain(), when) {
                lfos.push(lfo);
            }
            let _ = src.connect_with_audio_node(&lp);
            let _ = lp.connect_with_audio_node(&trem);
            let _ = trem.connect_with_audio_node(&fade);
            peak = 0.13;
        }
        "rumble" => {
            let lp = ctx.create_biquad_filter().ok()?;
            lp.set_type(BiquadFilterType::Lowpass);
            let _ = lp.frequency().set_value(110.0);
            let _ = lp.q().set_value(0.7);
            let trem = ctx.create_gain().ok()?;
            let _ = trem.gain().set_value(0.8);
            if let Some(lfo) = lfo_to_param(ctx, 0.05, 0.2, &trem.gain(), when) {
                lfos.push(lfo);
            }
            let _ = src.connect_with_audio_node(&lp);
            let _ = lp.connect_with_audio_node(&trem);
            let _ = trem.connect_with_audio_node(&fade);
            peak = 0.15;
        }
        "air" => {
            let hp = ctx.create_biquad_filter().ok()?;
            hp.set_type(BiquadFilterType::Highpass);
            let _ = hp.frequency().set_value(400.0);
            let lp = ctx.create_biquad_filter().ok()?;
            lp.set_type(BiquadFilterType::Lowpass);
            let _ = lp.frequency().set_value(2400.0);
            let _ = src.connect_with_audio_node(&hp);
            let _ = hp.connect_with_audio_node(&lp);
            let _ = lp.connect_with_audio_node(&fade);
            peak = 0.09;
        }
        "shimmer" => {
            let hp = ctx.create_biquad_filter().ok()?;
            hp.set_type(BiquadFilterType::Highpass);
            let _ = hp.frequency().set_value(5000.0);
            let trem = ctx.create_gain().ok()?;
            let _ = trem.gain().set_value(0.7);
            if let Some(lfo) = lfo_to_param(ctx, 0.6, 0.3, &trem.gain(), when) {
                lfos.push(lfo);
            }
            let _ = src.connect_with_audio_node(&hp);
            let _ = hp.connect_with_audio_node(&trem);
            let _ = trem.connect_with_audio_node(&fade);
            peak = 0.07;
        }
        "crackle" => {
            let bp = ctx.create_biquad_filter().ok()?;
            bp.set_type(BiquadFilterType::Bandpass);
            let _ = bp.frequency().set_value(1600.0);
            let _ = bp.q().set_value(0.9);
            let trem = ctx.create_gain().ok()?;
            let _ = trem.gain().set_value(0.65);
            if let Some(lfo) = lfo_to_param(ctx, 2.2, 0.35, &trem.gain(), when) {
                lfos.push(lfo);
            }
            let _ = src.connect_with_audio_node(&bp);
            let _ = bp.connect_with_audio_node(&trem);
            let _ = trem.connect_with_audio_node(&fade);
            peak = 0.08;
        }
        "wind" => {
            let bp = ctx.create_biquad_filter().ok()?;
            bp.set_type(BiquadFilterType::Bandpass);
            let _ = bp.frequency().set_value(450.0);
            let _ = bp.q().set_value(0.8);
            // Slow sweep of the bandpass center (frequency, not gain — stays positive).
            if let Some(lfo) = lfo_to_param(ctx, 0.07, 220.0, &bp.frequency(), when) {
                lfos.push(lfo);
            }
            let _ = src.connect_with_audio_node(&bp);
            let _ = bp.connect_with_audio_node(&fade);
            peak = 0.12;
        }
        _ => return None,
    }
    let _ = fade.connect_with_audio_node(&rig.bus);
    fade_in(&fade.gain(), when, peak, 1.2);
    let _ = src.start_with_when(when);
    Some(WeatherBed { src, gain: fade, lfos })
}

/// Fade a bed out and stop its sources (called on atmosphere change / mute).
// See voice_gong: `stop_with_when` deprecation is a web-sys IDL quirk.
#[allow(deprecated)]
fn stop_bed(ctx: &AudioContext, bed: &WeatherBed) {
    let now = ctx.current_time();
    let p = bed.gain.gain();
    let cur = p.value();
    let _ = p.cancel_scheduled_values(now);
    let _ = p.set_value_at_time(cur.max(0.002), now);
    let _ = p.exponential_ramp_to_value_at_time(0.001, now + 0.5);
    let _ = bed.src.stop_with_when(now + 0.6);
    for lfo in &bed.lfos {
        let _ = lfo.stop_with_when(now + 0.6);
    }
}