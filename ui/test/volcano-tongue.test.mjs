import test from "node:test";
import assert from "node:assert/strict";
import { VOLCANO_TONGUE_PATH, tonguePathPoint, volcanoPeakPose } from "../src/volcano-seasons.js";
import {
  createVolcanoTongue,
  TONGUE_MODULE_OFFSET,
  VOLCANO_RENEWAL_MODULES,
} from "../src/volcano-tongue.js";

// worm#189 (K3): the tongue centerline is ONE connected descending flow —
// un-cut at every channel joint, terminating in the sea off the new lobe.
const pts = VOLCANO_TONGUE_PATH.points;

function dist3(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

test("the tongue path is one connected descending polyline into the sea", () => {
  assert.ok(pts.length > 30, "dense enough to read as an un-cut flow");
  assert.equal(pts[0].f, 0);
  assert.equal(pts[pts.length - 1].f, 1);
  let prev = null;
  for (const p of pts) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
    assert.ok(p.f >= 0 && p.f <= 1);
    if (prev) {
      assert.ok(p.f > prev.f, "f strictly increases");
      assert.ok(p.y <= prev.y + 1e-9, `descending at f=${p.f}: ${prev.y} -> ${p.y}`);
      const d = dist3(p, prev);
      assert.ok(d > 1e-6, "no duplicated samples");
      assert.ok(d <= VOLCANO_TONGUE_PATH.step * 1.05 + 1e-9, `no gaps at f=${p.f}: ${d}`);
    }
    prev = p;
  }
});

test("the tongue path segments run cone -> delta -> shore -> sea in order", () => {
  const runs = [];
  for (const p of pts) {
    if (!runs.length || runs[runs.length - 1][0] !== p.seg) runs.push([p.seg, 0]);
    runs[runs.length - 1][1]++;
  }
  assert.deepEqual(runs.map(([s]) => s), ["cone", "delta", "shore", "sea"]);
});

test("the tongue reaches the water east of the shelf edge and never touches the quiet gap", () => {
  const last = pts[pts.length - 1];
  assert.ok(last.y <= -0.4 && last.y >= -0.7, `terminus at the waterline: ${last.y}`);
  assert.ok(last.x > -17.4, "terminus is off the rebuilt lobe, in the water");
  // K1's quiet blue water gap (never filled with hot geometry).
  let minGap = Infinity;
  for (const p of pts) {
    minGap = Math.min(minGap, Math.hypot(p.x + 15.9, p.z + 16.2));
  }
  assert.ok(minGap > 2.0, `path keeps clear of the gap (min ${minGap.toFixed(2)})`);
});

test("the cone section matches the baked K1 autumn tongue anchors exactly", () => {
  const pose = volcanoPeakPose("AUTUMN_OVERFLOW");
  const baked = pose.magma.filter((m) => m.tag === "tongue");
  assert.equal(baked.length, 13, "one anchor per cone waypoint");
  const cone = pts.filter((p) => p.seg === "cone");
  for (const m of baked) {
    let best = Infinity;
    for (const p of cone) {
      const d = Math.hypot(p.x - m.x, p.z - m.z);
      if (d < best) best = d;
      if (d < 0.02) assert.ok(Math.abs(p.y - m.y) < 1e-6, "anchors ride the path surface");
    }
    assert.ok(best < 0.06, `anchor (${m.x},${m.z}) lies on the path (dist ${best.toFixed(3)})`);
  }
});

test("the flow path lifts over the channel slabs it intersects and never floats on open ground", () => {
  const pts = VOLCANO_TONGUE_PATH.points;
  for (const p of pts) {
    assert.ok(Number.isFinite(p.lift) && p.lift >= 0, `lift is finite and non-negative at f=${p.f}`);
  }
  // Open ground (shore run + sea terminus) has no covering slabs to ride.
  for (const p of pts) {
    if (p.seg === "shore" || p.seg === "sea") assert.equal(p.lift, 0, `no lift on the ${p.seg} run at f=${p.f}`);
  }
  // The switchback drops are thick slabs: the band cascades over their tops.
  assert.ok(pts.some((p) => p.seg === "cone" && p.lift > 0.5), "tier drops lift the band onto the riser tops");
  // The lifted flow essentially never climbs: the junction sills (drop slabs
  // standing 0.3 proud of the beds) ramp the band up by ≤0.09 per sample at
  // the 200-step audit resolution, and a rise beyond the block height (0.16)
  // would break the ribbon into disconnected steps — pin connectivity.
  let prevY = Infinity;
  for (let i = 0; i <= 200; i++) {
    const out = { x: 0, y: 0, z: 0 };
    tonguePathPoint(i / 200, out, 0);
    assert.ok(out.y <= prevY + 0.12, `sampled flow never climbs at f=${(i / 200).toFixed(2)} (${out.y} over ${prevY})`);
    prevY = out.y;
  }
  // tonguePathPoint interpolates the lift with the position.
  const a = pts[0],
    b = pts[1];
  const mid = { x: 0, y: 0, z: 0 };
  tonguePathPoint((a.f + b.f) / 2, mid, 0);
  const expected = a.y + (b.y - a.y) / 2 + a.lift + (b.lift - a.lift) / 2;
  assert.ok(Math.abs(mid.y - expected) < 0.02, "lift interpolates with the position");
});

test("lateral module offsets shift the ribbon within the bed and keep it descending", () => {
  const base = { x: 0, y: 0, z: 0 },
    east = { x: 0, y: 0, z: 0 },
    west = { x: 0, y: 0, z: 0 };
  tonguePathPoint(0.5, base, 0);
  tonguePathPoint(0.5, east, TONGUE_MODULE_OFFSET.TONGUE_EAST);
  tonguePathPoint(0.5, west, TONGUE_MODULE_OFFSET.TONGUE_WEST);
  assert.equal(TONGUE_MODULE_OFFSET.TONGUE_SOUTH, 0);
  const de = Math.hypot(east.x - base.x, east.z - base.z);
  const dw = Math.hypot(west.x - base.x, west.z - base.z);
  assert.ok(Math.abs(de - 0.3) < 0.02 && Math.abs(dw - 0.3) < 0.02, "unit-normal offsets");
  assert.ok(east.y === base.y && west.y === base.y, "lateral only — the flow still descends by the path");
  // f clamps at both ends.
  const lo = { x: 0, y: 0, z: 0 },
    hi = { x: 0, y: 0, z: 0 };
  tonguePathPoint(-0.5, lo, 0.3);
  tonguePathPoint(1.5, hi, 0.3);
  assert.deepEqual({ ...lo }, { ...tonguePathPoint(0, {}, 0.3) });
  assert.ok(Number.isFinite(lo.x) && Number.isFinite(hi.x));
});

// ---------------------------------------------------------------------------
// The story state machine over the confirmed pose.
// ---------------------------------------------------------------------------
function pose(over = {}) {
  return {
    version: 2,
    profile: "VOLCANO",
    site_id: "volcano:1337",
    phase: "WORKING",
    cycle: 1,
    stage: { index: 2, name: "AUTUMN_OVERFLOW", work: 360, target: 1440 },
    pieces: 10,
    revision: 1,
    renewed_module: "TONGUE_EAST",
    last_shelf: null,
    ...over,
  };
}

function autumnStory(frac, over = {}) {
  const seq = createVolcanoTongue();
  seq.observe(
    pose({
      stage: { index: 2, name: "AUTUMN_OVERFLOW", work: Math.round(frac * 1440), target: 1440 },
      ...over,
    }),
    1000,
  );
  return seq;
}

test("the renewal vocabulary mirrors the Rust profile parity list", () => {
  // parity: volcano_profile().renewal_modules in src/landmark.rs
  assert.deepEqual([...VOLCANO_RENEWAL_MODULES], ["TONGUE_EAST", "TONGUE_SOUTH", "TONGUE_WEST"]);
});

test("dormant without a pose, rejected on vocabulary drift, never fabricates", () => {
  const seq = createVolcanoTongue();
  seq.observe(null, 1000);
  assert.equal(seq.sample(1000).active, false);
  const ev = seq.observe(pose({ stage: { index: 9, name: "NOT_A_SEASON", work: 0, target: 1440 } }), 1100);
  assert.equal(ev.rejected, true, "unknown season name is rejected");
  assert.equal(seq.sample(1100).active, false);
  // A valid pose after a rejection still installs (fail-safe, not fail-dead).
  const ev2 = seq.observe(pose(), 1200);
  assert.equal(ev2.rejected, undefined);
  assert.equal(seq.sample(1200).active, true);
});

test("first observation snaps: reload reconstructs the shelf immediately", () => {
  const seq = autumnStory(0.25);
  const s = seq.sample(1000);
  assert.equal(s.active, true);
  assert.ok(Math.abs(s.tongue.headF - 0.25) < 1e-9, "head at the confirmed fraction, no replay");
  assert.equal(s.tongue.mode, "rising");
  assert.equal(s.tongue.offset, TONGUE_MODULE_OFFSET.TONGUE_EAST);
});

test("the head follows confirmed work and never retreats within a cycle", () => {
  const seq = autumnStory(0.5);
  seq.sample(1000);
  seq.observe(pose({ stage: { index: 2, name: "AUTUMN_OVERFLOW", work: 1080, target: 1440 }, revision: 2 }), 2000);
  for (let t = 2000; t <= 6000; t += 100) seq.sample(t);
  const s = seq.sample(6000);
  assert.ok(Math.abs(s.tongue.headF - 0.75) < 0.01, `eased to the new fraction: ${s.tongue.headF}`);
  // Work dips (repair) — the envelope never un-builds.
  const before = seq.sample(6000).tongue.headF;
  seq.observe(pose({ stage: { index: 2, name: "AUTUMN_OVERFLOW", work: 200, target: 1440 }, revision: 3 }), 6100);
  seq.sample(6200);
  const after = seq.sample(6200).tongue;
  assert.ok(after.headF >= before - 1e-9, "sticky max — the head never retreats");
  assert.equal(after.targetF, 0.75);
});

test("stale revisions are ignored; skipped revisions replace", () => {
  const seq = autumnStory(0.5);
  seq.sample(1000);
  const stale = seq.observe(pose({ stage: { index: 2, name: "AUTUMN_OVERFLOW", work: 1080, target: 1440 }, revision: 0 }), 2000);
  assert.equal(stale.stale, true);
  assert.ok(Math.abs(seq.sample(2000).tongue.targetF - 0.5) < 1e-9, "stale target untouched");
  // A revision jump (skipped revisions) replaces — no replay of the middle.
  const jump = seq.observe(pose({ stage: { index: 2, name: "AUTUMN_OVERFLOW", work: 1296, target: 1440 }, revision: 40 }), 3000);
  assert.equal(jump.stale, undefined);
  assert.ok(Math.abs(seq.sample(3000).tongue.targetF - 0.9) < 1e-9);
});

test("contact transfers attention to a short steam fan, then retreats to quiet", () => {
  const seq = createVolcanoTongue();
  seq.observe(pose({ stage: { index: 2, name: "AUTUMN_OVERFLOW", work: 1296, target: 1440 } }), 1000);
  seq.sample(1000);
  const ev = seq.observe(pose({ stage: { index: 2, name: "AUTUMN_OVERFLOW", work: 1440, target: 1440 }, revision: 2 }), 2000);
  assert.equal(ev.contact, true, "live contact is an event, not a replay");
  let s = seq.sample(2000);
  assert.equal(s.tongue.mode, "contact");
  s = seq.sample(3000);
  assert.ok(s.steam.f > 0 && s.steam.f <= 1, "the fan rises over the water");
  for (let t = 3000; t <= 10000; t += 250) s = seq.sample(t);
  assert.equal(s.tongue.mode, "cooled", "the fan is short — then quiet");
  assert.equal(s.steam.f, 0);
  assert.ok(Math.abs(s.landing.f - 1) < 1e-3, "the cooled landing is sticky");
  assert.ok(s.tongue.heat < 0.2, "the ember fades into the crust");
});

test("a reload after contact reconstructs the cooled shelf without replaying the moment", () => {
  const seq = createVolcanoTongue();
  seq.observe(pose({ stage: { index: 2, name: "AUTUMN_OVERFLOW", work: 1440, target: 1440 } }), 5000);
  const s = seq.sample(5000);
  assert.equal(s.tongue.mode, "cooled", "snapped contact never replays the fan");
  assert.equal(s.steam.f, 0);
  assert.equal(s.landing.f, 1);
});

test("idle hold stays quiet; the season stages without pulsing the mountain", () => {
  const seq = createVolcanoTongue();
  seq.observe(pose({ phase: "HOLDING", stage: { index: 2, name: "AUTUMN_OVERFLOW", work: 720, target: 1440 } }), 1000);
  seq.sample(1000);
  seq.observe(pose({ phase: "HOLDING", stage: { index: 2, name: "AUTUMN_OVERFLOW", work: 720, target: 1440 }, revision: 2 }), 20000);
  const held = seq.sample(20000);
  assert.equal(held.tongue.mode, "rising");
  assert.ok(held.tongue.headF - 0.5 < 1e-9, "no motion while work is idle");
  // Summer opens the dark seam to warm pressure — head region only.
  const summer = createVolcanoTongue();
  summer.observe(pose({ stage: { index: 1, name: "SUMMER_PRESSURE", work: 720, target: 1440 } }), 1000);
  const ss = summer.sample(1000);
  assert.equal(ss.tongue.mode, "off");
  assert.ok(Math.abs(ss.seam.pressure - 0.5) < 1e-9);
  // Spring stages no flow of its own; the previous cycle's cooled band rides
  // last_shelf (drawn by the rig), never a fresh tongue.
  const q = createVolcanoTongue();
  q.observe(pose({ stage: { index: 0, name: "SPRING_RUNOFF", work: 0, target: 1440 } }), 1000);
  const qs = q.sample(1000);
  assert.equal(qs.tongue.mode, "off", "spring has no tongue of its own");
  assert.equal(qs.seam.pressure, 0);
  // Winter is the cycle's last stage and the server is work-gated, so a fresh
  // winter observation (reload) reconstructs the cooled landing — the
  // coastline persists without replaying any flow.
  const w = createVolcanoTongue();
  w.observe(pose({ stage: { index: 3, name: "WINTER_CRUST", work: 0, target: 1440 } }), 1000);
  const ws2 = w.sample(1000);
  assert.equal(ws2.tongue.mode, "cooled", "winter reconstructs the cooled landing");
  assert.equal(ws2.landing.f, 1);
  assert.equal(ws2.tongue.headF, 1);
  assert.equal(ws2.steam.f, 0);
  assert.equal(ws2.seam.pressure, 0);
});

test("winter keeps the cooled landing; the cycle wrap leaves the older band beside", () => {
  const seq = createVolcanoTongue();
  seq.observe(pose({ stage: { index: 2, name: "AUTUMN_OVERFLOW", work: 1440, target: 1440 } }), 1000);
  for (let t = 1000; t <= 16000; t += 250) seq.sample(t);
  // Winter, same cycle: the landing persists as a dark faceted band.
  const winter = seq.observe(pose({ stage: { index: 3, name: "WINTER_CRUST", work: 0, target: 1440 }, revision: 2 }), 20000);
  const ws = seq.sample(20000);
  assert.equal(winter.cycleChanged, undefined);
  assert.equal(ws.tongue.mode, "cooled");
  assert.equal(ws.landing.f, 1);
  // Cycle wrap: the per-cycle tongue resets; last_shelf carries the older band.
  const wrap = seq.observe(
    pose({
      cycle: 2,
      stage: { index: 0, name: "SPRING_RUNOFF", work: 0, target: 1440 },
      revision: 3,
      last_shelf: { id: "shelf-1", channel: "TONGUE_EAST", cycle: 1, revision: 9 },
    }),
    30000,
  );
  assert.equal(wrap.cycleChanged, true);
  const ns = seq.sample(30000);
  assert.equal(ns.landing.f, 0, "the fresh cycle has no landing of its own yet");
  assert.equal(ns.oldBand.channel, "TONGUE_EAST");
  assert.equal(ns.oldBand.offset, TONGUE_MODULE_OFFSET.TONGUE_EAST);
  assert.equal(ns.tongue.mode, "off");
});

test("drifted shelf channel or module names fail safe to no band", () => {
  const seq = createVolcanoTongue();
  seq.observe(
    pose({
      renewed_module: "TONGUE_NORTH",
      last_shelf: { id: "shelf-1", channel: "TONGUE_NORTH", cycle: 1, revision: 9 },
    }),
    1000,
  );
  const s = seq.sample(1000);
  assert.equal(s.active, true, "the pose itself is still valid");
  assert.equal(s.oldBand.channel, "", "drifted shelf vocabulary never draws");
  assert.equal(s.tongue.offset, 0, "drifted module falls back to the centerline");
});

test("a site change resets the story; reduced motion degrades to static", () => {
  const seq = autumnStory(0.5);
  seq.sample(1000);
  const moved = seq.observe(pose({ site_id: "volcano:4242" }), 2000);
  assert.equal(moved.siteChanged, true);
  assert.equal(seq.sample(2000).siteId, "volcano:4242");
  // Duplicate reference is a no-op.
  const p = pose();
  const dup = createVolcanoTongue();
  dup.observe(p, 1000);
  assert.equal(dup.observe(p, 2000).duplicate, true);

  const rm = createVolcanoTongue({ reducedMotion: () => true });
  rm.observe(pose({ stage: { index: 2, name: "AUTUMN_OVERFLOW", work: 1080, target: 1440 } }), 1000);
  const rs = rm.sample(1000);
  assert.equal(rs.reduced, true);
  assert.ok(Math.abs(rs.tongue.headF - 0.75) < 1e-9, "static: head at the confirmed fraction at once");
  const rmContact = createVolcanoTongue({ reducedMotion: () => true });
  rmContact.observe(pose({ stage: { index: 2, name: "AUTUMN_OVERFLOW", work: 1440, target: 1440 } }), 1000);
  assert.equal(rmContact.sample(1000).steam.f, 0, "no animated fan under reduced motion");

  // Theme reset: the story goes dormant and re-installs on the next pose.
  seq.reset();
  assert.equal(seq.sample(3000).active, false);
  seq.observe(pose(), 4000);
  assert.equal(seq.sample(4000).active, true);
});

test("sample() is allocation-free per frame (persistent object)", () => {
  const seq = autumnStory(0.4);
  const a = seq.sample(1000);
  const b = seq.sample(2000);
  assert.equal(a, b, "same persistent sample object");
});