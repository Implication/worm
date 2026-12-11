# AGENTS.md — Kubernetes Manifests (`deploy/`)

`deploy/` holds the Kustomize workload manifests reconciled by Argo CD for the production WASI Worm Lab deployment.

## File map

- `deploy/kustomization.yaml` — Lists the workload resources (`deployment.yaml`, `service.yaml`, `ingress.yaml`).
- `deploy/deployment.yaml` — `Deployment/worm-lab-spin` in namespace `app-local-platform-worm-lab` using `runtimeClassName: wasmtime-spin-v2` and a digest-pinned image from `ghcr.io/implication/worm-lab-spin`.
- `deploy/service.yaml` — ClusterIP Service exposing port 80 (`http`).
- `deploy/ingress.yaml` — Tailscale Ingress (`ingressClassName: tailscale`, host `worm-lab` → `https://worm-lab.alligator-darter.ts.net/`).

## Ownership boundary & automation

- **Do not hand-edit the image sha256 digest** in `deploy/deployment.yaml` during normal feature PRs. On merge to `main`, `.github/workflows/build.yaml` builds the image, pushes to GHCR, and commits the pinned digest automatically (changes under `deploy/**` are ignored by `build.yaml` to avoid loops).
- **What lives in [`Implication/local-platform-control`](https://github.com/Implication/local-platform-control) instead:**
  - Namespace `app-local-platform-worm-lab` and platform RBAC/policies.
  - `RuntimeClass` `wasmtime-spin-v2` and SpinKube operator ([`apps/spinkube/`](https://github.com/Implication/local-platform-control/tree/main/apps/spinkube)).
  - Argo CD `Application` [`argocd/worm-lab-application.yaml`](https://github.com/Implication/local-platform-control/blob/main/argocd/worm-lab-application.yaml) (`CreateNamespace=false`, `prune: true`, `selfHeal: true`).
  - PR preview `ApplicationSet` [`argocd/worm-preview-applicationset.yaml`](https://github.com/Implication/local-platform-control/blob/main/argocd/worm-preview-applicationset.yaml) and Helm chart [`worm-preview/`](https://github.com/Implication/local-platform-control/tree/main/worm-preview).
- **Platform docs:** See [`worm-lab.mdx`](https://github.com/Implication/local-platform-docs/blob/main/src/content/docs/ecosystem/worm-lab.mdx), [`spinkube.mdx`](https://github.com/Implication/local-platform-docs/blob/main/src/content/docs/control-plane/spinkube.mdx), and [`app-deploy-contract.mdx`](https://github.com/Implication/local-platform-docs/blob/main/src/content/docs/delivery/app-deploy-contract.mdx) in `Implication/local-platform-docs`.
