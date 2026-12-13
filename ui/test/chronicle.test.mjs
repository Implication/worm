// The World Scribe (worm#66): chronicle event store, deterministic overlay
// layering, terrain integration, chunk-stream invalidation, and the GitOps
// bake script. Acceptance criterion under test: same seed + same chronicle ⇒
// same world.
import test from "node:test";
import assert from "node:assert/strict";
import {
  CHRONICLE_KINDS, OV, OV_NAME,
  TRAIL_PATH_CAP, CHRONICLE_KEY,
  hashCell, makeEvent, buildOverlayIndex, overlayOf, loreFor,
  crashRadius, appendTrailSample, interpolateTrail, crashIntensity,
  createChronicle,
} from "../src/chronicle.js";
import {
  cellAt, cellSolid, cellBlocked, propAt, phasingSegments,
  createChunkStream, CHUNK, SAFE_RADIUS, hashCell as sandboxHashCell,
} from "../src/sandbox.js";
import { GITOPS_CHRONICLE, GITOPS_BRANCH } from "../src/chronicle-gitops.js";
import {
  hashNum, prAnchor, prToEvent, commitToEvent, commitAnchor, strHash, resolveBranch, renderModule,
} from "../scripts/bake-gitops-chronicle.mjs";
import { landmarkOutcomeAnchor } from "../src/landmark-view.js";

// In-memory localStorage shim (feature-detected storage injection — the
// stuck-guard test pattern).
function memStorage(seedRaw) {
  const m = new Map();
  if (seedRaw !== undefined) m.set(CHRONICLE_KEY, seedRaw);
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    _map: m,
  };
}

function ev(kind, x, y, data, opts) {
  const e = makeEvent(kind, x, y, data, opts);
  assert.ok(e, `event should build: ${kind} ${x},${y}`);
  return e;
}

// ---------------------------------------------------------------------------
// Event vocabulary + normalization
// ---------------------------------------------------------------------------

test("makeEvent rejects unknown kinds and non-finite coords", () => {
  assert.equal(makeEvent("NOPE", 1, 2, {}), null);
  assert.equal(makeEvent("CRASH_SITE", NaN, 0, {}), null);
  assert.equal(makeEvent("CRASH_SITE", 0, Infinity, {}), null);
});

test("makeEvent sanitizes payloads per kind", () => {
  const crash = makeEvent("CRASH_SITE", 10.7, -3.2, { intensity: 5, score: -4, length: 2.9 });
  assert.equal(crash.x, 10); // floored to int
  assert.equal(crash.y, -4); // floor(-3.2) — consistent for negative anchors
  assert.equal(crash.data.intensity, 1); // clamped 0..1
  assert.equal(crash.data.score, 0);
  assert.equal(crash.data.length, 2);
  const hs = makeEvent("HIGH_SCORE", 1, 1, { score: 90, trail: Array.from({ length: 400 }, (_, i) => ({ x: i, y: 0 })) });
  assert.equal(hs.data.trail.length, TRAIL_PATH_CAP); // bounded
  const bad = makeEvent("HIGH_SCORE", 1, 1, { trail: [null, { x: "a", y: 0 }, { x: 2, y: 3 }] });
  assert.deepEqual(bad.data.trail, [{ x: 2, y: 3 }]); // junk cells dropped
});

test("makeEvent sanitizes the World Journal payload (worm#112)", () => {
  const j = makeEvent("WORLD_JOURNAL", 12, -3, {
    resident: "Vex of the Short Cut",
    archetype: "VILLAIN",
    text: "The rain slicks my construct; Meridian idles like a statue.",
    source: "llm",
    extra: "dropped",
  });
  assert.ok(j);
  assert.equal(j.kind, "WORLD_JOURNAL");
  assert.equal(j.data.resident, "Vex of the Short Cut");
  assert.equal(j.data.archetype, "VILLAIN");
  assert.equal(j.data.text, "The rain slicks my construct; Meridian idles like a statue.");
  assert.equal(j.data.source, "llm");
  assert.equal(j.data.extra, undefined); // unknown payload keys dropped
  // Oversized text is capped; missing fields degrade to empty strings.
  const capped = makeEvent("WORLD_JOURNAL", 0, 0, { text: "x".repeat(400) });
  assert.equal(capped.data.text.length, 240);
  const bare = makeEvent("WORLD_JOURNAL", 0, 0, {});
  assert.equal(bare.data.resident, "");
  assert.equal(bare.data.text, "");
  // Lore names the author and carries the entry.
  const lore = loreFor(j);
  assert.ok(lore.includes("Vex of the Short Cut"));
  assert.ok(lore.includes("rain slicks"));
});

test("committed GitOps seed is valid read-only HEAD-branch history", () => {
  assert.ok(Array.isArray(GITOPS_CHRONICLE) && GITOPS_CHRONICLE.length > 0, "seed baked");
  const ids = new Set();
  let prs = 0, commits = 0;
  for (const e of GITOPS_CHRONICLE) {
    assert.ok(!ids.has(e.id), `unique id ${e.id}`);
    ids.add(e.id);
    if (e.kind === "MERGED_PR") {
      prs++;
      assert.match(e.id, /^gitops-pr-\d+$/);
      assert.ok(e.data.pr > 0 && e.data.title, "PR metadata present");
    } else if (e.kind === "GITOPS_COMMIT") {
      commits++;
      assert.match(e.id, /^gitops-commit-[0-9a-f]{12}$/);
      assert.ok(e.data.sha && e.data.message !== undefined, "commit metadata present");
      assert.equal(e.data.branch, GITOPS_BRANCH, "commit carries the scoped branch");
    } else {
      assert.fail(`unexpected gitops kind ${e.kind}`);
    }
    // Anchors live outside the spawn zone (the feed may still point a camera).
    const r = Math.hypot(e.x, e.y);
    assert.ok(r >= 16 && r <= 64, `anchor outside safe zone: ${e.x},${e.y} r=${r.toFixed(1)}`);
  }
  assert.ok(prs + commits === GITOPS_CHRONICLE.length, "every seed entry is a known kind");
  // Canonical order in the baked file (stable diffs): PRs ascending, then
  // commits newest-first. A feature-branch bake may legitimately carry
  // commits only (nothing merged into it yet); main must carry both.
  const prNums = GITOPS_CHRONICLE.filter((e) => e.kind === "MERGED_PR").map((e) => e.data.pr);
  assert.deepEqual(prNums, [...prNums].sort((a, b) => a - b));
  if (GITOPS_BRANCH === "main") {
    assert.ok(prs > 0, "main bake carries PR history");
    assert.ok(commits > 0, "main bake carries commit history");
  }
});

// ---------------------------------------------------------------------------
// Chronicle store
// ---------------------------------------------------------------------------

test("store appends, dedupes by id, caps, persists, clears", () => {
  const storage = memStorage();
  const chron = createChronicle({ storage, capacity: 4, seedEvents: [ev("MERGED_PR", 30, 30, { pr: 1, title: "t", author: "a", mergedAt: 1, lore: "L" })] });
  assert.equal(chron.stats().gitops, 1);
  const a = chron.append(ev("CRASH_SITE", 20, 20, { intensity: 0.5 }));
  assert.ok(a && a.seq === 1);
  assert.equal(chron.append(ev("CRASH_SITE", 21, 21, { intensity: 0.5 }, { id: a.id })), null); // dedupe
  assert.equal(chron.append(null), null);
  assert.equal(chron.append(makeEvent("BOGUS", 1, 1, {})), null);
  for (let i = 0; i < 5; i++) chron.append(ev("CRASH_SITE", 40 + i, 40, { intensity: 0.2 }));
  const s = chron.stats();
  assert.equal(s.local, 4);            // capacity evicted the oldest
  assert.equal(s.gitops, 1);           // seed never evicted
  assert.equal(s.total, 5);
  assert.equal(s.byKind.CRASH_SITE, 4);
  // Persistence: a fresh store over the same blob sees the same local events.
  const again = createChronicle({ storage, capacity: 4 });
  assert.equal(again.stats().local, 4);
  assert.equal(again.stats().gitops, 0); // seed is injected, not persisted
  // Corrupt blob degrades to empty, never throws.
  const corrupt = createChronicle({ storage: memStorage("{not json") });
  assert.equal(corrupt.stats().local, 0);
  // Clear drops local, keeps gitops.
  const cleared = chron.clear();
  assert.equal(cleared, 4);
  assert.equal(chron.stats().local, 0);
  assert.equal(chron.stats().gitops, 1);
});

test("store survives storage failures (quota/private mode)", () => {
  const hostile = {
    getItem() { throw new Error("denied"); },
    setItem() { throw new Error("quota"); },
  };
  const chron = createChronicle({ storage: hostile });
  const a = chron.append(ev("CRASH_SITE", 12, 12, { intensity: 0.4 }));
  assert.ok(a); // in-memory append still works
  assert.equal(chron.stats().local, 1);
});

test("master toggle gates appends + overlay reads and bumps rev", () => {
  const chron = createChronicle({
    storage: memStorage(),
    seedEvents: [ev("HIGH_SCORE", 30, 30, { score: 5, trail: [{ x: 30, y: 30 }, { x: 31, y: 30 }] })],
  });
  assert.equal(chron.isEnabled(), true);
  chron.append(ev("HIGH_SCORE", 20, 20, { score: 10, trail: [{ x: 20, y: 20 }, { x: 21, y: 20 }] }));
  assert.ok(chron.overlayOf(20, 20), "boulevard visible while ON");
  const revOn = chron.rev();
  assert.equal(chron.setEnabled(false), false);
  assert.ok(chron.rev() > revOn, "rev bumped — chunk caches invalidate");
  assert.equal(chron.append(ev("HIGH_SCORE", 21, 21, { score: 1, trail: [{ x: 21, y: 21 }] })), null);
  assert.equal(chron.stats().local, 1, "stored events survive, nothing new records");
  assert.equal(chron.overlayOf(20, 20), null, "overlay reads gated while OFF");
  assert.equal(chron.setEnabled(true), true);
  assert.ok(chron.overlayOf(20, 20), "layers back in after re-enable");
  assert.equal(chron.stats().enabled, true);
});

test("created-disabled chronicle records nothing and reads no overlays", () => {
  const chron = createChronicle({
    storage: memStorage(),
    seedEvents: [ev("HIGH_SCORE", 30, 30, { score: 5, trail: [{ x: 30, y: 30 }, { x: 31, y: 30 }] })],
    enabled: false,
  });
  assert.equal(chron.append(ev("HIGH_SCORE", 20, 20, { score: 1, trail: [{ x: 20, y: 20 }] })), null);
  assert.equal(chron.stats().local, 0);
  assert.equal(chron.overlayOf(30, 30), null, "even the seeded ruin is gated while OFF");
  assert.equal(chron.setEnabled(true), true);
  assert.ok(chron.overlayOf(30, 30), "seed boulevard visible after re-enable");
});

// ---------------------------------------------------------------------------
// Deterministic overlay layering — the acceptance criterion
// ---------------------------------------------------------------------------

test("overlay index is deterministic and order-independent", () => {
  const events = [
    ev("CRASH_SITE", 20, 20, { intensity: 0.9, score: 120, length: 8 }),
    ev("HIGH_SCORE", 25, 25, { score: 200, trail: [{ x: 25, y: 25 }, { x: 26, y: 25 }, { x: 26, y: 26 }] }),
    ev("MERGED_PR", 30, -30, { pr: 42, title: "x", author: "y", mergedAt: 5, lore: "PR #42" }),
    ev("STUCK_ESCAPE", -22, 18, { ticks: 130, trigger: "fruit", resolution: "escaped" }),
    ev("LLM_SURGE", 15, -40, { tier: "overload", workers: 6, severity: "critical", intensity: 1 }),
  ];
  const idxA = buildOverlayIndex(events, SAFE_RADIUS);
  const idxB = buildOverlayIndex([...events].reverse(), SAFE_RADIUS);
  assert.equal(idxA.size, idxB.size);
  for (const [k, v] of idxA) {
    const w = idxB.get(k);
    assert.ok(w, `cell ${k} present in both`);
    assert.equal(w.code, v.code);
    assert.equal(w.h, v.h);
    assert.equal(w.tint, v.tint);
    assert.equal(w.flags, v.flags);
    assert.equal(w.gh, v.gh);
  }
  // Contested cell: two boulevard trails both cover (20,20) — the total
  // order (rank desc, geometry hash desc, event id asc) must pick the SAME
  // winner in EITHER log order. (worm#106: boulevards are the only terrain
  // stampers left; the old RUIN-beats-BOULEVARD contest retired with them.)
  const bA = ev("HIGH_SCORE", 20, 20, { score: 1, trail: [{ x: 20, y: 20 }] });
  const bB = ev("HIGH_SCORE", 20, 20, { score: 2, trail: [{ x: 20, y: 20 }, { x: 21, y: 20 }] }, { id: "blvd-b" });
  let winner = null;
  for (const order of [[bA, bB], [bB, bA]]) {
    const idx = buildOverlayIndex(order, SAFE_RADIUS);
    const w = idx.get("20:20");
    assert.ok(w, "contested cell present in either order");
    assert.equal(w.code, OV.BOULEVARD);
    if (winner) assert.deepEqual({ gh: w.gh, tint: w.tint, flags: w.flags }, winner, "same winner either order");
    else winner = { gh: w.gh, tint: w.tint, flags: w.flags };
  }
});

test("geometry depends on kind/x/y/data only — never timestamps or seq", () => {
  const a = ev("CRASH_SITE", 50, 50, { intensity: 0.6 }, { t: 1_000, id: "probe" });
  const b = ev("CRASH_SITE", 50, 50, { intensity: 0.6 }, { t: 9e15, id: "probe" });
  assert.equal(hashCell(1, 2, 3), hashCell(1, 2, 3)); // mixer sanity
  assert.equal(sandboxHashCell, hashCell); // one shared mixer (re-export)
  const ia = buildOverlayIndex([a], SAFE_RADIUS);
  const ib = buildOverlayIndex([b], SAFE_RADIUS);
  for (const [k, v] of ia) {
    const w = ib.get(k);
    assert.equal(w.code, v.code);
    assert.equal(w.h, v.h);
    assert.equal(w.tint, v.tint);
    assert.equal(w.flags, v.flags);
  }
});

test("spawn safe zone stays pristine", () => {
  const big = ev("CRASH_SITE", 0, 0, { intensity: 1 }); // r=3 → whole zone
  assert.equal(buildOverlayIndex([big], SAFE_RADIUS).size, 0);
  const near = ev("CRASH_SITE", 4, 0, { intensity: 0.1 }); // r=1 → cells 3..5
  const idx = buildOverlayIndex([near], SAFE_RADIUS);
  for (const k of idx.keys()) {
    const [x, y] = k.split(":").map(Number);
    assert.ok(Math.max(Math.abs(x), Math.abs(y)) > SAFE_RADIUS, `zone cell leaked: ${k}`);
  }
  // Terrain reads inside the zone never mutate either.
  const chron = createChronicle({ storage: memStorage() });
  chron.append(big);
  assert.equal(cellAt(7, 0, 0, chron).solid, false);
  assert.equal(cellSolid(7, 2, -2, chron), false);
});

test("footprints: only HIGH_SCORE stamps terrain — destructive kinds are log+lore only (worm#106)", () => {
  const seed = 4242;
  // One chronicle per kind — footprints cannot interfere across events.
  const findCell = (wantSolid) => {
    for (let x = -40; x <= 40; x++) {
      for (let y = -40; y <= 40; y++) {
        if (Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS) continue;
        if (cellAt(seed, x, y).solid === wantSolid) return { x, y };
      }
    }
    return null;
  };
  const openCell = findCell(false), solidCell = findCell(true);
  assert.ok(openCell && solidCell, "base world has both open and solid cells");

  // HIGH_SCORE boulevard on base-solid ground → cell opens up (the only
  // terrain stamping left: authored path, not debris).
  {
    const chron = createChronicle({ storage: memStorage() });
    chron.append(ev("HIGH_SCORE", solidCell.x, solidCell.y, { score: 90, trail: [solidCell] }));
    assert.equal(cellAt(seed, solidCell.x, solidCell.y, chron).solid, false);
    assert.equal(cellBlocked(seed, solidCell.x, solidCell.y, chron), false); // food can spawn on boulevards
    assert.equal(overlayOf(chron, solidCell.x, solidCell.y, SAFE_RADIUS).code, OV.BOULEVARD);
  }

  // The retired kinds + read-only GitOps kinds leave terrain AND the overlay
  // index untouched: death no longer dumps voxel piles (CRASH_SITE), PR merges
  // and branch commits are read-only feed entries (MERGED_PR / GITOPS_COMMIT),
  // escapes leave no patches (STUCK_ESCAPE), surges raise no beacons
  // (LLM_SURGE). The events still record for lore/feed/scrubber.
  for (const [kind, x, y, data] of [
    ["CRASH_SITE", openCell.x, openCell.y, { intensity: 1, score: 999, length: 99 }],
    ["MERGED_PR", 35, 12, { pr: 7, title: "t", author: "a", mergedAt: 1, lore: "PR #7 — t (a)" }],
    ["GITOPS_COMMIT", 36, 12, { sha: "abc123def456", message: "m", author: "a", branch: "main" }],
    ["STUCK_ESCAPE", -30, -30, { ticks: 120, trigger: "displacement", resolution: "escaped" }],
    ["LLM_SURGE", 18, 27, { tier: "overload", workers: 9, severity: "critical", intensity: 1 }],
    // World Director (worm#108): autonomous evolution feed rows — the world
    // change lives in the ledger/weather, the chronicle row is lore only.
    ["WORLD_BUILD", 37, 12, { bp: "tier-tower", district: "4,3" }],
    ["WORLD_REPAIR", 38, 12, { district: "4,3" }],
    ["WORLD_FRONT", 39, 12, { weather: "RAIN" }],
    ["WORLD_MATURE", 40, 12, { bp: "data-spire", district: "5,3" }],
  ]) {
    const chron = createChronicle({ storage: memStorage() });
    const added = chron.append(ev(kind, x, y, data));
    assert.ok(added, `${kind} still records (lore/feed/scrubber/HUD keep working)`);
    assert.equal(buildOverlayIndex(chron.events(), SAFE_RADIUS).size, 0,
      `${kind} must not stamp any overlay cell`);
    assert.equal(overlayOf(chron, x, y, SAFE_RADIUS), null, `${kind} leaves no overlay`);
    // Terrain reads identical to the base world in a window around the anchor.
    for (let dx = -3; dx <= 3; dx++) {
      for (let dy = -3; dy <= 3; dy++) {
        assert.equal(cellAt(seed, x + dx, y + dy, chron).solid, cellAt(seed, x + dx, y + dy).solid,
          `${kind} changed terrain at ${x + dx},${y + dy}`);
        assert.equal(cellBlocked(seed, x + dx, y + dy, chron), cellBlocked(seed, x + dx, y + dy),
          `${kind} changed blocked at ${x + dx},${y + dy}`);
      }
    }
    assert.ok(loreFor(added).length > 0, `${kind} keeps its lore`);
  }
});

test("same seed + same chronicle ⇒ same world (two independent stores)", () => {
  const seed = 99;
  const events = [
    ev("CRASH_SITE", 20, 20, { intensity: 0.8, score: 80, length: 7 }, { id: "e1" }),
    ev("HIGH_SCORE", -25, 14, { score: 150, trail: [{ x: -25, y: 14 }, { x: -24, y: 14 }, { x: -24, y: 15 }] }, { id: "e2" }),
    ev("MERGED_PR", 30, -30, { pr: 9, title: "t", author: "a", mergedAt: 2, lore: "L" }, { id: "e3" }),
    ev("STUCK_ESCAPE", 12, -19, { ticks: 99, trigger: "fruit", resolution: "escaped" }, { id: "e4" }),
    ev("LLM_SURGE", -14, 33, { tier: "overload", workers: 7, severity: "critical", intensity: 1 }, { id: "e5" }),
  ];
  const chronA = createChronicle({ storage: memStorage() });
  const chronB = createChronicle({ storage: memStorage() });
  for (const e of events) { chronA.append(e); chronB.append(e); }
  for (let x = -45; x <= 45; x += 3) {
    for (let y = -45; y <= 45; y += 3) {
      assert.deepEqual(cellAt(seed, x, y, chronA), cellAt(seed, x, y, chronB), `cellAt ${x},${y}`);
      assert.equal(cellSolid(seed, x, y, chronA), cellSolid(seed, x, y, chronB));
      assert.equal(cellBlocked(seed, x, y, chronA), cellBlocked(seed, x, y, chronB));
      assert.deepEqual(propAt(seed, x, y, chronA), propAt(seed, x, y, chronB));
    }
  }
  // Phase membership over a synthetic worm is identical too.
  const worm = [{ x: 20, y: 20 }, { x: 21, y: 20 }, { x: 22, y: 20 }, { x: -25, y: 14 }];
  assert.deepEqual(phasingSegments(seed, worm, [], chronA), phasingSegments(seed, worm, [], chronB));
  // Chunk payloads identical between two streams over the same chronicles.
  const sa = createChunkStream(seed, 2, chronA);
  const sb = createChunkStream(seed, 2, chronB);
  sa.ensure(20, 20); sb.ensure(20, 20);
  const ca = sa.chunksInRect(16, 16, 8, 8), cb = sb.chunksInRect(16, 16, 8, 8);
  assert.equal(ca.length, cb.length);
  for (let i = 0; i < ca.length; i++) {
    assert.deepEqual(Array.from(ca[i].solid), Array.from(cb[i].solid));
    assert.deepEqual(Array.from(ca[i].overlay), Array.from(cb[i].overlay));
    assert.deepEqual(Array.from(ca[i].ovH), Array.from(cb[i].ovH));
  }
  // And the base world (no chronicle) is untouched by all of the above.
  for (let x = -45; x <= 45; x += 7) {
    for (let y = -45; y <= 45; y += 7) {
      assert.deepEqual(cellAt(seed, x, y), cellAt(seed, x, y, null));
    }
  }
});

// ---------------------------------------------------------------------------
// Chunk stream: overlay payloads + invalidation + eviction determinism
// ---------------------------------------------------------------------------

test("chunk stream layers boulevard overlays and invalidates on append", () => {
  const seed = 42;
  const chron = createChronicle({ storage: memStorage() });
  const stream = createChunkStream(seed, 2, chron);
  stream.ensure(0, 0);
  const before = stream.chunksInRect(-4, -4, 8, 8).find((c) => c.cx === 0 && c.cy === 0);
  assert.ok(before);
  const solidBefore = Array.from(before.solid);
  assert.ok(before.overlay.every((v) => v === 0), "no overlays before any event");

  // Boulevard trail (4,4)→(5,4): chunk (0,0) covers world cells 0..7, and
  // both trail cells sit outside the spawn safe zone (max(|x|,|y|) ≤ 3).
  // worm#106: HIGH_SCORE is the only kind that still stamps terrain.
  chron.append(ev("HIGH_SCORE", 4, 4, { score: 60, trail: [{ x: 4, y: 4 }, { x: 5, y: 4 }] }));
  stream.ensure(0, 0); // same focus — invalidation must still re-decode
  const after = stream.chunksInRect(-4, -4, 8, 8).find((c) => c.cx === 0 && c.cy === 0);
  assert.ok(after);
  const idx = (lx, ly) => ly * CHUNK + lx;
  assert.equal(after.overlay[idx(4, 4)], OV.BOULEVARD, "boulevard at 4,4");
  assert.equal(after.overlay[idx(5, 4)], OV.BOULEVARD, "boulevard at 5,4");
  assert.equal(after.overlay[idx(2, 2)], 0, "safe-zone cell pristine");
  assert.equal(after.overlay[idx(6, 6)], 0, "off-trail cell untouched");
  // Sensor path agrees with the chunk payload.
  assert.equal(cellSolid(seed, 4, 4, chron), cellAt(seed, 4, 4, chron).solid);
  assert.equal(cellBlocked(seed, 4, 4, chron), false, "boulevards read clear (food can spawn)");
  assert.ok(solidBefore.every((v, i) => v === after.solid[i] || after.overlay[i] === OV.BOULEVARD),
    "solidity only changes under boulevard cells");
});

test("chunk stream regenerates identically after eviction (with chronicle)", () => {
  const seed = 7;
  const chron = createChronicle({ storage: memStorage() });
  chron.append(ev("CRASH_SITE", 3, 3, { intensity: 0.3 }));
  chron.append(ev("HIGH_SCORE", -20, 5, { score: 40, trail: [{ x: -20, y: 5 }, { x: -19, y: 5 }] }));
  const stream = createChunkStream(seed, 2, chron);
  stream.ensure(0, 0);
  const snap1 = stream.chunksInRect(-4, -4, 8, 8).find((c) => c.cx === 0 && c.cy === 0);
  const solid1 = Array.from(snap1.solid), ov1 = Array.from(snap1.overlay), props1 = Array.from(snap1.props);
  stream.ensure(64, 0);   // evict origin chunks
  stream.ensure(0, 0);    // re-decode
  const snap2 = stream.chunksInRect(-4, -4, 8, 8).find((c) => c.cx === 0 && c.cy === 0);
  assert.deepEqual(Array.from(snap2.solid), solid1);
  assert.deepEqual(Array.from(snap2.overlay), ov1);
  assert.deepEqual(Array.from(snap2.props), props1);
  assert.ok(stream.stats().evicted > 0, "eviction actually happened");
});

test("stream without chronicle keeps the base world (backward compat)", () => {
  const seed = 11;
  const plain = createChunkStream(seed, 1);
  plain.ensure(0, 0);
  const ch = plain.chunksInRect(-4, -4, 8, 8).find((c) => c.cx === 0 && c.cy === 0);
  assert.ok(ch.overlay.every((v) => v === 0));
  const withEmpty = createChunkStream(seed, 1, createChronicle({ storage: memStorage() }));
  withEmpty.ensure(0, 0);
  const ch2 = withEmpty.chunksInRect(-4, -4, 8, 8).find((c) => c.cx === 0 && c.cy === 0);
  assert.deepEqual(Array.from(ch2.solid), Array.from(ch.solid));
  assert.deepEqual(Array.from(ch2.overlay), Array.from(ch.overlay));
});

// ---------------------------------------------------------------------------
// Trail sampling + interpolation (high-score boulevard path)
// ---------------------------------------------------------------------------

test("trail sampling is strided, deduped, and capped", () => {
  const trail = [];
  for (let step = 1; step <= 400; step++) {
    appendTrailSample(trail, { x: step, y: 0 }, step);
  }
  assert.ok(trail.length <= 48);
  assert.equal(trail.length, 48); // 400 steps / stride 4 = 100 candidates → capped
  assert.deepEqual(trail[0], { x: 4, y: 0 });
  // Stationary head does not add duplicates.
  const t2 = [];
  appendTrailSample(t2, { x: 1, y: 1 }, 4);
  appendTrailSample(t2, { x: 1, y: 1 }, 8);
  assert.equal(t2.length, 1);
});

test("interpolateTrail builds a deduped bounded L-path", () => {
  const path = interpolateTrail([{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 2 }], 64);
  // x-first then y: (0,0)(1,0)(2,0)(3,0)(3,1)(3,2)
  assert.deepEqual(path, [
    { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 1 }, { x: 3, y: 2 },
  ]);
  const capped = interpolateTrail(Array.from({ length: 300 }, (_, i) => ({ x: i * 2, y: 0 })), 10);
  assert.equal(capped.length, 10);
  assert.deepEqual(interpolateTrail([], 10), []);
});

test("crashIntensity scales with score+length and stays bounded", () => {
  assert.ok(crashIntensity(0, 4) >= 0.25 && crashIntensity(0, 4) < 0.4);
  assert.equal(crashIntensity(10_000, 10_000), 1);
});

test("loreFor renders each kind's display string", () => {
  assert.match(loreFor(ev("MERGED_PR", 10, 10, { pr: 9, title: "feat: x", author: "dev", mergedAt: 1, lore: "" })), /PR #9 — feat: x/);
  assert.equal(loreFor(ev("MERGED_PR", 10, 10, { pr: 9, title: "feat: x", author: "dev", mergedAt: 1, lore: "custom lore" })), "custom lore");
  assert.match(loreFor(ev("GITOPS_COMMIT", 10, 10, { sha: "abc123def456789", message: "feat: y", author: "dev", branch: "main" })), /commit abc123d on main — feat: y/);
  assert.match(loreFor(ev("HIGH_SCORE", 10, 10, { score: 70, trail: [{ x: 1, y: 1 }] })), /70 pts/);
  assert.match(loreFor(ev("CRASH_SITE", 10, 10, { intensity: 0.9, score: 100, length: 9 })), /epic crash site/);
  assert.match(loreFor(ev("STUCK_ESCAPE", 10, 10, { ticks: 111, trigger: "fruit", resolution: "escaped" })), /111 ticks/);
  assert.match(loreFor(ev("LLM_SURGE", 10, 10, { tier: "busy", workers: 3, severity: "warn", intensity: 0.65 })), /busy LLM surge/);
});

// ---------------------------------------------------------------------------
// Landmark milestone feed rows (worm#178, epic H leaf 5)
// ---------------------------------------------------------------------------

test("LANDMARK_MILESTONE is a validated feed-only kind with bounded payload", () => {
  assert.ok(CHRONICLE_KINDS.includes("LANDMARK_MILESTONE"), "kind is in the vocabulary");
  const e = ev("LANDMARK_MILESTONE", 30, 40, {
    site: "cyber:1337",
    outcome: "out:1:1",
    change: "chg:1:1:stage",
    resident: "Test Resident",
    archetype: "HERO",
    action: "STAGE_COMPLETE",
    detail: "sees the stage through to its target",
    cycle: 1,
    revision: 1,
    delay: 0,
  });
  assert.equal(e.kind, "LANDMARK_MILESTONE");
  assert.equal(e.data.site, "cyber:1337");
  assert.equal(e.data.outcome, "out:1:1");
  assert.equal(e.data.detail, "sees the stage through to its target");
  // Bounded strings truncate; bounded ints clamp — oversized junk never
  // rides into the persisted log.
  const fat = ev("LANDMARK_MILESTONE", 30, 40, {
    site: "s".repeat(500),
    outcome: "o".repeat(500),
    change: "c".repeat(500),
    resident: "r".repeat(500),
    archetype: "a".repeat(500),
    action: "ACT".repeat(100),
    detail: "d".repeat(5000),
    cycle: 1e30,
    revision: -5,
    delay: 1e30,
  });
  assert.ok(fat.data.site.length <= 40, "site bounded");
  assert.ok(fat.data.outcome.length <= 64, "outcome bounded");
  assert.ok(fat.data.change.length <= 64, "change bounded");
  assert.ok(fat.data.resident.length <= 40, "resident bounded");
  assert.ok(fat.data.archetype.length <= 16, "archetype bounded");
  assert.ok(fat.data.action.length <= 24, "action bounded");
  assert.ok(fat.data.detail.length <= 160, "detail bounded");
  assert.ok(fat.data.cycle >= 0 && Number.isInteger(fat.data.cycle), "cycle clamped");
  assert.ok(fat.data.revision >= 0 && Number.isInteger(fat.data.revision), "revision clamped");
  assert.ok(fat.data.delay >= 0 && Number.isInteger(fat.data.delay), "delay clamped");
  // Non-object payload degrades to empties (never throws into an emitter).
  const bare = makeEvent("LANDMARK_MILESTONE", 1, 1, null);
  assert.ok(bare && bare.data.site === "" && bare.data.cycle === 0);
});

test("LANDMARK_MILESTONE lore: server actor + verb phrase + scope; nameless stays nameless", () => {
  // With the server actor: name first, the server's own verb/component/
  // consequence phrase, then the (site, cycle, revision) scope.
  const withActor = loreFor(ev("LANDMARK_MILESTONE", 30, 40, {
    site: "cyber:1337", outcome: "out:1:1", change: "chg:1:1:stage",
    resident: "Solene the Steadfast", archetype: "HERO", action: "COMPLETED_REPAIR",
    detail: "completes the bounded repair", cycle: 1, revision: 1, delay: 0,
  }));
  assert.match(withActor, /^Solene the Steadfast completes the bounded repair/);
  assert.match(withActor, /cyber:1337/);
  assert.match(withActor, /cycle 1/);
  assert.match(withActor, /rev 1/);
  // A nameless outcome never gets a fabricated actor: the row starts with
  // the verb phrase itself (weather-style anonymity is preserved).
  const nameless = loreFor(ev("LANDMARK_MILESTONE", 30, 40, {
    site: "cyber:1337", outcome: "out:1:2", change: "chg:1:2:repair",
    resident: "", archetype: "", action: "COMPLETED_REPAIR",
    detail: "completes the bounded repair", cycle: 1, revision: 2, delay: 0,
  }));
  assert.match(nameless, /^completes the bounded repair/);
  assert.ok(!nameless.includes("undefined") && !nameless.includes("null"));
  // Empty server detail falls back to the action key's display verb (the
  // feed lane owns the mapping — landmark.rs keeps the keys theme-facing).
  const noDetail = loreFor(ev("LANDMARK_MILESTONE", 30, 40, {
    site: "garden:9", outcome: "out:2:1", change: "chg:2:1:renew",
    resident: "Marrow", archetype: "VILLAIN", action: "DIVERTED_SHIPMENT",
    detail: "", cycle: 2, revision: 1, delay: 8000,
  }));
  assert.match(noDetail, /diverts/i);
  assert.match(noDetail, /Marrow/);
  // A capped diversion delay is part of the consequence: it rides the row.
  assert.match(noDetail, /8s delay/);
  // Every variant stays bounded and never leaks prototype junk.
  for (const line of [withActor, nameless, noDetail]) {
    assert.ok(line.length > 0 && line.length <= 200, "lore bounded");
  }
});

test("LANDMARK_MILESTONE stamps no overlay and survives a store round trip (worm#178)", () => {
  const seed = 77;
  const store = memStorage();
  const chron = createChronicle({ storage: store });
  const a = landmarkOutcomeAnchor("cyber:1337");
  const added = chron.append(makeEvent("LANDMARK_MILESTONE", a.x, a.y, {
    site: "cyber:1337", outcome: "out:1:1", change: "chg:1:1:stage",
    resident: "Test Resident", archetype: "HERO", action: "STAGE_COMPLETE",
    detail: "sees the stage through to its target", cycle: 1, revision: 1, delay: 0,
  }, { id: "lm:cyber:1337:out:1:1", seed, t: 1_797_000_000_000 }));
  assert.ok(added, "the row records");
  // Feed-only: no overlay cell anywhere, terrain reads identical to base.
  assert.equal(buildOverlayIndex(chron.events(), SAFE_RADIUS).size, 0,
    "landmark rows must never stamp an overlay cell");
  assert.equal(overlayOf(chron, a.x, a.y, SAFE_RADIUS), null);
  for (let dx = -3; dx <= 3; dx++) {
    for (let dy = -3; dy <= 3; dy++) {
      assert.equal(cellAt(seed, a.x + dx, a.y + dy, chron).solid,
        cellAt(seed, a.x + dx, a.y + dy).solid, "terrain untouched");
    }
  }
  // Persist → reload: the row normalizes back identically (id dedup holds).
  const reloaded = createChronicle({ storage: store });
  assert.equal(reloaded.events().filter((e) => e.kind === "LANDMARK_MILESTONE").length, 1);
  assert.equal(reloaded.append(makeEvent("LANDMARK_MILESTONE", a.x, a.y, {
    site: "cyber:1337", outcome: "out:1:1", change: "chg:1:1:stage",
    resident: "Test Resident", archetype: "HERO", action: "STAGE_COMPLETE",
    detail: "sees the stage through to its target", cycle: 1, revision: 1, delay: 0,
  }, { id: "lm:cyber:1337:out:1:1", seed })), null, "duplicate id is a no-op");
});

// ---------------------------------------------------------------------------
// GitOps bake script (pure mappings)
// ---------------------------------------------------------------------------

test("prAnchor is deterministic and rings outside the spawn zone", () => {
  for (const pr of [1, 7, 42, 1337]) {
    const a1 = prAnchor(pr), a2 = prAnchor(pr);
    assert.deepEqual(a1, a2);
    const r = Math.hypot(a1.x, a1.y);
    assert.ok(r >= 16 && r <= 64, `PR ${pr} anchor r=${r.toFixed(1)}`);
  }
  // Distinct PRs mostly land on distinct cells (collision-safe via layering).
  const seen = new Set();
  for (let pr = 1; pr <= 60; pr++) seen.add(prAnchor(pr).x + ":" + prAnchor(pr).y);
  assert.ok(seen.size >= 55, `anchors spread: ${seen.size}/60 unique`);
});

test("prToEvent maps REST payloads to typed chronicle events", () => {
  const e = prToEvent({ number: 42, title: "feat: thing", user: { login: "dusk" }, merged_at: "2026-12-01T00:00:00Z" });
  assert.equal(e.id, "gitops-pr-42");
  assert.equal(e.kind, "MERGED_PR");
  assert.equal(e.data.pr, 42);
  assert.equal(e.data.author, "dusk");
  assert.equal(e.data.mergedAt, Date.parse("2026-12-01T00:00:00Z"));
  assert.match(e.data.lore, /PR #42 — feat: thing \(dusk\)/);
  assert.deepEqual(prAnchor(42), { x: e.x, y: e.y });
  // camelCase + string author shapes also work.
  const e2 = prToEvent({ number: 1, title: "t", author: "someone", mergedAt: "2026-01-01T00:00:00Z" });
  assert.equal(e2.data.author, "someone");
});

test("renderModule emits a stable, parseable seed module", () => {
  const events = [prToEvent({ number: 2, title: "b", user: { login: "u" }, merged_at: "2026-01-02T00:00:00Z" }),
                  commitToEvent({ sha: "abcdef123456789", commit: { message: "b\n\nbody", author: { name: "u", date: "2026-01-02T00:00:00Z" } } }, "main"),
                  prToEvent({ number: 1, title: "a", user: { login: "u" }, merged_at: "2026-01-01T00:00:00Z" })];
  const src = renderModule(events, "main");
  assert.match(src, /^\/\/ GENERATED/);
  assert.match(src, /export const GITOPS_BRANCH = "main";/);
  assert.match(src, /export const GITOPS_CHRONICLE = \[/);
  assert.equal(renderModule(events, "main"), src); // same input ⇒ same bytes
  // Every event round-trips as JSON on its own line.
  const lines = src.split("\n").filter((l) => l.trim().startsWith("{"));
  assert.equal(lines.length, 3);
  const kinds = lines.map((l) => JSON.parse(l.trim().replace(/,$/, "")).kind);
  assert.deepEqual(kinds, ["MERGED_PR", "GITOPS_COMMIT", "MERGED_PR"]);
});

test("commitToEvent maps REST commits and anchors them deterministically", () => {
  const e = commitToEvent({
    sha: "0123456789abcdef0123456789abcdef0123456",
    commit: {
      message: "feat(ui): thing\n\nlong body that must not reach the lore",
      author: { name: "dusk", date: "2026-12-01T00:00:00Z" },
    },
  }, "main");
  assert.equal(e.id, "gitops-commit-0123456789ab");
  assert.equal(e.kind, "GITOPS_COMMIT");
  assert.equal(e.data.sha, "0123456789ab"); // 12-char display sha
  assert.equal(e.data.message, "feat(ui): thing"); // first line only
  assert.equal(e.data.author, "dusk");
  assert.equal(e.data.branch, "main");
  assert.equal(e.t, Date.parse("2026-12-01T00:00:00Z"));
  assert.deepEqual(commitAnchor("0123456789abcdef0123456789abcdef0123456"), { x: e.x, y: e.y });
  // Deterministic + outside the spawn zone.
  const a = commitAnchor(e.data.sha), b = commitAnchor(e.data.sha);
  assert.deepEqual(a, b);
  const r = Math.hypot(a.x, a.y);
  assert.ok(r >= 16 && r <= 64, `commit anchor r=${r.toFixed(1)}`);
  // Garbage never throws (the bake pre-filters sha-less commits upstream).
  const junk = commitToEvent({}, "main");
  assert.equal(junk.kind, "GITOPS_COMMIT");
  assert.ok(Number.isFinite(junk.t));
});

test("strHash is stable, bounded, and branch-sensitive", () => {
  assert.equal(strHash(""), 0x811c9dc5); // FNV-1a offset basis
  for (const s of ["main", "feat/x", "issue-109", "🌍"]) {
    const h = strHash(s);
    assert.ok(Number.isInteger(h) && h >= 0 && h <= 0xffffffff, `bounded hash for ${s}`);
    assert.equal(h, strHash(s)); // deterministic
  }
  assert.notEqual(strHash("main"), strHash("feat/other"));
});

test("resolveBranch prefers explicit env and falls back to git", () => {
  assert.equal(resolveBranch({ CHRONICLE_BRANCH: "feat/explicit" }), "feat/explicit");
  assert.equal(resolveBranch({ GITHUB_HEAD_REF: "pr-head" }), "pr-head");
  assert.equal(resolveBranch({ GITHUB_REF_NAME: "ref-name" }), "ref-name");
  // "HEAD" (detached checkout) is not a branch — fall through to git/DEFAULT.
  const out = resolveBranch({ CHRONICLE_BRANCH: "HEAD" });
  assert.ok(typeof out === "string" && out.length > 0 && out !== "HEAD", `git fallback: ${out}`);
});

test("committed seed merges into a store as gitops layer", () => {
  const chron = createChronicle({ storage: memStorage(), seedEvents: GITOPS_CHRONICLE });
  const s = chron.stats();
  assert.equal(s.gitops, GITOPS_CHRONICLE.length);
  assert.equal(s.local, 0);
  // Re-appending the same ids (CI re-bake / webhook double-fire) is a no-op.
  assert.equal(chron.append(GITOPS_CHRONICLE[0]), null);
  // worm#106 / worm#109: the GitOps seed is READ-ONLY — it lays no map geometry anywhere.
  assert.equal(chron.overlayIndex(SAFE_RADIUS).size, 0, "no overlay cells from gitops seed");
  const first = GITOPS_CHRONICLE[0]; // any entry (PR or commit) is geometry-free
  assert.equal(overlayOf(chron, first.x, first.y, SAFE_RADIUS), null);
  assert.equal(cellSolid(1337, first.x, first.y, chron), cellAt(1337, first.x, first.y).solid);
});
