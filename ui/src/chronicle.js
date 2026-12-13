// The World Scribe (worm#66): typed ChronicleEvents + deterministic world
// mutation, so play and GitOps history become persistent architecture.
//
// Every milestone — high-score run, epic crash site, stuck-escape, merged PR
// (baked at CI build time into chronicle-gitops.js), reactive LLM surge —
// appends one typed ChronicleEvent. The event LOG is the persistent record
// (lore, scrubber, HUD); the WORLD mutation it drives is slot-based and lives
// in world-ledger.js (worm#106):
//
//   CRASH_SITE   → log/lore only. Death used to stamp voxel ruin piles; it no
//                  longer touches terrain — the nearest architecture slot takes
//                  a DAMAGE/COLLAPSE mutation from the World Mutation Ledger.
//   HIGH_SCORE   → neon boulevards / mature district (trail cells become
//                  open BOULEVARD, clearing district blocks into lit paths).
//                  The one chronicle kind that still stamps terrain: a
//                  boulevard is authored path, not a debris pile.
//   STUCK_ESCAPE → log/lore only. No reclaim patches (worm#106).
//   LLM_SURGE    → log/lore only. No beacon pillars (worm#106).
//
// GitOps history (worm#109) is READ-ONLY FEED DATA, never map geometry:
//   MERGED_PR / GITOPS_COMMIT → Living World Feed entries only — they never
//   spawn voxel obelisks/billboards (the pre-#109 monuments are gone; the
//   chronicle-log entries stay so the feed can render them).
//
// Landmark project history (worm#178, epic H leaf 5) is READ-ONLY FEED
// PROVENANCE, converted from the server's bounded recent_outcomes ring:
//   LANDMARK_MILESTONE → one Living World Feed row per confirmed transition.
//   The site is a server-side project with no scene position yet: x,y is a
//   deterministic RECORD anchor, never a focus target. No terrain, no worm
//   interaction, no replay input — the world owns the project; the renderer
//   only records it.
//
// Determinism contract (the issue's acceptance criterion): the world is a
// pure function of (seed, chronicle, ledger). Overlay footprints depend ONLY
// on (kind, x, y, geometry data) — never on timestamps or store sequence — and
// contested cells resolve through the total order (overlay rank, geometry
// hash, event id), independent of log order. Same seed + same chronicle ⇒
// same world, on every client, after any eviction or reload.
//
// Pure module: no DOM at import time (localStorage is feature-detected and
// quota-guarded, the stuck-guard pattern), no three.js, no event bus. Unit
// tests: ui/test/chronicle.test.mjs.

import { storageKey } from "./preview-base.js";

// ---------------------------------------------------------------------------
// Event vocabulary
// ---------------------------------------------------------------------------

/** Typed milestone kinds. Adding a kind = adding it here + a footprint rule
 *  (a kind MAY omit the footprint rule — GitOps, World Director, and Resident
 *  feed kinds are read-only and stamp no terrain). */
const CHRONICLE_KINDS = ["HIGH_SCORE", "CRASH_SITE", "STUCK_ESCAPE", "MERGED_PR", "LLM_SURGE", "GITOPS_COMMIT", "WORLD_BUILD", "WORLD_REPAIR", "WORLD_FRONT", "WORLD_MATURE", "RESIDENT_MILESTONE", "WORLD_JOURNAL", "WORM_DAMAGE", "LANDMARK_MILESTONE"];

// Stable numeric salts per kind (mixing material for geometry hashes).
const KIND_SALT = {
  HIGH_SCORE: 0x485343, CRASH_SITE: 0x435253, STUCK_ESCAPE: 0x535445,
  MERGED_PR: 0x4d5052, LLM_SURGE: 0x4c4c4d, GITOPS_COMMIT: 0x47434d,
  WORLD_BUILD: 0x574244, WORLD_REPAIR: 0x575250, WORLD_FRONT: 0x574652, WORLD_MATURE: 0x574d54,
  RESIDENT_MILESTONE: 0x524553, // "RES"
  WORLD_JOURNAL: 0x574a4c, // "WJL"
  WORM_DAMAGE: 0x57444d, // "WDM" — worm building contact/damage (#204)
  LANDMARK_MILESTONE: 0x4c4d4d, // "LMM" — landmark project outcome (#178)
};

// Overlay codes. The numeric value IS the layer rank: when two events claim
// the same cell, the higher code wins, so the world stays stable no matter
// what order events arrive in.
//
// DEPRECATED (worm#106 / worm#109): RUIN / OBELISK / BILLBOARD / RECLAIM /
// BEACON no longer stamp terrain — the destructive voxel piles fought the
// authored architecture, and GitOps kinds are read-only feed entries. They
// stay in the vocabulary for wire/history compatibility (old persisted
// chronicles normalize fine; their footprints simply yield no cells).
// BOULEVARD is the only code footprint() still emits.
const OV = { NONE: 0, BEACON: 1, RECLAIM: 2, BOULEVARD: 3, RUIN: 4, OBELISK: 5, BILLBOARD: 6 };
const OV_NAME = { 0: "none", 1: "beacon", 2: "reclaim", 3: "boulevard", 4: "ruin", 5: "obelisk", 6: "billboard" };

// Trail bounds (worm#66): the high-score boulevard is sampled while the run
// plays and baked into the event at run end — bounded so events stay small
// enough to persist (localStorage) and cheap to layer.
const TRAIL_SAMPLE_STRIDE = 4;  // sample the head every N steps
const TRAIL_SAMPLE_CAP = 48;    // samples kept per run (~192 steps covered)
const TRAIL_PATH_CAP = 256;     // interpolated boulevard cells per event

/** Chronicle store capacity (oldest local events dropped; GitOps seed never). */
const CHRONICLE_CAP = 256;
const CHRONICLE_KEY = "***";
const CHRONICLE_PREF_KEY = "***";

// Master-toggle pref (opt-out like worm-clouds): default ON; private mode
// degrades to ON. main.js persists flips under the same key.
function loadPref() {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(storageKey(CHRONICLE_PREF_KEY)) !== "0" : true;
  } catch (e) { return true; }
}

// ---------------------------------------------------------------------------
// Deterministic integer hash — MOVED HERE from sandbox.js (worm#66) so the
// chronicle and the terrain share one mixer with a single source of truth.
// 32-bit integer math only (Math.imul / xor / shifts): identical across
// platforms and JS engines. sandbox.js re-exports it for existing callers.
// ---------------------------------------------------------------------------
function hashCell(seed, x, y) {
  let h = (seed | 0) ^ Math.imul(x | 0, 0x27d4eb2f) ^ Math.imul(y | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

// ---------------------------------------------------------------------------
// Event construction + normalization
// ---------------------------------------------------------------------------

const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.floor(+v || 0)));
const clampUnit = (v) => Math.max(0, Math.min(1, +v || 0));
const str = (v, max) => String(v == null ? "" : v).slice(0, max);

// Geometry-relevant payload sanitizers, per kind. Everything NOT touched here
// (timestamps, seq, ids) is display-only and never reaches the world.
function sanitizeData(kind, data) {
  const d = data && typeof data === "object" ? data : {};
  switch (kind) {
    case "HIGH_SCORE": {
      const trail = Array.isArray(d.trail) ? d.trail
        .filter((p) => p && Number.isFinite(+p.x) && Number.isFinite(+p.y))
        .slice(0, TRAIL_PATH_CAP)
        .map((p) => ({ x: clampInt(p.x, -1e7, 1e7), y: clampInt(p.y, -1e7, 1e7) }))
        : [];
      return { score: clampInt(d.score, 0, 1e9), trail };
    }
    case "CRASH_SITE":
      return {
        intensity: clampUnit(d.intensity === undefined ? 0.5 : d.intensity),
        score: clampInt(d.score, 0, 1e9),
        length: clampInt(d.length, 0, 1e6),
      };
    case "STUCK_ESCAPE":
      return {
        ticks: clampInt(d.ticks, 0, 1e9),
        trigger: str(d.trigger, 24),
        resolution: str(d.resolution, 24),
      };
    case "MERGED_PR":
      return {
        pr: clampInt(d.pr, 0, 1e9),
        title: str(d.title, 120),
        author: str(d.author, 40),
        mergedAt: clampInt(d.mergedAt, 0, 1e15),
        lore: str(d.lore, 200),
      };
    case "LLM_SURGE":
      return {
        tier: str(d.tier, 16),
        workers: clampInt(d.workers, 0, 1e9),
        severity: str(d.severity, 12),
        intensity: clampUnit(d.intensity === undefined ? 0.65 : d.intensity),
      };
    case "GITOPS_COMMIT":
      // Read-only feed payload (worm#109): commit metadata baked from the
      // HEAD branch. Display-only — never reaches world geometry.
      return {
        sha: str(d.sha, 40),
        message: str(d.message, 120),
        author: str(d.author, 40),
        branch: str(d.branch, 80),
      };
    case "WORLD_BUILD":
    case "WORLD_MATURE":
      // World Director feed rows (worm#108): the mutation itself lives in the
      // World Mutation Ledger — this payload is display-only lore.
      return {
        bp: str(d.bp, 40),
        district: str(d.district, 16),
      };
    case "WORLD_REPAIR":
      return {
        district: str(d.district, 16),
      };
    case "WORLD_FRONT":
      return {
        weather: str(d.weather, 24),
      };
    case "RESIDENT_MILESTONE":
      // Named-NPC life milestone (worm#110): log + Living World Feed only —
      // residents witness the world, they never reshape it (worm#106/#109
      // philosophy). x,y anchor the feed row's camera focus, nothing else.
      return {
        resident: str(d.resident, 40),
        archetype: str(d.archetype, 16),
        milestone: str(d.milestone, 24),
        detail: str(d.detail, 120),
      };
    case "WORLD_JOURNAL":
      // NPC World Journal (worm#112): the once-daily entry a resident wrote
      // about the world (server-generated, KV-cached). Log + feed only — the
      // x,y anchor is the author's position (camera focus), nothing else.
      return {
        resident: str(d.resident, 40),
        archetype: str(d.archetype, 16),
        text: str(d.text, 240),
        source: str(d.source, 8),
      };
    case "WORM_DAMAGE":
      // Worm-to-structure contact (worm#204): spatial Chronicle / Feed record
      // of a building damaged by the main worm (terrain mutation lives in the
      // World Mutation Ledger).
      return {
        sx: clampInt(d.sx, -1e6, 1e6),
        sy: clampInt(d.sy, -1e6, 1e6),
        amount: clampInt(d.amount, 0, 10),
        large: !!d.large,
        authored: !!d.authored,
      };
    case "LANDMARK_MILESTONE":
      // Landmark project outcome (worm#178, epic H leaf 5): one row per
      // confirmed server transition, converted from the bounded
      // recent_outcomes ring. Feed-only provenance — the site is a
      // server-side project with no scene position yet, so x,y is a
      // deterministic RECORD anchor (never a focus target) and nothing
      // here reaches world geometry, the worm, or the replay.
      return {
        site: str(d.site, 40),
        outcome: str(d.outcome, 64),
        change: str(d.change, 64),
        resident: str(d.resident, 40),
        archetype: str(d.archetype, 16),
        action: str(d.action, 24),
        detail: str(d.detail, 160),
        cycle: clampInt(d.cycle, 0, 1e9),
        revision: clampInt(d.revision, 0, 1e9),
        delay: clampInt(d.delay, 0, 1e9),
      };
    default:
      return null;
  }
}

/**
 * Build + validate one typed ChronicleEvent. Returns null for anything the
 * world layer must refuse (unknown kind, non-finite coords) — emitters run
 * inside the game loop and must never throw into it.
 *
 * @param {string} kind  one of CHRONICLE_KINDS
 * @param {number} x @param {number} y  world anchor (integers after normalization)
 * @param {object} [data]  kind-specific payload (sanitized per kind)
 * @param {{ seed?: number|null, t?: number, id?: string }} [opts]
 * @returns {object|null} normalized event, or null
 */
function makeEvent(kind, x, y, data = {}, opts = {}) {
  if (!CHRONICLE_KINDS.includes(kind)) return null;
  if (!Number.isFinite(+x) || !Number.isFinite(+y)) return null;
  const clean = sanitizeData(kind, data);
  if (!clean) return null;
  const t = Number.isFinite(+opts.t) ? Math.floor(+opts.t) : Date.now();
  const seed = opts.seed === undefined ? null : (Number.isFinite(+opts.seed) ? ((+opts.seed) | 0) : null);
  return {
    v: 1,
    id: typeof opts.id === "string" && opts.id ? opts.id.slice(0, 64) : "",
    kind,
    seed,
    x: clampInt(x, -1e7, 1e7),
    y: clampInt(y, -1e7, 1e7),
    t,
    data: clean,
    seq: 0, // assigned by the store on append
  };
}

// ---------------------------------------------------------------------------
// Geometry: footprints + the deterministic overlay index
// ---------------------------------------------------------------------------

// Crash-site radius: 1..3 Chebyshev cells from intensity ("epic" crashes
// leave bigger ruin fields). Pure function of the sanitized payload.
function crashRadius(ev) {
  return 1 + Math.round(clampUnit(ev.data.intensity) * 2);
}
// Stuck-escape reclaim radius: 1..2 cells, keyed off the anchor hash.
function reclaimRadius(ev) {
  return 1 + (hashCell(KIND_SALT.STUCK_ESCAPE ^ 0xabcdef, ev.x, ev.y) % 2);
}

// Geometry signature per kind — everything a footprint depends on beyond
// (kind, x, y). Feeds the geometry hash used to break contested-cell ties
// WITHOUT consulting timestamps/seq, so re-recorded identical history always
// resolves the same way.
function geometrySig(ev) {
  switch (ev.kind) {
    case "CRASH_SITE": return crashRadius(ev);
    case "HIGH_SCORE": return (ev.data.trail || []).length;
    case "MERGED_PR": return ev.data.pr | 0;
    case "STUCK_ESCAPE": return reclaimRadius(ev);
    case "LLM_SURGE": return ev.data.tier === "overload" ? 2 : 1;
    default: return 0;
  }
}

// Deterministic per-event geometry hash (no wall-clock, no seq).
function geometryHash(ev) {
  return hashCell(Math.imul(geometrySig(ev), 0x9e3779b1) ^ (KIND_SALT[ev.kind] || 0), ev.x, ev.y);
}

// One overlay cell descriptor.
// @returns {{x:number,y:number,code:number,h:number,tint:number,flags:number}}
//
// worm#106: only HIGH_SCORE stamps terrain (boulevards are authored path, not
// debris). The destructive codes — RUIN (CRASH_SITE), OBELISK + BILLBOARD
// (MERGED_PR), RECLAIM (STUCK_ESCAPE), BEACON (LLM_SURGE) — yielded no cells:
// their events stay in the log for lore/scrubber/HUD, and the world changes
// they cause now happen through slot-based World Mutation Ledger mutations
// (world-ledger.js), never raw voxel piles on the landscape.
function* footprint(ev) {
  const { x, y } = ev;
  const inSafe = (cx, cy) => Math.max(Math.abs(cx), Math.abs(cy)) <= SAFE_ZONE;
  switch (ev.kind) {
    case "HIGH_SCORE": {
      const trail = ev.data.trail || [];
      for (const p of trail) {
        if (inSafe(p.x, p.y)) continue;
        const h = hashCell(KIND_SALT.HIGH_SCORE ^ 0x77, p.x, p.y);
        // flags bit1: boulevard pylon (mature-district upgrade every few cells)
        yield { x: p.x, y: p.y, code: OV.BOULEVARD, h: 0.5 + ((h % 100) / 100) * 0.5, tint: (h >>> 8) & 3, flags: (h % 5) === 0 ? 2 : 0 };
      }
      break;
    }
    default:
      // CRASH_SITE / MERGED_PR / GITOPS_COMMIT / STUCK_ESCAPE / LLM_SURGE /
      // WORLD_BUILD / WORLD_REPAIR / WORLD_FRONT / WORLD_MATURE /
      // RESIDENT_MILESTONE / WORLD_JOURNAL / WORM_DAMAGE /
      // LANDMARK_MILESTONE: log + lore / read-only feed only — no terrain.
      break;
  }
}

// Spawn safe zone — sandbox.js owns the authoritative SAFE_RADIUS and passes
// it in; this default keeps the standalone index builder usable (and matches
// sandbox.js's value). sandbox.js's cellAt/cellSolid early-return on the zone
// anyway, so overlays can never trap or block the spawn.
const SAFE_ZONE = 3;

/**
 * Pure overlay index: cellKey "x,y" → winning overlay descriptor (+ lore for
 * billboards). Layering is a total order — rank (code) desc, geometry hash
 * desc, event id asc — so the result is independent of event order in the
 * log. Events inside the spawn safe zone are skipped (pristine spawn).
 *
 * @param {Record<string, any>[]} events  normalized ChronicleEvents (any order)
 * @param {number} [safeRadius]
 * @returns {Map<string, Record<string, any>>}
 */
function buildOverlayIndex(events, safeRadius = SAFE_ZONE) {
  const map = new Map();
  for (const ev of events) {
    const gh = geometryHash(ev);
    for (const cell of footprint(ev)) {
      if (Math.max(Math.abs(cell.x), Math.abs(cell.y)) <= safeRadius) continue;
      const key = cell.x + ":" + cell.y;
      const prev = map.get(key);
      if (!prev || cell.code > prev.code ||
          (cell.code === prev.code && (gh > prev.gh || (gh === prev.gh && ev.id < prev.id)))) {
        map.set(key, { ...cell, gh, id: ev.id, kind: ev.kind, lore: loreFor(ev), seed: ev.seed, t: ev.t });
      }
    }
  }
  return map;
}

// Landmark action-key fallbacks (worm#178): the server's `detail` is already
// a verb+component+consequence phrase for every recorded outcome, so these
// only fire on a defensively-empty detail. Keys mirror landmark::OutcomeAction.
const LANDMARK_ACTION_PHRASES = Object.freeze({
  SECURED_HOLD: "secures a hold over the finished work",
  COMPLETED_REPAIR: "completes the bounded repair",
  STAGE_COMPLETE: "sees the stage through to its target",
  RENEWED_SITE: "renews the site for the next cycle",
  DIVERTED_SHIPMENT: "diverts a shipment away from the work",
  ODD_DETAIL: "leaves one odd detail behind",
});

// Display lore for one event (billboards + HUD). Deterministic: built only
// from sanitized geometry/display fields, never from wall-clock.
function loreFor(ev) {
  if (!ev || typeof ev !== "object") return "";
  const d = ev.data || {};
  switch (ev.kind) {
    case "MERGED_PR":
      return d.lore || `PR #${d.pr} — ${d.title}`.slice(0, 200);
    case "HIGH_SCORE":
      return `high-score run — ${d.score} pts (trail ${Array.isArray(d.trail) ? d.trail.length : 0} cells)`;
    case "CRASH_SITE":
      return (d.intensity >= 0.75 ? "epic crash site" : "crash site") + ` — ${d.score} pts at length ${d.length}`;
    case "STUCK_ESCAPE":
      return `stuck-escape — broke out after ${d.ticks} ticks (${d.resolution || "escaped"})`;
    case "LLM_SURGE":
      return `${d.tier || "surge"} LLM surge — ${d.workers} workers in flight`;
    case "GITOPS_COMMIT":
      return `commit ${String(d.sha || "").slice(0, 7)} on ${d.branch || "HEAD"} — ${d.message}`.slice(0, 200);
    case "WORLD_BUILD":
      return `new construction — ${d.bp || "a structure"} rises in district ${d.district}`.slice(0, 200);
    case "WORLD_MATURE":
      return `district maturing — ${d.bp || "a structure"} fills out district ${d.district}`.slice(0, 200);
    case "WORLD_REPAIR":
      return `repair — a damaged structure in district ${d.district} is restored`.slice(0, 200);
    case "WORLD_FRONT":
      return `weather front — ${d.weather} rolls over the district`.slice(0, 200);
    case "RESIDENT_MILESTONE":
      return `${d.resident || "a resident"} — ${d.detail || "lives on"}`.slice(0, 200);
    case "WORLD_JOURNAL":
      return `${d.resident || "a resident"} writes: ${d.text || "the day passes"}`.slice(0, 300);
    case "WORM_DAMAGE":
      return (d.large ? "worm crashed into a tower" : "worm damaged a building")
        + (d.amount > 1 ? ` (heavy impact, -${d.amount} tiers)` : d.authored ? " (downtown graze)" : "");
    case "LANDMARK_MILESTONE": {
      // Server actor + the server's own verb/component/consequence phrase,
      // scoped to (site, cycle, revision). A nameless outcome stays nameless:
      // the row never fabricates an actor, and a capped diversion delay is
      // part of the consequence so it rides the row.
      const phrase = d.detail || LANDMARK_ACTION_PHRASES[d.action] || "records a change at the landmark";
      const actor = d.resident ? `${d.resident} ` : "";
      const delay = d.delay > 0 ? ` · ${Math.max(1, Math.round(d.delay / 1000))}s delay` : "";
      return `${actor}${phrase} at ${d.site || "the landmark"} · cycle ${d.cycle} · rev ${d.revision}${delay}`.slice(0, 200);
    }
    default:
      return "";
  }
}

/**
 * Overlay lookup with a per-chronicle rev cache. Returns the winning overlay
 * for a cell or null. `chron` is a createChronicle() instance; sandbox.js
 * calls this from cellAt/cellSolid/cellBlocked/createChunkStream.
 */
function overlayOf(chron, x, y, safeRadius = SAFE_ZONE) {
  if (!chron || typeof chron.overlayIndex !== "function") return null;
  const map = chron.overlayIndex(safeRadius);
  if (!map) return null;
  return map.get(x + ":" + y) || null;
}

// ---------------------------------------------------------------------------
// Trail sampling (high-score boulevard path)
// ---------------------------------------------------------------------------

/**
 * Sample the run trail: push a copy of `head` every TRAIL_SAMPLE_STRIDE steps,
 * up to TRAIL_SAMPLE_CAP samples, skipping positions that did not move.
 * Mutates `trail` in place (it is per-run game state); pure inputs otherwise.
 * @param {{x:number,y:number}[]} trail
 * @param {{x:number,y:number}} head
 * @param {number} step  current step counter (1-based)
 */
function appendTrailSample(trail, head, step) {
  if (!Array.isArray(trail) || !head) return;
  if (step % TRAIL_SAMPLE_STRIDE !== 0) return;
  if (trail.length >= TRAIL_SAMPLE_CAP) return;
  const last = trail[trail.length - 1];
  if (last && last.x === (head.x | 0) && last.y === (head.y | 0)) return;
  trail.push({ x: head.x | 0, y: head.y | 0 });
}

/**
 * Bake a sampled trail into a contiguous boulevard path: L-shaped segments
 * (x first, then y — deterministic) between consecutive samples, deduped,
 * capped at `cap` cells (the run's origin path wins).
 * @param {{x:number,y:number}[]} samples
 * @param {number} [cap]
 * @returns {{x:number,y:number}[]}
 */
function interpolateTrail(samples, cap = TRAIL_PATH_CAP) {
  const out = [];
  const seen = new Set();
  const push = (x, y) => {
    if (out.length >= cap) return;
    const k = x + ":" + y;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ x, y });
  };
  if (!Array.isArray(samples) || !samples.length) return out;
  push(samples[0].x | 0, samples[0].y | 0);
  for (let i = 1; i < samples.length && out.length < cap; i++) {
    const a = samples[i - 1], b = samples[i];
    const sx = Math.sign((b.x | 0) - (a.x | 0)), sy = Math.sign((b.y | 0) - (a.y | 0));
    let cx = a.x | 0, cy = a.y | 0;
    while (cx !== (b.x | 0) && out.length < cap) { cx += sx; push(cx, cy); }
    while (cy !== (b.y | 0) && out.length < cap) { cy += sy; push(cx, cy); }
  }
  return out;
}

// "Epic" scales with the run: score + body length, bounded 0.25..1.
function crashIntensity(score, length) {
  return Math.min(1, 0.25 + (Math.max(0, +score || 0)) / 400 + (Math.max(0, +length || 0)) / 60);
}

// ---------------------------------------------------------------------------
// Chronicle store
// ---------------------------------------------------------------------------

// Feature-detected storage (private mode / node degrade to in-memory only —
// the stuck-guard pattern). Resolved per call so tests can inject.
function defaultStorage() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch (e) { return null; }
}

function normalizeStored(ev) {
  if (!ev || typeof ev !== "object") return null;
  if (!CHRONICLE_KINDS.includes(ev.kind)) return null;
  if (!Number.isFinite(+ev.x) || !Number.isFinite(+ev.y)) return null;
  const data = sanitizeData(ev.kind, ev.data);
  if (!data) return null;
  return {
    v: 1,
    id: typeof ev.id === "string" ? ev.id.slice(0, 64) : "",
    kind: ev.kind,
    seed: Number.isFinite(+ev.seed) ? (+ev.seed) | 0 : null,
    x: clampInt(ev.x, -1e7, 1e7),
    y: clampInt(ev.y, -1e7, 1e7),
    t: Number.isFinite(+ev.t) ? Math.floor(+ev.t) : 0,
    data,
    seq: Number.isFinite(+ev.seq) ? Math.floor(+ev.seq) : 0,
  };
}

/**
 * Bounded, persisted ChronicleEvent log. Local (play) events append with a
 * monotonic seq and mirror to localStorage (feature-detected, quota-guarded,
 * capacity-capped oldest-first); the GitOps seed (HEAD-branch PR + commit
 * feed entries, worm#109) is merged in canonical order and never evicted.
 * `rev` bumps on
 * every mutation so consumers (chunk streams) can invalidate caches.
 *
 * @param {{ storage?: Pick<Storage, "getItem" | "setItem">|null, capacity?: number, seedEvents?: Record<string, any>[], enabled?: boolean }} [opts]
 */
function createChronicle(opts = {}) {
  const capacity = clampInt(opts.capacity === undefined ? CHRONICLE_CAP : opts.capacity, 1, 4096);
  const storage = opts.storage !== undefined ? opts.storage : defaultStorage();
  // Master toggle: explicit opt wins, else the persisted pref (default ON).
  let enabled = opts.enabled !== undefined ? !!opts.enabled : loadPref();
  /** GitOps seed events — canonical (sorted by PR number), never evicted. */
  const seedEvents = (Array.isArray(opts.seedEvents) ? opts.seedEvents : [])
    .map(normalizeStored)
    .filter(Boolean)
    .sort((a, b) => (a.data.pr | 0) - (b.data.pr | 0) || (a.id < b.id ? -1 : 1));
  /** @type {NonNullable<ReturnType<typeof normalizeStored>>[]} */ let local = [];
  let seqCounter = 0;
  let rev = 0;
  /** @type {{rev:number, safeRadius:number, map:Map}|null} */
  let idxCache = null;
  const ids = new Set(seedEvents.map((e) => e.id).filter(Boolean));

  function load() {
    if (!storage) return;
    try {
      const raw = storage.getItem(storageKey(CHRONICLE_KEY));
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return;
      local = arr.map(normalizeStored).filter(Boolean).slice(-capacity);
      for (const e of local) {
        if (e.id) ids.add(e.id);
        if (e.seq > seqCounter) seqCounter = e.seq;
      }
    } catch (e) { /* private mode / corrupt blob — start fresh */ }
  }

  function save() {
    if (!storage) return;
    try { storage.setItem(storageKey(CHRONICLE_KEY), JSON.stringify(local)); } catch (e) { /* quota / private mode — in-memory only */ }
  }

  function allEvents() {
    return seedEvents.concat(local);
  }

  /**
   * Append one milestone. Returns the stored event (with seq assigned), or
   * null when the event is invalid or a duplicate id (GitOps re-merges and
   * double-fired emitters are no-ops).
   */
  function append(ev) {
    if (!enabled) return null; // toggle OFF: nothing new is recorded
    const e = normalizeStored(ev);
    if (!e) return null;
    // Auto ids number with the seq they are about to receive, so id and seq
    // stay readable as one monotonic series.
    if (!e.id) e.id = `auto-${String(seqCounter + 1).padStart(6, "0")}-${geometryHash(e).toString(36)}`;
    if (ids.has(e.id)) return null;
    ids.add(e.id);
    e.seq = ++seqCounter;
    local.push(e);
    while (local.length > capacity) local.shift();
    rev++;
    idxCache = null;
    save();
    return e;
  }

  /** Drop all local (play) events; the GitOps seed stays. */
  function clear() {
    if (!local.length) return 0;
    const n = local.length;
    for (const e of local) if (e.id) ids.delete(e.id);
    local = [];
    rev++;
    idxCache = null;
    save();
    return n;
  }

  /**
   * Master toggle (worm#66 review). OFF gates append() and overlay reads —
   * the world falls back to its base terrain while stored events survive for
   * the next ON. Bumps rev so chunk caches and the renderer rebuild.
   */
  function setEnabled(on) {
    const next = !!on;
    if (next === enabled) return enabled;
    enabled = next;
    rev++;
    idxCache = null;
    return enabled;
  }
  function isEnabled() { return enabled; }

  /** Cached overlay index (rebuilt when rev or safeRadius changes). */
  function overlayIndex(safeRadius = SAFE_ZONE) {
    if (!enabled) return new Map(); // toggle OFF: base world, no overlays
    const r = safeRadius === undefined ? SAFE_ZONE : safeRadius;
    if (idxCache && idxCache.rev === rev && idxCache.safeRadius === r) return idxCache.map;
    idxCache = { rev, safeRadius: r, map: buildOverlayIndex(allEvents(), r) };
    return idxCache.map;
  }

  function stats() {
    const byKind = {};
    for (const k of CHRONICLE_KINDS) byKind[k] = 0;
    for (const e of allEvents()) byKind[e.kind] = (byKind[e.kind] || 0) + 1;
    return {
      total: allEvents().length,
      local: local.length,
      gitops: seedEvents.length,
      capacity,
      rev,
      enabled,
      byKind,
    };
  }

  /** Display-ordered events (GitOps canonical first, then append order). */
  function events() { return allEvents(); }

  load();
  const chron = {
    append, clear, events, stats, setEnabled, isEnabled,
    rev: () => rev,
    overlayIndex: (safeRadius) => overlayIndex(safeRadius),
    overlayOf: (x, y, safeRadius) => overlayOf(chron, x, y, safeRadius),
  };
  return chron;
}

export {
  CHRONICLE_KINDS, KIND_SALT, OV, OV_NAME,
  TRAIL_SAMPLE_STRIDE, TRAIL_SAMPLE_CAP, TRAIL_PATH_CAP,
  CHRONICLE_CAP, CHRONICLE_KEY, CHRONICLE_PREF_KEY, SAFE_ZONE,
  hashCell, makeEvent, buildOverlayIndex, overlayOf, loreFor,
  crashRadius, reclaimRadius, geometrySig, geometryHash,
  appendTrailSample, interpolateTrail, crashIntensity,
  createChronicle, defaultStorage, normalizeStored,
};
