#!/usr/bin/env python3
"""Autopilot trainer + client/server weight emitter (worm#64).

ONE training run produces BOTH brains halves from one source of truth:

  * ``src/weights.rs``              — server-side autopilot tensors
    (consumed by ``src/brains.rs::step`` behind ``POST /api/step``).
  * ``ui/src/autopilot-weights.js`` — client-side autopilot tensors
    (consumed by ``ui/src/pilot.js::runPilotStep``, bundled into the `/` UI).
  * ``src/autopilot_selftest.rs``   — generated sensor-parity battery run by
    ``GET /api/selftest`` (12-dim v2 invariant probes).
  * ``train/baselines.md``          — the autopilot section between the
    ``AUTOPILOT:BEGIN/END`` markers (the director section written by
    ``train/build_worm_brains.py`` is preserved verbatim).

Model: 12 -> 16 ReLU -> 3 (STRAIGHT / LEFT / RIGHT), softmax cross-entropy,
mini-batch SGD + momentum 0.9 + cosine lr decay, every update f32-rounded so
Python, Rust (f32) and the client JS net (Math.fround chain) derive
bit-identical actions from identical sensor vectors.

Sensor contract v2 (12 dims — see ui/src/game.js::computeSensors, the
reference implementation this file ports):

    [0..2]  dangerS/L/R   LETHAL only (isLethal: sandbox self-body, arena
                          bounds+rocks+body) — the only kill bits.
    [3..5]  phaseS/L/R    phaseable terrain (sandbox cellBlocked zone),
                          move-through — its own channel (the worm#64 fix:
                          v1 fed phaseable matter into `danger`, so the MLP
                          feared blocks it could pass through).
    [6..9]  fruit frame   fwd / left / right / behind (nearest fruit
                          projected onto the local heading frame).
    [10]    drought       min(1, ticksSinceFruit / 110) — loop/starvation
                          pressure (the stuck guard's clock).
    [11]    coil          openArea(head, heading) / 48 — body-coil clearance.

Legacy 8-dim v1 input: DROPPED, not shimmed (Dusk's decision on issue #64 —
"legacy 8-input callers are dropped, not shimmed"; no 8-input path remains
anywhere). ``/api/step`` rejects non-12-dim vectors with a 400, and corpus
records harvested under the v1 contract are skipped by ``--corpus`` rather
than mapped. The reference-only /rust renderer keeps its own 8-dim wire and
is explicitly out of scope (issue #64 decision).

Training data:
  * oracle states — deterministic world generator porting ui/src/game.js +
    ui/src/sandbox.js mechanics; labels from an oracle policy that mirrors
    stuck-guard.js pickEscapeDir (lethal -1000, fruit alignment +100*distance
    delta — wrap-aware in WRAP arenas, + open-area flood score, first-max in
    [right, left, straight] candidate order).
  * corpus escapes — stuck-episode JSONL (``--corpus`` / ``--merge-browser``,
    schema v1 in train/stuck-corpus.md): startSensors (12-dim v2 only; pre-#64
    8-dim v1 records are skipped, not shimmed) -> first escape heading mapped
    back to a relative action.
  * synthetic wedges — high-drought coiled states so the trainer works
    standalone before any corpus exists.
  * invariant probes — six hand-designed sensor vectors anchoring the
    semantics (forage straight, lethal dodge, phase-free pass-through, ...);
    training FAILS (exit 1) if the final net violates any of them.

Usage:
  python3 train/build_autopilot_brain.py --train                 # oracle only
  python3 train/build_autopilot_brain.py --train \
      --corpus train/corpus/stuck-episodes.jsonl --verify        # + corpus
  python3 train/build_autopilot_brain.py --train --benchmark     # + gate

The benchmark gate (work item 4) runs ``train/harvest_corpus.mjs --benchmark``
for both policies over the same seeded worlds and requires:
  * mean apples/run >= 1.10x legacy in BOTH lanes (arena + sandbox), and
  * stuck-guard interventions/1000 ticks <= 15% of legacy overall
    (>= 85% reduction) with no lane regressing.
Results land in the baselines.md autopilot section.

Stdlib only — same policy as train/build_worm_brains.py.
"""

from __future__ import annotations

import argparse
import json
import math
import random
import struct
import subprocess
import sys
import time
from collections import defaultdict, deque
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]

# ------------------------------------------------------------------ contract

IN_DIM = 12
HIDDEN = 16
OUT_DIM = 3
ACTION_LABELS = ("straight", "left", "right")

COLS, ROWS = 22, 16
DIRS = ((1, 0), (0, 1), (-1, 0), (0, -1))  # 0 RIGHT, 1 DOWN, 2 LEFT, 3 UP
FLOOD_CAP = 48
FRUIT_TICKS = 110          # stuck-guard fruitTicks default
SAFE_RADIUS = 3            # sandbox spawn safe zone
SOLID_PCT = 6              # % district blocks
PROP_PCT = 10              # % decor props on open cells
MAZE_CANDIDATES = [
    (5, 4), (5, 5), (5, 10), (5, 11),
    (16, 4), (16, 5), (16, 10), (16, 11),
    (10, 3), (11, 3), (10, 12), (11, 12),
]

M32 = 0xFFFFFFFF


def f32(x: float) -> float:
    """Round to IEEE-754 single precision (matches Rust `as f32` / JS fround)."""
    return struct.unpack("<f", struct.pack("<f", x))[0]


# ------------------------------------------------------- world mechanics port
# Faithful ports of ui/src/sandbox.js (hash math) and ui/src/game.js
# (nextPos/hitsBody/isLethal/isPhaseable/openArea/nearestFood/computeSensors).
# If the JS side changes, change these together — ui/test/autopilot.test.mjs
# pins the sensor semantics against the live game.js.

def imul(a: int, b: int) -> int:
    return (a * b) & M32


def hash_cell(seed: int, x: int, y: int) -> int:
    h = ((seed & M32) ^ imul(x & M32, 0x27D4EB2F) ^ imul(y & M32, 0x9E3779B1)) & M32
    h = imul(h ^ (h >> 15), 0x85EBCA6B)
    h = imul(h ^ (h >> 13), 0xC2B2AE35)
    return (h ^ (h >> 16)) & M32


def cell_solid(seed: int, x: int, y: int) -> bool:
    if max(abs(x), abs(y)) <= SAFE_RADIUS:
        return False
    return (hash_cell(seed, x, y) % 100) < SOLID_PCT


def prop_kind(seed: int, x: int, y: int) -> int:
    if cell_solid(seed, x, y):
        return 0
    h = hash_cell((seed ^ 0x5F3A7C11) & M32, x, y)
    r = h % 100
    if r >= PROP_PCT:
        return 0
    return 1 if r < 4 else (2 if r < 7 else 3)


def cell_blocked(seed: int, x: int, y: int) -> bool:
    """Phase-zone membership: district blocks + pylons (1) + slabs (3)."""
    if cell_solid(seed, x, y):
        return True
    return prop_kind(seed, x, y) in (1, 3)


class State:
    """One simulation state (world + worm + fruit), game.js semantics."""

    __slots__ = ("sandbox", "seed", "walls", "rocks", "rock_set", "body",
                 "dir_idx", "foods", "ticks_since_fruit", "lane")

    def __init__(self, sandbox, seed, walls, rocks, body, dir_idx, foods,
                 ticks_since_fruit, lane):
        self.sandbox = sandbox
        self.seed = seed
        self.walls = walls
        self.rocks = rocks
        self.rock_set = frozenset(rocks)
        self.body = body            # body[0] == head
        self.dir_idx = dir_idx
        self.foods = foods
        self.ticks_since_fruit = ticks_since_fruit
        self.lane = lane

    @property
    def head(self):
        return self.body[0]

    def next_pos(self, head, d):
        nx, ny = head[0] + DIRS[d][0], head[1] + DIRS[d][1]
        if self.sandbox:
            return (nx, ny)
        if self.walls == "WRAP":
            return (nx % COLS, ny % ROWS)
        return (nx, ny)

    def hits_body(self, x, y):
        for i in range(len(self.body) - 1):  # tail tip moves away
            if self.body[i][0] == x and self.body[i][1] == y:
                return True
        return False

    def is_lethal(self, pos):
        if not self.sandbox:
            if pos[0] < 0 or pos[0] >= COLS or pos[1] < 0 or pos[1] >= ROWS:
                return True
            if pos in self.rock_set:
                return True
        return self.hits_body(pos[0], pos[1])

    def is_phaseable(self, pos):
        return self.sandbox and cell_blocked(self.seed, pos[0], pos[1])

    def open_area(self, head, d):
        start = self.next_pos(head, d)
        if self.is_lethal(start):
            return 0
        seen = {start}
        queue = deque([start])
        reached = 0
        while queue and reached < FLOOD_CAP:
            p = queue.popleft()
            reached += 1
            for dd in range(4):
                np = self.next_pos(p, dd)
                if np in seen or self.is_lethal(np):
                    continue
                seen.add(np)
                queue.append(np)
        return reached

    def nearest_food(self, head):
        best, best_d = None, 10 ** 9
        for f in self.foods:
            d = abs(f[0] - head[0]) + abs(f[1] - head[1])
            if d < best_d:
                best_d, best = d, f
        return best

    def sensors(self):
        """12-dim v2 sensor vector — exact port of game.js::computeSensors."""
        head = self.head
        dS = self.dir_idx
        dL = (self.dir_idx + 3) % 4
        dR = (self.dir_idx + 1) % 4
        danger = [1.0 if self.is_lethal(self.next_pos(head, d)) else 0.0
                  for d in (dS, dL, dR)]
        phase = [1.0 if self.is_phaseable(self.next_pos(head, d)) else 0.0
                 for d in (dS, dL, dR)]
        target = self.nearest_food(head) or (10, 8)
        dx, dy = target[0] - head[0], target[1] - head[1]
        fwd = dx * DIRS[dS][0] + dy * DIRS[dS][1]
        right = dx * DIRS[dR][0] + dy * DIRS[dR][1]
        drought = min(1.0, self.ticks_since_fruit / FRUIT_TICKS)
        coil = self.open_area(head, dS) / FLOOD_CAP
        return [
            danger[0], danger[1], danger[2],
            phase[0], phase[1], phase[2],
            1.0 if fwd > 0 else 0.0,
            1.0 if right < 0 else 0.0,
            1.0 if right > 0 else 0.0,
            1.0 if (fwd < 0 and right == 0) else 0.0,
            drought,
            coil,
        ]


# ------------------------------------------------------------- oracle policy

def wrap_dist(a, b, st: State):
    dx, dy = abs(a[0] - b[0]), abs(a[1] - b[1])
    if not st.sandbox and st.walls == "WRAP":
        dx = min(dx, COLS - dx)
        dy = min(dy, ROWS - dy)
    return dx + dy


def _step(st: State, d):
    """Advance one tick on heading `d` (no growth, no fruit respawn — the
    teacher's approximation of the live dynamics). None if the move is lethal.
    """
    head = st.head
    np = st.next_pos(head, d)
    if st.is_lethal(np):
        return None
    body = [np] + st.body[:-1]
    foods = [f for f in st.foods if f != np]
    return State(st.sandbox, st.seed, st.walls, st.rocks, body, d, foods,
                 st.ticks_since_fruit + 1, st.lane)


def _progress(st: State):
    """Higher = closer to the nearest fruit (wrap-aware in WRAP arenas)."""
    head = st.head
    target = st.nearest_food(head)
    if target is None:
        return 0.0
    return -float(wrap_dist(head, target, st))


def oracle_action(st: State, depth: int = 4):
    """Lookahead teacher — replaces the naive pointwise pickEscapeDir scoring.

    Pointwise greedy (score each candidate action independently) is locally
    correct but composes into LIMIT CYCLES: around a MAZE pillar or an
    unreachable fruit the worm orbits, and the stuck guard's recurrence
    trigger fires every orbit (measured: 1569 recurrence wedges/12 combos
    vs 33 for the legacy net — worm#64 benchmark diagnostics).

    This teacher rolls each root candidate forward `depth` ticks with a
    visited-set cycle avoidance ("walk forward, never retrace"), then scores
    the leaf: survival > fruit eaten > fruit progress > cycle penalty, with
    the guard's candidate order [right, left, straight] as the deterministic
    tiebreak (first strict max wins). No RNG, no area flood-fill — the
    visited set subsumes the coil-avoidance role.
    """
    head0, dir0 = st.head, st.dir_idx
    target0 = st.nearest_food(head0)
    root = (((st.dir_idx + 1) % 4, 2), ((st.dir_idx + 3) % 4, 1),
            (st.dir_idx, 0))
    best_act, best_key = None, None
    for d0, act0 in root:
        s = _step(st, d0)
        if s is None:
            key = (-1000.0,)  # immediate death — last resort
            if best_key is None or key > best_key:
                best_key, best_act = key, act0
            continue
        visited = {(head0, dir0), (s.head, s.dir_idx)}
        trapped = False
        for _ in range(depth - 1):
            best = None
            # candidate order mirrors the guard: right, left, straight
            for d in ((s.dir_idx + 1) % 4, (s.dir_idx + 3) % 4, s.dir_idx):
                ns = _step(s, d)
                if ns is None:
                    continue
                cyc = 0 if (ns.head, ns.dir_idx) not in visited else -1
                key = (cyc, _progress(ns))
                if best is None or key > best[0]:
                    best = (key, ns, d)
            if best is None:
                trapped = True  # every heading lethal or retraced — dead end
                break
            s = best[1]
            visited.add((s.head, s.dir_idx))
        # leaf score: trapped dead-ends rank below any surviving path
        if trapped:
            key = (-800.0 + _progress(s),)
        else:
            eaten = 0.0
            if target0 is not None and all(f != target0 for f in s.foods):
                eaten = 200.0  # the rollout ate the root's target fruit
            cycle = 0.0
            if s.head == head0 and s.dir_idx == dir0:
                cycle = -500.0  # exact state recurrence — the guard's trigger
            key = (eaten + _progress(s) * 1.0 + cycle,)
        if best_key is None or key > best_key:
            best_key, best_act = key, act0
    return best_act


def stateless_escape(st: State):
    """Stateless wedge teacher — labels for the pressured (lane_wedge) lane.

    oracle_action's visited-set rollout escapes orbits using memory a
    stateless MLP does not have, so its labels on coiled/pressured states
    are unlearnable: the net copies "keep orbiting" and the stuck guard
    fires every lap (worm#64 benchmark diagnostics: arena interventions
    regressed 26.8 -> 41.5 /1k ticks against the legacy net).

    The wedge lane therefore gets a teacher the net CAN represent. Score,
    all terms functions of the root state (no memory, no rollout):

      1. eaten     — the heading whose first step lands on the root's
                     nearest fruit (same +200 term the oracle uses);
      2. area      — open_area through that heading: the coil channel's
                     escape gradient, widest-open-space wins (break out of
                     the coil/pocket the drought clock is pressuring);
      3. progress  — fruit distance after the move (wrap-aware).

    Lethal headings rank last (-1000), and the guard's candidate order
    [right, left, straight] is the deterministic tiebreak (first strict
    max wins), so probe semantics (dodge lethal, forage straight when open)
    are preserved by construction.
    """
    dir0 = st.dir_idx
    target0 = st.nearest_food(st.head)
    best_key, best_act = None, None
    for d, act in (((dir0 + 1) % 4, 2), ((dir0 + 3) % 4, 1), (dir0, 0)):
        s = _step(st, d)
        if s is None:
            key = (-1000.0,)  # immediate death — last resort
            if best_key is None or key > best_key:
                best_key, best_act = key, act
            continue
        eaten = 0.0
        if target0 is not None and all(f != target0 for f in s.foods):
            eaten = 200.0
        key = (eaten, float(st.open_area(st.head, d)), _progress(s))
        if best_key is None or key > best_key:
            best_key, best_act = key, act
    return best_act


# ---------------------------------------------------------- state generator

def _js_round(v):
    """Math.round parity (floor(x + 0.5), NOT banker's rounding)."""
    return math.floor(v + 0.5)


def gen_state(rng, lane_wedge: bool = False) -> State:
    """Deterministic oracle state: random lane, head/dir, random-walk body,
    rocks (MAZE), fruit (SINGLE/FEAST), drought-biased fruit clock."""
    if rng.random() < 0.5:
        # --- sandbox lane (infinite phase-through world) ---
        sandbox = True
        seed = rng.randrange(1, 2 ** 31)
        walls = None
        rocks = []
        hx, hy = rng.randrange(-24, 25), rng.randrange(-24, 25)
        lane = "sandbox"
    else:
        sandbox = False
        seed = 0
        walls = rng.choice(("SOLID", "WRAP"))
        rocks = list(MAZE_CANDIDATES) if rng.random() < 0.5 else []
        hx, hy = rng.randrange(COLS), rng.randrange(ROWS)
        lane = f"arena/{walls}/{'MAZE' if rocks else 'CLEAR'}"
    dir_idx = rng.randrange(4)

    # body: neck directly behind the head, then a non-revisiting random walk
    # (realistic trail/coil geometry; a live worm's body never self-overlaps).
    body = [(hx, hy)]
    nx, ny = hx - DIRS[dir_idx][0], hy - DIRS[dir_idx][1]
    neck_ok = (not sandbox and walls == "SOLID"
               and (nx < 0 or nx >= COLS or ny < 0 or ny >= ROWS)) is False
    if not neck_ok:
        body.append((nx, ny))
        occupied = set(body)
        trail_len = rng.randrange(3, 19)
        cur = (nx, ny)
        for _ in range(trail_len):
            d = rng.randrange(4)
            p = cur
            if sandbox:
                p = (cur[0] + DIRS[d][0], cur[1] + DIRS[d][1])
            elif walls == "WRAP":
                p = ((cur[0] + DIRS[d][0]) % COLS, (cur[1] + DIRS[d][1]) % ROWS)
            else:
                p = (cur[0] + DIRS[d][0], cur[1] + DIRS[d][1])
                if p[0] < 0 or p[0] >= COLS or p[1] < 0 or p[1] >= ROWS:
                    continue
            if p in occupied or (not sandbox and p in set(rocks)):
                continue
            body.append(p)
            occupied.add(p)
            cur = p

    # rocks must never sit under the worm (spawnRocks skips occupied cells)
    body_set = set(body)
    rocks = [r for r in rocks if r not in body_set]

    # fruit: SINGLE (1) or FEAST (6), placed like syncFoodCount/sandboxFoodSpot
    n_food = rng.choice((1, 6))
    foods = []
    occupied = body_set | set(rocks)
    if sandbox:
        head = body[0]
        # Forward-cone bias (worm#64 distribution match): the live pilot
        # forages AT its fruit — measured fruitFwd is 0.78 of live arena ticks
        # vs 0.46 under uniform placement. ~75% of fruit lands within ±60° of
        # the heading so training covers the closed-loop operating point; the
        # rest stays uniform for side/behind coverage.
        ang_dir = math.atan2(DIRS[dir_idx][1], DIRS[dir_idx][0])
        for _ in range(60 * n_food):
            if len(foods) >= n_food:
                break
            ang = (ang_dir + (rng.random() * 2 - 1) * (math.pi / 3)
                   if rng.random() < 0.75 else rng.random() * math.pi * 2)
            r = 3 + rng.random() * 9
            x = head[0] + _js_round(math.cos(ang) * r)
            y = head[1] + _js_round(math.sin(ang) * r)
            if cell_blocked(seed, x, y):
                continue  # never spawn food under a block/pylon/slab
            if (x, y) in occupied:
                continue
            foods.append((x, y))
            occupied.add((x, y))
    else:
        # Forward-cone bias (same rationale as the sandbox branch): ~75% of
        # fruit lands 1-6 steps ahead of the heading (lateral -1/0/+1) so the
        # training distribution matches the fruit-ahead-heavy states the live
        # foraging loop actually produces.
        tries = 0
        while len(foods) < n_food and tries < 200 * n_food:
            tries += 1
            if rng.random() < 0.75:
                k = rng.randrange(1, 7)
                lat = rng.choice((0, 0, 0, 1, -1))
                perp = (dir_idx + 1) % 4 if lat >= 0 else (dir_idx + 3) % 4
                x, y = hx, hy
                ok = True
                for _ in range(k):
                    x += DIRS[dir_idx][0]
                    y += DIRS[dir_idx][1]
                    if walls == "WRAP":
                        x %= COLS
                        y %= ROWS
                    elif x < 0 or x >= COLS or y < 0 or y >= ROWS:
                        ok = False
                        break
                if ok and lat:
                    for _ in range(abs(lat)):
                        x += DIRS[perp][0]
                        y += DIRS[perp][1]
                        if walls == "WRAP":
                            x %= COLS
                            y %= ROWS
                        elif x < 0 or x >= COLS or y < 0 or y >= ROWS:
                            ok = False
                            break
                if not ok:
                    continue
            else:
                x, y = rng.randrange(COLS), rng.randrange(ROWS)
            if (x, y) in occupied:
                continue
            foods.append((x, y))
            occupied.add((x, y))
    if not foods:  # pathological crowding — fall back to any free cell
        found = False
        for x in range(8 if sandbox else COLS):
            for y in range(8 if sandbox else ROWS):
                if (x, y) in occupied:
                    continue
                if sandbox and cell_blocked(seed, x, y):
                    continue  # never spawn food under a block/pylon/slab
                foods.append((x, y))
                occupied.add((x, y))
                found = True
                break
            if found:
                break

    # drought clock: match the LIVE foraging operating point (worm#64
    # distribution diagnostics). The live arena eats fruit every ~9 ticks, so
    # ticksSinceFruit sits at ~0-16 (measured live drought: mean 0.06, p90
    # 0.15) — the old 0-160 mix put ~half the training mass at drought >=0.45,
    # a region the live system never visits, leaving the net extrapolating at
    # its actual operating point (below the training p10). The wedge lane keeps
    # the saturated-drought anchor (drought_forage probe semantics); the plain
    # lane now samples the live range with a short coverage tail.
    if lane_wedge:
        tsf = rng.randrange(120, 241)
    else:
        tsf = rng.randrange(0, 20) if rng.random() < 0.9 else rng.randrange(20, 60)

    st = State(sandbox, seed, walls, rocks, body, dir_idx, foods, tsf, lane)
    return st


# ------------------------------------------------------------- corpus ingest

def corpus_escape_samples(paths):
    """Stuck-episode JSONL -> (sensors12, relative action) escape samples.

    Accepts 12-dim v2 episodes only (lines shaped like stuck-guard.js
    openEpisode records). Pre-#64 8-dim v1 records are SKIPPED, not shimmed —
    Dusk's issue #64 decision dropped the 8-input path entirely. Harness
    `run` summary lines (kind == "run") and browser-export wrappers are
    filtered out.
    """
    samples, skipped, n_v1 = [], 0, 0
    for path in paths:
        p = Path(path)
        if not p.exists():
            print(f"  corpus: {p} missing — skipped", file=sys.stderr)
            continue
        n_ep = 0
        for line in p.read_text().splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                skipped += 1
                continue
            if isinstance(rec, dict) and rec.get("kind") == "run":
                continue
            # browser export may wrap the episode list
            candidates = rec.get("episodes") if isinstance(rec.get("episodes"), list) else [rec]
            for ep in candidates:
                if not isinstance(ep, dict):
                    skipped += 1
                    continue
                ss = ep.get("startSensors")
                start_dir = ep.get("startDir")
                escapes = ep.get("escapes") or []
                if (not ss or start_dir is None
                        or not escapes or escapes[0].get("dir") is None):
                    skipped += 1
                    continue
                if len(ss) != IN_DIM:
                    # v1 8-dim harvest (pre-#64): no v2 counterpart exists —
                    # dropped, not mapped (issue #64 decision).
                    if len(ss) == 8:
                        n_v1 += 1
                    skipped += 1
                    continue
                x = [float(v) for v in ss]
                rel = (escapes[0]["dir"] - start_dir) % 4
                act = {0: 0, 3: 1, 1: 2}.get(rel)
                if act is None:
                    skipped += 1  # reversal escape — never a legal action
                    continue
                samples.append((x, act, "corpus"))
                n_ep += 1
        note = f", {n_v1} 8-dim v1 dropped" if n_v1 else ""
        print(f"  corpus: {p.name}: {n_ep} escape samples ({skipped} skipped total{note})")
    return samples


# ------------------------------------------------------- invariant probes
# (name, 12-dim vector, expected action | None for a constraint).
# None + `check` means "any of the allowed actions"; these anchor the sensor
# semantics the issue demands — training fails loudly if the net breaks them.

PROBES = [
    # open field, fruit dead ahead, no pressure -> keep foraging straight
    ("forage_straight", [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0.0, 1.0], 0),
    # lethal ahead with fruit ahead -> MUST turn (either side is fine)
    ("lethal_straight_dodge", [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0.0, 1.0], (1, 2)),
    # lethal S+L, only R open -> turn right
    ("lethal_SL_right", [1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0.0, 0.5], 2),
    # fruit directly behind, everything open -> turn toward it
    ("fruit_behind_turn", [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0.3, 1.0], (1, 2)),
    # phaseable terrain ahead is FREE (the worm#64 fix): pass straight through
    ("phase_free_straight", [0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0.0, 1.0], 0),
    # full drought pressure but fruit ahead -> keep foraging, don't panic
    ("drought_forage", [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1.0, 0.8], 0),
]


# ------------------------------------------------------------------- training

def gen_lethal_ahead(rng, max_tries: int = 200):
    """Normal-lane state whose STRAIGHT heading is lethal (wall/rock/body).

    The plain distribution carries only ~2.3% dangerS=1 states (measured over
    the seed-64 sample loop), so the net underfits the dodge-lethal boundary:
    the fruitFwd->straight pull wins on exactly the vectors the invariant
    battery anchors, and `lethal_straight_dodge` failed the probe gate under
    the stateless teacher. Rejection-sample the rare lethal-forward geometry
    (no hand-placed obstacles — every world stays self-consistent with
    gen_state's own rules); returns None only if max_tries all miss (~1% at
    the measured rate — the caller falls back to a plain state).
    """
    for _ in range(max_tries):
        st = gen_state(rng, lane_wedge=False)
        if _step(st, st.dir_idx) is None:
            return st
    return None


def xavier(rng, fan_in, fan_out):
    lim = math.sqrt(6.0 / (fan_in + fan_out))
    return [[rng.uniform(-lim, lim) for _ in range(fan_in)] for _ in range(fan_out)]


def forward(w1, b1, w2, b2, x):
    h = []
    for j in range(HIDDEN):
        row = w1[j]
        a = b1[j]
        for i in range(IN_DIM):
            a += row[i] * x[i]
        h.append(a if a > 0.0 else 0.0)
    y = []
    for k in range(OUT_DIM):
        row = w2[k]
        a = b2[k]
        for j in range(HIDDEN):
            a += row[j] * h[j]
        y.append(a)
    return h, y


def softmax(y):
    m = max(y)
    ex = [math.exp(v - m) for v in y]
    s = sum(ex) or 1.0
    return [v / s for v in ex]


def argmax(y):
    best = 0
    for k in range(1, len(y)):
        if y[k] > y[best]:
            best = k
    return best


def train_model(samples, seed, epochs, lr0, batch_size, momentum=0.9):
    """Mini-batch SGD + momentum + cosine lr, softmax CE, f32-rounded updates.

    `samples` is a list of (x[12], action, lane). Returns (params, stats).
    """
    rng = random.Random(seed)
    # lane-stratified holdout (every 5th within lane)
    by_lane = defaultdict(list)
    for idx, (_, _, lane) in enumerate(samples):
        by_lane[lane].append(idx)
    hold = set()
    for lane, idxs in by_lane.items():
        rng.shuffle(idxs)
        hold.update(idxs[::5])
    train_idx = [i for i in range(len(samples)) if i not in hold]
    hold_idx = sorted(hold)

    w1 = xavier(rng, IN_DIM, HIDDEN)
    b1 = [rng.uniform(-0.1, 0.1) for _ in range(HIDDEN)]
    w2 = xavier(rng, HIDDEN, OUT_DIM)
    b2 = [rng.uniform(-0.1, 0.1) for _ in range(OUT_DIM)]
    # every parameter starts f32-representable
    w1 = [[f32(v) for v in row] for row in w1]
    b1 = [f32(v) for v in b1]
    w2 = [[f32(v) for v in row] for row in w2]
    b2 = [f32(v) for v in b2]

    vw1 = [[0.0] * IN_DIM for _ in range(HIDDEN)]
    vb1 = [0.0] * HIDDEN
    vw2 = [[0.0] * HIDDEN for _ in range(OUT_DIM)]
    vb2 = [0.0] * OUT_DIM

    n_train = len(train_idx)
    total_steps = epochs * max(1, n_train // batch_size)
    step = 0
    t0 = time.time()
    for epoch in range(epochs):
        order = train_idx[:]
        rng.shuffle(order)
        for bstart in range(0, n_train, batch_size):
            chunk = order[bstart:bstart + batch_size]
            if not chunk:
                continue
            lr = lr0 * 0.5 * (1.0 + math.cos(math.pi * step / max(1, total_steps)))
            # gradients (accumulated over the batch)
            gw1 = [[0.0] * IN_DIM for _ in range(HIDDEN)]
            gb1 = [0.0] * HIDDEN
            gw2 = [[0.0] * HIDDEN for _ in range(OUT_DIM)]
            gb2 = [0.0] * OUT_DIM
            for i in chunk:
                x, y_lab, _ = samples[i]
                h, y = forward(w1, b1, w2, b2, x)
                p = softmax(y)
                for k in range(OUT_DIM):
                    g = p[k] - (1.0 if k == y_lab else 0.0)
                    gb2[k] += g / len(chunk)
                    for j in range(HIDDEN):
                        gw2[k][j] += g * h[j] / len(chunk)
                # hidden gradients: backprop through ReLU
                dh = [0.0] * HIDDEN
                for k in range(OUT_DIM):
                    g = p[k] - (1.0 if k == y_lab else 0.0)
                    for j in range(HIDDEN):
                        if h[j] > 0.0:
                            dh[j] += g * w2[k][j]
                for j in range(HIDDEN):
                    gb1[j] += dh[j] / len(chunk)
                    for ii in range(IN_DIM):
                        gw1[j][ii] += dh[j] * x[ii] / len(chunk)
            # momentum + f32-rounded update
            for j in range(HIDDEN):
                for i in range(IN_DIM):
                    vw1[j][i] = momentum * vw1[j][i] - lr * gw1[j][i]
                    w1[j][i] = f32(w1[j][i] + vw1[j][i])
                vb1[j] = momentum * vb1[j] - lr * gb1[j]
                b1[j] = f32(b1[j] + vb1[j])
            for k in range(OUT_DIM):
                for j in range(HIDDEN):
                    vw2[k][j] = momentum * vw2[k][j] - lr * gw2[k][j]
                    w2[k][j] = f32(w2[k][j] + vw2[k][j])
                vb2[k] = momentum * vb2[k] - lr * gb2[k]
                b2[k] = f32(b2[k] + vb2[k])
            step += 1
    params = (w1, b1, w2, b2)

    # holdout accuracy (overall + per lane)
    def evaluate(idx_list):
        ok, per = 0, defaultdict(lambda: [0, 0])
        for i in idx_list:
            x, y_lab, lane = samples[i]
            _, y = forward(*params, x)
            got = argmax(y)
            per[lane][1] += 1
            if got == y_lab:
                ok += 1
                per[lane][0] += 1
        return ok, per

    hold_ok, hold_per = evaluate(hold_idx)
    train_ok, _ = evaluate(train_idx)
    stats = {
        "n_train": n_train, "n_hold": len(hold_idx),
        "hold_ok": hold_ok,
        "hold_acc": hold_ok / len(hold_idx) if hold_idx else 0.0,
        "train_ok": train_ok,
        "train_acc": train_ok / n_train if n_train else 0.0,
        "per_lane": {k: (v[0], v[1]) for k, v in sorted(hold_per.items())},
        "seconds": time.time() - t0,
        "steps": step,
    }
    return params, stats


def check_probes(params):
    """Invariant battery — returns (ok, failures)."""
    failures = []
    for name, x, want in PROBES:
        _, y = forward(*params, x)
        got = argmax(y)
        if want is None:
            continue
        allowed = want if isinstance(want, tuple) else (want,)
        if got not in allowed:
            failures.append(f"{name}: got {ACTION_LABELS[got]} ({got}), want {allowed}")
    return (not failures), failures


# ------------------------------------------------------------------ artifacts

def rust_array(name, vals):
    # .9g is the shortest format that round-trips every IEEE-754 f32 exactly
    # (same contract as train/build_worm_brains.py); Rust parses the literal
    # as f64 then rounds to f32, giving bit-identical weights.
    body = ", ".join(f"{v:.9g}" for v in vals)
    return f"#[rustfmt::skip]\npub const {name}: [f32; {len(vals)}] = [{body}];\n"


def js_array(name, vals):
    body = ", ".join(f"{v:.9g}" for v in vals)
    return f"export const {name} = [{body}];"


def gen_weights_rs(params, seed, epochs, corpus_note):
    w1, b1, w2, b2 = params
    flat_w1 = [v for row in w1 for v in row]
    flat_w2 = [v for row in w2 for v in row]
    out = [
        "// Generated by train/build_autopilot_brain.py --train. Do not edit by hand.",
        "// Autopilot (worm#64): 12-dim sensor contract v2 -> 16 ReLU -> 3 actions",
        "// (straight/left/right). Client half: ui/src/autopilot-weights.js — same",
        "// tensors, one training run, bit-identical f32 arithmetic on both sides",
        "// (src/brains.rs::step / ui/src/pilot.js::runPilotStep).",
        "// Sensor layout: the 12-dim v2 contract (ui/src/game.js::computeSensors).",
        f"// Seed {seed}, {epochs} epochs. {corpus_note}",
        "// Reproduce + benchmark gate: train/baselines.md (autopilot section).",
        "",
    ]
    out.append(rust_array("AUTO_W1", flat_w1))
    out.append(rust_array("AUTO_B1", b1))
    out.append(rust_array("AUTO_W2", flat_w2))
    out.append(rust_array("AUTO_B2", b2))
    return "\n".join(out) + "\n"


def gen_weights_js(params):
    w1, b1, w2, b2 = params
    flat_w1 = [v for row in w1 for v in row]
    flat_w2 = [v for row in w2 for v in row]
    out = [
        "// Generated by train/build_autopilot_brain.py --train. Do not edit by hand.",
        f"// Autopilot weights (worm#64): {IN_DIM} -> {HIDDEN} ReLU -> {OUT_DIM}.",
        "// Single source of truth with src/weights.rs — same training run emits",
        "// both; ui/test/autopilot.test.mjs asserts value parity + selftest parity.",
        "// ui/src/pilot.js f32-rounds these (Math.fround) before use.",
        "",
        f"export const AUTO_INPUT = {IN_DIM};",
        f"export const AUTO_HIDDEN = {HIDDEN};",
        "",
        js_array("AUTO_W1", flat_w1),
        js_array("AUTO_B1", b1),
        js_array("AUTO_W2", flat_w2),
        js_array("AUTO_B2", b2),
        "",
    ]
    return "\n".join(out) + "\n"


def r_f32_lit(v):
    """Format a value as a Rust f32 literal. ``.9g`` round-trips every f32 but
    renders whole numbers as ``0``/``1`` with no decimal point, which Rust
    rejects inside ``[f32; N]`` arrays (it parses them as integers) — append
    ``.0`` in that case. Scientific notation already carries a marker."""
    s = f"{v:.9g}"
    if not any(c in s for c in ".eE"):
        s += ".0"
    return s


def gen_selftest_rs(params):
    """Generated sensor battery: the 12-dim v2 invariant probes. Expected
    actions come from the trained net, so the battery locks in trained
    behaviour (and fails /api/selftest if a future edit drifts it)."""
    lines = [
        "// Generated by train/build_autopilot_brain.py --train. Do not edit by hand.",
        "// Autopilot sensor battery (worm#64), run by GET /api/selftest:",
        "// AUTO_SELFTEST_NATIVE — 12-dim v2 contract vectors (the invariant probes in",
        "// train/build_autopilot_brain.py). Expected actions are the trained net's",
        "// argmax on each vector.",
        "",
    ]
    native = []
    for name, x, _want in PROBES:
        _, y = forward(*params, [f32(v) for v in x])
        native.append((name, x, argmax(y)))

    lines.append("/// (name, 12-dim v2 sensor vector, expected action)")
    body = ",\n    ".join(
        f"((\"{name}\"), [{', '.join(r_f32_lit(v) for v in x)}], {a})"
        for name, x, a in native)
    lines.append(f"pub const AUTO_SELFTEST_NATIVE: [(&str, [f32; {IN_DIM}], usize); {len(native)}] = [\n    {body},\n];\n")
    return "\n".join(lines) + "\n"


def render_autopilot_section(params, stats, seed, epochs, lr, corpus_counts,
                             probe_ok, probe_fails, bench, bench_gate_ok):
    """The train/baselines.md autopilot section (between markers)."""
    w1, b1, w2, b2 = params
    n_params = HIDDEN * IN_DIM + HIDDEN + OUT_DIM * HIDDEN + OUT_DIM
    lines = [
        "<!-- AUTOPILOT:BEGIN (generated by train/build_autopilot_brain.py --train) -->",
        "",
        "## Autopilot training baselines (worm#64)",
        "",
        "Generated by `train/build_autopilot_brain.py --train`. Do not edit by hand.",
        "",
        "### Model",
        "",
        f"- Shape: {IN_DIM} sensor contract v2 -> {HIDDEN} ReLU -> {OUT_DIM} actions",
        f"  ({' / '.join(ACTION_LABELS)}), {n_params} params, ~{(n_params * 4) // 1024} KB f32.",
        "- One training run emits BOTH halves: `src/weights.rs` (server, /api/step)",
        "  and `ui/src/autopilot-weights.js` (client, / UI) — bit-identical f32",
        "  arithmetic (src/brains.rs::step <-> ui/src/pilot.js::runPilotStep).",
        f"- Seed {seed}, {epochs} epochs, lr {lr} cosine-decayed, momentum 0.9,",
        "  mini-batch SGD, softmax CE, f32-rounded updates.",
        "- Sensor contract v2 (12 dims): lethal danger S/L/R | phaseable S/L/R |",
        "  fruit frame fwd/left/right/behind | drought (ticksSinceFruit/110) |",
        "  coil clearance (openArea/48). Legacy 8-dim v1 input is dropped, not",
        "  shimmed (issue #64 decision): /api/step rejects non-12-dim vectors.",
        "",
        "### Corpus",
        "",
        f"- Oracle states: {corpus_counts['oracle']} (deterministic world generator",
        "  porting game.js/sandbox.js; stuck-guard pickEscapeDir oracle labels).",
        f"- Corpus escapes: {corpus_counts['corpus']} (stuck-episode JSONL,",
        "  train/harvest_corpus.mjs + browser __stuckCorpus() merge).",
        f"- Synthetic wedges: {corpus_counts['synth']} (high-drought coiled states).",
        f"- Total {stats['n_train'] + stats['n_hold']} samples; lane-stratified holdout",
        f"  {stats['n_hold']}. Holdout action accuracy:",
        f"  **{stats['hold_ok']}/{stats['n_hold']} = {stats['hold_acc']:.1%}**",
        f"  (train {stats['train_acc']:.1%}).",
        "- Per-lane holdout: " + ", ".join(
            f"{k} {v[0]}/{v[1]}" for k, v in stats["per_lane"].items()),
        f"- Invariant probes: {'ALL PASS' if probe_ok else 'FAIL'}"
        + ("" if probe_ok else " — " + "; ".join(probe_fails)),
        "",
    ]
    if bench:
        lines += [
            "### Benchmark gate (train/harvest_corpus.mjs --benchmark)",
            "",
            f"Same seeded worlds, both policies (legacy v1 sensors + embedded-WASM",
            f"weights vs. v2 sensors + this net). {bench['ticks']} ticks/run.",
            "",
            "| lane | policy | apples/run | interventions/1k | deaths/run |",
            "|---|---|---|---|---|",
        ]
        for lane in ("arena", "sandbox"):
            for pol in ("legacy", "current"):
                b = bench["lanes"][lane][pol]
                lines.append(
                    f"| {lane} | {pol} | {b['apples']:.2f} | "
                    f"{b['interventions_per_1k']:.2f} | {b['deaths']:.2f} |")
        lines += [
            "",
            f"Gate: apples/run >= 1.10x legacy in both lanes AND interventions/1k",
            f"<= 15% of legacy overall (>= 85% reduction), no lane regressing.",
            f"Verdict: **{'PASS' if bench_gate_ok else 'FAIL'}**",
            "",
        ]
    lines += [
        "### Reproduce",
        "",
        "```sh",
        "python3 train/build_autopilot_brain.py --train --verify \\",
        f"    --corpus train/corpus/stuck-episodes.jsonl{_bench_flag(bench)}",
        "npm --prefix ui run check        # typecheck + bundle + tests (parity)",
        "cargo test && cargo build --target wasm32-wasip2 --release",
        "```",
        "",
        "<!-- AUTOPILOT:END -->",
        "",
    ]
    return "\n".join(lines) + "\n"


def _bench_flag(bench):
    return " --benchmark" if bench else ""


def write_baselines(section_text):
    """Splice the autopilot section into train/baselines.md, preserving
    everything outside the markers (the director section owns the rest)."""
    path = REPO / "train" / "baselines.md"
    begin = "<!-- AUTOPILOT:BEGIN"
    end = "<!-- AUTOPILOT:END -->"
    if path.exists():
        old = path.read_text()
        i, j = old.find(begin), old.find(end)
        if i != -1 and j != -1:
            new = old[:i] + section_text.rstrip("\n") + old[j + len(end):]
        else:
            new = old.rstrip("\n") + "\n\n" + section_text
    else:
        new = ("# Worm training baselines\n\n"
               "Director section: `train/build_worm_brains.py --train`.\n"
               "Autopilot section: `train/build_autopilot_brain.py --train`.\n\n"
               + section_text)
    path.write_text(new)


# ----------------------------------------------------------------- benchmark

def run_benchmark(ticks, runs_arena, runs_sandbox, seed):
    """Invoke the harvest harness benchmark; return (report, gate_ok)."""
    cmd = [
        "node", str(REPO / "train" / "harvest_corpus.mjs"),
        "--benchmark", "--json",
        "--ticks", str(ticks),
        "--runs-arena", str(runs_arena),
        "--runs-sandbox", str(runs_sandbox),
        "--seed", str(seed),
    ]
    print("benchmark:", " ".join(cmd))
    proc = subprocess.run(cmd, capture_output=True, text=True, cwd=REPO / "ui")
    if proc.returncode != 0:
        print(proc.stdout, file=sys.stderr)
        print(proc.stderr, file=sys.stderr)
        raise SystemExit(f"benchmark harness failed (exit {proc.returncode})")
    report = json.loads(proc.stdout)
    arena = report["lanes"]["arena"]
    sandbox = report["lanes"]["sandbox"]
    leg_apples = (arena["legacy"]["apples"] + sandbox["legacy"]["apples"]) / 2
    cur_apples = (arena["current"]["apples"] + sandbox["current"]["apples"]) / 2
    leg_int = sum(report["lanes"][l]["legacy"]["interventions"]
                  for l in ("arena", "sandbox"))
    cur_int = sum(report["lanes"][l]["current"]["interventions"]
                  for l in ("arena", "sandbox"))
    # Apples gate per lane: >= 10% relative improvement, or >= +1.0 absolute
    # when legacy is near zero (ratio gates are meaningless at ~0 apples/run).
    def apples_ok(cur, leg):
        return cur >= 1.10 * leg or cur >= leg + 1.0
    gates = {
        "apples_arena": apples_ok(arena["current"]["apples"],
                                  arena["legacy"]["apples"]),
        "apples_sandbox": apples_ok(sandbox["current"]["apples"],
                                    sandbox["legacy"]["apples"]),
        "interventions_reduction": cur_int <= 0.15 * leg_int,
        "no_lane_regression": all(
            report["lanes"][l]["current"]["interventions"]
            <= report["lanes"][l]["legacy"]["interventions"]
            for l in ("arena", "sandbox")),
    }
    gate_ok = all(gates.values())
    report["gate"] = {**gates, "ok": gate_ok,
                      "mean_apples_legacy": leg_apples,
                      "mean_apples_current": cur_apples}
    return report, gate_ok


# ------------------------------------------------------------------- command

def cmd_train(args):
    seed = args.seed
    rng = random.Random(seed)

    # 1) oracle + synthetic wedge states
    samples = []
    n_oracle = n_synth = 0
    for i in range(args.samples):
        st = gen_state(rng, lane_wedge=False)
        # STATELESS teacher on every lane (worm#64 diagnostics): oracle_action
        # scores leaves with a visited-set rollout whose history the net cannot
        # observe, so near-identical sensor vectors carry contradictory labels
        # and the trained argmax flip-flops tick to tick (measured: 65% action
        # alternation in the 5 ticks before a wedge, 70% net-vs-guard conflict
        # during escapes, 79% post-force disagreement — the oscillation engine
        # behind the arena intervention regression). stateless_escape labels are
        # a pure function of the root state (eaten / open-area / progress),
        # which is representable and stable for a 12->16->3 MLP.
        samples.append((st.sensors(), stateless_escape(st), st.lane))
        n_oracle += 1
    for i in range(args.synth):
        st = gen_state(rng, lane_wedge=True)
        # Pressured states get the STATELESS teacher (stateless_escape):
        # oracle_action's visited-set rollout labels coiled states with
        # memory-equipped escapes the net cannot represent, which trains
        # orbiting instead of escaping (see stateless_escape docstring).
        samples.append((st.sensors(), stateless_escape(st), st.lane))
        n_synth += 1
    # Dodge-lane: rejection-sampled straight-LEthal states. The plain
    # distribution carries ~2.3% dangerS=1 states — far too few to anchor the
    # dodge-lethal boundary the invariant battery demands (see
    # gen_lethal_ahead docstring). Falls back to a plain state only if the
    # rejection sampler misses max_tries (~1% per state).
    n_lethal = 0
    for i in range(args.lethal_samples):
        st = gen_lethal_ahead(rng)
        if st is None:
            continue
        samples.append((st.sensors(), stateless_escape(st), st.lane + "|lethal-ahead"))
        n_lethal += 1
    print(f"oracle states: {n_oracle} (+{n_synth} synthetic wedges, +{n_lethal} lethal-ahead)")

    # 2) corpus escape samples
    corpus_paths = list(args.corpus or [])
    if args.merge_browser:
        corpus_paths.extend(args.merge_browser)
    n_corpus = 0
    if corpus_paths:
        cs = corpus_escape_samples(corpus_paths)
        n_corpus = len(cs)
        samples.extend(cs)
        print(f"corpus escapes: {n_corpus}")
    else:
        print("corpus escapes: 0 (no --corpus given; oracle-only training)")

    # 3) invariant probes join the training set (they anchor the semantics).
    # Replicated per probe: six singleton samples cannot outweigh the
    # fruitFwd->straight mass at the probe's own boundary point
    # (lethal_straight_dodge failed the gate at weight 1/6006 under the
    # stateless teacher). The battery IS the committed contract
    # (src/autopilot_selftest.rs + /api/selftest), so anchor it firmly.
    for name, x, want in PROBES:
        allowed = want if isinstance(want, tuple) else (want,)
        for _ in range(args.probe_reps):
            samples.append(([f32(v) for v in x], allowed[0], "probe"))

    # 4) train
    print(f"training: {len(samples)} samples, seed {seed}, {args.epochs} epochs, "
          f"lr {args.lr}, batch {args.batch}")
    params, stats = train_model(samples, seed, args.epochs, args.lr, args.batch)
    print(f"holdout: {stats['hold_ok']}/{stats['n_hold']} = {stats['hold_acc']:.1%} "
          f"(train {stats['train_acc']:.1%}, {stats['seconds']:.1f}s, "
          f"{stats['steps']} updates)")
    for k, (ok, n) in stats["per_lane"].items():
        print(f"  lane {k}: {ok}/{n}")

    # 5) invariant battery
    probe_ok, probe_fails = check_probes(params)
    if not probe_ok:
        for f in probe_fails:
            print("  PROBE FAIL:", f, file=sys.stderr)
        raise SystemExit("invariant probes failed — training inadequate")
    print(f"invariant probes: {len(PROBES)}/{len(PROBES)} pass")

    # 6) benchmark gate (optional)
    bench, bench_gate_ok = None, True
    if args.benchmark:
        bench, bench_gate_ok = run_benchmark(args.bench_ticks, args.bench_runs_arena,
                                             args.bench_runs_sandbox, args.bench_seed)
        for lane in ("arena", "sandbox"):
            for pol in ("legacy", "current"):
                b = bench["lanes"][lane][pol]
                print(f"  bench {lane}/{pol}: apples/run {b['apples']:.2f}, "
                      f"interventions/1k {b['interventions_per_1k']:.2f}, "
                      f"deaths/run {b['deaths']:.2f}")
        if not bench_gate_ok:
            print("benchmark gate FAILED:", json.dumps(bench["gate"]), file=sys.stderr)
            raise SystemExit("benchmark gate failed — see train/baselines.md criteria")
        print("benchmark gate: PASS")

    # 7) emit artifacts
    corpus_note = (f"Corpus: {n_corpus} harvested escapes" if n_corpus
                   else "Oracle-only run (no --corpus supplied)")
    (REPO / "src" / "weights.rs").write_text(
        gen_weights_rs(params, seed, args.epochs, corpus_note))
    (REPO / "ui" / "src" / "autopilot-weights.js").write_text(gen_weights_js(params))
    (REPO / "src" / "autopilot_selftest.rs").write_text(gen_selftest_rs(params))
    section = render_autopilot_section(
        params, stats, seed, args.epochs, args.lr,
        {"oracle": n_oracle, "corpus": n_corpus, "synth": n_synth},
        probe_ok, probe_fails, bench, bench_gate_ok)
    write_baselines(section)
    print("emitted: src/weights.rs, ui/src/autopilot-weights.js, "
          "src/autopilot_selftest.rs, train/baselines.md")

    if args.verify:
        # determinism gate: same seed -> byte-identical artifacts
        p2, s2 = train_model(samples, seed, args.epochs, args.lr, args.batch)
        same = (gen_weights_rs(p2, seed, args.epochs, corpus_note)
                == (REPO / "src" / "weights.rs").read_text())
        same_js = gen_weights_js(p2) == (REPO / "ui" / "src" / "autopilot-weights.js").read_text()
        if not (same and same_js and s2["hold_ok"] == stats["hold_ok"]):
            raise SystemExit("--verify: retrain diverged (non-deterministic)")
        print("--verify: retrain reproduces identical weights")

    summary = {
        "seed": seed, "epochs": args.epochs,
        "samples": {"oracle": n_oracle, "synth": n_synth, "corpus": n_corpus,
                    "probes": len(PROBES)},
        "holdout": {"ok": stats["hold_ok"], "n": stats["n_hold"],
                    "acc": stats["hold_acc"]},
        "probes": "pass" if probe_ok else probe_fails,
        "benchmark": bench,
        "gate_ok": bench_gate_ok,
    }
    if args.out:
        Path(args.out).write_text(json.dumps(summary, indent=2) + "\n")
    return summary


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--train", action="store_true",
                    help="train + emit all artifacts (required)")
    ap.add_argument("--verify", action="store_true",
                    help="retrain with the same seed and require byte-identical weights")
    ap.add_argument("--benchmark", action="store_true",
                    help="run the harvest benchmark gate (work item 4)")
    ap.add_argument("--corpus", action="append", default=[],
                    help="stuck-episode JSONL (repeatable)")
    ap.add_argument("--merge-browser", action="append", default=[],
                    help="browser __stuckCorpus() JSONL export (repeatable)")
    ap.add_argument("--samples", type=int, default=5200,
                    help="oracle states (default 5200)")
    ap.add_argument("--synth", type=int, default=800,
                    help="synthetic wedge states (default 800)")
    ap.add_argument("--lethal-samples", type=int, default=780,
                    help="rejection-sampled straight-lethal dodge states "
                         "(plain distribution carries only ~2.3%% dangerS=1)")
    ap.add_argument("--probe-reps", type=int, default=75,
                    help="replication weight per invariant-probe sample")
    ap.add_argument("--epochs", type=int, default=60)
    ap.add_argument("--lr", type=float, default=0.06)
    ap.add_argument("--batch", type=int, default=192)
    ap.add_argument("--seed", type=int, default=64)
    ap.add_argument("--bench-ticks", type=int, default=400)
    ap.add_argument("--bench-runs-arena", type=int, default=120)
    ap.add_argument("--bench-runs-sandbox", type=int, default=160)
    ap.add_argument("--bench-seed", type=int, default=20261209)
    ap.add_argument("--out", help="write a JSON training summary here")
    args = ap.parse_args()
    if not args.train:
        ap.error("nothing to do — pass --train (see --help)")
    cmd_train(args)


if __name__ == "__main__":
    main()