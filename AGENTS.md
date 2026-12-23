# AGENTS.md — WASI Worm Lab (`Implication/worm`)

WASI Worm Lab is a dual-MLP snake/diorama micro-game compiled to `wasm32-wasip2` and served as a [Spin](https://spinframework.dev) HTTP component on Kubernetes via SpinKube (`containerd-shim-spin`). Scoped `AGENTS.md` files live inside each major subsystem.

## Agent safety contract — read first

- Read root/scoped rules before edits and after compaction. Public app contributions use these public rules. Platform/deployment work also requires the [platform governance contract](https://github.com/Implication/local-platform-docs/blob/main/src/content/docs/governance/documentation-contract.mdx) and affected guide; a missing or inaccessible reference blocks that affected work, not all public app work.
- Use an isolated worktree from fresh `origin/main`; branch → PR → human merge for human contributions. Do not switch shared checkouts, self-merge, bypass hooks/checks, or discard other workers' files. The Image Updater service account is the sole exception for direct deployment-digest commits to `main`.
- Deployment manifests are reconciled through GitOps. App/UI work does not authorize live cluster writes, Helm installs, manual syncs, service changes, or destructive operations; those need separate exact owner authorization.
- Admission, RBAC, authentication, or approval denial means stop the denied operation and report the actor, target, denial, and next owner decision. A request to fix the problem is not permission to bypass a control.
- Agents have no break-glass. Never retry via another credential, impersonation, privileged kubeconfig, alternate API/client, weakened policy/RBAC/webhook, removed finalizer, or disabled validation.
- Use offline admission tests or explicitly authorized non-persistent server-side dry-run probes. Never create/delete real resources to test a guard or turn a dry-run grant into permission for the live equivalent. Skips, `NotFound`, and RBAC failures are not proof that admission ran.
- Run required checks on the current head, verify they executed, and report blockers/untested behavior honestly. Never expose credentials or decrypted payloads in Git, logs, or chat.

## Repository layout

- `src/` — Rust Spin HTTP component (`worm-lab-spin`): HTTP routes, embedded static assets, autopilot & director MLPs, headless KV-persisted world sim. See [`src/AGENTS.md`](src/AGENTS.md).
- `ui/` — Product browser client: ES modules (`ui/src/`), esbuild + `tsc` (`ui/package.json`), HTML entrypoint (`index.html`), Node tests (`ui/test/`). See [`ui/AGENTS.md`](ui/AGENTS.md).
- `train/` — Deterministic Python/Node training scripts that regenerate committed NN weights and baselines. See [`train/AGENTS.md`](train/AGENTS.md).
- `deploy/` — Kustomize manifests synced by Argo CD (`local-platform-worm-lab`) and links to companion platform repos (`local-platform-control`, `local-platform-docs`). See [`deploy/AGENTS.md`](deploy/AGENTS.md).
- Root config: `spin.toml`, `Dockerfile` (`FROM scratch`), `Cargo.toml`, `renovate.json`, `.rgignore`, `repomix.config.json`.
- CI: `.github/workflows/build.yaml` (main branch build, GHCR `production`/latest/commit pushes, Image Updater direct Git digest updates), `.github/workflows/preview-worm-image.yaml` (PR preview `pr-<N>-<headSha>` -> `https://worm-preview.alligator-darter.ts.net/pr/<N>/`).

## Build and test

**Build order matters:** `src/lib.rs` embeds `ui/dist/bundle.js` at compile time (`include_str!`), and `ui/dist/` is gitignored. Always build the UI bundle before compiling the Rust Spin component.

```bash
# Fast iteration (prefer targeted runs while editing)
node --test ui/test/<file>.test.mjs           # single UI test file
cargo t <filter>                              # filtered native Rust tests

# Full verification (run before pushing)
npm --prefix ui run check                     # tsc --noEmit + esbuild + all UI tests
cargo t                                       # native Linux x86_64 tests (.cargo/config.toml defaults to WASI)
cargo build --target wasm32-wasip2 --release  # compile WASI Spin component
```

> **Minimal-shell PATH tip:** On dev hosts where non-login shells have a stripped `PATH`, `node`/`npm`/`spin` typically live in `~/.local/bin` and `cargo` in `~/.cargo/bin`.

## Agent context & vibe-coding guardrails

- **Keep files modular (<600–800 lines):** Never keep growing monoliths (`ui/src/renderer.js`, `src/world_sim.rs`, `src/landmark.rs`, `ui/src/decor/christmas.js`, `ui/src/rigs/weatherfx.js`). Put new features, authored coordinate tables, or theme variants in focused submodules. When editing an existing monolith, search/outline first and read targeted line ranges (`<=200` lines).
- **Comments: concise "why", never PR essays:** Keep JSDoc types (`@param`/`@returns`/`@typedef`) for `tsc --noEmit`, plus short 1–2 line comments for non-obvious invariants. Do **not** write multi-paragraph issue narratives, PR histories, or ASCII banners in source comments — that belongs in git commits and GitHub PRs.
- **Reuse harnesses; don't clone one-off scripts:** Do not add a new 500-line Playwright script per feature PR. Extend `ui/scripts/visual-smoke.mjs` or existing core lanes (`smoke:visual`, `perf:baseline`, `ambient:e2e`, `world:e2e`, `fronts:e2e`), and keep one-off PR verification scripts out of the repo.
- **Skip generated blobs:** `.rgignore` excludes generated weights (`src/weights*.rs`, `src/autopilot_selftest.rs`, `ui/src/autopilot-weights.js`, `ui/test/hash-parity.json`) from default search. Do not read them unless verifying generation.
- **Whole-repo snapshots (`repomix.config.json`):** Use `repomix` (defaults to Tree-sitter `--compress` and mirrors `.rgignore`) for architectural reviews, planning snapshots, remote repo inspection, or packing context for secondary models (e.g., local Qwen4). Write CLI packs to `/tmp/` (never commit `repomix-output.*`) and stick to targeted search/read for routine localized edits.
- **Avoid verbose full-suite loops:** Use targeted test commands during iteration and run full `npm --prefix ui run check` / `cargo t` once before pushing.
- **Browser happy path:** `npm --prefix ui run smoke:visual` runs one deterministic `arena-cyber` capture against the built Spin client. Use `--full`, base comparison, `perf:baseline`, or `observe-soak` only for explicit visual diagnosis or release evidence; never loop them as routine pre-push checks.

## Cross-cutting invariants

- **Compile-time asset embedding:** `src/lib.rs` embeds `ui/index.html` and `ui/dist/bundle.js` into the `.wasm` binary.
- **Generated files (do not hand-edit):** `src/weights.rs`, `ui/src/autopilot-weights.js`, `src/autopilot_selftest.rs` (`train/build_autopilot_brain.py`); `src/weights_director.rs` (`train/build_worm_brains.py`); `train/baselines.md`. Deployment image overrides are managed by Image Updater direct Git commits, not feature branches.
- **Autopilot contract:** 12-dim sensor vector (v2) → 16 ReLU → 3 actions; server (`src/brains.rs::step`) and client (`ui/src/pilot.js::runPilotStep`) share bit-identical weights and f32 math.
- **Terrain parity:** `ui/src/sandbox.js` and `src/world_sim.rs` must produce identical terrain hashes (`ui/test/hash-parity.json`).
- **Director axis contract:** The 9 director heads in `src/lib.rs` (`HEADS`) and `src/brains.rs` (`ENV_SLICES`) stay in lockstep with `train/build_worm_brains.py`.

## Contribution rules

1. **Branch → PR → human merge for human changes.** The Image Updater service account is the sole exception for direct deployment-digest commits to `main`.
2. **Start from fresh `main`:** Fetch `origin`, then create an isolated worktree/branch from `origin/main`; never switch or reset a shared checkout.
3. **Verify before pushing:** Run the full build/test commands above plus `cargo check --target wasm32-wasip2`.
4. **Keep working trees clean:** Never commit `ui/dist/`, `ui/visual-out/`, screenshots, or secrets.
5. **Issue template & native dependencies:** Follow [`.github/ISSUE_TEMPLATE/task.md`](.github/ISSUE_TEMPLATE/task.md). Wire blockers/epics via GitHub's native API (not prose-only) and verify with `gh api repos/Implication/worm/issues/<N> --jq .issue_dependencies_summary`. Never label an epic tracker `ready`:
   - `gh api -X POST repos/Implication/worm/issues/<dependent>/dependencies/blocked_by -F issue_id=<blocker_numeric_id>`
   - `gh api -X POST repos/Implication/worm/issues/<epic>/sub_issues -F sub_issue_id=<leaf_numeric_id>`
6. **PR visual & numeric evidence:** For UI, renderer, visual, or browser-E2E PRs, embed/link screenshots (via GitHub upload or Gist — never committed to git) and concrete measured metrics (bundle SHA-256 parity, test counts, state/persistence numbers, console/page errors, `live` vs `staged`/`injected`) directly in the PR description or comment. Local gitignored paths or kanban cards alone do not satisfy review.
