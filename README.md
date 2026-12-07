# worm

WASI Worm Lab: a dual-MLP micro-game (autopilot + environment director) compiled to
`wasm32-wasip2` and served by [Spin](https://spinframework.dev) on Kubernetes via
the `containerd-shim-spin` runtime class.

## Layout

- `src/lib.rs` — Spin HTTP component: game state, both MLPs, embedded weights, inference endpoints
- `ui/index.html` — browser UI: 3D voxel diorama renderer (three.js instanced cubes,
  lighting + particles; `?renderer=2d` keeps the legacy canvas game), world controls,
  plain-language cue overlay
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
- `POST /api/step` — autopilot action from 12-dim sensor vector
- `POST /api/director` — world classification from free text
- `GET /api/meta`, `GET /api/selftest` — model metadata + accuracy probe
