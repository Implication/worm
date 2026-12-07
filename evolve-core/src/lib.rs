//! evolve-core: the deterministic neuroevolution core for the worm lab.
//!
//! Pure-std workspace crate (no Spin, no external deps) so it links and tests
//! natively; the Spin component (`worm-lab-spin`) wires it to HTTP and swaps
//! evolved brains into the live autopilot weights.
//!
//! - [`rng`] — SplitMix64 PRNG (reproducible runs)
//! - [`sim`] — deterministic port of the browser arena (sensors, ticks, fitness)
//! - [`ga`] — 50-brain population: elitism + tournament + crossover + mutation
//! - [`arena`] — generation state machine, history, champion / ghost data

pub mod arena;
pub mod ga;
pub mod rng;
pub mod sim;

pub use arena::{Champion, EvolveState, GenRecord};
pub use ga::{Brain, Individual};
pub use sim::Outcome;