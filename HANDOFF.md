# Worm Lab — start here

> **Context budget rule:** Keep this file under **6 KB (~120 lines)**. Edit active bullets in place and move shipped implementation narratives to [`docs/handoff-archive.md`](docs/handoff-archive.md) or GitHub PRs instead of appending.

**Viewing comes first.** Dusk wants a living voxel world worth leaving on a display: a quiet, uninterrupted cinematic sequence where control returns immediately. Manual play is secondary.

## Resume one task

1. Read [AGENTS.md](AGENTS.md) and the scoped `AGENTS.md` for the directory you will touch.
2. Refresh live state from GitHub (GitHub owns assignments, blockers, and PR state; `origin/main` owns shipped code):
   ```sh
   git status -sb && git worktree list
   git fetch origin main && git log -5 --oneline origin/main
   gh pr list -R Implication/worm
   gh issue list -R Implication/worm --label ready
   gh issue view <N> -R Implication/worm --comments
   gh api repos/Implication/worm/issues/<N> --jq .issue_dependencies_summary
   ```
3. Only pick an approved individual issue with `ready`, no hold, and zero open blockers. Never queue an epic or relabel an issue to unblock yourself. Two shared Qwen slots may run concurrently — avoid overlapping edits to the same camera/renderer files.

## Active epics & open follow-ups

- **Camera epic (#119):** Core leaves shipped (`#120`–`#124`, `#156`, `#199`, `#203`). Future authored worlds (Holiday, Arctic) can reuse the signature-shot collector lane.
- **CHRISTMAS (`#250` M1 art, `#251` M2 motion, PR `#268`):** M1 art & M2 motion landed on `main` via PR `#268`; `#279` village placement polish is open on PR `#283`. **Open art question for Dusk:** near conifer faces read near-black (`~(10,21,13)`) at low elevation in the tree band; lifting `PINE_FAR`/`PINE_FART` fixes the read but shifts the night palette theme-wide.
- **Landmarks (epic H):** Core/hydration/works/pacing leaves shipped (`#172`, `#174`–`#181`, `#184`, `#187`, `#190`, `#274`). K3 lava-tongue (`#189`) is up for review but its contact beat is dead live: `landmark.rs::advance` rolls non-final stages with `stage_work = 0`, so no snapshot ever carries `AUTUMN_OVERFLOW` at target — the trigger needs a server-side signal. Remaining scope: per-theme art leaves (`#169`–`#171`).
- **CYBER arcology (epic-P):** P1–P4 (`#264`–`#267`, PR `#275`) shipped.
- **Measured follow-ups:** Rework resident visuals behind the `#198` toggle before any default-on flip; GARDEN+RAIN cache thrash and multi-second software-render stalls (`#129`) remain open perf items.
- **Later work (`#118`):** Pixel Tablet / Divoom (`#131`), Holiday/Arctic/graveyard (`#134`, art review `#135`), district + resident history (`#143`), Studio/sharing (`#147`). Manual controls reported broken (`#152`; reproduce in `#153`).

## Contracts & decisions to preserve

- **Observer-only camera & scenery:** Camera never mutates simulation state. Scenery-only lanes (landmark, storm, arcology, scrapes) never feed sensors, collision, path, scoring, hazard, terrain, or progress.
- **Single camera pose writer:** `ui/src/camera-owner.js` → single `applyCameraPose`. Trace camera behavior through `ui/src/main.js` → `spectator.js` → `renderer.js`. Free Cam and Observe are mutually exclusive; reduced motion is read live.
- **Living world & weather:** All weather writers funnel through `syncWeatherHud` (`ui/src/weather-hud.js`). Theme hops preserve a live front (`resolveThemeHopWeather`, `frontsByWorld`); `force()` deliberately bypasses front cooldown.
- **Landmark wire (`v2`):** `LANDMARK_VERSION` / `LANDMARK_WIRE_VERSION = 2` (parity pinned). Additive `serde(default)` fields only, no checkpoint bump. Server owns state; renderer shows confirmed facts (fail-open offline).
- **Residents & Ecosystem default OFF (`#198`):** Prefs `worm-residents` / `worm-ecosystem`; only stored `"1"` enables.
- **Dream sweeps rare by contract (`#200`):** First sweep 2–5 min in, 10–12 min apart, 30 s duration, 8% score nudge per 250-pt band (120 s floor); persisted toggle is source of truth; mood blend capped at `0.55`.
- **Art & review bar:** CYBER, GARDEN, and VOLCANO set the art standard. CYBER steady-state lights are CYAN + MAGENTA (amber is transient power-on only). "Nothing the camera can see is margin." Green CI is not artistic approval — Dusk's judgment stands. SwiftShader timings are software-raster evidence only, never GPU truth.
- **Product & previews:** Product is `/` (`ui/index.html` + `ui/src/`, served by Spin/WASI). PR previews share `https://worm-preview.alligator-darter.ts.net/pr/<N>/` — use relative assets, `apiPath()`, `storageKey()`, and check `/` for readiness.
- **Read-only debug probes:** `__voxelDebug().{cameraOwner,cameraPose,shake,signature,landmark,works,npcPool}`, `__xmasFolkDebug()`, `__wormScrapes()`, `__residentsToggle()`, `__ecoState()`, `__arcologyStage`, `__forceWorldFront`, `__forceLandmarkEvent`, `__phaseThroughToggle`.

## Verify & hand off

- New worktree: `npm --prefix ui ci`, then follow the build/test order in [AGENTS.md](AGENTS.md). Spin embeds `ui/dist/bundle.js` at compile time — rebuild before `spin up` and inspect the served client.
- Harness lanes (`npm --prefix ui run <script>`): `smoke:visual` (`#128`), `perf:baseline` (`#129`), `evidence:preview` (`#130`), `ambient:e2e` (`#123`), `world:e2e` (`#180`), `fronts:e2e` (`#217`).
- **Before leaving:** Update only the affected bullet above (do not append history logs). Attach screenshots and measured metrics directly on the PR. Dusk reviews and merges; never call an open PR shipped.
