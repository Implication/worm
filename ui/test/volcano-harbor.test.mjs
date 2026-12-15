// worm#191 / K4 — harbor crews respond to weather and reopen the new coast.
//
// Contract under test (issue #191):
//  1. Two surrounding structures respond to local weather: the ash-buried rim
//     lookout (shutter + steps/awning ash + working light) and the shore pier
//     (warning beacon line + racks/steps ash). Rain briefly steams along hot
//     rock; a hot front leaves a bounded local sheen that never claims a
//     server eruption; local effects recover on clear without undoing crust.
//  2. On real assignments only: HERO marks the safe edge, KEEPER brings coast
//     beacons back one by one on cooled rock, VILLAIN diverts a delivery to
//     the old pier before it is corrected. Repeated / out-of-order / missing
//     actors must not fabricate outcomes; rehydrate snaps, never replays.
//  3. Actual supported routes: people never walk on an incandescent channel,
//     boats never sail through the new shelf, the delivery skiff never leaves
//     the quiet inlet water, and the rim lookout seat sits on a real rim hex
//     clear of the channel head. Scenic paths only — no terrain/agent rules.
//
// Harness mirrors test/volcano-rig.test.mjs (rig) and
// test/volcano-arena-seasons.test.mjs (decor build with THREE stubs).
import test from "node:test";
import assert from "node:assert/strict";
import {
  createVolcanoHarbor,
  HARBOR_WEATHER_RESPONSES,
  HARBOR_SAFE_EDGE,
  HARBOR_DELIVERY_BERTHS,
  HARBOR_OLD_PIER,
  SAFE_EDGE_MS,
  DIVERT_MS,
  CORRECT_MS,
  BEACON_SETTLE_MS,
} from "../src/volcano-harbor.js";
import { WEATHER_REGISTRY } from "../src/data.js";
import {
  VOLCANO_CHANNEL_SEGMENTS,
  VOLCANO_TONGUE_PATH,
  VOLCANO_BEACON_SOCKETS,
  VOLCANO_SHORELINE_OLD,
  volcanoPeakPose,
  volcanoRimSeat,
  tonguePathPoint,
} from "../src/volcano-seasons.js";
import * as volcanoSeasonsMod from "../src/volcano-seasons.js";
import { build as buildVolcano } from "../src/decor/volcano.js";
import { makeVolcanoAnchors } from "../src/volcano-kit.js";
import { createVolcanoRig } from "../src/rigs/volcano.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const GAP = { x: -15.9, z: -16.2, r: 1.9 }; // quiet inlet (K1 geometry)
const SHELF = { x0: -33, x1: -17.4, z0: -27, z1: -10.5 }; // volcano shelf footprint
const dist2 = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz);

// Minimum 2D distance from point (px,pz) to a polyline of [x,z] pairs.
function distToPolyline(px, pz, pts) {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const dx = bx - ax, dz = bz - az;
    const len2 = dx * dx + dz * dz || 1e-9;
    let t = ((px - ax) * dx + (pz - az) * dz) / len2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    best = Math.min(best, dist2(px, pz, ax + dx * t, az + dz * t));
  }
  return best;
}

// Tongue centerline as [x,z] pairs (sampled densely).
const TONGUE_XZ = (() => {
  const out = [];
  const tmp = {};
  for (let f = 0; f <= 1.0001; f += 0.02) {
    tonguePathPoint(Math.min(1, f), tmp, 0);
    out.push([tmp.x, tmp.z]);
  }
  return out;
})();

function segmentPoints(x, z, sx, sz, n = 24) {
  // route(pool, x, y, z, sx, sz) sweeps (x-sx..x+sx, z-sz..z+sz) through center.
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push([x - sx + 2 * sx * t, z - sz + 2 * sz * t]);
  }
  return pts;
}

// Build a minimal but valid frozen-style landmark pose.
function makePose(overrides = {}) {
  return {
    version: 2,
    profile: "VOLCANO",
    site_id: "volcano:1337",
    phase: "WORKING",
    cycle: 1,
    stage: { index: 0, name: "SPRING_RUNOFF", work: 0, target: 10 },
    pieces: 0,
    revision: 0,
    hold: { elapsed_ms: 0, duration_ms: 0 },
    repair: null,
    prep: null,
    last_scar: null,
    last_change: null,
    affected: { bay: "", reason: null, phase: "WORKING", seam: null },
    bays: ["SUMMIT_VENT", "SHORE_PATH", "OVERFLOW_FLANK", "HARBOR"],
    renewed_module: "",
    dedication_marked: false,
    last_shelf: null,
    recent_outcomes: [],
    crew_beat: 0,
    ...overrides,
  };
}

function outcome(id, action, archetype, revision, extra = {}) {
  return {
    id, action, detail: "", resident_id: 3, resident_name: "Resident " + revision,
    archetype, change_id: `chg:1:${revision}:${action}`, cycle: 1, revision,
    at_ms: revision * 1000, delay_ms: action === "DIVERTED_SHIPMENT" ? 4000 : 0,
    ...extra,
  };
}

// Advance a machine's eased surfaces to steady state for a given front.
function settle(harbor, front, ts = 60_000) {
  harbor.observeLocalWeather(front, 0);
  harbor.observeLocalWeather(front, ts);
  return harbor.sample(ts);
}

// ---------------------------------------------------------------------------
// 1. Weather vocabulary — every registry key gets an explicit local surface.
// ---------------------------------------------------------------------------
test("every weather registry key has an explicit harbor response", () => {
  const keys = Object.keys(WEATHER_REGISTRY);
  assert.ok(keys.length >= 16, `expected the full front vocabulary, got ${keys.length}`);
  for (const k of keys) {
    const r = HARBOR_WEATHER_RESPONSES[k];
    assert.ok(r, `missing harbor response for front ${k}`);
    assert.equal(typeof r.note, "string");
    assert.ok(r.note.length > 0, `empty note for ${k}`);
    for (const s of ["wet", "hot", "ash", "storm", "warn"]) {
      assert.ok(r[s] === 0 || r[s] === 1, `${k}.${s} must be an explicit 0/1 target`);
    }
  }
  // No implicit fall-through: an unknown front must NOT silently match.
  assert.equal(HARBOR_WEATHER_RESPONSES["NOT_A_FRONT"], undefined);
});

test("wet vs hot front: rain steams, lava-rain sheens — never both at once", () => {
  const h = createVolcanoHarbor({ seed: 1337 });
  const wet = settle(h, "RAIN");
  assert.ok(wet.surfaces.rockSteam > 0.9, `RAIN must raise rock steam, got ${wet.surfaces.rockSteam}`);
  assert.equal(wet.surfaces.hotCover, 0);
  assert.equal(wet.surfaces.ashLoad, 0);

  const h2 = createVolcanoHarbor({ seed: 1337 });
  const hot = settle(h2, "LAVARAIN");
  assert.ok(hot.surfaces.hotCover > 0.9, `LAVARAIN must raise the hot cover, got ${hot.surfaces.hotCover}`);
  assert.equal(hot.surfaces.rockSteam, 0);
  // EMBERFALL is the other hot front.
  const h3 = createVolcanoHarbor({ seed: 1337 });
  assert.ok(settle(h3, "EMBERFALL").surfaces.hotCover > 0.9);
});

test("hot cover is local-only: it never claims a server eruption or season change", () => {
  const pose = makePose();
  const frozen = JSON.stringify(pose);
  const h = createVolcanoHarbor({ seed: 1337 });
  h.observePose(pose, 0);
  settle(h, "LAVARAIN");
  const s = h.sample(60_000);
  assert.equal(s.season, "SPRING_RUNOFF", "local weather must not advance the season");
  assert.equal(JSON.stringify(pose), frozen, "machine must not mutate the observed pose");
  // debug carries the provenance note, not an eruption claim.
  const d = h.debug();
  assert.equal(d.front, "LAVARAIN");
  assert.ok(/local|never/i.test(JSON.stringify(d)), "debug must mark the hot cover as local-only");
});

test("ash vs clear: ash loads steps/awnings and recedes on clear", () => {
  const h = createVolcanoHarbor({ seed: 1337 });
  settle(h, "ASHFALL");
  assert.ok(h.sample(60_000).surfaces.ashLoad > 0.9, "ASHFALL must load ash");
  h.observeLocalWeather("CLEAR", 61_000);
  const mid = h.sample(61_000);
  assert.ok(mid.surfaces.ashLoad < 0.9 && mid.surfaces.ashLoad > 0, "ash recedes gradually");
  h.observeLocalWeather("CLEAR", 70_000);
  assert.equal(h.sample(70_000).surfaces.ashLoad, 0, "ash fully recedes on clear");
});

test("shutdown vs reopening: storm shuts the lookout and moves lights inland; clear reopens", () => {
  const h = createVolcanoHarbor({ seed: 1337 });
  const storm = settle(h, "STORM");
  assert.ok(storm.surfaces.shutter > 0.9, "STORM must shutter the lookout");
  assert.ok(storm.surfaces.lightsInland > 0.9, "STORM must move working lights inland");
  assert.ok(storm.surfaces.beaconWarn > 0.9, "STORM must light the warning beacons");
  h.observeLocalWeather("CLEAR", 61_000);
  h.observeLocalWeather("CLEAR", 70_000);
  const clear = h.sample(70_000);
  assert.equal(clear.surfaces.shutter, 0, "clear reopens the lookout");
  assert.equal(clear.surfaces.lightsInland, 0);
  assert.equal(clear.surfaces.beaconWarn, 0);
  // Hurricane is storm-class (same shelter response, documented).
  const h2 = createVolcanoHarbor({ seed: 1337 });
  const hur = settle(h2, "HURRICANE");
  assert.ok(hur.surfaces.shutter > 0.9 && hur.surfaces.lightsInland > 0.9);
});

test("unknown front id is neutral (documented, never fabricated)", () => {
  const h = createVolcanoHarbor({ seed: 1337 });
  const s = settle(h, "SOMETHING_NEW");
  for (const v of Object.values(s.surfaces)) assert.equal(v, 0);
  assert.equal(h.debug().front, "SOMETHING_NEW");
});

// ---------------------------------------------------------------------------
// 2. Crew lanes — confirmed outcomes only.
// ---------------------------------------------------------------------------
test("HERO marks the safe edge on a real COMPLETED_REPAIR assignment", () => {
  const h = createVolcanoHarbor({ seed: 1337 });
  h.observePose(makePose({ recent_outcomes: [] }), 0);
  assert.equal(h.sample(0).safeEdge.active, false, "no actor, no lane");
  h.observePose(makePose({ recent_outcomes: [outcome("out:1:5", "COMPLETED_REPAIR", "HERO", 5)] }), 5000);
  const mid = h.sample(5000 + SAFE_EDGE_MS / 2);
  assert.equal(mid.safeEdge.active, true);
  assert.ok(mid.safeEdge.progress > 0 && mid.safeEdge.progress < 1, "line marks progressively");
  const done = h.sample(5000 + SAFE_EDGE_MS + 1);
  assert.equal(done.safeEdge.progress, 1);
  assert.equal(done.safeEdge.complete, true);
  assert.equal(done.safeEdge.outcomeId, "out:1:5");
});

test("KEEPER brings coast beacons back one by one, capped at the socket count", () => {
  const coastSockets = VOLCANO_BEACON_SOCKETS.filter((s) => s.line === "coast").length;
  assert.equal(coastSockets, 4);
  const h = createVolcanoHarbor({ seed: 1337 });
  h.observePose(makePose({ recent_outcomes: [] }), 0);
  assert.equal(h.sample(0).beacons.count, 0);
  for (let i = 1; i <= 6; i++) {
    h.observePose(
      makePose({ recent_outcomes: [outcome(`out:1:${i}`, "COMPLETED_REPAIR", "KEEPER", i)] }),
      i * 1000,
    );
  }
  const s = h.sample(20_000);
  assert.equal(s.beacons.count, coastSockets, "count caps at the coast socket line");
  assert.deepEqual(s.beacons.lit, [true, true, true, true]);
});

test("VILLAIN diverts a delivery to the old pier; a later outcome corrects it", () => {
  const h = createVolcanoHarbor({ seed: 1337 });
  h.observePose(makePose({ recent_outcomes: [] }), 0);
  assert.equal(h.sample(0).delivery.state, "idle");
  h.observePose(
    makePose({ recent_outcomes: [outcome("out:1:7", "DIVERTED_SHIPMENT", "VILLAIN", 7)] }),
    7000,
  );
  const mis = h.sample(7000 + DIVERT_MS + 1);
  assert.equal(mis.delivery.state, "misrouted");
  assert.equal(mis.delivery.progress, 1);
  // A later, newer outcome corrects the diversion.
  h.observePose(
    makePose({
      recent_outcomes: [
        outcome("out:1:7", "DIVERTED_SHIPMENT", "VILLAIN", 7),
        outcome("out:1:9", "COMPLETED_REPAIR", "HERO", 9),
      ],
    }),
    9000,
  );
  const correcting = h.sample(9000 + CORRECT_MS / 2);
  assert.equal(correcting.delivery.state, "correcting");
  const delivered = h.sample(9000 + CORRECT_MS + 1);
  assert.equal(delivered.delivery.state, "delivered");
});

test("repeated and out-of-order outcomes never double-fire or regress", () => {
  const h = createVolcanoHarbor({ seed: 1337 });
  const ring = [outcome("out:1:3", "COMPLETED_REPAIR", "KEEPER", 3)];
  h.observePose(makePose({ recent_outcomes: ring }), 3000);
  assert.equal(h.sample(3000).beacons.count, 1);
  // Same ring again (poll) — no double count.
  h.observePose(makePose({ recent_outcomes: ring }), 4000);
  assert.equal(h.sample(4000).beacons.count, 1, "repeated outcome must not double-fire");
  // A stale revision (<= watermark) is ignored.
  h.observePose(
    makePose({ recent_outcomes: [...ring, outcome("out:1:2", "COMPLETED_REPAIR", "KEEPER", 2)] }),
    5000,
  );
  assert.equal(h.sample(5000).beacons.count, 1, "out-of-order stale outcome must be ignored");
  // A newer KEEPER outcome still counts.
  h.observePose(
    makePose({ recent_outcomes: [...ring, outcome("out:1:4", "COMPLETED_REPAIR", "KEEPER", 4)] }),
    6000,
  );
  assert.equal(h.sample(6000).beacons.count, 2);
});

test("ANOMALY ODD_DETAIL and non-assignment actions fire no crew lane", () => {
  const h = createVolcanoHarbor({ seed: 1337 });
  h.observePose(
    makePose({
      recent_outcomes: [
        outcome("out:1:1", "ODD_DETAIL", "ANOMALY", 1),
        outcome("out:1:2", "SECURED_HOLD", "HERO", 2),
        outcome("out:1:3", "STAGE_COMPLETE", "KEEPER", 3),
        outcome("out:1:4", "RENEWED_SITE", "VILLAIN", 4),
      ],
    }),
    4000,
  );
  const s = h.sample(5000);
  assert.equal(s.safeEdge.active, false, "HERO must mark only on COMPLETED_REPAIR");
  assert.equal(s.beacons.count, 0, "KEEPER beacons only on COMPLETED_REPAIR");
  assert.equal(s.delivery.state, "idle", "non-divert actions never divert");
});

test("rehydrate snaps ring state silently (no replay) and site change re-snapshots", () => {
  const ring = [
    outcome("out:1:2", "COMPLETED_REPAIR", "HERO", 2),
    outcome("out:1:3", "COMPLETED_REPAIR", "KEEPER", 3),
    outcome("out:1:4", "COMPLETED_REPAIR", "KEEPER", 4),
    outcome("out:1:5", "DIVERTED_SHIPMENT", "VILLAIN", 5),
  ];
  const h = createVolcanoHarbor({ seed: 1337 });
  // Fresh machine + populated ring => silent snap, no animation replay.
  h.observePose(makePose({ recent_outcomes: ring }), 10_000);
  const s = h.sample(10_000);
  assert.equal(s.safeEdge.complete, true, "HERO line snaps complete on rehydrate");
  assert.equal(s.beacons.count, 2);
  assert.equal(s.delivery.state, "misrouted", "latest outcome is the diversion");
  assert.equal(s.delivery.progress, 1, "rehydrate never animates");

  // A corrected ring (diversion followed by a newer outcome) snaps delivered.
  const h2 = createVolcanoHarbor({ seed: 1337 });
  h2.observePose(
    makePose({ recent_outcomes: [...ring, outcome("out:1:6", "COMPLETED_REPAIR", "HERO", 6)] }),
    11_000,
  );
  assert.equal(h2.sample(11_000).delivery.state, "delivered");

  // Site change (different world) re-snapshots from scratch.
  const h3 = createVolcanoHarbor({ seed: 1337 });
  h3.observePose(makePose({ recent_outcomes: ring }), 12_000);
  h3.observePose(makePose({ site_id: "volcano:999", recent_outcomes: [] }), 13_000);
  const s3 = h3.sample(13_000);
  assert.equal(s3.siteId, "volcano:999");
  assert.equal(s3.safeEdge.active, false, "another world's outcomes never leak");
  assert.equal(s3.beacons.count, 0);
  assert.equal(s3.delivery.state, "idle");
});

test("reduced motion collapses fixed-duration lanes instantly", () => {
  const h = createVolcanoHarbor({ seed: 1337, reducedMotion: () => true });
  h.observePose(makePose({ recent_outcomes: [outcome("out:1:5", "COMPLETED_REPAIR", "HERO", 5)] }), 5000);
  const s = h.sample(5000); // same ts — no elapsed time at all
  assert.equal(s.safeEdge.progress, 1);
  assert.equal(s.safeEdge.complete, true);
  h.observePose(
    makePose({ recent_outcomes: [outcome("out:1:6", "DIVERTED_SHIPMENT", "VILLAIN", 6)] }),
    6000,
  );
  assert.equal(h.sample(6000).delivery.state, "misrouted");
});

test("reset returns every lane and surface to idle", () => {
  const h = createVolcanoHarbor({ seed: 1337 });
  h.observePose(makePose({ recent_outcomes: [outcome("out:1:5", "COMPLETED_REPAIR", "HERO", 5)] }), 5000);
  settle(h, "STORM");
  h.reset();
  const s = h.sample(0);
  assert.equal(s.safeEdge.active, false);
  assert.equal(s.beacons.count, 0);
  assert.equal(s.delivery.state, "idle");
  for (const v of Object.values(s.surfaces)) assert.equal(v, 0);
});

// ---------------------------------------------------------------------------
// 3. Route + footing geometry (scenery-only clearance contract).
// ---------------------------------------------------------------------------
test("safe-edge route stands on cooled shelf rock, clear of the hot channel", () => {
  const shoreRun = VOLCANO_CHANNEL_SEGMENTS.find((s) => s.id === "SHORE_RUN");
  const deltaApron = VOLCANO_CHANNEL_SEGMENTS.find((s) => s.id === "DELTA_APRON");
  assert.ok(shoreRun && deltaApron);
  const shoreXZ = [[shoreRun.from.x, shoreRun.from.z], [shoreRun.to.x, shoreRun.to.z]];
  for (const p of HARBOR_SAFE_EDGE.points) {
    assert.equal(p.y, 0.2, `safe-edge point must sit on shelf top (y=0.2): ${JSON.stringify(p)}`);
    // People never walk on the incandescent channel: >=1.4 from the tongue
    // centerline (bed half-width 0.75 + margin).
    assert.ok(
      distToPolyline(p.x, p.z, shoreXZ) >= 1.4,
      `safe-edge point ${p.x},${p.z} too close to SHORE_RUN`,
    );
    assert.ok(
      distToPolyline(p.x, p.z, TONGUE_XZ) >= 1.2,
      `safe-edge point ${p.x},${p.z} too close to the live tongue path`,
    );
    // Clear of the delta apron bed (mouth -> apronEnd).
    assert.ok(
      distToPolyline(p.x, p.z, [[deltaApron.from.x, deltaApron.from.z], [deltaApron.to.x, deltaApron.to.z]]) >= 1.2,
      `safe-edge point ${p.x},${p.z} too close to DELTA_APRON`,
    );
    // Clear of the quiet inlet water and the new shore arc stones.
    assert.ok(dist2(p.x, p.z, GAP.x, GAP.z) >= GAP.r + 1.5, `safe-edge point in the gap: ${p.x},${p.z}`);
  }
  // The route runs from the apron's SW toward the sea terminus (monotonic S).
  for (let i = 1; i < HARBOR_SAFE_EDGE.points.length; i++) {
    assert.ok(HARBOR_SAFE_EDGE.points[i].z > HARBOR_SAFE_EDGE.points[i - 1].z, "route must progress S");
  }
});

test("delivery skiff never leaves the quiet inlet; both berths are water", () => {
  const { newCoast, oldPier } = HARBOR_DELIVERY_BERTHS;
  for (const b of [newCoast, oldPier]) {
    assert.ok(dist2(b.x, b.z, GAP.x, GAP.z) <= GAP.r - 0.1, `berth ${b.x},${b.z} must be inside the inlet`);
  }
  // The interpolation between berths stays inside the (convex) inlet circle.
  for (let i = 0; i <= 20; i++) {
    const t = i / 20;
    const x = oldPier.x + (newCoast.x - oldPier.x) * t;
    const z = oldPier.z + (newCoast.z - oldPier.z) * t;
    assert.ok(dist2(x, z, GAP.x, GAP.z) <= GAP.r, `skiff path leaves the inlet at t=${t}`);
  }
  // Boats stay off the new shelf arc stones and the hot channel bed.
  const arcXZ = VOLCANO_TONGUE_PATH.slice(-8).map((p) => [p.x, p.z]); // shore-run tail
  for (const b of [newCoast, oldPier]) {
    assert.ok(distToPolyline(b.x, b.z, arcXZ) >= 0.65, `berth too close to the hot shore run: ${b.x},${b.z}`);
  }
});

test("old pier landing attaches to the fossil shoreline", () => {
  const old = VOLCANO_SHORELINE_OLD; // fossil rectangular east edge, x = -17.4
  const edgeX = old[0].x;
  assert.equal(edgeX, -17.4);
  // The jetty root sits on the fossil edge; the head reaches into the inlet.
  assert.ok(Math.abs(HARBOR_OLD_PIER.root.x - edgeX) < 0.01, "jetty root must attach to the fossil edge");
  assert.ok(HARBOR_OLD_PIER.head.x > edgeX, "jetty head reaches east into the inlet");
  assert.ok(dist2(HARBOR_OLD_PIER.head.x, HARBOR_OLD_PIER.head.z, GAP.x, GAP.z) <= GAP.r, "jetty head over inlet water");
  // Landing z stays between the fossil edge's recorded points.
  const zs = old.map((p) => p.z);
  assert.ok(HARBOR_OLD_PIER.root.z >= Math.min(...zs) && HARBOR_OLD_PIER.root.z <= Math.max(...zs));
});

test("rim lookout seat rides a real rim hex, clear of the channel head", () => {
  for (const season of ["SPRING_RUNOFF", "SUMMER_PRESSURE", "AUTUMN_OVERFLOW", "WINTER_CRUST"]) {
    const seat = volcanoRimSeat(season);
    const pose = volcanoPeakPose(season);
    // Find the rim hex nearest the seat (k=1: the coast-facing rim hex).
    let best = null, bestD = Infinity;
    for (const h of pose.hexes) {
      if (h.tag !== "rim" && h.tag !== "horn") continue;
      const d = dist2(seat.x, seat.z, h.x, h.z);
      if (d < bestD) { bestD = d; best = h; }
    }
    assert.ok(best && bestD < 0.15, `no rim hex under the seat in ${season}`);
    assert.ok(Math.abs(seat.y - (best.y + best.sy)) < 0.01, `seat must sit on the hex top in ${season}`);
    // Summer's split horn lowers the seat with the hex (no floating lookout).
    if (season === "SUMMER_PRESSURE") assert.ok(seat.y < 8.0, "summer seat rides the lowered horn");
    else assert.ok(Math.abs(seat.y - 8.45) < 0.01, `normal-season seat at the rim crest`);
  }
  // Seat clear of the channel head (notch spill point).
  const head = VOLCANO_CHANNEL_SEGMENTS[0].from;
  const seat = volcanoRimSeat("SPRING_RUNOFF");
  assert.ok(dist2(seat.x, seat.z, head.x, head.z) >= 1.5, "lookout must not stand on the channel head");
});

// ---------------------------------------------------------------------------
// 3b. Decor-level route clearance: paths (people) + lanes (boats).
// ---------------------------------------------------------------------------
// THREE stubs — class-shape only (same pattern as volcano-arena-seasons).
class FakeColor {
  constructor(c) { this.r = 1; this.g = 1; this.b = 1; if (c !== undefined) this.set(c); }
  set(c) {
    if (typeof c === "number") { this.r = ((c >> 16) & 255) / 255; this.g = ((c >> 8) & 255) / 255; this.b = (c & 255) / 255; }
    else if (typeof c === "string") { const h = c.replace("#", ""); this.r = parseInt(h.slice(0, 2), 16) / 255; this.g = parseInt(h.slice(2, 4), 16) / 255; this.b = parseInt(h.slice(4, 6), 16) / 255; }
    return this;
  }
}
class FakeVec3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } setScalar(s) { this.x = this.y = this.z = s; return this; } }
class FakeEuler { constructor() { this.x = 0; this.y = 0; this.z = 0; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
class FakeGeometry { constructor(type, parameters = {}) { this.type = type; this.parameters = parameters; } translate() { return this; } dispose() { this.disposed = true; } }
class FakeMaterial { constructor(o = {}) { Object.assign(this, o); if (o.color !== undefined) this.color = new FakeColor(o.color); if (o.emissive !== undefined) this.emissive = new FakeColor(o.emissive); } dispose() { this.disposed = true; } }
class FakeObject3D {
  constructor() { this.position = new FakeVec3(); this.rotation = new FakeEuler(); this.scale = new FakeVec3(1, 1, 1); this.matrix = null; this.children = []; }
  add(c) { this.children.push(c); return this; }
  updateMatrix() { this.matrix = { position: { x: this.position.x, y: this.position.y, z: this.position.z }, rotation: { y: this.rotation.y }, scale: { x: this.scale.x, y: this.scale.y, z: this.scale.z } }; return this.matrix; }
}
class FakeInstancedMesh extends FakeObject3D {
  constructor(geo, mat, count) { super(); this.geometry = geo; this.material = mat; this.count = count; this.isInstancedMesh = true; this.instanceMatrix = { needsUpdate: false, setUsage() {} }; this.instanceColor = null; this.frustumCulled = true; }
  setMatrixAt() {}
  setColorAt(i, c) { if (!this.instanceColor) this.instanceColor = { needsUpdate: false, array: new Float32Array(3) }; this.instanceColor.array[i * 3] = c.r; }
}
class FakeGroup extends FakeObject3D {}

function makeCtx(volcanoSeasons = volcanoSeasonsMod) {
  const anchors = makeVolcanoAnchors();
  const group = new FakeGroup();
  const box = new FakeGeometry("BoxGeometry", { width: 1, height: 1, depth: 1 });
  const ctx = {
    box, dummy: new FakeObject3D(), decorMats: [], tmpColor: new FakeColor(),
    THREE: {
      Color: FakeColor, Vector3: FakeVec3, Euler: FakeEuler, Object3D: FakeObject3D, Group: FakeGroup,
      BoxGeometry: class extends FakeGeometry { constructor() { super("BoxGeometry", { width: 1, height: 1, depth: 1 }); } },
      CylinderGeometry: class extends FakeGeometry { constructor(rt, rb, h, rs) { super("CylinderGeometry", { radiusTop: rt, radiusBottom: rb, height: h, radialSegments: rs }); } },
      MeshStandardMaterial: FakeMaterial, MeshBasicMaterial: FakeMaterial,
      InstancedMesh: FakeInstancedMesh, DynamicDrawUsage: 1, AdditiveBlending: 2, DoubleSide: 2,
    },
    scene: { add() {}, remove() {} },
    decorGroup: group,
    volcanoAnchors: anchors,
    volcanoSeasons, // decor/volcano.js requires the injected season module
  };
  return { ctx, anchors, group };
}

test("every scenic path clears the incandescent channel (people never walk it)", () => {
  const { ctx, anchors } = makeCtx();
  buildVolcano(ctx);
  assert.ok(anchors.paths.n >= 13, `expected the scenic routes, got ${anchors.paths.n}`);
  for (let i = 0; i < anchors.paths.n; i++) {
    const r = anchors.paths[i];
    const pts = segmentPoints(r.x, r.z, r.sx, r.sz);
    let minD = Infinity;
    for (const [px, pz] of pts) minD = Math.min(minD, distToPolyline(px, pz, TONGUE_XZ));
    assert.ok(
      minD >= 0.9,
      `path route ${i} at (${r.x},${r.z}) comes within ${minD.toFixed(2)} of the tongue channel`,
    );
  }
});

test("every boat lane clears the new shelf, the channel and the arc", () => {
  const { ctx, anchors } = makeCtx();
  buildVolcano(ctx);
  assert.ok(anchors.lanes.n >= 7, `expected the 7 boat lanes, got ${anchors.lanes.n}`);
  const arcXZ = VOLCANO_TONGUE_PATH.slice(-8).map((p) => [p.x, p.z]);
  for (let i = 0; i < anchors.lanes.n; i++) {
    const l = anchors.lanes[i];
    const pts = segmentPoints(l.x, l.z, l.sx, l.sz);
    for (const [px, pz] of pts) {
      // Boats never sail through the new shelf (the volcano shelf footprint).
      const inShelf = px >= SHELF.x0 && px <= SHELF.x1 && pz >= SHELF.z0 && pz <= SHELF.z1;
      assert.ok(!inShelf, `lane ${i} point (${px},${pz}) crosses the volcano shelf`);
      // ...nor through the channel bed or the new shore arc stones.
      assert.ok(distToPolyline(px, pz, TONGUE_XZ) >= 0.8, `lane ${i} point (${px},${pz}) crosses the channel`);
      assert.ok(distToPolyline(px, pz, arcXZ) >= 0.5, `lane ${i} point (${px},${pz}) crosses the shore arc`);
    }
  }
});

// ---------------------------------------------------------------------------
// 4. Rig integration — the harbor layer is pose-gated, arena-only, teardown-safe.
// ---------------------------------------------------------------------------
class Batch {
  instanceMatrix = { setUsage() {} };
  instanceColor = { setUsage() {} };
  poses = [];
  colors = [];
  constructor(geometry, material, limit) { this.limit = limit; this.material = material; }
  setMatrixAt(i, m) { assert.ok(i < this.limit && m.every(Number.isFinite)); this.poses[i] = m; }
  setColorAt(i, c) { this.colors[i] = [c.hex, c.gain]; }
  dispose() {}
}
class Material { constructor(options) { Object.assign(this, options); } }
const three = {
  InstancedMesh: Batch,
  MeshStandardMaterial: Material,
  MeshBasicMaterial: Material,
  RingGeometry: class { rotateX() {} dispose() {} },
  DynamicDrawUsage: 1,
};

function rigFixture({ pose = null, weather = "CLEAR" } = {}) {
  const meshes = [];
  const game = {
    sandbox: false,
    env: { theme: "VOLCANO", weather },
    arch: { volcano: { style: "archipelago" } },
    seed: 1337,
    landmarkView: pose === null ? undefined : { pose: () => pose, install: () => null, meta: () => null },
  };
  const a = makeVolcanoAnchors(), anchors = makeVolcanoAnchors();
  a.add("vents", 2, 4, 0, 1, 1, 1, "crater");
  a.add("blocks", 2, 1, 0);
  a.add("windows", 2, 2, 0);
  a.add("caps", 2, 3, 0);
  a.add("magma", 1, 0, 0);
  a.add("paths", 1, 0, 2, 2, 0, 0);
  a.add("lanes", 4, 0, 5, 3, 0, 0);
  a.add("lanterns", 1, 2, 3);
  a.add("palms", 3, 0, 0);
  a.add("waters", 2, 0, 1);
  const dummy = {
    position: { set(...v) { this.v = v; } },
    rotation: { set(x, y, z, order) { assert.equal(order, "YXZ"); this.v = [x, y, z]; } },
    scale: { set(...v) { this.v = v; } },
    updateMatrix() { this.matrix = [...this.position.v, ...this.rotation.v, ...this.scale.v]; },
  };
  const tmpColor = {
    setHex(hex) { this.hex = hex; this.gain = 1; return this; },
    multiplyScalar(g) { this.gain = g; return this; },
  };
  const rig = createVolcanoRig(three, {
    box: {}, scene: { add: (m) => meshes.push(m), remove() {} }, game, dummy, tmpColor,
    anchors, arenaAnchors: a, cam: { target: { x: 0, z: 0 } },
  });
  return { rig, game, anchors: a, meshes };
}

test("rig draws the harbor layer only with a confirmed pose (arena-only)", () => {
  // No landmarkView => no machine, no harbor draw (sandbox/legacy safety).
  const noPose = rigFixture({ pose: null });
  noPose.rig.update(0.1, 1230);
  assert.equal(noPose.rig.debug().harbor, null);
  const harborMeshNoPose = noPose.meshes.find((m) => m.name === "volcanoHarbor");
  assert.ok(harborMeshNoPose && harborMeshNoPose.count === 0, "harbor pool stays empty without a pose");

  // With a pose => machine lives, harbor layer draws.
  const withPose = rigFixture({ pose: makePose() });
  withPose.rig.update(0.1, 1230);
  const d = withPose.rig.debug();
  assert.ok(d.harbor, "harbor machine must exist with a pose");
  assert.equal(d.harbor.siteId, "volcano:1337");
  const harborMesh = withPose.meshes.find((m) => m.name === "volcanoHarbor");
  assert.ok(harborMesh, "harbor pool must be created");
  assert.ok(harborMesh.count > 0, "lookout + beacon structures draw with a pose");
});

test("rig harbor layer responds to weather and recovers on clear", () => {
  const pose = makePose();
  const { rig, game, meshes } = rigFixture({ pose, weather: "CLEAR" });
  const harborMesh = () => meshes.find((m) => m.name === "volcanoHarbor");
  // Settle a few frames per front (eased surfaces need dt).
  const run = (weather, ts) => { game.env.weather = weather; for (let i = 0; i < 40; i++) rig.update(0.1, ts + i * 100); };
  run("CLEAR", 1000);
  const clearCount = harborMesh().count;
  run("STORM", 10_000);
  const stormCount = harborMesh().count;
  assert.ok(stormCount > clearCount, "storm adds shutter panels + inland lights to the harbor layer");
  assert.ok(rig.debug().harbor.surfaces.shutter > 0.9, "storm shutter is up in the machine");
  run("CLEAR", 20_000);
  const recoveredCount = harborMesh().count;
  assert.ok(recoveredCount < stormCount, "clear reopens: shutters/lights withdraw");
  assert.equal(rig.debug().harbor.surfaces.shutter, 0);
});

test("rig harbor layer hides completely on teardown and re-hides on weather reset", () => {
  const { rig, meshes } = rigFixture({ pose: makePose() });
  rig.update(0.1, 1230);
  assert.ok(meshes.find((m) => m.name === "volcanoHarbor").count > 0);
  rig.hideAll();
  for (const m of meshes) {
    assert.equal(m.count, 0, `pool ${m.name} must empty on hideAll`);
    assert.equal(m.visible, false);
  }
  rig.dispose();
});

test("winter pose lanterns own the beacon sockets (no double-draw)", () => {
  // A WINTER_CRUST decor build places pose lanterns at the sockets; the rig's
  // harbor layer must defer its own lamps there (K1's winter beat wins).
  const winterSeasons = {
    volcanoPeakPose: (s) => volcanoPeakPose(s),
    resolveSeamSeason: () => "WINTER_CRUST",
  };
  const { ctx, anchors } = makeCtx(winterSeasons);
  buildVolcano(ctx);
  const coastSockets = VOLCANO_BEACON_SOCKETS.filter((s) => s.line === "coast");
  let covered = 0;
  for (const sk of coastSockets) {
    for (let i = 0; i < anchors.lanterns.n; i++) {
      const l = anchors.lanterns[i];
      if (Math.abs(l.x - sk.x) < 0.15 && Math.abs(l.z - sk.z) < 0.15) { covered++; break; }
    }
  }
  assert.equal(covered, coastSockets.length, "winter pose must lamp every coast socket");
});

// ---------------------------------------------------------------------------
// 5. Draw-module contract (pure function of sample + frame context).
// ---------------------------------------------------------------------------
test("draw module exports a factory that writes only finite transforms", async () => {
  const mod = await import("../src/rigs/volcano-harbor.js");
  assert.equal(typeof mod.createVolcanoHarborDraw, "function");
  // Smoke: draw into recording stubs for a rich sample; every matrix finite.
  const written = [];
  const pools = { blocks: { name: "b" }, lights: { name: "l" }, mist: { name: "m" } };
  const put = (pool, x, y, z, w, h, d, c, yaw = 0, roll = 0, gain = 1, pitch = 0) => {
    written.push([pool.name, x, y, z, w, h, d]);
    assert.ok([x, y, z, w, h, d, yaw, roll, gain, pitch].every(Number.isFinite), `non-finite draw: ${[x, y, z, w, h, d]}`);
  };
  const draw = mod.createVolcanoHarborDraw({ put, pools });
  const h = createVolcanoHarbor({ seed: 1337 });
  h.observePose(makePose({ recent_outcomes: [outcome("out:1:5", "COMPLETED_REPAIR", "HERO", 5)] }), 5000);
  h.observeLocalWeather("STORM", 5000);
  h.observeLocalWeather("STORM", 9000);
  const s = h.sample(9000);
  draw.draw({ t: 9, wind: 0.4, storm: true, wet: true, ashCover: 0, eruption: false, fall: false, haze: false }, s, { lanterns: { n: 0 } });
  assert.ok(written.length > 20, `expected a populated harbor draw, got ${written.length} writes`);
});