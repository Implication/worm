// Autopilot parity + sensor-contract tests (worm#64).
//
// Three guarantees, one file:
//
//  1. VALUE PARITY — the acceptance criterion "`/` and `/api/step` run the
//     same weights": src/weights.rs (server) and ui/src/autopilot-weights.js
//     (client) are emitted from ONE training run; this test re-parses both
//     artifacts and asserts value-for-value equality of every tensor.
//  2. SELFTEST PARITY — the /api/selftest battery (AUTO_SELFTEST_NATIVE in
//     src/autopilot_selftest.rs) pins the trained net's invariant actions;
//     re-deriving every vector through ui/src/pilot.js::runPilotStep (the
//     Math.fround f32-faithful chain) proves the client derives the same
//     actions as the server.
//  3. SENSOR CONTRACT — computeSensors emits the 12-dim v2 vector with the
//     clean semantics train/build_autopilot_brain.py mirrors: lethal-only
//     danger, its own phase channel, drought + coil pressure, fruit frame.
//
// The live sim needs DOM stubs: importing train/harvest_corpus.mjs installs
// them (idempotent installDomStubs) and evaluates the sim module graph; its
// isMain guard keeps the CLI from running on import.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  AUTO_W1, AUTO_B1, AUTO_W2, AUTO_B2, AUTO_INPUT, AUTO_HIDDEN,
} from "../src/autopilot-weights.js";
import { runPilotStep } from "../src/pilot.js";
import { DIRS } from "../src/data.js";
import { cellSolid, cellBlocked } from "../src/sandbox.js";

// Side effect: DOM stubs installed + sim modules loaded (isMain-guarded CLI).
await import("../../train/harvest_corpus.mjs");
const {
  game, setSandbox, computeSensors, isLethal, isDanger, isPhaseable,
  nextPos, hitsBody, nearestFood, openArea, FLOOD_CAP,
} = await import("../src/game.js");

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Parse `pub const NAME: [f32; N] = [ ... ];` out of generated Rust. */
function parseRustArray(src, name) {
  const m = src.match(new RegExp(`pub const ${name}: \\[f32; (\\d+)\\] = \\[([\\s\\S]*?)\\];`));
  assert.ok(m, `${name} not found in generated Rust`);
  const declared = Number(m[1]);
  const vals = m[2].split(",").map((s) => s.trim()).filter(Boolean).map(Number);
  assert.equal(vals.length, declared, `${name}: literal count != declared length`);
  return vals;
}

const weightsRs = fs.readFileSync(path.join(REPO, "src/weights.rs"), "utf8");
const selftestRs = fs.readFileSync(path.join(REPO, "src/autopilot_selftest.rs"), "utf8");

test("client weights are value-identical to the server tensors (one source of truth)", () => {
  assert.equal(AUTO_INPUT, 12);
  assert.equal(AUTO_HIDDEN, 16);
  // Both emitters format with .9g (the shortest format that round-trips
  // every IEEE-754 f32), so the parsed values must be EQUAL, not merely
  // f32-close.
  assert.deepEqual(AUTO_W1, parseRustArray(weightsRs, "AUTO_W1"));
  assert.deepEqual(AUTO_B1, parseRustArray(weightsRs, "AUTO_B1"));
  assert.deepEqual(AUTO_W2, parseRustArray(weightsRs, "AUTO_W2"));
  assert.deepEqual(AUTO_B2, parseRustArray(weightsRs, "AUTO_B2"));
  // Shape sanity: W1 = HIDDEN×INPUT, W2 = 3×HIDDEN.
  assert.equal(AUTO_W1.length, AUTO_HIDDEN * AUTO_INPUT);
  assert.equal(AUTO_B1.length, AUTO_HIDDEN);
  assert.equal(AUTO_W2.length, 3 * AUTO_HIDDEN);
  assert.equal(AUTO_B2.length, 3);
});

test("client net reproduces the /api/selftest battery (f32 action parity)", () => {
  // (name, 12-dim v2 vector, expected action) tuples from the Rust battery.
  const re = /\(\("([^"]+)"\),\s*\[([^\]]*)\],\s*(\d+)\)/g;
  const battery = [];
  let m;
  while ((m = re.exec(selftestRs)) !== null) {
    battery.push({
      name: m[1],
      vec: m[2].split(",").map((s) => Number(s.trim())),
      want: Number(m[3]),
    });
  }
  assert.ok(battery.length >= 6, "expected the invariant-probe battery");
  for (const { name, vec, want } of battery) {
    assert.equal(vec.length, 12, `${name}: battery vector must be 12-dim v2`);
    assert.equal(runPilotStep(vec).action, want,
      `${name}: client action != server battery expectation`);
  }
});

test("computeSensors: 12-dim v2 contract, lethal-only danger + own phase channel", () => {
  setSandbox(false); // arena reset; game.stuck + foods exist
  game.aiMode = true;
  const head = game.worm[0];
  const dS = game.dirIdx;
  const dL = (dS + 3) % 4;
  const dR = (dS + 1) % 4;
  const s = computeSensors();
  assert.equal(s.length, 12);

  // Every dim cross-checks against the exported primitives — the trainer's
  // sensor port (build_autopilot_brain.py) mirrors exactly these.
  assert.equal(s[0], isLethal(nextPos(head, dS)) ? 1 : 0);
  assert.equal(s[1], isLethal(nextPos(head, dL)) ? 1 : 0);
  assert.equal(s[2], isLethal(nextPos(head, dR)) ? 1 : 0);
  for (const i of [3, 4, 5]) assert.equal(s[i], 0, "arena has no phaseable terrain");
  const target = nearestFood(head) || { x: 10, y: 8 };
  const dx = target.x - head.x;
  const dy = target.y - head.y;
  const fwd = dx * DIRS[dS].x + dy * DIRS[dS].y;
  const right = dx * DIRS[dR].x + dy * DIRS[dR].y;
  assert.equal(s[6], fwd > 0 ? 1 : 0);
  assert.equal(s[7], right < 0 ? 1 : 0);
  assert.equal(s[8], right > 0 ? 1 : 0);
  assert.equal(s[9], fwd < 0 && right === 0 ? 1 : 0);
  const st = game.stuck.state();
  assert.equal(s[10], Math.min(1, st.ticksSinceFruit / st.fruitTicks));
  assert.equal(s[11], openArea(head, dS) / FLOOD_CAP);

  // Lethal-only semantics: a body segment straight ahead reads dangerS=1
  // (it kills) but phaseS=0 (it is not terrain). This is the worm#64 split —
  // v1 folded both domains into `danger`.
  game.worm = [{ x: 5, y: 5 }, { x: 6, y: 5 }, { x: 7, y: 5 }];
  game.dirIdx = 0; // RIGHT -> next cell (6,5) is own body
  const body = computeSensors();
  assert.equal(body[0], 1, "self-body ahead must read as lethal danger");
  assert.equal(body[3], 0, "self-body is not phaseable terrain");
});

test("sandbox: terrain phases (never lethal); v1 danger conflated the domains", () => {
  setSandbox(true, 1337);
  const head = game.worm[0];
  let solidChecked = 0;
  let propPhaseChecked = 0;
  // Spawn sits in the SAFE_RADIUS clear zone, so scan well past it.
  for (let dx = -10; dx <= 10; dx++) {
    for (let dy = -10; dy <= 10; dy++) {
      const p = { x: head.x + dx, y: head.y + dy };
      const body = hitsBody(p.x, p.y);
      // v2 domain split: sandbox lethality is the self-body ONLY — terrain
      // (solid district blocks included) never kills; movement phases.
      assert.equal(isLethal(p), body, `isLethal must equal hitsBody in sandbox at (${p.x},${p.y})`);
      // Same oracle the live predicates read (worm#83 arch + env obstacles
      // are part of the terrain hash since the sim refactor): a 4-arg call
      // would classify cells against undefined arch/obstacles defaults and
      // disagree with isDanger/isPhaseable on real world cells.
      const solid = cellSolid(game.seed, p.x, p.y, game.chron, game.env.obstacles, game.arch);
      const blocked = cellBlocked(game.seed, p.x, p.y, game.chron, game.env.obstacles, game.arch);
      if (solid && !body) {
        // The worm#64 divergence, pinned on real world cells: v1 semantics
        // (isDanger) feared district blocks; v2 does not. (Both predicates
        // return booleans, not 0/1 — computeSensors coerces at the edge.)
        assert.ok(isDanger(p) === true, `v1 isDanger feared solid cell (${p.x},${p.y})`);
        assert.ok(isLethal(p) === false, `v2 isLethal must not fear solid cell (${p.x},${p.y})`);
        solidChecked++;
      }
      if (blocked && !solid && !body) {
        // Pylon/slab props: phase channel only, never in danger.
        assert.ok(isPhaseable(p) === true);
        assert.ok(isDanger(p) === false);
        propPhaseChecked++;
      }
    }
  }
  assert.ok(solidChecked > 0, "expected solid district terrain in the scanned neighborhood");
  assert.ok(propPhaseChecked > 0, "expected pylon/slab phase cells in the scanned neighborhood");
});