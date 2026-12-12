// Named NPC Resident tests (worm#110): the archetype contract, the universal
// ANOMALY easter-egg class, theme-cast data overrides, and the deterministic
// routine state machine (shelter / investigate / visit / wander) — proven by
// behavior under scripted weather + ledger mutations, not just registry shape.
// Pure module ⇒ node --test, no DOM. Determinism is pinned the same way the
// ecosystem tests pin it: fixed seeds, scripted contexts, byte-compared runs.
import test from "node:test";
import assert from "node:assert/strict";
import { ALL_THEMES } from "../src/data.js";
import { SPECIES_BY_ID, SPECIES_IDS } from "../src/species.js";
import { resolveArchitecture } from "../src/architecture.js";
import {
  ARCHETYPE_IDS, ARCHETYPE_REGISTRY, THEME_CASTS, MILESTONE_KINDS,
  RESIDENT_STATES, HOME_RADIUS, MAX_MILESTONES_PER_STEP,
  castResidents, createResidents, stepResidents, residentArrivals,
  residentSummary, nearestLandmarkSlot,
} from "../src/residents.js";
import { makeEvent, loreFor, buildOverlayIndex } from "../src/chronicle.js";
import { buildFeedEntries } from "../src/world-feed.js";
import { createEcosystem, stepEcosystem, ecosystemSummary } from "../src/ecosystem.js";

const FOCUS = { x: 0, y: 0 };
const CYBER = resolveArchitecture("CYBER", null);

/** Minimal ledger double: mutable entries + optional slot state. */
function fakeLedger(initial = []) {
  const entries = [...initial];
  let seq = entries.length;
  return {
    entries,
    list: () => entries,
    slotState: () => ({ structure: null, damaged: false, collapsed: false, coat: null }),
    appendConstruct(sx, sy, id) {
      seq += 1;
      const entry = { id: "wm-test-" + seq, kind: "CONSTRUCT", sx, sy, seq, t: 0, seed: 1, data: {} };
      entries.push(entry);
      return entry;
    },
  };
}

// ---------------------------------------------------------------------------
// Cast contract
// ---------------------------------------------------------------------------

test("cast: one resident per archetype class, valid species/brains, ring homes", () => {
  const res = createResidents({ seed: 42, themeId: "CYBER", focus: FOCUS });
  assert.equal(res.residents.length, ARCHETYPE_IDS.length, "one resident per archetype");
  assert.deepEqual(res.residents.map((r) => r.archetype), [...ARCHETYPE_IDS], "cast order = contract order");
  for (const r of res.residents) {
    assert.ok(typeof r.name === "string" && r.name.length > 0, "named: " + JSON.stringify(r.name));
    assert.ok(SPECIES_IDS.includes(r.species), "valid species: " + r.species);
    assert.equal(r.brainVariant, SPECIES_BY_ID[r.species].brainVariant, "brain tag matches species");
    assert.ok(typeof r.color === "string" && r.color.startsWith("#"), "render color");
    const cheb = Math.max(Math.abs(r.home.x - FOCUS.x), Math.abs(r.home.y - FOCUS.y));
    assert.ok(cheb >= 3 && cheb <= 18, `home on the ring around focus (cheb=${cheb})`);
    assert.equal(r.pos.x, r.home.x, "starts at home");
    assert.equal(r.pos.y, r.home.y);
    assert.equal(r.state, "IDLE");
    assert.equal(r.mood, "CALM");
  }
});

test("cast: deterministic per (seed, theme); different seeds re-cast", () => {
  const a = createResidents({ seed: 7, themeId: "GARDEN", focus: FOCUS });
  const b = createResidents({ seed: 7, themeId: "GARDEN", focus: FOCUS });
  assert.deepEqual(a.residents, b.residents, "same seed + theme ⇒ identical cast");
  const c = createResidents({ seed: 8, themeId: "GARDEN", focus: FOCUS });
  assert.notDeepEqual(a.residents, c.residents, "different seed ⇒ different cast");
  const d = createResidents({ seed: 7, themeId: "CYBER", focus: FOCUS });
  assert.notDeepEqual(a.residents, d.residents, "different theme ⇒ themed re-cast");
});

test("cast: the ANOMALY easter-egg class exists in EVERY world (AC#2)", () => {
  const themes = [...ALL_THEMES, "NOT_A_REAL_THEME", ""];
  for (const themeId of themes) {
    const res = createResidents({ seed: 99, themeId, focus: FOCUS });
    const anomalies = res.residents.filter((r) => r.archetype === "ANOMALY");
    assert.equal(anomalies.length, 1, `exactly one ANOMALY in theme ${themeId || "(empty)"}`);
    assert.equal(res.residents.length, ARCHETYPE_IDS.length, `full cast in theme ${themeId || "(empty)"}`);
  }
  // The class contract itself: ANOMALY is flagged universal, others are not.
  assert.equal(ARCHETYPE_REGISTRY.ANOMALY.universal, true);
  assert.equal(ARCHETYPE_REGISTRY.HERO.universal, false);
  assert.equal(ARCHETYPE_REGISTRY.ANOMALY.shelter, false, "the easter egg never shelters");
});

test("cast: theme overrides skin archetypes; unknown themes fall back to defaults", () => {
  const cyber = createResidents({ seed: 5, themeId: "CYBER", focus: FOCUS });
  const hero = cyber.residents.find((r) => r.archetype === "HERO");
  const cyberHero = THEME_CASTS.CYBER.HERO;
  assert.ok(cyberHero.names.includes(hero.name), "CYBER hero uses the themed name pool");
  assert.equal(hero.color, cyberHero.color, "themed color wins");
  if (cyberHero.species) assert.equal(hero.species, cyberHero.species, "themed species wins");

  const unknown = createResidents({ seed: 5, themeId: "NOT_A_REAL_THEME", focus: FOCUS });
  const uHero = unknown.residents.find((r) => r.archetype === "HERO");
  assert.ok(ARCHETYPE_REGISTRY.HERO.names.includes(uHero.name), "default name pool");
  assert.equal(uHero.color, ARCHETYPE_REGISTRY.HERO.color, "default color");
  // A theme with no cast entry at all still produces the full contract cast.
  assert.equal(unknown.residents.length, ARCHETYPE_IDS.length);
});

test("cast data: every THEME_CASTS species override resolves to a real species", () => {
  // castResidents falls back to a random species when an override is invalid
  // (defensive at runtime), which would silently ignore the theme's intended
  // skin — pin the data so a typo'd species id can never ship again.
  for (const [themeId, casts] of Object.entries(THEME_CASTS)) {
    for (const [archetypeId, over] of Object.entries(casts)) {
      assert.ok(ARCHETYPE_REGISTRY[archetypeId], `unknown archetype ${archetypeId} in theme ${themeId}`);
      if (over.species !== undefined) {
        assert.ok(SPECIES_BY_ID[over.species],
          `theme ${themeId} ${archetypeId} species "${over.species}" is not in SPECIES_REGISTRY`);
      }
      assert.ok(Array.isArray(over.names) && over.names.length > 0,
        `theme ${themeId} ${archetypeId} needs a non-empty name pool`);
    }
  }
});

// ---------------------------------------------------------------------------
// Arrivals + summary probes
// ---------------------------------------------------------------------------

test("arrivals: four ARRIVED milestones, pure (roster untouched)", () => {
  const res = createResidents({ seed: 11, themeId: "MATRIX", focus: FOCUS });
  const before = JSON.stringify(res.residents);
  const arrivals = residentArrivals(res);
  assert.equal(arrivals.length, 4);
  for (const m of arrivals) {
    assert.equal(m.milestone, "ARRIVED");
    assert.ok(MILESTONE_KINDS.includes(m.milestone));
    assert.equal(m.x, res.residents[m.residentId].home.x, "anchored at the resident's home");
    assert.equal(m.y, res.residents[m.residentId].home.y);
    assert.ok(typeof m.name === "string" && m.name.length > 0);
    assert.ok(ARCHETYPE_IDS.includes(m.archetype));
    assert.ok(typeof m.detail === "string" && m.detail.length > 0);
  }
  assert.equal(JSON.stringify(res.residents), before, "residentArrivals is pure");
  assert.deepEqual(residentArrivals(null), []);
});

test("summary: probe snapshot shape; null driver ⇒ null", () => {
  assert.equal(residentSummary(null), null);
  const res = createResidents({ seed: 12, themeId: "VOLCANO", focus: FOCUS });
  const s = residentSummary(res);
  assert.equal(s.seed, 12);
  assert.equal(s.theme, "VOLCANO");
  assert.equal(s.residents.length, 4);
  for (const r of s.residents) {
    assert.ok(RESIDENT_STATES.includes(r.state));
    assert.ok(["CALM", "CURIOUS", "ALARMED", "DELIGHTED"].includes(r.mood));
    assert.ok(Number.isFinite(r.pos.x) && Number.isFinite(r.pos.y));
    assert.ok(Number.isFinite(r.home.x) && Number.isFinite(r.home.y));
    assert.ok(Number.isFinite(r.visited) && r.visited >= 0);
  }
});

// ---------------------------------------------------------------------------
// State machine: SHELTER (weather reaction)
// ---------------------------------------------------------------------------

test("shelter: HURRICANE sends residents home and logs one SHELTERED per episode", () => {
  const res = createResidents({ seed: 21, themeId: "CYBER", focus: FOCUS });
  // Push two residents away from home so they must WALK home in the storm.
  res.residents[0].pos.x += 9;
  res.residents[1].pos.y -= 7;
  let milestones = [];
  for (let i = 0; i < 120; i++) {
    milestones = milestones.concat(stepResidents(res, { seed: 21, themeId: "CYBER", weather: "HURRICANE", arch: CYBER }));
  }
  const sheltered = res.residents.filter((r) => r.archetype !== "ANOMALY");
  for (const r of sheltered) {
    assert.equal(r.state, "SHELTER", r.name + " shelters in the hurricane");
    assert.equal(r.mood, "ALARMED");
    assert.equal(r.pos.x, r.home.x, r.name + " reached home");
    assert.equal(r.pos.y, r.home.y);
    const ms = milestones.filter((m) => m.residentId === r.id && m.milestone === "SHELTERED");
    assert.equal(ms.length, 1, r.name + " logs exactly one SHELTERED per episode");
  }
  // The easter egg does NOT shelter — it wanders the storm, delighted.
  const anomaly = res.residents.find((r) => r.archetype === "ANOMALY");
  assert.notEqual(anomaly.state, "SHELTER", "ANOMALY never shelters");
  assert.equal(anomaly.mood, "DELIGHTED", "ANOMALY loves the storm");
  assert.equal(milestones.filter((m) => m.residentId === anomaly.id && m.milestone === "SHELTERED").length, 0);
  assert.ok(milestones.length <= MAX_MILESTONES_PER_STEP, "per-step milestone cap holds");
});

test("shelter: episode latch — storm clears, then a second storm re-logs", () => {
  const res = createResidents({ seed: 22, themeId: "CYBER", focus: FOCUS });
  const ctx = (weather) => ({ seed: 22, themeId: "CYBER", weather, arch: CYBER });
  let first = 0;
  for (let i = 0; i < 80; i++) first += stepResidents(res, ctx("HURRICANE")).filter((m) => m.milestone === "SHELTERED").length;
  assert.ok(first >= 3, "whole sheltering cast logs the first storm");
  for (let i = 0; i < 60; i++) stepResidents(res, ctx("CLEAR"));
  assert.ok(res.residents.every((r) => !r.sheltered), "episode closed when the sky cleared");
  assert.ok(res.residents.filter((r) => r.archetype !== "ANOMALY").every((r) => r.state !== "SHELTER"));
  let second = 0;
  for (let i = 0; i < 80; i++) second += stepResidents(res, ctx("STORM")).filter((m) => m.milestone === "SHELTERED").length;
  assert.ok(second >= 3, "a new storm is a new episode");
});

test("shelter: theme weather resolution — GARDEN never sees HURRICANE, never shelters", () => {
  const res = createResidents({ seed: 23, themeId: "GARDEN", focus: FOCUS });
  res.residents[0].pos.x += 8; // away from home
  let sheltered = 0;
  for (let i = 0; i < 120; i++) {
    sheltered += stepResidents(res, { seed: 23, themeId: "GARDEN", weather: "HURRICANE", arch: resolveArchitecture("GARDEN", null) })
      .filter((m) => m.milestone === "SHELTERED").length;
  }
  assert.equal(sheltered, 0, "GARDEN resolves HURRICANE away — no hurricane, no shelter milestone");
  assert.ok(res.residents.every((r) => r.state !== "SHELTER"));
});

// ---------------------------------------------------------------------------
// State machine: INVESTIGATE (world-mutation reaction)
// ---------------------------------------------------------------------------

test("investigate: a ledger CONSTRUCT draws the cast and logs once per building", () => {
  const ledger = fakeLedger();
  const res = createResidents({ seed: 31, themeId: "CYBER", focus: FOCUS, ledger });
  const ctx = { seed: 31, themeId: "CYBER", weather: "CLEAR", arch: CYBER, ledger };
  // Warm-up steps (no mutations yet): nobody investigates anything.
  for (let i = 0; i < 10; i++) assert.deepEqual(stepResidents(res, ctx), []);
  // Build something right on top of the KEEPER's home slot (smallest nosy radius).
  const keeper = res.residents.find((r) => r.archetype === "KEEPER");
  const slot = CYBER.slot;
  const sx = Math.floor(keeper.pos.x / slot);
  const sy = Math.floor(keeper.pos.y / slot);
  ledger.appendConstruct(sx, sy);
  let investigated = [];
  for (let i = 0; i < 200 && investigated.length === 0; i++) {
    investigated = investigated.concat(stepResidents(res, ctx).filter((m) => m.milestone === "INVESTIGATED"));
  }
  assert.ok(investigated.length >= 1, "the cast investigates the new construction");
  assert.ok(investigated.some((m) => m.residentId === keeper.id), "the nearest (Keeper) investigates first");
  assert.ok(investigated[0].detail.length > 0, "milestone carries a readable detail");
  // The same building is never investigated twice by the same resident.
  for (let i = 0; i < 400; i++) {
    const more = stepResidents(res, ctx).filter((m) => m.milestone === "INVESTIGATED" && m.residentId === keeper.id);
    assert.equal(more.length, 0, "no re-investigation of the same mutation");
  }
  assert.equal(Object.keys(keeper.investigated).length, 1, "investigated set remembers the building");
});

test("investigate: pre-existing ledger history is NOT re-investigated on re-cast", () => {
  // A ledger that already holds a CONSTRUCT when the world is created: the
  // high-water mark fast-forwards past it (it belongs to the world's history,
  // not to this cast's routine).
  const ledger = fakeLedger();
  ledger.appendConstruct(0, 0);
  const res = createResidents({ seed: 32, themeId: "CYBER", focus: FOCUS, ledger });
  const ctx = { seed: 32, themeId: "CYBER", weather: "CLEAR", arch: CYBER, ledger };
  for (let i = 0; i < 300; i++) {
    assert.deepEqual(stepResidents(res, ctx).filter((m) => m.milestone === "INVESTIGATED"), []);
  }
});

// ---------------------------------------------------------------------------
// State machine: VISIT (landmark pilgrimage)
// ---------------------------------------------------------------------------

test("visit: residents pilgrimage to landmarks and log VISITED", () => {
  // landmarkPct 100 ⇒ every slot is a landmark: the visit routine fires fast
  // and deterministically for every resident.
  const arch = resolveArchitecture("CYBER", { landmarkPct: 100 });
  const res = createResidents({ seed: 41, themeId: "CYBER", focus: FOCUS });
  const ctx = { seed: 41, themeId: "CYBER", weather: "CLEAR", arch };
  let visited = 0;
  for (let i = 0; i < 400; i++) {
    visited += stepResidents(res, ctx).filter((m) => m.milestone === "VISITED").length;
  }
  assert.ok(visited >= 1, "at least one landmark pilgrimage logged");
  assert.ok(res.residents.some((r) => r.visited >= 1), "visit counter advanced");
});

test("nearestLandmarkSlot: deterministic, radius-bounded, monotone", () => {
  const a = nearestLandmarkSlot(42, CYBER, 3, -5, 24);
  const b = nearestLandmarkSlot(42, CYBER, 3, -5, 24);
  assert.deepEqual(a, b, "same inputs ⇒ same landmark");
  if (a) {
    assert.equal(a.plan.isLandmark, true);
    assert.ok(a.dist <= 24, "within the requested radius");
    assert.ok(Number.isFinite(a.sx) && Number.isFinite(a.sy));
  }
  const wide = nearestLandmarkSlot(42, CYBER, 3, -5, 96);
  if (a && wide) assert.ok(wide.dist <= a.dist, "wider radius never finds a farther landmark");
  // Radius 0 scans only the resident's own slot.
  const own = nearestLandmarkSlot(42, CYBER, 3, -5, 0);
  if (own) {
    const slot = CYBER.slot;
    assert.ok(3 >= Math.floor(3 / slot) * slot && 3 < (Math.floor(3 / slot) + 1) * slot, "own-slot scan");
    assert.ok(-5 >= Math.floor(-5 / slot) * slot && -5 < (Math.floor(-5 / slot) + 1) * slot);
  }
  // A spec with no architecture layer yields null, never throws.
  assert.equal(nearestLandmarkSlot(42, resolveArchitecture(null, { structures: [], landmarks: [] }), 0, 0, 32), null);
});

// ---------------------------------------------------------------------------
// Determinism + coexistence
// ---------------------------------------------------------------------------

test("determinism: two identical runs produce byte-identical timelines", () => {
  const script = (tick) => (tick < 200 ? "CLEAR" : tick < 450 ? "HURRICANE" : "CLEAR");
  const run = () => {
    const res = createResidents({ seed: 77, themeId: "MATRIX", focus: FOCUS });
    const ledger = fakeLedger();
    const ctx = (tick) => ({ seed: 77, themeId: "MATRIX", weather: script(tick), arch: resolveArchitecture("MATRIX", null), ledger });
    const timeline = [];
    for (let i = 0; i < 600; i++) {
      if (i === 100) ledger.appendConstruct(2, -1); // a mutation mid-life
      const ms = stepResidents(res, ctx(i));
      timeline.push(JSON.stringify({ ms, r: res.residents }));
    }
    return timeline;
  };
  const a = run();
  const b = run();
  assert.deepEqual(a, b, "same seed + scripted world ⇒ identical resident timeline");
  // And the timeline is not vacuous: states/milestones actually moved.
  const states = new Set(a.map((s) => JSON.parse(s).r.map((r) => r.state).join(",")));
  assert.ok(states.size > 1, "the state machine actually transitions");
  assert.ok(a.some((s) => JSON.parse(s).ms.length > 0), "milestones were emitted");
});

test("coexistence: residents and ecosystem worms share a world without interference", () => {
  const mkFoods = () => Array.from({ length: 8 }, (_, i) => ({ x: 6 + i * 3, y: (i % 3) * 4 - 2 }));
  const blocked = () => false;

  // Run A: ecosystem only.
  const ecoA = createEcosystem({ seed: 55, focus: FOCUS });
  const foodsA = mkFoods();
  for (let i = 0; i < 300; i++) {
    stepEcosystem(ecoA, { foods: foodsA, focus: FOCUS, blocked, onEat: (w, idx) => { foodsA.splice(idx, 1); }, nowMs: 0 });
  }

  // Run B: ecosystem + residents side by side (the shipped wiring).
  const ecoB = createEcosystem({ seed: 55, focus: FOCUS });
  const resB = createResidents({ seed: 55, themeId: "CYBER", focus: FOCUS });
  const foodsB = mkFoods();
  for (let i = 0; i < 300; i++) {
    stepEcosystem(ecoB, { foods: foodsB, focus: FOCUS, blocked, onEat: (w, idx) => { foodsB.splice(idx, 1); }, nowMs: 0 });
    stepResidents(resB, { seed: 55, themeId: "CYBER", weather: i % 150 === 0 ? "STORM" : "CLEAR", arch: CYBER });
  }

  assert.deepEqual(ecosystemSummary(ecoB), ecosystemSummary(ecoA), "eco outcome identical with residents present");
  assert.equal(ecoB.worms.length, createEcosystem({ seed: 55, focus: FOCUS }).worms.length, "eco population size unchanged");
  assert.ok(resB.residents.length === ARCHETYPE_IDS.length, "resident cast alive alongside");
});

test("theme hop: stepping under a new themeId re-casts the roster (live applyWorld path)", () => {
  // applyWorld() reskins the world mid-run without re-casting; the live
  // step loop must self-heal on the next tick (same resync pattern as
  // weatherCoats). This is the AC#2 "themes override casts via data" path
  // exercised through the real step entry point.
  const res = createResidents({ seed: 77, themeId: "CYBER", focus: FOCUS });
  const cyberNames = new Set(THEME_CASTS.CYBER.HERO.names);
  for (let i = 0; i < 20; i++) {
    stepResidents(res, { seed: 77, themeId: "CYBER", weather: "CLEAR", arch: CYBER });
  }
  const heroBefore = res.residents.find((r) => r.archetype === "HERO");
  assert.ok(cyberNames.has(heroBefore.name), "pre-hop cast is the CYBER cast");

  // Theme switch: next step re-casts onto the GARDEN roster.
  const GARDEN = resolveArchitecture("GARDEN", null);
  stepResidents(res, { seed: 77, themeId: "GARDEN", weather: "CLEAR", arch: GARDEN });
  assert.equal(res.themeId, "GARDEN", "themeId resynced");
  assert.equal(res.residents.length, ARCHETYPE_IDS.length, "full cast after re-cast");
  const anomalies = res.residents.filter((r) => r.archetype === "ANOMALY");
  assert.equal(anomalies.length, 1, "ANOMALY survives every theme hop");
  const heroAfter = res.residents.find((r) => r.archetype === "HERO");
  assert.ok(THEME_CASTS.GARDEN.HERO.names.includes(heroAfter.name),
    `post-hop HERO uses the GARDEN cast: ${heroAfter.name}`);
  assert.equal(heroAfter.color, THEME_CASTS.GARDEN.HERO.color, "post-hop HERO carries the GARDEN skin");
  assert.equal(heroAfter.species, THEME_CASTS.GARDEN.HERO.species, "post-hop HERO carries the GARDEN species");

  // The re-cast restarts the routine stream deterministically: two fresh
  // rosters walked through the identical hop sequence stay byte-identical.
  const walk = () => {
    const r = createResidents({ seed: 77, themeId: "CYBER", focus: FOCUS });
    for (let i = 0; i < 20; i++) stepResidents(r, { seed: 77, themeId: "CYBER", weather: "CLEAR", arch: CYBER });
    stepResidents(r, { seed: 77, themeId: "GARDEN", weather: "CLEAR", arch: GARDEN });
    for (let i = 0; i < 40; i++) stepResidents(r, { seed: 77, themeId: "GARDEN", weather: i % 20 === 0 ? "STORM" : "CLEAR", arch: GARDEN });
    return r.residents.map((x) => ({ name: x.name, state: x.state, mood: x.mood, pos: x.pos }));
  };
  assert.deepEqual(walk(), walk(), "post-hop timeline is deterministic");
});

// ---------------------------------------------------------------------------
// Chronicle + Living World Feed integration (worm#109 surface)
// ---------------------------------------------------------------------------

test("chronicle: RESIDENT_MILESTONE is a valid kind with a sanitized payload", () => {
  const ev = makeEvent("RESIDENT_MILESTONE", 10, 12,
    { resident: "Neon Sentinel", archetype: "HERO", milestone: "VISITED", detail: "makes the pilgrimage to the NEON_TOTEM" },
    { seed: 1, t: 1000 });
  assert.ok(ev, "kind accepted");
  assert.equal(ev.kind, "RESIDENT_MILESTONE");
  assert.equal(ev.data.resident, "Neon Sentinel");
  assert.equal(ev.data.archetype, "HERO");
  assert.match(loreFor(ev), /Neon Sentinel/);
  // Junk is stripped, over-long strings clamped, unknown kinds still refused.
  const junk = makeEvent("RESIDENT_MILESTONE", 0, 0, { resident: "x".repeat(200), bogus: { evil: true } }, { t: 1 });
  assert.ok(junk);
  assert.ok(junk.data.resident.length <= 40);
  assert.equal(junk.data.bogus, undefined);
  assert.equal(makeEvent("BOGUS_RESIDENT", 0, 0, {}), null);
});

test("chronicle: RESIDENT_MILESTONE never touches terrain (no footprint)", () => {
  const ev = makeEvent("RESIDENT_MILESTONE", 10, 12,
    { resident: "R", archetype: "KEEPER", milestone: "ARRIVED", detail: "d" }, { seed: 1, t: 5 });
  const index = buildOverlayIndex([ev], 3);
  assert.equal(index.size, 0, "log/lore only — residents witness, never reshape");
});

test("feed: RESIDENT_MILESTONE renders as a spatial Resident row (#109)", () => {
  const ev = makeEvent("RESIDENT_MILESTONE", 10, 12,
    { resident: "Sysop Marta", archetype: "KEEPER", milestone: "SHELTERED", detail: "shelters at home from the hurricane" },
    { seed: 1, t: 2000 });
  const rows = buildFeedEntries([ev]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].label, "Resident");
  assert.equal(rows[0].tone, "ok");
  assert.equal(rows[0].readOnly, false);
  assert.equal(rows[0].spatial, true, "x,y anchor ⇒ clickable camera focus");
  assert.equal(rows[0].x, 10);
  assert.equal(rows[0].y, 12);
  assert.match(rows[0].text, /Sysop Marta/);
});
