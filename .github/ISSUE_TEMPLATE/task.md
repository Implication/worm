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
<!-- One or two sentences describing the outcome and any explicit non-goals. -->

## Start here
Recheck current `main`. Read `AGENTS.md` and `ui/AGENTS.md`.
<!-- Point to the key files, modules, or existing contracts to inspect first. -->

## Work in scope
1. <!-- Concrete deliverable 1 -->
2. <!-- Concrete deliverable 2 -->
3. <!-- Concrete deliverable 3 -->

## Acceptance evidence
- [ ] <!-- Automated unit/contract/determinism tests to add or update -->
- [ ] Real Chromium evidence via `spin up` on a free loopback port (with seed, mode, and viewport): <!-- what to show -->, zero console errors, 2D fallback, and unrelated theme check.

## Delivery
One isolated worktree from latest `main`; test the failure/contract first. Product is `/` (JS/Three.js), not `/rust`. Preserve seeded simulation, terrain parity, approved audio, and unrelated themes. No generated artifacts or new engine.
```sh
npm --prefix ui ci
npm --prefix ui run check
cargo test --target x86_64-unknown-linux-gnu
cargo build --target wasm32-wasip2 --release
```
For visible changes run `spin up` on a free loopback port after building. Attach real Chromium evidence with seed, mode, and viewport; check fallback and console. Report blockers rather than inventing results. Push a focused non-draft PR with a `Closes` reference to this issue only, request `Implication`, and leave merge to Dusk.
