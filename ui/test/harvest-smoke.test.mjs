// Headless harvest smoke test (worm#64 work item 1): the harvest harness
// drives the live sim end-to-end under `node --test`. Kept tiny (a few
// hundred ticks) so the suite stays fast; the full 5,000-run matrix lives in
// train/harvest_corpus.mjs (--harvest / --benchmark / --smoke).
//
// Pinned here:
//  * both policies produce valid run records (the benchmark gate's input),
//  * captured corpus episodes carry 12-dim v2 startSensors (current policy),
//  * the FORAGER benchmark-comparability pin holds and the override seam is
//    cleared after every run,
//  * seeded runs reproduce bit-for-bit (same policy+cfg+runSeed => same
//    record), which is what makes the before/after gate meaningful.
import test from "node:test";
import assert from "node:assert/strict";

// Side effect: DOM stubs installed + sim modules loaded; the isMain guard
// keeps the harvester CLI from running on import.
const { runEpisode } = await import("../../train/harvest_corpus.mjs");
const { game } = await import("../src/game.js");

const ARENA_MAZE = {
  mode: "arena", walls: "WRAP", obstacles: "MAZE", food: "FEAST",
  speed: "TURBO", theme: "CYBER",
};

test("current policy: valid run record, FORAGER pin, 12-dim corpus episodes", () => {
  const { record, episodeLines } = runEpisode("current", { ...ARENA_MAZE, runSeed: 11 }, 400);
  assert.equal(record.v, 1);
  assert.equal(record.kind, "run");
  assert.equal(record.lane, "arena");
  assert.equal(record.policy, "current");
  assert.equal(record.ticks, 400);
  assert.ok(Number.isInteger(record.apples) && record.apples >= 0);
  assert.ok(Number.isInteger(record.deaths) && record.deaths >= 0);
  assert.ok(Number.isInteger(record.interventions) && record.interventions >= 0);
  assert.equal(game.species, "FORAGER", "benchmark comparability pin (worm#64)");
  assert.equal(game.pilotOverride, null, "override seam cleared after the run");
  for (const line of episodeLines.split("\n").filter(Boolean)) {
    const ep = JSON.parse(line);
    assert.ok(Array.isArray(ep.startSensors), "episode carries startSensors");
    assert.equal(ep.startSensors.length, 12, "corpus episodes carry v2 12-dim sensors");
  }
});

test("legacy policy: v1 replay produces valid benchmark-baseline records", () => {
  const { record } = runEpisode("legacy", { ...ARENA_MAZE, runSeed: 11 }, 400);
  assert.equal(record.policy, "legacy");
  assert.equal(record.lane, "arena");
  assert.equal(record.ticks, 400);
  assert.ok(record.apples >= 0 && record.interventions >= 0);
});

test("seeded runs reproduce bit-for-bit (gate comparability)", () => {
  const cfg = { mode: "sandbox", seed: 4242, speed: "TURBO", theme: "CYBER", runSeed: 7 };
  const a = runEpisode("current", cfg, 200).record;
  const b = runEpisode("current", cfg, 200).record;
  assert.deepEqual(a, b);
});