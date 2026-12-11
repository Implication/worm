# AGENTS.md — Rust/wgpu Browser Renderer (`renderer/`)

`renderer/` is a **standalone Cargo workspace** (`worm-renderer`) that compiles to `wasm32-unknown-unknown` and renders the voxel diorama in the browser using `wgpu` (WebGPU with automatic WebGL2 fallback). It is served at `/rust` via `ui/rust.html`.

## Stable module map

- `renderer/src/lib.rs` — `wasm-bindgen` entrypoint and module wiring.
- `renderer/src/game.rs` — Pure-Rust grid simulation and `world_axis!` enums (must stay in lockstep with `src/lib.rs` `HEADS`).
- `renderer/src/cues.rs` — Zero-regex phrase-table world-cue matcher (oracle reference for `train/build_worm_brains.py`).
- `renderer/src/render.rs` — `wgpu` instanced cube renderer, WGSL shaders, WebGPU probe + WebGL2 fallback.
- `renderer/src/app.rs` & `renderer/src/ui.rs` — `requestAnimationFrame` loop, input handling, DOM wiring.
- `renderer/src/net.rs` & `renderer/src/json.rs` — `fetch` wrappers for `/api/step` and `/api/director` plus minimal hand-rolled JSON (avoids `serde` size overhead).
- `renderer/src/palette.rs`, `catalog.rs`, `fx.rs`, `math.rs`, `audio.rs` — Linear-light theme palettes, world catalog, FX passes, mat4/vec3 helpers, and WebAudio tones.

## Key invariants

- **Size budget (<2 MB wasm):** `Cargo.toml` uses `opt-level = "z"`, `lto = true`, `codegen-units = 1`, `panic = "abort"`, and drops non-browser `wgpu` backends. Run `wasm-opt -Oz` before copying artifacts into `ui/renderer/`.
- **WebGL2 fallback:** `wgpu` requires **both** `"webgl"` and `"gles"` features in `renderer/Cargo.toml` — removing either silently breaks WebGL2 fallback on headless/non-WebGPU browsers.
- **Host-side testability:** Keep browser-only modules `cfg(target_arch = "wasm32")`-gated so pure logic (`game`, `cues`, `json`, `math`) runs under `cargo test` on the host.
- **Committed artifacts:** CI does not build `renderer/`. After changing code here, rebuild and commit the updated `ui/renderer/worm_renderer.{js,wasm}` so `src/lib.rs` embeds the new bundle.

## Build and test

```bash
cd renderer
cargo test

# Rebuild committed browser artifacts (requires wasm32-unknown-unknown, wasm-bindgen, wasm-opt)
cargo build --release --target wasm32-unknown-unknown
wasm-bindgen --target web target/wasm32-unknown-unknown/release/worm_renderer.wasm --out-dir dist
wasm-opt -Oz dist/worm_renderer_bg.wasm -o dist/trimmed.wasm && mv dist/trimmed.wasm dist/worm_renderer_bg.wasm
cp dist/worm_renderer.js dist/worm_renderer_bg.wasm ../ui/renderer/
```
