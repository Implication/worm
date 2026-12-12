# worm

**Picking up work?** Read [HANDOFF.md](HANDOFF.md) for the current goal, next steps and decisions to preserve.

WASI Worm Lab: a dual-MLP micro-game (autopilot + environment director) compiled to
`wasm32-wasip2` and served by [Spin](https://spinframework.dev) on Kubernetes via
the `containerd-shim-spin` runtime class.

## Layout

- `src/lib.rs` — Spin HTTP component: game state, both MLPs, embedded weights, inference endpoints, static assets (UI pages + renderer bundle)
- `ui/index.html` — browser UI: theme-driven 3D voxel diorama renderer (three.js instanced cubes,
  lighting + particles; `?renderer=2d` keeps the legacy canvas game), theme registry,
  world controls, plain-language cue overlay
- `ui/src/` — the client's ES-module sources. `ui/package.json` (esbuild + tsc) bundles them
  into `ui/dist/bundle.js` (gitignored), which `src/lib.rs` embeds at compile time. Run
  `npm --prefix ui run check` (typecheck + bundle) before `cargo build` so the embedded
  bundle is current; three.js/tone.js stay runtime CDN dynamic-imports with fallbacks.
- `ui/rust.html` — host page for the Rust/wgpu voxel renderer (WIP port), served at `/rust`
- `ui/legacy.html` — the original JS client, served at `/legacy` for comparison
- `ui/renderer/` — committed wasm-bindgen bundle (`worm_renderer.js` + `worm_renderer_bg.wasm`)
- `renderer/` — the Rust browser client: a standalone cargo workspace (see [How the Rust renderer works](#how-the-rust-renderer-works))
- `spin.toml` — Spin manifest (component source + build command)
- `.cargo/config.toml` — defaults the build target to `wasm32-wasip2` (this crate is a
  Spin/WASI component; native x86_64 linking of the spin-sdk exports is unsupported).
  Native host tests: `cargo t` (root crate) and `cargo rt` (renderer workspace) — plain
  `cargo test` targets wasm and cannot execute there, and the default target also
  applies inside `renderer/` (cargo config discovery is cwd-based).
- `Dockerfile` — scratch image carrying `spin.toml` + the compiled wasm
- `deploy/` — kustomize manifests consumed by Argo CD (app `local-platform-worm-lab`
  in [local-platform-control](https://github.com/Implication/local-platform-control))
- `.github/workflows/build.yaml` — builds wasm, pushes `ghcr.io/implication/worm-lab-spin:latest`,
  pins the resulting digest into `deploy/deployment.yaml`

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
- `GET /legacy` — the original JS client
- `GET /rust` — the Rust/wgpu voxel renderer (WIP port)
- `GET /renderer/worm_renderer.js`, `GET /renderer/worm_renderer_bg.wasm` — the Rust client bundle
- `GET /healthz` — liveness
- `POST /api/step` — autopilot action from 12-dim sensor vector
- `POST /api/director` — world classification from free text
- `GET /api/meta`, `GET /api/selftest` — model metadata + accuracy probe
- `GET /api/world/:theme` — headless world snapshot (lazy-tick sim, KV-persisted); `?seed=N`
- `GET /api/world/:theme/stream` — spectator feed (bounded long-poll, `?since=<tick>&wait_ms=`)

## How the Rust renderer works

The Rust browser client (`ui/rust.html`, served at `/rust`) is a **pure Rust program compiled to
WebAssembly** — no JavaScript game code, no three.js. It draws the diorama
with [wgpu](https://wgpu.rs), Rust's WebGPU wrapper: on browsers where a
WebGPU adapter actually answers it uses WebGPU, and everywhere else it falls
back to **WebGL2** automatically. The old JS/three.js client still ships at
`/legacy` so you can compare.

### Why wgpu?

Of the three options in the issue: **macroquad** is simpler but hides the
renderer behind an immediate-mode API (less control over lighting) and drags
in its own asset pipeline; **Bevy** is a full ECS engine — multi-MB wasm and
slow cold start for a 22×16 grid game. **wgpu** gives full control (instanced
mesh + custom WGSL shaders) while keeping the binary small enough for the
<2 MB budget, and it speaks both WebGPU and WebGL2 from one codebase.

### The pieces

| file | what it does |
| --- | --- |
| `renderer/src/game.rs` | the grid simulation: worm movement, growth, food, obstacles, wrap/solid walls — ported 1:1 from the legacy JS client |
| `renderer/src/cues.rs` | phrase-table world-cue matcher (no regex crate — keeps the bundle small) |
| `renderer/src/palette.rs` | theme palettes (cyber/matrix/garden/volcano), all colors in linear light |
| `renderer/src/math.rs` | tiny mat4/vec3 helpers (perspective, look-at) |
| `renderer/src/json.rs` | minimal JSON parser/encoder — replaces serde to save bundle size |
| `renderer/src/net.rs` | `fetch` wrappers for `/api/step` and `/api/director` |
| `renderer/src/render.rs` | the wgpu renderer: instanced cube mesh, WGSL shaders, lighting/fog/shadow passes |
| `renderer/src/ui.rs` | DOM wiring: buttons, pills, world editor, dpad |
| `renderer/src/app.rs` | glue: rAF loop, input handling, AI tick scheduling |
| `renderer/src/audio.rs` | WebAudio blips (oscillator tones) |

The brains stay **server-side**: the renderer never embeds the MLP wasm.
Every AI tick posts the 8 sensor floats to `POST /api/step` and paints
whatever action + probabilities come back; the world editor posts prompts to
`POST /api/director`.

### How one frame is drawn

Every visible cube (floor, walls, rocks, food, worm segments, eyes,
particles) is an *instance* of a single unit-cube mesh. Each frame the CPU
writes per-instance transforms/colors into two vertex buffers (cubes and
contact shadows) plus a 40-float uniform block (view-projection, camera,
light, fog), then issues **one instanced draw call** for the cubes and a
second blended pass for soft shadow blobs. The WGSL shader does directional +
hemisphere lighting, emissive mixing and distance fog in linear light; the
sRGB surface format encodes on present. Because everything is instanced,
adding rocks or food costs no extra draw calls — just more instances in the
buffer.

### WebGPU with a WebGL2 safety net

`navigator.gpu` existing does *not* mean WebGPU works: headless browsers and
GPU-blocklisted machines define the API but `requestAdapter()` resolves to
null — and wgpu then skips *all* other backends. So `render.rs` probes
`navigator.gpu.requestAdapter()` first and only asks wgpu for
`BROWSER_WEBGPU` when an adapter actually answers; otherwise the instance is
GL-only and wgpu registers its WebGL2 backend (which strictly requires a
compatible surface at adapter-request time — the renderer always passes
`compatible_surface`). The engine pill in the header shows which backend went
live (`rust · wgpu · WebGPU` or `… · WebGL2`).

wgpu needs two Cargo features for the fallback: `webgl` (compiles the wasm GL
backend) and `gles` (registers it inside wgpu-core). Both are enabled in
`renderer/Cargo.toml` — dropping either silently loses WebGL2 support.

### Rebuilding the bundle

The committed `ui/renderer/worm_renderer.{js,wasm}` are generated artifacts
(like the embedded weights in `src/brains.rs`) — CI and the Dockerfile need
no wasm-for-browser toolchain. To regenerate after changing `renderer/`:

```sh
cd renderer
rustup target add wasm32-unknown-unknown
cargo build --release --target wasm32-unknown-unknown
wasm-bindgen --target web \
  target/wasm32-unknown-unknown/release/worm_renderer.wasm --out-dir dist
# wasm-opt (binaryen) is required to fit the <2 MB budget (~3.0 MB -> ~1.9 MB):
wasm-opt -Oz dist/worm_renderer_bg.wasm -o dist/trimmed.wasm \
  && mv dist/trimmed.wasm dist/worm_renderer_bg.wasm
cp dist/worm_renderer.js dist/worm_renderer_bg.wasm ../ui/renderer/
cd .. && cargo build --release --target wasm32-wasip2   # embeds the new assets
```

`wasm-opt` ships with [binaryen](https://github.com/WebAssembly/binaryen/releases)
(the `binaryen-version_134.a-x86_64-linux.tar.gz` asset at time of writing).

### Testing

- `cargo rt` — 50 host-side unit tests for the renderer workspace (alias for
  `cargo test --manifest-path renderer/Cargo.toml --target x86_64-unknown-linux-gnu`;
  `cd renderer && cargo test` inherits the wasm default target and cannot run).
  Browser-only modules are `cfg`-gated to
  `wasm32` so the pure logic stays testable on the host.
- Headless smoke test: load `/` in Chromium (SwiftShader → WebGL2 path) and
  assert the engine pill leaves "booting", no fatal banner appears,
  `/api/step` traffic flows, keyboard/dpad controls don't error, and the
  arena pixels vary (i.e. something is actually drawn).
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
