//! Deterministic PRNG (SplitMix64) — reproducible evolution runs, no external deps.

#[derive(Clone)]
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Self(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ 0xA5A5_5A5A_5A5A_5A5A)
    }

    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Uniform float in [0, 1).
    pub fn next_f32(&mut self) -> f32 {
        (self.next_u64() >> 40) as f32 / (1u32 << 24) as f32
    }

    pub fn next_usize(&mut self, n: usize) -> usize {
        if n == 0 {
            0
        } else {
            (self.next_u64() % n as u64) as usize
        }
    }

    /// Approximate N(0, sigma^2) via standardized Irwin-Hall(4) (sum of four
    /// uniforms). Good enough for mutation noise and keeps the crate dep-free.
    pub fn gauss(&mut self, sigma: f32) -> f32 {
        let s = self.next_f32() + self.next_f32() + self.next_f32() + self.next_f32();
        // Irwin-Hall(4): mean 2, variance 4/12 -> std 1/sqrt(3); multiply by sqrt(3).
        (s - 2.0) * 1.732_0508 * sigma
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deterministic_per_seed() {
        let mut a = Rng::new(42);
        let mut b = Rng::new(42);
        let mut c = Rng::new(43);
        for _ in 0..100 {
            assert_eq!(a.next_u64(), b.next_u64());
        }
        assert_ne!(a.next_u64(), c.next_u64());
    }

    #[test]
    fn floats_in_unit_range() {
        let mut r = Rng::new(7);
        for _ in 0..1000 {
            let v = r.next_f32();
            assert!((0.0..1.0).contains(&v), "out of range: {v}");
        }
    }

    #[test]
    fn gauss_is_centered_and_bounded() {
        let mut r = Rng::new(9);
        let mut sum = 0.0f64;
        let n = 20_000;
        for _ in 0..n {
            let g = r.gauss(1.0) as f64;
            assert!(g.abs() < 8.0, "gauss outlier: {g}"); // IH(4) support is [-2,2]*sqrt(3)
            sum += g;
        }
        let mean = sum / n as f64;
        assert!(mean.abs() < 0.05, "gauss mean off-center: {mean}");
    }
}