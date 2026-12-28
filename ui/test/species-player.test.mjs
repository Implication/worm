import test from "node:test";
import assert from "node:assert/strict";
import { installDomStubs } from "../../train/harvest_corpus.mjs";

installDomStubs();
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
const { game, gameLoop } = await import("../src/game.js");

test("player sprinter loop uses the burst cadence", () => {
  game.aiMode = true;
  game.llmDrive = null;
  game.paused = true;
  game.species = "SPRINT";
  game.speciesTick = 0;
  game.env.speed = "TURBO";
  game.lastTick = 0;
  gameLoop(51);
  assert.equal(game.lastTick, 51, "51 ms must trigger the 50 ms dash interval");
});
