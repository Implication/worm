// World Director (worm#108): the autonomous world-evolution clock.
// Acceptance criteria under test: (1) a running world autonomously evolves
// (builds, weathers, damages, repairs) without player-death triggers, (2)
// per-district caps prevent unbounded clutter or ruin accumulation, (3) same
// seed + same simulated time produces identical evolution history, (4) the
// scheduler is deterministic and inspectable (force/speed/toggle seams).
import test from "node:test";
import assert from "node:assert/strict";
import {
  createWorldDirector, DIRECTOR_LANES,
  districtOfSlot, districtKey, DISTRICT_SPAN,
  MAX_DISTRICT_BUILT, MAX_DISTRICT_DAMAGED, MAX_DISTRICT_COATED,
  FIRST_DELAY_MIN_TICKS, FIRST_DELAY_MAX_TICKS,
  GAP_MIN_TICKS, GAP_MAX_TICKS, SKIP_RETRY_TICKS,
  FRONT_MIN_TICKS, FRONT_MAX_TICKS, MAX_DT_TICKS,
  FRONT_COOLDOWN_MIN_TICKS, FRONT_COOLDOWN_MAX_TICKS,
  DISTRICT_REPORT_CAP, resolveThemeHopWeather,
} from "../src/world-director.js";
import { createWorldLedger, makeMutation } from "../src/world-ledger.js";
import { resolveArchitecture } from "../src/architecture.js";
import { createChronicle } from "../src/chronicle.js";
import { buildFeedEntries, FEED_META } from "../src/world-feed.js";
import { WEATHER_REGISTRY, THEME_REGISTRY } from "../src/data.js";

const CYBER = resolveArchitecture("CYBER", null);
const GARDEN = resolveArchitecture("GARDEN", null);
const VOLCANO = resolveArchitecture("VOLCANO", null);
const SEED = 909091;
const BASE_MS = 1_797_000_000_000;
const FOCUS = { x: 40, y: 40 }; // slot (10, 10) at slot=4 → district (1, 1)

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

// Recording chronicle: same pattern for the feed sink.
function recordingChronicle() {
  const inner = createChronicle({ storage: null });
  const appends = [];
  return {
    appends,
    inner,
    append(ev) {
      const e = inner.append(ev);
      if (e) appends.push(e);
      return e;
    },
    events: () => inner.events(),
  };
}

function ctxFor(over = {}) {
  return {
    seed: SEED, themeId: "CYBER", weather: "CLEAR",
    focus: FOCUS, arch: CYBER, dtTicks: 1, nowMs: BASE_MS,
    ...over,
  };
}

// ---- pre-seed helpers (deterministic ledger state for cap/lane tests) -------

function emptySlots(led, arch, dx, dy) {
  const out = [];
  for (let sy = dy * DISTRICT_SPAN; sy < (dy + 1) * DISTRICT_SPAN; sy++) {
    for (let sx = dx * DISTRICT_SPAN; sx < (dx + 1) * DISTRICT_SPAN; sx++) {
      if (!led.inner.slotState(SEED, arch, sx, sy).structure) out.push({ sx, sy });
    }
  }
  return out;
}

function preseedBuilds(led, arch, dx, dy, n) {
  const slots = emptySlots(led, arch, dx, dy).slice(0, n);
  for (let i = 0; i < slots.length; i++) {
    led.append(makeMutation("CONSTRUCT", slots[i].sx, slots[i].sy, { bp: "tier-tower" },
      { seed: SEED, t: 0, id: `pre-build-${dx}-${dy}-${i}` }));
  }
  return slots;
}

function preseedDamage(led, arch, dx, dy, n) {
  const slots = preseedBuilds(led, arch, dx, dy, n);
  for (let i = 0; i < slots.length; i++) {
    led.append(makeMutation("DAMAGE", slots[i].sx, slots[i].sy, { amount: 1 },
      { seed: SEED, t: 0, id: `pre-damage-${dx}-${dy}-${i}` }));
  }
  return slots;
}

function preseedCoats(led, arch, dx, dy, n) {
  const slots = emptySlots(led, arch, dx, dy).slice(0, n);
  for (let i = 0; i < slots.length; i++) {
    led.append(makeMutation("COAT", slots[i].sx, slots[i].sy, { surface: "water", depth: 0.5 },
      { seed: SEED, t: 0, id: `pre-coat-${dx}-${dy}-${i}` }));
  }
  return slots;
}

// Force one WEATHER_FRONT, then advance the clock past its lifetime so the
// next force is not rejected by the one-front-at-a-time rule. Scheduled
// proposals may interleave during the wait — each fired front is reported
// together with the gate state its own step evaluated.
function forceFronts(dir, ctxBase, maxFronts) {
  const fired = [];
  for (let i = 0; i < maxFronts; i++) {
    dir.force("WEATHER_FRONT");
    const out = dir.step(ctxBase);
    if (out.fired) fired.push({ proposal: out.fired, gate: dir.snapshot().frontGate });
    const snap = dir.snapshot();
    if (snap.activeFront) {
      const wait = snap.activeFront.endsAt - snap.clock + 2;
      for (let k = 0; k < wait; k++) dir.step(ctxBase);
    }
  }
  return fired;
}

// The focus district of FOCUS under the CYBER spec.
const FOCUS_DISTRICT = districtKey(
  Math.floor(FOCUS.x / CYBER.slot), Math.floor(FOCUS.y / CYBER.slot),
);
const [FDX, FDY] = districtOfSlot(
  Math.floor(FOCUS.x / CYBER.slot), Math.floor(FOCUS.y / CYBER.slot),
);

test("vocabulary: lanes, district geometry, and caps are exported and sane", () => {
  assert.deepEqual([...DIRECTOR_LANES], ["CONSTRUCT", "REPAIR", "WEATHER_FRONT", "MATURATION"]);
  assert.deepEqual(districtOfSlot(0, 0), [0, 0]);
  assert.deepEqual(districtOfSlot(7, 7), [0, 0]);
  assert.deepEqual(districtOfSlot(8, 8), [1, 1]);
  assert.deepEqual(districtOfSlot(-1, -1), [-1, -1]); // negative coords floor correctly
  assert.equal(districtKey(10, 10), "1,1");
  assert.ok(MAX_DISTRICT_BUILT > 0 && MAX_DISTRICT_DAMAGED > 0 && MAX_DISTRICT_COATED > 0);
  assert.ok(GAP_MIN_TICKS > 0 && GAP_MAX_TICKS >= GAP_MIN_TICKS);
  assert.ok(SKIP_RETRY_TICKS > 0);
  assert.ok(FRONT_MIN_TICKS > 0 && FRONT_MAX_TICKS >= FRONT_MIN_TICKS);
  // worm#202: the calm window is drawn per front expiry and is at least the
  // whole front-lifetime band — fronts can never back-to-back.
  assert.ok(FRONT_COOLDOWN_MIN_TICKS > FRONT_MAX_TICKS
    && FRONT_COOLDOWN_MAX_TICKS >= FRONT_COOLDOWN_MIN_TICKS);
  assert.ok(FIRST_DELAY_MIN_TICKS > 0 && FIRST_DELAY_MAX_TICKS > FIRST_DELAY_MIN_TICKS);
  assert.equal(FOCUS_DISTRICT, "1,1");
});

test("determinism: same seed + same tick timeline ⇒ identical evolution history", () => {
  const mk = () => {
    const led = recordingLedger();
    const chr = recordingChronicle();
    return { led, chr, dir: createWorldDirector({ ledger: led, chron: chr }) };
  };
  const A = mk(), B = mk(), C = mk();
  // Identical pre-seeded damage so the REPAIR lane is exercised in all runs.
  for (const run of [A, B, C]) preseedDamage(run.led, CYBER, 2, 1, 2);
  const N = 40000;
  const runAll = (run, seed) => {
    const fired = [];
    for (let i = 0; i < N; i++) {
      const r = run.dir.step(ctxFor({ seed }));
      if (r.fired) fired.push(r.fired);
    }
    return fired;
  };
  const fa = runAll(A, SEED);
  const fb = runAll(B, SEED);
  const fc = runAll(C, SEED + 1);
  // AC: same seed + same simulated time ⇒ identical evolution history —
  // proposals, ledger mutations, AND chronicle feed rows all match exactly.
  assert.ok(fa.length >= 3, "the run produced proposals to compare");
  assert.deepEqual(fb, fa, "fired proposal histories diverged");
  assert.deepEqual(B.led.appends, A.led.appends, "ledger mutation logs diverged");
  assert.deepEqual(B.chr.appends, A.chr.appends, "chronicle event logs diverged");
  assert.deepEqual(B.dir.snapshot().history, A.dir.snapshot().history, "snapshot histories diverged");
  // A different seed evolves differently (the stream is seed-derived).
  assert.ok(fc.length >= 1, "the different-seed run also evolved");
  assert.notDeepEqual(fc, fa, "a different seed produced an identical history");
});

test("autonomous evolution: an idle world builds, weathers, and repairs — and never degrades", () => {
  const led = recordingLedger();
  const chr = recordingChronicle();
  const dir = createWorldDirector({ ledger: led, chron: chr });
  preseedDamage(led, CYBER, 2, 1, 2); // damage for the REPAIR lane to work off
  const fired = [];
  // Player idle: only the clock ticks — no score, no death, no input in ctx.
  for (let i = 0; i < 25000; i++) {
    const r = dir.step(ctxFor());
    if (r.fired) fired.push(r.fired);
  }
  const snap = dir.snapshot();
  assert.ok(snap.count >= 3, "the world evolved on its own");
  const lanes = new Set(fired.map((f) => f.lane));
  assert.ok(lanes.has("CONSTRUCT") || lanes.has("MATURATION"), "the world built something");
  assert.ok(lanes.has("WEATHER_FRONT"), "the world rolled weather");
  // Constructive bias: the director never degrades the world — no DAMAGE,
  // COLLAPSE, or COAT appends, ever. Ruin only arrives via #107/weather.
  // (Pre-seeded marks carry "pre-*" ids; director appends carry "wd-*".)
  const dirAppends = led.appends.filter((m) => m.id.startsWith("wd-"));
  for (const m of dirAppends) {
    assert.ok(m.kind === "CONSTRUCT" || m.kind === "REPAIR",
      `unexpected degradation: ${m.kind}`);
  }
  // Built slots actually stand in the resolved world.
  const built = dirAppends.filter((m) => m.kind === "CONSTRUCT");
  assert.ok(built.length >= 1, "at least one structure went up");
  for (const m of built.slice(0, 4)) {
    const st = led.inner.slotState(SEED, CYBER, m.sx, m.sy);
    assert.ok(st.structure, `slot ${m.sx},${m.sy} resolved without a structure`);
  }
  // Feed rows recorded for the fired proposals.
  const feedKinds = chr.appends.map((e) => e.kind);
  assert.ok(feedKinds.length >= fired.length - 1, "every proposal left a feed row");
  for (const k of feedKinds) {
    assert.ok(["WORLD_BUILD", "WORLD_REPAIR", "WORLD_FRONT", "WORLD_MATURE"].includes(k),
      `unexpected feed kind ${k}`);
  }
});

test("per-district build cap: a full district rejects director builds", () => {
  const led = recordingLedger();
  const chr = recordingChronicle();
  const dir = createWorldDirector({ ledger: led, chron: chr });
  preseedBuilds(led, CYBER, FDX, FDY, MAX_DISTRICT_BUILT); // focus district full
  // Forced builds + a long autonomous run: nothing may land in the full district.
  for (let i = 0; i < 20; i++) {
    dir.force("CONSTRUCT");
    dir.step(ctxFor());
  }
  for (let i = 0; i < 30000; i++) dir.step(ctxFor());
  // Director appends only ("pre-*" ids are the test's own pre-seed).
  const inFocus = led.appends.filter((m) => {
    if (!m.id.startsWith("wd-")) return false;
    const [dx, dy] = districtOfSlot(m.sx, m.sy);
    return dx === FDX && dy === FDY;
  });
  assert.equal(inFocus.length, 0, "director built into a capped district");
  assert.ok(dir.snapshot().count > 0, "builds still happened in uncapped districts");
  const report = dir.snapshot().districts[FOCUS_DISTRICT];
  assert.ok(report, "district report includes the capped district");
  assert.equal(report.built, MAX_DISTRICT_BUILT);
});

test("damage cap: peak fronts are withheld over a damaged district, then unlock after repair", () => {
  const led = recordingLedger();
  const chr = recordingChronicle();
  const damagedSlots = preseedDamage(led, CYBER, FDX, FDY, MAX_DISTRICT_DAMAGED);
  const dir = createWorldDirector({ ledger: led, chron: chr });
  // The gate is evaluated by a proposal run — force one to scan the world
  // (a non-peak front may legally fire; it changes no damage counts).
  dir.force("WEATHER_FRONT");
  dir.step(ctxFor());
  let gate = dir.snapshot().frontGate;
  assert.ok(gate, "front gate evaluated");
  assert.equal(gate.damaged, MAX_DISTRICT_DAMAGED);
  assert.equal(gate.peakOk, false, "damage cap closes the peak-weather gate");
  // Forced fronts: whatever fires, a peak front only fires with the gate open
  // (scheduled REPAIRs during the waits can legitimately reopen it).
  const fronts = forceFronts(dir, ctxFor(), 10);
  assert.ok(fronts.length >= 1, "non-peak fronts still roll over a damaged district");
  for (const f of fronts) {
    assert.ok(!f.proposal.peak || f.gate.peakOk,
      `peak front ${f.proposal.weather} fired over a capped district`);
  }
  // Heal the damage → the gate reopens and the slots truly restored.
  for (const s of damagedSlots) {
    led.append(makeMutation("REPAIR", s.sx, s.sy, undefined,
      { seed: SEED, t: 0, id: `post-repair-${s.sx}-${s.sy}` }));
  }
  // Force a proposal so the gate re-evaluates against the healed world
  // (a plain step may not be due yet — that would read the stale gate).
  dir.force("WEATHER_FRONT");
  dir.step(ctxFor());
  gate = dir.snapshot().frontGate;
  assert.equal(gate.damaged, 0);
  assert.equal(gate.peakOk, true, "repair reopens the peak-weather gate");
  for (const s of damagedSlots) {
    assert.equal(led.inner.slotState(SEED, CYBER, s.sx, s.sy).damaged, false,
      `slot ${s.sx},${s.sy} still damaged after repair`);
  }
});

test("coating cap: a fully coated district withholds every weather front", () => {
  const led = recordingLedger();
  const chr = recordingChronicle();
  preseedCoats(led, CYBER, FDX, FDY, MAX_DISTRICT_COATED);
  const dir = createWorldDirector({ ledger: led, chron: chr });
  // Force a proposal so the gate gets evaluated (it withholds the front).
  dir.force("WEATHER_FRONT");
  const gated = dir.step(ctxFor());
  const gate = dir.snapshot().frontGate;
  assert.ok(gate, "front gate evaluated");
  assert.equal(gate.coated, MAX_DISTRICT_COATED);
  assert.equal(gate.gate, "district at coating cap");
  assert.equal(gated.fired, null, "no front rolls over a fully coated district");
  assert.match(gated.skipped, /not actionable/);
  const report = dir.snapshot().districts[FOCUS_DISTRICT];
  assert.equal(report.coated, MAX_DISTRICT_COATED);
});

test("repair lane: the most-damaged district heals first, and a healed world stops asking", () => {
  const led = recordingLedger();
  const chr = recordingChronicle();
  preseedDamage(led, CYBER, 2, 1, 3); // district (2,1): 3 damaged
  preseedDamage(led, CYBER, FDX, FDY, 1); // focus district: 1 damaged
  const dir = createWorldDirector({ ledger: led, chron: chr });
  dir.force("REPAIR");
  const out = dir.step(ctxFor());
  assert.ok(out.fired && out.fired.lane === "REPAIR", "REPAIR fired");
  const [rdx, rdy] = districtOfSlot(out.fired.sx, out.fired.sy);
  assert.equal(rdx + "," + rdy, "2,1", "most-damaged district heals first");
  // Heal everything → the lane stops asking.
  for (const m of led.appends.filter((x) => x.kind === "DAMAGE")) {
    led.append(makeMutation("REPAIR", m.sx, m.sy, undefined,
      { seed: SEED, t: 0, id: `heal-${m.sx}-${m.sy}` }));
  }
  dir.force("REPAIR");
  const out2 = dir.step(ctxFor());
  assert.equal(out2.fired, null);
  assert.match(out2.skipped, /not actionable/);
});

test("theme gating: fronts only roll theme-supported weather", () => {
  for (const [themeId, archSpec] of [["GARDEN", GARDEN], ["VOLCANO", VOLCANO]]) {
    const support = THEME_REGISTRY[themeId].weatherSupport;
    assert.ok(Array.isArray(support) && support.length, `${themeId} declares weatherSupport`);
    const led = recordingLedger();
    const chr = recordingChronicle();
    const dir = createWorldDirector({ ledger: led, chron: chr });
    const fronts = forceFronts(dir, ctxFor({ themeId, arch: archSpec }), 10);
    assert.ok(fronts.length >= 1, `${themeId} rolled at least one front`);
    for (const f of fronts) {
      assert.ok(support.includes(f.proposal.weather),
        `${themeId} front ${f.proposal.weather} not in weatherSupport`);
      assert.notEqual(f.proposal.weather, "CLEAR", "current weather is excluded from the roll");
    }
  }
  // CYBER declares no weatherSupport → any registry weather is legal.
  const led = recordingLedger();
  const dir = createWorldDirector({ ledger: led, chron: recordingChronicle() });
  const fronts = forceFronts(dir, ctxFor(), 10);
  assert.ok(fronts.length >= 1);
  for (const f of fronts) {
    assert.ok(Object.keys(WEATHER_REGISTRY).includes(f.proposal.weather),
      `CYBER front ${f.proposal.weather} not in the registry`);
  }
});

test("front variety: consecutive fronts avoid immediate repeats", () => {
  const dir = createWorldDirector({ ledger: recordingLedger(), chron: recordingChronicle() });
  const bare = { ...CYBER, structures: [], landmarks: [] };
  const fronts = forceFronts(dir, ctxFor({ arch: bare }), 40);
  assert.equal(fronts.length, 40, "every forced front fired");
  for (let i = 1; i < fronts.length; i++) {
    assert.notEqual(fronts[i].proposal.weather, fronts[i - 1].proposal.weather,
      `front ${i} repeated ${fronts[i].proposal.weather} immediately`);
  }
});

test("front lifecycle: one front at a time, fires once, resolves to baseline", () => {
  const led = recordingLedger();
  const chr = recordingChronicle();
  const dir = createWorldDirector({ ledger: led, chron: chr });
  dir.force("WEATHER_FRONT");
  const out = dir.step(ctxFor());
  assert.ok(out.fired && out.fired.lane === "WEATHER_FRONT");
  const p = out.fired;
  assert.ok(Object.keys(WEATHER_REGISTRY).includes(p.weather));
  assert.notEqual(p.weather, "CLEAR");
  assert.ok(p.durationTicks >= FRONT_MIN_TICKS && p.durationTicks <= FRONT_MAX_TICKS);
  assert.equal(p.baseline, "CLEAR");
  assert.equal(typeof p.peak, "boolean");
  let snap = dir.snapshot();
  assert.ok(snap.activeFront && snap.activeFront.weather === p.weather);
  // One front at a time: a second force is refused while it is up.
  dir.force("WEATHER_FRONT");
  const second = dir.step(ctxFor());
  assert.equal(second.fired, null);
  assert.match(second.skipped, /already active/);
  // Expiry resolves to the baseline exactly once — and because the calm
  // window is armed on the expiry tick, no scheduled front can be the
  // same-step successor (worm#202: fronts are never back-to-back).
  let resolved = null, resStepFired = null;
  for (let k = 0; k < FRONT_MAX_TICKS + 4 && !resolved; k++) {
    const r = dir.step(ctxFor());
    if (r.resolved) { resolved = r.resolved; resStepFired = r.fired; }
  }
  assert.ok(resolved, "front resolved on expiry");
  assert.equal(resolved.weather, p.weather);
  assert.equal(resolved.baseline, "CLEAR");
  const after = dir.snapshot();
  assert.equal(after.activeFront, null, "front cleared on expiry");
  assert.ok(after.frontCooldownTicks > 0, "expiry armed the calm window");
  if (resStepFired) assert.notEqual(resStepFired.lane, "WEATHER_FRONT",
    "no same-step successor inside the calm window");
  // The feed recorded the front.
  const frontEv = chr.appends.find((e) => e.kind === "WORLD_FRONT");
  assert.ok(frontEv && frontEv.data.weather === p.weather);
});

test("front cooldown (worm#202): scheduled fronts stay spaced and the force seam bypasses the window", () => {
  const dir = createWorldDirector({ ledger: recordingLedger(), chron: recordingChronicle() });
  const ctx = () => ctxFor({ seed: 909091 });
  // Run until the first scheduled front fires.
  let front = null;
  for (let i = 0; i < 20000 && !front; i++) {
    const r = dir.step(ctx());
    if (r.fired && r.fired.lane === "WEATHER_FRONT") front = r.fired;
  }
  assert.ok(front, "a scheduled front eventually fires");
  // Step past expiry: the calm window arms on that tick.
  let resolved = null;
  for (let k = 0; k < front.durationTicks + 8 && !resolved; k++) {
    const r = dir.step(ctx());
    if (r.resolved) resolved = r.resolved;
  }
  assert.ok(resolved, "the front resolved on expiry");
  const snap0 = dir.snapshot();
  const windowTicks = snap0.frontCooldownTicks;
  assert.ok(windowTicks > 0 && windowTicks <= FRONT_COOLDOWN_MAX_TICKS,
    `expiry armed a drawn calm window (got ${windowTicks})`);
  // No scheduled front may fire inside the calm window.
  const cooldownEnd = snap0.clock + windowTicks;
  let firedDuringCalm = null;
  for (let i = 0; i < windowTicks - 1; i++) {
    const r = dir.step(ctx());
    if (r.fired && r.fired.lane === "WEATHER_FRONT") firedDuringCalm = r.fired;
  }
  assert.equal(firedDuringCalm, null, "no scheduled front inside the calm window");
  assert.equal(dir.snapshot().clock, cooldownEnd - 1, "stepped to the last tick of the window");
  // The force seam is an explicit operator action: it bypasses the window.
  dir.force("WEATHER_FRONT");
  const forced = dir.step(ctx());
  assert.ok(forced.fired && forced.fired.lane === "WEATHER_FRONT",
    "a forced front fires on demand inside a fresh window");
});

test("speed seam: dtTicks scales the clock; clamps bound pathological steps", () => {
  const slow = createWorldDirector({ ledger: recordingLedger(), chron: recordingChronicle() });
  const fast = createWorldDirector({ ledger: recordingLedger(), chron: recordingChronicle() });
  // Same seed, same step count: the 2× clock fires strictly more proposals
  // (gaps are capped at GAP_MAX_TICKS, so the fast run always crosses one
  // extra threshold inside the slow run's span).
  for (let i = 0; i < 6000; i++) {
    slow.step(ctxFor({ dtTicks: 1 }));
    fast.step(ctxFor({ dtTicks: 2 }));
  }
  assert.ok(fast.snapshot().count > slow.snapshot().count,
    "the speed multiplier fast-forwards the evolution clock");
  // Clamps: one pathological tick cannot fast-forward the whole schedule.
  const clamp = createWorldDirector({ ledger: recordingLedger(), chron: recordingChronicle() });
  clamp.step(ctxFor({ dtTicks: 1000 }));
  assert.equal(clamp.snapshot().clock, MAX_DT_TICKS);
  clamp.step(ctxFor({ dtTicks: -5 }));
  assert.equal(clamp.snapshot().clock, MAX_DT_TICKS, "negative dt never rewinds the clock");
  clamp.step(ctxFor()); // dtTicks defaults to 1
  assert.equal(clamp.snapshot().clock, MAX_DT_TICKS + 1);
});

test("world resync: a new seed resets the clock and resolves an active front; a theme hop does not", () => {
  const led = recordingLedger();
  const chr = recordingChronicle();
  const dir = createWorldDirector({ ledger: led, chron: chr });
  for (let i = 0; i < 3000; i++) dir.step(ctxFor());
  assert.ok(dir.snapshot().count >= 1, "world A evolved before the reseed");
  // Get a front active across the reseed: the forced one, or (if a scheduled
  // front already owns the slot) that one — either way the resync must
  // resolve it. WEATHER_FRONT is never gate-blocked here (no damage/coats).
  dir.force("WEATHER_FRONT");
  const frontStep = dir.step(ctxFor());
  const hadFront = dir.snapshot().activeFront;
  assert.ok(frontStep.fired || hadFront, "a front is active across the reseed");
  if (frontStep.fired) assert.equal(frontStep.fired.lane, "WEATHER_FRONT");
  // Reseed → the clock resets and the front resolves (weather restores).
  const res = dir.step(ctxFor({ seed: SEED + 77 }));
  assert.ok(res.resolved, "the active front resolved across the reseed");
  assert.equal(res.resolved.baseline, "CLEAR");
  const snapB = dir.snapshot();
  assert.equal(snapB.seed, SEED + 77);
  assert.ok(snapB.clock < 100, "fresh clock, not the old world's");
  assert.equal(snapB.count, 0);
  assert.equal(snapB.activeFront, null);
  // Theme hop on the same seed adapts without resetting the evolution.
  const clockBefore = snapB.clock;
  dir.step(ctxFor({ seed: SEED + 77, themeId: "GARDEN" }));
  assert.ok(dir.snapshot().clock > clockBefore, "the theme hop did not reset the clock");
});

test("graceful degradation: no blueprints / no ledger / garbage ctx never throw into the loop", () => {
  const led = recordingLedger();
  const chr = recordingChronicle();
  const dir = createWorldDirector({ ledger: led, chron: chr });
  // No blueprints: construct/mature never fire; weather still evolves.
  const bare = { ...CYBER, structures: [], landmarks: [] };
  dir.force("CONSTRUCT");
  const out = dir.step(ctxFor({ arch: bare }));
  assert.equal(out.fired, null);
  assert.match(out.skipped, /not actionable/);
  for (let i = 0; i < 5000; i++) dir.step(ctxFor({ arch: bare }));
  const snap = dir.snapshot();
  assert.ok(snap.count >= 1, "fronts still evolve a blueprint-less world");
  for (const p of snap.history) {
    assert.ok(p.lane === "WEATHER_FRONT" || p.lane === "REPAIR",
      `blueprint-less world fired ${p.lane}`);
  }
  assert.equal(led.appends.filter((m) => m.kind === "CONSTRUCT").length, 0,
    "no builds without blueprints");
  // No ledger: the clock ticks but nothing mutates.
  const orphan = createWorldDirector({});
  const o = orphan.step(ctxFor());
  assert.equal(o.fired, null);
  assert.equal(o.skipped, "ledger unavailable");
  // Garbage ctx never throws into the game loop.
  for (const bad of [null, undefined, {}, { seed: "x", focus: null, arch: null, dtTicks: NaN }]) {
    assert.doesNotThrow(() => dir.step(bad));
    assert.doesNotThrow(() => orphan.step(bad));
  }
});

test("feed rows: director kinds render as spatial director-tone entries", () => {
  const led = recordingLedger();
  const chr = recordingChronicle();
  const dir = createWorldDirector({ ledger: led, chron: chr });
  dir.force("CONSTRUCT");
  const out = dir.step(ctxFor());
  assert.ok(out.fired && out.fired.lane === "CONSTRUCT");
  const p = out.fired;
  const S = CYBER.slot;
  const ev = chr.appends.find((e) => e.kind === "WORLD_BUILD");
  assert.ok(ev, "WORLD_BUILD feed row recorded");
  assert.equal(ev.x, p.sx * S + (S >> 1), "feed row anchors at the slot centre");
  assert.equal(ev.y, p.sy * S + (S >> 1));
  assert.ok(ev.data.bp, "feed row carries the blueprint id");
  assert.equal(ev.data.district, p.district);
  // The pure feed mapper renders it: director tone, spatial, readable lore.
  const entries = buildFeedEntries(chr.events());
  const entry = entries.find((e) => e.kind === "WORLD_BUILD");
  assert.ok(entry);
  assert.equal(entry.label, FEED_META.WORLD_BUILD.label);
  assert.equal(entry.tone, "director");
  assert.equal(entry.readOnly, false, "director rows have world presence — not read-only");
  assert.equal(entry.spatial, true, "director rows focus the camera on click");
  assert.ok(entry.text.length > 0, "feed row has lore text");
  // Fronts record too.
  dir.force("WEATHER_FRONT");
  const out2 = dir.step(ctxFor());
  assert.ok(out2.fired && out2.fired.lane === "WEATHER_FRONT");
  const fev = chr.appends.find((e) => e.kind === "WORLD_FRONT");
  assert.ok(fev && fev.data.weather === out2.fired.weather);
});

test("snapshot: schedule state, district report, and the front gate are inspectable", () => {
  const led = recordingLedger();
  const chr = recordingChronicle();
  const dir = createWorldDirector({ ledger: led, chron: chr });
  preseedBuilds(led, CYBER, FDX, FDY, 3);
  dir.force("CONSTRUCT");
  dir.step(ctxFor());
  const snap = dir.snapshot();
  assert.equal(snap.seed, SEED);
  assert.ok(snap.clock >= 1);
  assert.ok(snap.nextInTicks >= 0);
  assert.equal(snap.count, 1);
  assert.equal(snap.skipped, 0);
  assert.equal(snap.pendingForce, null, "the force was consumed by the step");
  assert.deepEqual(snap.caps, {
    built: MAX_DISTRICT_BUILT, damaged: MAX_DISTRICT_DAMAGED, coated: MAX_DISTRICT_COATED,
  });
  assert.ok(snap.districts[FOCUS_DISTRICT], "district report includes the touched district");
  assert.ok(snap.districts[FOCUS_DISTRICT].built >= 3);
  const dirBuild = led.appends.find((m) => m.id.startsWith("wd-"));
  assert.ok(dirBuild && dirBuild.kind === "CONSTRUCT", "a director build landed");
  assert.equal(snap.history.length, 1);
  assert.equal(snap.history[0].district, districtKey(dirBuild.sx, dirBuild.sy));
  assert.ok(snap.frontGate, "front gate evaluated");
  assert.equal(typeof snap.frontGate.peakOk, "boolean");
  assert.ok(Object.keys(snap.districts).length <= DISTRICT_REPORT_CAP);
});

// ---- worm#217: front persistence across theme hops and ledger switches ----

test("resolveThemeHopWeather: CYBER(METEORS)→GARDEN→VOLCANO→CYBER restores the front", () => {
  const front = { weather: "METEORS" };
  // CYBER supports everything — the front is kept, not reset to the hint.
  assert.equal(resolveThemeHopWeather("CYBER", "METEORS", front, false), "METEORS");
  // worm#220: GARDEN now SUPPORTS METEORS (theme-native jade styling) — the
  // front stays METEORS across the hop instead of falling back to RAIN.
  assert.equal(resolveThemeHopWeather("GARDEN", "METEORS", front, false), "METEORS");
  // worm#221: VOLCANO now supports METEORS (crimson bolide) — the front
  // is kept across the hop, not reset to the hint.
  assert.equal(resolveThemeHopWeather("VOLCANO", "METEORS", front, false), "METEORS");
  // Back to CYBER while the front is live → METEORS restored.
  assert.equal(resolveThemeHopWeather("CYBER", "EMBERFALL", front, false), "METEORS");
});

test("resolveThemeHopWeather: supported hops keep the front, not the weatherHint", () => {
  // SNOW is supported by GARDEN whose hint is RAIN — the front wins.
  assert.equal(resolveThemeHopWeather("GARDEN", "RAIN", { weather: "SNOW" }, false), "SNOW");
  // FOG front into VOLCANO (supported) stays FOG, not the EMBERFALL hint.
  assert.equal(resolveThemeHopWeather("VOLCANO", "RAIN", { weather: "FOG" }, false), "FOG");
  // A manual pick the target supports wins over the front.
  assert.equal(resolveThemeHopWeather("GARDEN", "SNOW", { weather: "FOG" }, true), "SNOW");
  // A manual pick the target supports wins over the front. worm#220: GARDEN
  // now supports METEORS, so a manual METEORS pick beats a FOG front.
  assert.equal(resolveThemeHopWeather("GARDEN", "METEORS", { weather: "FOG" }, true), "METEORS");
  // No front: the pre-#217 rules apply unchanged — a supported current
  // weather with no manual pick still resolves to the theme's hint (GARDEN
  // → RAIN). worm#220 changes only the front/manual-pick paths above.
  assert.equal(resolveThemeHopWeather("VOLCANO", "RAIN", null, false), "EMBERFALL");
  assert.equal(resolveThemeHopWeather("GARDEN", "METEORS", null, false), "RAIN");
  assert.equal(resolveThemeHopWeather("GARDEN", "RAIN", null, true), "RAIN");
});

test("theme hop on the same seed keeps the live front ticking (worm#217)", () => {
  const dir = createWorldDirector({ ledger: recordingLedger(), chron: recordingChronicle() });
  dir.force("WEATHER_FRONT");
  const a = dir.step(ctxFor({ seed: SEED }));
  assert.ok(a.fired && a.fired.lane === "WEATHER_FRONT");
  const wA = a.fired.weather;
  // Theme hops on the SAME seed: the front is untouched (world = seed).
  dir.step(ctxFor({ seed: SEED, themeId: "GARDEN" }));
  dir.step(ctxFor({ seed: SEED, themeId: "VOLCANO" }));
  const snap = dir.snapshot();
  assert.ok(snap.activeFront && snap.activeFront.weather === wA,
    "the front survives theme hops on the same world");
});

test("per-ledger front persistence: a live front is restored on return (worm#217)", () => {
  const dir = createWorldDirector({ ledger: recordingLedger(), chron: recordingChronicle() });
  const A = SEED, B = SEED + 500;
  dir.force("WEATHER_FRONT");
  const a = dir.step(ctxFor({ seed: A, nowMs: BASE_MS }));
  assert.ok(a.fired && a.fired.lane === "WEATHER_FRONT");
  const wA = a.fired.weather;
  const durA = a.fired.durationTicks;
  // Hop to ledger B: A's front is remembered FOR A; B has no memory, so
  // the visible weather resolves to the leaving front's baseline. The
  // leaving resolution is NOT resync-flagged — it belongs to the old
  // ledger, so the caller's match guard stays in force (a manual pick on
  // display must survive; see the game-level contract in
  // weather-menu-sync.test.mjs).
  const hop = dir.step(ctxFor({ seed: B, nowMs: BASE_MS + 1000 }));
  assert.ok(hop.resolved, "leaving a live front resolves it on the incoming ledger");
  assert.equal(hop.resolved.weather, wA);
  assert.equal(hop.resolved.baseline, "CLEAR");
  assert.ok(!hop.resolved.resync, "the leaving resolution keeps the match guard (not resync-owned)");
  assert.equal(hop.restored, null);
  assert.equal(dir.snapshot().activeFront, null, "B runs with no front of its own");
  // Return to A while its front is still inside its duration → restored.
  const back = dir.step(ctxFor({ seed: A, nowMs: BASE_MS + 2000 }));
  assert.ok(back.restored, "A's live front is restored on return");
  assert.equal(back.restored.weather, wA);
  assert.equal(back.restored.baseline, "CLEAR");
  assert.equal(back.resolved, null);
  const snap = dir.snapshot();
  assert.equal(snap.activeFront.weather, wA);
  // The restored front keeps its REMAINING tick budget, not a fresh one.
  assert.ok(snap.activeFront.endsAt > 0 && snap.activeFront.endsAt <= durA,
    "the restored front carries its remaining duration");
});

test("per-ledger front persistence: returning after expiry resolves to baseline (worm#217)", () => {
  const dir = createWorldDirector({ ledger: recordingLedger(), chron: recordingChronicle() });
  const A = SEED, B = SEED + 501;
  dir.force("WEATHER_FRONT");
  const a = dir.step(ctxFor({ seed: A, nowMs: BASE_MS, tickMs: 100 }));
  const wA = a.fired.weather;
  const durA = a.fired.durationTicks;
  // Leave A (front remembered with endsAtMs = BASE_MS + durA*100).
  const hop = dir.step(ctxFor({ seed: B, nowMs: BASE_MS + 1000, tickMs: 100 }));
  assert.ok(hop.resolved, "leaving resolves A's front on B");
  // Return to A AFTER the front's wall-clock window elapsed → baseline.
  const back = dir.step(ctxFor({ seed: A, nowMs: BASE_MS + durA * 100 + 5000, tickMs: 100 }));
  assert.ok(back.resolved, "the expired remembered front resolves on return");
  assert.equal(back.resolved.weather, wA);
  assert.equal(back.resolved.baseline, "CLEAR");
  assert.equal(back.resolved.resync, true, "expired-while-away owns the boundary — caller restores unconditionally");
  assert.equal(back.restored, null);
  assert.equal(dir.snapshot().activeFront, null);
});

test("per-ledger front persistence: two ledgers keep independent fronts (worm#217)", () => {
  const dir = createWorldDirector({ ledger: recordingLedger(), chron: recordingChronicle() });
  const A = SEED, B = SEED + 502;
  dir.force("WEATHER_FRONT");
  const fa = dir.step(ctxFor({ seed: A, nowMs: BASE_MS }));
  const wA = fa.fired.weather;
  // Hop to B (A stashed, B clean), fire B's own front.
  dir.step(ctxFor({ seed: B, nowMs: BASE_MS + 500 }));
  dir.force("WEATHER_FRONT");
  const fb = dir.step(ctxFor({ seed: B, nowMs: BASE_MS + 600 }));
  assert.ok(fb.fired && fb.fired.lane === "WEATHER_FRONT");
  const wB = fb.fired.weather;
  // Hop back to A → A's front restored (not B's).
  const backA = dir.step(ctxFor({ seed: A, nowMs: BASE_MS + 1000 }));
  assert.ok(backA.restored && backA.restored.weather === wA, "A's own front returns");
  // Hop to B again → B's own front restored (not A's).
  const backB = dir.step(ctxFor({ seed: B, nowMs: BASE_MS + 1100 }));
  assert.ok(backB.restored && backB.restored.weather === wB, "B's own front returns");
});