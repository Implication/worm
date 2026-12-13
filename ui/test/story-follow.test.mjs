// Event-motivated follow contract tests (worm#125, A6).
//
// Issue work items under test:
//  1. "Read live local resident and weather events only; verify coordinates
//     and generation. Reject history hydration, unlocated infrastructure
//     events and stale actors."
//  2. "Use a bounded, expiring queue with deduplication and cooldown. Finish
//     the current hold, then favor an available subject; no starvation of
//     quiet wides. Clear on world switch and replay seek."
//  3. "Respect manual takeover, reduced motion and feed focus. No extra
//     polling or new simulation timers."
//
// Acceptance evidence encoded here (queue side — the camera side lives in
// ui/test/story-motivation.test.mjs and the headless e2e):
//  - Inject duplicate events, a burst and stale/hydrated/off-world offers:
//    assert bounded memory (cap + eviction), dedup, expiry and the cooldown
//    between grants (no interrupt spam).
//  - Favor an available subject; never grant an unavailable one; fence stale
//    world generations; clear on world switch / replay seek.
//
// The module under test is pure and DOM-free: the clock is injected per call,
// so every scenario replays exactly. World knowledge (the streamed window,
// live cast membership) belongs to the renderer — it reaches this module as
// the `subjects` availability list and the `worldKey` fence.
import test from "node:test";
import assert from "node:assert/strict";
import {
  createStoryFollow,
  STORY_KIND,
  STORY_LIMITS,
} from "../src/story-follow.js";

const T0 = 1000; // fake clock origin (ms)
const WK = "1337|CYBER|1"; // world key: seed|theme|sandbox

/** A live resident milestone offer (sandbox cast, cell coords). */
function resOffer(over = {}) {
  return {
    kind: STORY_KIND.RESIDENT,
    residentId: 2,
    name: "The Ash Broker",
    archetype: "VILLAIN",
    milestone: "SHELTERED",
    x: 10,
    y: 20,
    worldKey: WK,
    ...over,
  };
}

/** A live weather-front offer (director front anchor, cell coords). */
function wxOffer(over = {}) {
  return {
    kind: STORY_KIND.WEATHER,
    weather: "HURRICANE",
    peak: true,
    x: 30,
    y: -12,
    worldKey: WK,
    ...over,
  };
}

const SUBJ_R2 = "story:resident:2";
const SUBJ_R3 = "story:resident:3";
const SUBJ_WX = "story:weather:HURRICANE";

// ---- acceptance / shape -----------------------------------------------------

test("accepts a live resident milestone as a frozen value copy", () => {
  const sf = createStoryFollow();
  assert.equal(sf.offer(resOffer(), T0), true);
  assert.equal(sf.pending, 1);
  const snap = sf.snapshot();
  assert.equal(snap.queued.length, 1);
  const e = snap.queued[0];
  assert.equal(e.id, SUBJ_R2);
  assert.equal(e.kind, STORY_KIND.RESIDENT);
  assert.equal(e.milestone, "SHELTERED");
  assert.equal(e.x, 10);
  assert.equal(e.y, 20);
  assert.equal(e.worldKey, WK);
  assert.equal(e.offeredAt, T0);
  assert.equal(e.expiresAt, T0 + STORY_LIMITS.ttlMs);
  assert.ok(Object.isFrozen(e), "entry must be a frozen value copy");
  // Value copies: mutating the snapshot's array must not touch the queue.
  snap.queued.push("x");
  assert.equal(sf.pending, 1);
});

test("accepts a live weather front offer", () => {
  const sf = createStoryFollow();
  assert.equal(sf.offer(wxOffer(), T0), true);
  const e = sf.snapshot().queued[0];
  assert.equal(e.id, SUBJ_WX);
  assert.equal(e.kind, STORY_KIND.WEATHER);
  assert.equal(e.weather, "HURRICANE");
  assert.equal(e.peak, true);
});

// ---- rejection: unlocated / malformed / hydrated -----------------------------

test("rejects unlocated and malformed events (infrastructure-shaped)", () => {
  const sf = createStoryFollow();
  // Missing / non-finite / non-numeric coordinates — an event without a world
  // presence (GitOps-shaped) can never motivate a shot.
  assert.equal(sf.offer(resOffer({ x: undefined }), T0), false);
  assert.equal(sf.offer(resOffer({ y: NaN }), T0), false);
  assert.equal(sf.offer(resOffer({ x: "10" }), T0), false);
  assert.equal(sf.offer(wxOffer({ x: null }), T0), false);
  // Unknown kind.
  assert.equal(sf.offer({ kind: "gitops", x: 1, y: 2, worldKey: WK }, T0), false);
  // Resident without an actor id / weather without a front id.
  assert.equal(sf.offer(resOffer({ residentId: undefined }), T0), false);
  assert.equal(sf.offer(resOffer({ residentId: "2" }), T0), false);
  assert.equal(sf.offer(wxOffer({ weather: "" }), T0), false);
  // Non-object event / non-finite clock.
  assert.equal(sf.offer(null, T0), false);
  assert.equal(sf.offer(resOffer(), NaN), false);
  assert.equal(sf.pending, 0, "nothing malformed may reach the queue");
  assert.ok(sf.snapshot().rejected >= 9);
});

test("rejects history hydration by timestamp age", () => {
  const sf = createStoryFollow();
  const old = T0 - (STORY_LIMITS.maxAgeMs + 1);
  assert.equal(sf.offer(resOffer({ ts: old }), T0), false, "hydrated history is stale");
  const fresh = T0 - Math.floor(STORY_LIMITS.maxAgeMs / 2);
  assert.equal(sf.offer(resOffer({ ts: fresh }), T0), true, "a live event within the age window passes");
});

// ---- deduplication ------------------------------------------------------------

test("deduplicates the same subject while it is queued or recent", () => {
  const sf = createStoryFollow();
  assert.equal(sf.offer(resOffer(), T0), true);
  assert.equal(sf.offer(resOffer(), T0 + 1), false, "duplicate while queued");
  assert.equal(sf.pending, 1);
  // Grant it, then re-offer inside the dedup window: still collapsed.
  const g = sf.motivation(T0 + 2, { worldKey: WK, subjects: [SUBJ_R2] });
  assert.ok(g);
  assert.equal(sf.offer(resOffer(), T0 + 3), false, "duplicate after grant inside dedup window");
  // After the dedup window the same subject may queue again (a new story).
  assert.equal(sf.offer(resOffer(), T0 + STORY_LIMITS.dedupMs + 4), true);
  assert.ok(sf.snapshot().deduped >= 2);
});

test("a different milestone of the same subject is still deduped (one story per subject)", () => {
  const sf = createStoryFollow();
  assert.equal(sf.offer(resOffer({ milestone: "ARRIVED" }), T0), true);
  assert.equal(sf.offer(resOffer({ milestone: "VISITED" }), T0 + 5), false);
  assert.equal(sf.pending, 1);
  assert.equal(sf.snapshot().queued[0].milestone, "ARRIVED");
});

// ---- bounded memory under bursts ----------------------------------------------

test("bounds memory under a burst: cap holds, oldest evicted", () => {
  const sf = createStoryFollow();
  const cap = STORY_LIMITS.queueCap;
  const n = cap + 22;
  for (let i = 0; i < n; i++) {
    assert.equal(sf.offer(resOffer({ residentId: i, x: i, y: i }), T0 + i), true);
  }
  const snap = sf.snapshot();
  assert.ok(snap.queued.length <= cap, `queue must stay bounded (got ${snap.queued.length})`);
  assert.equal(snap.queued.length, cap);
  assert.equal(snap.evicted, n - cap, "overflow evicts the oldest entries");
  // The newest stories survive (FIFO eviction keeps the queue fresh).
  assert.equal(snap.queued[snap.queued.length - 1].id, `story:resident:${n - 1}`);
});

// ---- expiry ---------------------------------------------------------------------

test("expires entries past their TTL — never grants a stale story", () => {
  const sf = createStoryFollow();
  sf.offer(resOffer(), T0);
  const ttl = STORY_LIMITS.ttlMs;
  assert.ok(sf.motivation(T0 + ttl - 1, { worldKey: WK, subjects: [SUBJ_R2] }));
  // A fresh queue entry expires instead of being granted late.
  sf.offer(resOffer({ residentId: 3 }), T0 + ttl);
  const late = sf.motivation(T0 + 2 * ttl, { worldKey: WK, subjects: [SUBJ_R3] });
  assert.equal(late, null, "an expired entry is never granted");
  assert.ok(sf.snapshot().expired >= 1);
});

// ---- cooldown (no interrupt spam) ------------------------------------------------

test("cooldown gates grants: one motivated shot per window", () => {
  const sf = createStoryFollow();
  sf.offer(resOffer({ residentId: 2 }), T0);
  sf.offer(resOffer({ residentId: 3 }), T0 + 1);
  const g1 = sf.motivation(T0 + 2, { worldKey: WK, subjects: [SUBJ_R2, SUBJ_R3] });
  assert.ok(g1);
  assert.equal(sf.motivation(T0 + 3, { worldKey: WK, subjects: [SUBJ_R2, SUBJ_R3] }), null,
    "a second grant inside the cooldown window is spam");
  const g2 = sf.motivation(T0 + STORY_LIMITS.cooldownMs + 4, { worldKey: WK, subjects: [SUBJ_R2, SUBJ_R3] });
  assert.ok(g2, "after the cooldown the next story may motivate");
  assert.equal(g2.id, SUBJ_R3);
});

test("release refunds the cooldown (an un-filmable grant is not a motivation)", () => {
  const sf = createStoryFollow();
  sf.offer(wxOffer(), T0);
  sf.offer(resOffer({ residentId: 3 }), T0 + 1);
  const g1 = sf.motivation(T0 + 2, { worldKey: WK, subjects: [SUBJ_WX, SUBJ_R3] });
  assert.equal(g1.id, SUBJ_WX);
  // The renderer found the storm off-window (or otherwise un-filmable): the
  // grant is released and must not eat the motivation budget.
  sf.release(T0 + 3);
  const g2 = sf.motivation(T0 + 4, { worldKey: WK, subjects: [SUBJ_R3] });
  assert.ok(g2, "a released grant frees the next story immediately");
  assert.equal(g2.id, SUBJ_R3);
  assert.ok(sf.snapshot().released === 1);
});

// ---- availability + world fencing -------------------------------------------------

test("favors an available subject; never grants an unavailable one", () => {
  const sf = createStoryFollow();
  sf.offer(resOffer({ residentId: 2 }), T0); // queued first (FIFO) …
  sf.offer(resOffer({ residentId: 3 }), T0 + 1); // … but unavailable
  const g = sf.motivation(T0 + 2, { worldKey: WK, subjects: [SUBJ_R3] });
  assert.ok(g, "the available later story is granted");
  assert.equal(g.id, SUBJ_R3);
  // Nothing available ⇒ nothing granted (quiet wides keep the schedule).
  const sf2 = createStoryFollow();
  sf2.offer(resOffer(), T0);
  assert.equal(sf2.motivation(T0 + 1, { worldKey: WK, subjects: [] }), null);
  assert.equal(sf2.motivation(T0 + 1, { worldKey: WK }), null, "missing subjects list grants nothing");
});

test("fences stale world generations: entries from another world are never granted", () => {
  const sf = createStoryFollow();
  sf.offer(resOffer({ worldKey: "1337|CYBER|1" }), T0);
  // Theme hop / reseed / sandbox toggle ⇒ a different world key.
  assert.equal(sf.motivation(T0 + 1, { worldKey: "9001|GARDEN|1", subjects: [SUBJ_R2] }), null);
  assert.ok(sf.snapshot().stale >= 1, "the stale entry is pruned, not granted");
  assert.equal(sf.pending, 0);
});

test("clear empties the queue and the dedup memory (world switch / replay seek)", () => {
  const sf = createStoryFollow();
  sf.offer(resOffer(), T0);
  assert.equal(sf.clear(T0 + 1, "world-switch"), true);
  assert.equal(sf.pending, 0);
  assert.equal(sf.snapshot().lastClear.reason, "world-switch");
  // Dedup memory went with it: the same subject may offer again immediately.
  assert.equal(sf.offer(resOffer(), T0 + 2), true);
  // Clearing an already-empty queue is a harmless no-op result.
  sf.clear(T0 + 3, "replay-seek");
  assert.equal(sf.pending, 0);
});

// ---- limits + purity -----------------------------------------------------------------

test("finite numeric limit overrides apply; non-finite are ignored", () => {
  const sf = createStoryFollow({ queueCap: 2, ttlMs: 5000, cooldownMs: 1000 });
  assert.equal(createStoryFollow({ queueCap: NaN }).snapshot().queued.length, 0);
  sf.offer(resOffer({ residentId: 1 }), T0);
  sf.offer(resOffer({ residentId: 2 }), T0 + 1);
  sf.offer(resOffer({ residentId: 3 }), T0 + 2);
  assert.equal(sf.pending, 2, "the override cap holds");
  // Expiry uses the overridden TTL.
  const sf2 = createStoryFollow({ ttlMs: 5000 });
  sf2.offer(resOffer(), T0);
  assert.equal(sf2.motivation(T0 + 6000, { worldKey: WK, subjects: [SUBJ_R2] }), null);
});

test("snapshot is frozen and counters never go negative", () => {
  const sf = createStoryFollow();
  const snap = sf.snapshot();
  assert.ok(Object.isFrozen(snap));
  for (const k of ["granted", "deduped", "expired", "stale", "evicted", "released", "rejected"]) {
    assert.ok(Number.isFinite(snap[k]) && snap[k] >= 0, `${k} must be a non-negative finite counter`);
  }
});