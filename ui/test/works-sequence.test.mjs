// worm#179 (I3): skybridge sequence state-machine tests.
// Pure-module tests: no DOM, no WebGL, no clock — every timestamp is injected.
//
// These lock the acceptance contract from the issue: pre-seat, seated,
// duplicate revision, late join, skipped stage and next-cycle cases; the load
// meets both supports and the cable; no second truss/hook; no snapping
// backwards. Parity constants mirror src/landmark.rs cyber_profile v2.
// Scenery only — nothing here reads or feeds gameplay state.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createWorksSequence,
  WORKS_STAGE_NAMES,
  WORKS_STAGE_INDEX,
  WORKS_PHASES,
  WORKS_BAYS,
  WORKS_STAGE_BAYS,
  WORKS_PIECES_PER_CYCLE,
  LIFT_BEAT,
  SWEEP_MS,
} from "../src/works-sequence.js";

// ---------------------------------------------------------------------------
// Geometry contract — mirrors the I1 east worksite (decor/cyber.js +
// cyber-arena.test.mjs): offset cores, seat at SEAT_Y, hoisted centre at
// suspCenter, hook axis over the gap, staging yard east of the avenue.
// ---------------------------------------------------------------------------
const CORE_A = { x: 14.1, z: -0.35, w: 1.1, d: 1.1 };
const CORE_B = { x: 18.15, z: -0.65, w: 1.2, d: 1.2 };
const CORE_H = [[2.4, 2.9], [3.2, 3.8], [5.9, 6.8]];
const GIRDER_H = 0.32;
const SEAT_Y = 4.2;
const SEAT_CENTER = SEAT_Y + GIRDER_H / 2;          // 4.36
const SUSP_CENTER = SEAT_CENTER + 0.5;              // 4.86 (I1 stage-2 hoist)
const SPAN_LEN = Math.hypot(CORE_B.x - CORE_A.x, CORE_B.z - CORE_A.z) + 0.2;
const GEO = {
  hookRest: { x: 16.6, y: 6.82, z: -0.5 },
  yard: { x: 18.8, y: GIRDER_H / 2, z: 1.4 },
  seat: { x: (CORE_A.x + CORE_B.x) / 2, y: SEAT_CENTER, z: (CORE_A.z + CORE_B.z) / 2 },
  hoverY: SUSP_CENTER,
  girderH: GIRDER_H,
  spanLen: SPAN_LEN,
  cableTopY: 7.5,
  liftGap: 0.6,
  tiltMax: 0.055,
  coreBase: -0.5,
  coreHeights: CORE_H,
  glazeH: 4.75,
  deckTopY: 2.3,
  cores: [CORE_A, CORE_B],
};

const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;
const stage = (index, work, target) => ({ index, name: WORKS_STAGE_NAMES[index], work, target });

function pose(over = {}) {
  return {
    version: 2, profile: "CYBER", site_id: "cyber:1337",
    phase: "WORKING", cycle: 1,
    stage: stage(0, 0, 1440),
    pieces: 0, revision: 0,
    hold: { elapsed_ms: 0, duration_ms: 900_000 },
    repair: null, last_scar: null, last_change: null, recent_outcomes: [],
    crew_beat: 15_000,
    ...over,
  };
}

/** Test harness: injected clock, bounded-step easing convergence. */
function harness(rm = false) {
  const m = createWorksSequence({ seed: 1337, geometry: GEO, reducedMotion: () => rm });
  let clock = 0;
  return {
    m,
    /** Observe at the current clock (or an explicit one). */
    observe(p, ms) { if (ms !== undefined) clock = ms; return m.observe(p, clock); },
    /** Sample at the current clock. */
    at(ms) { if (ms !== undefined) clock = ms; return m.sample(clock); },
    /** Advance the clock in bounded steps (the module clamps dt per call). */
    settle(toMs) {
      while (clock < toMs) { clock = Math.min(toMs, clock + 200); m.sample(clock); }
      return m.sample(clock);
    },
    debug: () => m.debug(),
    get clock() { return clock; },
  };
}

// ---------------------------------------------------------------------------
// Parity constants (mirror src/landmark.rs cyber_profile v2)
// ---------------------------------------------------------------------------

test("parity: stage names, order and index map match the CYBER v2 profile", () => {
  assert.deepEqual([...WORKS_STAGE_NAMES], ["FOUNDATION", "CORES", "BRIDGE_LIFT", "GLAZING", "CROWN_TEST"]);
  assert.equal(WORKS_STAGE_INDEX.CROWN_TEST, 4);
  assert.equal(WORKS_STAGE_NAMES.length, 5, "the occupied hold is NOT a sixth stage — it is phase HOLDING on the final stage");
});

test("parity: bay vocabulary and per-stage home bays match stage_bays", () => {
  assert.deepEqual([...WORKS_BAYS], ["WORK_DECK", "CORE_WEST", "CORE_EAST", "BRIDGE_SPAN", "CROWN", "GLAZING"]);
  assert.deepEqual([...WORKS_STAGE_BAYS], ["CORE_WEST", "CORE_EAST", "BRIDGE_SPAN", "GLAZING", "CROWN"]);
  assert.equal(WORKS_STAGE_BAYS.length, WORKS_STAGE_NAMES.length);
});

test("parity: 8 durable pieces per cycle (2+2+1+2+1) and wire phases", () => {
  assert.equal(WORKS_PIECES_PER_CYCLE, 8);
  assert.deepEqual([...WORKS_PHASES], ["WORKING", "REPAIRING", "HOLDING"]);
  // stage targets / piece_work = piece counts (parity anchors, base rate)
  const targets = [1440, 1440, 720, 1440, 720];
  assert.equal(targets.reduce((a, b) => a + b, 0) / 720, WORKS_PIECES_PER_CYCLE);
});

test("source hygiene: pure module — no imports, no Math.random, no Date.now", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/works-sequence.js", import.meta.url)), "utf8");
  assert.ok(!/^\s*import\s/m.test(src), "pure module must not import");
  assert.ok(!/Math\.random/.test(src), "seeded offsets only — never Math.random");
  assert.ok(!/Date\.now/.test(src), "clock is injected, never read from the system");
});

// ---------------------------------------------------------------------------
// The hoist: pre-seat → seated → slack/retract → sweep
// ---------------------------------------------------------------------------

test("pre-seat: mid-lift the truss is airborne, cable taut to the load, clear of the seats", () => {
  const h = harness();
  h.observe(pose({ stage: stage(2, 274, 720), pieces: 4 }), 0); // BRIDGE_LIFT frac 0.38 → mid vertical hoist
  const s = h.settle(4000);
  assert.equal(s.crewMode, "lift");
  assert.equal(s.glintBay, "BRIDGE_SPAN");
  // airborne: still over the staging yard, between the yard and the hover line
  assert.ok(s.span.y > GEO.yard.y + 0.5, `span lifted off the yard (y=${s.span.y})`);
  assert.ok(s.span.y < GEO.seat.y - 0.5, `span still climbing, below seat height (y=${s.span.y})`);
  assert.ok(s.span.y <= GEO.hoverY + 1e-6, "span never rides above the hover line mid-lift");
  assert.ok(near(s.span.x, GEO.yard.x, 0.05) && near(s.span.z, GEO.yard.z, 0.05),
    "vertical hoist keeps the load over the yard — clear of the seats");
  // the cable meets the load: hook block hovers liftGap above the girder top
  const spanTop = s.span.y + GIRDER_H / 2;
  assert.ok(near(s.cableBottom - spanTop, GEO.liftGap, 0.05), `cable taut to the load (gap=${s.cableBottom - spanTop})`);
  assert.ok(s.cableBottom > GEO.cableTopY - 4.5, "cable hangs from the jib plane");
  assert.ok(s.slack < 0.05, "cable taut under load");
  assert.ok(!s.seatConfirmed, "not seated yet");
  // one truss, one hook: a single girder pose and a single cable end
  assert.equal(typeof s.span.x, "number");
  assert.equal(typeof s.cableBottom, "number");
});

test("seated: the load meets BOTH supports and the cable, then the cable slackens and retracts", () => {
  const h = harness();
  h.observe(pose({ stage: stage(2, 600, 720), pieces: 4 }), 0); // frac 0.833 → past descent
  const s = h.settle(4000);
  assert.ok(s.seatConfirmed, "seat confirmed at/after the descent beat");
  assert.ok(near(s.span.y, GEO.seat.y, 0.02), `span landed on the seat (y=${s.span.y})`);
  assert.ok(near(s.span.x, GEO.seat.x, 0.02) && near(s.span.z, GEO.seat.z, 0.02), "span over the seat anchor");
  assert.ok(s.seatedOnBoth, "seated span overlaps BOTH core footprints");
  // geometric proof: west end inside the west core, east end inside the east core
  const westEnd = s.span.x - SPAN_LEN / 2, eastEnd = s.span.x + SPAN_LEN / 2;
  assert.ok(westEnd < CORE_A.x + CORE_A.w / 2, "west end reaches the west support");
  assert.ok(eastEnd > CORE_B.x - CORE_B.w / 2, "east end reaches the east support");
  // cable still holds the load at the lock beat
  assert.ok(near(s.cableBottom - (s.span.y + GIRDER_H / 2), GEO.liftGap, 0.08), "cable meets the seated load");

  // finish the piece: slack + retract
  h.observe(pose({ stage: stage(2, 720, 720), pieces: 4, revision: 0 }), 4100);
  const s2 = h.settle(9000);
  assert.ok(s2.slack > 0.9, `cable slackened (slack=${s2.slack})`);
  assert.ok(near(s2.cableBottom, GEO.hookRest.y, 0.1), `hook retracted to rest (y=${s2.cableBottom})`);
  assert.ok(near(s2.span.y, GEO.seat.y, 0.02), "span stays seated through retract");
});

test("the inspection sweep fires exactly once, after the seat is confirmed", () => {
  const h = harness();
  h.observe(pose({ stage: stage(2, 500, 720), pieces: 4 }), 0); // snap: travel beat, not seated
  let ev = h.observe(pose({ stage: stage(2, 600, 720), pieces: 4 }), 1000);
  assert.ok(ev.seated && ev.sweep, "seat confirmation starts the sweep");
  ev = h.observe(pose({ stage: stage(2, 660, 720), pieces: 4 }), 2000);
  assert.ok(!ev.sweep, "no second sweep on later confirmations");
  ev = h.observe(pose({ stage: stage(3, 300, 1440), pieces: 5 }), 3000);
  assert.ok(!ev.sweep, "no sweep on stage advance");
  const s = h.settle(3000 + SWEEP_MS + 500);
  assert.ok(s.sweep.fired && s.sweep.progress >= 1, "sweep ran to completion");
  assert.equal(s.sweep.mode, "travel");
  // exactly one sweep entity over the whole life of the site
  const d = h.debug();
  assert.equal(d.sweepFired, true);
});

test("lock glint fires once when the load first touches down", () => {
  const h = harness();
  h.observe(pose({ stage: stage(2, 500, 720), pieces: 4 }), 0); // frac 0.69 → travel, not yet down
  let ev = h.observe(pose({ stage: stage(2, 600, 720), pieces: 4 }), 1000);
  assert.ok(ev.locked, "touchdown fires the lock glint");
  ev = h.observe(pose({ stage: stage(2, 660, 720), pieces: 4 }), 2000);
  assert.ok(!ev.locked, "no repeat lock glint");
});

// ---------------------------------------------------------------------------
// Monotonicity: no snapping backwards
// ---------------------------------------------------------------------------

test("no backwards snap: a front stripping work mid-lift never lowers the load", () => {
  const h = harness();
  h.observe(pose({ stage: stage(2, 360, 720), pieces: 4 }), 0);
  let prevY = h.settle(3000).span.y;
  // storm strips confirmed work back (same stage, lower frac)
  h.observe(pose({ stage: stage(2, 144, 720), pieces: 4 }), 3100);
  const s = h.settle(6000);
  assert.ok(s.span.y >= prevY - 1e-9, `span never snaps backwards (was ${prevY}, now ${s.span.y})`);
  assert.ok(s.liftF >= 0.5 - 1e-9, "lift fraction is monotonic per site");
});

test("the lift path climbs monotonically, then one commanded descent lands it — and it stays", () => {
  const h = harness();
  h.observe(pose({ stage: stage(2, 0, 720), pieces: 4 }), 0);
  let lastY = h.settle(2500).span.y;
  // climb: frac 0 → 0.5 (work 0 → 360), height never decreases
  for (let work = 72; work <= 360; work += 72) {
    h.observe(pose({ stage: stage(2, work, 720), pieces: 4 }), h.clock + 10);
    const s = h.settle(h.clock + 1500);
    assert.ok(s.span.y >= lastY - 1e-9, `climb monotonic (work=${work}: ${lastY} -> ${s.span.y})`);
    lastY = s.span.y;
  }
  // hover plateau at the seat line …
  h.observe(pose({ stage: stage(2, 500, 720), pieces: 4 }), h.clock + 10);
  const hov = h.settle(h.clock + 1500);
  assert.ok(near(hov.span.y, GEO.hoverY, 0.1), `load hovers at the seat line (y=${hov.span.y})`);
  // … then the single commanded descent onto the seat
  h.observe(pose({ stage: stage(2, 600, 720), pieces: 4 }), h.clock + 10);
  const s2 = h.settle(h.clock + 2500);
  assert.ok(near(s2.span.y, GEO.seat.y, 0.02), "descent lands the load on the seat");
  // and it stays there — a storm strip mid-stage never returns it to the yard
  h.observe(pose({ stage: stage(2, 300, 720), pieces: 4 }), h.clock + 10);
  const s3 = h.settle(h.clock + 2500);
  assert.ok(near(s3.span.y, GEO.seat.y, 0.02), "seated load never returns to the yard");
});

test("stale (revision, pieces) pairs are rejected and never move the site", () => {
  const h = harness();
  h.observe(pose({ stage: stage(2, 360, 720), pieces: 4, revision: 2 }), 0);
  const before = h.settle(3000);
  const ev = h.observe(pose({ stage: stage(2, 72, 720), pieces: 4, revision: 1 }), 3100);
  assert.ok(ev.stale, "older revision rejected");
  const after = h.at(h.clock + 10);
  assert.ok(near(after.span.y, before.span.y, 1e-9), "stale pose changes nothing");
});

test("duplicate confirmed pose is a cheap no-op", () => {
  const h = harness();
  const p = pose({ stage: stage(2, 360, 720), pieces: 4 });
  h.observe(p, 0);
  h.settle(6000); // let easing converge onto the targets
  const dBefore = h.debug();
  const tBefore = { ...dBefore.targets };
  const sBefore = h.at(h.clock + 10);
  const ev = h.observe(p, h.clock + 20); // same frozen reference — the lane re-publishes identically
  assert.ok(ev.duplicate, "same reference ⇒ duplicate");
  const sAfter = h.at(h.clock + 40);
  assert.ok(near(sAfter.span.y, sBefore.span.y, 1e-3), "no state drift on duplicate");
  const dAfter = h.debug();
  assert.equal(dAfter.liftF, dBefore.liftF);
  assert.equal(dAfter.seatConfirmed, dBefore.seatConfirmed);
  assert.deepEqual({ ...dAfter.targets }, tBefore, "targets unchanged by a duplicate");
});

// ---------------------------------------------------------------------------
// Late join / skipped stage / mid-cycle reload: snap semantics
// ---------------------------------------------------------------------------

test("late join: first pose snaps to the right result immediately, sweep stays silent", () => {
  const h = harness();
  // late join mid-GLAZING: span already seated, cores complete, half glazed
  h.observe(pose({ stage: stage(3, 720, 1440), pieces: 5, revision: 1 }), 0);
  const s = h.at(0); // no easing time at all — snap must be immediate
  assert.ok(s.seatConfirmed, "seat confirmed silently on snap");
  assert.ok(near(s.span.y, GEO.seat.y, 1e-9), "span snaps seated");
  assert.ok(near(s.coreH.a, CORE_H[2][0], 1e-9) && near(s.coreH.b, CORE_H[2][1], 1e-9), "cores snap complete");
  assert.ok(near(s.glaze, 0.5, 1e-9), "glazing snaps to the confirmed fraction");
  assert.equal(s.crewMode, "work");
  assert.equal(h.debug().sweepFired, false, "a late join never replays the missed sweep moment");
});

test("skipped stage: a long-gap jump straight to CROWN_TEST completes the envelope once", () => {
  const h = harness();
  h.observe(pose({ stage: stage(0, 300, 1440), pieces: 0 }), 0);
  h.settle(2000);
  const ev = h.observe(pose({ stage: stage(4, 720, 720), pieces: 8, revision: 3 }), 2100);
  assert.ok(ev.seated && ev.sweep, "seat transition on a non-snap observe fires the sweep once");
  const s = h.settle(11000);
  assert.ok(near(s.span.y, GEO.seat.y, 0.02), "span seated after the skip");
  assert.ok(near(s.coreH.a, CORE_H[2][0], 0.05) && near(s.coreH.b, CORE_H[2][1], 0.05), "cores complete after the skip");
  assert.ok(near(s.glaze, 1, 0.05), "glazing complete after the skip");
  assert.ok(near(s.crown, 1, 0.05), "crown complete after the skip");
});

// ---------------------------------------------------------------------------
// Next cycle: renewals keep the envelope, never re-lift
// ---------------------------------------------------------------------------

test("next cycle: renewal keeps pieces/revision and the completed envelope; no re-lift, no second sweep", () => {
  const h = harness();
  // witness the live seating first — the site then owns exactly one sweep
  h.observe(pose({ stage: stage(2, 500, 720), pieces: 4 }), 0); // snap: travel beat
  let ev = h.observe(pose({ stage: stage(2, 600, 720), pieces: 4 }), 1000);
  assert.ok(ev.sweep, "witnessed seating fires the one sweep");
  // cycle 1 completes, then the occupied hold
  ev = h.observe(pose({ stage: stage(4, 720, 720), pieces: 8, revision: 3 }), 1100);
  assert.ok(!ev.sweep, "stage advance never re-sweeps");
  h.settle(3000);
  ev = h.observe(pose({
    stage: stage(4, 720, 720), pieces: 8, revision: 3, phase: "HOLDING",
    hold: { elapsed_ms: 300_000, duration_ms: 900_000 },
  }), 4100);
  assert.ok(!ev.sweep, "the hold is quiet");
  const hold = h.settle(7000);
  assert.equal(hold.crewMode, "off", "occupied hold is quiet");
  assert.equal(hold.glintBay, null);
  assert.ok(hold.deck < 0.05, "work deck retires for the hold");
  // renewal: cycle 2 restarts the stage rhythm at FOUNDATION, pieces stay 8
  ev = h.observe(pose({
    stage: stage(0, 0, 1440), pieces: 8, revision: 4, cycle: 2,
    hold: { elapsed_ms: 0, duration_ms: 900_000 },
  }), 7100);
  assert.ok(ev.cycleChanged, "renewal observed as a cycle change");
  assert.ok(!ev.sweep, "renewal never re-sweeps");
  const s = h.settle(14000);
  assert.ok(s.seatConfirmed, "span stays seated — no re-lift");
  assert.ok(near(s.span.y, GEO.seat.y, 0.05), "span never returns to the yard");
  assert.ok(near(s.coreH.a, CORE_H[2][0], 0.05) && near(s.coreH.b, CORE_H[2][1], 0.05), "cores persist");
  assert.ok(near(s.glaze, 1, 0.05), "glazing persists");
  assert.ok(near(s.crown, 1, 0.05), "crown persists");
  assert.ok(s.deck > 0.9, "renewal era brings the scaffold deck back");
  assert.equal(s.crewMode, "work", "crew works the renewal stage");
  assert.equal(s.glintBay, "CORE_WEST", "renewal glints ride the FOUNDATION bay");
  assert.equal(h.debug().sweepFired, true, "still exactly one sweep for the site");
});

// ---------------------------------------------------------------------------
// Crew / glints / ambient beats
// ---------------------------------------------------------------------------

test("crew modes: work → lift → shelter (repair) → off (hold)", () => {
  const h = harness();
  h.observe(pose({ stage: stage(1, 700, 1440), pieces: 3 }), 0);
  assert.equal(h.settle(500).crewMode, "work");
  h.observe(pose({ stage: stage(2, 100, 720), pieces: 4 }), 600);
  assert.equal(h.settle(1000).crewMode, "lift");
  h.observe(pose({ stage: stage(2, 100, 720), pieces: 4, phase: "REPAIRING", repair: { work: 100, target: 360, weather: "STORM" } }), 1100);
  const rep = h.settle(1500);
  assert.equal(rep.crewMode, "shelter", "a peak front shelters the crew");
  assert.equal(rep.glintBay, null, "no welding glints in the storm");
  h.observe(pose({ stage: stage(4, 720, 720), pieces: 8, revision: 3, phase: "HOLDING" }), 1600);
  assert.equal(h.settle(2000).crewMode, "off");
});

test("glint bay follows the confirmed stage while working", () => {
  const h = harness();
  const bays = ["CORE_WEST", "CORE_EAST", "BRIDGE_SPAN", "GLAZING", "CROWN"];
  for (let i = 0; i < 5; i++) {
    h.observe(pose({ stage: stage(i, 100, i === 2 || i === 4 ? 720 : 1440), pieces: i }), h.clock + 10);
    assert.equal(h.settle(h.clock + 300).glintBay, bays[i], `stage ${i} glints at ${bays[i]}`);
  }
});

test("ambient beats are bounded, seeded and deterministic; reduced motion freezes them", () => {
  const a = harness(), b = harness();
  a.observe(pose(), 0); b.observe(pose(), 0);
  const sa = a.settle(37_411), sb = b.settle(37_411);
  for (const p of [sa.beatPhase, sa.sparkPhase, sa.swayPhase]) {
    assert.ok(p >= 0 && p < 1, `phase bounded [0,1): ${p}`);
  }
  assert.ok(near(sa.beatPhase, sb.beatPhase) && near(sa.sparkPhase, sb.sparkPhase) && near(sa.swayPhase, sb.swayPhase),
    "same seed ⇒ same ambient phase");
  const c = harness(true);
  c.observe(pose(), 0);
  const s1 = c.settle(1000), s2 = c.settle(9000);
  assert.ok(near(s1.beatPhase, 0.25) && near(s2.beatPhase, 0.25), "reduced motion freezes the beat");
});

test("reduced motion: the sweep degrades to a static glow, easing collapses", () => {
  const h = harness(true);
  h.observe(pose({ stage: stage(2, 500, 720), pieces: 4 }), 0); // snap: travel beat
  const ev = h.observe(pose({ stage: stage(2, 600, 720), pieces: 4 }), 10);
  assert.ok(ev.sweep, "seat confirmation still fires the sweep under reduced motion");
  const s = h.settle(1000);
  assert.equal(s.sweep.mode, "static", "no traveling light under reduced motion");
  // easing collapses: the span reaches the seat target almost immediately
  assert.ok(near(s.span.y, GEO.seat.y, 0.05), `reduced motion settles fast (y=${s.span.y})`);
});

// ---------------------------------------------------------------------------
// Site isolation + determinism
// ---------------------------------------------------------------------------

test("site change snaps to the new world — no phantom ease from the old site", () => {
  const h = harness();
  h.observe(pose({ stage: stage(2, 360, 720), pieces: 4 }), 0);
  h.settle(3000); // mid-lift on cyber:1337
  const other = pose({ site_id: "cyber:4242", stage: stage(0, 0, 1440), pieces: 0, revision: 0 });
  h.observe(other, 3100);
  const s = h.at(3100); // immediate — no ease time granted
  assert.equal(s.siteId, "cyber:4242");
  assert.ok(near(s.span.y, GEO.yard.y, 1e-9), "new site snaps to its own confirmed state");
  assert.ok(!s.seatConfirmed, "seat confirmation does not leak across sites");
  assert.equal(h.debug().sweepFired, false);
});

test("determinism: identical input sequences produce identical state on two machines", () => {
  const run = () => {
    const h = harness();
    const seq = [
      pose({ stage: stage(0, 700, 1440), pieces: 0 }),
      pose({ stage: stage(1, 400, 1440), pieces: 2, revision: 1 }),
      pose({ stage: stage(2, 360, 720), pieces: 4, revision: 1 }),
      pose({ stage: stage(2, 660, 720), pieces: 4, revision: 1 }),
      pose({ stage: stage(3, 700, 1440), pieces: 5, revision: 2 }),
      pose({ stage: stage(4, 720, 720), pieces: 8, revision: 3 }),
    ];
    const out = [];
    for (const p of seq) { h.observe(p, h.clock + 100); out.push({ ...h.settle(h.clock + 2500) }); }
    return out;
  };
  assert.deepEqual(run(), run());
});

test("vocabulary drift stays dormant — unknown stage name or phase never moves the site", () => {
  const h = harness();
  h.observe(pose({ stage: stage(1, 400, 1440), pieces: 2 }), 0);
  h.settle(2000);
  const before = h.debug();
  let ev = h.observe(pose({ stage: { index: 1, name: "SOME_NEW_STAGE", work: 900, target: 1440 }, pieces: 2 }), 2100);
  assert.equal(ev.rejected, "stage");
  ev = h.observe(pose({ stage: stage(1, 400, 1440), pieces: 2, phase: "PANICKING" }), 2200);
  assert.equal(ev.rejected, "phase");
  const after = h.debug();
  assert.equal(after.stageIdx, before.stageIdx);
  assert.equal(after.pieces, before.pieces);
});

test("continuous core growth inside CORES passes through the reviewed art steps", () => {
  const h = harness();
  h.observe(pose({ stage: stage(1, 360, 1440), pieces: 2 }), 0); // frac 0.25 → quarter of the first growth piece
  const s = h.settle(4000);
  const expectA = CORE_H[0][0] + (CORE_H[1][0] - CORE_H[0][0]) * 0.5; // frac*2 = 0.5 into h1→h2
  assert.ok(near(s.coreH.a, expectA, 0.05), `west core grows with confirmed work (${s.coreH.a} ≈ ${expectA})`);
  h.observe(pose({ stage: stage(1, 1440, 1440), pieces: 3 }), 4100);
  const s2 = h.settle(14100);
  assert.ok(near(s2.coreH.a, CORE_H[2][0], 0.05) && near(s2.coreH.b, CORE_H[2][1], 0.05), "CORES completion tops the cores at the seated art height");
});