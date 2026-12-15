---
name: Task / Bug / Enhancement
about: Standard issue template with Goal, Scope, Acceptance evidence, and Delivery contract
title: ""
labels: []
assignees: []
---

<!-- Optional: Part of #<epic>. Requires #<dep>. Or: Standalone issue (independent of epics).
     Wire GitHub's native `blocked_by` (`POST .../issues/<N>/dependencies/blocked_by`) and
     `sub_issues` (`POST .../issues/<epic>/sub_issues`) — prose alone does not block dispatch. -->

## Goal
<!-- 1–2 sentences describing the outcome and explicit non-goals (e.g., "Scenery only — no worm collision/sensor/HUD/audio changes."). -->

## Start here
Recheck current `main` before branching. Read `AGENTS.md`, `HANDOFF.md`, and the scoped `AGENTS.md` for the directory you will touch.
<!-- Point to exact files, merged prerequisite PRs, or contracts to inspect first. -->

## Work in scope
1. <!-- Concrete deliverable 1 -->
2. <!-- Concrete deliverable 2 -->
3. <!-- Concrete deliverable 3 -->

## Acceptance evidence

### 1. Automated contract tests (write failing tests first)
- [ ] <!-- List 4–6 concrete edge cases / state transitions to pin (initial state, active transition, idempotent update, reset/mode-switch cleanup, fallback, unrelated theme isolation). -->

### 2. Real Chromium visual & perf proof (required for UI/visual/browser changes; mark `N/A` for pure Rust/doc tasks)
- [ ] **Deliverable capture:** <!-- Exact HUD-free still(s) or clip(s) on a fixed camera. Label `live` vs `staged` input. -->
- [ ] **Fresh build + parity:** Rebuild UI then wasm (`src/lib.rs` embeds `ui/dist/bundle.js`), verify served `/bundle.js` SHA-256 == built `ui/dist/bundle.js`, **0 console/page errors** (seed `1337`, HUD off, ready 3D).
- [ ] **Relevant regressions:** Verify affected viewports/themes (e.g., `prefers-reduced-motion`, theme round-trip, unrelated theme isolation, perf delta via `#129` if draw calls/instances changed).
- [ ] **Attachment rule:** Link stills/clips in the PR description or comment (GitHub upload or Gist) — **never commit screenshots, `ui/visual-out/`, or `ui/dist/` to git**.

## Delivery
- One isolated `git worktree` / branch from latest `main`; write tests first (confirm RED before implementing).
- Product is `/` (`ui/index.html` + `ui/src/`). Preserve seeded RNG, JS/Rust terrain parity, approved audio, and unrelated themes.
- **Code & context hygiene:** Keep new modules `<600–800` lines (don't grow monoliths; split data tables from builders), write concise "why" comments + JSDoc types (no PR-essay comments), and reuse `ui/scripts/visual-smoke.mjs` / existing lanes instead of adding one-off Playwright scripts.
- **Handoff:** Leave `HANDOFF.md` untouched unless an active contract or epic status changes; if updated, edit in place and keep it under `6 KB` (never append history).
- Iterate with targeted tests (`node --test ui/test/<file>.test.mjs`, `cargo t <filter>`), then run full verification once before pushing:
```sh
npm --prefix ui run check        # run `npm --prefix ui ci` once first if ui/node_modules is missing
cargo t
cargo check --target wasm32-wasip2
cargo build --target wasm32-wasip2 --release
```
- **Never invent results:** If any check fails or is blocked, stop and post the exact failing command and error output.
- Push one focused PR closing **only** this issue (`Closes #<N>`), include a concise **Evidence summary**, request `Implication`, and leave merge to Dusk.
