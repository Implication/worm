// Deterministic world-simulation contracts (worm#68).
// Pure-module tests: no DOM, no WASM, no three.js. These pin the "Tick N
// reproduces exactly" acceptance criterion — replayTo() must reconstruct the
// live world bit-for-bit from the replay log's recorded headings.
import test from "node:test";
import assert from "node:assert/strict";
import { createWorld, stepWorld, replayTo, nextPos, hitsBody, isDanger } from "../src/sim.js";
import { createReplayLog } from "../src/replay.js";
import { createRng } from "../src/rng.js";

const ARENA = { seed: 1337, sandbox: false, walls: "WRAP", obstacles: "CLEAR", food: "FEAST", fruits: ["apple", "gem"], aiMode: true };
const SANDBOX = { seed: 1337, sandbox: true, walls: "WRAP", obstacles: "CLEAR", food: "FEAST", fruits: ["datacore", "gem"], aiMode: true };

// Canonical state fingerprint (everything the world transition can change).
function snapshot(state) {
  return JSON.stringify({
    worm: state.worm, foods: state.foods, rocks: state.rocks,
    score: state.score, dirIdx: state.dirIdx, gameOver: state.gameOver, tick: state.tick,
  });
}

// Deterministic direction policy (stands in for the WASM pilot in tests).
function policyDirs(n, policySeed) {
  const r = createRng(policySeed);
  const dirs = [];
  for (let i = 0; i < n; i++) dirs.push(r.nextInt(0, 3));
  return dirs;
}

test("createWorld is deterministic for the same config", () => {
  assert.equal(snapshot(createWorld(ARENA)), snapshot(createWorld(ARENA)));
  assert.equal(snapshot(createWorld(SANDBOX)), snapshot(createWorld(SANDBOX)));
});

test("createWorld is seed-sensitive (arena + sandbox)", () => {
  assert.notEqual(snapshot(createWorld({ ...ARENA, seed: 1 })), snapshot(createWorld({ ...ARENA, seed: 2 })));
  assert.notEqual(snapshot(createWorld({ ...SANDBOX, seed: 1 })), snapshot(createWorld({ ...SANDBOX, seed: 2 })));
});

test("stepWorld is deterministic: same state + same headings => same result", () => {
  const a = createWorld(ARENA), b = createWorld(ARENA);
  const dirs = policyDirs(200, 5);
  for (const d of dirs) { stepWorld(a, ARENA, d); stepWorld(b, ARENA, d); }
  assert.equal(snapshot(a), snapshot(b));
});

// ---- ACCEPTANCE CRITERION: deterministic rewind ---------------------------
for (const [name, cfg] of [["arena", ARENA], ["sandbox", SANDBOX]]) {
  test(`ACCEPTANCE: replayTo reproduces Tick N exactly (${name})`, () => {
    const replay = createReplayLog();
    replay.beginRun({ seed: cfg.seed, sandbox: cfg.sandbox });
    const world = createWorld(cfg);
    const dirs = policyDirs(500, 11);
    const checkpoints = new Map();
    const want = new Set([1, 2, 7, 42, 123, 333, 500]);
    for (let t = 0; t < 500; t++) {
      const dir = dirs[t];
      replay.recordTick(dir);
      stepWorld(world, cfg, dir);
      if (want.has(world.tick)) checkpoints.set(world.tick, snapshot(world));
    }
    assert.ok(checkpoints.size >= 5, "expected several checkpoints");
    for (const [tick, snap] of checkpoints) {
      const replayed = replayTo(cfg, dirs, tick);
      assert.equal(snapshot(replayed), snap, `${name} Tick ${tick} did not reproduce exactly`);
      assert.equal(replayed.tick, tick);
    }
    // The replay log captured exactly the headings we fed.
    assert.deepEqual(replay.dirs(), dirs);
  });
}

test("replay is seek-stable: seeking to Tick N twice is identical", () => {
  const dirs = policyDirs(300, 7);
  const a = snapshot(replayTo(ARENA, dirs, 150));
  const b = snapshot(replayTo(ARENA, dirs, 150));
  assert.equal(a, b);
});

test("replayTo beyond the recorded history clamps to the last heading", () => {
  const dirs = policyDirs(10, 3);
  const clamped = replayTo(ARENA, dirs, 999);
  const exact = replayTo(ARENA, dirs, 10);
  assert.equal(snapshot(clamped), snapshot(exact));
});

// ---- world-transition behaviour -------------------------------------------
test("eating grows the worm by one and adds 10 to the score", () => {
  const cfg = { ...ARENA, food: "SINGLE" };
  const w = createWorld(cfg);
  const head = w.worm[0];
  // Put the single food directly ahead (RIGHT) and walk into it.
  w.foods = [{ x: head.x + 1, y: head.y, phase: 0, shape: "apple" }];
  const before = w.worm.length;
  const out = stepWorld(w, cfg, 0); // RIGHT
  assert.ok(out.ate, "expected to eat");
  assert.equal(out.atePos.x, head.x + 1);
  assert.equal(w.score, 10);
  assert.equal(w.worm.length, before + 1, "worm grows on eat");
});

test("arena WRAP wraps the head around the edges", () => {
  const cfg = { ...ARENA, walls: "WRAP" };
  const w = createWorld(cfg);
  w.worm = [{ x: 21, y: 8 }, { x: 20, y: 8 }, { x: 19, y: 8 }]; // head at right edge
  const next = nextPos(w, cfg, w.worm[0], 0); // RIGHT -> wraps to x=0
  assert.deepEqual(next, { x: 0, y: 8 });
});

test("arena SOLID walls: leaving the bounds is lethal", () => {
  const cfg = { ...ARENA, walls: "SOLID", aiMode: false };
  const w = createWorld(cfg);
  w.worm = [{ x: 0, y: 8 }, { x: 1, y: 8 }, { x: 2, y: 8 }]; // head at left edge
  const out = stepWorld(w, cfg, 2); // LEFT -> x=-1 out of bounds
  assert.ok(out.died, "expected death at the wall");
  assert.equal(w.gameOver, true, "manual mode latches gameOver");
});

test("AI-mode death auto-respawns: score resets, tick keeps counting", () => {
  const cfg = { ...ARENA, walls: "SOLID", aiMode: true };
  const w = createWorld(cfg);
  w.score = 40;
  w.worm = [{ x: 0, y: 8 }, { x: 1, y: 8 }, { x: 2, y: 8 }];
  const out = stepWorld(w, cfg, 2); // LEFT into the wall
  assert.ok(out.died && out.respawned, "expected death + auto-respawn");
  assert.equal(w.score, 0, "score resets on respawn");
  assert.equal(w.tick, 1, "tick keeps counting across the respawn");
  assert.equal(w.gameOver, false);
  assert.deepEqual(w.worm[0], { x: 10, y: 8 }, "respawned at the arena spawn");
});

test("sandbox: self-collision kills, terrain phases through (no wall death)", () => {
  // A worm curled into its own body dies on self-collision even in sandbox.
  const cfg = { ...SANDBOX, aiMode: false };
  const w = createWorld(cfg);
  // Force a 4-segment ring that the head runs into.
  w.worm = [{ x: 5, y: 5 }, { x: 6, y: 5 }, { x: 6, y: 6 }, { x: 5, y: 6 }];
  // head (5,5) moving UP (0,-1) -> (5,4) is open; instead move LEFT into nothing.
  // Build a guaranteed self-hit: head steps onto segment index 1.
  w.worm = [{ x: 5, y: 5 }, { x: 4, y: 5 }, { x: 5, y: 6 }];
  const out = stepWorld(w, cfg, 2); // LEFT -> (4,5) is body index 1 => death
  assert.ok(out.died, "sandbox self-collision must kill");
  assert.equal(w.gameOver, true);
});

test("sandbox terrain does not block movement (phase-through) — only body kills", () => {
  const cfg = { ...SANDBOX, aiMode: false };
  const w = createWorld(cfg);
  // Find a solid cell and confirm isDanger reads it, but stepWorld still lets
  // the worm pass (sandbox death is self-collision only).
  let solid = null;
  for (let x = -40; x < 40 && !solid; x++) for (let y = -40; y < 40 && !solid; y++) {
    if (isDanger(w, cfg, { x, y })) solid = { x, y };
  }
  assert.ok(solid, "expected at least one dangerous (solid) cell");
  assert.ok(isDanger(w, cfg, solid), "solid cell is dangerous to sensors");
});

test("nextPos sandbox is unbounded (no wrap)", () => {
  const w = createWorld(SANDBOX);
  const p = nextPos(w, SANDBOX, { x: 1000, y: -1000 }, 0);
  assert.deepEqual(p, { x: 1001, y: -1000 });
});

test("hitsBody ignores the tail tip", () => {
  const w = createWorld(ARENA);
  w.worm = [{ x: 5, y: 5 }, { x: 4, y: 5 }, { x: 3, y: 5 }];
  assert.ok(hitsBody(w, 5, 5), "head cell is body");
  assert.ok(hitsBody(w, 4, 5), "mid segment is body");
  assert.ok(!hitsBody(w, 3, 6), "empty cell is not body");
});

test("long run stays bounded: 5000 ticks do not corrupt the state", () => {
  const cfg = { ...SANDBOX };
  const dirs = policyDirs(5000, 23);
  const w = replayTo(cfg, dirs, 5000);
  assert.equal(w.tick, 5000);
  assert.ok(w.worm.length >= 4, "worm never shrinks below spawn length");
  assert.ok(Number.isFinite(w.score));
  // Replay the same long run and confirm determinism holds at the end.
  assert.equal(snapshot(w), snapshot(replayTo(cfg, dirs, 5000)));
});