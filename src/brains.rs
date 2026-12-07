//! Port of the WASI Worm Lab brains: FNV word-hash featurizer + two MLPs.
use crate::weights;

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

/// Swappable autopilot weights (worm #4 neuroevolution). The embedded trained
/// weights are the default; the evolution arena swaps evolved brains in place —
/// same 8 -> 12 ReLU -> 3 inference math, different numbers, so the existing
/// inference path is unchanged.
#[derive(Clone, Copy)]
pub struct AutoWeights {
    pub w1: [f32; 96], // 12x8, row-major
    pub b1: [f32; 12],
    pub w2: [f32; 36], // 3x12, row-major
    pub b2: [f32; 3],
}

/// The trained weights shipped in `weights.rs` (build-script seeds 7 / 123).
pub const EMBEDDED_AUTO: AutoWeights = AutoWeights {
    w1: weights::AUTO_W1,
    b1: weights::AUTO_B1,
    w2: weights::AUTO_W2,
    b2: weights::AUTO_B2,
};

impl AutoWeights {
    /// Autopilot: 8 sensors -> 12 ReLU -> 3 actions. Returns (argmax, softmax probs).
    pub fn step(&self, sensors: &[f32; 8]) -> (usize, [f32; 3]) {
        let mut h = [0.0f32; 12];
        for j in 0..12 {
            let mut z = self.b1[j];
            for i in 0..8 { z += self.w1[j * 8 + i] * sensors[i]; }
            h[j] = relu(z);
        }
        let mut logits = [0.0f32; 3];
        for k in 0..3 {
            let mut z = self.b2[k];
            for j in 0..12 { z += self.w2[k * 12 + j] * h[j]; }
            logits[k] = z;
        }
        (argmax(&logits), softmax(&logits))
    }
}

/// Autopilot on the embedded trained weights — the self-test parity anchor.
/// `/api/step` uses the live (evolution-swapped) weights via `evolve::live_step`.
pub fn step(sensors: &[f32; 8]) -> (usize, [f32; 3]) {
    EMBEDDED_AUTO.step(sensors)
}

/// Director: 128 featurized -> 16 ReLU -> 14 logits -> argmax over 5 heads.
pub fn director(text: &str) -> [usize; 5] {
    let x = featurize_env(text);
    let mut h = [0.0f32; 16];
    for j in 0..16 {
        let mut z = weights::ENV_B1[j];
        for i in 0..ENV_DIM { z += weights::ENV_W1[j * ENV_DIM + i] * x[i]; }
        h[j] = relu(z);
    }
    let mut logits = [0.0f32; 14];
    for k in 0..14 {
        let mut z = weights::ENV_B2[k];
        for j in 0..16 { z += weights::ENV_W2[k * 16 + j] * h[j]; }
        logits[k] = z;
    }
    let slices = [(0usize, 3usize), (3, 7), (7, 9), (9, 11), (11, 14)];
    let mut out = [0usize; 5];
    for (i, (a, b)) in slices.iter().enumerate() { out[i] = argmax(&logits[*a..*b]); }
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
