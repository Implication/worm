// worm#206 regression: the death-cycle lane's always-straight override must
// drive a RELIABLE death, and the failure attribution must NAME the cause when
// it does not. These drive the REAL stepGame + REAL stuck guard (via the
// harvest harness DOM stubs), so they pin the actual sim/guard interaction
// that made the soak intermittent — not a re-implementation of it.
//
// Root cause pinned here:
//  * walls=SOLID + always-straight → a death within ≤22 ticks from ANY
//    pre-lane pilot-play state (the bounds are lethal and death beats the
//    stuck guard's wedge clocks, so the guard never gets to hijack);
//  * walls=WRAP + always-straight → NO death from a fresh spawn (WRAP
//    teleports the head at the edges, so the bounds are non-lethal and the
//    worm laps the torus eating forever) while the stuck guard hijacks the
//    heading (the erratic-head / climbing-score signature of the soak's
//    seg3 failure). The soak must pin walls=SOLID for arena segments.
//  * the pure attribution names the right cause per failure mode.
import test from "node:test";
import assert from "node:assert/strict";

// Side effect: DOM stubs installed + sim modules loaded (isMain guard keeps
// the harvester CLI from running on import).
const { installDomStubs, mulberry32, setupRun } = await import("../../train/harvest_corpus.mjs");
installDomStubs();
const { game, stepGame } = await import("../src/game.js");
const { attributeDeathLaneFailure, countEscapeTransitions } = await import("../scripts/soak-stats.mjs");

// Drive the soak's death lane against the real sim: pre-lane trained-pilot
// play, then the always-straight override. Report the score-reset tick (the
// soak's own signal) AND a respawn tick (head teleport > 1 cell = the AI
// auto-respawn), because the score signal is blind when the baseline is 0
// (a reset to 0 is not < 0) — the respawn tick covers that case.
function driveDeathLane({ walls, preTicks, seed = 1337, laneTicks = 400 }) {
  Math.random = mulberry32(seed);
  const realNow = performance.now.bind(globalThis.performance);
  let fakeNow = 0;
  performance.now = () => (fakeNow += 1);
  try {
    setupRun({ mode: "arena", seed, walls, obstacles: "CLEAR", food: "FEAST", theme: "CYBER", speed: "TURBO" });
    for (let t = 0; t < preTicks; t++) stepGame();
    const base = game.score;
    game.pilotOverride = {
      sensors: () => new Array(12).fill(0),
      act: () => ({ action: 0, probs: [1, 0, 0] }), // STRAIGHT
    };
    let deathTick = null;
    let respawnTick = null;
    let escapeTicks = 0;
    let prevHead = { ...game.worm[0] };
    for (let t = 0; t < laneTicks; t++) {
      const st = game.stuck ? game.stuck.state() : null;
      if (st && st.escaping) escapeTicks++;
      stepGame();
      const h = game.worm[0];
      // In SOLID there is no wrap, so a >1-cell head jump is only ever the
      // respawn teleport (a held/boxed tick moves 0, a normal step moves 1).
      if (respawnTick === null && t > 0 && Math.abs(h.x - prevHead.x) + Math.abs(h.y - prevHead.y) > 1) {
        respawnTick = t;
      }
      if (deathTick === null && game.score < base) deathTick = t;
      prevHead = { ...h };
    }
    game.pilotOverride = null;
    return { base, deathTick, respawnTick, escapeTicks };
  } finally {
    performance.now = realNow;
  }
}

test("walls=SOLID: always-straight drives a death within ≤22 ticks from any pre-state", () => {
  // 22 = COLS: from any cell a straight line reaches an out-of-bounds cell
  // within 22 ticks. Observed max across the sweep is 17; the bound leaves
  // headroom for a single guard escape without losing the "bounds-driven and
  // fast" meaning (the 20 s window is ~385 TURBO ticks).
  for (let preTicks = 0; preTicks <= 400; preTicks += 20) {
    const { deathTick, respawnTick } = driveDeathLane({ walls: "SOLID", preTicks });
    const eff = deathTick !== null ? deathTick : respawnTick;
    assert.notEqual(eff, null, `SOLID pre=${preTicks}: expected a driven death (score reset or respawn)`);
    assert.ok(eff <= 22, `SOLID pre=${preTicks}: death at ${eff} ticks > 22 (board width) — not a bounds-driven death`);
  }
});

test("walls=SOLID: the stuck guard barely fires during the drive (death beats the wedge clocks)", () => {
  // The guard's earliest wedge signal needs >40 ticks (disp/recur) or 110
  // (fruit); a bounds death lands in ≤22, so the guard essentially never
  // escapes. Pin ≤14 (one full escape hold) as the regression ceiling.
  for (let preTicks = 0; preTicks <= 400; preTicks += 40) {
    const { escapeTicks } = driveDeathLane({ walls: "SOLID", preTicks });
    assert.ok(escapeTicks <= 14, `SOLID pre=${preTicks}: guard escaped ${escapeTicks} ticks > 14 — the hijack is back`);
  }
});

test("walls=WRAP: a fresh-spawn always-straight drive NEVER dies (non-lethal bounds)", () => {
  // The worm#206 setup bug, pinned: with WRAP the head teleports at the
  // edges, so a straight drive has no lethal bounds to reach. Deterministic
  // at seed 1337 over 400 ticks.
  const { deathTick } = driveDeathLane({ walls: "WRAP", preTicks: 0 });
  assert.equal(deathTick, null, "WRAP pre=0: a straight drive must not die at the (non-lethal) bounds");
});

test("walls=WRAP: the stuck guard hijacks the heading the override left (the soak signature)", () => {
  // With no lethal bounds the straight drive never lands, the guard's wedge
  // clocks mature, and its fruit-seeking escape steering takes over — the
  // erratic-head + climbing-score signature of the seg3 failure.
  const { escapeTicks } = driveDeathLane({ walls: "WRAP", preTicks: 0 });
  assert.ok(escapeTicks > 0, "WRAP pre=0: expected the stuck guard to escape (hijack evidence)");
});

// ---- Pure attribution (the issue's "clearly report why it cannot") ----------

test("attributeDeathLaneFailure: a detected death needs no attribution", () => {
  assert.equal(attributeDeathLaneFailure({ died: true, overrideInstalled: true, wallsLethal: true, guardEscapeCount: 0 }), null);
});

test("attributeDeathLaneFailure: names the seam-not-installed cause", () => {
  const r = attributeDeathLaneFailure({ died: false, overrideInstalled: false, wallsLethal: true, guardEscapeCount: 0 });
  assert.match(r, /never took hold/);
});

test("attributeDeathLaneFailure: names the WRAP non-lethal-bounds cause", () => {
  const r = attributeDeathLaneFailure({ died: false, overrideInstalled: true, wallsLethal: false, guardEscapeCount: 0 });
  assert.match(r, /WRAP \(non-lethal\)/);
  assert.match(r, /pin walls=SOLID/);
});

test("attributeDeathLaneFailure: names the stuck-guard hijack cause with the count", () => {
  const r = attributeDeathLaneFailure({ died: false, overrideInstalled: true, wallsLethal: true, guardEscapeCount: 3 });
  assert.match(r, /stuck guard forced 3 escape steer\(s\)/);
  assert.match(r, /guard owns the heading, not the override/);
});

test("attributeDeathLaneFailure: unexpected miss when override + bounds + no guard", () => {
  const r = attributeDeathLaneFailure({ died: false, overrideInstalled: true, wallsLethal: true, guardEscapeCount: 0 });
  assert.match(r, /did not reach the bounds \(unexpected\)/);
});

test("countEscapeTransitions: counts false→true edges only", () => {
  assert.equal(countEscapeTransitions([
    { escaping: false }, { escaping: true }, { escaping: true },
    { escaping: false }, { escaping: true },
  ]), 2);
  assert.equal(countEscapeTransitions([]), 0);
  assert.equal(countEscapeTransitions(null), 0);
  assert.equal(countEscapeTransitions([{ escaping: true }, { escaping: true }]), 1);
});
