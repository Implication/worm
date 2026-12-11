# AGENTS.md — Model Training (`train/`)

`train/` holds deterministic, stdlib-only offline training scripts that produce the embedded neural network weights and evaluation baselines for both MLPs.

## File map

- `train/build_worm_brains.py` — Trains the **environment director** MLP (128-dim FNV-1a word bag → 32 ReLU → 68 logits across 9 heads) using a collision-aware corpus ported from `renderer/src/cues.rs`. Writes `src/weights_director.rs` and updates the director section of `train/baselines.md`.
- `train/build_autopilot_brain.py` — Trains the **autopilot** MLP (12-dim v2 sensor vector → 16 ReLU → 3 actions). Writes **all three** synchronized artifacts in one run: `src/weights.rs`, `ui/src/autopilot-weights.js`, and `src/autopilot_selftest.rs`, plus the autopilot section of `train/baselines.md`.
- `train/harvest_corpus.mjs` & `train/stuck-corpus.md` — Stuck-episode corpus harvester and notes feeding autopilot escape training.
- `train/baselines.md` — **Generated** training metrics and reproduction commands. Do not hand-edit.

## Commands

```bash
# Director MLP
python3 train/build_worm_brains.py --verify
python3 train/build_worm_brains.py --train --verify

# Autopilot MLP
python3 train/build_autopilot_brain.py --verify
python3 train/build_autopilot_brain.py --train --verify
```

After retraining, always verify both sides of the app (`npm --prefix ui run check`, `cargo test`, `cargo check --target wasm32-wasip2`).
