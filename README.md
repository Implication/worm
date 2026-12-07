# worm

WASI Worm Lab: a dual-MLP micro-game (autopilot + environment director) compiled to
`wasm32-wasip2` and served by [Spin](https://spinframework.dev) on Kubernetes via
the `containerd-shim-spin` runtime class.

## Layout

- `src/lib.rs` — Spin HTTP component: game state, both MLPs, embedded weights, inference endpoints
- `src/adversary.rs` — adversarial director (issue #5): zero-sum placement bandit, fairness
  guardrails, and the headless `run_sim`/`run_control` replay; pure logic so `cargo test`
  exercises it headlessly. Mirrored 1:1 in `ui/index.html`.
- `ui/index.html` — browser UI: canvas game, world controls, plain-language cue overlay,
  adversarial toggle + both-sides improvement chart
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
- `GET /api/adversarial` — adversarial mode state, guardrail counters, bandit policy
- `POST /api/adversarial` — `{adversarial: bool, reset?: bool}` toggles the mode flag
- `POST /api/adversarial/decide` — `{features: [8]}` → `{action, label, q, eps}`
- `POST /api/adversarial/observe` — `{action, reward, features: [8]}` → policy update
- `POST /api/adversarial/simulate` — `{generations?, seed?, adapt_pilot?}` → chart series +
  improvement verdict (adversarial vs no-director control)

## Adversarial director (issue #5)

Flip the world from decorator to opponent. The director picks placement actions —
**HAZARD** spawn, **BAIT** apple-luring, **BLOCK** corridor sealing, **PASS** — from a small
linear bandit (`Q(a) = w[a]·features`, ε-greedy) and learns from observed worm outcomes under
a zero-sum reward: the worm's points are the director's loss. Credit is outcome-attributed —
a crash into a rock *this action placed* pays the director, a crash beside its bait pays a
smaller lure assist, and bait the worm eats costs the literal +10 it loses.

Fairness guardrails gate every placement (mirrored in the browser engine): a minimum safe
distance from the worm head, a rock cap, and a winnability probe (the head keeps an escape and
at least one apple stays reachable) — unwinnable or near-head placements are **rejected**,
never forced. `GET /api/selftest` asserts the guardrails and that the director beats the
no-director control.

In the UI, the **Adversarial** toggle turns the live director on (it learns across worm deaths)
and renders the both-sides improvement chart: adversarial score vs the no-director control, the
pilot's fear-gain curve, survival ratio, and the dip→recover verdict. The chart replays the
frozen-seed autopilot headlessly; the authoritative xorshift64* reproduction lives in
`POST /api/adversarial/simulate`.
