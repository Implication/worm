# worm

WASI Worm Lab: a dual-MLP micro-game (autopilot + environment director) compiled to
`wasm32-wasip2` and served by [Spin](https://spinframework.dev) on Kubernetes via
the `containerd-shim-spin` runtime class.

## Layout

- `src/lib.rs` — thin crate shell: re-exports the platform-neutral core and (on
  `wasm32`) mounts the Spin HTTP transport. `src/api.rs` holds the shared
  core (route contract, curated prompts, director parsing, world helpers);
  `src/spin_app.rs` is the Spin-only transport (`#[http_service]`, KV
  persistence, journal LLM upstream); `src/bin/worm_desktop.rs` is the
  native desktop binary (see [Native desktop app](#native-desktop-app)).
- `ui/index.html` — browser UI: theme-driven 3D voxel diorama renderer (three.js instanced cubes,
  lighting + particles; `?renderer=2d` keeps the legacy canvas game), theme registry,
  world controls, plain-language cue overlay
- `ui/src/` — the client's ES-module sources. `ui/package.json` (esbuild + tsc) bundles them
  into `ui/dist/bundle.js` (gitignored), which `src/lib.rs` embeds at compile time. Run
  `npm --prefix ui run check` (typecheck + bundle) before `cargo build` so the embedded
  bundle is current; three.js/tone.js stay runtime CDN dynamic-imports with fallbacks.
- `spin.toml` — Spin manifest (component source + build command)
- `.cargo/config.toml` — defaults the build target to `wasm32-wasip2` (this crate is a
  Spin/WASI component; native x86_64 linking of the spin-sdk exports is unsupported).
  Native host tests: `cargo t` (root crate) — plain `cargo test` targets wasm and cannot execute there.
- `Dockerfile` — scratch image carrying `spin.toml` + the compiled wasm
- `deploy/` — kustomize manifests consumed by Argo CD (app `local-platform-worm-lab`
  in [local-platform-control](https://github.com/Implication/local-platform-control))
- `.github/workflows/build.yaml` — builds wasm, pushes `ghcr.io/implication/worm-lab-spin:latest`,
  pins the resulting digest into `deploy/deployment.yaml`
- `.github/workflows/release-desktop.yaml` — cross-builds the native desktop
  binaries (Linux/macOS/Windows) and publishes them as GitHub Release assets on
  `v*` tags
- `ui/src/native-download.js` — OS detection + latest-release asset URLs behind
  the in-game "Download App" button

## GitOps flow

```
push to main -> GitHub Actions builds image -> pins digest in deploy/
             -> Argo CD (control repo) syncs deploy/ -> spin pod rolls
```

The namespace (`app-local-platform-worm-lab`), runtime class and tailscale ingress
operator live in the control repo; this repo owns only the application and its
workload manifests.

## Endpoints

- `GET /` — game UI (theme-driven voxel client)
- `GET /healthz` — liveness
- `POST /api/step` — autopilot action from 12-dim sensor vector
- `POST /api/director` — world classification from free text
- `GET /api/meta`, `GET /api/selftest` — model metadata + accuracy probe
- `GET /api/world/:theme` — headless world snapshot (lazy-tick sim, KV-persisted); `?seed=N`
- `GET /api/world/:theme/stream` — spectator feed (bounded long-poll, `?since=<tick>&wait_ms=`)

## Testing

- `npm --prefix ui run check` — `tsc --noEmit`, esbuild bundle, and Node unit tests.
- `cargo t` (root crate) — headless world sim: terrain parity against the
  JS fixture, byte-identical same-seed worlds, lazy-tick clamp/re-anchor,
  checkpoint restart with wall-clock catch-up, stuck-guard behavior, and the
  8-sensor → MLP contract.

## Headless living worlds

`src/world_sim.rs` runs autonomous worlds **server-side, headless** — no browser, no background
threads. Spin HTTP components are request-driven WASI sandboxes, so worlds advance **lazily on
HTTP traffic**: every request simulates the whole ticks implied by the elapsed clock
(`delta_ticks = clamp(elapsed / 52 ms, 0, 1152)`) — zero idle CPU, indistinguishable from a 24/7
loop under steady traffic.

- `GET /api/world/:theme` — live snapshot: worms, food, districts, monuments, chronicle, totals.
  `?seed=N` picks the world seed (default: FNV-1a of the theme name, so every theme gets its own
  world). Unknown themes and malformed params are 400s.
- `GET /api/world/:theme/stream?since=<tick>&wait_ms=0..3000` — spectator feed: chronicle events
  newer than `since`, with a bounded long-poll (150 ms wake cadence, 3 s server-side cap) that
  returns as soon as something happens.

**Persistence.** After every advance the world is checkpointed (JSON) to the Spin key-value store
(`key_value_stores = ["default"]` in `spin.toml` — file-backed SQLite under `spin up`,
shim-managed in-cluster). A pod roll loses the in-memory registry but not the worlds: the next
request reloads the checkpoint and catches the world up on **wall-clock** downtime. The monotonic
clock restarts with every instance, so downtime between checkpoint saves is measured on
`wasi:clocks/system-clock` and clamped to `MAX_CATCHUP_TICKS` — an old world blinks through long
downtime instead of melting the pod on the first poll. Restarts with ≥5 s of downtime log a
`recovered` chronicle event; shorter gaps (instance churn under steady traffic) re-anchor
silently. KV failures degrade the world to in-memory-only and are reported via `persistence.kv`.

**Terrain parity.** The sim's `hashCell`/`cellAt`/`propAt`/`cellBlocked` are exact ports of
`ui/src/sandbox.js` — browser client and headless sim build byte-identical worlds from the same
seed. Parity is pinned by `ui/test/hash-parity.json` (765 vectors generated from `sandbox.js` via
`ui/test/gen-hash-parity.mjs`) and asserted on both sides: `npm --prefix ui run check` and
`cargo t` (`terrain_matches_js_fixture`). The fixture stores integers only — serde_json's
default float parser is not correctly rounded for every input.

Each world runs the browser pilot's exact 8-sensor contract: `compute_sensors` feeds the same
autopilot MLP (`brains::step`), and the worm#45 stuck-guard is ported 1:1 (wedge detection →
escape heading → chronicle events).

## Native desktop app

`src/bin/worm_desktop.rs` is a native desktop build of the same brains: it embeds the built
`ui/` bundle, serves it over a loopback HTTP server on `127.0.0.1`, and opens the default
browser — no Spin, no dev environment. It links the crate's pure modules (`api`, `brains`,
`world_sim`, …) as an rlib, so simulation parity with the Spin component is 100% by construction
(same weights, same routes, same wire shapes; verified byte-identical UI/bundle and identical
`/api/step` + `/api/director` outputs against a live `spin up`).

```sh
npm --prefix ui run build                              # bundle first (embedded at compile time)
cargo build --release --features desktop               # -> target/release/worm-desktop
./target/release/worm-desktop                          # serves + opens the browser
./target/release/worm-desktop --no-browser --port 8080 # headless/CI
cargo test --features desktop --bin worm-desktop       # route-level contract tests
```

The HTTP layer is hand-rolled on `std::net` (no async runtime, no C-toolchain crates), so every
release target cross-compiles with a plain rustup toolchain. `.github/workflows/release-desktop.yaml`
builds `x86_64-unknown-linux-gnu`, `aarch64-apple-darwin`, `x86_64-apple-darwin`, and
`x86_64-pc-windows-msvc` on `v*` tags and attaches them to the GitHub Release; the in-game
"Download App" button (next to the untouched "Download .wasm" button) picks the visitor's OS
from the latest release, with a manual picker fallback.

Honest differences from the Spin component (single-process desktop toy): worlds live in memory
only (snapshots report `persistence.kv = "memory"`), the NPC World Journal uses the pure template
fallback (the LLM upstream is Dusk-local), and `/llm-status` reports `ok: false` in the same wire
shape.
