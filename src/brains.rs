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

/// Autopilot: 8 sensors -> 12 ReLU -> 3 actions. Returns (argmax, softmax probs).
pub fn step(sensors: &[f32; 8]) -> (usize, [f32; 3]) {
    let mut h = [0.0f32; 12];
    for j in 0..12 {
        let mut z = weights::AUTO_B1[j];
        for i in 0..8 { z += weights::AUTO_W1[j * 8 + i] * sensors[i]; }
        h[j] = relu(z);
    }
    let mut logits = [0.0f32; 3];
    for k in 0..3 {
        let mut z = weights::AUTO_B2[k];
        for j in 0..12 { z += weights::AUTO_W2[k * 12 + j] * h[j]; }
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
