//! Port of the WASI Worm Lab brains: FNV word-hash featurizer + two MLPs.
use crate::{weights, weights_director};

pub const ENV_DIM: usize = 128;

/// FNV-1a word bag into 128 dims, L2-normalized (mirrors featurize_env in the build script).
pub fn featurize_env(text: &str) -> [f32; ENV_DIM] {
    let mut x = [0.0f32; ENV_DIM];
    let mut h: u32 = 2166136261;
    let mut in_word = false;
    for &b in text.as_bytes() {
        let b = if (65..=90).contains(&b) { b + 32 } else { b };
        if (97..=122).contains(&b) || (48..=57).contains(&b) {
            if !in_word { h = 2166136261; in_word = true; }
            h = (h ^ b as u32).wrapping_mul(16777619);
        } else if in_word {
            x[(h & 127) as usize] += 1.0;
            in_word = false;
        }
    }
    if in_word { x[(h & 127) as usize] += 1.0; }
    let norm = (x.iter().map(|v| v * v).sum::<f32>() + 1e-6).sqrt();
    for v in x.iter_mut() { *v /= norm; }
    x
}

fn relu(v: f32) -> f32 { if v > 0.0 { v } else { 0.0 } }

/// Autopilot sensor/hidden widths (worm#64 v2 contract). The client half is
/// ui/src/pilot.js::runPilotStep over ui/src/autopilot-weights.js — same
/// tensors, same f32 accumulation order, bit-identical actions.
pub const AUTO_INPUT: usize = 12;
pub const AUTO_HIDDEN: usize = 16;

/// Autopilot: 12 sensors -> 16 ReLU -> 3 actions. Returns (argmax, softmax probs).
pub fn step(sensors: &[f32; 12]) -> (usize, [f32; 3]) {
    let mut h = [0.0f32; AUTO_HIDDEN];
    for j in 0..AUTO_HIDDEN {
        let mut z = weights::AUTO_B1[j];
        for i in 0..AUTO_INPUT { z += weights::AUTO_W1[j * AUTO_INPUT + i] * sensors[i]; }
        h[j] = relu(z);
    }
    let mut logits = [0.0f32; 3];
    for k in 0..3 {
        let mut z = weights::AUTO_B2[k];
        for j in 0..AUTO_HIDDEN { z += weights::AUTO_W2[k * AUTO_HIDDEN + j] * h[j]; }
        logits[k] = z;
    }
    (argmax(&logits), softmax(&logits))
}

/// Logit slice per director head — the /api/director wire contract. These must
/// stay in lockstep with `HEADS` in lib.rs and the renderer's `world_axis!`
/// enums (train/baselines.md documents the derivation).
pub const ENV_SLICES: [(usize, usize); 9] = [
    (0, 3), (3, 19), (19, 21), (21, 23), (23, 26), (26, 42), (42, 50), (50, 61), (61, 68),
];

/// Director: 128 featurized -> 32 ReLU -> 68 logits.
pub fn director_logits(text: &str) -> [f32; 68] {
    let x = featurize_env(text);
    let mut h = [0.0f32; 32];
    for j in 0..32 {
        let mut z = weights_director::ENV_B1[j];
        for i in 0..ENV_DIM { z += weights_director::ENV_W1[j * ENV_DIM + i] * x[i]; }
        h[j] = relu(z);
    }
    let mut logits = [0.0f32; 68];
    for k in 0..68 {
        let mut z = weights_director::ENV_B2[k];
        for j in 0..32 { z += weights_director::ENV_W2[k * 32 + j] * h[j]; }
        logits[k] = z;
    }
    logits
}

/// Argmax per head slice — one index per world axis, in HEADS order.
pub fn director(text: &str) -> [usize; 9] {
    let logits = director_logits(text);
    let mut out = [0usize; 9];
    for (i, (a, b)) in ENV_SLICES.iter().enumerate() { out[i] = argmax(&logits[*a..*b]); }
    out
}

fn argmax(v: &[f32]) -> usize {
    let mut best = 0;
    for (i, x) in v.iter().enumerate() { if *x > v[best] { best = i; } }
    best
}

fn softmax(v: &[f32]) -> [f32; 3] {
    let m = v.iter().cloned().fold(f32::NEG_INFINITY, f32::max);
    let exps: Vec<f32> = v.iter().map(|x| (x - m).exp()).collect();
    let s: f32 = exps.iter().sum();
    [exps[0] / s, exps[1] / s, exps[2] / s]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn autopilot_tensors_match_the_v2_contract() {
        // 12 -> 16 ReLU -> 3 (worm#64). The client half is mirrored by
        // ui/test/autopilot.test.mjs (value + selftest parity against
        // ui/src/autopilot-weights.js); together the two suites pin the
        // "one training run, one brain on server and client" criterion.
        assert_eq!(AUTO_INPUT, 12);
        assert_eq!(AUTO_HIDDEN, 16);
        assert_eq!(weights::AUTO_W1.len(), AUTO_HIDDEN * AUTO_INPUT);
        assert_eq!(weights::AUTO_B1.len(), AUTO_HIDDEN);
        assert_eq!(weights::AUTO_W2.len(), 3 * AUTO_HIDDEN);
        assert_eq!(weights::AUTO_B2.len(), 3);
    }

    #[test]
    fn step_returns_a_valid_action_and_normalized_probs() {
        let (action, probs) = step(&[0.0f32; 12]);
        assert!(action < 3, "action must index the 3-way head, got {action}");
        let sum: f32 = probs.iter().sum();
        assert!((sum - 1.0).abs() < 1e-5, "softmax must sum to 1, got {sum}");
        for p in probs {
            assert!(p >= 0.0 && p <= 1.0, "prob out of range: {p}");
        }
    }

    #[test]
    fn step_is_deterministic() {
        // Pure forward pass — no hidden state between calls.
        let sensors = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
        assert_eq!(step(&sensors), step(&sensors));
    }

    #[test]
    fn autopilot_selftest_battery_holds() {
        // The generated battery (src/autopilot_selftest.rs, emitted by the
        // trainer from its invariant probes) is what GET /api/selftest runs;
        // brains::step must reproduce every expected action exactly.
        for (name, x, want) in crate::autopilot_selftest::AUTO_SELFTEST_NATIVE {
            let (got, _) = step(&x);
            assert_eq!(got, want, "selftest probe {name}");
        }
    }
}
