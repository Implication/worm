# AGENTS.md — Kubernetes Manifests (`deploy/`)

`deploy/` holds the Kustomize workload manifests reconciled by Argo CD for the production WASI Worm Lab deployment.

## File map

- `deploy/kustomization.yaml` — Lists the workload resources (`deployment.yaml`, `service.yaml`, `ingress.yaml`) and the authoritative Image Updater image override.
- `deploy/deployment.yaml` — `Deployment/worm-lab-spin` in namespace `app-local-platform-worm-lab` using `runtimeClassName: wasmtime-spin-v2` and a digest-pinned rendered image from `ghcr.io/implication/worm-lab-spin`.
- `deploy/service.yaml` — ClusterIP Service exposing port 80 (`http`).
- `deploy/ingress.yaml` — Tailscale Ingress (`ingressClassName: tailscale`, host `worm-lab` → `https://worm-lab.alligator-darter.ts.net/`).

## Ownership boundary & automation

- **Do not hand-edit the image digest** in `deploy/deployment.yaml` or the `deploy/kustomization.yaml` override during normal feature PRs. On merge to `main`, `.github/workflows/build.yaml` publishes the `production` tag; Image Updater commits the override directly to `main` because prmerge does not watch `Implication/worm`. Changes under `deploy/**` are ignored by `build.yaml` to avoid loops.
- **What lives in [`Implication/local-platform-control`](https://github.com/Implication/local-platform-control) instead:**
  - Namespace `app-local-platform-worm-lab` and platform RBAC/policies.
  - `RuntimeClass` `wasmtime-spin-v2` and SpinKube operator ([`apps/spinkube/`](https://github.com/Implication/local-platform-control/tree/main/apps/spinkube)).
  - Argo CD `Application` [`argocd/worm-lab-application.yaml`](https://github.com/Implication/local-platform-control/blob/main/argocd/worm-lab-application.yaml) (`CreateNamespace=false`, `prune: true`, `selfHeal: true`).
  - PR preview `ApplicationSet` [`argocd/worm-preview-applicationset.yaml`](https://github.com/Implication/local-platform-control/blob/main/argocd/worm-preview-applicationset.yaml) and Helm chart [`worm-preview/`](https://github.com/Implication/local-platform-control/tree/main/worm-preview).
  - SpinKube Argo CD app [`argocd/spinkube-application.yaml`](https://github.com/Implication/local-platform-control/blob/main/argocd/spinkube-application.yaml), [`bootstrap/spinkube/values.yaml`](https://github.com/Implication/local-platform-control/blob/main/bootstrap/spinkube/values.yaml), Grafana canary dashboard [`apps/worm-lab-metrics/`](https://github.com/Implication/local-platform-control/tree/main/apps/worm-lab-metrics), and platform agent rules [`AGENTS.md`](https://github.com/Implication/local-platform-control/blob/main/AGENTS.md).
- **Platform docs (`Implication/local-platform-docs`):** [`worm-lab.mdx`](https://github.com/Implication/local-platform-docs/blob/main/src/content/docs/ecosystem/worm-lab.mdx), [`spinkube.mdx`](https://github.com/Implication/local-platform-docs/blob/main/src/content/docs/control-plane/spinkube.mdx), [`pr-previews.mdx`](https://github.com/Implication/local-platform-docs/blob/main/src/content/docs/control-plane/argocd/pr-previews.mdx), [`app-deploy-contract.mdx`](https://github.com/Implication/local-platform-docs/blob/main/src/content/docs/delivery/app-deploy-contract.mdx), [`tailscale-exposure.mdx`](https://github.com/Implication/local-platform-docs/blob/main/src/content/docs/security/tailscale-exposure.mdx), and [`changing-the-cluster.mdx`](https://github.com/Implication/local-platform-docs/blob/main/src/content/docs/start/changing-the-cluster.mdx).
