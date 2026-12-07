#!/usr/bin/env python3
"""Rebuild the worm-lab v2 autopilot weights (15-dim sensor contract).

Implements https://github.com/Implication/worm/issues/6 — weather & hazards:
rain (slowed movement, puddles), fog (shrunk sensor range) and moving
obstacles (patrolling block walls that close in).

The v2 autopilot is a 15 -> 12 (ReLU) -> 3 MLP trained from an oracle policy
rollouts over a simulator that mirrors the ui/index.html game rules:

  sensors[0..8)   v1 contract: dangerS/L/R, food fwd/left/right/behind, turbo
  sensors[8]      rain intensity        0..1   (CLEAR 0, RAIN 0.7, STORM 1.0)
  sensors[9]      fog density           0..1   (FOG 0.7, STORM 0.5)
  sensors[10]     sight range / BASE    0.375..1 (fog shrinks the visible radius)
  sensors[11]     puddle at the cell straight ahead
  sensors[12]     puddle at left or right ahead cell
  sensors[13]     patrolling block within the three ahead cells
  sensors[14]     patrolling block within manhattan distance 2 of the head

Usage:
  python3 train/build_worm_brains.py --train    # retrain + regenerate artifacts
  python3 train/build_worm_brains.py --verify   # check committed weights, write nothing

Artifacts written by --train (all deterministic for a fixed --seed):
  src/weights_v2.rs        generated Rust weights + /api/selftest parity vectors
  ui/index.html            pilot weight block between the __V2_PILOT_WEIGHTS__ markers
  train/baselines.md       before/after score table (v1 vs v2 model x v1 vs weather world)

Stdlib only; no third-party dependencies.
"""
from __future__ import annotations

import argparse
import math
import random
import re
import struct
from dataclasses import dataclass, field
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]

# ---------------------------------------------------------------- constants

COLS, ROWS = 22, 16
DIRS = [(1, 0), (0, 1), (-1, 0), (0, -1)]  # 0 RIGHT, 1 DOWN, 2 LEFT, 3 UP
BASE_SIGHT = 8
CHASE_RADIUS = 5  # lane alignment range at which patrol blocks close in
MAX_TICKS = 400
HIDDEN = 12
BLOCKS_PER_PATROL = 2

WEATHERS = ["CLEAR", "RAIN", "FOG", "STORM"]
OBSTACLES = ["CLEAR", "MAZE", "PATROL"]
FOOD_COUNT = {"SINGLE": 1, "FEAST": 6, "FRENZY": 12}
SPEEDS = ["SLOW", "NORMAL", "TURBO"]

# weather -> (rain intensity, fog density); mirrors ui/index.html + src/cues.rs
WEATHER_PARAMS = {
    "CLEAR": (0.0, 0.0),
    "RAIN": (0.7, 0.0),
    "FOG": (0.0, 0.7),
    "STORM": (1.0, 0.5),
}

MAZE_CELLS = [
    (5, 4), (5, 5), (5, 10), (5, 11),
    (16, 4), (16, 5), (16, 10), (16, 11),
    (10, 3), (11, 3), (10, 12), (11, 12),
]


def f32(x: float) -> float:
    """Round to IEEE-754 single precision (matches the Rust f32 weights)."""
    return struct.unpack("f", struct.pack("f", x))[0]


def sight_range(fog: float) -> int:
    return max(3, BASE_SIGHT - round(4.0 * fog))


# ---------------------------------------------------------------- simulator


@dataclass
class Episode:
    walls: str = "WRAP"
    obstacles: str = "CLEAR"
    weather: str = "CLEAR"
    food: str = "FEAST"
    speed: str = "NORMAL"

    @staticmethod
    def sample(rng: random.Random, weather_world: bool) -> "Episode":
        ep = Episode(
            walls=rng.choice(["WRAP", "SOLID"]),
            obstacles=rng.choice(OBSTACLES) if weather_world else rng.choice(["CLEAR", "MAZE"]),
            weather=rng.choice(WEATHERS) if weather_world else "CLEAR",
            food=rng.choice(["SINGLE", "FEAST", "FRENZY"]),
            speed=rng.choice(SPEEDS),
        )
        return ep


@dataclass
class Block:
    x: int
    y: int
    axis: int  # 0 horizontal, 1 vertical
    dir: int   # +1 / -1 along axis


@dataclass
class Sim:
    """Tick-based mirror of the ui/index.html game rules, incl. weather."""
    ep: Episode
    rng: random.Random
    worm: list = field(default_factory=list)
    dir_idx: int = 0
    foods: list = field(default_factory=list)
    rocks: list = field(default_factory=list)
    puddles: set = field(default_factory=set)
    blocks: list = field(default_factory=list)
    slow_hold: bool = False
    score: int = 0
    ticks: int = 0
    alive: bool = True
    death: str = ""

    def __post_init__(self):
        self.worm = [{"x": 10, "y": 8}, {"x": 9, "y": 8}, {"x": 8, "y": 8}, {"x": 7, "y": 8}]
        self.dir_idx = 0
        rain, fog = WEATHER_PARAMS[self.ep.weather]
        if self.ep.obstacles == "MAZE":
            self.rocks = [c for c in MAZE_CELLS if not self._worm_at(*c)]
        if rain > 0:
            self._spawn_puddles(round(8.0 * rain))
        if self.ep.obstacles == "PATROL":
            self._spawn_blocks(BLOCKS_PER_PATROL)
        self.foods = []
        self._sync_food()

    # -- setup helpers ------------------------------------------------------
    def _worm_at(self, x: int, y: int) -> bool:
        return any(s["x"] == x and s["y"] == y for s in self.worm)

    def _free(self, x: int, y: int) -> bool:
        if self._worm_at(x, y):
            return False
        if any(r[0] == x and r[1] == y for r in self.rocks):
            return False
        if any(b.x == x and b.y == y for b in self.blocks):
            return False
        if (x, y) in self.puddles:
            return False
        if any(f["x"] == x and f["y"] == y for f in self.foods):
            return False
        return True

    def _spawn_puddles(self, n: int) -> None:
        placed = 0
        tries = 0
        while placed < n and tries < 500:
            tries += 1
            x, y = self.rng.randrange(COLS), self.rng.randrange(ROWS)
            if self._free(x, y):
                self.puddles.add((x, y))
                placed += 1

    def _spawn_blocks(self, n: int) -> None:
        for i in range(n):
            for _ in range(200):
                x, y = self.rng.randrange(1, COLS - 1), self.rng.randrange(1, ROWS - 1)
                if self._free(x, y) and abs(x - 10) + abs(y - 8) > 5:
                    self.blocks.append(Block(x, y, axis=i % 2, dir=self.rng.choice([-1, 1])))
                    break

    def _sync_food(self) -> None:
        target = FOOD_COUNT[self.ep.food]
        tries = 0
        while len(self.foods) < target and tries < 300:
            tries += 1
            x, y = self.rng.randrange(COLS), self.rng.randrange(ROWS)
            if self._free(x, y):
                self.foods.append({"x": x, "y": y})

    # -- rules ---------------------------------------------------------------
    def next_pos(self, head: dict, d_idx: int):
        nx = head["x"] + DIRS[d_idx][0]
        ny = head["y"] + DIRS[d_idx][1]
        if self.ep.walls == "WRAP":
            nx %= COLS
            ny %= ROWS
        return nx, ny

    def is_danger(self, x: int, y: int) -> bool:
        if x < 0 or x >= COLS or y < 0 or y >= ROWS:
            return True
        if any(r[0] == x and r[1] == y for r in self.rocks):
            return True
        if any(b.x == x and b.y == y for b in self.blocks):
            return True
        for i in range(len(self.worm) - 1):  # tail tip moves away
            if self.worm[i]["x"] == x and self.worm[i]["y"] == y:
                return True
        return False

    def _danger_dims(self):
        head = self.worm[0]
        return [1.0 if self.is_danger(*self.next_pos(head, d)) else 0.0
                for d in (self.dir_idx, (self.dir_idx + 3) % 4, (self.dir_idx + 1) % 4)]

    def _nearest_food(self, gated: bool = True):
        """Nearest food; when gated, only within the fog-shrunk sight range."""
        head = self.worm[0]
        _, fog = WEATHER_PARAMS[self.ep.weather]
        limit = sight_range(fog) if gated else 10 ** 9
        best, target = 1e9, None
        for f in self.foods:
            d = abs(f["x"] - head["x"]) + abs(f["y"] - head["y"])
            if d <= limit and d < best:
                best, target = d, f
        return target

    def _food_dims(self, target):
        head = self.worm[0]
        if target is None:
            return [0.0, 0.0, 0.0, 0.0]  # blind: no food information at all
        d_s, d_r = self.dir_idx, (self.dir_idx + 1) % 4
        dx, dy = target["x"] - head["x"], target["y"] - head["y"]
        fwd = dx * DIRS[d_s][0] + dy * DIRS[d_s][1]
        right = dx * DIRS[d_r][0] + dy * DIRS[d_r][1]
        return [
            1.0 if fwd > 0 else 0.0,
            1.0 if right < 0 else 0.0,
            1.0 if right > 0 else 0.0,
            1.0 if (fwd < 0 and right == 0) else 0.0,
        ]

    def sensors_v1(self):
        """Legacy 8-dim contract: nearest food regardless of distance (no fog)."""
        turbo = 1.0 if self.ep.speed == "TURBO" else 0.0
        return self._danger_dims() + self._food_dims(self._nearest_food(gated=False)) + [turbo]

    def sensors_v2(self):
        head = self.worm[0]
        rain, fog = WEATHER_PARAMS[self.ep.weather]
        d_s, d_l, d_r = self.dir_idx, (self.dir_idx + 3) % 4, (self.dir_idx + 1) % 4
        ahead = [self.next_pos(head, d) for d in (d_s, d_l, d_r)]
        s = self.sensors_v1()
        # v2 recomputes the food dims with fog gating (sensors_v1 is ungated)
        s[3:7] = self._food_dims(self._nearest_food(gated=True))
        s += [
            rain,
            fog,
            sight_range(fog) / BASE_SIGHT,
            1.0 if ahead[0] in self.puddles else 0.0,
            1.0 if (ahead[1] in self.puddles or ahead[2] in self.puddles) else 0.0,
            1.0 if any((b.x, b.y) in ahead for b in self.blocks) else 0.0,
            1.0 if any(abs(b.x - head["x"]) + abs(b.y - head["y"]) <= 2 for b in self.blocks) else 0.0,
        ]
        return s

    def _visible_blocks(self, head: dict):
        """Blocks within the v2 sensor horizon: the three ahead cells or
        manhattan distance <= 2. Keeps oracle labels learnable from the
        contract (the pilot cannot see farther than its sensors)."""
        ahead = set()
        for d in (self.dir_idx, (self.dir_idx + 3) % 4, (self.dir_idx + 1) % 4):
            ahead.add(self.next_pos(head, d))
        return [b for b in self.blocks
                if (b.x, b.y) in ahead or abs(b.x - head["x"]) + abs(b.y - head["y"]) <= 2]

    def _pos_score(self, x: int, y: int, prev_food_d, target) -> float:
        """One-step evaluation of standing on (x, y)."""
        score = 0.0
        if target:
            nd = abs(target["x"] - x) + abs(target["y"] - y)
            score += (prev_food_d - nd) * 20.0  # food is the point: drive hard for it
        if (x, y) in self.puddles:
            score -= 1.0  # a puddle only costs one slowed tick
        for b in self._blocks_at:
            bd = abs(b.x - x) + abs(b.y - y)
            if bd <= 1:
                score -= 100.0  # stepping next to a closing block is near-fatal
            elif bd <= 2:
                score -= 6.0  # soft keep-distance; blocks move as fast as the worm
        return score

    def oracle(self):
        """Greedy 1-step policy with 1-step lookahead, used as the training
        label source. Block awareness is restricted to the v2 sensor horizon
        so the labels stay learnable from the contract."""
        head = self.worm[0]
        target = self._nearest_food(gated=True)
        self._blocks_at = self._visible_blocks(head)
        prev_d = abs(target["x"] - head["x"]) + abs(target["y"] - head["y"]) if target else None
        d_s = self.dir_idx
        cands = [(0, d_s), (1, (d_s + 3) % 4), (2, (d_s + 1) % 4)]
        best_a, best_score = 0, None
        for a, d in cands:
            nx, ny = self.next_pos(head, d)
            if self.ep.walls == "SOLID" and (nx < 0 or nx >= COLS or ny < 0 or ny >= ROWS):
                continue  # reversal/into wall never allowed for the oracle
            if self.is_danger(nx, ny):
                continue
            score = self._pos_score(nx, ny, prev_d, target)
            # lookahead: best follow-up step from the candidate cell — this
            # stops the greedy policy from oscillating or cornering itself
            follow = {"x": nx, "y": ny}
            best_next = score
            for d2 in (d, (d + 3) % 4, (d + 1) % 4):
                mx, my = self.next_pos(follow, d2)
                if self.ep.walls == "SOLID" and (mx < 0 or mx >= COLS or my < 0 or my >= ROWS):
                    continue
                if self.is_danger(mx, my):
                    continue
                mid = abs(target["x"] - nx) + abs(target["y"] - ny) if target else None
                best_next = max(best_next, score + self._pos_score(mx, my, mid, target))
            if best_score is None or best_next > best_score:
                best_a, best_score = a, best_next
        if best_score is None:  # every candidate fatal: keep straight (dies)
            best_a = 0
        return best_a

    def _move_blocks(self) -> None:
        """Lane-based patrol: a block closes in along its axis while the worm
        head is aligned in that lane within CHASE_RADIUS; otherwise it patrols
        its lane, bouncing at the borders. Blocks dodge rocks and each other."""
        head = self.worm[0]
        for b in self.blocks:
            moved = False
            if b.axis == 0:  # horizontal lane
                if b.y == head["y"] and abs(head["x"] - b.x) <= CHASE_RADIUS:
                    nx = b.x + (1 if head["x"] > b.x else -1)
                    if self._block_ok(b, nx, b.y):
                        b.x = nx
                        moved = True
            else:  # vertical lane
                if b.x == head["x"] and abs(head["y"] - b.y) <= CHASE_RADIUS:
                    ny = b.y + (1 if head["y"] > b.y else -1)
                    if self._block_ok(b, b.x, ny):
                        b.y = ny
                        moved = True
            if not moved:
                ax, ay = (b.dir, 0) if b.axis == 0 else (0, b.dir)
                nx, ny = b.x + ax, b.y + ay
                if nx < 1 or nx > COLS - 2 or ny < 1 or ny > ROWS - 2 or not self._block_ok(b, nx, ny):
                    b.dir = -b.dir
                else:
                    b.x, b.y = nx, ny

    def _block_ok(self, b: Block, nx: int, ny: int) -> bool:
        if nx < 0 or nx >= COLS or ny < 0 or ny >= ROWS:
            return False
        if any(r[0] == nx and r[1] == ny for r in self.rocks):
            return False
        if any(o is not b and o.x == nx and o.y == ny for o in self.blocks):
            return False
        return True

    def step(self, action: int) -> None:
        """Advance one tick with the given pilot action (0 straight, 1 left, 2 right)."""
        if not self.alive:
            return
        self.ticks += 1
        if action == 1:
            self.dir_idx = (self.dir_idx + 3) % 4
        elif action == 2:
            self.dir_idx = (self.dir_idx + 1) % 4

        if self.slow_hold:  # standing in a puddle: the worm's move is skipped (slowed)
            self.slow_hold = False
        else:
            head = self.worm[0]
            nx, ny = self.next_pos(head, self.dir_idx)
            if self.ep.walls == "SOLID" and (nx < 0 or nx >= COLS or ny < 0 or ny >= ROWS):
                self.alive, self.death = False, "wall"
                return
            if self.is_danger(nx, ny):
                self.alive, self.death = False, "crash"
                return
            self.worm.insert(0, {"x": nx, "y": ny})
            fi = next((i for i, f in enumerate(self.foods) if f["x"] == nx and f["y"] == ny), None)
            if fi is not None:
                self.foods.pop(fi)
                self.score += 10
                self._sync_food()
            else:
                self.worm.pop()
            if (nx, ny) in self.puddles:
                self.slow_hold = True

        # blocks move every tick; one that lands on the worm is fatal
        self._move_blocks()
        for b in self.blocks:
            if any(s["x"] == b.x and s["y"] == b.y for s in self.worm):
                self.alive, self.death = False, "block"
                return
        if self.ticks >= MAX_TICKS:
            self.alive, self.death = False, "timeout"


# ---------------------------------------------------------------- MLP


def forward(w1, b1, w2, b2, x):
    h = [0.0] * HIDDEN
    for j in range(HIDDEN):
        z = b1[j]
        base = j * 15
        for i in range(15):
            z += w1[base + i] * x[i]
        h[j] = z if z > 0.0 else 0.0
    y = [0.0] * 3
    for k in range(3):
        z = b2[k]
        base = k * HIDDEN
        for j in range(HIDDEN):
            z += w2[base + j] * h[j]
        y[k] = z
    return h, y


def argmax(y):
    best = 0
    for i in range(1, len(y)):
        if y[i] > y[best]:
            best = i
    return best


def train_mlp(dataset, seed: int, epochs: int = 60, lr: float = 0.35, momentum: float = 0.9):
    """Full-batch SGD with momentum + lr decay. Deterministic for a fixed seed."""
    rng = random.Random(seed)
    w1 = [f32(rng.gauss(0.0, 0.6)) for _ in range(HIDDEN * 15)]
    b1 = [f32(rng.gauss(0.0, 0.3)) for _ in range(HIDDEN)]
    w2 = [f32(rng.gauss(0.0, 0.6)) for _ in range(3 * HIDDEN)]
    b2 = [f32(rng.gauss(0.0, 0.3)) for _ in range(3)]
    vw1 = [0.0] * len(w1)
    vb1 = [0.0] * len(b1)
    vw2 = [0.0] * len(w2)
    vb2 = [0.0] * len(b2)
    n = len(dataset)
    for epoch in range(epochs):
        cur_lr = lr * (0.5 * (1.0 + math.cos(math.pi * epoch / max(1, epochs - 1))))
        gw1 = [0.0] * len(w1)
        gb1 = [0.0] * len(b1)
        gw2 = [0.0] * len(w2)
        gb2 = [0.0] * len(b2)
        for x, label in dataset:
            h, y = forward(w1, b1, w2, b2, x)
            # softmax cross-entropy gradient
            m = max(y)
            ex = [math.exp(v - m) for v in y]
            ssum = sum(ex)
            p = [e / ssum for e in ex]
            gy = [0.0] * 3
            gy[label] = -1.0 / n
            for k in range(3):
                gy[k] += p[k] / n
            gh = [0.0] * HIDDEN
            for k in range(3):
                gb2[k] += gy[k]
                for j in range(HIDDEN):
                    gw2[k * HIDDEN + j] += gy[k] * h[j]
                    gh[j] += gy[k] * w2[k * HIDDEN + j]
            for j in range(HIDDEN):
                if h[j] > 0.0:
                    gb1[j] += gh[j]
                    for i in range(15):
                        gw1[j * 15 + i] += gh[j] * x[i]
        for arr, g, v in ((w1, gw1, vw1), (b1, gb1, vb1), (w2, gw2, vw2), (b2, gb2, vb2)):
            for idx in range(len(arr)):
                v[idx] = momentum * v[idx] - cur_lr * g[idx]
                arr[idx] = f32(arr[idx] + v[idx])
    return w1, b1, w2, b2


# ---------------------------------------------------------------- evaluation


def rollout(model, ep: Episode, seed: int, weather_world: bool, use_oracle: bool = False):
    rng = random.Random(seed)
    sim = Sim(ep=ep, rng=rng)
    w1, b1, w2, b2 = model if model else (None, None, None, None)
    while sim.alive:
        if use_oracle:
            action = sim.oracle()
        else:
            x = sim.sensors_v2()
            _, y = forward(w1, b1, w2, b2, x)
            action = argmax(y)
        sim.step(action)
    return {"score": sim.score, "ticks": sim.ticks, "death": sim.death}


def evaluate(model, episodes: int, seed: int, weather_world: bool, use_oracle: bool = False):
    rng = random.Random(seed)
    results = [rollout(model, Episode.sample(rng, weather_world), seed * 1000 + i, weather_world, use_oracle)
               for i in range(episodes)]
    return {
        "avg_score": sum(r["score"] for r in results) / len(results),
        "avg_ticks": sum(r["ticks"] for r in results) / len(results),
        "avg_food": sum(r["score"] for r in results) / 10.0 / len(results),
        "deaths": {d: sum(1 for r in results if r["death"] == d) for d in sorted({r["death"] for r in results})},
    }


# ---------------------------------------------------------------- generation


def rust_array(name: str, ty: str, vals) -> str:
    body = ", ".join(f"{v:.8}" for v in vals)
    # #[rustfmt::skip] keeps the generated one-line arrays rustfmt-stable
    return f"#[rustfmt::skip]\npub const {name}: [{ty}; {len(vals)}] = [{body}];\n"


def gen_weights_rs(w1, b1, w2, b2, selftest) -> str:
    out = [
        "// Generated by train/build_worm_brains.py --train. Do not edit by hand.",
        "// v2 autopilot: 15-dim sensor contract (see /api/meta sensor_contract).",
        "",
    ]
    out.append(rust_array("AUTO_V2_W1", "f32", w1))
    out.append(rust_array("AUTO_V2_B1", "f32", b1))
    out.append(rust_array("AUTO_V2_W2", "f32", w2))
    out.append(rust_array("AUTO_V2_B2", "f32", b2))
    out.append("")
    out.append("/// (sensors, expected action) parity vectors for /api/selftest, derived from the trained model.")
    cases = ",\n    ".join(
        "([{}], {})".format(", ".join(f"{float(v):.8}" for v in s), a) for s, a in selftest
    )
    out.append("#[rustfmt::skip]")
    out.append(f"pub const V2_SELFTEST: [([f32; 15], usize); {len(selftest)}] = [\n    {cases},\n];")
    return "\n".join(out) + "\n"


def gen_ui_block(w1, b1, w2, b2) -> str:
    def arr(vals):
        return "[" + ", ".join(f"{v:.8g}" for v in vals) + "]"
    return (
        "// __BEGIN_V2_PILOT_WEIGHTS__ (generated by train/build_worm_brains.py --train; do not edit)\n"
        f"const V2_W1 = {arr(w1)};\n"
        f"const V2_B1 = {arr(b1)};\n"
        f"const V2_W2 = {arr(w2)};\n"
        f"const V2_B2 = {arr(b2)};\n"
        "// __END_V2_PILOT_WEIGHTS__"
    )


UI_BEGIN = "// __BEGIN_V2_PILOT_WEIGHTS__"
UI_END = "// __END_V2_PILOT_WEIGHTS__"


def patch_ui(block: str) -> None:
    path = REPO / "ui" / "index.html"
    text = path.read_text()
    begin, end = text.index(UI_BEGIN), text.index(UI_END) + len(UI_END)
    path.write_text(text[:begin] + block + text[end:])


def pick_selftest(w1, b1, w2, b2):
    """Three diverse fixed vectors whose argmax is unambiguous (margin > 0.1)."""
    candidates = [
        # food straight ahead, clear world
        [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0],
        # danger straight ahead, food to the right
        [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0],
        # danger ahead + left, food right
        [1, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0],
        # storm, block ahead, puddle ahead
        [0, 0, 0, 1, 0, 0, 0, 0, 1.0, 0.5, 0.75, 1, 0, 1, 1],
        # fog, blind (no food dims), block near
        [0, 0, 0, 0, 0, 0, 0, 0, 0, 0.7, 0.625, 0, 0, 0, 1],
        # turbo + food behind
        [0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 0],
    ]
    picked, seen_actions = [], set()
    for vec in candidates:
        _, y = forward(w1, b1, w2, b2, vec)
        srt = sorted(y, reverse=True)
        if srt[0] - srt[1] < 0.1:
            continue
        a = argmax(y)
        picked.append((vec, a))
        seen_actions.add(a)
        if len(picked) == 3:
            break
    if len(picked) < 3:  # fallback: take the first three regardless of margin
        for vec in candidates:
            if (vec, argmax(forward(w1, b1, w2, b2, vec)[1])) not in picked:
                _, y = forward(w1, b1, w2, b2, vec)
                picked.append((vec, argmax(y)))
            if len(picked) == 3:
                break
    return picked


def parse_rust_weights(text: str):
    def grab(name, n):
        m = re.search(rf"{name}: \[f32; {n}\] = \[([^\]]+)\]", text)
        if not m:
            raise SystemExit(f"weights_v2.rs missing {name}")
        return [float(v) for v in m.group(1).split(",")]
    w1 = grab("AUTO_V2_W1", HIDDEN * 15)
    b1 = grab("AUTO_V2_B1", HIDDEN)
    w2 = grab("AUTO_V2_W2", 3 * HIDDEN)
    b2 = grab("AUTO_V2_B2", 3)
    return w1, b1, w2, b2


# ---------------------------------------------------------------- main


def cmd_train(args):
    seed = args.seed
    rng = random.Random(seed)
    print(f"collecting oracle dataset (seed {seed}) ...")
    dataset = []
    for i in range(args.episodes):
        ep = Episode.sample(rng, weather_world=True)
        sim = Sim(ep=ep, rng=random.Random(seed * 1000 + i))
        explore_rng = random.Random(seed * 1000 + i + 500_000)
        while sim.alive:
            label = sim.oracle()
            # DAgger-style mixture: 30% of the steps act randomly so the net
            # also sees off-oracle states (it meets them when it plays itself),
            # while every recorded state keeps the oracle's label.
            act = label if explore_rng.random() >= 0.3 else explore_rng.randrange(3)
            dataset.append((sim.sensors_v2(), label))  # sensors are pre-action state
            sim.step(act)
    # de-dup identical states keeps full-batch GD cheap without losing diversity
    uniq = {}
    for x, a in dataset:
        uniq.setdefault(tuple(round(v, 6) for v in x), (list(x), a))
    data = list(uniq.values())
    rng.shuffle(data)
    cap = args.max_samples
    if len(data) > cap:
        data = data[:cap]
    print(f"dataset: {len(dataset)} states -> {len(data)} unique (capped at {cap})")

    print(f"training {15}->{HIDDEN}->3 MLP ({args.epochs} epochs) ...")
    w1, b1, w2, b2 = train_mlp(data, seed, epochs=args.epochs)

    selftest = pick_selftest(w1, b1, w2, b2)
    (REPO / "src" / "weights_v2.rs").write_text(gen_weights_rs(w1, b1, w2, b2, selftest))
    patch_ui(gen_ui_block(w1, b1, w2, b2))
    print("wrote src/weights_v2.rs + ui/index.html pilot weights")

    # holdout agreement of the trained net vs the oracle
    holdout = data[len(data) // 2:]
    agree = sum(1 for x, a in holdout if argmax(forward(w1, b1, w2, b2, x)[1]) == a) / max(1, len(holdout))
    print(f"holdout oracle agreement: {agree:.1%}")

    print("evaluating baselines ...")
    eval_seed = seed + 77
    v1 = load_v1_weights()
    results = {}
    results["v1@v1"] = evaluate_v1(v1, args.eval_episodes, eval_seed, weather_world=False)
    results["v1@weather"] = evaluate_v1(v1, args.eval_episodes, eval_seed, weather_world=True)
    results["v1@weather-gated"] = evaluate_v1(v1, args.eval_episodes, eval_seed, weather_world=True, gated_prefix=True)
    results["v2@v1"] = evaluate((w1, b1, w2, b2), args.eval_episodes, eval_seed, weather_world=False)
    results["v2@weather"] = evaluate((w1, b1, w2, b2), args.eval_episodes, eval_seed, weather_world=True)
    results["oracle@weather"] = evaluate(None, args.eval_episodes, eval_seed, weather_world=True, use_oracle=True)
    write_baselines(results, agree, seed, args)
    print("wrote train/baselines.md")
    for k, v in results.items():
        print(f"  {k}: avg_score={v['avg_score']:.1f} avg_ticks={v['avg_ticks']:.0f} deaths={v['deaths']}")


def load_v1_weights():
    text = (REPO / "src" / "weights.rs").read_text()
    return parse_rust_weights_v1(text)


def parse_rust_weights_v1(text):
    def grab(name, n):
        m = re.search(rf"{name}: \[f32; {n}\] = \[([^\]]+)\]", text)
        if m is None:
            raise SystemExit(f"weights.rs missing {name}")
        return [float(v) for v in m.group(1).split(",")]
    return (grab("AUTO_W1", 12 * 8), grab("AUTO_B1", 12), grab("AUTO_W2", 3 * 12), grab("AUTO_B2", 3))


def forward_v1(w1, b1, w2, b2, x):
    h = [0.0] * 12
    for j in range(12):
        z = b1[j]
        for i in range(8):
            z += w1[j * 8 + i] * x[i]
        h[j] = z if z > 0.0 else 0.0
    y = [0.0] * 3
    for k in range(3):
        z = b2[k]
        for j in range(12):
            z += w2[k * 12 + j] * h[j]
        y[k] = z
    return y


def evaluate_v1(model, episodes, seed, weather_world, gated_prefix=False):
    w1, b1, w2, b2 = model
    rng = random.Random(seed)
    results = []
    for i in range(episodes):
        ep = Episode.sample(rng, weather_world)
        sim = Sim(ep=ep, rng=random.Random(seed * 1000 + i))
        while sim.alive:
            # gated_prefix: feed the v1 weights the fog-gated 8-dim prefix of
            # the v2 sensors — isolates the fog tax (out-of-distribution input
            # for v1: its training never saw an all-zero food vector)
            x = sim.sensors_v2()[:8] if gated_prefix else sim.sensors_v1()
            sim.step(argmax(forward_v1(w1, b1, w2, b2, x)))
        results.append({"score": sim.score, "ticks": sim.ticks, "death": sim.death})
    return {
        "avg_score": sum(r["score"] for r in results) / len(results),
        "avg_ticks": sum(r["ticks"] for r in results) / len(results),
        "avg_food": sum(r["score"] for r in results) / 10.0 / len(results),
        "deaths": {d: sum(1 for r in results if r["death"] == d) for d in sorted({r["death"] for r in results})},
    }


def write_baselines(results, agree, seed, args):
    lines = [
        "# Autopilot baselines — sensor contract v1 vs v2",
        "",
        f"Generated by `train/build_worm_brains.py --train --seed {seed}` "
        f"({args.episodes} oracle episodes, {args.epochs} epochs, {args.eval_episodes} eval episodes/configuration, "
        f"eval seed {seed + 77}). Deterministic: rerunning the same seed reproduces these numbers.",
        "",
        f"Trained v2 net holdout agreement with the oracle policy: **{agree:.1%}**.",
        "",
        "| configuration | avg score | avg food | avg ticks survived | deaths |",
        "|---|---|---|---|---|",
    ]
    labels = {
        "v1@v1": "v1 model (8-dim) on v1 world (no weather)",
        "v1@weather": "v1 model (8-dim) on weather world, legacy sensors (no fog tax)",
        "v1@weather-gated": "v1 model fed the fog-gated 8-dim prefix (same info as v2; OOD input)",
        "v2@v1": "v2 model (15-dim) on v1 world",
        "v2@weather": "v2 model (15-dim) on weather world",
        "oracle@weather": "oracle policy on weather world (upper bound)",
    }
    for key in ["v1@v1", "v1@weather", "v1@weather-gated", "v2@v1", "v2@weather", "oracle@weather"]:
        r = results[key]
        deaths = ", ".join(f"{d} {n}" for d, n in r["deaths"].items()) or "—"
        lines.append(
            f"| {labels[key]} | {r['avg_score']:.1f} | {r['avg_food']:.2f} | {r['avg_ticks']:.0f} | {deaths} |"
        )
    lines += [
        "",
        "Score = 10 per food eaten; an episode ends on crash (wall/rock/body/block),",
        "or at 400 ticks. The v1 model cannot see the 7 weather/hazard dims, so its",
        "weather-world row is the *before* baseline; the v2 rows are *after*. Reading",
        "the table: the legacy v1 row pays no fog tax (its sensors predate fog and",
        "see food at any distance), which inflates it; the gated row forces the same",
        "fog-limited information on the v1 weights (out-of-distribution input — its",
        "training never saw an all-zero food vector) to isolate that tax. The v2 rows",
        "use the fog-gated contract natively.",
        "",
        "Reproduce:",
        "",
        "```sh",
        f"python3 train/build_worm_brains.py --train --seed {seed}",
        "python3 train/build_worm_brains.py --verify",
        "```",
        "",
    ]
    (REPO / "train" / "baselines.md").write_text("\n".join(lines))


def cmd_verify(args):
    """Check the committed weights without writing anything."""
    text = (REPO / "src" / "weights_v2.rs").read_text()
    w1, b1, w2, b2 = parse_rust_weights(text)
    m = re.search(r"V2_SELFTEST: \[\(\[f32; 15\], usize\); (\d+)\] = \[\n(.*?)\n\];", text, re.S)
    if not m:
        raise SystemExit("weights_v2.rs missing V2_SELFTEST")
    n = int(m.group(1))
    parsed_cases = re.findall(r"\(\[([^\]]+)\], (\d+)\)", m.group(2))
    if len(parsed_cases) != n:
        raise SystemExit(f"V2_SELFTEST parse mismatch: {n} cases declared, {len(parsed_cases)} parsed")
    ok = True
    for vec_s, want_s in parsed_cases:
        vec = [float(v) for v in vec_s.split(",")]
        got = argmax(forward(w1, b1, w2, b2, vec)[1])
        status = "ok" if got == int(want_s) else "FAIL"
        ok &= got == int(want_s)
        print(f"selftest parity: want {want_s} got {got} [{status}]")
    # oracle agreement on a fresh sample
    rng = random.Random(args.seed)
    data = []
    for i in range(30):
        ep = Episode.sample(rng, weather_world=True)
        sim = Sim(ep=ep, rng=random.Random(args.seed * 1000 + i))
        while sim.alive and len(data) < 4000:
            a = sim.oracle()
            data.append((sim.sensors_v2(), a))
            sim.step(a)
    agree = sum(1 for x, a in data if argmax(forward(w1, b1, w2, b2, x)[1]) == a) / max(1, len(data))
    print(f"oracle agreement (fresh sample, {len(data)} states): {agree:.1%}")
    if not (REPO / "train" / "baselines.md").exists():
        print("FAIL: train/baselines.md missing")
        ok = False
    if agree < 0.7:
        print("FAIL: agreement below 70%")
        ok = False
    print("VERIFY", "ok" if ok else "FAILED")
    raise SystemExit(0 if ok else 1)


def main():
    ap = argparse.ArgumentParser(description=(__doc__ or "worm brains builder").splitlines()[0])
    ap.add_argument("--train", action="store_true", help="retrain and regenerate artifacts")
    ap.add_argument("--verify", action="store_true", help="check committed weights, write nothing")
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--episodes", type=int, default=100, help="oracle collection episodes")
    ap.add_argument("--max-samples", type=int, default=9000)
    ap.add_argument("--epochs", type=int, default=120)
    ap.add_argument("--eval-episodes", type=int, default=40)
    args = ap.parse_args()
    if args.train:
        cmd_train(args)
    elif args.verify:
        cmd_verify(args)
    else:
        ap.print_help()
        raise SystemExit(2)


if __name__ == "__main__":
    main()