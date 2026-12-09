// Stuck-guard unit tests (worm#45): wedge detection, escape heading choice,
// hold/cooldown cadence, episode resolutions and corpus capping.
//
// The guard is a pure module (no DOM), so these run under `node --test`.
// The sim harness below is a head-position oracle: it feeds the guard the
// pre-move head + the driver's heading each tick and obeys guard overrides
// exactly like game.js does (`dirIdx = verdict.dir` when non-null). With
// `follow: false` the driver ignores overrides — that isolates the guard's
// re-trigger logic from trajectory effects (the head keeps wedging).
import test from "node:test";
import assert from "node:assert/strict";
import { DIRS } from "../src/data.js";
import { createStuckGuard, corpusJSONL, corpusSize, clearCorpus, CORPUS_CAP } from "../src/stuck-guard.js";

const SENSORS = [0, 0, 0, 1, 0, 0, 0, 1];

// Open field: nothing is ever blocked.
const openWorld = () => false;

// Static wall field, mirroring game.js blockedAhead semantics (straight-line
// step of `steps` cells in `dir`, blocked iff the target cell is a wall).
function wallWorld(isWall) {
  return (head, dir, steps) => {
    const x = head.x + DIRS[dir].x * steps;
    const y = head.y + DIRS[dir].y * steps;
    return isWall(x, y);
  };
}

// Driver patterns (the heading the "pilot" picks each tick, pre-guard):
const straight = (dir) => dir;          // never turns
const loop = (dir) => (dir + 1) % 4;    // constant right turn — the classic
                                        // oscillation wedge (every step is a
                                        // legal 90° turn; head cycles a 4-cell
                                        // square with zero net displacement)
// Wedges like `loop` for the first 4 ticks, then goes straight — models a
// pilot that breaks its own oscillation after the guard intervenes.
const wedgeThenStraight = (dir, t) => (t <= 4 ? (dir + 1) % 4 : dir);

/**
 * @param {any} guard
 * @param {{ ticks: number, driver: (dir: number, t: number) => number,
 *           blocked?: any, fruitEvery?: number, follow?: boolean, dir0?: number,
 *           target?: { x: number, y: number } | null, area?: ((head: any, dir: number) => number) | null }} cfg
 */
function simulate(guard, cfg) {
  const { ticks, driver, blocked = openWorld, fruitEvery = 0, follow = true } = cfg;
  const target = cfg.target ?? null;
  const area = cfg.area ?? null;
  let dir = cfg.dir0 ?? 0;
  const head = { x: 0, y: 0 };
  const verdicts = [];
  for (let t = 1; t <= ticks; t++) {
    dir = driver(dir, t); // driver's choice (pre-guard), like game.js
    const v = guard.tick({ head: { ...head }, dirIdx: dir, sensors: SENSORS, blocked, target, area });
    verdicts.push(v);
    if (follow && v.dir !== null) dir = v.dir; // game.js applies the override
    head.x += DIRS[dir].x;
    head.y += DIRS[dir].y;
    if (fruitEvery > 0 && t % fruitEvery === 0) guard.onFruit({ ...head });
  }
  return { verdicts, head, dir };
}

const parseCorpus = () => corpusJSONL().split("\n").filter(Boolean).map((l) => JSON.parse(l));

test("healthy foraging never trips the guard", () => {
  clearCorpus();
  const g = createStuckGuard({});
  const { verdicts } = simulate(g, { ticks: 400, driver: straight, fruitEvery: 25 });
  assert.ok(verdicts.every((v) => v.dir === null), "no escape overrides while foraging");
  assert.ok(verdicts.every((v) => !v.stuck), "never reports stuck");
  assert.equal(corpusSize(), 0, "no episodes recorded");
  assert.equal(g.state().episodesThisRun, 0);
});

test("stale fruit triggers an escape (never a reversal)", () => {
  clearCorpus();
  const g = createStuckGuard({});
  // Straight movement keeps displacement healthy; only the fruit clock fires.
  const { verdicts } = simulate(g, { ticks: 200, driver: straight });
  const fire = verdicts[109]; // tick 110 = fruitTicks
  assert.ok(fire, "fired within the run");
  assert.equal(fire.trigger, "fruit");
  assert.ok(fire.stuck && fire.escaping);
  assert.notEqual(fire.dir, null);
  assert.notEqual(fire.dir, 2, "escape must never be the reversal (dir 0 → 2)");
  // The episode stays open (no fruit, fruit clock still stale) → not in corpus.
  assert.equal(corpusSize(), 0);
});

test("circling triggers on the displacement window", () => {
  clearCorpus();
  const g = createStuckGuard({});
  // Loop driver, overrides ignored: the head keeps circling, so only the
  // displacement signal can fire (fruit clock is at 110 > 41).
  const { verdicts } = simulate(g, { ticks: 60, driver: loop, follow: false });
  const fire = verdicts[40]; // tick 41 = dispWindow + 1 (first valid window)
  assert.equal(fire.trigger, "displacement");
  assert.ok(fire.stuck && fire.escaping);
  assert.notEqual(fire.dir, 3, "driver heading was 1 → reversal 3 must not be chosen");
  assert.equal(fire.dir, 2, "open-field tie breaks to the first candidate (right turn)");
});

test("escape picks the direction with the most open space", () => {
  clearCorpus();
  const g = createStuckGuard({ fruitTicks: 3, dispWindow: 1000, dispThreshold: 0 });
  // Wall at x >= 7; head at (2,0) heading RIGHT into it when the fruit clock
  // fires at tick 3. Right scores 4 (wall 5 cells out), down/up score maxRun
  // → tie breaks to the first candidate: DOWN (1).
  const blocked = wallWorld((x) => x >= 7);
  const { verdicts } = simulate(g, { ticks: 10, driver: straight, blocked });
  assert.equal(verdicts[2].trigger, "fruit");
  assert.equal(verdicts[2].dir, 1, "most-open heading (down) wins over the wall");
  assert.notEqual(verdicts[2].dir, 2, "never the reversal");
});

test("escape never reverses, whatever the world looks like", () => {
  clearCorpus();
  const worlds = [
    openWorld,
    () => true, // fully surrounded: every candidate scores 0
    wallWorld((x, y) => x >= 5),
    wallWorld((x, y) => y <= -2),
    wallWorld((x, y) => (x === 3 && y >= 0) || (x === -3 && y <= 0)),
  ];
  for (let dir0 = 0; dir0 < 4; dir0++) {
    for (const blocked of worlds) {
      const g = createStuckGuard({ fruitTicks: 2, dispWindow: 1000, dispThreshold: 0 });
      const { verdicts } = simulate(g, { ticks: 4, driver: straight, blocked, dir0 });
      const fire = verdicts[1]; // tick 2
      assert.ok(fire.stuck, `stuck fired (dir0=${dir0})`);
      assert.notEqual(fire.dir, null);
      assert.notEqual(fire.dir, (dir0 + 2) % 4, `no reversal (dir0=${dir0})`);
    }
  }
});

test("escape holds, then the driver keeps agency, then re-escapes", () => {
  clearCorpus();
  // Small cadence: trigger at tick 5, hold 5–8 (escapeTicks 3 + trigger tick),
  // cooldown tick 9, re-escape tick 10. Overrides ignored (follow:false) so
  // the head keeps wedging and the guard must re-trigger.
  const g = createStuckGuard({
    fruitTicks: 100, dispWindow: 4, dispThreshold: 2, escapeTicks: 3, escapeCooldown: 2,
  });
  const { verdicts } = simulate(g, { ticks: 12, driver: loop, follow: false });
  const dirs = verdicts.map((v) => v.dir);
  assert.deepEqual(dirs.slice(4, 8), [2, 2, 2, 2], "hold ticks 5–8 all override");
  assert.equal(dirs[8], null, "tick 9: cooldown — driver keeps agency");
  assert.equal(dirs[9], 3, "tick 10: still wedged → re-escape (new heading)");
  assert.equal(g.state().episodesThisRun, 1, "re-escapes extend the SAME episode");
  assert.equal(g.state().episodeOpen, true);
});

test("episode resolves as 'ate' when fruit lands mid-wedge", () => {
  clearCorpus();
  const g = createStuckGuard({
    fruitTicks: 100, dispWindow: 4, dispThreshold: 2, escapeTicks: 3, escapeCooldown: 2,
  });
  // Wedge at tick 5; fruit fed at tick 12 closes the episode as "ate".
  simulate(g, { ticks: 14, driver: loop, follow: false, fruitEvery: 12 });
  const eps = parseCorpus();
  assert.equal(eps.length, 1, "only the resolved episode lands in the corpus");
  const ep = eps[0];
  assert.equal(ep.resolution, "ate");
  assert.equal(ep.trigger, "displacement");
  assert.equal(ep.mode, "ai");
  assert.equal(ep.world, "arena");
  assert.equal(ep.fruit, 1);
  assert.equal(ep.escapes.length, 2, "escape #1 (tick 5) + #2 (tick 10)");
  assert.equal(ep.startSensors.length, 8);
  assert.deepEqual(ep.startSensors, SENSORS);
  assert.ok(ep.traj.length >= 1, "trajectory sampled");
  assert.ok(ep.ticks > 0);
  assert.equal(ep.endHead.x !== undefined, true);
});

test("episodes resolve as 'died' and 'reset'", () => {
  clearCorpus();
  const g1 = createStuckGuard({ fruitTicks: 2, dispWindow: 1000, dispThreshold: 0 });
  simulate(g1, { ticks: 3, driver: straight });
  g1.onDeath({ x: 9, y: 9 });
  let eps = parseCorpus();
  assert.equal(eps.length, 1);
  assert.equal(eps[0].resolution, "died");
  assert.deepEqual(eps[0].endHead, { x: 9, y: 9 });

  clearCorpus();
  const g2 = createStuckGuard({ fruitTicks: 2, dispWindow: 1000, dispThreshold: 0 });
  simulate(g2, { ticks: 3, driver: straight });
  g2.onReset({ x: 1, y: 2 });
  eps = parseCorpus();
  assert.equal(eps.length, 1);
  assert.equal(eps[0].resolution, "reset");
  assert.deepEqual(eps[0].endHead, { x: 1, y: 2 });
});

test("a completed escape + recovered displacement resolves as 'escaped'", () => {
  clearCorpus();
  const g = createStuckGuard({
    fruitTicks: 100, dispWindow: 4, dispThreshold: 2, escapeTicks: 3, escapeCooldown: 2,
  });
  // Wedge at tick 5; the sim OBEYS the escape, the driver stops circling, so
  // displacement recovers by tick 9 → episode closes as "escaped".
  const { verdicts } = simulate(g, { ticks: 30, driver: wedgeThenStraight, follow: true });
  assert.deepEqual(verdicts.slice(4, 8).map((v) => v.dir), [1, 1, 1, 1], "hold overrides ticks 5–8");
  assert.equal(verdicts[8].dir, null, "tick 9: hold over, cooldown, no override");
  assert.equal(verdicts.slice(9).every((v) => v.dir === null), true, "no re-wedge after breakout");
  const eps = parseCorpus();
  assert.equal(eps.length, 1);
  assert.equal(eps[0].resolution, "escaped");
  assert.equal(eps[0].trigger, "displacement");
  assert.equal(eps[0].escapes.length, 1);
  assert.equal(eps[0].ticks, 4, "ticks 5–8");
});

test("fruit cancels a held escape and grants driver agency", () => {
  clearCorpus();
  const g = createStuckGuard({
    fruitTicks: 100, dispWindow: 4, dispThreshold: 2, escapeTicks: 10, escapeCooldown: 4,
  });
  // Wedge at tick 5 with a long hold; fruit lands at tick 6, must cancel the
  // hold and hand agency back to the driver for a cooldown grace (ticks 7–9),
  // then re-escape at tick 10 if still wedged.
  const { verdicts } = simulate(g, { ticks: 12, driver: loop, follow: false, fruitEvery: 6 });
  const dirs = verdicts.map((v) => v.dir);
  assert.ok(dirs[4] !== null, "tick 5: trigger");
  assert.ok(dirs[5] !== null, "tick 6: still inside the hold when fruit lands");
  assert.deepEqual(dirs.slice(6, 9), [null, null, null], "ticks 7–9: fruit grace — driver resumes");
  assert.ok(dirs[9] !== null, "tick 10: grace over, still wedged → re-escape");
  assert.equal(g.state().episodesThisRun, 2, "the re-escape opened a fresh episode");
});

test("detection is deterministic (no RNG)", () => {
  clearCorpus();
  const opts = { fruitTicks: 100, dispWindow: 4, dispThreshold: 2, escapeTicks: 3, escapeCooldown: 2 };
  const run = () => {
    const g = createStuckGuard(opts);
    const { verdicts } = simulate(g, { ticks: 30, driver: loop, follow: false });
    g.onDeath({ x: 0, y: 0 }); // close the open episode so the corpus is comparable
    return { dirs: verdicts.map((v) => v.dir), eps: parseCorpus() };
  };
  const runA = run();
  clearCorpus();
  const runB = run();
  assert.deepEqual(runA.dirs, runB.dirs);
  const strip = (eps) => eps.map(({ startedAt, endedAt, ...rest }) => rest);
  assert.deepEqual(strip(runA.eps), strip(runB.eps));
  assert.ok(runA.eps.length >= 1, "episode actually recorded");
});

test("corpus caps at CORPUS_CAP, oldest dropped", () => {
  clearCorpus();
  const g = createStuckGuard({ fruitTicks: 2, dispWindow: 1000, dispThreshold: 0 });
  const total = CORPUS_CAP + 6;
  for (let i = 0; i < total; i++) {
    simulate(g, { ticks: 3, driver: straight });
    g.onDeath(null);
  }
  assert.equal(corpusSize(), CORPUS_CAP, `buffer capped at ${CORPUS_CAP}`);
  const eps = parseCorpus();
  assert.equal(eps.length, CORPUS_CAP);
  assert.ok(eps.every((e) => e.resolution === "died"));
  // Oldest dropped: the survivors are the most recent episodes.
  assert.ok(eps[0].startedAtTick > 0);
});

test("state() exposes live detector fields for headless repro", () => {
  clearCorpus();
  const g = createStuckGuard({ fruitTicks: 4, dispWindow: 1000, dispThreshold: 0 });
  simulate(g, { ticks: 6, driver: straight });
  const st = g.state();
  assert.equal(typeof st.ticks, "number");
  assert.equal(st.ticksSinceFruit, 6);
  assert.equal(st.fruitTicks, 4);
  assert.equal(st.stuck, true);
  assert.equal(st.episodeOpen, true);
  assert.equal(st.episodesThisRun, 1);
  assert.equal(st.corpusSize, 0, "open episode not yet in corpus");
});

// ---- worm#58: state-recurrence ring (wide-loop detection) ----------------

// Rectangular-circuit driver: turns RIGHT at the end of each leg, tracing an
// a×b rectangle of perimeter 2(a+b) — with follow:false the guard's overrides
// never touch it, so the head laps the exact circuit and every state
// (x, y, dir) repeats with period 2(a+b).
function rectLoop(a, b) {
  const legs = [a, b, a, b]; // RIGHT, DOWN, LEFT, UP leg lengths
  let stepsInLeg = 0;
  let legIdx = 0;
  let dir = 0;
  return () => {
    stepsInLeg++;
    if (stepsInLeg > legs[legIdx]) {
      stepsInLeg = 1;
      legIdx = (legIdx + 1) % 4;
      dir = (dir + 1) % 4; // corner: turn right
    }
    return dir;
  };
}

test("wide rectangular loop trips the recurrence ring (the window misses it)", () => {
  clearCorpus();
  const g = createStuckGuard({});
  // 14×10 circuit: perimeter 48 — doesn't divide dispWindow (40), and points
  // 8 steps apart on it are ≥8 apart Manhattan, so displacement reads a
  // healthy ≥8 every tick and never fires. The 64-slot recurrence ring sees
  // the exact (x, y, dir) state repeat at tick 49 (the state at tick 1).
  const { verdicts } = simulate(g, { ticks: 60, driver: rectLoop(14, 10), follow: false });
  assert.ok(
    verdicts.slice(0, 48).every((v) => v.dir === null && !v.stuck),
    "nothing fires before the first exact state repeat"
  );
  const fire = verdicts[48]; // tick 49 = first repeat of the tick-1 state
  assert.equal(fire.trigger, "recurrence");
  assert.ok(fire.stuck && fire.escaping);
  assert.ok(fire.dir !== null);
  assert.notEqual(fire.dir, 2, "driver heading was 0 → reversal 2 must not be chosen");
  // The recurrence trigger rides into the corpus episode.
  g.onDeath({ x: 0, y: 0 });
  const eps = parseCorpus();
  assert.equal(eps.length, 1);
  assert.equal(eps[0].trigger, "recurrence");
});

test("eating fruit resets the recurrence ring", () => {
  clearCorpus();
  const g = createStuckGuard({});
  // Same wide circuit, fruit every 20 ticks: the ring clears on every meal so
  // states never accumulate a repeat; the fruit clock (20 < 110) and the
  // displacement window (perimeter 48) can't fire either.
  const { verdicts } = simulate(g, {
    ticks: 100, driver: rectLoop(14, 10), follow: false, fruitEvery: 20,
  });
  assert.ok(verdicts.every((v) => v.dir === null), "no escape while feeding");
  assert.ok(verdicts.every((v) => !v.stuck), "never reports stuck");
  assert.equal(g.state().episodesThisRun, 0);
});

test("state() exposes the recurrence ring fields (worm#58)", () => {
  clearCorpus();
  const g = createStuckGuard({});
  simulate(g, { ticks: 49, driver: rectLoop(14, 10), follow: false });
  const st = g.state();
  assert.equal(st.recurWindow, 64, "fixed 64-slot ring per the issue");
  assert.equal(st.recurHits, 1, "the tick-49 state repeats the tick-1 state");
  assert.equal(st.recurStuck, true);
});

// ---- worm#58: phase-aware escape steering (target + bounded area) ---------

// Lethal-only oracle, mirroring game.js blockedAhead semantics since worm#58:
// a straight-line step probe that reports LETHAL matter only. Phase-zone
// cells (district blocks / pylons / slabs) read OPEN — the worm moves through
// them — while body cells block like before.
function lethalOnly(bodyCells, phaseCells = []) {
  const body = new Set(bodyCells.map(([x, y]) => `${x},${y}`));
  const phase = new Set(phaseCells.map(([x, y]) => `${x},${y}`));
  const blocked = (head, dir, steps) => {
    const x = head.x + DIRS[dir].x * steps;
    const y = head.y + DIRS[dir].y * steps;
    return body.has(`${x},${y}`); // phase cells deliberately NOT blocked
  };
  return { blocked, phase, body };
}

test("phase-aware escape steers at the fruit across phaseable matter", () => {
  clearCorpus();
  const g = createStuckGuard({ fruitTicks: 3, dispWindow: 1000, dispThreshold: 0 });
  // Phase-zone district blocks straight ahead at x=3..4 (move-through), one
  // body cell off-lane at (0,1), fruit far ahead at (12,0). The escape must
  // hold the fruit heading and phase straight through the blocks — not
  // circle around them the way the old isDanger-reading probe would.
  const { blocked } = lethalOnly([[0, 1]], [[3, -1], [3, 0], [3, 1], [4, 0], [4, 1]]);
  assert.equal(blocked({ x: 0, y: 0 }, 0, 3), false, "phase-zone cell (3,0) reads OPEN to the probe");
  assert.equal(blocked({ x: 0, y: 0 }, 1, 1), true, "body cell (0,1) still blocks");
  const { verdicts } = simulate(g, {
    ticks: 10, driver: straight, blocked, target: { x: 12, y: 0 },
  });
  assert.equal(verdicts[2].trigger, "fruit");
  assert.equal(verdicts[2].dir, 0, "fruit dead ahead: escape holds the fruit heading");
  assert.deepEqual(
    verdicts.slice(2, 10).map((v) => v.dir),
    [0, 0, 0, 0, 0, 0, 0, 0],
    "every held tick re-steers at the fruit — straight through the phase zone"
  );
});

test("lethal body in the fruit lane reroutes the escape — never crossed", () => {
  clearCorpus();
  const g = createStuckGuard({ fruitTicks: 2, dispWindow: 1000, dispThreshold: 0 });
  // Body wall at x=3 (y=-1..1) is LETHAL to the probe; fruit at (4,0) sits
  // behind it. The escape charges the fruit lane while it is open, reroutes
  // the moment the wall becomes the immediate next cell, and — the hard
  // guarantee — never enters a lethal body cell.
  const { blocked } = lethalOnly([[3, -1], [3, 0], [3, 1]]);
  let dir = 0;
  const head = { x: 0, y: 0 };
  const seen = [];
  for (let t = 1; t <= 24; t++) {
    dir = straight(dir, t);
    const v = g.tick({ head: { ...head }, dirIdx: dir, sensors: SENSORS, blocked, target: { x: 4, y: 0 }, area: null });
    seen.push(v);
    if (v.dir !== null) dir = v.dir; // game.js applies the override
    head.x += DIRS[dir].x;
    head.y += DIRS[dir].y;
    assert.ok(
      ![[3, -1], [3, 0], [3, 1]].some(([bx, by]) => bx === head.x && by === head.y),
      `tick ${t}: head entered a lethal body cell (${head.x},${head.y})`
    );
  }
  assert.equal(seen[1].dir, 0, "fruit lane open up to (2,0): escape holds the fruit heading");
  assert.equal(seen[2].dir, 1, "body wall now immediate: reroute around it (down)");
});

test("bounded area score breaks fruit-heading ties away from coils", () => {
  clearCorpus();
  // Fruit diagonal at (3,3): DOWN and RIGHT both align +1. The open-space
  // fallback ties at maxRun and the fixed candidate order takes DOWN — a
  // 2-cell coil pocket would win the same tie. A bounded flood-fill marking
  // DOWN as a coil must flip the choice to the open RIGHT.
  const target = { x: 3, y: 3 };
  const pickWith = (area) => {
    clearCorpus();
    const g = createStuckGuard({ fruitTicks: 3, dispWindow: 1000, dispThreshold: 0 });
    const { verdicts } = simulate(g, { ticks: 4, driver: straight, target, area });
    return verdicts[2].dir;
  };
  assert.equal(pickWith(null), 1, "without area: candidate order takes DOWN");
  assert.equal(pickWith((head, dir) => (dir === 1 ? 2 : 40)), 0, "area flips the tie away from the coil");
});