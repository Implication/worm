// Spectator controller tests (worm#68 / worm#122).
//
// Work item 2 (worm#68): "Freely hop between evolving worlds (CYBER, GARDEN,
// VOLCANO, DUSK) in spectator Free Cam without interrupting the living
// simulation." Work item 1 (worm#122): one Observe entry/exit in the existing
// spectator control group — the camera action lives in the app's onToggle
// hook (renderer wiring), so the controller stays pure: it owns the active
// flag, the roster and the hops, and reconciles external state via setActive
// without firing hooks. The hop is a presentation swap (onHop -> applyWorld
// in the app), so the living simulation is never paused to change worlds.
import test from "node:test";
import assert from "node:assert/strict";
import { createSpectator, SPECTATOR_WORLDS } from "../src/spectator.js";

test("the spectator roster is exactly the issue-named worlds", () => {
  assert.deepEqual(SPECTATOR_WORLDS, ["CYBER", "GARDEN", "VOLCANO", "DUSK", "CHRISTMAS", "ARCTIC"]);
});

test("toggle reports Observe enter/exit through onToggle and never touches the camera itself", () => {
  const game = { env: { theme: "CYBER" } };
  const events = [];
  const s = createSpectator(game, {
    onToggle: (a) => events.push(a),
  });
  assert.equal(s.active, false);
  assert.equal(s.toggle(), true);
  assert.equal(s.active, true);
  assert.deepEqual(events, [true], "entering reports once");
  assert.equal(s.toggle(), false);
  assert.equal(s.active, false);
  assert.deepEqual(events, [true, false], "leaving reports once");
  // The controller has no camera hook at all: the app wires the Observe
  // session (voxel3D.setObserve) in its onToggle implementation.
  assert.equal("enableFreeCam" in s, false);
});

test("setActive reconciles with the renderer without firing hooks", () => {
  const game = { env: { theme: "CYBER" } };
  const events = [];
  const s = createSpectator(game, { onToggle: (a) => events.push(a) });
  // Escape / Free Cam takeover / 2D fallback all end Observe outside the
  // button path — reconciliation must be silent.
  assert.equal(s.setActive(true), true);
  assert.equal(s.active, true);
  assert.deepEqual(events, [], "reconciliation never reports");
  assert.equal(s.setActive(false), false);
  assert.equal(s.active, false);
  assert.deepEqual(events, []);
  // and the flag still works as a plain toggle afterwards
  assert.equal(s.toggle(), true);
  assert.deepEqual(events, [true]);
});

test("hop switches world via onHop; rejects themes outside the roster", () => {
  const game = { env: { theme: "CYBER" } };
  const hops = [];
  const s = createSpectator(game, { onHop: (t) => hops.push(t) });
  assert.equal(s.hop("GARDEN"), true);
  assert.deepEqual(hops, ["GARDEN"]);
  assert.equal(s.hop("DESERT"), false, "DESERT is a theme but not a spectator world");
  assert.equal(s.hop("NOWHERE"), false);
  assert.deepEqual(hops, ["GARDEN"], "rejected themes never fire a hop");
});

test("DUSK is directly hoppable, cycles through hopNext, and retires HALLOWEEN", () => {
  const game = { env: { theme: "CYBER" } };
  const hops = [];
  const s = createSpectator(game, {
    onHop: (t) => { hops.push(t); game.env.theme = t; },
  });
  assert.equal(s.hop("DUSK"), true);
  assert.equal(s.hop("HALLOWEEN"), false);
  assert.equal(s.hopNext(), "CHRISTMAS", "cycles out of DUSK");
  assert.equal(s.hopNext(-1), "DUSK", "cycles back into DUSK");
  assert.deepEqual(hops, ["DUSK", "CHRISTMAS", "DUSK"]);
});

test("hopNext cycles the roster in order and wraps both directions", () => {
  const game = { env: { theme: "CYBER" } };
  const hops = [];
  const s = createSpectator(game, {
    onHop: (t) => { hops.push(t); game.env.theme = t; },
  });
  assert.equal(s.hopNext(), "GARDEN");
  assert.equal(s.hopNext(), "VOLCANO");
  assert.equal(s.hopNext(), "DUSK");
  assert.equal(s.hopNext(), "CHRISTMAS");
  assert.equal(s.hopNext(), "ARCTIC");
  assert.equal(s.hopNext(), "CYBER", "wraps forward to the first world");
  assert.equal(s.hopNext(-1), "ARCTIC", "wraps backward from the first world");
  assert.deepEqual(hops,
    ["GARDEN", "VOLCANO", "DUSK", "CHRISTMAS", "ARCTIC", "CYBER", "ARCTIC"]);
});

test("hopNext from a non-roster theme starts the cycle at the first world", () => {
  const game = { env: { theme: "DESERT" } }; // a real theme, not a spectator world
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
  assert.deepEqual(s.worlds(), ["CYBER", "GARDEN", "VOLCANO", "DUSK", "CHRISTMAS", "ARCTIC"]);
});

test("Observe rotation follows the injected cadence and cycles through the roster", () => {
  const game = { env: { theme: "CYBER" } };
  const hops = [];
  const s = createSpectator(game, {
    onHop: (t) => { hops.push(t); game.env.theme = t; },
  }, { rotationMs: 1000 });

  assert.equal(s.tick(0), null, "inactive Observe never rotates");
  s.setActive(true, 0);
  assert.equal(s.tick(999), null);
  assert.equal(s.tick(1000), "GARDEN");
  assert.equal(s.tick(1999), null);
  assert.equal(s.tick(2000), "VOLCANO");
  assert.deepEqual(hops, ["GARDEN", "VOLCANO"]);
});

test("an external world change restarts the rotation cadence", () => {
  const game = { env: { theme: "CYBER" } };
  const hops = [];
  const s = createSpectator(game, {
    onHop: (t) => { hops.push(t); game.env.theme = t; },
  }, { rotationMs: 1000 });
  s.setActive(true, 0);
  game.env.theme = "DUSK";
  assert.equal(s.tick(500), null);
  assert.equal(s.tick(1499), null);
  assert.equal(s.tick(1500), "CHRISTMAS");
  assert.deepEqual(hops, ["CHRISTMAS"]);
});

test("rotation lock and manual hops pause the automatic tour without ending Observe", () => {
  const game = { env: { theme: "CYBER" } };
  const hops = [];
  const s = createSpectator(game, {
    onHop: (t) => { hops.push(t); game.env.theme = t; },
  }, { rotationMs: 1000 });
  s.setActive(true, 0);
  assert.equal(s.toggleRotationLock(0), true);
  assert.equal(s.tick(5000), null);
  assert.equal(s.active, true);
  assert.equal(s.toggleRotationLock(5000), false);
  assert.equal(s.tick(5999), null);
  assert.equal(s.tick(6000), "GARDEN");
  assert.equal(s.hop("VOLCANO", 6000), true);
  assert.equal(s.tick(6999), null, "a manual hop starts a fresh cadence");
  assert.equal(s.tick(7000), "DUSK");
  assert.deepEqual(hops, ["GARDEN", "VOLCANO", "DUSK"]);
  s.setActive(false, 7000);
  assert.equal(s.tick(8000), null);
});
