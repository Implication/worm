# Stuck-episode training corpus (worm#45)

The wedge escape itself lives in `ui/src/stuck-guard.js` (short-term heuristic
from the issue). This document covers the **corpus** half of the issue: every
stuck episode the guard sees is captured as JSONL training data so a future
pilot/director retrain can learn to recognize and break out of the behavior
instead of relying on an external escape hatch.

## Capture

- The guard ticks once per AI step (`aiMode` runs only — manual players
  recover via game-over/respawn), after the driver and chaos turns have chosen
  a heading, before movement.
- Wedge detection uses the two progress signals the issue names:
  - **fruit clock** — ticks since the last fruit ≥ `fruitTicks` (default 110;
    at the 52 ms/tick turbo cadence ≈ 5.7 s, ~3× the worst-case forage trip of
    the 22×16 arena),
  - **window displacement** — Manhattan head displacement over the last
    `dispWindow` ticks (default 40) below `dispThreshold` (default 4). A
    period-4 circle has zero net displacement over any window that is a
    multiple of 4; the fruit clock is the backstop for slow spirals.
- When either signal crosses, an episode opens: the guard forces the
  most-open heading (right turn / left turn / straight — never the reversal,
  which is always body[1]) and holds it until progress resumes, with a
  cooldown between attempts so the driver keeps agency.
- An episode **closes** on one of four resolutions and only closed episodes
  enter the corpus (an open one is folded in on death/reset):

  | resolution | meaning |
  |---|---|
  | `ate`     | fruit collected mid-wedge — the wedge was productive |
  | `escaped` | escape completed and displacement recovered — the guard's heading worked |
  | `died`    | the worm died during the episode (e.g. self-collision while circling) |
  | `reset`   | the run was reset mid-episode |

- Episodes are capped at `CORPUS_CAP` = 64 (oldest dropped) in memory and
  mirrored to `localStorage` under `worm-stuck-corpus-v1` (feature-detected,
  quota-guarded — private mode degrades to in-memory only) so a capture
  session survives reloads.
- No RNG anywhere in the guard → headless `__stepWorm(n)` repro stays
  deterministic. Unit tests: `ui/test/stuck-guard.test.mjs`.

## Export (browser console)

```js
__stuckState()          // live detector state (ticksSinceFruit, window
                        // displacement, escaping/cooldown, corpusSize, ...)
__stuckCorpus()         // JSONL string — one stuck episode per line
__stuckCorpusClear()    // drop the corpus buffer + localStorage mirror
```

## Record schema (v: 1)

| field | type | notes |
|---|---|---|
| `v` | int | schema version; bump on breaking changes |
| `mode` | `"ai"` | the guard only ticks in AI runs |
| `world` | `"arena"` \| `"sandbox"` | sandbox lane (PR #43) reports `"sandbox"` |
| `seed` | int \| null | run seed when the harness supplies one |
| `startedAt` | epoch ms | wall clock (diagnostic only — not a training input) |
| `startedAtTick` | int | guard tick when the episode opened |
| `trigger` | `"fruit"` \| `"displacement"` \| `"recurrence"` | which signal fired (displacement > recurrence > fruit when several are over; recurrence = exact state repeat, worm#58) |
| `ticksSinceFruitAtStart` | int | |
| `dispAtStart` | int \| null | window displacement at open; null before the window is valid |
| `startHead` | `{x, y}` | head cell at open |
| `startDir` | 0–3 | heading at open (DIRS order in `ui/src/data.js`) |
| `startSensors` | float[8] \| null | **the pilot's exact 8-sensor input vector** — the training state |
| `escapes` | `[{tick, dir, repick?}]` | every forced heading this episode; `repick: true` when the held heading became blocked mid-hold |
| `fruit` | int | fruit eaten during the episode |
| `traj` | `[{x, y}]` | head samples every 6 ticks, capped at 40 (~240 ticks of wedge geometry — enough to see the oscillation period and trap shape) |
| `ticks` | int | episode duration |
| `endedAt` | epoch ms \| null | |
| `resolution` | see table above | |
| `endHead` | `{x, y}` \| null | |

## Collecting a corpus

1. Build and serve the app (`npm --prefix ui run check`, then the Spin app or
   any static server for `ui/dist/bundle.js`).
2. In the console: enable AI mode, then drive wedges. The issue's repro
   conditions are the worst offenders:
   - sandbox mode (PR #43 lane) with phase-through terrain — sensors read
     solids as danger while movement glides through, so the pilot's avoidance
     reflexes fight reality;
   - high director chaos (LLM-driven runs) — random 90° turns amplify
     oscillation.
   Step headlessly in chunks and watch the detector:
   ```js
   for (let i = 0; i < 40; i++) { __stepWorm(50); console.log(__stuckState()); }
   // sandbox lane: __stepSandbox(50) + __voxelDebug() for head/score
   ```
3. Export and save: `copy(__stuckCorpus())` → paste into
   `stuck-corpus-<date>.jsonl` (or attach to the issue/PR).
4. Curate: the same trap geometry repeats (the `traj` loop period gives it
   away); keep a representative subset per trap shape when the file grows.

## Conversion to training pairs (proposed — not implemented in this PR)

The issue places model training as the longer-term direction; this PR ships
the data path only. Natural conversions once a corpus exists:

- **State → action pairs:** `startSensors` *is* the pilot's input vector, so
  each closed episode is a labeled training example. For `escaped` episodes
  the guard's first escape heading (`escapes[0].dir`) is a teacher signal for
  "break out now"; the held heading plus `traj` supports supervised sequence
  learning of the whole escape.
- **Negative samples:** `died` episodes are states where continuing the
  pilot's circling policy was fatal.
- A future `train/build_stuck_brains.py`-style script would consume the
  exported JSONL alongside the existing world-catalog corpus in
  `train/build_worm_brains.py`.

## Tunables

All in `STUCK_DEFAULTS` (`ui/src/stuck-guard.js`), tick-based (not wall-clock)
so headless repro stays deterministic: `fruitTicks` 110, `dispWindow` 40,
`dispThreshold` 4, `escapeTicks` 14, `escapeCooldown` 10, `maxRun` 6.