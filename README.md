# worm

WASI Worm Lab: a dual-MLP micro-game (autopilot + environment director) compiled to
`wasm32-wasip2` and served by [Spin](https://spinframework.dev) on Kubernetes via
the `containerd-shim-spin` runtime class.

## Layout

- `src/lib.rs` — Spin HTTP component: game state, both MLPs, embedded weights, inference endpoints
- `src/brains.rs` — autopilot inference: `step()` (v1, 8-dim) and `step_v2()` (v2, 15-dim)
- `src/weights.rs` / `src/weights_v2.rs` — generated weight constants (do not edit by hand)
- `src/cues.rs` — deterministic weather/patrol cue layer (token-based, no regex)
- `ui/index.html` — browser UI: canvas game, world controls, plain-language cue overlay
- `train/build_worm_brains.py` — pure-stdlib trainer: oracle rollouts → 15→12→3 MLP → generated artifacts
- `train/baselines.md` — before/after score table for the v2 retraining (issue #6)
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

## Weather & hazards (sensor contract v2)

Dynamic world modifiers (issue #6) force the autopilot to adapt instead of
memorizing a static board:

- **Rain** — worm movement slowed on puddle tiles; rain particles in the renderer
- **Fog** — sensor range shrinks (`max(3, 8 - round(4 * fog))`); food dims gate to zero
  beyond the sight radius
- **Patrolling obstacles** — block walls that patrol their lane and close in when the
  worm head shares the lane within 5 cells

The v2 sensor vector is 15-dim: dims 0..7 are the legacy v1 contract, dims 8..14 add
`rain_intensity`, `fog_density`, `sight_range_fraction`, `puddle_straight_ahead`,
`puddle_side_ahead`, `block_in_ahead_cells`, `block_within_2`. The contract is
versioned: `/api/meta` publishes `sensor_version: 2` plus the full `sensor_contract`
(dim names + notes), and `/api/step` accepts **either** an 8-dim v1 vector (frozen
weights) or a 15-dim v2 vector.

Weather and the `PATROL` obstacle variant are selected by the deterministic cue layer
(`src/cues.rs`, mirrored by `WORLD_CUES` in the UI) rather than the tiny neural
director, so prompts like "stormy night with patrolling walls" behave predictably.
Negations win ("no fog" → CLEAR); bare "rain" is deliberately not a weather cue
("code rain" stays MATRIX).

Retraining (stdlib only, deterministic for a fixed seed):

```
python3 train/build_worm_brains.py --train    # regenerates weights_v2.rs + UI weights + baselines.md
python3 train/build_worm_brains.py --verify   # re-checks committed artifacts, writes nothing
```

Before/after scores live in `train/baselines.md`.

## Endpoints

- `GET /` — game UI
- `GET /healthz` — liveness
- `POST /api/step` — autopilot action from an 8-dim (v1) or 15-dim (v2) sensor vector
- `POST /api/director` — world classification from free text (5 neural heads + weather/patrol cue overlay)
- `GET /api/meta`, `GET /api/selftest` — model metadata (incl. `sensor_version` + `sensor_contract`) and accuracy probe
