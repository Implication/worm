# worm

WASI Worm Lab: a dual-MLP micro-game (autopilot + environment director) compiled to
`wasm32-wasip2` and served by [Spin](https://spinframework.dev) on Kubernetes via
the `containerd-shim-spin` runtime class.

## Layout

- `src/lib.rs` — Spin HTTP component: game state, both MLPs, embedded weights, inference endpoints
- `src/evolve.rs` — neuroevolution arena glue: population state, live-weight swap, `/api/evolve/*` handlers
- `src/brains.rs` — autopilot/director MLP inference (`AutoWeights`); the evolved champion swaps in here
- `evolve-core/` — dependency-free (pure std) genetic algorithm crate: RNG, deterministic arena sim, GA, generation state machine + unit tests
- `ui/index.html` — browser UI: canvas game, world controls, plain-language cue overlay, neuroevolution panel (leaderboard + learning curve + ghost replay)
- `spin.toml` — Spin manifest (component source + build command)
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

- `GET /` — game UI
- `GET /healthz` — liveness
- `POST /api/step` — autopilot action from 8-dim sensor vector (serves the live evolved weights once evolution has run)
- `POST /api/director` — world classification from free text
- `GET /api/meta`, `GET /api/selftest` — model metadata + accuracy probe
- `GET /api/evolve/status` — generation, best fitness, chart history, leaderboard (**each poll evaluates + breeds one generation**)
- `POST /api/evolve/advance` — run exactly one generation now
- `POST /api/evolve/reset` — optional `{"seed": N}`; fresh 50-brain population (no body → new epoch seed from a counter)
- `GET /api/evolve/ghost` — replay path (head positions per tick) of the best brain of the latest generation
- `GET /api/evolve/live` — the weights currently served by `/api/step`
- `GET /api/evolve/best` — all-time best brain as a JSON download (404 until a generation completes)

## Neuroevolution arena

A population of **50 tiny autopilot brains** (8→12→3 MLP, same architecture and sensor
layout as the embedded pilot) evolves against a **fixed canonical arena**: WRAP walls,
CLEAR obstacles, 6 apples, turbo sensor, episodes capped at 300 ticks.

- **Fitness** = `25 * apples_eaten + survival_ticks` — the apple bonus keeps selection
  pressure on foraging instead of passive food-avoidance (pure survival would let a
  brain that never moves score 300).
- **GA**: elitism (4 carried unchanged), tournament selection (k=3), uniform crossover,
  gaussian mutation (p=0.08, σ=0.20). Deterministic per epoch seed: same seed → same
  lineage, generation after generation.
- **Live swap**: each completed generation's champion becomes the autopilot weights
  served by `/api/step`; the embedded trained weights remain the generation-0 default,
  so the inference path is unchanged.
- **Loop pacing**: wasm has no background scheduler, so the loop is request-driven —
  every `GET /api/evolve/status` (or `POST /api/evolve/advance`) evaluates and breeds
  one generation (~8 ms). The UI polls every 0.6 s while the tab is open; a curl loop
  can also drive it unattended.
- **State lifecycle**: evolution state is in-memory per component instance, like the
  prompt board and stats counters. The production `containerd-shim-spin` pod holds one
  long-lived instance, so progress persists for the pod's lifetime. Note: the `spin up`
  dev trigger drops idle instances after ~1 s, so poll faster than that (the UI does)
  or evolution restarts from epoch seed on the next poll.

Visible learning is covered by `evolve-core` tests (e.g. gen-20 champion ≈ 4× gen-1
champion on the test seed) and observable live: the UI chart plots best + population
average fitness per generation, with the reset button starting a fresh epoch.

## Tests

```
cargo test -p evolve-core                                # GA + arena unit tests (native, no wasm needed)
cargo build --target wasm32-wasip2 --release             # component build
cargo test -p worm-lab-spin --target wasm32-wasip2       # NOT runnable natively (wasi:http host imports)
```

The root crate links `wasi:http` host imports and only type-checks natively (`cargo check`);
its runtime behavior is verified through `spin up` + the evolve-core suite.
