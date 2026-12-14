// worm#188 (J4) — pure state-machine contract tests for the GARDEN lantern
// walk. Mirrors ui/test/works-sequence.test.mjs discipline: no THREE, no DOM,
// synthetic injected geometry, injected clocks. The real-art geometry linters
// (route support, no-pierce, hook adjacency) live in garden-works-rig.test.mjs.
//
// Run: node --test ui/test/garden-sequence.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..", "src", "garden-sequence.js");

const {
  GARDEN_STAGE_NAMES,
  GARDEN_STAGE_INDEX,
  GARDEN_PHASES,
  GARDEN_BAYS,
  GARDEN_STAGE_BAYS,
  GARDEN_PIECES_PER_CYCLE,
  GARDEN_RENEWAL_MODULES,
  GARDEN_BUILD_PLAN,
  flattenGardenPlan,
  BOUGH_BEAT,
  DED_BEAT,
  createGardenSequence,
} = await import(SRC);

// ---------------------------------------------------------------------------
// Contract parity (mirrors of src/landmark.rs garden_profile v2)
// ---------------------------------------------------------------------------

test("stage vocabulary parity with garden_profile", () => {
  assert.deepEqual(GARDEN_STAGE_NAMES, ["BOUGH", "CRADLE", "STAIR", "CROSSING", "ROOF", "DEDICATION"]);
  assert.equal(GARDEN_STAGE_NAMES.length, 6);
  for (let i = 0; i < GARDEN_STAGE_NAMES.length; i++) {
    assert.equal(GARDEN_STAGE_INDEX[GARDEN_STAGE_NAMES[i]], i);
  }
  assert.deepEqual(GARDEN_PHASES, ["WORKING", "REPAIRING", "HOLDING"]);
  // One home bay per stage (parity: garden_profile().stage_bays).
  assert.deepEqual(GARDEN_BAYS, [
    "SIDE_BOUGH", "CRADLE_FORK", "LASHED_STAIR", "PLANK_CROSSING", "COPPER_ROOF", "LANTERN_SHRINE",
  ]);
  assert.deepEqual(GARDEN_STAGE_BAYS, GARDEN_BAYS);
  // 8 durable pieces per cycle (2+1+1+1+2+1: parity stage target_work / piece_work).
  assert.equal(GARDEN_PIECES_PER_CYCLE, 8);
  assert.deepEqual(GARDEN_RENEWAL_MODULES, ["SIDE_WALK", "FESTIVAL_LANTERN_ROUTE"]);
});

test("build plan: stage order, box coverage and predecessor sanity", () => {
  const flat = flattenGardenPlan();
  // Every structural box of the J2 contract appears exactly once, in stage
  // order; the light-driven boxes (chochin bodies + shoji panel) are excluded.
  assert.ok(flat.length >= 85, `plan too small: ${flat.length}`);
  const seen = new Set();
  let lastStage = -1;
  for (const e of flat) {
    assert.ok(GARDEN_STAGE_NAMES[e.stage], `bad stage ${e.stage}`);
    assert.ok(e.stage >= lastStage, "plan not in stage order");
    lastStage = e.stage;
    const key = `${e.inst}#${e.box}`;
    assert.ok(!seen.has(key), `duplicate plan box ${key}`);
    seen.add(key);
    assert.ok(Number.isInteger(e.box) && e.box >= 0, `bad box index ${e.box}`);
  }
  // Stage box counts (BOUGH is growth art only; DEDICATION carries the rope).
  const counts = [0, 0, 0, 0, 0, 0];
  for (const e of flat) counts[e.stage]++;
  assert.equal(counts[0], 0);
  assert.ok(counts[1] >= 3, "CRADLE needs the fork landing");
  assert.ok(counts[2] >= 30, "STAIR carries threshold + cradle + two flights + mid pools");
  assert.ok(counts[3] >= 10, "CROSSING carries the plank span + bough-end hook");
  assert.ok(counts[4] >= 20, "ROOF carries veranda + veranda hooks + sanctuary");
  assert.ok(counts[5] >= 4, "DEDICATION carries the shimenawa");
  // The lantern-pools split is explicit and disjoint.
  const poolBoxes = flat.filter((e) => e.inst === "lantern-pools").map((e) => e.box);
  assert.equal(new Set(poolBoxes).size, poolBoxes.length);
  assert.equal(poolBoxes.length, 14);
  // No light-driven box leaks into the structural plan.
  assert.ok(!flat.some((e) => e.inst === "lantern-light"));
  assert.ok(!flat.some((e) => e.inst === "sanctuary" && e.box === 7));
});

test("beats are ordered within [0,1]", () => {
  assert.ok(BOUGH_BEAT.section1End > 0 && BOUGH_BEAT.section1End < BOUGH_BEAT.section2End);
  assert.ok(BOUGH_BEAT.section2End < 1);
  assert.ok(DED_BEAT.markEnd > 0 && DED_BEAT.markEnd < DED_BEAT.walkEnd && DED_BEAT.walkEnd < 1);
});

// ---------------------------------------------------------------------------
// Synthetic geometry: a straight route with three hooks.
// ---------------------------------------------------------------------------

function straightRoute() {
  const route = [];
  for (let i = 0; i <= 10; i++) {
    route.push({ x: i, y: 0, z: 0, hook: i === 2 ? 0 : i === 5 ? 1 : i === 9 ? 2 : null });
  }
  return route;
}

function makeSeq(overrides = {}) {
  return createGardenSequence({
    seed: 1337,
    geometry: { route: straightRoute() },
    reducedMotion: () => false,
    ...overrides,
  });
}

function pose(stageIdx, work, opts = {}) {
  const target = opts.target ?? 720;
  return {
    site_id: opts.siteId ?? "garden:1337",
    phase: opts.phase ?? "WORKING",
    cycle: opts.cycle ?? 1,
    revision: opts.revision ?? 1,
    pieces: opts.pieces ?? 0,
    crew_beat: opts.crewBeat ?? 15000,
    renewed_module: opts.renewedModule ?? "",
    dedication_marked: Boolean(opts.dedicationMarked),
    stage: {
      index: stageIdx,
      name: GARDEN_STAGE_NAMES[stageIdx],
      work,
      target,
    },
  };
}

// ---------------------------------------------------------------------------
// Validation + lifecycle
// ---------------------------------------------------------------------------

test("incomplete geometry contract throws", () => {
  assert.throws(() => createGardenSequence({ seed: 1, geometry: {} }), /geometry contract/);
  assert.throws(
    () => createGardenSequence({ seed: 1, geometry: { route: [{ x: 0, y: 0, z: 0 }] } }),
    /geometry contract/
  );
});

test("null / malformed poses are ignored or rejected, never guessed", () => {
  const seq = makeSeq();
  assert.deepEqual(seq.observe(null, 0), { ignored: true });
  assert.deepEqual(seq.observe({ site_id: "" }, 0), { ignored: true });
  assert.equal(seq.observe(pose(0, 100, { phase: "BOGUS" }), 0).rejected, "phase");
  assert.equal(seq.observe({ ...pose(0, 100), stage: { index: 1, name: "BOUGH", work: 0, target: 720 } }, 0).rejected, "stage");
  assert.equal(seq.observe({ ...pose(0, 100), stage: { index: 9, name: "DEDICATION", work: 0, target: 720 } }, 0).rejected, "stage");
  // Dormant until a valid pose lands.
  assert.equal(seq.sample(0).active, false);
});

test("first pose snaps: late entry shows the confirmed state immediately", () => {
  const seq = makeSeq();
  // Late entry mid-DEDICATION: every earlier stage is structurally complete
  // and the keeper is where the confirmed work says, with no arrival ease.
  const dedF = 0.5;
  seq.observe(pose(5, dedF * 720), 0);
  const s = seq.sample(0);
  assert.equal(s.active, true);
  for (let i = 0; i < 5; i++) assert.equal(s.builtFrac[i], 1, `stage ${i} should be complete`);
  const expectRouteF = (dedF - DED_BEAT.markEnd) / (DED_BEAT.walkEnd - DED_BEAT.markEnd);
  assert.ok(Math.abs(s.keeper.routeF - expectRouteF) < 1e-9, `routeF ${s.keeper.routeF} != ${expectRouteF}`);
  // Keeper position sits on the polyline at that fraction.
  assert.ok(Math.abs(s.keeper.x - expectRouteF * 10) < 1e-6);
  // No box is mid-ease: the snap lands on targets.
  for (const f of s.revealBoxes) assert.ok(f === 0 || f === 1, "snap must not leave boxes mid-ease");
});

test("duplicate references and backwards revisions are refused", () => {
  const seq = makeSeq();
  const p1 = pose(0, 100, { revision: 1, pieces: 1 });
  seq.observe(p1, 0);
  assert.deepEqual(seq.observe(p1, 10), { duplicate: true });
  // Same revision, fewer pieces: stale.
  assert.deepEqual(seq.observe(pose(0, 50, { revision: 1, pieces: 0 }), 20), { stale: true });
  // Higher revision wins even with fewer pieces.
  seq.observe(pose(0, 100, { revision: 2, pieces: 1 }), 30);
  assert.equal(seq.sample(30).pieces, 1);
});

test("site change resets the machine", () => {
  const seq = makeSeq();
  seq.observe(pose(4, 720), 0);
  assert.equal(seq.sample(0).builtFrac[4], 1);
  seq.observe(pose(0, 0, { siteId: "garden:99" }), 10);
  const s = seq.sample(10);
  assert.equal(s.siteId, "garden:99");
  for (let i = 0; i < 6; i++) assert.equal(s.builtFrac[i], 0, "new site starts unbuilt");
  assert.equal(s.keeper.mode, "off");
});

// ---------------------------------------------------------------------------
// Progress: monotonic structural reveal, stage order, cycle renewals
// ---------------------------------------------------------------------------

test("structural reveal is monotonic and ordered within a stage", () => {
  const seq = makeSeq();
  let prev = null;
  const fracs = [0.2, 0.55, 0.8, 1.0, 0.3, 0.7, 1.0, 0.4, 1.0, 0.6, 1.0];
  const stages = [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2];
  for (let i = 0; i < fracs.length; i++) {
    seq.observe(pose(stages[i], fracs[i] * 720, { revision: i + 1, pieces: i }), i * 100);
    seq.sample(i * 100 + 50);
    const s = seq.sample(i * 100 + 50);
    if (prev) {
      for (let k = 0; k < 6; k++) {
        assert.ok(s.builtFrac[k] >= prev.builtFrac[k] - 1e-12, `builtFrac[${k}] went backwards`);
      }
      for (let k = 0; k < s.revealBoxes.length; k++) {
        assert.ok(s.revealBoxes[k] >= prev.revealBoxes[k] - 1e-12, `box ${k} reveal went backwards`);
      }
    }
    prev = { builtFrac: [...s.builtFrac], revealBoxes: [...s.revealBoxes] };
  }
  // Within a stage, earlier plan boxes lead later ones.
  const fin = seq.sample(fracs.length * 100 + 60);
  assert.equal(fin.builtFrac[2], 1);
});

test("cycle renewal keeps the envelope; the procession replays", () => {
  const seq = makeSeq();
  // Complete cycle 1 through the dedication.
  const plan = [
    [0, 0.5], [0, 1], [1, 1], [2, 1], [3, 1], [4, 1], [5, DED_BEAT.walkEnd + 0.05], [5, 1],
  ];
  plan.forEach(([st, f], i) => seq.observe(pose(st, f * 720, { revision: i + 1, pieces: i }), i * 100));
  // Let the eased light catch up with the confirmed state.
  let s = null;
  for (let t = 800; t <= 14000; t += 600) s = seq.sample(t);
  assert.ok(s.shrineF > 0.99, `shrineF ${s.shrineF}`);
  assert.ok(s.hooksLit.every((h) => h > 0.99), "all hooks lit by walk end");
  assert.equal(s.keeper.mode, "reveal", "WORKING at full dedication keeps the keeper at the shrine");

  // Cycle 2 BOUGH: structure stays grown, keeper stands down.
  seq.observe(pose(0, 0.3 * 720, { cycle: 2, revision: 99, pieces: 8 }), 15000);
  s = seq.sample(15050);
  for (let i = 0; i < 6; i++) assert.equal(s.builtFrac[i], 1, "envelope is sticky across cycles");
  assert.equal(s.keeper.mode, "off");
  assert.equal(s.cycle, 2);

  // Cycle 2 DEDICATION: the keeper walks the completed route again. The pose
  // sits mid-walk-window (markEnd..walkEnd) so the confirmed dedication
  // fraction lands in "walk", not below the mark.
  seq.observe(pose(5, ((DED_BEAT.markEnd + DED_BEAT.walkEnd) / 2) * 720, { cycle: 2, revision: 100, pieces: 13 }), 16000);
  for (let t = 16100; t <= 20000; t += 400) s = seq.sample(t);
  assert.equal(s.keeper.mode, "walk", "festival procession replays on the renewed cycle");
  assert.ok(s.hooksLit.every((h) => h > 0.99), "lit hooks stay lit (sticky)");
  assert.ok(s.shrineF > 0.99, "the dedication mark persists");
});

test("routeF never walks backwards within a cycle", () => {
  const seq = makeSeq();
  seq.observe(pose(5, 0.6 * 720), 0);
  const f1 = seq.sample(0).keeper.routeF;
  // A front that strips confirmed work mid-procession must not rewind the keeper.
  seq.observe(pose(5, 0.2 * 720, { revision: 2 }), 100);
  const f2 = seq.sample(100).keeper.routeF;
  assert.ok(f2 >= f1 - 1e-12, `routeF rewound ${f1} -> ${f2}`);
});

test("HOLDING stands the keeper down but keeps the shrine revealed", () => {
  const seq = makeSeq();
  seq.observe(pose(5, 720), 0);
  seq.observe(pose(5, 720, { phase: "HOLDING", revision: 2 }), 100);
  const s = seq.sample(100);
  assert.equal(s.keeper.mode, "off");
  assert.equal(s.shrineF, 1);
  assert.equal(s.phase, "HOLDING");
});

test("REPAIRING shelters the crew and stands the keeper down", () => {
  const seq = makeSeq();
  seq.observe(pose(2, 0.5 * 720), 0);
  assert.equal(seq.sample(0).crew.mode, "work");
  seq.observe(pose(2, 0.5 * 720, { phase: "REPAIRING", revision: 2 }), 100);
  const s = seq.sample(100);
  assert.equal(s.crew.mode, "shelter");
  assert.equal(s.keeper.mode, "off");
});

test("crew works only during the plank-laying stages", () => {
  const seq = makeSeq();
  seq.observe(pose(0, 0.5 * 720), 0);
  assert.equal(seq.sample(0).crew.mode, "off");
  seq.observe(pose(2, 0.5 * 720, { revision: 2 }), 100);
  assert.equal(seq.sample(100).crew.mode, "work");
  seq.observe(pose(2, 720, { revision: 3 }), 200);
  assert.equal(seq.sample(200).crew.mode, "rest", "stage complete: rest, not a construction loop");
  seq.observe(pose(4, 0.5 * 720, { revision: 4 }), 300);
  assert.equal(seq.sample(300).crew.mode, "off", "roof work is not plank passing");
});

// ---------------------------------------------------------------------------
// Bough growth + reduced motion + determinism
// ---------------------------------------------------------------------------

test("bough grows in tapered sections and stays grown", () => {
  const seq = makeSeq();
  const f1 = 0.05 + (BOUGH_BEAT.section1End - 0.05) * 0.5; // mid section-1
  seq.observe(pose(0, f1 * 720), 0);
  let s = seq.sample(0);
  assert.ok(s.bough.s1 > 0 && s.bough.s1 < 1, "section 1 mid-growth");
  assert.equal(s.bough.s2, 0);
  assert.equal(s.bough.spray, 0);
  // Stage complete: all three bough targets are 1. They ease in over the
  // growth time-constant (and dt is clamped per frame), so sample forward —
  // a single frame at the observe instant would show dt=0 and no growth.
  seq.observe(pose(0, 720, { revision: 2 }), 100);
  for (let t = 300; t <= 2100; t += 200) s = seq.sample(t);
  assert.ok(s.bough.s1 > 0.9, "section 1 completes with piece 1");
  assert.ok(s.bough.s2 > 0 && s.bough.s2 <= 1, "section 2 eases in");
  // Stage complete -> everything grown; later stages keep it grown.
  seq.observe(pose(1, 720, { revision: 3 }), 2200);
  for (let t = 2300; t <= 12000; t += 600) s = seq.sample(t);
  assert.ok(s.bough.spray > 0.99, "tip spray opens at stage completion");
  seq.observe(pose(5, 720, { revision: 4 }), 12100);
  for (let t = 12200; t <= 20000; t += 600) s = seq.sample(t);
  assert.ok(s.bough.s1 > 0.99 && s.bough.s2 > 0.99 && s.bough.spray > 0.99, "growth is sticky");
});

test("reduced motion: settled poses, gentle light change, frozen oscillators", () => {
  const seq = makeSeq({ reducedMotion: () => true });
  seq.observe(pose(5, 0.3 * 720), 0);
  const s = seq.sample(0);
  assert.equal(s.keeper.mode, "off", "no walking figure before the walk confirms");
  assert.equal(s.beatPhase, 0.25);
  assert.equal(s.swayPhase, 0.25);
  // Synthetic route hooks sit at arc 0.2 / 0.5 / 0.9; routeF 0.267 lit hook 0.
  assert.ok(s.hooksLit[0] > 0.99);
  assert.equal(s.hooksLit[1], 0);
  // As the dedication confirms further, the remaining lights ease on —
  // gently, without a figure.
  seq.observe(pose(5, (DED_BEAT.walkEnd + 0.05) * 720, { revision: 2 }), 100);
  // sample() returns one shared, mutated object: snapshot the numeric light
  // level before the loop, or s and s2 alias and the comparison is X > X.
  const hooks1Before = s.hooksLit[1];
  let s2 = s;
  for (let t = 200; t <= 2000; t += 300) s2 = seq.sample(t);
  assert.equal(s2.keeper.mode, "settled", "the keeper appears settled at the shrine");
  assert.ok(s2.hooksLit[1] > hooks1Before, "remaining hook light eases on");
  assert.ok(s2.hooksLit[2] > 0, "the last light reaches the final hook");
});

test("same seed + same poses => identical samples (no RNG leak)", () => {
  const a = makeSeq();
  const b = makeSeq();
  const poses = [pose(0, 0.4 * 720), pose(1, 0.7 * 720, { revision: 2 }), pose(2, 0.3 * 720, { revision: 3 })];
  let sa = null;
  let sb = null;
  for (let i = 0; i < poses.length; i++) {
    a.observe(poses[i], i * 100);
    b.observe(poses[i], i * 100);
    sa = a.sample(i * 100 + 37);
    sb = b.sample(i * 100 + 37);
  }
  assert.equal(JSON.stringify(sa), JSON.stringify(sb));
});

test("different seeds still agree on confirmed state (seed only offsets ambient)", () => {
  const a = makeSeq({ seed: 1 });
  const b = makeSeq({ seed: 2 });
  a.observe(pose(2, 0.5 * 720), 0);
  b.observe(pose(2, 0.5 * 720), 0);
  const sa = a.sample(10);
  const sb = b.sample(10);
  assert.deepEqual(sa.builtFrac, sb.builtFrac);
  assert.deepEqual([...sa.revealBoxes], [...sb.revealBoxes]);
  assert.equal(sa.keeper.mode, sb.keeper.mode);
});

// ---------------------------------------------------------------------------
// Source hygiene
// ---------------------------------------------------------------------------

test("module source stays pure (no THREE, DOM, RNG or system clock)", () => {
  const src = readFileSync(SRC, "utf8");
  assert.ok(!/Math\.random/.test(src), "no system RNG");
  assert.ok(!/Date\.now|performance\.now/.test(src), "no system clock");
  assert.ok(!/\bdocument\b|\bwindow\b/.test(src), "no DOM");
  assert.ok(!/from ["']three["']|require\(["']three/.test(src), "no THREE import");
  assert.ok(!/import\s+.*decor/.test(src), "pure module: no art imports");
});