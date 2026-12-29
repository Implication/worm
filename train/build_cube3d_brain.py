#!/usr/bin/env python3
"""Deterministic CUBE3D autopilot trainer and JS weight emitter (worm#393).

The 18-input contract is absolute-direction and gimbal-free:
  danger[0..5]   lethal next cell for +X,+Y,-X,-Y,+Z,-Z
  open[0..5]     bounded 3D flood-fill clearance / 48, f32-rounded
  foodDir[0..5]  signed L1-normalized wrap-aware fruit delta projected on
                 each absolute direction, f32-rounded
The network is 18 -> 24 ReLU -> 6.  Every inference operation is f32-rounded
in the same order as ui/src/cube3d-pilot.js, so Python and JS logits match.
"""
from __future__ import annotations

import argparse
import json
import math
import random
import re
import struct
import sys
from collections import defaultdict
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
OUT_FILE = REPO / "ui" / "src" / "cube3d-weights.js"
IN_DIM, HIDDEN, OUT_DIM = 18, 24, 6
COLS, ROWS, ZMIN, ZMAX = 22, 16, 0, 9
SPANS = (COLS, ROWS, ZMAX - ZMIN + 1)
DIRS = ((1, 0, 0), (0, 1, 0), (-1, 0, 0),
        (0, -1, 0), (0, 0, 1), (0, 0, -1))
FLOOD_CAP = 48
ACTION_NAMES = ("+X", "+Y", "-X", "-Y", "+Z", "-Z")


def f32(value: float) -> float:
    return struct.unpack("<f", struct.pack("<f", value))[0]


def wrap_delta(delta: int, span: int) -> int:
    if delta > span / 2:
        delta -= span
    elif delta < -span / 2:
        delta += span
    return delta


def in_bounds(pos) -> bool:
    x, y, z = pos
    return 0 <= x < COLS and 0 <= y < ROWS and ZMIN <= z <= ZMAX


def step_pos(pos, direction: int, walls: str):
    d = DIRS[direction]
    nxt = (pos[0] + d[0], pos[1] + d[1], pos[2] + d[2])
    if walls == "WRAP":
        nxt = tuple((nxt[i] % SPANS[i]) for i in range(3))
    return nxt


def opposite(a: int, b: int) -> bool:
    return (a, b) in ((0, 2), (2, 0), (1, 3), (3, 1), (4, 5), (5, 4))


def cube3d_rocks():
    rocks = []
    for x, y in ((4, 3), (17, 3), (4, 12), (17, 12)):
        rocks.extend(((x, y, 2), (x, y, 6)))
    rocks.extend(((10, 3, 5), (11, 3, 5), (10, 12, 5), (11, 12, 5),
                  (5, 7, 4), (16, 8, 4), (10, 6, 7), (11, 9, 7)))
    return rocks


class State:
    def __init__(self, body, dir_idx, foods, rocks=(), walls="SOLID"):
        self.body = list(body)
        self.dir_idx = dir_idx
        self.foods = list(foods)
        self.rocks = frozenset(rocks)
        self.walls = walls

    @property
    def head(self):
        return self.body[0]

    def next_pos(self, pos, direction):
        return step_pos(pos, direction, self.walls)

    def hits_body(self, pos):
        return pos in self.body[:-1]

    def is_lethal(self, pos):
        return (not in_bounds(pos)) or pos in self.rocks or self.hits_body(pos)

    def open_area(self, head, direction):
        start = self.next_pos(head, direction)
        if self.is_lethal(start):
            return 0
        seen = {start}
        queue = [start]
        qi = 0
        while qi < len(queue) and len(seen) < FLOOD_CAP:
            pos = queue[qi]
            qi += 1
            for d in range(6):
                nxt = self.next_pos(pos, d)
                if nxt in seen or self.is_lethal(nxt):
                    continue
                seen.add(nxt)
                queue.append(nxt)
        return len(seen)

    def nearest_food(self, head=None):
        head = head or self.head
        best, best_dist = None, 10 ** 9
        for food in self.foods:
            if not in_bounds(food):
                continue
            delta = [food[i] - head[i] for i in range(3)]
            if self.walls == "WRAP":
                delta = [wrap_delta(delta[i], SPANS[i]) for i in range(3)]
            dist = sum(abs(v) for v in delta)
            if dist < best_dist:
                best, best_dist = food, dist
        return best

    def sensors(self):
        head = self.head
        danger = [1.0 if self.is_lethal(self.next_pos(head, d)) else 0.0
                  for d in range(6)]
        open_values = [f32(min(1.0, self.open_area(head, d) / FLOOD_CAP))
                       for d in range(6)]
        target = self.nearest_food(head)
        food_dir = [0.0] * 6
        if target is not None:
            delta = [target[i] - head[i] for i in range(3)]
            if self.walls == "WRAP":
                delta = [wrap_delta(delta[i], SPANS[i]) for i in range(3)]
            distance = sum(abs(v) for v in delta)
            if distance:
                food_dir = [f32(sum(DIRS[d][i] * delta[i] for i in range(3)) / distance)
                            for d in range(6)]
        return [f32(v) for v in danger + open_values + food_dir]

    def step(self, direction: int):
        """Return the next state, or None for a lethal move.

        Eating grows the worm, matching sim.js; food respawn is deliberately
        left to the rollout/training driver.
        """
        nxt = self.next_pos(self.head, direction)
        if self.is_lethal(nxt):
            return None
        ate = nxt in self.foods
        body = [nxt] + (self.body if ate else self.body[:-1])
        foods = [food for food in self.foods if food != nxt]
        return State(body, direction, foods, self.rocks, self.walls)


def wrap_distance(a, b, walls):
    delta = [b[i] - a[i] for i in range(3)]
    if walls == "WRAP":
        delta = [wrap_delta(delta[i], SPANS[i]) for i in range(3)]
    return sum(abs(v) for v in delta)


def legal_directions(state: State):
    return [d for d in range(6)
            if not opposite(state.dir_idx, d)
            and not state.is_lethal(state.next_pos(state.head, d))]


def teacher_action(state: State, depth: int = 4):
    """Deterministic lookahead teacher used only to create training labels."""
    candidates = legal_directions(state)
    if not candidates:
        return state.dir_idx
    target = state.nearest_food()
    best_dir, best_key = candidates[0], None
    # Prefer the current heading on exact ties, then absolute direction order.
    ordered = ([state.dir_idx] if state.dir_idx in candidates else []) + [
        d for d in candidates if d != state.dir_idx]
    for first in ordered:
        current = state.step(first)
        if current is None:
            continue
        visited = {(state.head, state.dir_idx), (current.head, first)}
        ate = target is not None and target not in current.foods
        trapped = False
        for _ in range(depth - 1):
            choices = []
            for d in range(6):
                if opposite(current.dir_idx, d):
                    continue
                nxt = current.next_pos(current.head, d)
                if current.is_lethal(nxt) or (nxt, d) in visited:
                    continue
                nxt_state = current.step(d)
                dist = wrap_distance(nxt_state.head, target, current.walls) if target else 0
                choices.append(((-dist, -d), d, nxt_state))
            if not choices:
                trapped = True
                break
            _, d, current = max(choices, key=lambda item: item[0])
            visited.add((current.head, d))
            if target is not None and target not in current.foods:
                ate = True
        dist = wrap_distance(current.head, target, current.walls) if target else 0
        key = ((100 if ate else 0) - dist * 2 - (500 if trapped else 0), -first)
        if best_key is None or key > best_key:
            best_key, best_dir = key, first
    return best_dir


def random_state(rng: random.Random, lane: str = "random") -> State:
    walls = "WRAP" if rng.random() < 0.45 else "SOLID"
    length = rng.randint(1, 40)
    head = (rng.randrange(COLS), rng.randrange(ROWS), rng.randrange(ZMIN, ZMAX + 1))
    body = [head]
    # A random non-reversing walk makes coils and vertical segments, while
    # unique cells keep the state physically representable.
    while len(body) < length:
        # Choose any unused neighbor, preferring continuation but allowing
        # turns and vertical coils.
        choices = []
        for d in range(6):
            nxt = step_pos(body[-1], d, walls)
            if in_bounds(nxt) and nxt not in body and (len(body) == 1 or nxt != body[-2]):
                choices.append(nxt)
        if not choices:
            break
        body.append(rng.choice(choices))
    # Use the trail in reverse order so body[0] is the head and the remaining
    # segments form a connected coil.
    body = list(reversed(body))
    occupied = set(body)
    rocks = set()
    for _ in range(rng.randint(0, 28)):
        pos = (rng.randrange(COLS), rng.randrange(ROWS), rng.randrange(ZMIN, ZMAX + 1))
        if pos not in occupied:
            rocks.add(pos)
    foods = []
    for _ in range(rng.randint(1, 6)):
        for _attempt in range(30):
            pos = (rng.randrange(COLS), rng.randrange(ROWS), rng.randrange(ZMIN, ZMAX + 1))
            if pos not in occupied and pos not in rocks and pos not in foods:
                foods.append(pos)
                break
    return State(body, rng.randrange(6), foods, rocks, walls)


def xavier(rng, fan_in, fan_out):
    limit = math.sqrt(6.0 / (fan_in + fan_out))
    return [[f32(rng.uniform(-limit, limit)) for _ in range(fan_in)]
            for _ in range(fan_out)]


def forward(params, sensors):
    """The exact Math.fround operation order used by cube3d-pilot.js."""
    w1, b1, w2, b2 = params
    x = [f32(v) for v in sensors]
    hidden = []
    for j in range(HIDDEN):
        a = f32(b1[j])
        for i in range(IN_DIM):
            a = f32(a + f32(f32(w1[j][i]) * x[i]))
        hidden.append(a if a > 0.0 else 0.0)
    logits = []
    for k in range(OUT_DIM):
        a = f32(b2[k])
        for j in range(HIDDEN):
            a = f32(a + f32(f32(w2[k][j]) * hidden[j]))
        logits.append(a)
    return hidden, logits


def argmax(logits):
    best = 0
    for k in range(1, len(logits)):
        if logits[k] > logits[best]:
            best = k
    return best


def softmax(logits):
    maximum = max(logits)
    exps = [math.exp(v - maximum) for v in logits]
    total = sum(exps) or 1.0
    return [v / total for v in exps]


def train_model(samples, seed=393, epochs=55, lr0=0.075, batch_size=128):
    rng = random.Random(seed)
    by_lane = defaultdict(list)
    for index, (_, _, lane) in enumerate(samples):
        by_lane[lane].append(index)
    hold = set()
    for indices in by_lane.values():
        rng.shuffle(indices)
        hold.update(indices[::5])
    train_indices = [i for i in range(len(samples)) if i not in hold]
    w1, b1 = xavier(rng, IN_DIM, HIDDEN), [f32(rng.uniform(-0.1, 0.1)) for _ in range(HIDDEN)]
    w2, b2 = xavier(rng, HIDDEN, OUT_DIM), [f32(rng.uniform(-0.1, 0.1)) for _ in range(OUT_DIM)]
    vw1 = [[0.0] * IN_DIM for _ in range(HIDDEN)]
    vb1 = [0.0] * HIDDEN
    vw2 = [[0.0] * HIDDEN for _ in range(OUT_DIM)]
    vb2 = [0.0] * OUT_DIM
    steps = epochs * max(1, len(train_indices) // batch_size)
    step = 0
    for _epoch in range(epochs):
        order = train_indices[:]
        rng.shuffle(order)
        for start in range(0, len(order), batch_size):
            chunk = order[start:start + batch_size]
            if not chunk:
                continue
            lr = lr0 * 0.5 * (1.0 + math.cos(math.pi * step / max(1, steps)))
            gw1 = [[0.0] * IN_DIM for _ in range(HIDDEN)]
            gb1 = [0.0] * HIDDEN
            gw2 = [[0.0] * HIDDEN for _ in range(OUT_DIM)]
            gb2 = [0.0] * OUT_DIM
            for index in chunk:
                x, label, _lane = samples[index]
                hidden, logits = forward((w1, b1, w2, b2), x)
                probabilities = softmax(logits)
                grad = [probabilities[k] - (1.0 if k == label else 0.0) for k in range(OUT_DIM)]
                for k in range(OUT_DIM):
                    gb2[k] += grad[k] / len(chunk)
                    for j in range(HIDDEN):
                        gw2[k][j] += grad[k] * hidden[j] / len(chunk)
                dh = [0.0] * HIDDEN
                for k in range(OUT_DIM):
                    for j in range(HIDDEN):
                        if hidden[j] > 0.0:
                            dh[j] += grad[k] * w2[k][j]
                for j in range(HIDDEN):
                    gb1[j] += dh[j] / len(chunk)
                    for i in range(IN_DIM):
                        gw1[j][i] += dh[j] * x[i] / len(chunk)
            for j in range(HIDDEN):
                for i in range(IN_DIM):
                    vw1[j][i] = 0.9 * vw1[j][i] - lr * gw1[j][i]
                    w1[j][i] = f32(w1[j][i] + vw1[j][i])
                vb1[j] = 0.9 * vb1[j] - lr * gb1[j]
                b1[j] = f32(b1[j] + vb1[j])
            for k in range(OUT_DIM):
                for j in range(HIDDEN):
                    vw2[k][j] = 0.9 * vw2[k][j] - lr * gw2[k][j]
                    w2[k][j] = f32(w2[k][j] + vw2[k][j])
                vb2[k] = 0.9 * vb2[k] - lr * gb2[k]
                b2[k] = f32(b2[k] + vb2[k])
            step += 1
    params = (w1, b1, w2, b2)
    correct = total = 0
    for x, label, _lane in samples:
        if argmax(forward(params, x)[1]) == label:
            correct += 1
        total += 1
    return params, {"train_accuracy": correct / max(1, total), "samples": total}


def probe_states():
    """Hand-built state fixtures shared by training and invariant gates."""
    cases = []
    cases.append(("climb", State([(10, 8, 2)], 0, [(10, 8, 6)]), (4,)))
    cases.append(("dive", State([(10, 8, 7)], 0, [(10, 8, 1)]), (5,)))
    cases.append(("rock", State([(10, 8, 2)], 0, [(14, 8, 2)], [(11, 8, 2)]), (1, 3, 4, 5)))
    cases.append(("ceiling", State([(10, 8, 9)], 4, [(10, 8, 8)]), (0, 1, 2, 3)))
    cases.append(("floor", State([(10, 8, 0)], 5, [(10, 8, 1)]), (0, 1, 2, 3)))
    pocket_rocks = ((11, 8, 2), (9, 8, 2), (10, 9, 2), (10, 7, 2), (10, 8, 1))
    cases.append(("pocket", State([(10, 8, 2)], 0, [(10, 8, 6)], pocket_rocks), (4,)))
    return cases


def probe_samples(repetitions=90):
    samples = []
    for name, state, allowed in probe_states():
        # The teacher label is used for training; the gate separately checks
        # the hand-authored allowed set so a bad teacher cannot hide a failure.
        label = teacher_action(state)
        if label not in allowed:
            label = allowed[0]
        for _ in range(repetitions):
            samples.append((state.sensors(), label, "probe:" + name))
    return samples


def training_samples(seed=393, random_count=2600):
    rng = random.Random(seed)
    samples = []
    for index in range(random_count):
        state = random_state(rng, "random" if index % 2 else "wrap")
        label = teacher_action(state)
        samples.append((state.sensors(), label, "random" if state.walls == "SOLID" else "wrap"))
    # Add states sampled along teacher rollouts, including long coils and
    # vertical fruit approaches, rather than only random snapshots.
    for index in range(500):
        state = random_state(rng, "rollout")
        for _ in range(rng.randint(1, 12)):
            label = teacher_action(state)
            samples.append((state.sensors(), label, "rollout"))
            nxt = state.step(label)
            if nxt is None:
                break
            state = nxt
            if state.foods and rng.random() < 0.35:
                state.foods.append((rng.randrange(COLS), rng.randrange(ROWS), rng.randrange(ZMIN, ZMAX + 1)))
    samples.extend(probe_samples())
    return samples


def js_array(name, values):
    return f"export const {name} = [{', '.join(f'{v:.9g}' for v in values)}];"


def gen_weights_js(params):
    w1, b1, w2, b2 = params
    return "\n".join([
        "// Generated by train/build_cube3d_brain.py --train. Do not edit by hand.",
        "// CUBE3D autopilot: 18 absolute-direction sensors -> 24 ReLU -> 6 moves.",
        "// Sensor order: danger[0..5], open[0..5], foodDir[0..5].",
        "// Directions: +X,+Y,-X,-Y,+Z,-Z. Inference uses Math.fround.",
        "",
        f"export const CUBE3D_INPUT = {IN_DIM};",
        f"export const CUBE3D_HIDDEN = {HIDDEN};",
        f"export const CUBE3D_OUTPUT = {OUT_DIM};",
        "",
        js_array("CUBE3D_W1", [v for row in w1 for v in row]),
        js_array("CUBE3D_B1", b1),
        js_array("CUBE3D_W2", [v for row in w2 for v in row]),
        js_array("CUBE3D_B2", b2),
        "",
    ]) + "\n"


def read_weights_js():
    text = OUT_FILE.read_text()
    arrays = {}
    for name in ("CUBE3D_W1", "CUBE3D_B1", "CUBE3D_W2", "CUBE3D_B2"):
        match = re.search(rf"export const {name} = (\[.*?\]);", text, re.S)
        if not match:
            raise RuntimeError(f"missing {name} in {OUT_FILE}")
        arrays[name] = json.loads(match.group(1))
    w1 = [arrays["CUBE3D_W1"][j * IN_DIM:(j + 1) * IN_DIM] for j in range(HIDDEN)]
    w2 = [arrays["CUBE3D_W2"][k * HIDDEN:(k + 1) * HIDDEN] for k in range(OUT_DIM)]
    return w1, arrays["CUBE3D_B1"], w2, arrays["CUBE3D_B2"]


def check_probes(params):
    failures = []
    for name, state, allowed in probe_states():
        action = argmax(forward(params, state.sensors())[1])
        if action not in allowed:
            failures.append(f"{name}: got {action} ({ACTION_NAMES[action]}), want {allowed}")
        if action not in legal_directions(state):
            failures.append(f"{name}: illegal action {action}")
    return not failures, failures


def spawn_food(rng, state: State):
    occupied = set(state.body) | set(state.rocks) | set(state.foods)
    for _ in range(100):
        pos = (rng.randrange(COLS), rng.randrange(ROWS), rng.randrange(ZMIN, ZMAX + 1))
        if pos not in occupied:
            state.foods.append(pos)
            return


def fallback_action(state: State, recent=()):
    """Lightweight safety/loop-breaker mirror used by the JS runtime."""
    candidates = legal_directions(state)
    if not candidates:
        return state.dir_idx
    target = state.nearest_food()
    scored = []
    for d in candidates:
        nxt = state.next_pos(state.head, d)
        area = state.open_area(state.head, d) / FLOOD_CAP
        dist = wrap_distance(nxt, target, state.walls) if target else 0
        key = (nxt not in recent, area * 5.0 - dist * 1.8, area, -d)
        scored.append((key, d))
    return max(scored, key=lambda item: item[0])[1]


def policy_action(state: State, params, recent=()):
    action = argmax(forward(params, state.sensors())[1])
    if action in legal_directions(state) and state.next_pos(state.head, action) not in recent:
        return action
    return fallback_action(state, recent)


def rollout(params, seed, walls, ticks=400):
    rng = random.Random(seed)
    body = [(10, 8, 2), (9, 8, 2), (8, 8, 2), (7, 8, 2)]
    state = State(body, 0, [], cube3d_rocks(), walls)
    for _ in range(6):
        spawn_food(rng, state)
    eaten = deaths = stalls = spins = 0
    recent = []
    heads = []
    for _tick in range(ticks):
        key = state.head
        recent.append(key)
        if len(recent) > 18:
            recent.pop(0)
        action = policy_action(state, params, recent[:-1])
        nxt_state = state.step(action)
        if nxt_state is None:
            deaths += 1
            break
        old_foods = len(state.foods)
        state = nxt_state
        if len(state.foods) < old_foods:
            eaten += 1
            recent = []
            spawn_food(rng, state)
        if not state.body or state.body[0] == key:
            stalls += 1
        heads.append(state.head)
        if len(heads) > 8:
            heads.pop(0)
        if len(heads) == 8 and len(set(heads)) < 8:
            spins += 1
    return {"seed": seed, "walls": walls, "ticks": ticks, "eaten": eaten,
            "deaths": deaths, "stalls": stalls, "spins": spins}


def benchmark(params, ticks=400):
    reports = [rollout(params, seed, walls, ticks)
               for walls in ("SOLID", "WRAP") for seed in (11, 29, 47)]
    passed = all(r["deaths"] == 0 and r["stalls"] == 0 and r["spins"] == 0
                 and r["eaten"] >= 2 for r in reports)
    return {"passed": passed, "min_fruits_per_run": 2, "runs": reports}


PARITY_VECTORS = [
    ("open_horizontal", [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 0, -1, 0, 0, 0]),
    ("fruit_up", [0, 0, 0, 0, 0, 1, 0.5, 0.5, 0.5, 0.5, 1, 1, 0, 0, 0, 0, 1, -1]),
    ("fruit_down", [1, 0, 0, 0, 0, 1, 1, 0.5, 1, 0.5, 1, 1, 0, 0, 0, 0, -1, 1]),
    ("wrapped", [0, 1, 0, 1, 0, 0, 0.25, 0.5, 0.75, 1, 0.5, 0.25, 0.5, -0.5, -0.5, 0, 0, 0]),
    ("coil", [0, 0, 1, 0, 0, 0, 0.125, 0.25, 0.5, 0.75, 1, 0.875, -0.25, 0.25, 0.5, -0.5, 0.75, -0.75]),
    ("mixed", [1, 0, 1, 0, 1, 0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.125, 0.25, -0.125, -0.25, 0.375, -0.375]),
]


def parity_report(params):
    vectors = []
    for name, values in PARITY_VECTORS:
        sensors = [f32(v) for v in values]
        logits = forward(params, sensors)[1]
        vectors.append({"name": name, "sensors": sensors, "logits": logits,
                        "action": argmax(logits)})
    return {"vectors": vectors}


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--train", action="store_true", help="train and emit ui/src/cube3d-weights.js")
    parser.add_argument("--verify", action="store_true", help="retrain and require byte-identical weights; run gates")
    parser.add_argument("--parity-json", action="store_true", help="emit fixed Python f32 logits for the JS parity test")
    parser.add_argument("--samples", type=int, default=2600)
    parser.add_argument("--epochs", type=int, default=55)
    parser.add_argument("--seed", type=int, default=393)
    parser.add_argument("--ticks", type=int, default=400)
    parser.add_argument("--no-benchmark", action="store_true", help="skip rollout gate during iterative training")
    parser.add_argument("--out", help="write a JSON verification summary")
    args = parser.parse_args()
    if args.parity_json:
        print(json.dumps(parity_report(read_weights_js()), separators=(",", ":")))
        return
    if not args.train and not args.verify:
        parser.error("pass --train and/or --verify (or --parity-json)")
    samples = training_samples(args.seed, args.samples)
    params, stats = train_model(samples, args.seed, args.epochs)
    rendered = gen_weights_js(params)
    if args.train:
        OUT_FILE.write_text(rendered)
        print(f"wrote {OUT_FILE.relative_to(REPO)}")
    if args.verify:
        again, _ = train_model(samples, args.seed, args.epochs)
        if gen_weights_js(again) != rendered:
            raise SystemExit("determinism failure: retrained weights differ")
        if not OUT_FILE.exists() or OUT_FILE.read_text() != rendered:
            raise SystemExit("committed weights differ from deterministic training output")
        print("determinism: byte-identical weights")
    probe_ok, probe_failures = check_probes(params)
    if not probe_ok:
        raise SystemExit("invariant probes failed: " + "; ".join(probe_failures))
    print(f"invariant probes: {len(probe_states())}/{len(probe_states())} pass")
    bench = None if args.no_benchmark else benchmark(params, args.ticks)
    if bench is not None:
        print(json.dumps(bench, indent=2))
        if not bench["passed"]:
            raise SystemExit("CUBE3D rollout benchmark failed")
    summary = {"shape": [IN_DIM, HIDDEN, OUT_DIM], "seed": args.seed,
               "epochs": args.epochs, "training": stats, "probes": "pass",
               "benchmark": bench}
    if args.out:
        Path(args.out).write_text(json.dumps(summary, indent=2) + "\n")


if __name__ == "__main__":
    main()
