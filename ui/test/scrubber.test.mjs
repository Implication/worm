// Timeline Scrubber controller tests (worm#68).
//
// The acceptance criterion is "Scrubber rewinds deterministically (Tick N
// reproduces exactly)". These tests drive a real sim run the same way game.js
// does (create world, step, record headings), then scrub and assert the
// scrubbed world matches the live world captured at that tick — and that a
// full-length scrub reproduces the live final state bit-for-bit.
import test from "node:test";
import assert from "node:assert/strict";
import * as sim from "../src/sim.js";
import { createChronicle } from "../src/chronicle.js";
import { createScrubber } from "../src/chronicle-scrubber.js";

function snap(g) {
  return JSON.stringify({
    worm: g.worm,
    foods: g.foods,
    rocks: g.rocks,
    score: g.score,
    dirIdx: g.dirIdx,
    tick: g.tick,
    gameOver: g.gameOver,
  });
}

// Build a live run + chronicle exactly like game.js: create the world, step it
// while recording each chosen heading, snapshotting the world after every tick.
function buildRun(config, steps, dirAt) {
  const world = sim.createWorld(config);
  const chronicle = createChronicle();
  chronicle.beginRun({ config });
  const g = { ...world, chronicle, _runConfig: config, paused: false };
  const snapshots = [snap(g)];
  for (let t = 0; t < steps; t++) {
    const dir = dirAt(t);
    chronicle.recordTick(dir);
    sim.stepWorld(g, config, dir);
    snapshots.push(snap(g));
  }
  return { g, snapshots };
}

test("scrubber replays to any tick and restores the live world on exit", () => {
  const config = { seed: 42, sandbox: false, walls: "WRAP", obstacles: "CLEAR", food: "FEAST", aiMode: true, fruits: ["apple"] };
  const { g, snapshots } = buildRun(config, 60, (t) => (t * 7 + 3) % 4);
  assert.equal(g.chronicle.lastTick(), 60);

  const scrubber = createScrubber(g);
  scrubber.enterReview(20);
  assert.equal(scrubber.reviewing, true);
  assert.equal(g.paused, true, "live sim is frozen while reviewing");
  assert.equal(snap(g), snapshots[20], "tick 20 reproduces the live tick-20 world");

  scrubber.scrubTo(5);
  assert.equal(snap(g), snapshots[5]);
  scrubber.scrubTo(60);
  assert.equal(snap(g), snapshots[60]);

  scrubber.scrubTo(9999); // clamped to the live head
  assert.equal(scrubber.tick, 60);

  scrubber.exitReview();
  assert.equal(scrubber.reviewing, false);
  assert.equal(g.paused, false, "live sim resumes on exit");
  assert.equal(snap(g), snapshots[60], "live world restored exactly");
});

test("scrubbed Tick N reproduces exactly across independent scrubs", () => {
  const config = { seed: 7, sandbox: false, walls: "SOLID", obstacles: "MAZE", food: "SINGLE", aiMode: true, fruits: ["apple", "cherry"] };
  const { g, snapshots } = buildRun(config, 200, (t) => (t * 13 + (t % 5)) % 4);
  const liveFinal = snapshots[200];

  const scrubber = createScrubber(g);
  scrubber.enterReview(123);
  const a = snap(g);
  scrubber.exitReview();
  scrubber.enterReview(123);
  const b = snap(g);
  assert.equal(a, b, "two scrubs to the same tick are identical");
  assert.equal(a, snapshots[123], "and both match the live tick-123 world");

  scrubber.scrubTo(200);
  assert.equal(snap(g), liveFinal, "full-length scrub reproduces the live final state");
  scrubber.exitReview();
});

test("scrubber survives death/respawn generations (chronicle keeps counting)", () => {
  // AI mode auto-respawns on death; the chronicle tick keeps counting so the
  // scrubber can rewind across generations. Oscillate into the wall to force
  // repeated boundary deaths in a SOLID arena.
  const config = { seed: 99, sandbox: false, walls: "SOLID", obstacles: "CLEAR", food: "FEAST", aiMode: true, fruits: ["apple"] };
  const { g, snapshots } = buildRun(config, 120, (t) => (t % 2 === 0) ? 1 : 0);
  assert.equal(g.chronicle.lastTick(), 120, "chronicle tick counts across respawns");
  const scrubber = createScrubber(g);
  scrubber.enterReview(g.chronicle.lastTick());
  assert.equal(snap(g), snapshots[120]);
  scrubber.scrubTo(0);
  assert.equal(snap(g), snapshots[0], "can rewind to the barren start across generations");
  scrubber.exitReview();
  assert.equal(snap(g), snapshots[120]);
});

test("enterReview at tick 0 shows the barren starting world", () => {
  const config = { seed: 5, sandbox: false, walls: "WRAP", obstacles: "CLEAR", food: "FEAST", aiMode: true, fruits: ["apple"] };
  const { g, snapshots } = buildRun(config, 30, (t) => (t * 3) % 4);
  const scrubber = createScrubber(g);
  scrubber.enterReview(0);
  assert.equal(snap(g), snapshots[0], "tick 0 is the createWorld opening state");
  assert.equal(g.score, 0);
  scrubber.exitReview();
});