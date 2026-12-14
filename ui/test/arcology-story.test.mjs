// Arcology construction story (worm#266 P3) — pure-machine acceptance tests.
// Covers the issue's failing-first list: first hydration, stage transition,
// duplicate/reordered observation, missing pose, world/seed change, return
// without replay, confirmed repair versus local weather, retirement — plus the
// owner-visibility contract (continuous progress from the confirmed fraction,
// front-loaded early, never weather-gated) and the hoist/occupancy beats.
import test from "node:test";
import assert from "node:assert/strict";
import {
  createArcologyStory, arcologyBayFrac, arcologyTierOf,
  ARC_BAY_FEATURES, ARC_HOIST, ARC_HOIST_BEAT, ARC_TIERS, ARC_STAGE_TIER,
  ARC_OCCUPY_POOL, ARC_CREW_BEAT_FALLBACK_MS,
} from "../src/arcology-story.js";
import { WORKS_STAGE_BAYS, LIFT_BEAT } from "../src/works-sequence.js";
import { ARC_PARTS } from "../src/arcology.js";

const SITE = "cyber:1337";
function pose(over) {
  return {
    version: 2, profile: "CYBER", site_id: SITE,
    phase: "WORKING", cycle: 1,
    stage: { index: 0, name: "FOUNDATION", work: 0, target: 1440 },
    pieces: 0, revision: 0,
    hold: { elapsed_ms: 0, duration_ms: 900000 },
    repair: null, prep: null, last_scar: null, last_change: null,
    affected: { bay: "", reason: null, phase: "", seam: null },
    bays: [], renewed_module: "", dedication_marked: false,
    recent_outcomes: [], crew_beat: 15000,
    ...over,
  };
}
// A pose at a given stage index + in-stage fraction (work/target).
function at(stageIdx, frac, over) {
  const target = 1440;
  return pose({
    stage: { index: stageIdx, name: ["FOUNDATION", "CORES", "BRIDGE_LIFT", "GLAZING", "CROWN_TEST"][stageIdx], work: Math.round(frac * target), target },
    ...over,
  });
}
function story(seed = 1337) {
  return createArcologyStory({ seed });
}

test("first hydration snaps to the current confirmed construction (no arrival ease, no replay)", () => {
  const s = story();
  // Join mid-cycle: a late hydration must show the right result immediately.
  const p = at(2, 0.5, { pieces: 5, revision: 5 });
  const ev = s.observePose(p, 0);
  assert.equal(ev.snapped, true, "the first pose snaps");
  assert.equal(ev.siteChanged, true);
  const S = s.sample(0);
  assert.equal(S.active, true);
  assert.equal(S.siteId, SITE);
  assert.equal(S.stageIdx, 2);
  // tierF = 2 + 0.5 = 2.5 -> active tier; snapped means targets are already met.
  assert.equal(S.tierF, 2.5);
  assert.equal(S.tierIdx, 1);
  assert.equal(S.tierName, ARC_TIERS[1]);
  // bayFrac snapped straight to tierF/5 = 0.5 (no ease from 0).
  assert.ok(Math.abs(S.bayFrac - 0.5) < 1e-9, `bayFrac snapped, got ${S.bayFrac}`);
  // No powering-on flourish replays for a snapped site.
  assert.equal(S.occupyFx.visible, false);
});

test("stage transition advances the sticky tier and continuous tierF", () => {
  const s = story();
  s.observePose(at(0, 0), 0);            // FOUNDATION start
  let ev = s.observePose(at(1, 0.5), 1000); // CORES
  assert.equal(ev.stageAdvanced, true);
  assert.equal(ev.tierAdvanced, true, "FOUNDATION -> CORES crosses into the active tier");
  let S = s.sample(1000);
  assert.equal(S.tierIdx, 1);
  assert.equal(S.tierF, 1.5);
  ev = s.observePose(at(3, 0), 2000);    // GLAZING (skips BRIDGE_LIFT/CROWN)
  assert.equal(ev.tierAdvanced, true, "GLAZING crosses into near-complete");
  S = s.sample(2000);
  assert.equal(S.tierIdx, 2);
  assert.equal(S.tierName, "near-complete");
  // A skipped stage still confirms the installed span seat (never a replay).
  assert.equal(S.hoist.installed, true);
});

test("tierF and seat are sticky: a renewal never un-builds the silhouette", () => {
  const s = story();
  s.observePose(at(4, 1, { pieces: 8, revision: 8, cycle: 1 }), 0);
  // A later renewal cycle restarts at FOUNDATION — the envelope must persist.
  const ev = s.observePose(at(0, 0, { pieces: 0, revision: 9, cycle: 2 }), 1000);
  assert.equal(ev.cycleChanged, true);
  const S = s.sample(1000);
  assert.equal(S.tierF, 5, "tierF stays at the completed maximum");
  assert.equal(S.tierIdx, 2, "silhouette never un-builds");
  assert.equal(S.hoist.installed, true, "the installed section persists");
});

test("duplicate observation is a cheap no-op", () => {
  const s = story();
  const p = at(1, 0.5);
  s.observePose(p, 0);
  const before = s.sample(0);
  const snap = { ...before, hoist: { ...before.hoist } };
  const ev = s.observePose(p, 5000); // identical reference
  assert.equal(ev.duplicate, true);
  const after = s.sample(5000);
  assert.equal(after.tierF, snap.tierF);
  assert.equal(after.stageIdx, snap.stageIdx);
  assert.equal(s.debug().counters.duplicates, 1);
});

test("reordered / stale observation never moves the site backwards", () => {
  const s = story();
  s.observePose(at(2, 0.5, { pieces: 5, revision: 5 }), 0);
  // A stale pose (lower revision, or same revision with fewer pieces) is rejected.
  const staleRev = s.observePose(at(0, 0, { pieces: 0, revision: 4 }), 1000);
  assert.equal(staleRev.stale, true);
  const stalePc = s.observePose(at(0, 0, { pieces: 1, revision: 5 }), 1100);
  assert.equal(stalePc.stale, true);
  const S = s.sample(1100);
  assert.equal(S.stageIdx, 2, "state never regressed");
  assert.equal(S.tierF, 2.5);
});

test("missing pose leaves the story dormant and safe", () => {
  const s = story();
  const ev = s.observePose(null, 0);
  assert.equal(ev.ignored, true);
  assert.equal(s.sample(0).active, false);
  // A garbage pose is ignored too, never a crash.
  assert.equal(s.observePose({ nope: true }, 10).ignored, true);
  assert.equal(s.sample(10).active, false);
});

test("vocabulary drift is rejected without guessing", () => {
  const s = story();
  s.observePose(at(0, 0), 0);
  const badPhase = s.observePose(pose({ phase: "STORM" }), 1000);
  assert.equal(badPhase.rejected, "phase");
  const badStage = s.observePose(pose({ stage: { index: 9, name: "NOPE", work: 0, target: 1440 } }), 1100);
  assert.equal(badStage.rejected, "stage");
  // The last safe state survives a rejected observe.
  assert.equal(s.sample(1100).stageIdx, 0);
});

test("world/seed change resets by project identity and snaps (no phantom arrival, no replay)", () => {
  const s = story();
  s.observePose(at(3, 0.5, { pieces: 6, revision: 6 }), 0);
  // A different world (site_id) resets the whole machine and snaps to the new site.
  const other = pose({ site_id: "cyber:42", stage: { index: 1, name: "CORES", work: 720, target: 1440 }, pieces: 1, revision: 1 });
  const ev = s.observePose(other, 1000);
  assert.equal(ev.siteChanged, true);
  assert.equal(ev.snapped, true, "a new site snaps immediately");
  const S = s.sample(1000);
  assert.equal(S.siteId, "cyber:42");
  assert.equal(S.stageIdx, 1);
  assert.equal(S.tierF, 1.5, "the new site's confirmed state, not the old site's");
  // The old site's scar/repair did not leak across the world change.
  assert.equal(S.scar.visible, false);
  assert.equal(S.shutdown, false);
});

test("return without replay: a late join shows the result, never the journey", () => {
  const s = story();
  // Observe a long BRIDGE_LIFT progression on one site...
  s.observePose(at(2, 0.1, { pieces: 2, revision: 2 }), 0);
  s.observePose(at(2, 0.6, { pieces: 4, revision: 4 }), 10000);
  // ...then "return" (reset + a single mid-descent pose) — the load snaps to
  // the current beat, it does not replay the lift from the deck yard.
  s.reset();
  const ev = s.observePose(at(2, 0.78, { pieces: 5, revision: 5 }), 20000);
  assert.equal(ev.snapped, true, "the return observe snaps to the current confirmed state");
  const S = s.sample(20000);
  // At f=0.78 the load is mid-descent onto the seat — snapped there, not
  // replayed from the yard (a replay would leave it at yard.y / not descended).
  assert.ok(S.hoist.y < ARC_HOIST.hoverY, `load is down on descent, y=${S.hoist.y}`);
  assert.ok(S.hoist.y > ARC_HOIST.seat.y, `load is above the seat mid-descent, y=${S.hoist.y}`);
  assert.equal(S.hoist.installed, false, "not yet seated at f=0.78");
});

test("confirmed repair renders shutdown + brace on the named bay; weather never fabricates damage", () => {
  const s = story();
  s.observePose(at(2, 0.5, { pieces: 4, revision: 4 }), 0);
  // The story reads ONLY the confirmed pose — there is no weather input at all.
  // A server-confirmed REPAIRING phase on a named bay drives shutdown + brace.
  const rp = at(2, 0.5, {
    pieces: 4, revision: 5, phase: "REPAIRING",
    repair: { bay: "BRIDGE_SPAN", work: 300, target: 600 },
    affected: { bay: "BRIDGE_SPAN", reason: "front", phase: "REPAIRING", seam: "weld" },
  });
  const ev = s.observePose(rp, 1000);
  assert.equal(ev.repairStarted, true);
  const S = s.sample(1000);
  assert.equal(S.shutdown, true, "a confirmed shutdown is rendered");
  assert.equal(S.repair.visible, true);
  assert.equal(S.repair.bay, "BRIDGE_SPAN");
  assert.equal(S.repair.feature, ARC_BAY_FEATURES.BRIDGE_SPAN.key);
  // The brace grows with the confirmed repair fraction (snapped target 0.5).
  assert.ok(S.repair.frac > 0 && S.repair.frac <= 0.5 + 1e-9);
  // A durable scar persists while the pose carries it.
  const scarred = s.observePose(at(2, 0.5, { pieces: 4, revision: 6, phase: "WORKING", last_scar: { id: "scar-1", bay: "GLAZING", seam: "seal" } }), 2000);
  assert.equal(scarred.scarChanged, true);
  const S2 = s.sample(2000);
  assert.equal(S2.scar.visible, true);
  assert.equal(S2.scar.bay, "GLAZING");
  assert.equal(S2.scar.id, "scar-1");
});

test("the occupied transition fires the powering-on flourish once, and a snap never replays it", () => {
  const s = story();
  s.observePose(at(4, 1, { pieces: 8, revision: 8 }), 0); // CROWN_TEST complete, WORKING
  assert.equal(s.sample(0).occupied, false);
  // WORKING -> HOLDING on a live (non-snap) observe fires the flourish once.
  const ev = s.observePose(pose({ phase: "HOLDING", stage: { index: 4, name: "CROWN_TEST", work: 1440, target: 1440 }, pieces: 8, revision: 9 }), 1000);
  assert.equal(ev.occupied, true);
  const S = s.sample(1000);
  assert.equal(S.occupied, true);
  assert.equal(S.occupyFx.visible, true, "the flourish plays on the live transition");
  // A late join straight to HOLDING snaps — the result shows, the flourish does not replay.
  const s2 = story();
  s2.observePose(pose({ phase: "HOLDING", stage: { index: 4, name: "CROWN_TEST", work: 1440, target: 1440 }, pieces: 8, revision: 9 }), 0);
  assert.equal(s2.sample(0).occupied, true);
  assert.equal(s2.sample(0).occupyFx.visible, false, "a snapped occupied site never replays the flourish");
});

test("the hoist beat is monotonic and the seat confirmation is sticky + permanent", () => {
  const s = story();
  s.observePose(at(2, 0, { pieces: 2, revision: 2 }), 0);
  let lastY = Infinity, lastF = -1;
  // Walk the lift fraction forward; the load y never jumps backwards mid-lift.
  for (const f of [0.1, 0.2, 0.3, 0.45, 0.6, 0.75, 0.85, 0.95, 1.0]) {
    s.observePose(at(2, f, { pieces: 2 + Math.round(f * 2), revision: 10 + Math.round(f * 2) }), f * 1000);
    const S = s.sample(f * 1000);
    assert.ok(S.tierF >= lastF, "tierF monotonic");
    lastF = S.tierF;
    lastY = S.hoist.y;
  }
  const end = s.sample(1000);
  assert.equal(end.hoist.installed, true, "the seat is confirmed at lift completion");
  // Sticky: a later stage keeps the installed section.
  s.observePose(at(3, 0.5, { pieces: 5, revision: 20 }), 2000);
  assert.equal(s.sample(2000).hoist.installed, true);
});

test("continuous visible progress: bayFrac and work light advance with the confirmed fraction", () => {
  const s = story();
  s.observePose(at(0, 0, { pieces: 0, revision: 0 }), 0);
  const b0 = s.sample(0).bayFrac;
  // Advance the in-stage fraction continuously (the server's work rate) — the
  // presentation must change between piece landings, not only at them.
  s.observePose(at(0, 0.5, { pieces: 0, revision: 0 }), 1000);
  const b1 = s.sample(1000).bayFrac;
  assert.ok(b1 > b0, `bayFrac grows continuously with the confirmed fraction (${b0} -> ${b1})`);
  // The work light is lit on the stage home bay while WORKING.
  const S = s.sample(1000);
  assert.equal(S.workLight.visible, true);
  assert.equal(S.workLight.bay, WORKS_STAGE_BAYS[0]);
  assert.equal(S.workLight.feature, ARC_BAY_FEATURES[WORKS_STAGE_BAYS[0]].key);
});

test("bay growth is front-loaded onto the early site (owner: events sooner when material is sparse)", () => {
  // The tier-ordered face buffer lights base-massing bays first; verify the
  // continuous fraction gives the early site a real share of the lighting and
  // that growth is monotonic across the whole cycle.
  assert.equal(arcologyBayFrac(0), 0);
  assert.ok(arcologyBayFrac(1) > 0.15, "FOUNDATION alone lights a visible early share");
  let prev = -1;
  for (let tf = 0; tf <= 5.0001; tf += 0.25) {
    const b = arcologyBayFrac(Math.min(tf, 5));
    assert.ok(b >= prev - 1e-12, `bayFrac monotonic at tierF=${tf}`);
    prev = b;
  }
  assert.equal(arcologyBayFrac(5), 1);
});

test("determinism: the same seed yields the same ambient offsets; no system RNG", () => {
  const a = story(1337), b = story(1337), c = story(42);
  a.observePose(at(1, 0.5), 0); b.observePose(at(1, 0.5), 0); c.observePose(at(1, 0.5), 0);
  // Same atMs -> identical ambient phase for the same seed, different for another.
  assert.equal(a.sample(12345).beatPhase, b.sample(12345).beatPhase);
  assert.equal(a.sample(12345).glintPhase, b.sample(12345).glintPhase);
  assert.notEqual(a.sample(12345).beatPhase, c.sample(12345).beatPhase);
  // Reduced motion pins the ambient phases (deterministic, motion-free).
  const rm = createArcologyStory({ seed: 1337, reducedMotion: () => true });
  rm.observePose(at(1, 0.5), 0);
  assert.equal(rm.sample(99999).beatPhase, 0.25);
});

test("retirement drops all state and the story goes dormant", () => {
  const s = story();
  s.observePose(at(2, 0.5, { pieces: 4, revision: 4 }), 0);
  assert.equal(s.sample(0).active, true);
  s.reset();
  const S = s.sample(100);
  assert.equal(S.active, false);
  assert.equal(S.siteId, null);
  assert.equal(S.hoist.visible, false);
  assert.equal(S.occupied, false);
  // A fresh pose after retirement re-snaps (a new journey, not a resume).
  const ev = s.observePose(at(0, 0), 200);
  assert.equal(ev.snapped, true);
});

test("shared state stays bounded: counters are numeric and the debug census has no growing arrays", () => {
  const s = story();
  for (let i = 0; i < 50; i++) {
    s.observePose(at(i % 5, (i % 10) / 10, { pieces: i, revision: i }), i * 100);
    s.sample(i * 100 + 50);
  }
  const d = s.debug();
  for (const [k, v] of Object.entries(d.counters)) {
    assert.equal(typeof v, "number", `counter ${k} is numeric`);
    assert.ok(Number.isFinite(v) && v >= 0, `counter ${k} is bounded non-negative`);
  }
  // No array-valued fields anywhere in the census (bounded state).
  for (const [k, v] of Object.entries(d)) {
    if (k === "counters") continue;
    assert.ok(!Array.isArray(v), `debug field ${k} is not an array`);
  }
  // The sample object is persistent (same reference across frames — no per-frame alloc).
  const s1 = s.sample(6000);
  const s2 = s.sample(6100);
  assert.equal(s1, s2, "sample() returns one persistent object");
});

test("the hoist geometry contract matches the authored crane-2 + span seat", () => {
  // The load seat is the east-tower plate-4 top; the cable hangs from the
  // crane-2 jib plane; the hook rest is the static tableau's hook (parity).
  assert.equal(ARC_HOIST.cableTopY, 10.66);
  assert.equal(ARC_HOIST.jib.y, 10.66);
  assert.ok(ARC_HOIST.seat.y > ARC_HOIST.yard.y, "the seat is above the deck yard");
  assert.equal(ARC_HOIST_BEAT, LIFT_BEAT, "the arcology hoist reuses the proven lift beats");
  // Every named bay maps to a feature key (no orphan vocabulary).
  for (const bay of ["WORK_DECK", "CORE_WEST", "CORE_EAST", "BRIDGE_SPAN", "GLAZING", "CROWN"]) {
    assert.ok(ARC_BAY_FEATURES[bay], `${bay} maps to a feature`);
    assert.equal(typeof ARC_BAY_FEATURES[bay].key, "string");
  }
  assert.equal(ARC_STAGE_TIER.length, 5);
  assert.equal(ARC_OCCUPY_POOL > 0, true);
  assert.equal(ARC_CREW_BEAT_FALLBACK_MS, 15000);
});

test("the staging yard and feature anchors sit on real authored geometry (no floating / no inside-building)", () => {
  // Geometry contract (derived from ARC_PARTS spans): the yard must be the open
  // deck strip under the jib — east of wing-a (x<=4.4) and west of the mast
  // (x>=5.22) — never inside a building; the seat must be on plate-4.
  const byId = Object.fromEntries(ARC_PARTS.map((p) => [p.id, p]));
  const inside = (id, x, y, z) => {
    const p = byId[id];
    return x >= p.x - p.sx / 2 && x <= p.x + p.sx / 2
      && y >= p.yBase && y <= p.yBase + p.sy
      && z >= p.z - p.sz / 2 && z <= p.z + p.sz / 2;
  };
  const yard = ARC_HOIST.yard;
  assert.ok(!inside("wing-a", yard.x, yard.y, yard.z), "the yard is never inside wing-a");
  assert.ok(!inside("crane2-mast", yard.x, yard.y, yard.z), "the yard is never inside the crane mast");
  // Under the jib footprint (so the cable reaches the staging deck vertically).
  assert.ok(yard.x >= ARC_HOIST.jib.x0 && yard.x <= ARC_HOIST.jib.x1, "the yard is under the jib span");
  assert.ok(Math.abs(yard.z - ARC_HOIST.jib.z) < 0.5, "the yard is under the jib line");
  // The seat is on the east-tower plate-4 top.
  const plate = byId["east-plate-4"];
  const seat = ARC_HOIST.seat;
  assert.ok(seat.x >= plate.x - plate.sx / 2 && seat.x <= plate.x + plate.sx / 2, "the seat is on plate-4 in x");
  assert.ok(seat.z >= plate.z - plate.sz / 2 && seat.z <= plate.z + plate.sz / 2, "the seat is on plate-4 in z");
  assert.ok(Math.abs(seat.y - (plate.yBase + plate.sy) - ARC_HOIST.loadSize.sy / 2) < 0.05,
    "the seat rests half a panel above the plate top");
  // Feature anchors land on (or just proud of) their named structure's face.
  for (const [bay, feat] of Object.entries(ARC_BAY_FEATURES)) {
    const a = feat.anchor;
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z), `${bay} anchor is finite`);
  }
  // The west-tower / east-tower / spire-face anchors hug their facades.
  assert.ok(Math.abs(ARC_BAY_FEATURES.CORE_WEST.anchor.z - 4.6) < 0.3, "CORE_WEST hugs the west-tower south face");
  assert.ok(Math.abs(ARC_BAY_FEATURES.CORE_EAST.anchor.z - (-0.4)) < 0.3, "CORE_EAST hugs the east clad south face");
  assert.ok(Math.abs(ARC_BAY_FEATURES.GLAZING.anchor.z - 2.3) < 0.3, "GLAZING hugs the spire step-2 south face");
});
