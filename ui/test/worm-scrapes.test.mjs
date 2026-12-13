// Worm-to-structure contact lane (worm#204): the main worm's occasional,
// bounded physical interaction with the buildings it moves through.
// Acceptance criteria under test:
//   (1) chips are bounded, amount-1 ledger DAMAGE on the grazed slot only;
//   (2) the per-slot cooldown gates re-chips (and a damaged slot waits for
//       REPAIR before it can be chipped again);
//   (3) the lane is deterministic — same seed + same step sequence =>
//       identical mutation log;
//   (4) a chip never changes terrain solidity: sensors/collision/food reads
//       and sim replays are byte-identical with or without chips;
//   (5) chips are repairable through the existing ledger REPAIR marker;
//   (6) authored downtown cores stay immune;
//   (7) the fail-soft / gate contracts (empty slot, unmoved tick, no ledger).
import test from "node:test";
import assert from "node:assert/strict";
import {
  createWormScrapeDriver, isLargeStructure,
  SCRAPE_CHANCE, SCRAPE_COOLDOWN, SCRAPE_AMOUNT, SCRAPE_LARGE_AMOUNT, SCRAPE_TRACK_CAP,
} from "../src/worm-scrapes.js";
import { createResidents, stepResidents, WORM_ALARM_RADIUS } from "../src/residents.js";
import { createChronicle, makeEvent, loreFor } from "../src/chronicle.js";
import { buildFeedEntries } from "../src/world-feed.js";
import { createWorldDirector } from "../src/world-director.js";
import {
  createWorldLedger, makeMutation, resolveSlotState, DAMAGE_MAX,
} from "../src/world-ledger.js";
import { resolveArchitecture, slotPlan, placedAt } from "../src/architecture.js";
import { cellSolid, cellBlocked } from "../src/sandbox.js";
import * as sim from "../src/sim.js";

const CYBER = resolveArchitecture("CYBER", null);
const SEED = 204204;

// Recording ledger: a real session-only store plus the full append history
// (the store evicts past capacity; tests assert on everything ever written).
function recordingLedger(capacity = 512) {
  const inner = createWorldLedger({ storage: null, capacity });
  const appends = [];
  return {
    appends,
    inner,
    append(kind, sx, sy, data, opts) {
      const m = inner.append(kind, sx, sy, data, opts);
      if (m) appends.push(m);
      return m;
    },
    list: () => inner.list(),
    slotState: (s, a, x, y) => inner.slotState(s, a, x, y),
  };
}

// First procedural structure slot in a scan window (slotPlan already drops
// spawn-safe-zone and downtown-overlap footprints, so every hit is a legal
// chip target). Returns { sx, sy, plan } or null.
function findStructureSlot(seed, arch, half = 6) {
  for (let sy = -half; sy <= half; sy++) {
    for (let sx = -half; sx <= half; sx++) {
      const plan = slotPlan(seed, sx, sy, arch);
      if (plan) return { sx, sy, plan };
    }
  }
  return null;
}

// All procedural structure slots in a scan window (tracker-bound test).
function allStructureSlots(seed, arch, half = 9) {
  const out = [];
  for (let sy = -half; sy <= half; sy++) {
    for (let sx = -half; sx <= half; sx++) {
      const plan = slotPlan(seed, sx, sy, arch);
      if (plan) out.push({ sx, sy, plan });
    }
  }
  return out;
}

// A head cell guaranteed to sit inside the structure's footprint.
const insideCell = (plan) => ({
  x: plan.ax + Math.floor(plan.fw / 2),
  y: plan.ay + Math.floor(plan.fh / 2),
});

// Step the driver with the head parked inside `plan` for `ticks` ticks.
function driveInside(driver, seed, arch, plan, ticks, over = {}) {
  const cell = insideCell(plan);
  const results = [];
  for (let i = 0; i < ticks; i++) {
    results.push(driver.step({ seed, arch, head: cell, moved: true, ...over }));
  }
  return results;
}

const damagesOf = (led) => led.appends.filter((m) => m.kind === "DAMAGE");

// A stair-step heading pattern (3 right, 1 up) that never coils the length-4
// worm into itself — safe input for the replay-parity test.
const STAIR_DIRS = [0, 0, 0, 1];
function stairDirs(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(STAIR_DIRS[i % 4]);
  return out;
}

test("a grazed structure takes bounded amount-1 DAMAGE chips only", () => {
  const led = recordingLedger();
  const driver = createWormScrapeDriver({ ledger: led });
  const target = findStructureSlot(SEED, CYBER);
  assert.ok(target, "scan window must contain a structure");
  const pristine = slotPlan(SEED, target.sx, target.sy, CYBER);

  // Drive until the first chip lands (0.15/tick draw — 300 ticks is ~never
  // missed; the draw is seeded, so this is deterministic, not flaky).
  driveInside(driver, SEED, CYBER, target.plan, 300);
  const dmg = damagesOf(led);
  assert.ok(dmg.length >= 1, "the lane must chip a structure the head moves through");
  for (const m of dmg) {
    assert.equal(m.kind, "DAMAGE");
    assert.equal(m.sx, target.sx);
    assert.equal(m.sy, target.sy);
    assert.equal(m.data.amount, SCRAPE_AMOUNT);
    assert.ok(m.data.amount >= 1 && m.data.amount <= DAMAGE_MAX, "amount stays inside the ledger bound");
  }
  // The chip is visible damage, but the structure NEVER falls below the
  // ledger floors (1 tier / 60% height) — chip damage cannot erase a building.
  const st = led.slotState(SEED, CYBER, target.sx, target.sy);
  assert.ok(st.structure, "the structure still stands after a chip");
  assert.equal(st.damaged, true, "the slot reads damaged (renderer dims it)");
  assert.ok(st.structure.tiers >= 1);
  assert.ok(st.structure.height >= Math.max(1, Math.round(pristine.height * 0.6)));
});

test("per-slot cooldown gates re-chips; a damaged slot waits for REPAIR", () => {
  const led = recordingLedger();
  const driver = createWormScrapeDriver({ ledger: led });
  const target = findStructureSlot(SEED, CYBER);
  assert.ok(target);
  const cell = insideCell(target.plan);

  // Step until the first chip lands — the cooldown window is measured from
  // the chip's tick, so the test must own the exact tick budget.
  let chipTick = -1;
  for (let i = 0; i < 400 && chipTick < 0; i++) {
    const r = driver.step({ seed: SEED, arch: CYBER, head: cell, moved: true });
    if (r.appended) chipTick = led.appends[led.appends.length - 1].t;
  }
  assert.ok(chipTick >= 0, "first chip lands");
  assert.equal(damagesOf(led).length, 1, "one chip only while the slot stays damaged");

  // Heal through the existing ledger marker — the Director REPAIR lane's
  // exact mechanism — then re-enter the SAME slot inside the cooldown window.
  led.inner.append(makeMutation("REPAIR", target.sx, target.sy, {}, { seed: SEED }));
  const repaired = led.slotState(SEED, CYBER, target.sx, target.sy);
  assert.equal(repaired.damaged, false, "REPAIR clears the damaged flag");
  assert.equal(repaired.structure.tiers, slotPlan(SEED, target.sx, target.sy, CYBER).tiers);

  // The driver's clock sits exactly at chipTick after the chip step: run the
  // remaining window ticks (SCRAPE_COOLDOWN - 1) so every one is still within
  // SCRAPE_COOLDOWN of the chip. No second chip may land — while the `holds`
  // counter proves the draw actually fired and was held (the bound working,
  // not a vacuous silence).
  let holds = 0;
  for (let i = 0; i < SCRAPE_COOLDOWN - 1; i++) {
    holds += driver.step({ seed: SEED, arch: CYBER, head: cell, moved: true }).holds;
  }
  assert.equal(damagesOf(led).length, 1, "no re-chip inside the cooldown window");
  assert.ok(holds >= 1, "the cooldown hold must be observable (non-vacuous)");

  // Past the cooldown the lane resumes on the repaired slot.
  driveInside(driver, SEED, CYBER, target.plan, 800);
  assert.ok(damagesOf(led).length >= 2, "the lane chips again once the cooldown expires");
});

test("determinism: same seed + same head path => identical mutation log", () => {
  const target = findStructureSlot(SEED, CYBER);
  const other = allStructureSlots(SEED, CYBER).find((s) => s.sx !== target.sx || s.sy !== target.sy);
  assert.ok(target && other, "need two structure slots for the path");

  const runOnce = () => {
    const led = recordingLedger();
    const driver = createWormScrapeDriver({ ledger: led });
    driveInside(driver, SEED, CYBER, target.plan, 400);
    driveInside(driver, SEED, CYBER, other.plan, 400);
    // Ids/seqs are store-assigned identities, not geometry — compare the
    // deterministic fields only (kind, slot, time, payload).
    return led.appends.map((m) => ({ kind: m.kind, sx: m.sx, sy: m.sy, t: m.t, data: m.data }));
  };
  const a = runOnce();
  const b = runOnce();
  assert.ok(a.length >= 2, "both runs must actually chip");
  assert.deepEqual(a, b, "same seed + same step sequence => byte-identical log");
});

test("a chip never changes terrain solidity: sensors, collision and replay parity", () => {
  const led = recordingLedger();
  const clean = recordingLedger();
  const driver = createWormScrapeDriver({ ledger: led });
  const target = findStructureSlot(SEED, CYBER);
  assert.ok(target);
  driveInside(driver, SEED, CYBER, target.plan, 300);
  assert.ok(damagesOf(led).length >= 1, "chip landed before the parity check");

  // Every cell of the chipped slot reads IDENTICAL solid/blocked state with
  // and without the chip: DAMAGE reshapes tiers/height (renderer) but never
  // solidity — the sensor S/L/R channel, food placement and collision keep
  // reading the same world.
  const S = CYBER.slot;
  for (let dy = 0; dy < S; dy++) {
    for (let dx = 0; dx < S; dx++) {
      const x = target.sx * S + dx, y = target.sy * S + dy;
      assert.equal(
        cellSolid(SEED, x, y, null, "CLEAR", CYBER, led.inner),
        cellSolid(SEED, x, y, null, "CLEAR", CYBER, clean.inner),
        `cellSolid parity at ${x},${y}`,
      );
      assert.equal(
        cellBlocked(SEED, x, y, null, "CLEAR", CYBER, led.inner),
        cellBlocked(SEED, x, y, null, "CLEAR", CYBER, clean.inner),
        `cellBlocked parity at ${x},${y}`,
      );
    }
  }

  // Replay parity: the deterministic sim (food placement + movement + sensor
  // reads) reproduces the exact same world state from a chipped ledger and a
  // clean one — worm#68 replay determinism is untouched by the contact lane.
  const cfg = (ledger) => ({
    seed: SEED, sandbox: true, walls: "WRAP", obstacles: "CLEAR", food: "FEAST",
    fruits: ["apple"], aiMode: false, endless: false, chron: null, arch: CYBER, ledger,
  });
  const dirs = stairDirs(60);
  const rChipped = sim.replayTo(cfg(led.inner), dirs, 60);
  const rClean = sim.replayTo(cfg(clean.inner), dirs, 60);
  assert.deepEqual(rChipped.worm, rClean.worm, "replayed worm tracks match");
  assert.deepEqual(rChipped.foods, rClean.foods, "replayed food field matches");
  assert.equal(rChipped.score, rClean.score, "replayed score matches");
  assert.equal(rChipped.tick, rClean.tick, "replayed tick matches");
});

test("repairability: the ledger REPAIR marker restores the pristine profile", () => {
  const led = recordingLedger();
  const driver = createWormScrapeDriver({ ledger: led });
  const target = findStructureSlot(SEED, CYBER);
  assert.ok(target);
  const pristine = slotPlan(SEED, target.sx, target.sy, CYBER);

  driveInside(driver, SEED, CYBER, target.plan, 300);
  assert.ok(damagesOf(led).length >= 1, "chip landed before the repair check");
  const damagedState = led.slotState(SEED, CYBER, target.sx, target.sy);
  assert.ok(damagedState.structure.tiers < pristine.tiers
    || damagedState.structure.height < pristine.height, "the chip actually reduced the profile");

  // The World Director REPAIR lane folds the slot back through the same
  // marker — after it, the building is pristine again.
  led.inner.append(makeMutation("REPAIR", target.sx, target.sy, {}, { seed: SEED }));
  const healed = led.slotState(SEED, CYBER, target.sx, target.sy);
  assert.equal(healed.damaged, false);
  assert.equal(healed.structure.tiers, pristine.tiers);
  assert.equal(healed.structure.height, pristine.height);
});

test("authored downtown cores stay immune (the lane never even writes)", () => {
  // Find a cell inside an authored placement footprint.
  let placedCell = null;
  for (let y = -25; y <= 25 && !placedCell; y++) {
    for (let x = -25; x <= 25; x++) {
      if (placedAt(CYBER, x, y)) { placedCell = { x, y }; break; }
    }
    if (placedCell) break;
  }
  assert.ok(placedCell, "CYBER ships authored placements");
  const led = recordingLedger();
  const driver = createWormScrapeDriver({ ledger: led });
  // Even a long dwell inside the core writes nothing.
  for (let i = 0; i < 400; i++) {
    driver.step({ seed: SEED, arch: CYBER, head: placedCell, moved: true });
  }
  assert.equal(led.appends.length, 0, "authored cores take no worm chips");
});

test("gates: empty slots, unmoved ticks and a missing ledger all no-op", () => {
  // Empty slot: nothing to interact with.
  let empty = null;
  for (let sy = -6; sy <= 6 && !empty; sy++) {
    for (let sx = -6; sx <= 6; sx++) {
      if (!slotPlan(SEED, sx, sy, CYBER)) { empty = { sx, sy }; break; }
    }
    if (empty) break;
  }
  assert.ok(empty, "scan window must contain an empty slot");
  const led = recordingLedger();
  const driver = createWormScrapeDriver({ ledger: led });
  driveInside(driver, SEED, CYBER, { ax: empty.sx * CYBER.slot, ay: empty.sy * CYBER.slot, fw: 1, fh: 1 }, 200);
  assert.equal(led.appends.length, 0, "empty slots take no chips");

  // Unmoved tick: fail-closed — no draw at all, even inside a footprint.
  const target = findStructureSlot(SEED, CYBER);
  assert.ok(target);
  const cell = insideCell(target.plan);
  for (let i = 0; i < 400; i++) {
    driver.step({ seed: SEED, arch: CYBER, head: cell, moved: false });
  }
  assert.equal(led.appends.length, 0, "a held worm never grinds a building");

  // Missing / broken ledger: no-op, never a throw into the game loop.
  const noLedger = createWormScrapeDriver({});
  const r0 = noLedger.step({ seed: SEED, arch: CYBER, head: cell, moved: true });
  assert.equal(r0.appended, 0);
  const broken = createWormScrapeDriver({ ledger: {} });
  const r1 = broken.step({ seed: SEED, arch: CYBER, head: cell, moved: true });
  assert.equal(r1.appended, 0);
  // Garbage context never throws either.
  const r2 = driver.step({ seed: SEED, arch: CYBER, head: null, moved: true });
  assert.equal(r2.appended, 0);
});

test("the cooldown tracker stays bounded (LRU eviction past the cap)", () => {
  const led = recordingLedger();
  const driver = createWormScrapeDriver({ ledger: led });
  const slots = allStructureSlots(SEED, CYBER, 9);
  assert.ok(slots.length > SCRAPE_TRACK_CAP, "need more slots than the tracker cap");
  let chips = 0;
  for (const s of slots) {
    const results = driveInside(driver, SEED, CYBER, s.plan, 250);
    chips += results.reduce((n, r) => n + r.appended, 0);
  }
  assert.ok(chips > SCRAPE_TRACK_CAP, `expected > ${SCRAPE_TRACK_CAP} chips, got ${chips}`);
  const snap = driver.snapshot();
  assert.ok(snap.tracked <= SCRAPE_TRACK_CAP, `tracker bounded (got ${snap.tracked})`);
  assert.equal(snap.damaged, chips, "snapshot counts every chip");
});

test("tuning constants stay inside the issue's contract", () => {
  assert.ok(SCRAPE_CHANCE > 0 && SCRAPE_CHANCE < 1, "occasional, not constant");
  assert.ok(SCRAPE_COOLDOWN >= 30, "a real cooldown — the map cannot be flattened by loitering");
  assert.equal(SCRAPE_AMOUNT, 1, "normal structures take bounded amount-1 chips");
  assert.equal(SCRAPE_LARGE_AMOUNT, 2, "larger structures can occasionally take heavier amount-2 blows");
  assert.ok(SCRAPE_TRACK_CAP > 0);
});

test("larger structures take occasional heavy hits; authored towers emit visual hits without ledger writes", () => {
  const slots = allStructureSlots(SEED, CYBER, 8);
  const large = slots.find((s) => isLargeStructure(s.plan));
  assert.ok(large, "CYBER has procedural larger structures");
  const led = recordingLedger();
  const driver = createWormScrapeDriver({ ledger: led });
  const cell = insideCell(large.plan);
  // Forced punch-through on a large structure delivers the heavier blow and hit payload.
  const res = driver.step({ seed: SEED, arch: CYBER, head: cell, moved: true, force: true });
  assert.equal(res.appended, 1);
  assert.ok(res.hit && res.hit.large === true && res.hit.authored === false);
  assert.equal(res.hit.amount, SCRAPE_LARGE_AMOUNT);
  assert.equal(damagesOf(led)[0].data.amount, SCRAPE_LARGE_AMOUNT);

  // Authored downtown core: still zero ledger writes, but emits a visual/alarm hit.
  let placedCell = null;
  for (let y = -25; y <= 25 && !placedCell; y++) {
    for (let x = -25; x <= 25; x++) {
      if (placedAt(CYBER, x, y)) { placedCell = { x, y }; break; }
    }
  }
  assert.ok(placedCell);
  const authLed = recordingLedger();
  const authDriver = createWormScrapeDriver({ ledger: authLed });
  let authHit = null;
  for (let i = 0; i < 200 && !authHit; i++) {
    const r = authDriver.step({ seed: SEED, arch: CYBER, head: placedCell, moved: true });
    if (r.hit) authHit = r.hit;
  }
  assert.equal(authLed.appends.length, 0, "authored core never mutates ledger");
  assert.ok(authHit && authHit.authored === true && authHit.large === true && authHit.amount === 0,
    "authored core still emits a visual/alarm hit payload");
});

test("nearby residents panic and emit a concern milestone when the worm damages a building", () => {
  const res = createResidents({ seed: SEED, themeId: "CYBER", focus: { x: 0, y: 0 } });
  const hero = res.residents.find((r) => r.archetype === "HERO");
  assert.ok(hero, "HERO resident exists");
  const hitPos = { x: hero.pos.x + 2, y: hero.pos.y, large: true, authored: false };
  const milestones = stepResidents(res, {
    seed: SEED, themeId: "CYBER", weather: "CLEAR", arch: CYBER, wormHit: hitPos,
  });
  assert.equal(hero.mood, "ALARMED", "nearby sheltering resident becomes ALARMED");
  assert.ok(milestones.some((m) => m.archetype === "HERO" && m.milestone === "SHELTERED" && /worm/i.test(m.detail)),
    "emits a concern milestone mentioning the worm");

  // A distant hit outside WORM_ALARM_RADIUS does not alarm a calm resident.
  const res2 = createResidents({ seed: SEED, themeId: "CYBER", focus: { x: 0, y: 0 } });
  const hero2 = res2.residents.find((r) => r.archetype === "HERO");
  const farHit = { x: hero2.pos.x + WORM_ALARM_RADIUS + 20, y: hero2.pos.y, large: true, authored: false };
  const farMs = stepResidents(res2, {
    seed: SEED, themeId: "CYBER", weather: "CLEAR", arch: CYBER, wormHit: farHit,
  });
  assert.notEqual(hero2.mood, "ALARMED");
  assert.equal(farMs.filter((m) => /worm/i.test(m.detail)).length, 0);
});

test("worm building hits record in the Chronicle/Feed and are repaired by World Director", () => {
  const chron = createChronicle({ storage: null });
  const led = createWorldLedger({ storage: null });
  const driver = createWormScrapeDriver({ ledger: led });
  const target = findStructureSlot(SEED, CYBER);
  assert.ok(target);
  const cell = insideCell(target.plan);
  const res = driver.step({ seed: SEED, arch: CYBER, head: cell, moved: true, force: true });
  assert.equal(res.appended, 1);
  assert.ok(res.hit);

  // Chronicle records WORM_DAMAGE with spatial anchor and readable feed entry.
  const ev = makeEvent("WORM_DAMAGE", res.hit.x, res.hit.y, {
    sx: res.hit.sx, sy: res.hit.sy, amount: res.hit.amount, large: res.hit.large, authored: false,
  }, { seed: SEED });
  chron.append(ev);
  assert.match(loreFor(ev), /worm/i);
  const feed = buildFeedEntries(chron.events());
  const row = feed.find((e) => e.kind === "WORM_DAMAGE");
  assert.ok(row && row.x === res.hit.x && row.y === res.hit.y, "spatial WORM_DAMAGE feed row present");

  // World Director's REPAIR lane picks up and restores the worm-damaged building.
  const dir = createWorldDirector({ ledger: led, chron });
  dir.force("REPAIR");
  const out = dir.step({
    seed: SEED, themeId: "CYBER", arch: CYBER, focus: cell,
    weather: "CLEAR", dtTicks: 1, nowMs: 1000,
  });
  assert.ok(out.fired && out.fired.lane === "REPAIR", "World Director repairs worm-damaged slot");
  assert.equal(led.slotState(SEED, CYBER, target.sx, target.sy).damaged, false,
    "building restored to pristine after Director REPAIR");
});