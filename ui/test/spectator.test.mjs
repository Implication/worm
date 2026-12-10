// Spectator controller tests (worm#68).
//
// Work item 2: "Freely hop between evolving worlds (CYBER, GARDEN, VOLCANO,
// HALLOWEEN) in spectator Free Cam without interrupting the living simulation."
// These tests pin the world roster, the Free-Cam-on-enter behavior, and the
// hop/cycle logic. The hop is a presentation swap (onHop -> applyWorld in the
// app), so the living simulation is never paused to change worlds.
import test from "node:test";
import assert from "node:assert/strict";
import { createSpectator, SPECTATOR_WORLDS } from "../src/spectator.js";

test("the spectator roster is exactly the four issue-named worlds", () => {
  assert.deepEqual(SPECTATOR_WORLDS, ["CYBER", "GARDEN", "VOLCANO", "HALLOWEEN"]);
});

test("toggle activates spectator and enables Free Cam on enter (once)", () => {
  const game = { env: { theme: "CYBER" } };
  let freeCamCalls = 0;
  const events = [];
  const s = createSpectator(game, {
    enableFreeCam: () => { freeCamCalls++; },
    onToggle: (a) => events.push(a),
  });
  assert.equal(s.active, false);
  assert.equal(s.toggle(), true);
  assert.equal(s.active, true);
  assert.equal(freeCamCalls, 1, "entering spectator detaches the camera");
  assert.deepEqual(events, [true]);
  assert.equal(s.toggle(), false);
  assert.equal(freeCamCalls, 1, "leaving does not re-toggle the camera");
  assert.deepEqual(events, [true, false]);
});

test("hop switches world via onHop; rejects themes outside the roster", () => {
  const game = { env: { theme: "CYBER" } };
  const hops = [];
  const s = createSpectator(game, { onHop: (t) => hops.push(t) });
  assert.equal(s.hop("GARDEN"), true);
  assert.deepEqual(hops, ["GARDEN"]);
  assert.equal(s.hop("MATRIX"), false, "MATRIX is a theme but not a spectator world");
  assert.equal(s.hop("NOWHERE"), false);
  assert.deepEqual(hops, ["GARDEN"], "rejected themes never fire a hop");
});

test("hopNext cycles the roster in order and wraps both directions", () => {
  const game = { env: { theme: "CYBER" } };
  const hops = [];
  const s = createSpectator(game, {
    onHop: (t) => { hops.push(t); game.env.theme = t; },
  });
  assert.equal(s.hopNext(), "GARDEN");
  assert.equal(s.hopNext(), "VOLCANO");
  assert.equal(s.hopNext(), "HALLOWEEN");
  assert.equal(s.hopNext(), "CYBER", "wraps forward to the first world");
  assert.equal(s.hopNext(-1), "HALLOWEEN", "wraps backward from the first world");
  assert.deepEqual(hops, ["GARDEN", "VOLCANO", "HALLOWEEN", "CYBER", "HALLOWEEN"]);
});

test("hopNext from a non-roster theme starts the cycle at the first world", () => {
  const game = { env: { theme: "MATRIX" } }; // a real theme, not a spectator world
  const seen = [];
  const s = createSpectator(game, { onHop: (t) => { seen.push(t); game.env.theme = t; } });
  assert.equal(s.hopNext(), "GARDEN");
  assert.deepEqual(seen, ["GARDEN"]);
});

test("current() tracks the live theme (hop is a live presentation swap)", () => {
  const game = { env: { theme: "CYBER" } };
  const s = createSpectator(game, { onHop: (t) => { game.env.theme = t; } });
  assert.equal(s.current(), "CYBER");
  s.hop("VOLCANO");
  assert.equal(s.current(), "VOLCANO");
  assert.deepEqual(s.worlds(), ["CYBER", "GARDEN", "VOLCANO", "HALLOWEEN"]);
});