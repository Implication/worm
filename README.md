# worm

WASI Worm Lab: a dual-MLP micro-game (autopilot + environment director) compiled to
`wasm32-wasip2` and served by [Spin](https://spinframework.dev) on Kubernetes via
the `containerd-shim-spin` runtime class.

## Layout

- `src/lib.rs` — Spin HTTP component: game state, both MLPs, embedded weights, inference endpoints, reward-shaping warp
- `ui/index.html` — browser UI: canvas game, world controls, plain-language cue overlay, reward-shaping sliders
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
- `POST /api/step` — autopilot action from 8-dim sensor vector (optional per-call `warp`)
- `POST /api/director` — world classification from free text
- `POST /api/warp` — set reward-shaping sliders `{hunger, fear, curiosity}` (0..1, merged + logged)
- `GET /api/warp` — current shaping, named presets, run log
- `GET /api/meta`, `GET /api/selftest` — model metadata + accuracy probe

## Reward shaping

The UI sidebar carries hunger / fear / curiosity sliders that warp the 8-dim
sensor vector before every inference tick — fear amplifies the threat dims,
hunger scales apple proximity, curiosity damps threats and boosts food-behind.
`warpSensors()` in `ui/index.html` mirrors `Shaping::apply()` in `src/lib.rs`
1:1 (same op order). Slider values are POSTed to `/api/warp`, logged with run
metadata (ring buffer of 50), and exported with the brain card (`GET /api/meta`
→ `reward_shaping`, also downloadable via the UI's *Brain card* button) so
sessions are reproducible. Presets are named slider configs — the same
mechanism as the world editor's vibe presets.
