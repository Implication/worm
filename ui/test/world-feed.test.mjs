// Tests: Living World Event Feed mapping (worm#109). Pure unit coverage of
// ui/src/world-feed.js — event → feed-entry mapping, chronological ordering,
// spatial vs read-only classification. Run with `npm --prefix ui test`.
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFeedEntries, isGitOpsEvent, feedEpoch, worldDayOf, formatStamp, metaFor,
  FEED_META, FEED_CAP, WORLD_DAY_MS,
} from "../src/world-feed.js";
import { GITOPS_CHRONICLE, GITOPS_BRANCH } from "../src/chronicle-gitops.js";
import { CHRONICLE_KINDS } from "../src/chronicle.js";
import { landmarkOutcomeAnchor } from "../src/landmark-view.js";

const TONES = ["accent", "warn", "ok", "gitops", "dim", "director", "journal", "landmark"];

/** Minimal event factory mirroring the ChronicleEvent shape (t = ms epoch). */
function ev(kind, x, y, data = {}, opts = {}) {
  const { id = `${kind.toLowerCase()}-${Math.random().toString(36).slice(2, 10)}`, t = 1_797_000_000_000, seq = 1 } = opts;
  return { id, kind, x, y, t, seq, data };
}

test("FEED_META covers every chronicle kind with a resolvable tone", () => {
  // Derived from the chronicle vocabulary (worm#110): every kind MUST have a
  // feed row — a hardcoded list would silently drift when kinds are added.
  for (const k of CHRONICLE_KINDS) {
    const m = FEED_META[k];
    assert.ok(m, `meta for ${k}`);
    assert.ok(m.label && m.glyph, `label+glyph for ${k}`);
    assert.ok(TONES.includes(m.tone), `tone "${m.tone}" resolves for ${k}`);
  }
  // Unknown kinds stay visible via the generic fallback.
  const fb = metaFor("SOMETHING_NEW");
  assert.equal(fb.label, "SOMETHING_NEW");
  assert.ok(TONES.includes(fb.tone));
});

test("isGitOpsEvent classifies exactly the read-only kinds", () => {
  assert.equal(isGitOpsEvent("MERGED_PR"), false); // string kind alone is not an event
  assert.equal(isGitOpsEvent(ev("MERGED_PR", 1, 1, {})), true);
  assert.equal(isGitOpsEvent(ev("GITOPS_COMMIT", 1, 1, {})), true);
  assert.equal(isGitOpsEvent(ev("CRASH_SITE", 1, 1, {})), false);
  assert.equal(isGitOpsEvent(ev("HIGH_SCORE", 1, 1, {})), false);
  // The gitops- id prefix marks baked entries even if the kind were unknown.
  assert.equal(isGitOpsEvent({ id: "gitops-pr-42", kind: "WEIRD", x: 0, y: 0, t: 1 }), true);
  assert.equal(isGitOpsEvent(null), false);
  assert.equal(isGitOpsEvent(undefined), false);
});

test("buildFeedEntries maps events newest-first with world-day metadata", () => {
  const entries = buildFeedEntries([
    ev("CRASH_SITE", 10, 12, { intensity: 0.9, score: 100, length: 9 }, { t: 1_797_000_000_000 }),
    ev("HIGH_SCORE", 20, 22, { score: 70, trail: [] }, { t: 1_797_000_600_000 }), // later
    ev("MERGED_PR", 30, 32, { pr: 9, title: "t", author: "d", mergedAt: 1 }, { t: 1_796_900_000_000 }), // earlier
  ]);
  assert.equal(entries.length, 3);
  // Newest first.
  assert.equal(entries[0].kind, "HIGH_SCORE");
  assert.equal(entries[1].kind, "CRASH_SITE");
  assert.equal(entries[2].kind, "MERGED_PR");
  // World-day is wall-clock anchored: day 1 = the oldest event's day.
  for (const e of entries) {
    assert.ok(Number.isInteger(e.day) && e.day >= 1, `day ${e.day}`);
    assert.match(e.date, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  }
  const days = entries.map((e) => e.day);
  assert.deepEqual(days, [...days].sort((a, b) => b - a), "days descend with recency");
  // feedEpoch = earliest event; worldDayOf steps by WORLD_DAY_MS.
  const epoch = feedEpoch(entries.map((e) => ({ t: e.ts })));
  assert.equal(epoch, 1_796_900_000_000);
  assert.equal(worldDayOf(epoch, epoch), 1);
  assert.equal(worldDayOf(epoch + WORLD_DAY_MS, epoch), 2);
  assert.equal(worldDayOf(epoch + 2 * WORLD_DAY_MS + 1, epoch), 3);
  assert.equal(formatStamp(0), "—");
});

test("spatial events carry coordinates; read-only GitOps entries never do", () => {
  const entries = buildFeedEntries([
    ev("CRASH_SITE", 10, 12, { intensity: 0.5, score: 5, length: 3 }),
    ev("MERGED_PR", 30, 32, { pr: 9, title: "t", author: "d", mergedAt: 1 }),
    ev("GITOPS_COMMIT", 34, 36, { sha: "abc123def456", message: "m", author: "d", branch: "main" }),
  ]);
  const crash = entries.find((e) => e.kind === "CRASH_SITE");
  const pr = entries.find((e) => e.kind === "MERGED_PR");
  const commit = entries.find((e) => e.kind === "GITOPS_COMMIT");
  assert.equal(crash.spatial, true);
  assert.equal(crash.readOnly, false);
  assert.equal(crash.x, 10);
  assert.equal(crash.y, 12);
  assert.equal(pr.spatial, false, "PRs are read-only — no camera focus");
  assert.equal(pr.readOnly, true);
  assert.equal(pr.gitops, true);
  assert.equal(commit.spatial, false);
  assert.equal(commit.readOnly, true);
  assert.equal(commit.gitops, true);
  // GitOps rows still carry lore text for the feed body.
  assert.match(pr.text, /PR #9/);
  assert.match(commit.text, /commit abc123/);
});

test("World Journal rows render as spatial journal-tone feed entries (worm#112)", () => {
  const entries = buildFeedEntries([
    ev("WORLD_JOURNAL", 24, 16, {
      resident: "Marrow",
      archetype: "VILLAIN",
      text: "I counted the ruins twice. They counted me.",
      source: "llm",
    }, { t: 1_797_000_500_000 }),
  ]);
  assert.equal(entries.length, 1);
  const e = entries[0];
  assert.equal(e.label, "World Journal");
  assert.equal(e.tone, "journal");
  assert.ok(e.text.includes("Marrow"), "lore names the author");
  assert.ok(e.text.includes("counted the ruins"), "lore carries the entry");
  // Spatial like the resident milestones: the anchor is the author's slot,
  // so a click focuses the camera on who wrote it.
  assert.equal(e.spatial, true);
  assert.equal(e.readOnly, false);
  assert.equal(e.x, 24);
  assert.equal(e.y, 16);
});

test("Landmark milestone rows are landmark-tone records that never focus the camera (worm#178)", () => {
  // The landmark site is a REMOTE server-side project: it has no scene
  // position today (the rig art leaves own that later), so the row is a
  // record — spatial=false even though it carries a deterministic anchor.
  // It must never become a (0,0) focus fallback.
  const a = landmarkOutcomeAnchor("cyber:1337");
  const entries = buildFeedEntries([
    ev("LANDMARK_MILESTONE", a.x, a.y, {
      site: "cyber:1337",
      outcome: "out:1:1",
      change: "chg:1:1:stage",
      resident: "Solene the Steadfast",
      archetype: "HERO",
      action: "COMPLETED_REPAIR",
      detail: "completes the bounded repair",
      cycle: 1,
      revision: 1,
      delay: 0,
    }, { t: 1_797_000_500_000 }),
  ]);
  assert.equal(entries.length, 1);
  const e = entries[0];
  assert.equal(e.kind, "LANDMARK_MILESTONE");
  assert.equal(e.label, "Landmark");
  assert.equal(e.tone, "landmark");
  assert.equal(e.spatial, false, "a remote site never focuses the camera");
  assert.equal(e.readOnly, false, "landmark rows are not GitOps history");
  assert.equal(e.gitops, false);
  // The record anchor is kept for the meta line but is never a focus
  // target — and it is never the forbidden (0,0) origin.
  assert.ok(e.x !== null && e.y !== null);
  assert.ok(!(e.x === 0 && e.y === 0), "never the (0,0) fallback");
  assert.ok(e.text.includes("Solene the Steadfast"), "lore names the server actor");
  assert.ok(e.text.includes("completes the bounded repair"), "lore carries the verb phrase");
});

test("buildFeedEntries drops malformed input and tolerates empty logs", () => {
  assert.deepEqual(buildFeedEntries([]), []);
  assert.deepEqual(buildFeedEntries(null), []);
  assert.deepEqual(buildFeedEntries(undefined), []);
  const entries = buildFeedEntries([
    null,
    { kind: "NOTS", x: 1, y: 1 },         // missing t → dropped
    { kind: "NANT", x: 1, y: 1, t: NaN }, // non-finite t → dropped
    { kind: "NOGEOM", x: "junk", y: null, t: 5 }, // kept, but no camera coords
    ev("CRASH_SITE", 5, 6, { intensity: 0.5, score: 1, length: 1 }),
  ]);
  assert.equal(entries.length, 2);
  assert.equal(entries.find((e) => e.kind === "CRASH_SITE").spatial, true);
  const nogeom = entries.find((e) => e.kind === "NOGEOM");
  assert.equal(nogeom.x, null);
  assert.equal(nogeom.spatial, false);
  // Cap is honored (newest-first).
  const many = Array.from({ length: FEED_CAP + 20 }, (_, i) =>
    ev("HIGH_SCORE", i, i, { score: i, trail: [] }, { t: 1_797_000_000_000 + i * 1000 }));
  const capped = buildFeedEntries(many);
  assert.equal(capped.length, FEED_CAP);
  assert.equal(capped[0].ts, 1_797_000_000_000 + (FEED_CAP + 19) * 1000);
});

test("committed GitOps seed renders entirely as read-only feed rows", () => {
  const entries = buildFeedEntries(GITOPS_CHRONICLE);
  assert.equal(entries.length, GITOPS_CHRONICLE.length);
  for (const e of entries) {
    assert.equal(e.readOnly, true, `${e.kind} must be read-only`);
    assert.equal(e.spatial, false, `${e.kind} must not focus the camera`);
    assert.ok(e.text && e.text.length > 0, "feed body present");
    assert.ok(e.day >= 1 && e.date.length > 0, "day + stamp present");
  }
  // The baked seed must render both kinds when it carries them (a
  // feature-branch bake may legitimately be commits-only; main is both).
  const kinds = new Set(entries.map((e) => e.kind));
  if (GITOPS_BRANCH === "main") {
    assert.ok(kinds.has("MERGED_PR"), "seed has PR history");
    assert.ok(kinds.has("GITOPS_COMMIT"), "seed has commit history");
  }
});
