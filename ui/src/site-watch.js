// Loaded-site candidates for the Observe planner (read-only consumer of the
// confirmed landmark pose stream). First contact and gaps > SITE_GAP_MS
// silently re-baseline so historical catch-up is never published as live news.

import { SITE_ART } from "./landmark-site.js";
import { CEDAR_ART } from "./decor/garden-cedar.js";
import { VOLCANO_CHANNEL_SEGMENTS } from "./volcano-seasons.js";

export const SITE_KIND = Object.freeze({
  CYBER: "crane-to-truss",
  GARDEN: "stair-to-lantern",
  VOLCANO: "channel-to-breakwater",
});

// Covers worst-case planner wait to the next selection boundary (~34 s) with margin.
export const SITE_TTL_MS = 45_000;

// Gaps longer than this mean attention left the stream; silently re-baseline on return.
export const SITE_GAP_MS = 20_000;

export const SITE_RADIUS = Object.freeze({ CYBER: 6, GARDEN: 5, VOLCANO: 7 });

// Frame hints per flagship site (el stays above planner sight-line floors, e.g. CYBER elMin 0.45).
export const SITE_FRAME = Object.freeze({
  CYBER: Object.freeze({ az: 0.7, el: 0.9, dist: 12 }),
  GARDEN: Object.freeze({ az: -2.4, el: 0.38, dist: 14 }),
  VOLCANO: Object.freeze({ az: -2.35, el: 0.42, dist: 17 }),
});

// Arena site centers derived from authored geometry so layout tweaks never drift targets.
const SITE_CYBER_CENTER = Object.freeze({
  x: (SITE_ART.seat.x + SITE_ART.yard.x) / 2,
  y: (SITE_ART.seat.y + SITE_ART.yard.y) / 2,
  z: (SITE_ART.seat.z + SITE_ART.yard.z) / 2,
});

const SITE_GARDEN_CENTER = Object.freeze({
  x: (CEDAR_ART.base.x + CEDAR_ART.seat.x) / 2,
  y: (CEDAR_ART.base.ground + CEDAR_ART.seat.y) / 2,
  z: (CEDAR_ART.base.z + CEDAR_ART.seat.z) / 2,
});

// Null if SHORE_RUN is ever dropped (never fabricate a target).
const shoreRun = VOLCANO_CHANNEL_SEGMENTS.find((s) => s.id === "SHORE_RUN");
const SITE_VOLCANO_CENTER = shoreRun
  ? Object.freeze({
    x: (shoreRun.from.x + shoreRun.to.x) / 2,
    y: (shoreRun.from.y + shoreRun.to.y) / 2,
    z: (shoreRun.from.z + shoreRun.to.z) / 2,
  })
  : null;

export const SITE_ARENA_CENTER = Object.freeze({
  CYBER: SITE_CYBER_CENTER,
  GARDEN: SITE_GARDEN_CENTER,
  VOLCANO: SITE_VOLCANO_CENTER,
});

// Lift sandbox anchor center to mid-height of the streamed site rig.
export const SITE_SANDBOX_Y_LIFT = Object.freeze({ CYBER: 2.2, GARDEN: 1.8 });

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

export function createSiteWatch() {
  let siteId = null;
  let seen = new Set();
  let watermark = -1;
  let generation = 0;
  let lastLiveMs = null;
  let framedGeneration = -1;
  let lastTs = null;
  let events = 0;
  let resets = 0;
  let lastCandidate = null;
  let activeTargetId = null;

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
    observePose(pose, tsMs) {
      const p = normalizePose(pose);
      if (!p) return;
      const ts = +tsMs;
      if (!Number.isFinite(ts)) return;
      if (lastTs !== null && ts - lastTs > SITE_GAP_MS) { baseline(p, ts); return; }
      if (siteId === null) { baseline(p, ts); return; }
      if (p.siteId !== siteId) { baseline(p, ts); return; }
      // Collapse all new outcomes in a single poll into one generation.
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

    candidates(ctx) {
      const theme = ctx && ctx.theme;
      const kind = SITE_KIND[theme];
      if (!kind) return null;
      if (theme === "VOLCANO" && ctx.sandbox === true) return null;
      if (generation < 1 || lastLiveMs === null) return null;
      const nowMs = +ctx.nowMs;
      if (!Number.isFinite(nowMs)) return null;
      const site = ctx.site;
      if (!site || !Number.isFinite(site.x) || !Number.isFinite(site.y) || !Number.isFinite(site.z)) {
        return null;
      }
      // Keep the candidate listed while the planner is actively framing it;
      // otherwise subject-integrity checks would abort the shot mid-ease.
      const isActive = activeTargetId === `site:${siteId}`;
      if (!isActive) {
        if (nowMs - lastLiveMs > SITE_TTL_MS) return null;
        if (framedGeneration === generation) return null;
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

    observeFramed(targetId) {
      if (siteId !== null && targetId === `site:${siteId}`) framedGeneration = generation;
    },

    observeShotTarget(targetId) {
      activeTargetId = typeof targetId === "string" ? targetId : null;
    },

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