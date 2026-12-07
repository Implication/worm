//! Synthesized Web Audio SFX — zero external files, created on first gesture
//! (same approach as the original JS client: eat blip, crash buzz, world chime).

use web_sys::{AudioContext, OscillatorType};

#[derive(Clone, Copy)]
pub enum Tone {
    Sine,
    Triangle,
    Sawtooth,
}

impl Tone {
    fn osc_type(self) -> OscillatorType {
        match self {
            Tone::Sine => OscillatorType::Sine,
            Tone::Triangle => OscillatorType::Triangle,
            Tone::Sawtooth => OscillatorType::Sawtooth,
        }
    }
}

pub struct Audio {
    ctx: Option<AudioContext>,
    enabled: bool,
}

impl Audio {
    pub fn new() -> Self {
        Audio {
            ctx: None,
            enabled: true,
        }
    }

    /// Flip the mute state; returns the new state (true = on).
    pub fn toggle(&mut self) -> bool {
        self.enabled = !self.enabled;
        self.enabled
    }

    /// One short enveloped oscillator note. All failures are non-fatal:
    /// audio is juice, never a hard dependency.
    pub fn tone(&mut self, freq: f32, dur: f32, tone: Tone, vol: f32) {
        if !self.enabled {
            return;
        }
        let ctx = match &self.ctx {
            Some(c) => c.clone(),
            None => return, // not unlocked by a gesture yet
        };
        let now = ctx.current_time();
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
        let gp = gain.gain();
        let _ = gp.set_value_at_time(vol, now);
        let _ = gp.exponential_ramp_to_value_at_time(0.001, now + dur as f64);
        let _ = osc.connect_with_audio_node(&gain);
        let _ = gain.connect_with_audio_node(&ctx.destination());
        let _ = osc.start();
        let _ = osc.stop_with_when(now + dur as f64);
    }
    /// Create (or resume) the audio context. Must be called from a user
    /// gesture handler; browsers keep the context suspended otherwise.
    pub fn unlock(&mut self) {
        if let Some(ctx) = &self.ctx {
            let _ = ctx.resume();
            return;
        }
        match AudioContext::new() {
            Ok(ctx) => {
                let _ = ctx.resume();
                self.ctx = Some(ctx);
            }
            Err(e) => {
                web_sys::console::warn_1(&format!("audio unavailable: {e:?}").into());
            }
        }
    }
}

impl Default for Audio {
    fn default() -> Self {
        Self::new()
    }
}