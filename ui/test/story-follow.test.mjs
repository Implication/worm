// Event-motivated follow contract tests (worm#125, A6).
//
// Weather-front story queue contract (resident-worm follow is intentionally
// disabled so Observe mode never chases floating resident voxel boxes):
//  - Reject unlocated/malformed events, history hydration, and resident offers.
//  - Bounded, expiring queue with deduplication and cooldown.
//  - Favor an available subject; never grant an unavailable one; fence stale
//    world generations; clear on world switch / replay seek.
import test from "node:test";
import assert from "node:assert/strict";
import {
  createStoryFollow,
  STORY_KIND,
  STORY_LIMITS,
} from "../src/story-follow.js";

const T0 = 1000; // fake clock origin (ms)
const WK = "1337|CYBER|1"; // world key: seed|theme|sandbox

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

const SUBJ_HURR = "story:weather:HURRICANE";
const SUBJ_BLIZ = "story:weather:BLIZZARD";

// ---- acceptance / shape -----------------------------------------------------

test("accepts a live weather front offer as a frozen value copy", () => {
  const sf = createStoryFollow();
  assert.equal(sf.offer(wxOffer(), T0), true);
  assert.equal(sf.pending, 1);
  const snap = sf.snapshot();
  assert.equal(snap.queued.length, 1);
  const e = snap.queued[0];
  assert.equal(e.id, SUBJ_HURR);
  assert.equal(e.kind, STORY_KIND.WEATHER);
  assert.equal(e.weather, "HURRICANE");
  assert.equal(e.peak, true);
  assert.equal(e.x, 30);
  assert.equal(e.y, -12);
  assert.equal(e.worldKey, WK);
  assert.equal(e.offeredAt, T0);
  assert.equal(e.expiresAt, T0 + STORY_LIMITS.ttlMs);
  assert.ok(Object.isFrozen(e), "entry must be a frozen value copy");
  // Value copies: mutating the snapshot's array must not touch the queue.
  snap.queued.push("x");
  assert.equal(sf.pending, 1);
});

// ---- rejection: resident / unlocated / malformed / hydrated -----------------

test("rejects resident offers, unlocated and malformed events", () => {
  const sf = createStoryFollow();
  // Resident-worm follow is disabled so Observe never chases floating boxes.
  assert.equal(sf.offer({ kind: "resident", residentId: 2, x: 10, y: 20, worldKey: WK }, T0), false);
  // Missing / non-finite / non-numeric coordinates.
  assert.equal(sf.offer(wxOffer({ x: undefined }), T0), false);
  assert.equal(sf.offer(wxOffer({ y: NaN }), T0), false);
  assert.equal(sf.offer(wxOffer({ x: "30" }), T0), false);
  assert.equal(sf.offer(wxOffer({ x: null }), T0), false);
  // Unknown kind.
  assert.equal(sf.offer({ kind: "gitops", x: 1, y: 2, worldKey: WK }, T0), false);
  // Weather without a front id.
  assert.equal(sf.offer(wxOffer({ weather: "" }), T0), false);
  // Non-object event / non-finite clock.
  assert.equal(sf.offer(null, T0), false);
  assert.equal(sf.offer(wxOffer(), NaN), false);
  assert.equal(sf.pending, 0, "nothing malformed or disabled may reach the queue");
  assert.ok(sf.snapshot().rejected >= 9);
});

test("rejects history hydration by timestamp age", () => {
  const sf = createStoryFollow();
  const old = T0 - (STORY_LIMITS.maxAgeMs + 1);
  assert.equal(sf.offer(wxOffer({ ts: old }), T0), false, "hydrated history is stale");
  const fresh = T0 - Math.floor(STORY_LIMITS.maxAgeMs / 2);
  assert.equal(sf.offer(wxOffer({ ts: fresh }), T0), true, "a live event within the age window passes");
});

// ---- deduplication ------------------------------------------------------------

test("deduplicates the same subject while it is queued or recent", () => {
  const sf = createStoryFollow();
  assert.equal(sf.offer(wxOffer(), T0), true);
  assert.equal(sf.offer(wxOffer(), T0 + 1), false, "duplicate while queued");
  assert.equal(sf.pending, 1);
  // Grant it, then re-offer inside the dedup window: still collapsed.
  const g = sf.motivation(T0 + 2, { worldKey: WK, subjects: [SUBJ_HURR] });
  assert.ok(g);
  assert.equal(sf.offer(wxOffer(), T0 + 3), false, "duplicate after grant inside dedup window");
  // After the dedup window the same subject may queue again (a new story).
  assert.equal(sf.offer(wxOffer(), T0 + STORY_LIMITS.dedupMs + 4), true);
  assert.ok(sf.snapshot().deduped >= 2);
});

// ---- bounded memory under bursts ----------------------------------------------

test("bounds memory under a burst: cap holds, oldest evicted", () => {
  const sf = createStoryFollow();
  const cap = STORY_LIMITS.queueCap;
  const n = cap + 22;
  for (let i = 0; i < n; i++) {
    assert.equal(sf.offer(wxOffer({ weather: `STORM_${i}`, x: i, y: i }), T0 + i), true);
  }
  const snap = sf.snapshot();
  assert.ok(snap.queued.length <= cap, `queue must stay bounded (got ${snap.queued.length})`);
  assert.equal(snap.queued.length, cap);
  assert.equal(snap.evicted, n - cap, "overflow evicts the oldest entries");
  // The newest stories survive (FIFO eviction keeps the queue fresh).
  assert.equal(snap.queued[snap.queued.length - 1].id, `story:weather:STORM_${n - 1}`);
});

// ---- expiry ---------------------------------------------------------------------

test("expires entries past their TTL — never grants a stale story", () => {
  const sf = createStoryFollow();
  sf.offer(wxOffer(), T0);
  const ttl = STORY_LIMITS.ttlMs;
  assert.ok(sf.motivation(T0 + ttl - 1, { worldKey: WK, subjects: [SUBJ_HURR] }));
  // A fresh queue entry expires instead of being granted late.
  sf.offer(wxOffer({ weather: "BLIZZARD" }), T0 + ttl);
  const late = sf.motivation(T0 + 2 * ttl, { worldKey: WK, subjects: [SUBJ_BLIZ] });
  assert.equal(late, null, "an expired entry is never granted");
  assert.ok(sf.snapshot().expired >= 1);
});

// ---- cooldown (no interrupt spam) ------------------------------------------------

test("cooldown gates grants: one motivated shot per window", () => {
  const sf = createStoryFollow();
  sf.offer(wxOffer({ weather: "HURRICANE" }), T0);
  sf.offer(wxOffer({ weather: "BLIZZARD" }), T0 + 1);
  const g1 = sf.motivation(T0 + 2, { worldKey: WK, subjects: [SUBJ_HURR, SUBJ_BLIZ] });
  assert.ok(g1);
  assert.equal(sf.motivation(T0 + 3, { worldKey: WK, subjects: [SUBJ_HURR, SUBJ_BLIZ] }), null,
    "a second grant inside the cooldown window is spam");
  const g2 = sf.motivation(T0 + STORY_LIMITS.cooldownMs + 4, { worldKey: WK, subjects: [SUBJ_HURR, SUBJ_BLIZ] });
  assert.ok(g2, "after the cooldown the next story may motivate");
  assert.equal(g2.id, SUBJ_BLIZ);
});

test("release refunds the cooldown (an un-filmable grant is not a motivation)", () => {
  const sf = createStoryFollow();
  sf.offer(wxOffer({ weather: "HURRICANE" }), T0);
  sf.offer(wxOffer({ weather: "BLIZZARD" }), T0 + 1);
  const g1 = sf.motivation(T0 + 2, { worldKey: WK, subjects: [SUBJ_HURR, SUBJ_BLIZ] });
  assert.equal(g1.id, SUBJ_HURR);
  // The renderer found the storm off-window (or otherwise un-filmable): the
  // grant is released and must not eat the motivation budget.
  sf.release(T0 + 3);
  const g2 = sf.motivation(T0 + 4, { worldKey: WK, subjects: [SUBJ_BLIZ] });
  assert.ok(g2, "a released grant frees the next story immediately");
  assert.equal(g2.id, SUBJ_BLIZ);
  assert.ok(sf.snapshot().released === 1);
});

// ---- availability + world fencing -------------------------------------------------

test("favors an available subject; never grants an unavailable one", () => {
  const sf = createStoryFollow();
  sf.offer(wxOffer({ weather: "HURRICANE" }), T0); // queued first (FIFO) …
  sf.offer(wxOffer({ weather: "BLIZZARD" }), T0 + 1); // … only BLIZZARD is live
  const g = sf.motivation(T0 + 2, { worldKey: WK, subjects: [SUBJ_BLIZ] });
  assert.ok(g, "the available later story is granted");
  assert.equal(g.id, SUBJ_BLIZ);
  // Nothing available ⇒ nothing granted (quiet wides keep the schedule).
  const sf2 = createStoryFollow();
  sf2.offer(wxOffer(), T0);
  assert.equal(sf2.motivation(T0 + 1, { worldKey: WK, subjects: [] }), null);
  assert.equal(sf2.motivation(T0 + 1, { worldKey: WK }), null, "missing subjects list grants nothing");
});

test("fences stale world generations: entries from another world are never granted", () => {
  const sf = createStoryFollow();
  sf.offer(wxOffer({ worldKey: "1337|CYBER|1" }), T0);
  // Theme hop / reseed / sandbox toggle ⇒ a different world key.
  assert.equal(sf.motivation(T0 + 1, { worldKey: "9001|GARDEN|1", subjects: [SUBJ_HURR] }), null);
  assert.ok(sf.snapshot().stale >= 1, "the stale entry is pruned, not granted");
  assert.equal(sf.pending, 0);
});

test("clear empties the queue and the dedup memory (world switch / replay seek)", () => {
  const sf = createStoryFollow();
  sf.offer(wxOffer(), T0);
  assert.equal(sf.clear(T0 + 1, "world-switch"), true);
  assert.equal(sf.pending, 0);
  assert.equal(sf.snapshot().lastClear.reason, "world-switch");
  // Dedup memory went with it: the same subject may offer again immediately.
  assert.equal(sf.offer(wxOffer(), T0 + 2), true);
  // Clearing an already-empty queue is a harmless no-op result.
  sf.clear(T0 + 3, "replay-seek");
  assert.equal(sf.pending, 0);
});

// ---- limits + purity -----------------------------------------------------------------

test("finite numeric limit overrides apply; non-finite are ignored", () => {
  const sf = createStoryFollow({ queueCap: 2, ttlMs: 5000, cooldownMs: 1000 });
  assert.equal(createStoryFollow({ queueCap: NaN }).snapshot().queued.length, 0);
  sf.offer(wxOffer({ weather: "S1" }), T0);
  sf.offer(wxOffer({ weather: "S2" }), T0 + 1);
  sf.offer(wxOffer({ weather: "S3" }), T0 + 2);
  assert.equal(sf.pending, 2, "the override cap holds");
  // Expiry uses the overridden TTL.
  const sf2 = createStoryFollow({ ttlMs: 5000 });
  sf2.offer(wxOffer(), T0);
  assert.equal(sf2.motivation(T0 + 6000, { worldKey: WK, subjects: [SUBJ_HURR] }), null);
});

test("snapshot is frozen and counters never go negative", () => {
  const sf = createStoryFollow();
  const snap = sf.snapshot();
  assert.ok(Object.isFrozen(snap));
  for (const k of ["granted", "deduped", "expired", "stale", "evicted", "released", "rejected"]) {
    assert.ok(Number.isFinite(snap[k]) && snap[k] >= 0, `${k} must be a non-negative finite counter`);
  }
});
