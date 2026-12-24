// Deterministic seeded PRNG — splitmix64, a faithful JS port of the Rust

const MASK64 = (1n << 64n) - 1n;
const GOLDEN = 0x9e3779b97f4a7c15n; // 2^64 / phi, the splitmix64 increment
const TWO_POW_24 = 16777216;        // 1 << 24 — normalizer for next()

/**
 * @typedef {object} Rng
 * @property {() => number} next        Uniform float in [0, 1).
 * @property {(lo: number, hi: number) => number} range  Uniform float in [lo, hi).
 * @property {(lo: number, hi: number) => number} nextInt Uniform integer in [lo, hi] inclusive.
 * @property {(n: number) => number} pick   Uniform integer in [0, n) (n > 0).
 * @property {() => bigint} state  Current internal u64 state (for snapshots).
 * @property {(s: bigint) => void} restore  Reset to a snapshot state.
 * @property {bigint} seed  The seed this generator was created from.
 */

/**
 * Roll a fresh world-identity seed (worm#365): positive 31-bit integer, wide
 * enough that two loads never land in the same world by accident. Crypto-
 * backed when available; Math.random fallback for restricted contexts. This
 * is the ONLY non-deterministic seed source — pinned harnesses keep passing
 * explicit seeds, so determinism tests never ride this stream.
 * @returns {number} integer in [1, 2^31 - 1]
 */
export function randomSeed() {
  let u32;
  if (typeof crypto !== "undefined" && crypto && typeof crypto.getRandomValues === "function") {
    u32 = crypto.getRandomValues(new Uint32Array(1))[0];
  } else {
    u32 = (Math.random() * 0x100000000) >>> 0;
  }
  const s = u32 >>> 1; // [0, 2^31)
  return s === 0 ? 1 : s; // never 0 — a visible 0 reads as "unset"
}

/**
 * Create a splitmix64 generator seeded deterministically.
 * Mirrors Rust `Rng::seeded`: the seed is forced odd (`seed | 1`) so a seed
 * of 0 still produces a full-period stream.
 * @param {number|bigint} seed
 * @returns {Rng}
 */
export function createRng(seed) {
  let state = BigInt(seed) & MASK64;
  state = state | 1n; // match Rust: Rng(seed | 1)

  function nextU64() {
    state = (state + GOLDEN) & MASK64;
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
    return (z ^ (z >> 31n)) & MASK64;
  }

  const rng = {
    seed: BigInt(seed) & MASK64,
    /** Uniform float in [0, 1): top 24 bits of a u64, matching Rust next_f32. */
    next() {
      return Number(nextU64() >> 40n) / TWO_POW_24;
    },
    /** Uniform float in [lo, hi). */
    range(lo, hi) {
      return lo + rng.next() * (hi - lo);
    },
    /** Uniform integer in [lo, hi] inclusive; hi <= lo returns lo (as Rust). */
    nextInt(lo, hi) {
      if (hi <= lo) return lo;
      return lo + Number(nextU64() % BigInt(hi - lo + 1));
    },
    /** Uniform integer in [0, n). Convenience for array indexing. */
    pick(n) {
      return n > 0 ? rng.nextInt(0, n - 1) : 0;
    },
    /** Snapshot the internal state (BigInt u64) for deterministic rewind. */
    state() {
      return state;
    },
    /** Restore a snapshot state (see state()). */
    restore(s) {
      state = BigInt(s) & MASK64;
    },
  };
  return rng;
}