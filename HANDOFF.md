# Worm Lab — start here

**Viewing comes first.** Dusk wants a living voxel world worth leaving on a display. The first milestone is a quiet, uninterrupted cinematic sequence that gives control back immediately. Manual play is secondary. This page is a handoff, not permission to start the backlog.

## Resume one task

1. Read [AGENTS.md](AGENTS.md) and the scoped instructions for the files you will touch. Check the branch before editing; other agents use separate worktrees.
2. Refresh the facts below. GitHub owns assignments, blockers and PR state; `origin/main` tells you what actually landed. If offline, say what you could not verify.
3. Read the assigned issue and its linked PRs. Resume existing work rather than opening a duplicate. If asked only for status, stop after reporting the next decision.

```sh
git status -sb && git worktree list
git fetch origin main && git log -5 --oneline origin/main
gh pr list -R Implication/worm
gh issue list -R Implication/worm --label ready
# Replace 120 with the assigned issue; inspect blockers as well as labels.
gh issue view 120 -R Implication/worm --comments
gh api repos/Implication/worm/issues/120 --jq .issue_dependencies_summary
```

Only queue an approved individual issue with `ready`, no hold and zero open blockers. Never queue an epic or change labels just to get moving. Keep the two shared Qwen slots in mind; avoid concurrent edits to the same camera code.

## Where to pick up

- **Camera** · [Cinematic epic](https://github.com/Implication/worm/issues/119). Free Cam, worm follow and timed feed focus already exist, and the [#120 one-camera-owner](https://github.com/Implication/worm/issues/120) refactor landed: `ui/src/camera-owner.js` is the DOM-free ownership machine (follow/focus/free with explicit cancel reasons), the render loop routes every pose through one `applyCameraPose`, and `__voxelDebug().cameraOwner` / `.cameraPose` are read-only probes. [#121 shot planning](https://github.com/Implication/worm/issues/121) is implemented as `ui/src/shot-planner.js`: a pure, seeded (private splitmix64 stream) planner — wide hold → slow lateral arc → follow with quiet holds, logically anchored boundaries (30/60 Hz parity within 1e-6), bounded speed, resume-delta clamp, takeover adoption, vanished-subject reframe and reduced-motion static framing; renderer wiring is deliberately out of scope, so #122 Observe consumes `createShotPlanner` rather than reinventing sequencing. Next: #122 Observe → #123 idle HUD and touch wake. Show Dusk a continuous clip in portrait and landscape **before** expanding signature shots. The camera observes; it must not change simulation state to create a scene.
- **Visual checks** · [#128: reproducible Chromium captures](https://github.com/Implication/worm/issues/128) landed: `npm --prefix ui run smoke:visual` drives pinned headless Chromium (playwright-core 1.61.0, dev-only) against loopback Spin and writes named PNGs + contact sheet + JSON manifest (git SHA, served-vs-built bundle hash, seeds, per-case state, errors) to gitignored `ui/visual-out/`. Viewport, seed, sim steps, render clock, weather and the browser RNG stream are pinned; forced fallback, blank canvas and injected browser errors each fail loudly (`--force-fallback`, `--blank`, `--inject-error`); `--compare <runA> <runB>` quantifies cross-run pixel noise (measured: 8/11 captures byte-identical, worst 1.79% pixels / meanΔ 0.09). In-session the living scene drifts ~16% pixels / meanΔ ~3 per 60 render frames (ambient particles), so the A→B→A theme round trip (arena) asserts terrain parity + state restoration and reports its pixel residual against that floor rather than demanding byte-identity. Camera work: reuse the harness for before/after pose evidence with the same seed, weather and viewport. Performance baselines and CI: see **Performance checks** below; CI gating follows in [#127](https://github.com/Implication/worm/issues/127).
- **Performance checks** · [#129: perf baselines](https://github.com/Implication/worm/issues/129), implemented in [PR #165](https://github.com/Implication/worm/pull/165): `npm --prefix ui run perf:baseline` drives pinned headless Chromium against loopback Spin and writes a manifest + summaries to gitignored `ui/perf-out/` (3 trials, 1280×800@1, seed 1337, seeded RNG, server-world requests blocked). Fixed-step views/roams pin the render clock and quiesce the wall-clock dream scheduler; real-rAF and parity controls keep it live. Every lane and theme-cycle phase requires ready 3D plus finite resource counters; unavailable leak probes fail closed. Roams inspect chunk occupancy every tick, retain a final snapshot, and compare final counters with final head/score for determinism; churn uses final-minus-start deltas, not stale periodic samples. Loop parity reports full/counter/unwrapped frame counts divided by actual wall-clock windows; the unwrapped control uses a separate lightweight rAF observer, not the HUD FPS EMA or a zero-overhead oracle. SwiftShader timings are software-raster evidence only. Run the delay and retained-pool negative controls before changing limits. Production loop cleanup is unchanged; GARDEN+RAIN cache thrash and multi-second software-render stalls remain measured follow-ups. CI gating follows in [#127](https://github.com/Implication/worm/issues/127).
- **Living world** · The event feed, slot-based mutation ledger, persistent weather coatings, World Director (#108) and Named NPC Residents (#110) are already on main (PRs #114, #115, #117, #158). Server-side persistence of the Living World (#111) landed via PR #159: `world_sim.rs` evolves and checkpoints the ledger, director clock and residents (CHECKPOINT_VERSION 2, older KV blobs reset gracefully), and the browser hydrates from `/api/world/:theme` via `ui/src/server-world.js` (id-deduped, fail-open). The NPC World Journal (#112) is implemented on `feat/issue-112-world-journal`: `src/world_journal.rs` summarizes ledger + resident facts into one in-character entry per world day via the allowlisted local inference endpoint, cached in the Spin KV checkpoint (additive field — no version bump), with a deterministic template fallback when the upstream is offline; entries surface as `WORLD_JOURNAL` feed rows in the Living World Event Feed.

## Decisions to preserve

- **PR previews** share `https://worm-preview.alligator-darter.ts.net/pr/<N>/` after the platform cutover. Use relative assets, `apiPath()` for root API paths and `storageKey()` for browser state. Check the directory at `/` for readiness; a build comment alone does not prove deployment.

- The product is `/`: `ui/index.html` and `ui/src/` (JS, Three.js). Spin/WASI serves it; `/rust` is a reference, not a migration target. See [UI guide](ui/AGENTS.md) and [server guide](src/AGENTS.md).
- Trace camera behavior through `ui/src/main.js`, `spectator.js` and `renderer.js` in that directory. Inspect the `camera-owner.js` ownership machine (owner/prevOwner/reason transitions) and the final `applyCameraPose` before adding another pose writer. Prefer one control per function.
- CYBER, GARDEN and VOLCANO set the art standard. Keep the shared core intact, use theme-specific decor and rigs, and verify weather across the visible world. Preserve seeded replay, JS/Rust terrain parity and approved audio. No theme retirement or audio tuning without Dusk's approval.
- [Later work](https://github.com/Implication/worm/issues/118): Pixel Tablet and Divoom feasibility (#131; confirm the Divoom model), Christmas-led seasonal Holiday, Arctic and a Dusk-first graveyard (#134; art review #135), district and resident history (#143), Studio and sharing (#147). Manual controls are reported broken, not diagnosed (#152; reproduce in #153). None blocks the first screening.

## Verify and hand off

From the repo root on Linux x86_64, run `npm --prefix ui ci` in a new worktree, then the [build and test sequence](AGENTS.md#build-and-test). Spin embeds the bundle at compile time: rebuild before restarting `spin up`. Check the actual client, not just a successful build. Put screenshots, commands and results on the issue or PR.

**Before leaving:** update the affected paragraph in this file in the same PR. Replace stale guidance; don't append a session diary. Record what changed, the evidence link or check, any unresolved decision and the next safe step. For unfinished work, leave the branch, commit, failing check and reproduction on the issue or PR so another model can resume without chat history. Never describe an open PR as shipped. Dusk reviews and merges.
