import test from "node:test";
import assert from "node:assert/strict";

const stubEl = () => ({
  textContent: "", innerHTML: "", className: "", value: "", src: "",
  style: {}, dataset: {},
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  appendChild() {}, remove() {}, addEventListener() {}, removeEventListener() {},
  getContext: () => new Proxy({}, { get: (t, p) => (p === "canvas" ? {} : () => {}) }),
  width: 0, height: 0, clientWidth: 600,
  querySelector: () => null, querySelectorAll: () => [],
});
globalThis.document = {
  getElementById: () => stubEl(), createElement: () => stubEl(),
  querySelector: () => null, querySelectorAll: () => [], addEventListener() {},
  body: stubEl(), head: stubEl(),
};
globalThis.window = globalThis;
globalThis.location = { search: "", href: "http://localhost/", protocol: "http:" };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
globalThis.fetch = async () => ({ json: async () => ({ ok: false }) });

const { game, resetGame, stepGame } = await import("../src/game.js");
const sim = await import("../src/sim.js");
const { createScrubber } = await import("../src/chronicle-scrubber.js");
const { buildEnvelope, parseReplayText, resolveHistoryContext, simConfigFor } = await import("../src/replay-envelope.js");

function makeReview() {
  if (game.scrubber?.reviewing) game.scrubber.exitReview();
  game.scrubber = null;
  game.aiMode = false;
  game.paused = false;
  resetGame();
  for (const dir of [0, 0, 0]) {
    sim.stepWorld(game, game._runConfig, dir);
    game.replay.recordTick(dir);
    game.tick = game.replay.tick;
  }
  const liveDirs = game.replay.dirs();
  const built = buildEnvelope(game);
  assert.equal(built.ok, true);
  const parsedResult = parseReplayText(JSON.stringify(built.envelope));
  assert.equal(parsedResult.ok, true);
  const parsed = parsedResult.envelope;
  const ctx = resolveHistoryContext(parsed);
  const scrubber = createScrubber(game, {});
  assert.equal(scrubber.loadHistory({
    dirs: parsed.dirs,
    end: parsed.tickBounds.end,
    events: parsed.events,
    simConfig: simConfigFor(parsed, ctx),
    render: { seed: parsed.seed, obstacles: parsed.config.obstacles, chron: ctx.chron, arch: ctx.arch, ledger: ctx.ledger },
  }), true);
  scrubber.enterReview(1);
  return { scrubber, liveDirs };
}

test("review cannot unpause the live stepper", () => {
  const { scrubber, liveDirs } = makeReview();
  game.paused = false;
  stepGame();
  assert.deepEqual(game.replay.dirs(), liveDirs);
  scrubber.exitReview();
  assert.deepEqual(game.replay.dirs(), liveDirs);
});

test("reset during review cannot replace the live replay log", () => {
  const { scrubber, liveDirs } = makeReview();
  resetGame();
  assert.deepEqual(game.replay.dirs(), liveDirs);
  scrubber.exitReview();
  assert.deepEqual(game.replay.dirs(), liveDirs);
});
