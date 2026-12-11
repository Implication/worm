# AGENTS.md — Spin WASI Backend (`src/`)

`src/` is the root Rust crate (`worm-lab-spin`), compiled to `wasm32-wasip2` and executed by Spin (`spin.toml`).

## File map

- `src/lib.rs` — Spin HTTP router (`#[http_service]`), compile-time static asset embeds (`ui/index.html`, `ui/dist/bundle.js`, `ui/legacy.html`, `ui/rust.html`, `ui/renderer/*`), `/api/*` and `/llm-status` handlers, `HEADS` contract, and in-memory world cache (`WORLDS`).
- `src/brains.rs` — Pure-Rust inference for both MLPs:
  - Autopilot (`step`): 12-dim v2 sensor vector → 16 ReLU → 3 actions (bit-identical to `ui/src/pilot.js`).
  - Director (`featurize_env` + `director_logits`): 128-dim L2-normalized FNV-1a word bag → 32 ReLU → 68 logits sliced into 9 heads (`ENV_SLICES`).
- `src/world_sim.rs` — Pure `std` headless world simulation advanced lazily on HTTP traffic and checkpointed as JSON to the Spin default KV store (`CHECKPOINT_VERSION`). Includes host-side unit tests for terrain parity, determinism, catch-up clamping, and stuck-guard behavior.
- `src/weights.rs` — **Generated** autopilot MLP weights (`train/build_autopilot_brain.py`). Do not hand-edit.
- `src/weights_director.rs` — **Generated** director MLP weights (`train/build_worm_brains.py`). Do not hand-edit.
- `src/autopilot_selftest.rs` — **Generated** 12-dim invariant probes for `GET /api/selftest` (`train/build_autopilot_brain.py`). Do not hand-edit.

## HTTP surface & Spin capabilities

- Static UI routes: `GET /`, `GET /bundle.js`, `GET /legacy`, `GET /rust`, `GET /renderer/worm_renderer.{js,wasm}`, `GET /healthz`.
- API routes: `POST /api/step`, `POST /api/director`, `GET /api/meta`, `GET /api/selftest`, `GET /api/world/:theme`, `GET /api/world/:theme/stream`, `GET /llm-status` (server-side proxy for local inference Prometheus metrics).
- Outbound hosts and KV stores are declared in [`../spin.toml`](../spin.toml) (`allowed_outbound_hosts`, `key_value_stores = ["default"]`). Any new outbound upstream must be allowlisted in `spin.toml`.

## Key invariants

- `ui/dist/bundle.js` must exist before `cargo check` / `cargo build` because `src/lib.rs` uses `include_str!("../ui/dist/bundle.js")`. Run `npm --prefix ui run build` (or `check`) first.
- `world_sim::hash_cell` / `cell_at` must stay bit-identical to `ui/src/sandbox.js` (`ui/test/hash-parity.json`).
- Bump `CHECKPOINT_VERSION` in `src/world_sim.rs` if making an incompatible change to persisted world JSON so old KV checkpoints reset cleanly instead of failing to parse.
- Changes to `HEADS` / `ENV_SLICES` require coordinated updates in `train/build_worm_brains.py` and `renderer/src/game.rs`.

## Commands

```bash
npm --prefix ui run build                        # required before compiling if ui/dist/bundle.js is missing
cargo test                                       # host-side unit tests (world_sim, parity, brains)
cargo check --target wasm32-wasip2               # verify WASI component compiles
cargo build --target wasm32-wasip2 --release     # release artifact referenced by spin.toml & Dockerfile
```
