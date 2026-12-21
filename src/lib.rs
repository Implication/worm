//! Worm Lab brains as a Spin HTTP component.
//!
//! worm#347: the platform-neutral API core (wire contract, pure helpers,
//! embedded UI) lives in [`api`]; the Spin transport (WASI HTTP routes, KV
//! persistence, LLM journal upstream) lives in the wasm-only [`spin_app`].
//! The native desktop binary (`src/bin/worm_desktop.rs`, feature `desktop`)
//! links the same core over a loopback HTTP server — one brain implementation,
//! two transports, parity by construction.

pub mod api;
pub mod autopilot_selftest;
pub mod brains;
/// Bounded landmark clock (worm#172): pure state + reducer for the epic H
pub mod landmark;
mod weights;
mod weights_director;
pub mod world_journal;
pub mod world_sim;

#[cfg(target_arch = "wasm32")]
mod spin_app;
