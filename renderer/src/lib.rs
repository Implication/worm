//! Worm Lab browser client — a voxel renderer in pure Rust compiled to
//! WebAssembly (issue #3).
//!
//! The whole game runs in the tab: [`game`] simulates the grid worm,
//! [`render`] draws it with wgpu (WebGPU, with an automatic WebGL2
//! fallback), and [`app`] wires DOM input, the rAF loop, and the server
//! APIs. The neural brains stay **server-side**: every AI tick POSTs the
//! 8 sensor floats to `/api/step` and the world editor POSTs prompts to
//! `/api/director` — no brain wasm ships to the browser anymore.
//!
//! The browser-only modules (wgpu surface, DOM, fetch, audio) are gated to
//! `wasm32` so the pure-logic modules (`game`, `cues`, `math`, `palette`)
//! stay testable with a plain host `cargo test`.
//!
//! Entry point: `#[wasm_bindgen(start)]` boots [`app::start`], which
//! initializes the GPU and starts the frame loop. The page
//! (`ui/index.html`) loads the wasm-bindgen glue as a module script.

mod catalog;
mod cues;
#[allow(dead_code)] // consumed by render.rs (wasm32-only); host builds compile it for its tests
mod fx;
mod game;
#[allow(dead_code)] // consumed by net.rs (wasm32-only); host builds compile it for its tests
mod json;
mod math;
mod palette;

#[cfg(target_arch = "wasm32")]
mod app;
#[cfg(target_arch = "wasm32")]
mod audio;
#[cfg(target_arch = "wasm32")]
mod net;
#[cfg(target_arch = "wasm32")]
mod render;
#[cfg(target_arch = "wasm32")]
mod ui;

#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

/// Boot the renderer when the wasm module instantiates.
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen(start)]
pub fn main() {
    // Boot asynchronously: `Gpu::init` has to await adapter/device
    // requests. Failures land in the on-page fatal banner (and the console)
    // instead of dying silently.
    wasm_bindgen_futures::spawn_local(async {
        if let Err(e) = app::start().await {
            web_sys::console::error_1(&format!("worm renderer failed to start: {e}").into());
        }
    });
}