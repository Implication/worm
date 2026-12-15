// worm#192 (H7): loaded-site candidates for the Observe planner — one
// bounded candidate per active flagship world, framed only on LIVE confirmed
// changes. This is the scenery-only sibling of the signature shots (#124):
// the landmark lane (#175) already polls and freeze-publishes one confirmed
// pose per world, and the site rigs consume it; this module is a SECOND
// read-only consumer of that same stream. It never writes, never polls, never
// advances a clock and never touches the worm — it only watches the pose the
// renderer already has and publishes at most one frozen candidate while a
// confirmed change is fresh.
//
// Contract highlights (issue #192):
//  - First contact with a site is HISTORY: the outcome ring as first seen is
//    the baseline. Only new outcome ids or a revision bump AFTER the baseline
//    count as live confirmed changes; historical catch-up is never a fresh
//    event.
//  - A feed gap longer than SITE_GAP_MS (the viewer looked away: manual
//    takeover, hidden tab, Observe off) silently re-baselines — whatever the
//    ring shows on return is catch-up, not news.
//  - One generation per burst: many outcomes inside one poll collapse to ONE
//    live event, and each generation can be framed at most once.
//  - The published record is frozen plain data — stable identity, generation,
//    center, radius, expiry and a frame hint. No mesh references, no retained
//    geometry, no per-frame allocation beyond the frozen record itself.

import { SITE_ART } from "./landmark-site.js";
import { CEDAR_ART } from "./decor/garden-cedar.js";
import { VOLCANO_CHANNEL_SEGMENTS } from "./volcano-seasons.js";

/**
 * The three flagship installation stories, one per active theme (parity: the
 * landmark stage vocabularies — CYBER bridge lift, GARDEN lashed stair →
 * lantern shrine, VOLCANO shore channel → new-coast breakwater).
 * @type {Readonly<Record<string, string>>}
 */
export const SITE_KIND = Object.freeze({
  CYBER: "crane-to-truss",
  GARDEN: "stair-to-lantern",
  VOLCANO: "channel-to-breakwater",
});

/**
 * Candidate validity horizon (ms) after the latest live confirmed change.
 * The planner's worst-case wait to the next selection boundary is
 * hold+arc+quiet+arc ≈ 34 s, so 45 s covers one full chance to frame with
 * margin — then the candidate expires unread if no selection lands on it
 * (a missed event, handled gracefully by the existing schedule).
 * @type {number}
 */
export const SITE_TTL_MS = 45_000;

/**
 * Feed-gap horizon (ms): a gap longer than this means the viewer's attention
 * left the pose stream (takeover / hidden tab / Observe off). Whatever the
 * ring shows on return is historical catch-up and re-baselines silently —
 * catch-up is never published as a fresh event.
 * @type {number}
 */
export const SITE_GAP_MS = 20_000;

/**
 * Framing radius per theme (world units): CYBER covers the worksite footprint
 * plus both approach chords (same bound as the signature crossing), GARDEN
 * the cedar site's stair→shrine axis, VOLCANO the shore channel plus the
 * breakwater shelf edge and the quiet inlet.
 * @type {Readonly<Record<string, number>>}
 */
export const SITE_RADIUS = Object.freeze({ CYBER: 6, GARDEN: 5, VOLCANO: 7 });

// ---- composition constants ------------------------------------------------
//
// Camera convention (renderer applyCameraPose): the camera sits at
// target + (sin(az)·cos(el), sin(el), cos(az)·cos(el))·dist and looks at the
// target. The hints below compose each installation's readable action from
// its open side; el stays above the theme sight-line floors the planner
// enforces (CYBER elMin 0.45).

/**
 * @typedef {{ az: number, el: number, dist: number }} SiteFrame
 */

/**
 * Frame hints per flagship site. CYBER looks down from the south-east into the
 * worksite from just beyond the worksite radius so the crane mast, jib and the
 * yard→seat truss read against the open pad instead of behind the arena towers
 * (the city blocks occlude a shallow sight-line at range); GARDEN looks from
 * the koi-pond side (north-west of the cedar) down the stair→shrine axis;
 * VOLCANO looks north-east from over the water so the shore channel recedes
 * with the breakwater shelf in the foreground and the island behind.
 * @type {Readonly<Record<string, SiteFrame>>}
 */
export const SITE_FRAME = Object.freeze({
  CYBER: Object.freeze({ az: 0.7, el: 0.9, dist: 12 }),
  GARDEN: Object.freeze({ az: -2.4, el: 0.38, dist: 14 }),
  VOLCANO: Object.freeze({ az: -2.35, el: 0.42, dist: 17 }),
});

// ---- arena site centers (derived from the frozen art — never hardcoded) ----
//
// Same discipline as the signature shots: recompute from the authored
// geometry so a layout tweak can never drift the framed target.

// CYBER — crane-to-truss: the hoist axis runs yard → seat; the readable
// center spans both ends (yard deck ≈ y 0.16, seat ≈ y 4.36).
const SITE_CYBER_CENTER = Object.freeze({
  x: (SITE_ART.seat.x + SITE_ART.yard.x) / 2,
  y: (SITE_ART.seat.y + SITE_ART.yard.y) / 2,
  z: (SITE_ART.seat.z + SITE_ART.yard.z) / 2,
});

// GARDEN — stair-to-lantern: root-bank stair at the waterline up to the
// shrine-seat lantern volume; center = midpoint of the cedar base and the
// shrine seat.
const SITE_GARDEN_CENTER = Object.freeze({
  x: (CEDAR_ART.base.x + CEDAR_ART.seat.x) / 2,
  y: (CEDAR_ART.base.ground + CEDAR_ART.seat.y) / 2,
  z: (CEDAR_ART.base.z + CEDAR_ART.seat.z) / 2,
});

// VOLCANO — channel-to-breakwater: the SHORE_RUN channel axis; the new-coast
// breakwater hugs it, so the channel midpoint IS the channel-to-breakwater
// axis center. Null only if the frozen segment contract ever drops SHORE_RUN
// (then VOLCANO publishes nothing — never a fabricated target).
const shoreRun = VOLCANO_CHANNEL_SEGMENTS.find((s) => s.id === "SHORE_RUN");
const SITE_VOLCANO_CENTER = shoreRun
  ? Object.freeze({
    x: (shoreRun.from.x + shoreRun.to.x) / 2,
    y: (shoreRun.from.y + shoreRun.to.y) / 2,
    z: (shoreRun.from.z + shoreRun.to.z) / 2,
  })
  : null;

/**
 * Arena site centers (scene coords, diorama space). The renderer uses these
 * for the arena modes; sandbox centers come from the cached site anchors
 * (window-gated by the renderer).
 * @type {Readonly<Record<string, { x: number, y: number, z: number } | null>>}
 */
export const SITE_ARENA_CENTER = Object.freeze({
  CYBER: SITE_CYBER_CENTER,
  GARDEN: SITE_GARDEN_CENTER,
  VOLCANO: SITE_VOLCANO_CENTER,
});

/**
 * Sandbox anchor lift (world units above the anchor ground): the candidate
 * center sits mid-height of the streamed site rig, not at its base plate.
 * @type {Readonly<Record<string, number>>}
 */
export const SITE_SANDBOX_Y_LIFT = Object.freeze({ CYBER: 2.2, GARDEN: 1.8 });

/**
 * @typedef {{ x: number, y: number, z: number }} SitePoint
 */

/**
 * The published candidate — frozen plain data, copied values only.
 * @typedef {Object} SiteCandidate
 * @property {string} id stable per-site identity ("site:<site_id>"); the same
 *   physical site keeps this id across generations
 * @property {number} generation live confirmed changes since the watch
 *   baseline (0 = never published)
 * @property {string} theme flagship theme the candidate belongs to
 * @property {string} kind installation story ("crane-to-truss" etc.)
 * @property {number} x @property {number} y @property {number} z center, scene coords
 * @property {number} radius framing radius (world units)
 * @property {number} expiresAt validity horizon, seconds (the
 *   performance.now()/1000 convention the planner's other candidates use)
 * @property {SiteFrame} frame composed framing hint for the readable action
 */

/**
 * @typedef {Object} SiteWatchContext
 * @property {string} theme active world theme
 * @property {boolean} sandbox true in sandbox mode
 * @property {number} nowMs current wall clock (ms, performance.now() domain)
 * @property {SitePoint | null} site loaded site center, or null when the
 *   site is missing / evicted / outside the streamed window
 */

/** Validate a raw pose into the slim shape the watch consumes (or null). */
function normalizePose(pose) {
  if (!pose || typeof pose !== "object") return null;
  const siteId = pose.site_id;
  if (typeof siteId !== "string" || siteId.length === 0) return null;
  const revision = pose.revision;
  if (!Number.isFinite(revision) || revision < 0) return null;
  const ring = pose.recent_outcomes;
  if (!Array.isArray(ring)) return null;
  const ids = [];
  for (const o of ring) {
    if (!o || typeof o !== "object" || typeof o.id !== "string") return null;
    ids.push(o.id);
  }
  return { siteId, revision, ids };
}

/**
 * Create the loaded-site watch. Feed it the confirmed landmark poses the
 * renderer already holds (the same stream the site rigs consume) while an
 * Observe session is active; ask for candidates each frame.
 *
 * Lifecycle: first contact (and every feed gap, site change and reset)
 * re-baselines silently — the watch only ever publishes in response to a
 * live confirmed change observed DURING the current watch.
 */
export function createSiteWatch() {
  /** @type {string | null} */ let siteId = null;
  /** @type {Set<string>} */ let seen = new Set();   // previous poll's ring ids
  let watermark = -1;                                // last seen pose revision
  let generation = 0;                                // live changes since baseline
  /** @type {number | null} */ let lastLiveMs = null;
  let framedGeneration = -1;                         // generation already framed
  /** @type {number | null} */ let lastTs = null;
  let events = 0;                                    // live-change polls (debug)
  let resets = 0;                                    // re-baselines (debug)
  /** @type {SiteCandidate | null} */ let lastCandidate = null;
  // worm#192: the planner's current resolved shot target. A framed generation
  // stays a valid candidate WHILE the shot still resolves to this site: the
  // planner's subject-integrity check and HOLD/FOLLOW retention only keep a
  // target while it is in the candidate list, so dropping the site the instant
  // it is marked framed would reframe away mid-shot and the frame hint would
  // never ease (the camera would stay wide). Once the shot moves on, the framed
  // generation is excluded — "occasionally", never habitual.
  /** @type {string | null} */ let activeTargetId = null;

  /** Silent re-baseline: everything in the ring is history, nothing is news. */
  function baseline(p, tsMs) {
    siteId = p.siteId;
    seen = new Set(p.ids);
    watermark = p.revision;
    generation = 0;
    lastLiveMs = null;
    framedGeneration = -1;
    activeTargetId = null;
    lastTs = tsMs;
    resets += 1;
  }

  return {
    /**
     * Consume one confirmed pose (read-only — the pose is never retained or
     * mutated). Invalid poses are ignored; a gap > SITE_GAP_MS re-baselines.
     * @param {any} pose frozen LandmarkPose (or anything shape-compatible)
     * @param {number} tsMs wall clock (ms) of this poll
     */
    observePose(pose, tsMs) {
      const p = normalizePose(pose);
      if (!p) return;
      const ts = +tsMs;
      if (!Number.isFinite(ts)) return;
      if (lastTs !== null && ts - lastTs > SITE_GAP_MS) { baseline(p, ts); return; }
      if (siteId === null) { baseline(p, ts); return; }        // first contact
      if (p.siteId !== siteId) { baseline(p, ts); return; }    // site changed
      // Live confirmed change: a new outcome id in the ring, or a revision
      // bump. A burst inside one poll is ONE event (one generation).
      let fresh = 0;
      for (const id of p.ids) if (!seen.has(id)) fresh += 1;
      if (fresh > 0 || p.revision > watermark) {
        generation += 1;
        lastLiveMs = ts;
        events += 1;
      }
      seen = new Set(p.ids);
      watermark = p.revision;
      lastTs = ts;
    },

    /**
     * Collect this frame's bounded candidate: at most ONE frozen record, or
     * null. Publishing requires a live change this watch, an open window,
     * the generation not yet framed, and a loaded site.
     * @param {SiteWatchContext} ctx
     * @returns {SiteCandidate | null}
     */
    candidates(ctx) {
      const theme = ctx && ctx.theme;
      const kind = SITE_KIND[theme];
      if (!kind) return null;                              // not a flagship
      if (theme === "VOLCANO" && ctx.sandbox === true) return null; // arena-only geography
      if (generation < 1 || lastLiveMs === null) return null;       // nothing live yet
      const nowMs = +ctx.nowMs;
      if (!Number.isFinite(nowMs)) return null;
      const site = ctx.site;
      if (!site || !Number.isFinite(site.x) || !Number.isFinite(site.y) || !Number.isFinite(site.z)) {
        return null;                                       // missing / evicted / unloaded
      }
      // worm#192: while the planner's shot still resolves to this site, the
      // candidate stays valid so the shot can complete. The planner drops any
      // target that leaves the candidate list (subject integrity reframes away,
      // and HOLD/FOLLOW retention only keeps a listed target), so neither the
      // framed marking nor the TTL window may pull the site mid-shot — that
      // would reframe before the frame hint eases (the planner extends the hold
      // to cover the ease) and the camera would stay wide. Once the shot moves
      // on both gates apply again: a framed generation is not re-published
      // ("occasionally", never habitual) and a stale candidate is skipped.
      const isActive = activeTargetId === `site:${siteId}`;
      if (!isActive) {
        if (nowMs - lastLiveMs > SITE_TTL_MS) return null;   // window closed
        if (framedGeneration === generation) return null;    // already framed once
      }
      const frame = SITE_FRAME[theme];
      lastCandidate = Object.freeze({
        id: `site:${siteId}`,
        generation,
        theme,
        kind,
        x: site.x,
        y: site.y,
        z: site.z,
        radius: SITE_RADIUS[theme],
        expiresAt: (lastLiveMs + SITE_TTL_MS) / 1000,
        frame: Object.freeze({ az: frame.az, el: frame.el, dist: frame.dist }),
      });
      return lastCandidate;
    },

    /**
     * Renderer feedback: the planner's selection resolved to this watch's
     * candidate. Marks the generation as framed so it is published at most
     * once per live change ("occasionally", never habitual).
     * @param {string} targetId the shot's resolved target id
     */
    observeFramed(targetId) {
      if (siteId !== null && targetId === `site:${siteId}`) framedGeneration = generation;
    },

    /**
     * Renderer feedback: the planner's current resolved shot target this frame.
     * While the shot resolves to this watch's candidate, a framed generation
     * stays a valid candidate (the planner only retains a target while it is in
     * the list); once the shot moves on to another target, the framed
     * generation is excluded. Read-only — never mutates the watch state except
     * the transient active-target marker.
     * @param {string | null} targetId the shot's resolved target id (or null)
     */
    observeShotTarget(targetId) {
      activeTargetId = typeof targetId === "string" ? targetId : null;
    },

    /**
     * Clear the watch (world switch, replay seek, theme hop). The next pose
     * is a first contact again — history, never catch-up news.
     * @param {string} [reason] debug label
     */
    reset(reason) {
      siteId = null;
      seen = new Set();
      watermark = -1;
      generation = 0;
      lastLiveMs = null;
      framedGeneration = -1;
      activeTargetId = null;
      lastTs = null;
      lastCandidate = null;
      resets += 1;
    },

    /** Frozen debug probe for the headless evidence harness. */
    snapshot() {
      return Object.freeze({
        siteId,
        generation,
        events,
        resets,
        watermark,
        lastLiveMs,
        framedGeneration,
        activeTargetId,
        candidate: lastCandidate,
      });
    },
  };
}