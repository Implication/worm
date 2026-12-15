// worm#189 (K3): the lava tongue — centerline purity, story beats, and the
// rig's single-owner flow handoff. Pure modules run without DOM/THREE; the
// rig integration reuses the volcano-rig stub harness shape.
import test from "node:test";
import assert from "node:assert/strict";
import * as seasons from "../src/volcano-seasons.js";
import { createTongueStory, tongueLaneForShelf, CONTACT_MS } from "../src/volcano-tongue.js";
import { validateLandmarkBlock, freezeLandmarkPose } from "../src/landmark-view.js";
import { makeVolcanoAnchors } from "../src/volcano-kit.js";
import { createVolcanoRig } from "../src/rigs/volcano.js";

const { VOLCANO_TONGUE_PATH, VOLCANO_TONGUE_WAYPOINTS, tonguePathPoint, TONGUE_EAST, TONGUE_WEST, TONGUE_SOUTH, TONGUE_LANE_W } = seasons;

// Mirror of the K1 tier DNA (volcano-seasons.js) for independent checks.
const PK = { x: -25, z: -19 };
const tierBase = (k) => ({
  cx: PK.x + 0.24 * k, cz: PK.z - 0.14 * k,
  r: 7.5 - 1.02 * k, y: 0.2 + 1.28 * k, sy: k === 5 ? 0.8 : 1.46,
});
function hexBoundary(R, yaw, phi) {
  const a = R * Math.cos(Math.PI / 6);
  let x = (phi - yaw - Math.PI / 6) % (Math.PI / 3);
  if (x < 0) x += Math.PI / 3;
  x = Math.min(x, Math.PI / 3 - x);
  return a / Math.cos(x);
}

// ---------------------------------------------------------------------------
// 1. The centerline: connected, descending, pinned to K1, never buried.
// ---------------------------------------------------------------------------
test("tongue path: 19 raw waypoints pinned to the K1 autumn tongue anchors", () => {
  const k1 = seasons.volcanoPeakPose("AUTUMN_OVERFLOW").magma.filter((m) => m.tag === "tongue");
  assert.equal(k1.length, 13, "K1 autumn tongue has 13 anchors");
  for (let i = 0; i < 13; i++) {
    const w = VOLCANO_TONGUE_WAYPOINTS[i];
    const a = k1[i];
    // Same point, ±0.03 for the +0.02 y lift K1 applies to tongue anchors.
    assert.ok(Math.abs(w.x - a.x) < 0.01 && Math.abs(w.z - a.z) < 0.01 && Math.abs(w.y - (a.y - 0.02)) < 0.01,
      `waypoint ${i} drifted from K1 anchor: (${w.x},${w.y},${w.z}) vs (${a.x},${a.y},${a.z})`);
  }
  // Apron rows + shore terminus.
  assert.deepEqual(VOLCANO_TONGUE_WAYPOINTS[18], { x: -17.7, y: 0.24, z: -19.0 });
});

test("tongue path: connected and monotonically downhill", () => {
  assert.equal(VOLCANO_TONGUE_PATH.length, 96);
  for (let i = 1; i < VOLCANO_TONGUE_PATH.length; i++) {
    const p = VOLCANO_TONGUE_PATH[i];
    const q = VOLCANO_TONGUE_PATH[i - 1];
    assert.ok(p.y <= q.y + 1e-9, `ascent at sample ${i}: ${q.y} -> ${p.y}`);
    const step = Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
    assert.ok(step < 1.5, `disconnected jump at sample ${i}: ${step.toFixed(2)}`);
  }
  const last = VOLCANO_TONGUE_PATH[VOLCANO_TONGUE_PATH.length - 1];
  assert.equal(last.x, -17.7);
  assert.equal(last.z, -19.0);
});

test("tongue path: no sample buried by the tier-above hex flare", () => {
  for (const p of VOLCANO_TONGUE_PATH) {
    for (let j = 1; j <= 5; j++) {
      const t = tierBase(j);
      if (p.y < t.y - 1e-9 || p.y > t.y + 0.18 + 1e-9) continue;
      const f = Math.min(1, (p.y - t.y) / t.sy);
      const R = 1.24 * t.r + (t.r - 1.24 * t.r) * f;
      const dx = p.x - t.cx;
      const dz = p.z - t.cz;
      const b = hexBoundary(R, j * 0.26, Math.atan2(dx, dz));
      assert.ok(Math.hypot(dx, dz) >= b - 1e-6,
        `sample (${p.x},${p.y},${p.z}) buried under tier ${j} flare (d=${Math.hypot(dx, dz).toFixed(3)} < ${b.toFixed(3)})`);
    }
  }
});

test("tongue path: shore run stays outside the quiet water gap", () => {
  const gap = seasons.volcanoPeakPose("AUTUMN_OVERFLOW").gap;
  for (const p of VOLCANO_TONGUE_PATH) {
    if (p.y > 1.0) continue;
    const d = Math.hypot(p.x - gap.x, p.z - gap.z) - gap.r;
    assert.ok(d > 0.15, `shore sample (${p.x},${p.z}) inside the quiet gap (clearance ${d.toFixed(3)})`);
  }
});

test("tonguePathPoint: endpoints + lateral lanes", () => {
  const a = tonguePathPoint(0);
  const b = tonguePathPoint(1);
  assert.ok(Math.abs(a.x - VOLCANO_TONGUE_PATH[0].x) < 1e-9 && Math.abs(a.z - VOLCANO_TONGUE_PATH[0].z) < 1e-9);
  assert.ok(Math.abs(b.x + 17.7) < 1e-9 && Math.abs(b.z + 19.0) < 1e-9);
  // Lateral offset moves exactly lane-width along the normal.
  const c = tonguePathPoint(0.5, {}, TONGUE_EAST);
  const m = tonguePathPoint(0.5);
  const dx = c.x - m.x;
  const dz = c.z - m.z;
  assert.ok(Math.abs(Math.hypot(dx, dz) - TONGUE_LANE_W) < 1e-6);
  assert.ok(Math.abs(dx - m.nx * TONGUE_EAST) < 1e-6 && Math.abs(dz - m.nz * TONGUE_EAST) < 1e-6);
  assert.equal(TONGUE_WEST, -TONGUE_EAST);
  assert.equal(TONGUE_SOUTH, TONGUE_EAST * 2);
});

// ---------------------------------------------------------------------------
// 2. The story machine: beats, snap, wrap, staleness, fail-safe.
// ---------------------------------------------------------------------------
function pose(season, { cycle = 1, revision = 1, work = 0, target = 4, lastShelf = null, lastStageComplete = null } = {}) {
  return {
    site_id: "volcano-arena",
    cycle,
    revision,
    phase: "WORKING",
    stage: { index: 0, name: season, work, target },
    renewed_module: "SPILLWAY_HEAD",
    last_shelf: lastShelf,
    // worm#293: the additive rolled-stage completion signal (null on
    // pre-#293 blocks — the trigger must keep working without it).
    last_stage_complete: lastStageComplete,
  };
}

test("story: unknown stage name fails safe to dormant (never erupts)", () => {
  const s = createTongueStory({ seed: 7 });
  const r = s.observe(pose("HOLIDAY_ERUPTION"), 100);
  assert.equal(r.rejected, "stage");
  const f = s.sample(200);
  assert.equal(f.active, false);
  assert.equal(f.beat, "dormant");
  assert.equal(f.headF, 0);
});

test("story: first observe snaps to the confirmed state (no run-up)", () => {
  const s = createTongueStory({ seed: 7 });
  s.observe(pose("AUTUMN_OVERFLOW", { work: 2, target: 4 }), 1000);
  const f = s.sample(1016);
  assert.ok(Math.abs(f.headF - 0.5) < 0.02, `headF should snap near 0.5, got ${f.headF}`);
  assert.equal(f.beat, "flow");
});

test("story: spring dormant, summer seam opens without a tongue", () => {
  const s = createTongueStory({ seed: 7 });
  s.observe(pose("SPRING_RUNOFF"), 0);
  let f = s.sample(5000);
  assert.equal(f.beat, "dormant");
  assert.equal(f.headF, 0);
  s.observe(pose("SUMMER_PRESSURE", { revision: 2 }), 6000);
  f = s.sample(12000);
  assert.equal(f.beat, "seam");
  assert.ok(f.seam > 0.9, `seam should open, got ${f.seam}`);
  assert.equal(f.headF, 0, "summer never grows a tongue");
});

test("story: autumn head tracks confirmed work, downhill only", () => {
  const s = createTongueStory({ seed: 7 });
  s.observe(pose("AUTUMN_OVERFLOW", { work: 1, target: 4 }), 0);
  const a = s.sample(2000).headF;
  s.observe(pose("AUTUMN_OVERFLOW", { work: 2, target: 4, revision: 2 }), 3000);
  const b = s.sample(5000).headF;
  s.observe(pose("AUTUMN_OVERFLOW", { work: 3, target: 4, revision: 3 }), 6000);
  const c = s.sample(8000).headF;
  assert.ok(a < b && b < c, `head must advance: ${a} ${b} ${c}`);
  assert.ok(c <= 1.0001);
});

test("story: contact fires once at completion, decays, never replays", () => {
  const s = createTongueStory({ seed: 7 });
  s.observe(pose("AUTUMN_OVERFLOW", { work: 3, target: 4 }), 0);
  s.sample(1000);
  const r = s.observe(pose("AUTUMN_OVERFLOW", { work: 4, target: 4, revision: 2 }), 2000);
  assert.equal(r.contact, true, "completion fires the contact beat");
  let f = s.sample(2100);
  assert.equal(f.beat, "contact");
  assert.ok(f.contactF > 0.9);
  f = s.sample(2000 + CONTACT_MS + 100);
  assert.equal(f.contactF, 0, "fan is bounded");
  assert.equal(f.beat, "landing");
  // Same cycle: never re-fires.
  const r2 = s.observe(pose("AUTUMN_OVERFLOW", { work: 4, target: 4, revision: 3 }), 9000);
  assert.notEqual(r2.contact, true);
});

// worm#293: the server rolls a completed non-final stage into the next one
// inside the same advance call, so AUTUMN_OVERFLOW @ target never appears in
// a snapshot. The additive last_stage_complete signal exposes the completion
// instant — the K3 contact beat must fire from it.
test("story: the rolled-stage signal fires contact when the server already rolled to winter", () => {
  const s = createTongueStory({ seed: 7 });
  // Live flow: autumn under work, no completion yet.
  s.observe(pose("AUTUMN_OVERFLOW", { work: 3, target: 4 }), 0);
  s.sample(1000);
  // The roll: the stage now reads WINTER_CRUST @ 0, the signal carries the
  // completion instant.
  const r = s.observe(pose("WINTER_CRUST", {
    work: 0, target: 4, revision: 2,
    lastStageComplete: { stage: "AUTUMN_OVERFLOW", cycle: 1 },
  }), 2000);
  assert.equal(r.contact, true, "the rolled completion fires the contact beat");
  assert.equal(s.debug().contactFired, true);
  const f = s.sample(2100);
  assert.ok(f.contactF > 0.9, `the fan plays at the landing, got ${f.contactF}`);
  assert.ok(f.bandF > 0.5, "the cooled band reconstructs");
  // Bounded fan, then silence — and never a second fire within the cycle.
  const f2 = s.sample(2000 + CONTACT_MS + 100);
  assert.equal(f2.contactF, 0, "fan is bounded");
  const r2 = s.observe(pose("WINTER_CRUST", {
    work: 1, target: 4, revision: 3,
    lastStageComplete: { stage: "AUTUMN_OVERFLOW", cycle: 1 },
  }), 9000);
  assert.notEqual(r2.contact, true, "never re-fires within the cycle");
});

test("story: a stale-cycle signal never fires in the new cycle", () => {
  const s = createTongueStory({ seed: 7 });
  // Cycle 1: autumn under work, then the rolled winter pose fires once.
  s.observe(pose("AUTUMN_OVERFLOW", { cycle: 1, work: 3, target: 4 }), 0);
  s.sample(1000);
  s.observe(pose("WINTER_CRUST", {
    cycle: 1, work: 0, target: 4, revision: 2,
    lastStageComplete: { stage: "AUTUMN_OVERFLOW", cycle: 1 },
  }), 2000);
  // The wrap: cycle 2 starts; the server stamp still carries cycle 1.
  const r = s.observe(pose("SPRING_RUNOFF", {
    cycle: 2, revision: 5,
    lastStageComplete: { stage: "AUTUMN_OVERFLOW", cycle: 1 },
  }), 5000);
  assert.equal(r.cycleChanged, true);
  assert.notEqual(r.contact, true, "a stale-cycle stamp never fires in the new cycle");
  assert.equal(s.debug().contactFired, false, "the wrap reset the gate; the stale stamp must not re-arm it");
});

test("story: only the AUTUMN_OVERFLOW stamp fires — other stages are ignored", () => {
  const s = createTongueStory({ seed: 7 });
  s.observe(pose("SUMMER_PRESSURE", { work: 2, target: 4 }), 0);
  s.sample(1000);
  const r = s.observe(pose("AUTUMN_OVERFLOW", {
    work: 0, target: 4, revision: 2,
    lastStageComplete: { stage: "SUMMER_PRESSURE", cycle: 1 },
  }), 2000);
  assert.notEqual(r.contact, true, "a non-autumn stamp never fires the K3 beat");
  assert.equal(s.debug().contactFired, false);
});

test("story: joining a completed autumn via the signal snaps silently — no replayed fan", () => {
  const s = createTongueStory({ seed: 7 });
  const r = s.observe(pose("WINTER_CRUST", {
    work: 0, target: 4,
    lastStageComplete: { stage: "AUTUMN_OVERFLOW", cycle: 1 },
  }), 0);
  assert.notEqual(r.contact, true, "the first observe must not fire the fan");
  assert.equal(s.debug().contactFired, true, "the completion is registered, not replayed");
  const f = s.sample(50);
  assert.equal(f.contactF, 0);
  assert.ok(f.bandF > 0.9, "the cooled band reconstructs immediately");
});

test("worm#293 end-to-end: the real wire block fires the beat through validate → freeze → observe", () => {
  // The exact shape world_sim.rs::landmark_wire emits right after the roll:
  // AUTUMN_OVERFLOW completed (675 s on the measured timeline), the stage
  // already reads WINTER_CRUST @ 0, the signal carries the completion.
  const wireBlock = {
    version: 2,
    profile: "VOLCANO",
    site_id: "volcano:1337",
    phase: "WORKING",
    cycle: 1,
    stage: { index: 3, name: "WINTER_CRUST", work: 0, target: 1440 },
    pieces: 6,
    revision: 3,
    hold: { elapsed_ms: 0, duration_ms: 900000 },
    repair: null,
    prep: null,
    last_scar: null,
    last_change: { id: "chg:1:3:stage", kind: "STAGE", cycle: 1, revision: 3 },
    affected: { bay: "OVERFLOW_FLANK", reason: null, phase: "WORKING", seam: null },
    bays: ["SUMMIT_VENT", "SHORE_PATH", "OVERFLOW_FLANK", "HARBOR"],
    renewed_module: "TONGUE_EAST",
    dedication_marked: false,
    last_shelf: null,
    recent_outcomes: [],
    last_stage_complete: { stage: "AUTUMN_OVERFLOW", cycle: 1 },
    crew_beat: 45,
  };
  const frozen = freezeLandmarkPose(validateLandmarkBlock(wireBlock, "VOLCANO", 1337));
  assert.ok(frozen, "the real wire shape must validate");
  const s = createTongueStory({ seed: 1337 });
  // A viewer watching autumn under work (pre-roll pose, no signal yet)...
  s.observe(pose("AUTUMN_OVERFLOW", { work: 1300, target: 1440, revision: 2 }), 0);
  s.sample(1000);
  // ...sees the rolled pose: the wire block's signal fires the K3 beat.
  const r = s.observe(frozen, 2000);
  assert.equal(r.contact, true, "the rolled completion fires the contact beat");
  assert.equal(s.debug().contactFired, true);
  const f = s.sample(2100);
  assert.ok(f.contactF > 0.9, "the steam fan plays at the landing");
});

test("story: joining at a completed autumn snaps silently — no replayed fan", () => {
  const s = createTongueStory({ seed: 7 });
  const r = s.observe(pose("AUTUMN_OVERFLOW", { work: 4, target: 4 }), 0);
  assert.notEqual(r.contact, true, "first observe must not fire the fan");
  const f = s.sample(50);
  assert.equal(f.contactF, 0);
  assert.ok(f.bandF > 0.9, "the cooled band reconstructs immediately");
});

test("story: winter reconstructs the cooled landing, quiet summit", () => {
  const s = createTongueStory({ seed: 7 });
  s.observe(pose("WINTER_CRUST", { work: 4, target: 4 }), 0);
  const f = s.sample(100);
  assert.equal(f.beat, "quiet");
  assert.equal(f.headF, 0);
  assert.ok(f.bandF > 0.9, "winter shows the full cooled landing");
  assert.equal(f.contactF, 0, "no replayed contact");
});

test("story: cycle wrap carries last_shelf into the older band, resets the flow", () => {
  const s = createTongueStory({ seed: 1337 });
  s.observe(pose("AUTUMN_OVERFLOW", { work: 4, target: 4 }), 0);
  s.sample(100);
  const shelf = { id: "shelf:c1", channel: "SWITCHBACK_MID", cycle: 1, revision: 9 };
  const r = s.observe(pose("SPRING_RUNOFF", { cycle: 2, revision: 10, lastShelf: shelf }), 5000);
  assert.equal(r.cycleChanged, true);
  const f = s.sample(5100);
  assert.ok(f.oldBand, "older band persists after the wrap");
  assert.equal(f.oldBand.id, "shelf:c1");
  assert.equal(f.oldBand.channel, "SWITCHBACK_MID");
  assert.ok(f.oldBand.lane >= 0 && f.oldBand.lane <= 2, "bounded lane choice");
  assert.equal(f.headF, 0, "new cycle starts with no flow");
});

test("story: stale revisions are ignored, never rewinding the flow", () => {
  const s = createTongueStory({ seed: 7 });
  s.observe(pose("AUTUMN_OVERFLOW", { work: 3, target: 4, revision: 5 }), 0);
  s.sample(1000);
  const r = s.observe(pose("AUTUMN_OVERFLOW", { work: 1, target: 4, revision: 4 }), 2000);
  assert.equal(r.stale, true);
  const f = s.sample(3000);
  assert.ok(f.headF > 0.5, "stale pose did not drag the head back downhill-ward");
});

test("story: reduced motion skips the contact fan and snaps easing", () => {
  let rm = true;
  const s = createTongueStory({ seed: 7, reducedMotion: () => rm });
  s.observe(pose("AUTUMN_OVERFLOW", { work: 3, target: 4 }), 0);
  s.sample(100);
  s.observe(pose("AUTUMN_OVERFLOW", { work: 4, target: 4, revision: 2 }), 1000);
  const f = s.sample(1100);
  assert.equal(f.contactF, 0, "reduced motion: no steam fan");
  assert.ok(f.bandF > 0.9, "reduced motion: band snaps in");
  rm = false;
});

test("tongueLaneForShelf: deterministic and bounded", () => {
  const a = tongueLaneForShelf("shelf:c1", 1337);
  const b = tongueLaneForShelf("shelf:c1", 1337);
  assert.equal(a, b, "same shelf + seed must pick the same lane");
  assert.ok(a >= 0 && a <= 2, "bounded to three lanes");
  const lanes = new Set(["shelf:c1", "shelf:c2", "shelf:c3", "shelf:c4", "shelf:c5", "shelf:c6"]
    .map((id) => tongueLaneForShelf(id, 1337)));
  assert.ok(lanes.size >= 2, "distinct shelves must not all collide on one lane");
});

// ---------------------------------------------------------------------------
// 3. Rig integration: single-owner handoff, kind-tag carry, dormant states.
// ---------------------------------------------------------------------------
class Batch {
  instanceMatrix = { setUsage() {}, count: 0 };
  instanceColor = { setUsage() {} };
  poses = [];
  colors = [];
  constructor(geometry, material, limit) {
    this.limit = limit;
    this.count = 0;
    this.instanceMatrix.count = limit;
  }
  setMatrixAt(i, m) {
    assert.ok(i < this.limit && m.every(Number.isFinite));
    this.poses[i] = m;
  }
  setColorAt(i, c) {
    this.colors[i] = [c.hex, c.gain];
  }
  dispose() {}
}
class Material {
  constructor(options) {
    Object.assign(this, options);
  }
}
const three = {
  InstancedMesh: Batch,
  MeshStandardMaterial: Material,
  MeshBasicMaterial: Material,
  RingGeometry: class { rotateX() {} dispose() {} },
  DynamicDrawUsage: 1,
};

function rigFixture({ pose: initialPose = null, reducedMotion = () => false } = {}) {
  const meshes = [];
  const game = {
    sandbox: false,
    seed: 1337,
    env: { theme: "VOLCANO", weather: "CLEAR" },
    arch: { volcano: { style: "archipelago" } },
    landmarkView: { pose: () => currentPose },
  };
  let currentPose = initialPose;
  const a = makeVolcanoAnchors();
  a.add("vents", -23.8, 7.4, -19.7, 1, 1, 1, "crater");
  a.add("blocks", -24, 1, -19);
  a.add("magma", -23.8, 7.36, -19.7, 1, 0.09, 1, "crater");
  a.add("magma", -21.5, 6.8, -18.5, 0.62, 0.09, 0.62, "tongue");
  a.add("magma", -20.0, 0.82, -11.7, 0.8, 0.08, 0.6, "delta");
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
    anchors: makeVolcanoAnchors(), arenaAnchors: a, cam: { target: { x: 0, z: 0 } }, reducedMotion,
  });
  const magma = () => meshes.find((m) => m.name === "volcanoMagma");
  function frame(ts, dt = 0.1) {
    rig.update(dt, ts);
    return rig.debug();
  }
  return { rig, game, meshes, magma, frame, setPose: (p) => { currentPose = p; } };
}

test("rig: no confirmed pose → no flow layer, baked magma still drawn", () => {
  const { frame, magma } = rigFixture();
  frame(1000);
  const m = magma();
  // Baked crater + tongue + delta all drawn by glow (3 magma records).
  assert.equal(m.count, 3);
  const d = frame(1100);
  assert.equal(d.flowLive, false);
  assert.equal(d.flow, null);
});

test("rig: autumn flow live → baked tongue/delta skipped, flow line drawn (A/B)", () => {
  const { frame, magma, setPose } = rigFixture();
  // A: no pose — baked tongue present.
  frame(1000);
  const withBaked = magma().count;
  assert.equal(withBaked, 3);
  // B: confirmed autumn pose — flow owns the lanes.
  setPose(pose("AUTUMN_OVERFLOW", { work: 2, target: 4 }));
  frame(2000);
  const d = frame(2100);
  assert.equal(d.flowLive, true);
  const m = magma();
  // glow drew only the crater record (1) + flow line (44 hot + 1 head) = 46.
  assert.equal(m.count, 46, `expected single-owner draw, got ${m.count}`);
  // The baked tongue/delta positions must NOT appear as glow instances:
  // instance 0 is the crater; instances 1.. are flow samples, not the
  // baked (-21.5,6.8,-18.5) record at glow order.
  const firstFlow = m.poses[1];
  assert.ok(firstFlow[1] > 7.0, "flow line starts at the notch head, not the baked mid-cone record");
});

test("rig: winter pose reconstructs the cooled band immediately", () => {
  const { frame, setPose, magma } = rigFixture();
  setPose(pose("WINTER_CRUST", { work: 4, target: 4 }));
  frame(1000);
  const d = frame(1016);
  assert.equal(d.flowLive, true);
  assert.equal(d.flow.season, "WINTER_CRUST");
  const m = magma();
  // glow: crater only (tongue/delta skipped by the live owner) + cooled band (40) = 41.
  assert.equal(m.count, 41);
});

test("rig: hideAll drops the story; a re-entry re-snaps from the next pose", () => {
  const { rig, frame, setPose } = rigFixture();
  setPose(pose("AUTUMN_OVERFLOW", { work: 2, target: 4 }));
  frame(1000);
  assert.ok(rig.debug().flowLive);
  rig.hideAll();
  assert.equal(rig.debug().flow, null);
  // Re-enter with a fresh pose at a different progress — snaps, no run-up.
  setPose(pose("AUTUMN_OVERFLOW", { work: 3, target: 4, revision: 2 }));
  frame(5000);
  const d = frame(5016);
  assert.equal(d.flowLive, true);
  assert.ok(Math.abs(d.flow.eased.head - 0.75) < 0.02, `re-entry must snap, got ${d.flow.eased.head}`);
});

test("rig: camera never drives the flow (no pose → dormant regardless of frames)", () => {
  const { frame } = rigFixture();
  for (let ts = 1000; ts < 100000; ts += 1000) frame(ts);
  const d = frame(100000);
  assert.equal(d.flowLive, false);
  assert.equal(d.flow, null);
});

test("rig: sandbox never runs the story even with a pose", () => {
  const { frame, setPose, game } = rigFixture({ pose: pose("AUTUMN_OVERFLOW", { work: 4, target: 4 }) });
  const arena = frame(1000);
  assert.equal(arena.flowLive, true, "arena fixture sanity");
  game.sandbox = true;
  const sand = frame(2000);
  assert.equal(sand.flowLive, false, "sandbox never runs the landmark story");
});
