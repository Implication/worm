# worm

WASI Worm Lab: a dual-MLP micro-game (autopilot + environment director) compiled to
`wasm32-wasip2` and served by [Spin](https://spinframework.dev) on Kubernetes via
the `containerd-shim-spin` runtime class.

## Layout

- `src/lib.rs` — Spin HTTP component: game state, both MLPs, embedded weights, inference endpoints
- `src/warp.rs` — reward-shaping warp: the single sensor/logit shaping path every personality flows through
- `src/presets.rs` + `presets/personalities.json` — personality presets as declarative data
- `src/race.rs` — deterministic headless race engine (same board, splitmix64 RNG)
- `ui/index.html` — browser UI: canvas game, world controls, personality chips, race panel
- `spin.toml` — Spin manifest (component source + build command)
- `Dockerfile` — scratch image carrying `spin.toml` + the compiled wasm
- `deploy/` — kustomize manifests consumed by Argo CD (app `local-platform-worm-lab`
  in [local-platform-control](https://github.com/Implication/local-platform-control))
- `.github/workflows/build.yaml` — PRs: `cargo test` + wasm build; main: builds the image,
  pushes `ghcr.io/implication/worm-lab-spin:latest`, pins the resulting digest into `deploy/deployment.yaml`

## Personality presets & race mode

Personality presets (**brave / cautious / greedy / paranoid**) are data, not code forks.
Each preset is a named **reward-shaping warp** — `fear`/`hunger` gains on the 8-dim sensor
vector plus a per-action logit bias — and a preferred world (its "warp preset" arena).
Everything flows through the one warp path (`src/warp.rs`): `/api/step`, the race engine
and the UI mirror all reduce to `warp::decide`; the base brain is the neutral warp, so
personality-free behaviour is bit-identical to before presets existed.

```json
{
  "name": "greedy",
  "warp": { "fear": -0.5, "hunger": 2.0, "bias": { "straight": 0.8, "left": -0.3, "right": -0.3 } },
  "world": { "speed": "TURBO", "theme": "VOLCANO", "walls": "SOLID", "obstacles": "MAZE", "food": "FRENZY" }
}
```

Edit `presets/personalities.json` to retune or add brains (the file is validated on
load and in `GET /api/selftest`). For live experiments without a rebuild,
`POST /api/presets` upserts a runtime override; `DELETE /api/presets/<name>` drops it.
Issue #7's reward-shaping sliders will drive these same knobs.

**Race mode** runs every preset headlessly on the *same seeded board* (deterministic
splitmix64 RNG, rules mirrored from the live UI engine) and compares survival:
the greedy worm charges into traps, the cautious one survives. The UI panel calls
`POST /api/race` with the current world.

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
- `POST /api/step` — autopilot action from 8-dim sensor vector (optional `"preset"` for a personality warp)
- `POST /api/director` — world classification from free text
- `GET /api/presets`, `GET /api/presets/<name>` — personality preset data
- `POST /api/presets`, `DELETE /api/presets/<name>` — runtime preset overrides (no rebuild)
- `POST /api/race` — `{presets?, ticks?, seed?, world?}` → survival comparison of the brains on one board
- `GET /api/meta`, `GET /api/selftest` — model metadata + accuracy/warp-parity probe
