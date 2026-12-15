// worm#185 (K1) — pure contract tests for the VOLCANO seasonal stills module.
// The four seasonal poses, the named registries K3/K4 read, the grayscale
// silhouette signatures and the geometry invariants (one peak, connected
// descending channel, glow riding on beds, permanent fossil scar, quiet water
// gap) are all pinned here WITHOUT a DOM or THREE: the module is pure data.
// Decor-level integration (batches, pools, contact against real instances)
// lives in volcano-arena.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  VOLCANO_SEASONS,
  DEFAULT_VOLCANO_SEASON,
  VOLCANO_BAYS,
  resolveVolcanoSeason,
  volcanoSeasonFromSearch,
  resolveSeamSeason,
  VOLCANO_CHANNEL_SEGMENTS,
  VOLCANO_TERRACE_CAPS,
  VOLCANO_BEACON_SOCKETS,
  VOLCANO_SHORELINE_OLD,
  FOSSIL_SCAR,
  volcanoPeakPose,
  VOLCANO_TONGUE_PATH,
  tonguePathPoint,
} from "../src/volcano-seasons.js";

const PK = { x: -25, z: -19 };                 // peak center (unchanged DNA)
const CRATER = { x: -23.8, z: -19.7 };         // crater bowl center (top tier)
const NOTCH_AZ = 0.4;                          // rim-hex-0 phase == harbor notch
const HARBOR = { x: 25.5, z: 10.6 };           // pier deck center (SE islet)
const TAU = Math.PI * 2;

const azOf = (x, z, c) => Math.atan2(z - c.z, x - c.x);
const azDiff = (a, b) => {
  const d = Math.abs(a - b) % TAU;
  return d > Math.PI ? TAU - d : d;
};
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const topOf = (rec) => rec.y + rec.sy;

// Rim-family hexes: the crater rim ring columns (small footprint, tall crest).
// Lowered split horns and the winter crust fill sit below the crest line and
// are classified separately by their tops.
const rimFamily = (pose) => pose.hexes.filter(
  (h) => h.sx <= 1.2 && dist(h, CRATER) >= 1.8 && dist(h, CRATER) <= 2.9 && topOf(h) >= 8.0);
const hornHexes = (pose) => pose.hexes.filter(
  (h) => h.sx <= 1.2 && dist(h, CRATER) >= 1.8 && dist(h, CRATER) <= 2.9 && topOf(h) < 8.0 && topOf(h) > 7.5);
const stonesTagged = (pose, tag) => pose.stones.filter((s) => s.tag === tag);

// ---------------------------------------------------------------------------
// Vocabulary — parity with the K2 (#187) wire names so K3 can bind one clock.
// ---------------------------------------------------------------------------
test("season vocabulary matches the K2 wire names in island-year order", () => {
  // src/landmark.rs (worm#187) stage names — kept identical here so the
  // seasonal stills and the season clock speak one vocabulary.
  assert.deepEqual([...VOLCANO_SEASONS],
    ["SPRING_RUNOFF", "SUMMER_PRESSURE", "AUTUMN_OVERFLOW", "WINTER_CRUST"]);
  assert.ok(Object.isFrozen(VOLCANO_SEASONS));
  assert.equal(DEFAULT_VOLCANO_SEASON, "SPRING_RUNOFF");
  assert.ok(VOLCANO_SEASONS.includes(DEFAULT_VOLCANO_SEASON));
  // landmark.rs bays vocabulary (SUMMIT_VENT / SHORE_PATH / OVERFLOW_FLANK / HARBOR).
  assert.deepEqual([...VOLCANO_BAYS], ["SUMMIT_VENT", "SHORE_PATH", "OVERFLOW_FLANK", "HARBOR"]);
  assert.ok(Object.isFrozen(VOLCANO_BAYS));
});

test("resolveVolcanoSeason normalizes case/whitespace and rejects everything else", () => {
  for (const s of VOLCANO_SEASONS) assert.equal(resolveVolcanoSeason(s), s);
  assert.equal(resolveVolcanoSeason("spring_runoff"), "SPRING_RUNOFF");
  assert.equal(resolveVolcanoSeason("  Winter_Crust  "), "WINTER_CRUST");
  assert.equal(resolveVolcanoSeason("BOGUS"), null);
  assert.equal(resolveVolcanoSeason(""), null);
  assert.equal(resolveVolcanoSeason(null), null);
  assert.equal(resolveVolcanoSeason(undefined), null);
  assert.equal(resolveVolcanoSeason(42), null);
  assert.equal(resolveVolcanoSeason({}), null);
});

test("volcanoSeasonFromSearch parses the ?volcanoSeason= review seam", () => {
  assert.equal(volcanoSeasonFromSearch("?volcanoSeason=AUTUMN_OVERFLOW"), "AUTUMN_OVERFLOW");
  assert.equal(volcanoSeasonFromSearch("?seed=1&volcanoSeason=summer_pressure"), "SUMMER_PRESSURE");
  // Accepts a bare query string too (no leading "?").
  assert.equal(volcanoSeasonFromSearch("volcanoSeason=WINTER_CRUST"), "WINTER_CRUST");
  assert.equal(volcanoSeasonFromSearch("?volcanoSeason=NOPE"), null);
  assert.equal(volcanoSeasonFromSearch("?volcanoSeason="), null);
  assert.equal(volcanoSeasonFromSearch(""), null);
  assert.equal(volcanoSeasonFromSearch(null), null);
  assert.equal(volcanoSeasonFromSearch("#volcanoSeason=WINTER_CRUST"), null);
});

test("resolveSeamSeason: ctx override wins, then the URL, then the default", () => {
  assert.equal(resolveSeamSeason("SUMMER_PRESSURE", "?volcanoSeason=SPRING_RUNOFF"), "SUMMER_PRESSURE");
  assert.equal(resolveSeamSeason(null, "?volcanoSeason=WINTER_CRUST"), "WINTER_CRUST");
  assert.equal(resolveSeamSeason(undefined, ""), DEFAULT_VOLCANO_SEASON);
  // An invalid explicit value falls through instead of crashing the build.
  assert.equal(resolveSeamSeason("BOGUS", "?volcanoSeason=AUTUMN_OVERFLOW"), "AUTUMN_OVERFLOW");
  assert.equal(resolveSeamSeason("BOGUS", "NOT-A-URL"), DEFAULT_VOLCANO_SEASON);
  assert.equal(resolveSeamSeason(undefined, undefined), DEFAULT_VOLCANO_SEASON);
});

// ---------------------------------------------------------------------------
// Pose resolution — frozen, deterministic, strict about vocabulary.
// ---------------------------------------------------------------------------
test("volcanoPeakPose rejects unknown seasons instead of guessing", () => {
  assert.throws(() => volcanoPeakPose(null), RangeError);
  assert.throws(() => volcanoPeakPose("BOGUS"), RangeError);
  assert.throws(() => volcanoPeakPose(7), RangeError);
});

test("poses are frozen and deterministic", () => {
  for (const s of VOLCANO_SEASONS) {
    const a = volcanoPeakPose(s);
    const b = volcanoPeakPose(s);
    assert.equal(a.season, s);
    assert.ok(Object.isFrozen(a), "pose must be frozen");
    assert.ok(Object.isFrozen(a.hexes) && Object.isFrozen(a.stones) && Object.isFrozen(a.magma));
    assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));
  }
});

// ---------------------------------------------------------------------------
// One main peak — the rework reshapes the EXISTING cone, never stacks a copy.
// ---------------------------------------------------------------------------
test("one main peak: six tiers clustered on the one center, one big crater", () => {
  for (const s of VOLCANO_SEASONS) {
    const pose = volcanoPeakPose(s);
    assert.equal(pose.hexes.filter((h) => h.tag === "tier").length, 6, `${s}: tier count`);
    for (const t of pose.hexes.filter((h) => h.tag === "tier")) {
      assert.ok(dist(t, PK) <= 1.6, `${s}: tier drifted off the peak center`);
    }
    const bigCraters = pose.vents.filter((v) => v.kind === "crater" && v.sx > 1.5);
    assert.equal(bigCraters.length, 1, `${s}: exactly one main crater vent`);
    assert.ok(dist(bigCraters[0], CRATER) <= 0.05, `${s}: crater vent off the bowl center`);
    // The summit steam vent stays coaxial with the crater.
    const summit = pose.vents.find((v) => v.tag === "summit");
    assert.ok(summit, `${s}: summit vent missing`);
    assert.ok(dist(summit, bigCraters[0]) <= 0.05, `${s}: summit vent not coaxial`);
    // No second cone: nothing with a summit-height crest in the near annulus
    // outside the one peak cluster.
    for (const h of pose.hexes) {
      const d = dist(h, PK);
      if (topOf(h) > 6.5 && d > 4.6 && d < 10.5) {
        assert.fail(`${s}: second summit cluster at r=${d.toFixed(2)} from the peak`);
      }
    }
  }
});

test("notch: one harbor-facing gap per pose, with the season's treatment", () => {
  const treatments = {};
  for (const s of VOLCANO_SEASONS) {
    const pose = volcanoPeakPose(s);
    treatments[s] = pose.notch.treatment;
    assert.ok(pose.notch.halfWidth > 0);
    // The gap: no tall rim column inside the notch sector.
    for (const h of rimFamily(pose)) {
      assert.ok(azDiff(azOf(h.x, h.z, CRATER), NOTCH_AZ) >= pose.notch.halfWidth - 1e-9,
        `${s}: rim hex inside the notch gap`);
    }
    // The notch faces the harbor side of the island.
    assert.ok(azDiff(NOTCH_AZ, azOf(HARBOR.x, HARBOR.z, PK)) < 0.25,
      `${s}: notch does not face the harbor`);
  }
  // Each season reads differently at the rim (also pinned via silhouettes).
  assert.equal(treatments.SPRING_RUNOFF, "gully");
  assert.equal(treatments.SUMMER_PRESSURE, "split");
  assert.equal(treatments.AUTUMN_OVERFLOW, "widened");
  assert.equal(treatments.WINTER_CRUST, "crust");
  // Treatment geometry exists where promised.
  assert.ok(stonesTagged(volcanoPeakPose("SPRING_RUNOFF"), "gullyCut").length >= 1, "spring gully cut");
  const summer = volcanoPeakPose("SUMMER_PRESSURE");
  assert.ok(hornHexes(summer).length >= 1, "summer split rim needs a lowered horn");
  assert.ok(rimFamily(summer).length >= 4, "summer keeps raised horns");
  assert.ok(stonesTagged(summer, "sill").length >= 1, "summer lowered sill");
  assert.ok(stonesTagged(volcanoPeakPose("AUTUMN_OVERFLOW"), "ash").length >= 4, "autumn ash banks");
  const winter = volcanoPeakPose("WINTER_CRUST");
  assert.ok(winter.hexes.some((h) => h.tag === "crustFill"), "winter crusts the notch");
});

// ---------------------------------------------------------------------------
// The channel — one connected, descending, named ribbon for K3 to animate.
// ---------------------------------------------------------------------------
test("channel segments are named, ordered, connected and descending", () => {
  const ids = VOLCANO_CHANNEL_SEGMENTS.map((s) => s.id);
  assert.deepEqual(ids, [
    "SPILLWAY_HEAD", "SWITCHBACK_UPPER", "SWITCHBACK_MID", "SWITCHBACK_LOWER",
    "BASE_RUN", "DELTA_APRON", "SHORE_RUN",
  ]);
  assert.ok(Object.isFrozen(VOLCANO_CHANNEL_SEGMENTS));
  VOLCANO_CHANNEL_SEGMENTS.forEach((s, i) => {
    assert.equal(s.order, i);
    assert.ok(VOLCANO_BAYS.includes(s.bay), `${s.id}: unknown bay`);
    assert.match(s.name, /^[A-Z_]+$/);
  });
  // Connectivity: each segment ends where the next begins (exact shared nodes).
  for (let i = 0; i < VOLCANO_CHANNEL_SEGMENTS.length - 1; i++) {
    const a = VOLCANO_CHANNEL_SEGMENTS[i], b = VOLCANO_CHANNEL_SEGMENTS[i + 1];
    assert.ok(dist(a.to, b.from) < 1e-6, `${a.id}->${b.id}: disconnected (${dist(a.to, b.from)})`);
    assert.ok(Math.abs(a.to.y - b.from.y) < 1e-6, `${a.id}->${b.id}: height break`);
  }
  // The chain descends from the notch to the shore and never climbs.
  const first = VOLCANO_CHANNEL_SEGMENTS[0], last = VOLCANO_CHANNEL_SEGMENTS.at(-1);
  assert.ok(first.from.y >= 7.0, "head starts at the crater rim");
  assert.ok(dist(first.from, CRATER) >= 2.0 && dist(first.from, CRATER) <= 3.2,
    "head starts just outside the rim");
  assert.ok(azDiff(azOf(first.from.x, first.from.z, CRATER), NOTCH_AZ) < 0.2,
    "head starts at the notch");
  assert.ok(last.to.y <= 0.3, "shore run ends at shelf level");
  let drops = 0;
  for (const s of VOLCANO_CHANNEL_SEGMENTS) {
    assert.ok(s.to.y <= s.from.y + 1e-9, `${s.id}: channel climbs`);
    if (s.from.y - s.to.y > 0.5) drops++;
  }
  assert.ok(drops >= 4, `expected >=4 real drops, got ${drops}`);
  assert.ok(first.from.y - last.to.y > 6.5, "total descent too small for rim-to-shore");
  // Bays: the flank rill is OVERFLOW_FLANK, the mouth/shore read SHORE_PATH.
  for (const s of VOLCANO_CHANNEL_SEGMENTS.slice(0, 5)) assert.equal(s.bay, "OVERFLOW_FLANK");
  for (const s of VOLCANO_CHANNEL_SEGMENTS.slice(5)) assert.equal(s.bay, "SHORE_PATH");
  // The switchback actually switchbacks: consecutive traverses reverse heading.
  const heading = (s) => Math.atan2(s.to.z - s.from.z, s.to.x - s.from.x);
  const upper = heading(VOLCANO_CHANNEL_SEGMENTS[1]);
  const mid = heading(VOLCANO_CHANNEL_SEGMENTS[2]);
  assert.ok(azDiff(upper, mid) > 1.2, "mid traverse must reverse the upper traverse");
});

test("every channel segment resolves into real geometry in every pose", () => {
  for (const s of VOLCANO_SEASONS) {
    const pose = volcanoPeakPose(s);
    for (const seg of pose.segments) {
      assert.ok(seg.beds >= 2, `${s}/${seg.id}: needs >=2 beds`);
      assert.ok(dist(seg.from, seg.to) > 0.4 || Math.abs(seg.from.y - seg.to.y) > 0.4,
        `${s}/${seg.id}: degenerate segment`);
    }
    assert.deepEqual(pose.segments.map((g) => g.id), VOLCANO_CHANNEL_SEGMENTS.map((g) => g.id));
  }
});

// ---------------------------------------------------------------------------
// Surface contact — glow rides on beds; no disconnected floating lava.
// ---------------------------------------------------------------------------
test("glow anchors ride on beds and tier tops (no floating lava)", () => {
  for (const s of VOLCANO_SEASONS) {
    const pose = volcanoPeakPose(s);
    const supports = [...pose.stones, ...pose.hexes];
    for (const m of pose.magma) {
      const hot = m.tag === "tongue" || m.tag === "head" || m.tag === "delta" || m.tag === "breakout";
      let supported = false;
      for (const sup of supports) {
        const dy = Math.abs(topOf(sup) - m.y);
        const tol = hot ? 0.08 : 0.16;
        if (dy > tol) continue;
        const ox = Math.abs(sup.x - m.x) <= sup.sx / 2 + m.sx / 2 + 0.3;
        const oz = Math.abs(sup.z - m.z) <= sup.sz / 2 + m.sz / 2 + 0.3;
        if (ox && oz) { supported = true; break; }
      }
      assert.ok(supported, `${s}: floating magma anchor tagged ${m.tag} at (${m.x.toFixed(2)},${m.y.toFixed(2)},${m.z.toFixed(2)})`);
    }
    // Every vent plume origin sits over its feature (coaxial, at or above it).
    for (const v of pose.vents) {
      if (v.kind !== "crater" && v.kind !== "steam" && v.kind !== "geyser") continue;
      if (v.tag === "gullySteam") {
        const bed = stonesTagged(pose, "gully").find((g) => dist(g, v) <= 0.35);
        assert.ok(bed, `${s}: gully steam vent without a gully bed`);
        assert.ok(v.y >= topOf(bed) - 0.05, `${s}: gully vent below its bed`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// The fossil scar — one old flow, visible and IDENTICAL through all poses.
// ---------------------------------------------------------------------------
test("the fossil flow is permanent, identical in every pose, and cold", () => {
  assert.ok(Object.isFrozen(FOSSIL_SCAR));
  assert.ok(FOSSIL_SCAR.waypoints.length >= 5);
  // One contiguous descending ribbon on the SW flank — away from the channel.
  for (let i = 1; i < FOSSIL_SCAR.waypoints.length; i++) {
    assert.ok(FOSSIL_SCAR.waypoints[i].y < FOSSIL_SCAR.waypoints[i - 1].y, "fossil must descend");
  }
  for (const w of FOSSIL_SCAR.waypoints) {
    const az = azOf(w.x, w.z, PK);
    assert.ok(az > 1.9 && az < 3.4, `fossil waypoint az ${az.toFixed(2)} off the SW flank`);
  }
  let ref = null;
  for (const s of VOLCANO_SEASONS) {
    const pose = volcanoPeakPose(s);
    const fossil = stonesTagged(pose, "fossil");
    assert.ok(fossil.length >= 5, `${s}: fossil scar missing`);
    const snap = JSON.stringify(fossil);
    if (ref === null) ref = snap;
    else assert.equal(snap, ref, `${s}: fossil scar drifted from the other poses`);
    // Cold: the fossil never glows in any season.
    assert.ok(!pose.magma.some((m) => m.tag === "fossil"), `${s}: fossil glows`);
  }
});

// ---------------------------------------------------------------------------
// Grayscale contract — rim and coast silhouettes change even in grayscale.
// ---------------------------------------------------------------------------
test("rim silhouettes are pairwise distinct (grayscale review strip)", () => {
  const sigs = VOLCANO_SEASONS.map((s) => volcanoPeakPose(s).silhouette.rim);
  for (const sig of sigs) {
    assert.equal(sig.length, 12);
    for (const v of sig) assert.ok(Number.isFinite(v));
  }
  for (let i = 0; i < sigs.length; i++) {
    for (let j = i + 1; j < sigs.length; j++) {
      const delta = Math.max(...sigs[i].map((v, k) => Math.abs(v - sigs[j][k])));
      assert.ok(delta >= 0.05, `rim signatures ${VOLCANO_SEASONS[i]}/${VOLCANO_SEASONS[j]} indistinguishable (max d=${delta.toFixed(3)})`);
    }
  }
});

test("coast silhouettes are pairwise distinct (grayscale review strip)", () => {
  const sigs = VOLCANO_SEASONS.map((s) => volcanoPeakPose(s).silhouette.coast);
  for (const sig of sigs) {
    assert.equal(sig.length, 12);
    for (const v of sig) assert.ok(Number.isFinite(v));
  }
  for (let i = 0; i < sigs.length; i++) {
    for (let j = i + 1; j < sigs.length; j++) {
      const delta = Math.max(...sigs[i].map((v, k) => Math.abs(v - sigs[j][k])));
      assert.ok(delta >= 0.15, `coast signatures ${VOLCANO_SEASONS[i]}/${VOLCANO_SEASONS[j]} indistinguishable (max d=${delta.toFixed(3)})`);
    }
  }
});

// ---------------------------------------------------------------------------
// Sightline — the ribbon reads from the harbor side.
// ---------------------------------------------------------------------------
test("the hot ribbon faces the harbor from the peak", () => {
  const harborDir = { x: HARBOR.x - PK.x, z: HARBOR.z - PK.z };
  const hl = Math.hypot(harborDir.x, harborDir.z);
  for (const s of VOLCANO_SEASONS) {
    const pose = volcanoPeakPose(s);
    const hotTags = new Set(["bed", "revetment", "beach", "foamArc", "lobe", "step", "apron"]);
    for (const rec of [...pose.stones, ...pose.foams]) {
      if (!hotTags.has(rec.tag)) continue;
      const vx = rec.x - PK.x, vz = rec.z - PK.z;
      const vl = Math.hypot(vx, vz);
      if (vl < 1e-6) continue;
      const dot = (vx * harborDir.x + vz * harborDir.z) / (vl * hl);
      assert.ok(dot > 0.05, `${s}: ${rec.tag} record at (${rec.x.toFixed(1)},${rec.z.toFixed(1)}) faces away from the harbor (dot=${dot.toFixed(2)})`);
    }
  }
});

// ---------------------------------------------------------------------------
// The quiet blue water gap — calm water beside the hot path, never filled.
// ---------------------------------------------------------------------------
test("a quiet water gap sits beside the hot path in every pose", () => {
  for (const s of VOLCANO_SEASONS) {
    const pose = volcanoPeakPose(s);
    const gap = pose.gap;
    assert.ok(gap && gap.r > 1.0, `${s}: missing water gap`);
    assert.ok(gap.x > -17.0, `${s}: gap must sit east of the shelf edge, in open water`);
    // No hot geometry inside the gap.
    for (const m of pose.magma) {
      assert.ok(dist(m, gap) > gap.r + 0.5, `${s}: magma inside the water gap`);
    }
    for (const st of pose.stones) {
      if (st.tag === "bed" || st.tag === "apron" || st.tag === "tongue") {
        assert.ok(dist(st, gap) > gap.r + 0.3, `${s}: hot bed inside the water gap`);
      }
    }
    // Calm water anchors fill the gap.
    const water = pose.waters.filter((w) => dist(w, gap) <= gap.r);
    assert.ok(water.length >= 1 && water.every((w) => w.kind === "sea"), `${s}: gap needs sea water anchors`);
    // Beside the hot path: the shore run fringes the gap closely.
    const shore = pose.segments.find((g) => g.id === "SHORE_RUN");
    assert.ok(Math.min(dist(shore.from, gap), dist(shore.to, gap)) < gap.r + 2.5,
      `${s}: gap is not beside the hot path`);
  }
});

// ---------------------------------------------------------------------------
// Per-season content — each still carries its authored story.
// ---------------------------------------------------------------------------
test("spring: steam gullies and fresh fern terraces, a restrained head", () => {
  const pose = volcanoPeakPose("SPRING_RUNOFF");
  const gullySteam = pose.vents.filter((v) => v.tag === "gullySteam");
  assert.ok(gullySteam.length >= 3, "spring needs steam gullies");
  assert.ok(gullySteam.every((v) => v.kind === "steam"));
  const ferns = pose.flora.filter((f) => f.tag === "terraceFern");
  assert.ok(ferns.length >= 6, "spring fern terraces");
  assert.equal(pose.magma.filter((m) => m.tag === "tongue").length, 0, "spring has no tongue");
  assert.ok(pose.magma.filter((m) => m.tag === "head").length <= 3, "spring head cracks stay small");
  assert.equal(pose.lanterns.length, 0, "spring lights no beacons");
});

test("summer: split rim, dry spillway, retracted shore", () => {
  const pose = volcanoPeakPose("SUMMER_PRESSURE");
  assert.equal(pose.notch.treatment, "split");
  assert.equal(pose.magma.filter((m) => m.tag === "tongue").length, 0, "summer spillway is dry");
  assert.equal(pose.magma.filter((m) => m.tag === "delta").length, 0, "summer delta is dry");
  const spring = volcanoPeakPose("SPRING_RUNOFF");
  const autumn = volcanoPeakPose("AUTUMN_OVERFLOW");
  assert.ok(pose.foams.length < spring.foams.length, "summer surf retracts vs spring");
  assert.ok(pose.foams.length < autumn.foams.length, "summer surf retracts vs autumn");
  assert.equal(pose.lanterns.length, 0);
});

test("autumn: ash banks, a restrained graded tongue and a protruding lobe", () => {
  const pose = volcanoPeakPose("AUTUMN_OVERFLOW");
  const tongue = pose.magma.filter((m) => m.tag === "tongue");
  assert.ok(tongue.length >= 8 && tongue.length <= 16, `autumn tongue bounded (got ${tongue.length})`);
  // Heat-graded: the brightest anchor is at the head end, coolest at the mouth.
  const head = tongue.reduce((a, b) => (a.y > b.y ? a : b));
  const mouth = tongue.reduce((a, b) => (a.y < b.y ? a : b));
  assert.ok(head.y > mouth.y + 3, "tongue must grade down-slope");
  const lobe = stonesTagged(pose, "lobe");
  assert.ok(lobe.length >= 4, "autumn protruding lobe");
  // The lobe pushes the coast east, past the arc's seaward line.
  const arcMaxX = Math.max(...pose.stones.filter((x) => x.tag === "revetment" || x.tag === "beach").map((x) => x.x));
  const lobeMaxX = Math.max(...lobe.map((x) => x.x));
  assert.ok(lobeMaxX > arcMaxX + 0.6, `lobe must protrude (lobe ${lobeMaxX.toFixed(2)} vs arc ${arcMaxX.toFixed(2)})`);
  assert.ok(pose.lanterns.length === 0);
});

test("winter: dark stepped shelf, thinner vents, lamp-lined pier and coast", () => {
  const winter = volcanoPeakPose("WINTER_CRUST");
  const spring = volcanoPeakPose("SPRING_RUNOFF");
  // Thinner vents than the calm season.
  const wSummit = winter.vents.find((v) => v.tag === "summit");
  const sSummit = spring.vents.find((v) => v.tag === "summit");
  assert.ok(wSummit.sx <= sSummit.sx * 0.6, "winter summit vent must thin");
  // One faint head ember instead of a tongue.
  assert.ok(winter.magma.filter((m) => m.tag === "tongue").length <= 1);
  // Dark stepped shelf.
  assert.ok(stonesTagged(winter, "step").length >= 2, "winter stepped shelf");
  const lum = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  };
  const wTiers = winter.hexes.filter((h) => h.tag === "tier");
  const sTiers = spring.hexes.filter((h) => h.tag === "tier");
  const wLum = wTiers.reduce((s, h) => s + lum(h.color), 0) / wTiers.length;
  const sLum = sTiers.reduce((s, h) => s + lum(h.color), 0) / sTiers.length;
  assert.ok(wLum < sLum, "winter tiers must read darker");
  // Lamp-lined pier + coast beacons, every lamp on a named socket.
  assert.ok(winter.lanterns.length >= 12, "winter beacon line");
  for (const l of winter.lanterns) {
    const socket = VOLCANO_BEACON_SOCKETS.find((sk) => Math.hypot(sk.x - l.x, sk.z - l.z) <= 0.35);
    assert.ok(socket, `winter lantern at (${l.x},${l.z}) is off every beacon socket`);
  }
  // The other seasons light nothing.
  for (const s of ["SPRING_RUNOFF", "SUMMER_PRESSURE", "AUTUMN_OVERFLOW"]) {
    assert.equal(volcanoPeakPose(s).lanterns.length, 0, `${s} must not light beacons`);
  }
});

// ---------------------------------------------------------------------------
// Named registries for K3/K4 — stable ids, sane placement.
// ---------------------------------------------------------------------------
test("beacon sockets are named, unique and placed on pier/coast lines", () => {
  assert.ok(VOLCANO_BEACON_SOCKETS.length >= 10);
  const ids = new Set();
  for (const sk of VOLCANO_BEACON_SOCKETS) {
    assert.ok(!ids.has(sk.id), `duplicate socket id ${sk.id}`);
    ids.add(sk.id);
    assert.ok(sk.line === "pier" || sk.line === "coast");
    if (sk.line === "pier") {
      assert.ok(sk.x >= 20 && sk.x <= 31.5 && sk.z >= 9.3 && sk.z <= 11.9, `${sk.id}: off the pier deck`);
    } else {
      const pose = volcanoPeakPose("AUTUMN_OVERFLOW");
      const near = pose.stones.some((st) => (st.tag === "beach" || st.tag === "revetment") && dist(st, sk) <= 1.6);
      assert.ok(near, `${sk.id}: coast socket not near the shore arc`);
    }
  }
});

test("terrace caps are named and sit on tier lips", () => {
  assert.ok(VOLCANO_TERRACE_CAPS.length >= 5);
  const ids = new Set();
  const tiers = volcanoPeakPose("SPRING_RUNOFF").hexes.filter((h) => h.tag === "tier");
  for (const cap of VOLCANO_TERRACE_CAPS) {
    assert.ok(!ids.has(cap.id), `duplicate cap id ${cap.id}`);
    ids.add(cap.id);
    let onTier = false;
    for (const t of tiers) {
      const r = t.sx / 2; // hex world radius == sx/2 (geom radius 0.5 * sx)
      if (dist(cap, t) <= r * 1.05 && Math.abs(cap.y - topOf(t)) <= 0.3) { onTier = true; break; }
    }
    assert.ok(onTier, `${cap.id}: cap does not sit on a tier lip`);
  }
});

test("the old shoreline registry traces the fossil shelf edge", () => {
  assert.ok(VOLCANO_SHORELINE_OLD.length >= 3);
  assert.ok(Object.isFrozen(VOLCANO_SHORELINE_OLD));
  for (const p of VOLCANO_SHORELINE_OLD) {
    assert.ok(Math.abs(p.x - -17.4) < 0.6, `old shore point x=${p.x} off the fossil east edge`);
    assert.ok(p.z >= -20 && p.z <= -10, `old shore point z=${p.z} out of range`);
  }
});

// ---------------------------------------------------------------------------
// Capacity headroom — the poses must fit the existing pools with room to spare.
// ---------------------------------------------------------------------------
test("per-pose anchor counts stay far inside the pool capacities", () => {
  const caps = { magma: 1024, vents: 128, waters: 512, lanterns: 256, flora: 192, caps: 1024 };
  const headroom = { magma: 260, vents: 72, waters: 64, lanterns: 96, flora: 150, caps: 120 };
  for (const s of VOLCANO_SEASONS) {
    const pose = volcanoPeakPose(s);
    for (const [pool, hard] of Object.entries(caps)) {
      assert.ok(pose[pool].length <= hard, `${s}/${pool}: ${pose[pool].length} exceeds headroom budget ${hard} (cap ${hard})`);
      assert.ok(pose[pool].length <= hard * 0.95);
    }
  }
});

// ---------------------------------------------------------------------------
// worm#189 (K3) — the live tongue must reach the sea uncut and unburied: the
// wall projection keeps it out of the tier prisms, and the band is sampled
// fine enough that the 0.8-wide blocks never open a crack along the run.
// ---------------------------------------------------------------------------
test("the tongue flow is unburied, continuous and descends summit-to-sea (worm#189)", () => {
  const L = VOLCANO_TONGUE_PATH.length;
  const hexes = volcanoPeakPose("AUTUMN_OVERFLOW").hexes;
  const COS30 = Math.cos(Math.PI / 6);
  // Hex boundary radius at angle phi — the same oracle buildTonguePath projects
  // against, so this test fails if the projection or the tier DNA drifts.
  const hexBoundary = (R, yaw, phi) => {
    const seg = Math.PI / 3;
    let d = (((phi - yaw) % seg) + seg) % seg;
    if (d > seg / 2) d -= seg;
    return (R * COS30) / Math.cos(d);
  };
  // Worst radial margin over every hex at height P.y: r - boundary. Negative =
  // inside the prism (buried). Wall-corner interpolation may graze; real burial
  // (an un-projected path) reads deeply negative.
  const worstMargin = (P) => {
    let worst = Infinity;
    for (const h of hexes) {
      const u = (P.y - h.y) / h.sy;
      if (u < 0 || u > 1) continue;
      const R = (0.62 - 0.12 * u) * h.sx;
      const dx = P.x - h.x, dz = P.z - h.z;
      const m = Math.hypot(dx, dz) - hexBoundary(R, h.yaw, Math.atan2(dz, dx));
      if (m < worst) worst = m;
    }
    return worst;
  };

  // Sample exactly the way rigs/volcano.js tongueBand does (step 0.12).
  const step = 0.12;
  const n = Math.max(1, Math.ceil(L / step));
  const p = { x: 0, y: 0, z: 0 };
  const pts = [];
  for (let i = 0; i <= n; i++) {
    tonguePathPoint(Math.min(1, (i * step) / L), p, 0);
    pts.push({ x: p.x, y: p.y, z: p.z });
  }

  // 1. Unburied: no rendered point sinks into a cone prism past a corner graze.
  let worst = Infinity;
  for (const q of pts) worst = Math.min(worst, worstMargin(q));
  assert.ok(worst >= -0.1, `tongue buried in cone: worst radial margin ${worst.toFixed(3)} (want >= -0.1)`);

  // 2. Continuous: consecutive band centres stay inside the 0.8 block width so
  //    the ribbon never cracks — lift-cascade lips read as steps, not gaps.
  let maxGap = 0;
  for (let i = 1; i < pts.length; i++) {
    maxGap = Math.max(maxGap, Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z));
  }
  assert.ok(maxGap < 0.8, `band crack: max centre gap ${maxGap.toFixed(3)} >= block width 0.8`);

  // 3. Reaches the sea: starts high on the cone, ends down at the shore waters.
  assert.ok(pts[0].y > 5, `head should start high on the cone, got y=${pts[0].y.toFixed(2)}`);
  assert.ok(pts[pts.length - 1].y < 1, `tail should reach the sea, got y=${pts[pts.length - 1].y.toFixed(2)}`);
});

// ---------------------------------------------------------------------------
// Source hygiene — the module stays pure (no clock, no RNG, no DOM writes).
// ---------------------------------------------------------------------------
test("volcano-seasons.js is a pure module", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/volcano-seasons.js", import.meta.url)), "utf8");
  assert.ok(!/Math\.random/.test(src), "no Math.random");
  assert.ok(!/Date\.now|performance\.now|new Date/.test(src), "no clocks");
  assert.ok(!/^\s*import\s/m.test(src), "no imports (leaf module)");
  // Fully DOM-free: the caller (decor builder) reads location/globalThis and
  // passes the search string into resolveSeamSeason.
  assert.ok(!/\bdocument\b|\bwindow\b|\blocation\b|globalThis/.test(src), "no DOM/global access");
});