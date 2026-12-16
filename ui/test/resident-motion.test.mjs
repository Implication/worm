// worm#330 — pedestrian motion + occupancy invariants.
//
// These pin the properties the owner actually judges the cast by: they walk
// smoothly (no cell-to-cell blink), they never rest on a cell that is solid,
// built, props-filled or under active work, and the whole thing stays
// deterministic. The old grid walker could not pass any of them.

import test from "node:test";
import assert from "node:assert/strict";
import {
  createResidents, stepResidents, RESIDENT_WALK_CELLS_PER_SEC, RESIDENT_MAX_STEP_SEC,
} from "../src/residents.js";
import { resolveArchitecture } from "../src/architecture.js";
import { createOccupancy } from "../src/resident-occupancy.js";

const FOCUS = { x: 0, y: 0 };
const CYBER = resolveArchitecture("CYBER", null);

function fakeLedger() {
  const list = [];
  return {
    list: () => list,
    appendConstruct(sx, sy) { list.push({ id: "c" + list.length, kind: "CONSTRUCT", sx, sy }); },
    slotState() { return { structure: null, constructed: false, damaged: false }; },
  };
}

/** Live-ish occupancy over a MAZE world with work cells and a worm body. */
function worldCtx(ledger, extra = {}) {
  return {
    seed: 4242, themeId: "CYBER", weather: "CLEAR", arch: CYBER, ledger,
    obstacles: "MAZE", sandbox: false,
    wormBody: [{ x: 14, y: 14 }, { x: 15, y: 14 }, { x: 15, y: 15 }],
    ...extra,
  };
}

function occFor(ctx) {
  return createOccupancy({
    seed: ctx.seed, obstacles: ctx.obstacles, arch: ctx.arch, ledger: ctx.ledger,
    sandbox: ctx.sandbox, wormBody: ctx.wormBody,
  });
}

test("continuity: the render position never jumps a whole cell", () => {
  const ledger = fakeLedger();
  const ctx = worldCtx(ledger);
  const res = createResidents({ seed: 4242, themeId: "CYBER", focus: FOCUS, ledger });
  const DT = 1 / 60;
  let t = 1000;
  let maxDelta = 0;
  let movedFrames = 0;
  for (let i = 0; i < 900; i++) {
    const before = res.residents.map((r) => [r.fx, r.fy]);
    t += DT * 1000;
    stepResidents(res, { ...ctx, nowMs: t });
    res.residents.forEach((r, k) => {
      const d = Math.hypot(r.fx - before[k][0], r.fy - before[k][1]);
      maxDelta = Math.max(maxDelta, d);
      if (d > 1e-6) movedFrames++;
    });
  }
  // The budget per frame is dt * cells/sec; allow a little slack for the
  // snap-to-goal on arrival. The pre-rewrite walker jumped a full 1.0 cell.
  const budget = DT * RESIDENT_WALK_CELLS_PER_SEC + 0.01;
  assert.ok(maxDelta <= budget,
    `max per-frame displacement ${maxDelta.toFixed(4)} must stay under ${budget.toFixed(4)} (old grid walker: 1.0)`);
  assert.ok(movedFrames > 400, `the cast actually walks (${movedFrames} moving frames)`);
});

test("continuity: distance is invariant to call rate over equal elapsed time", () => {
  const run = (callsPerSec) => {
    const ledger = fakeLedger();
    const ctx = worldCtx(ledger);
    const res = createResidents({ seed: 777, themeId: "CYBER", focus: FOCUS, ledger });
    const dtMs = 1000 / callsPerSec;
    let t = 0;
    const start = res.residents.map((r) => [r.fx, r.fy]);
    for (let i = 0; i < callsPerSec * 10; i++) {
      t += dtMs;
      stepResidents(res, { ...ctx, nowMs: t });
    }
    return res.residents.map((r, k) => Math.hypot(r.fx - start[k][0], r.fy - start[k][1]));
  };
  const slow = run(10);
  const fast = run(100);
  slow.forEach((d, i) => {
    // Same 10 seconds of wall clock must land the cast in the same place,
    // whatever the frame rate. (They wander, so compare displacement magnitude.)
    assert.ok(Math.abs(d - fast[i]) < 1.5,
      `60fps vs 10fps displacement differs too much: ${d.toFixed(2)} vs ${fast[i].toFixed(2)}`);
  });
});

test("occupancy: no resident ever RESTS on blocked ground", () => {
  const ledger = fakeLedger();
  const ctx = worldCtx(ledger);
  const occ = occFor(ctx);
  const res = createResidents({ seed: 4242, themeId: "CYBER", focus: FOCUS, ledger });
  let t = 0;
  const offenders = [];
  for (let i = 0; i < 1500; i++) {
    t += 50;
    stepResidents(res, { ...ctx, nowMs: t });
    for (const r of res.residents) {
      const resting = !r.moving && !r.evacuating;
      if (resting && (occ.blocked(r.pos.x, r.pos.y) || occ.blocked(r.fx, r.fy))) {
        offenders.push(`${r.name} @ ${r.pos.x},${r.pos.y} step ${i}`);
      }
    }
  }
  assert.deepEqual(offenders, [], "no resident rests on solid/prop/structure/work cells");
});

test("occupancy: a resident caught inside new construction walks out", () => {
  const ledger = fakeLedger();
  const ctx = worldCtx(ledger);
  const res = createResidents({ seed: 4242, themeId: "CYBER", focus: FOCUS, ledger });
  const keeper = res.residents.find((r) => r.archetype === "KEEPER");
  const slot = CYBER.slot;
  // Drop live work right on top of them.
  const sx = Math.floor(keeper.pos.x / slot);
  const sy = Math.floor(keeper.pos.y / slot);
  ledger.appendConstruct(sx, sy);
  const occ = occFor(ctx);
  assert.ok(occ.blocked(keeper.pos.x, keeper.pos.y), "the keeper starts inside the work area");
  let escapedAt = -1;
  let t = 0;
  for (let i = 0; i < 200 && escapedAt < 0; i++) {
    t += 50;
    stepResidents(res, { ...ctx, nowMs: t });
    if (!occ.blocked(keeper.pos.x, keeper.pos.y)) escapedAt = i;
  }
  assert.ok(escapedAt >= 0, "the keeper reaches free ground");
  // One cell per walk-step (~0.83 s at the base pace); escaping the interior of
  // a 4x4 site is a handful of cells, so bound it in seconds, not frames.
  assert.ok(escapedAt * 0.05 <= 8, `escape is time-bounded (took ${(escapedAt * 0.05).toFixed(1)}s)`);
  // Let the render position settle onto free ground, then nothing may be flagged.
  for (let i = 0; i < 40; i++) { t += 50; stepResidents(res, { ...ctx, nowMs: t }); }
  assert.ok(!occ.blocked(keeper.pos.x, keeper.pos.y), "keeper rests on free ground");
  assert.ok(!occ.blocked(keeper.fx, keeper.fy), "keeper's render position is on free ground");
  assert.ok(!keeper.evacuating, "evacuation flag clears once clear of the site");
});

test("occupancy: the cast does not wander into live work cells", () => {
  const ledger = fakeLedger();
  const ctx = worldCtx(ledger);
  const res = createResidents({ seed: 990254, themeId: "CYBER", focus: FOCUS, ledger });
  ledger.appendConstruct(3, 3);
  const occ = occFor(ctx);
  const workCells = new Set();
  const S = CYBER.slot;
  for (let x = 3 * S; x < 3 * S + S; x++) {
    for (let y = 3 * S; y < 3 * S + S; y++) workCells.add(x + "," + y);
  }
  let t = 0;
  const entered = [];
  for (let i = 0; i < 1200; i++) {
    t += 50;
    stepResidents(res, { ...ctx, nowMs: t });
    for (const r of res.residents) {
      const key = r.pos.x + "," + r.pos.y;
      if (workCells.has(key) && !r.evacuating) entered.push(`${r.name} @ ${key} step ${i}`);
    }
  }
  assert.deepEqual(entered, [], "nobody stands on the work square without evacuating");
});

test("determinism: occupancy does not perturb the seeded stream", () => {
  const trace = () => {
    const ledger = fakeLedger();
    ledger.appendConstruct(2, 2);
    const ctx = worldCtx(ledger);
    const res = createResidents({ seed: 31415, themeId: "CYBER", focus: FOCUS, ledger });
    const out = [];
    let t = 0;
    for (let i = 0; i < 400; i++) {
      t += 40;
      const ms = stepResidents(res, { ...ctx, nowMs: t });
      out.push(res.residents.map((r) => `${r.pos.x},${r.pos.y}|${r.fx.toFixed(3)},${r.fy.toFixed(3)}|${r.state}|${r.mood}`).join(";") + "#" + ms.map((m) => m.milestone).join(","));
    }
    return out.join("\n");
  };
  assert.equal(trace(), trace(), "two identical runs produce byte-identical timelines");
});

test("cadence: the clamp bounds a long pause without teleporting the cast", () => {
  const ledger = fakeLedger();
  const ctx = worldCtx(ledger);
  const res = createResidents({ seed: 555, themeId: "CYBER", focus: FOCUS, ledger });
  stepResidents(res, { ...ctx, nowMs: 0 });
  const before = res.residents.map((r) => [r.fx, r.fy]);
  // A 30-second gap (hidden tab) must not fling anyone across the map.
  stepResidents(res, { ...ctx, nowMs: 30000 });
  res.residents.forEach((r, k) => {
    const d = Math.hypot(r.fx - before[k][0], r.fy - before[k][1]);
    assert.ok(d <= RESIDENT_MAX_STEP_SEC * RESIDENT_WALK_CELLS_PER_SEC + 0.01,
      `${r.name} moved ${d.toFixed(3)} cells after a 30s pause — clamp failed`);
  });
});
