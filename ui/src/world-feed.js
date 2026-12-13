// The Living World Feed (worm#109): turn the chronicle log into a readable,
// scrollable World History Feed. Pure module — no DOM, no three.js, no event
// bus — so the entry mapping is unit-testable (ui/test/world-feed.test.mjs)
// and the DOM layer (main.js) stays a thin renderer over these entries.
//
// Families of entries share one feed:
//   • Play events (HIGH_SCORE / CRASH_SITE / STUCK_ESCAPE / LLM_SURGE) shape
//     the world (boulevards, ruins, reclaim patches, beacons) — they are
//     SPATIAL: clicking an entry focuses the camera on the affected slot.
//   • GitOps history (MERGED_PR / GITOPS_COMMIT) is READ-ONLY feed data: it
//     never spawns map geometry (no voxel obelisks — worm#109) and never
//     focuses the camera (there is no world presence to jump to).
//   • Landmark provenance (LANDMARK_MILESTONE, worm#178) records confirmed
//     server-side project transitions from the bounded outcomes ring:
//     read-only records that never focus the camera — the site is a remote
//     project with no scene position yet (the rig art leaves own that later).
//
// World-day metadata: one world day = one real day (WORLD_DAY_MS) counted
// from the chronicle epoch (the earliest recorded event timestamp). Same
// chronicle ⇒ same epoch ⇒ same day numbers on every client — the feed is
// display-only, so this never touches the (seed, chronicle) ⇒ world contract.
//
// Extension point (worm#108 World Director): LANDED — the autonomous director
// emits WORLD_BUILD / WORLD_REPAIR / WORLD_FRONT / WORLD_MATURE chronicle
// kinds (world-director.js); their FEED_META rows above render them as
// spatial director-tone entries with no other change. Unknown kinds still
// fall back to a generic entry (kind name as label) instead of disappearing
// from history.

import { loreFor } from "./chronicle.js";

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/** One world day in milliseconds (event timestamps are real time). */
export const WORLD_DAY_MS = 86_400_000;

/** Feed render cap — bounds DOM size on long chronicles (newest wins). */
export const FEED_CAP = 160;

/** Chronicle kinds that are GitOps history: read-only, never map geometry. */
export const GITOPS_KINDS = ["MERGED_PR", "GITOPS_COMMIT"];

/**
 * Per-kind feed presentation. Adding a kind = adding it here (the generic
 * fallback keeps unmapped kinds visible until then).
 * `readOnly` marks GitOps history; `noFocus` marks rows that never focus the
 * camera even with a valid anchor (remote sites with no scene position);
 * `tone` picks the row accent.
 */
export const FEED_META = {
  HIGH_SCORE: { label: "Monument Run", glyph: "★", tone: "accent" },
  CRASH_SITE: { label: "Crash Site", glyph: "✸", tone: "warn" },
  STUCK_ESCAPE: { label: "Reclaim", glyph: "↺", tone: "ok" },
  LLM_SURGE: { label: "LLM Surge", glyph: "▲", tone: "warn" },
  MERGED_PR: { label: "Merged PR", glyph: "▮", tone: "gitops", readOnly: true },
  GITOPS_COMMIT: { label: "Branch Commit", glyph: "▪", tone: "gitops", readOnly: true },
  // World Director (worm#108): autonomous evolution rows. The world presence
  // lives in the World Mutation Ledger (build/repair marks) or the weather
  // system (fronts) — the feed row is the readable record, and stays SPATIAL
  // like play events so a click focuses the camera on what the world did.
  WORLD_BUILD: { label: "New Build", glyph: "▦", tone: "director" },
  WORLD_REPAIR: { label: "Repair", glyph: "✚", tone: "director" },
  WORLD_FRONT: { label: "Weather Front", glyph: "≋", tone: "director" },
  WORLD_MATURE: { label: "District Growth", glyph: "✦", tone: "director" },
  // Named-NPC life milestones (worm#110): spatial like the play events — the
  // x,y anchor is the resident's position, so clicking focuses the camera on
  // where the milestone happened. Log/lore only: never map geometry.
  RESIDENT_MILESTONE: { label: "Resident", glyph: "✦", tone: "ok" },
  // NPC World Journal (worm#112): the once-daily entry a resident wrote about
  // the world (server-generated via the local LLM endpoint, KV-cached). The
  // x,y anchor is the author's position — spatial like the milestones, so a
  // click focuses the camera on who wrote it. Log/lore only: no geometry.
  WORLD_JOURNAL: { label: "World Journal", glyph: "📖", tone: "journal" },
  // Worm-to-structure contact (worm#204): spatial record of a building
  // crashed/damaged by the main worm so it shows in the Chronicle / Event Feed
  // with click-to-focus. Log/lore only: terrain mutations live in the ledger.
  WORM_DAMAGE: { label: "Worm Impact", glyph: "❖", tone: "warn" },
  // Landmark project outcomes (worm#178, epic H leaf 5): one row per
  // confirmed server transition from the bounded recent_outcomes ring. The
  // site is a server-side project with no scene position yet, so the row is
  // a RECORD — `noFocus` keeps it out of the camera even though it carries a
  // deterministic anchor (never a (0,0) fallback). Log/lore only: no
  // geometry, no worm interaction, no replay input.
  LANDMARK_MILESTONE: { label: "Landmark", glyph: "⌂", tone: "landmark", noFocus: true },
};

const FALLBACK_META = { label: "", glyph: "•", tone: "dim" };

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/**
 * GitOps-derived event? Canonical marker: a `gitops-` id prefix (the bake
 * script's namespace) or a GitOps chronicle kind.
 * @param {Record<string, any> | null | undefined} ev
 */
export function isGitOpsEvent(ev) {
  if (!ev || typeof ev !== "object") return false;
  if (typeof ev.id === "string" && ev.id.startsWith("gitops-")) return true;
  return GITOPS_KINDS.includes(ev.kind);
}

/**
 * Chronicle epoch: the earliest valid event timestamp — world day 1 starts
 * here. Null for an empty/invalid log.
 * @param {Record<string, any>[]} events
 * @returns {number | null}
 */
export function feedEpoch(events) {
  let epoch = null;
  for (const ev of Array.isArray(events) ? events : []) {
    const t = ev && Number.isFinite(+ev.t) ? Math.floor(+ev.t) : NaN;
    if (Number.isFinite(t) && t > 0 && (epoch === null || t < epoch)) epoch = t;
  }
  return epoch;
}

/**
 * World-day number for one timestamp: 1-based days since the epoch. Events
 * before the epoch (should not happen) clamp to day 1.
 * @param {number} t @param {number | null} epoch
 */
export function worldDayOf(t, epoch) {
  if (!Number.isFinite(+t)) return 1;
  if (!Number.isFinite(+epoch)) return 1;
  return Math.max(1, Math.floor((Math.floor(+t) - epoch) / WORLD_DAY_MS) + 1);
}

/**
 * Deterministic UTC timestamp for feed rows ("2026-12-11 01:23"). Invalid
 * timestamps render as "—".
 * @param {number} t
 */
export function formatStamp(t) {
  if (!Number.isFinite(+t) || +t <= 0) return "—";
  const d = new Date(Math.floor(+t));
  if (Number.isNaN(d.getTime())) return "—";
  return d.toISOString().slice(0, 16).replace("T", " ");
}

/** Presentation metadata for one kind (generic fallback for unknown kinds). */
export function metaFor(kind) {
  const m = FEED_META[kind];
  if (m) return m;
  return { ...FALLBACK_META, label: typeof kind === "string" && kind ? kind : "event" };
}

// ---------------------------------------------------------------------------
// Feed building
// ---------------------------------------------------------------------------

/**
 * Build the feed: newest-first, capped, with world-day + timestamp metadata.
 * Each entry is DOM-ready:
 *   { id, kind, label, glyph, tone, text, day, ts, date, x, y, spatial,
 *     readOnly, gitops }
 * `spatial` (focusable camera jump) is exactly the play events — GitOps
 * history has no world presence, so it stays read-only (worm#109).
 *
 * @param {Record<string, any>[]} events  chronicle events (any order)
 * @param {{ cap?: number, epoch?: number | null }} [opts]
 * @returns {Record<string, any>[]}
 */
export function buildFeedEntries(events, opts = {}) {
  const list = (Array.isArray(events) ? events : []).filter(
    (ev) => ev && typeof ev === "object" && Number.isFinite(+ev.t),
  );
  const epoch = opts.epoch !== undefined ? opts.epoch : feedEpoch(list);
  const cap = Number.isFinite(+opts.cap) ? Math.max(1, Math.floor(+opts.cap)) : FEED_CAP;
  // Newest first; same-millisecond ties break on the store's seq (desc).
  list.sort((a, b) => (Math.floor(+b.t) - Math.floor(+a.t)) || ((b.seq | 0) - (a.seq | 0)));
  const out = [];
  for (const ev of list.slice(0, cap)) {
    const meta = metaFor(ev.kind);
    const gitops = isGitOpsEvent(ev);
    const readOnly = !!(meta.readOnly || gitops);
    const x = Number.isFinite(+ev.x) ? Math.floor(+ev.x) : null;
    const y = Number.isFinite(+ev.y) ? Math.floor(+ev.y) : null;
    out.push({
      id: typeof ev.id === "string" && ev.id ? ev.id : "",
      kind: String(ev.kind || ""),
      label: meta.label,
      glyph: meta.glyph,
      tone: meta.tone,
      text: loreFor(ev),
      day: worldDayOf(ev.t, epoch),
      ts: Math.floor(+ev.t),
      date: formatStamp(ev.t),
      x, y,
      spatial: !readOnly && !meta.noFocus && x !== null && y !== null,
      readOnly,
      gitops,
    });
  }
  return out;
}
