//! Reward-shaping warp — the single code path every personality flows through.
//!
//! A warp is pure data (see `presets/personalities.json`): fear/hunger gains
//! reshape the 8-dim sensor vector before the pilot MLP sees it, and a
//! per-action bias shapes the raw logits afterwards. `/api/step`, the race
//! engine and the UI mirror all reduce to [`decide`]; no personality is a
//! code fork, and issue #7's live sliders will drive these same knobs.
use serde::{Deserialize, Serialize};

use crate::brains;

/// Per-action additive logit bonus: the "reward weights" of a preset.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Bias {
    pub straight: f32,
    pub left: f32,
    pub right: f32,
}

impl Bias {
    pub const NEUTRAL: Bias = Bias { straight: 0.0, left: 0.0, right: 0.0 };

    pub fn as_array(&self) -> [f32; 3] {
        [self.straight, self.left, self.right]
    }
}

/// Named reward-shaping knobs. All declarative data, editable in JSON.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Warp {
    /// Gain on the three danger sensors (dims 0..=2). 0 = neutral, positive
    /// amplifies threat (caution), negative attenuates it (recklessness).
    pub fear: f32,
    /// Gain on the four food sensors (dims 3..=6). 0 = neutral, positive
    /// amplifies food pull (greed).
    pub hunger: f32,
    /// Additive logit bonus per action (straight / left / right).
    pub bias: Bias,
}

impl Default for Warp {
    fn default() -> Self {
        Self { fear: 0.0, hunger: 0.0, bias: Bias::NEUTRAL }
    }
}

impl Warp {
    /// Scale danger dims by (1 + fear), food dims by (1 + hunger).
    fn gains(&self) -> (f32, f32) {
        ((1.0 + self.fear).max(0.05), (1.0 + self.hunger).max(0.05))
    }
}

/// One shaped decision — the only way sensors become an action.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Decision {
    /// Warped sensor vector fed to the pilot MLP.
    pub sensors: [f32; 8],
    /// Shaped logits (raw pilot output + bias).
    pub logits: [f32; 3],
    /// Argmax over shaped logits: 0 = straight, 1 = left, 2 = right.
    pub action: usize,
    /// Softmax over shaped logits.
    pub probs: [f32; 3],
}

/// Scale danger dims by (1 + fear), food dims by (1 + hunger). Gains are
/// floored at 0.05 so a warp can never flip or fully mute a sensor.
pub fn warp_sensors(sensors: &[f32; 8], w: &Warp) -> [f32; 8] {
    let (fear_gain, hunger_gain) = w.gains();
    let mut out = *sensors;
    for v in out.iter_mut().take(3) {
        *v *= fear_gain;
    }
    for v in out.iter_mut().skip(3).take(4) {
        *v *= hunger_gain;
    }
    out
}

/// Warp sensors, run the one autopilot MLP, apply the bias, decide.
pub fn decide(sensors: &[f32; 8], w: &Warp) -> Decision {
    let warped = warp_sensors(sensors, w);
    let raw = brains::step_logits(&warped);
    let b = w.bias.as_array();
    let shaped = [raw[0] + b[0], raw[1] + b[1], raw[2] + b[2]];
    Decision {
        sensors: warped,
        logits: shaped,
        action: brains::argmax(&shaped),
        probs: brains::softmax(&shaped),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn neutral_warp_is_the_raw_pilot() {
        // The base brain must behave exactly as before warps existed.
        let cases: &[&[f32; 8]] = &[
            &[1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0],
            &[0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0],
            &[1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0],
            &[0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0],
        ];
        for s in cases {
            let raw = brains::step(s);
            let d = decide(s, &Warp::default());
            assert_eq!(raw.0, d.action, "action mismatch for sensors {s:?}");
            for k in 0..3 {
                assert!((raw.1[k] - d.probs[k]).abs() < 1e-6, "prob mismatch for sensors {s:?}");
            }
        }
    }

    #[test]
    fn warp_scales_the_right_dims() {
        let s = [1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0];
        let w = Warp { fear: 1.0, hunger: 2.0, bias: Bias::NEUTRAL };
        let out = warp_sensors(&s, &w);
        // fear=1 -> danger dims x2; hunger=2 -> food dims x3; turbo dim untouched.
        assert_eq!(out, [2.0, 2.0, 2.0, 3.0, 3.0, 3.0, 3.0, 1.0]);
    }

    #[test]
    fn extreme_fear_cannot_invert_or_zero_a_sensor() {
        let s = [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        let w = Warp { fear: -0.95, hunger: 0.0, bias: Bias::NEUTRAL };
        let out = warp_sensors(&s, &w);
        assert!((out[0] - 0.05).abs() < 1e-6, "gain floor missing: {}", out[0]);
    }

    #[test]
    fn bias_overrides_a_close_call() {
        // Danger straight + food straight: the raw pilot turns left (selftest case).
        let s = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0];
        assert_eq!(brains::step(&s).0, 1);
        // A strong straight reward flips the decision — reward shaping works.
        let w = Warp { fear: 0.0, hunger: 0.0, bias: Bias { straight: 6.0, left: 0.0, right: 0.0 } };
        assert_eq!(decide(&s, &w).action, 0);
    }
}