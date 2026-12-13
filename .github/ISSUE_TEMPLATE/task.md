---
name: Task / Bug / Enhancement
about: Standard issue template with Goal, Scope, Acceptance evidence, and Delivery contract
title: ""
labels: []
assignees: []
---

<!-- Optional: Part of #<epic>. Requires #<dep>. Or: Standalone issue (independent of epics).
     IMPORTANT: If this issue depends on another open issue (or belongs to an epic), wire GitHub's
     native `blocked_by` dependency (`POST .../issues/<N>/dependencies/blocked_by`) and `sub_issues`
     link (`POST .../issues/<epic>/sub_issues`) — prose alone does not block Kanban dispatch. -->

## Goal
<!-- One or two sentences describing the outcome and explicit non-goals (e.g., "Only this slice, not the whole epic. Scenery only — no worm collision/sensor/HUD/audio changes."). -->

## Start here
Recheck current `main` (do not rely on stale branch state or speculative helper names). Read `HANDOFF.md`, `AGENTS.md`, and `ui/AGENTS.md`.
<!-- Point to the exact files, modules, merged prerequisite PRs, or contracts to inspect first. -->

## Work in scope
1. <!-- Concrete deliverable 1 -->
2. <!-- Concrete deliverable 2 -->
3. <!-- Concrete deliverable 3 -->

## Acceptance evidence

### 1. Automated contract tests (write failing tests first)
- [ ] <!-- List 4–6 concrete edge cases / state transitions to pin (e.g., initial state, active transition, duplicate/idempotent update, reset/mode-switch cleanup, failure/fallback, unrelated theme isolation). -->

### 2. Real Chromium visual & perf proof (required for any UI/visual/browser change; mark `N/A` for pure Rust/doc tasks)
- [ ] **Deliverable capture:** <!-- Name the exact HUD-free still(s) or uncut clip(s) on a fixed camera (e.g., "1 uncut HUD-free clip of X in Arena + before/after still"). Label `live` vs `staged` input and clip duration. -->
- [ ] **Fresh build + bundle hash parity:** Rebuild UI then wasm (`src/lib.rs` embeds `ui/dist/bundle.js`), start fresh loopback `spin up --listen 127.0.0.1:<free-port>`, and verify served `/bundle.js` SHA-256 == built `ui/dist/bundle.js` SHA-256.
- [ ] **Chromium matrix (`#128` settings):** Seed `1337`, `1280×800` **and** portrait viewport, HUD off, ready 3D confirmed, **0 console/page errors**.
- [ ] **Regression checks:** Recheck **2D fallback**, **`prefers-reduced-motion`**, **A→B→A theme round-trip**, and **one unrelated theme** (prove zero visual/state bleed).
- [ ] **Perf delta (`#129`):** Report before vs after **draw calls**, **instance counts**, **leak counts**, and **frame p95** (report noise; never widen limits).
- [ ] **Live-wire rule:** `#128`/`#129` scripts block `/api/world/**`; any claim about live server snapshots must use a separate loopback `spin up` session with API routes unblocked.
- [ ] **Attachment rule:** Host stills/clips in a GitHub Gist or PR comment and link them in the PR description — **never commit screenshots, videos, `ui/visual-out/`, or `ui/dist/` to git**.

## Delivery
- One isolated `git worktree` from latest `main`; write tests first (confirm RED before implementing).
- Product is `/` (JS/Three.js), not `/rust`. Preserve seeded RNG, JS/Rust terrain parity, approved audio, and unrelated themes. No generated outputs or new engines.
- Update only the affected `HANDOFF.md` section (or state explicitly in the PR why no handoff edit was needed).
- Run in exact order before pushing:
```sh
npm --prefix ui ci
npm --prefix ui run check
cargo t
cargo check --target wasm32-wasip2
cargo build --target wasm32-wasip2 --release
```
- **Never invent results:** If any test, build, or Chromium check fails or is blocked, stop and post the exact failing command, error output, and resume point on the issue/PR.
- Push one focused, non-draft PR closing **only** this issue (`Closes #<N>`), include a concise **Evidence summary** (test counts, bundle SHA-256 parity, Chromium checks, perf delta, gist/media links), request `Implication`, and leave merge to Dusk.
