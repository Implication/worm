// Server World bridge (worm#111): hydrate the client's Living World — the
// World Mutation Ledger, the Living World Feed and the resident/director
// summaries — from the headless server world served at `/api/world/:theme`.
//
// The server (src/world_sim.rs) evolves the same Living World systems lazily
// on HTTP traffic and persists them in the Spin KV checkpoint, so a world
// keeps building/repairing/coating and its residents keep living while no
// browser is open. This module is the client half of that bridge:
//
//   * every synced ledger entry is applied through the ledger store's own
//     `append` (normalizeStoredMutation validates `v:1`, kind vocabulary,
//     slot bounds) and de-duplicated by id — the server log is append-only
//     with stable ids, so repeated syncs are idempotent;
//   * every feed row becomes a chronicle event via `makeEvent` (same kind
//     vocabulary the client already renders) and is appended to the chronicle,
//     which de-duplicates by id;
//   * the director/resident summaries ride along for the HUD/debug probes.
//
// Fail-open by design: no server, a non-200, a malformed snapshot or a
// missing `living` block simply leaves the client-only evolution untouched —
// the Living World keeps running locally exactly as before this bridge
// existed. The sync is a poll (one GET per minute while the sandbox is on),
// never a push: the server stays headless and stateless between requests.
//
// worm#175 (epic H leaf 3) adds the READ-ONLY LANDMARK lane on top of the
// same driver, cadence and in-flight guard:
//
//   * ARENA (sandbox off) now also polls the EXISTING snapshot for supported
//     themes (CYBER/GARDEN/VOLCANO — ui/src/landmark-view.js) and consumes
//     ONLY the bounded `living.landmark` block: never Sandbox mutations
//     (ledger/feed application stays hard-gated to sandbox/forced-journal),
//     never a forced journal. A not-yet-activated server profile serves
//     `landmark: null` ⇒ no live project, nothing fabricated.
//   * every accepted pose is validated (wire version, world key, ranges,
//     vocabularies) and monotonicity-gated (irreversible revision/pieces
//     counters), then handed to rigs + debug probes as a deep-frozen copy;
//   * the active world key/generation is rechecked AFTER the await: a world
//     switch (or an A→B→A round trip) during the fetch drops the stale
//     response, and a missed switch is serviced by a one-shot follow-up in
//     the existing single timer slot — never another interval;
//   * historical replay (the timeline scrubber's review) suppresses live
//     landmark reads; missing/invalid/offline data leaves the existing decor
//     or the last safe same-world pose.
//
// worm#178 (epic H leaf 5) adds the landmark MILESTONE feed lane on the same
// accepted-pose seam:
//
//   * every confirmed outcome in the pose's bounded `recent_outcomes` ring
//     (worm#176) converts — strictly typed, never guessed — into exactly one
//     `LANDMARK_MILESTONE` chronicle row, keyed by the server's stable
//     `lm:<site>:<outcome>` id so the chronicle's id dedup is the backstop;
//   * HISTORY HYDRATION IS SILENT: the ring a driver first sees for a world
//     key records as history (catch-up), never as live news. Only an outcome
//     that is genuinely new while the client watches classifies as live.
//     A refresh re-marks everything as history — no stale notification;
//   * rows are feed-only: a deterministic per-site RECORD anchor (never a
//     focus target — the site has no scene position yet), no overlay writes,
//     no replay/scrubber footprint, no worm interaction in either direction.

import { makeEvent } from "./chronicle.js";
import { apiPath } from "./preview-base.js";
import {
  landmarkSupported, validateLandmarkBlock, freezeLandmarkPose,
  createLandmarkPoseSampler, landmarkOutcomeAnchor, OUTCOME_ACTIONS,
} from "./landmark-view.js";

/** Sync cadence while the sandbox is on (ms). */
export const SERVER_WORLD_SYNC_MS = 60_000;
/** Fast follow-up delay (ms) when a fresh world has no journal entry yet. */
export const JOURNAL_WARMUP_SYNC_MS = 12_000;
/** Feed kinds owned by the named Resident lane (worm#198). Skipped during
 *  hydration while `game.residentsEnabled === false` so a resident-free
 *  client never shows resident milestone news. WORLD_JOURNAL is NOT in this
 *  set: the devlog is its own feature and keeps syncing regardless. */
export const RESIDENT_FEED_KINDS = Object.freeze(new Set(["RESIDENT_MILESTONE"]));

/**
 * Validate a world snapshot's Living World block.
 * @param {any} snapshot raw `/api/world/:theme` JSON
 * @returns {any|null} the `living` block, or null when absent/malformed
 */
export function livingBlock(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return null;
  const living = snapshot.living;
  if (!living || typeof living !== "object") return null;
  return living;
}

/**
 * Ledger entries from a living block (server log order).
 * @param {any} living
 * @returns {any[]}
 */
export function ledgerEntries(living) {
  if (living && living.ledger && Array.isArray(living.ledger.entries)) {
    return living.ledger.entries;
  }
  return [];
}

/**
 * Feed rows from a living block (chronicle-event wire shape).
 * @param {any} living
 * @returns {any[]}
 */
export function feedRows(living) {
  if (living && Array.isArray(living.feed)) return living.feed;
  return [];
}

/**
 * Apply server ledger entries into the client ledger store, de-duplicated by
 * id. Entries the store's normalizer rejects (bad version, unknown kind,
 * out-of-range slot) are counted as skipped, never thrown.
 *
 * `state.appliedIds` is rebuilt from the server log every sync: the server
 * ledger is append-only with evictions, so an id that is no longer in the
 * server log can never be re-sent — dropping it from the seen-set keeps the
 * set bounded (≤ the server's LEDGER_CAP) without losing any dedup that
 * matters.
 *
 * @param {any} living
 * @param {{append: (m: any) => any}} ledger client world-ledger store
 * @param {{appliedIds: Set<string>}} state sync state (id seen-set)
 * @returns {{applied: number, skipped: number, serverTotal: number}}
 */
export function hydrateLedger(living, ledger, state) {
  const entries = ledgerEntries(living);
  const serverIds = new Set();
  for (const e of entries) {
    if (e && typeof e.id === "string" && e.id) serverIds.add(e.id);
  }
  // Exact prune: keep only ids the server still serves.
  for (const id of Array.from(state.appliedIds)) {
    if (!serverIds.has(id)) state.appliedIds.delete(id);
  }
  let applied = 0;
  let skipped = 0;
  for (const e of entries) {
    if (!e || typeof e.id !== "string" || !e.id) {
      skipped++;
      continue;
    }
    if (state.appliedIds.has(e.id)) {
      skipped++;
      continue;
    }
    const m = ledger.append(e);
    if (m) {
      state.appliedIds.add(e.id);
      applied++;
    } else {
      skipped++;
    }
  }
  return { applied, skipped, serverTotal: entries.length };
}

/**
 * Apply server feed rows into the client chronicle. Rows become events via
 * `makeEvent` (the client's own kind/data validation); the chronicle
 * de-duplicates by id, so a second sync of the same row is a no-op.
 *
 * `skipKinds` (worm#198): an optional Set/array of event kinds to leave out
 * of the client feed. The sync driver passes RESIDENT_MILESTONE while the
 * residents toggle is off — the server's resident lane keeps living (the
 * World Journal depends on it), but a resident-free client doesn't show
 * their news. Skipped rows are counted, never applied; the server feed is a
 * rolling window, so toggling residents back on lets still-live rows land
 * on a later sync.
 *
 * @param {any} living
 * @param {{append: (ev: any) => any}} chron client chronicle store
 * @param {number} seed world seed (event seed attribution)
 * @param {Set<string> | string[] | null} [skipKinds] kinds to leave out
 * @returns {{applied: number, skipped: number, serverTotal: number}}
 */
export function hydrateFeed(living, chron, seed, skipKinds = null) {
  const rows = feedRows(living);
  const skip = skipKinds instanceof Set
    ? skipKinds
    : (Array.isArray(skipKinds) ? new Set(skipKinds) : null);
  let applied = 0;
  let skipped = 0;
  for (const row of rows) {
    if (!row || typeof row.kind !== "string" || typeof row.id !== "string" || !row.id) {
      skipped++;
      continue;
    }
    if (skip && skip.has(row.kind)) {
      skipped++;
      continue;
    }
    const ev = makeEvent(row.kind, row.x, row.y, row.data || {}, {
      t: row.t,
      id: row.id,
      seed,
    });
    if (!ev) {
      skipped++;
      continue;
    }
    if (chron.append(ev)) applied++;
    else skipped++;
  }
  return { applied, skipped, serverTotal: rows.length };
}

// ---------------------------------------------------------------------------
// Landmark milestone feed lane (worm#178, epic H leaf 5)
// ---------------------------------------------------------------------------

/** Chronicle id namespace for landmark milestone rows. */
const LANDMARK_MILESTONE_ID_PREFIX = "lm:";
/** Chronicle caps an event id at 64 chars — the row id must fit inside. */
const LANDMARK_MILESTONE_ID_MAX = 64;

/**
 * Stable, namespaced chronicle id for one outcome row: `lm:<site_id>:<outcome id>`.
 *
 * The (site, outcome) pair is the server's own stable identity for a
 * confirmed transition (worm#176: `out:<cycle>:<revision>`), so the same
 * transition re-synced always maps to the same id — the chronicle's id
 * dedup is the backstop against duplicates. The site namespace keeps the
 * same actor/outcome id in ANOTHER world from colliding with this one.
 * Bounded like every chronicle id: an oversized outcome id voids the row
 * rather than smuggling an unbounded key into the log.
 *
 * @param {{site_id?: any}|null|undefined} pose validated landmark pose
 * @param {{id?: any}|null|undefined} outcome normalized ring entry
 * @returns {string|null} the row id, or null when either piece is invalid
 */
export function landmarkOutcomeId(pose, outcome) {
  if (!pose || typeof pose !== "object") return null;
  if (typeof pose.site_id !== "string" || !pose.site_id) return null;
  if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) return null;
  if (typeof outcome.id !== "string" || !outcome.id) return null;
  const id = `${LANDMARK_MILESTONE_ID_PREFIX}${pose.site_id}:${outcome.id}`;
  return id.length <= LANDMARK_MILESTONE_ID_MAX ? id : null;
}

/**
 * Strictly convert one normalized ring outcome into a LANDMARK_MILESTONE
 * chronicle event. The outcome arrives already normalized by
 * `validateLandmarkBlock`, but the feed lane re-checks every field's type
 * and range: it never guesses at malformed wire data — one non-conforming
 * field voids the whole row (null) and the driver counts it as skipped.
 *
 * The anchor is the site's deterministic RECORD coordinate
 * (`landmarkOutcomeAnchor`) — never the (0,0) origin and never a focus
 * target (world-feed marks these rows `noFocus`). The event carries the
 * server's actor, verb, component and consequence verbatim; a nameless
 * outcome stays nameless (no fabricated actor).
 *
 * @param {any} outcome normalized ring entry (LandmarkOutcome)
 * @param {any} pose the accepted, frozen landmark pose
 * @param {number} seed world seed (event seed attribution)
 * @param {number} atMs arrival timestamp for the chronicle row (epoch ms)
 * @returns {object|null} the normalized event, or null when void
 */
export function landmarkOutcomeEvent(outcome, pose, seed, atMs) {
  if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) return null;
  if (!pose || typeof pose !== "object") return null;
  if (typeof pose.site_id !== "string" || !pose.site_id) return null;
  const id = landmarkOutcomeId(pose, outcome);
  if (!id) return null;
  // Strict typing mirrors the ring validation, tightened to the row's own
  // display bounds (the chronicle sanitizes again on append — this pass
  // refuses instead of truncating, so a malformed row never half-lands).
  if (typeof outcome.action !== "string" || !OUTCOME_ACTIONS.has(/** @type {any} */ (outcome.action))) return null;
  if (typeof outcome.detail !== "string" || outcome.detail.length > 160) return null;
  if (!Number.isInteger(outcome.resident_id) || outcome.resident_id < 0 || outcome.resident_id > 255) return null;
  if (typeof outcome.resident_name !== "string" || outcome.resident_name.length > 40) return null;
  if (typeof outcome.archetype !== "string" || !outcome.archetype || outcome.archetype.length > 16) return null;
  if (typeof outcome.change_id !== "string" || !outcome.change_id || outcome.change_id.length > 64) return null;
  if (!Number.isInteger(outcome.cycle) || outcome.cycle < 1) return null;
  if (!Number.isInteger(outcome.revision) || outcome.revision < 0) return null;
  if (!Number.isInteger(outcome.at_ms) || outcome.at_ms < 0) return null;
  if (!Number.isInteger(outcome.delay_ms) || outcome.delay_ms < 0) return null;
  if (!Number.isFinite(+seed)) return null;
  const anchor = landmarkOutcomeAnchor(pose.site_id);
  return makeEvent("LANDMARK_MILESTONE", anchor.x, anchor.y, {
    site: pose.site_id,
    outcome: outcome.id,
    change: outcome.change_id,
    resident: outcome.resident_name,
    archetype: outcome.archetype,
    action: outcome.action,
    detail: outcome.detail,
    cycle: outcome.cycle,
    revision: outcome.revision,
    delay: outcome.delay_ms,
  }, {
    id,
    seed: Math.floor(+seed),
    t: Number.isFinite(+atMs) ? Math.floor(+atMs) : Date.now(),
  });
}

/**
 * @typedef {{ok: boolean, syncs: number, lastSyncMs: number, appliedLedger: number,
 *   appliedFeed: number, skippedLedger: number, skippedFeed: number,
 *   error: string|null, theme: string|null, seed: number|null,
 *   living: {director: any, residents: any, ledgerTotal: number, journal: any}|null,
 *   landmark: import("./landmark-view.js").LandmarkPose|null,
 *   landmarkMeta: {siteId: string, theme: string, seed: number, revision: number,
 *     pieces: number, phase: string, receivedAtMs: number}|null,
 *   landmarkApplied: number, landmarkRejected: number, landmarkStale: number,
 *   landmarkOutcomeHistory: number, landmarkOutcomeLive: number,
 *   landmarkOutcomeSkipped: number,
 *   staleDrops: number}} ServerWorldSyncState
 */

/**
 * The sync driver: one poll per `intervalMs` while the sandbox is on — plus
 * the worm#175 arena landmark lane (supported themes poll the same existing
 * snapshot for the read-only landmark while reviewing stays suppressed).
 * Exposed as a factory (not a singleton) so tests can drive it with a fake
 * fetch and a fake game.
 *
 * @param {{game?: any, fetchImpl?: typeof fetch, intervalMs?: number,
 *   warmupMs?: number, onSync?: (state: ServerWorldSyncState) => void,
 *   isReplaying?: () => boolean}} [opts]
 *   `isReplaying`: historical-replay gate (the timeline scrubber's review).
 *   Defaults to `game.scrubber.reviewing` when present; live landmark reads
 *   are suppressed while it reports true.
 * @returns {{syncNow: (syncOpts?: {forceJournal?: boolean}) => Promise<ServerWorldSyncState>,
 *   requestJournal: () => Promise<ServerWorldSyncState>, start: () => ServerWorldSyncState,
 *   stop: () => ServerWorldSyncState, state: ServerWorldSyncState, appliedIds: Set<string>,
 *   forceFront: (weather: string) => Promise<{ok: boolean, forced?: string|null, landmark?: any, reason?: string, status?: number, error?: string}>,
 *   forceNextEvent: () => Promise<{ok: boolean, forced?: string|null, landmark?: any, reason?: string, status?: number, error?: string}>,
 *   landmarkPose: () => import("./landmark-view.js").LandmarkPose|null,
 *   landmarkInstall: () => import("./landmark-view.js").LandmarkInstallState,
 *   landmarkDebug: () => any}}
 */
export function createServerWorldSync(opts = {}) {
  const game = opts.game || null;
  const fetchFn = opts.fetchImpl || (typeof fetch === "function" ? fetch : null);
  const onSync = typeof opts.onSync === "function" ? opts.onSync : null;
  const isReplaying = typeof opts.isReplaying === "function"
    ? opts.isReplaying
    : () => !!(game && game.scrubber && game.scrubber.reviewing === true);
  const intervalMs = Number.isFinite(+opts.intervalMs)
    ? Math.max(1_000, Math.round(+opts.intervalMs))
    : SERVER_WORLD_SYNC_MS;
  const warmupMs = Number.isFinite(+opts.warmupMs)
    ? Math.max(250, Math.round(+opts.warmupMs))
    : JOURNAL_WARMUP_SYNC_MS;
  /** @type {ServerWorldSyncState} */
  const state = {
    ok: false,
    syncs: 0,
    lastSyncMs: 0,
    appliedLedger: 0,
    appliedFeed: 0,
    skippedLedger: 0,
    skippedFeed: 0,
    error: null,
    theme: null,
    seed: null,
    living: null,
    // worm#175 landmark lane provenance (read-only copy + counters).
    landmark: null,
    landmarkMeta: null,
    landmarkApplied: 0,
    landmarkRejected: 0,
    landmarkStale: 0,
    // worm#178 landmark milestone feed lane provenance: outcome rows recorded
    // as silent history (first sight for this world key), as live news (genuinely
    // new while watching), and skipped (duplicate/invalid — never re-notified).
    landmarkOutcomeHistory: 0,
    landmarkOutcomeLive: 0,
    landmarkOutcomeSkipped: 0,
    staleDrops: 0,
  };
  const appliedIds = new Set();
  const warmedKeys = new Set();
  let timer = null;
  let warmupTimer = null;
  let inFlight = false;
  /** World key ("theme|seed") of the in-flight request, null when idle. */
  let inFlightKey = null;
  /** Last world key observed by a sync attempt (clear/generation anchor). */
  let lastObservedKey = null;
  /** Bumped on every observed world-key switch (generation gate). */
  let generation = 0;
  /** A switch was missed while a request was pending ⇒ one-shot follow-up. */
  let pendingRefetch = false;
  /** Single one-shot follow-up slot (never a second interval). */
  let refetchTimer = null;
  // Landmark lane state (single world at a time; cleared on key change).
  const landmarkSampler = createLandmarkPoseSampler();
  /** @type {string|null} site_id of the accepted pose (monotonicity anchor) */
  let landmarkSite = null;
  let landmarkRevision = -1;
  let landmarkPieces = -1;
  // worm#178 milestone feed lane state. `landmarkOutcomeSeen` holds the row
  // ids of the CURRENT world's ring (pruned to the ring every sync ⇒ bounded
  // by the server's ring cap); `landmarkOutcomeFirstSynced` marks whether this
  // driver has already observed a ring for the current world key — the ring
  // at first sight is catch-up HISTORY, later new outcomes are LIVE news.
  /** @type {Map<string, boolean>} Row id → history classification at first observation. */
  const landmarkOutcomeSeen = new Map();
  let landmarkOutcomeFirstSynced = false;

  /** Current world key from live game state (null when unreadable). */
  function currentWorldKey() {
    if (!game) return null;
    const theme = game.env && typeof game.env.theme === "string" ? game.env.theme : null;
    if (!theme) return null;
    const seed = Number.isFinite(+game.seed) ? Math.floor(+game.seed) : 0;
    return `${theme}|${seed}`;
  }

  /**
   * Observe a world key: a switch bumps the generation and CLEARS the
   * hydrated landmark (clear-on-key-change — another world's pose can never
   * linger as a phantom). Same key: no-op.
   * @param {string|null} key
   */
  function observeKey(key) {
    if (!key || key === lastObservedKey) return;
    lastObservedKey = key;
    generation++;
    clearLandmark();
  }

  /** Drop every trace of the hydrated landmark (key change / sampler reset). */
  function clearLandmark() {
    state.landmark = null;
    state.landmarkMeta = null;
    landmarkSite = null;
    landmarkRevision = -1;
    landmarkPieces = -1;
    landmarkSampler.reset();
    // worm#178: the milestone seen-set and first-sight mark belong to the
    // OLD world — another world's outcomes can never leak dedup state here.
    landmarkOutcomeSeen.clear();
    landmarkOutcomeFirstSynced = false;
  }

  /**
   * Record the accepted pose's bounded outcome ring as landmark milestone
   * feed rows (worm#178). Called ONLY from `applyLandmark` after the pose is
   * validated, monotonicity-gated and frozen — a stale or rejected pose never
   * reaches here, so its ring can never append rows.
   *
   * History vs live: the ring this driver FIRST observes for the current
   * world key is catch-up HISTORY (silent catch-up rows — the client joined
   * mid-project and must not be notified about news that predates it). Every
   * outcome that is genuinely new on a LATER sync while the client watches is
   * LIVE news. The chronicle's id dedup (`lm:<site>:<outcome>`) is the
   * backstop: a re-synced ring appends nothing, and a refresh (fresh driver,
   * persisted chronicle) re-marks everything as history — no stale row, no
   * stale notification.
   *
   * The seen-set is pruned to the current ring every sync, so it stays
   * bounded by the server's ring cap no matter how many transitions pass.
   *
   * @param {import("./landmark-view.js").LandmarkPose} pose accepted frozen pose
   * @param {number} seed world seed (row seed attribution)
   */
  function hydrateLandmarkOutcomes(pose, seed) {
    const chron = game && game.chron;
    const firstSight = !landmarkOutcomeFirstSynced;
    landmarkOutcomeFirstSynced = true;
    const ringIds = new Set();
    for (const o of pose.recent_outcomes) {
      const id = landmarkOutcomeId(pose, o);
      if (!id) {
        state.landmarkOutcomeSkipped++;
        continue;
      }
      ringIds.add(id);
      if (!landmarkOutcomeSeen.has(id)) landmarkOutcomeSeen.set(id, firstSight);
      const history = landmarkOutcomeSeen.get(id);
      if (!chron || typeof chron.append !== "function") continue;
      const ev = landmarkOutcomeEvent(o, pose, seed, Date.now());
      if (!ev) {
        state.landmarkOutcomeSkipped++;
        continue;
      }
      try {
        if (chron.append(ev)) {
          if (history) state.landmarkOutcomeHistory++;
          else state.landmarkOutcomeLive++;
        } else {
          state.landmarkOutcomeSkipped++;
        }
      } catch {
        // Keep first-observation provenance for retry; other rows still land.
        state.landmarkOutcomeSkipped++;
      }
    }
    // Prune to the current ring: ids evicted from the server ring can never
    // come back (append-only server log + monotonic revisions), so dropping
    // them bounds the seen-set at the ring cap without losing dedup that
    // matters (the chronicle id dedup covers any pathological reappearance).
    for (const id of landmarkOutcomeSeen.keys()) {
      if (!ringIds.has(id)) landmarkOutcomeSeen.delete(id);
    }
  }

  /**
   * Validate + monotonicity-gate one confirmed pose and publish the
   * deep-frozen read-only copy (rigs + debug probes) to the sampler.
   * Fail-open: an absent block (not-yet-activated profile) is a valid
   * "no live project" answer; a malformed or stale/out-of-order block is
   * rejected and the last safe same-world pose stays untouched.
   * @param {any} block raw `living.landmark`
   * @param {string} theme
   * @param {number} seed
   */
  function applyLandmark(block, theme, seed) {
    if (block == null) return; // absent ⇒ no live project, nothing to do
    const pose = validateLandmarkBlock(block, theme, seed);
    if (!pose) {
      state.landmarkRejected++;
      return;
    }
    // pieces/revision are irreversible server counters: an older
    // (revision, pieces) pair for the same site is stale/out-of-order and
    // must never replace a newer confirmed pose.
    if (pose.site_id === landmarkSite
      && (pose.revision < landmarkRevision
        || (pose.revision === landmarkRevision && pose.pieces < landmarkPieces))) {
      state.landmarkStale++;
      return;
    }
    landmarkSite = pose.site_id;
    landmarkRevision = pose.revision;
    landmarkPieces = pose.pieces;
    const frozen = freezeLandmarkPose(pose);
    state.landmark = frozen;
    state.landmarkMeta = Object.freeze({
      siteId: frozen.site_id,
      theme,
      seed,
      revision: frozen.revision,
      pieces: frozen.pieces,
      phase: frozen.phase,
      receivedAtMs: Date.now(),
    });
    state.landmarkApplied++;
    landmarkSampler.observe(frozen, Date.now());
    // worm#178: the milestone feed lane rides the SAME accepted-pose seam.
    // Fail-open like the rest of the driver: a chronicle hiccup must never
    // break the sync or the pose publication above.
    try {
      hydrateLandmarkOutcomes(frozen, seed);
    } catch { /* feed lane must never break the landmark lane */ }
  }

  /**
   * @param {{forceJournal?: boolean}} [syncOpts]
   */
  async function syncNow(syncOpts = {}) {
    const forceJournal = Boolean(syncOpts && syncOpts.forceJournal);
    // Offline / client-only fallback: no game or no fetch.
    if (!game || !fetchFn) return state;
    const theme = game.env && typeof game.env.theme === "string" ? game.env.theme : null;
    const seed = Number.isFinite(+game.seed) ? Math.floor(+game.seed) : 0;
    if (!theme) return state;
    // worm#175: the world key is (theme, seed) — the server's own world
    // identity (its registry keys "{theme}/{seed}"). Observing a switch
    // bumps the generation and clears the hydrated landmark.
    const worldKey = `${theme}|${seed}`;
    observeKey(worldKey);
    const sandbox = Boolean(game.sandbox);
    const supported = landmarkSupported(theme);
    // Historical replay suppresses live reads: the landmark lane is the
    // arena's only reason to poll, so an arena sync stays fully idle while
    // reviewing (sandbox keeps its ledger/feed poll, landmark skipped).
    const wantsLandmark = supported && !isReplaying();
    // Arena lane (worm#175): supported themes poll the EXISTING snapshot
    // for the read-only landmark even with the sandbox off. Everything
    // else keeps the old offline shape (explicit journal requests always
    // allowed).
    if (!sandbox && !forceJournal && !wantsLandmark) return state;
    if (inFlight) {
      // Reuse the in-flight guard (no duplicate poll). When this call
      // observed a switch while a request for the OLD world is pending,
      // the response in flight is stale — the post-await recheck drops it;
      // remember the missed switch so a one-shot follow-up services the
      // new world without adding another interval.
      if (worldKey !== inFlightKey) pendingRefetch = true;
      return state;
    }
    inFlight = true;
    inFlightKey = worldKey;
    const reqGen = generation;
    try {
      const qs = forceJournal ? `seed=${seed}&journal=1` : `seed=${seed}`;
      const resp = await fetchFn(
        apiPath(`/api/world/${encodeURIComponent(theme)}?${qs}`),
        { headers: { accept: "application/json" } },
      );
      if (!resp || !resp.ok) throw new Error(`HTTP ${resp ? resp.status : "?"}`);
      const snap = await resp.json();
      // Recheck the active key/generation AFTER the await: a world switch
      // during the fetch makes this response stale — drop it wholesale and
      // let the one-shot follow-up service the current world. The
      // generation gate also catches A→B→A round trips whose key text
      // matches again but which crossed an observed switch.
      const nowKey = currentWorldKey();
      if (nowKey !== worldKey) {
        if (nowKey) observeKey(nowKey);
        state.staleDrops++;
        pendingRefetch = true;
        return state;
      }
      if (generation !== reqGen) {
        state.staleDrops++;
        pendingRefetch = true;
        return state;
      }
      const living = livingBlock(snap);
      if (!living) throw new Error("snapshot has no living block");
      // Sandbox mutation lanes (worm#111): ledger + feed. HARD-gated to
      // sandbox / forced-journal requests — the arena landmark lane
      // consumes ONLY landmark data (worm#175: no Arena ledger append, by
      // construction).
      if (sandbox || forceJournal) {
        if (game.ledger) {
          const r = hydrateLedger(living, game.ledger, { appliedIds });
          state.appliedLedger += r.applied;
          state.skippedLedger += r.skipped;
        }
        if (game.chron) {
          // worm#198: while the residents toggle is explicitly off, resident
          // milestone rows stay out of the client feed. Strict `=== false` so
          // game objects without the flag (tests, embeds) sync everything as
          // before.
          const skipKinds = game.residentsEnabled === false ? RESIDENT_FEED_KINDS : null;
          const r = hydrateFeed(living, game.chron, seed, skipKinds);
          state.appliedFeed += r.applied;
          state.skippedFeed += r.skipped;
        }
        state.living = {
          director: living.director || null,
          residents: living.residents || null,
          ledgerTotal: living.ledger ? living.ledger.total : 0,
          journal: living.journal || null,
        };
      }
      // Read-only landmark lane (worm#175): suppressed in historical
      // replay; every rejection keeps the last safe same-world pose.
      if (supported && !isReplaying()) {
        applyLandmark(living.landmark, theme, seed);
      }
      state.ok = true;
      state.error = null;
      state.syncs++;
      state.lastSyncMs = Date.now();
      state.theme = theme;
      state.seed = seed;
      // Fresh server worlds start with an empty ledger until a few seconds of
      // lazy ticks elapse; schedule one fast follow-up poll so today's journal
      // lands in ~12s instead of waiting a full 60s interval. (Sandbox/
      // chronicle concern only — the arena landmark lane never warms up.)
      const key = `${theme}/${seed}`;
      const journalEntries = living.journal && Array.isArray(living.journal.entries)
        ? living.journal.entries
        : null;
      if (
        timer &&
        sandbox &&
        !forceJournal &&
        journalEntries &&
        journalEntries.length === 0 &&
        !warmedKeys.has(key) &&
        typeof setTimeout === "function"
      ) {
        warmedKeys.add(key);
        if (warmupTimer) clearTimeout(warmupTimer);
        warmupTimer = setTimeout(() => {
          warmupTimer = null;
          syncNow();
        }, warmupMs);
      }
    } catch (err) {
      // Fail-open: no server / bad response ⇒ client-only evolution
      // continues and the landmark keeps its last safe same-world pose.
      state.ok = false;
      state.error = String((err && err.message) || err);
    } finally {
      inFlight = false;
      inFlightKey = null;
      // Service a missed switch (the world changed while a request was
      // pending, or a stale response was just dropped): ONE follow-up poll
      // in the existing single timer slot — never another interval.
      if (pendingRefetch) {
        pendingRefetch = false;
        if (typeof setTimeout === "function") {
          if (refetchTimer) clearTimeout(refetchTimer);
          refetchTimer = setTimeout(() => {
            refetchTimer = null;
            syncNow();
          }, 0);
        }
      }
    }
    // HUD notification stays on the mutation lanes (sandbox / forced
    // journal): the arena landmark lane is scenery-only and must not alter
    // the journal card / chronicle panel behavior in Arena (worm#175 scope —
    // landmark consumers read state.landmark / game.landmarkView directly).
    if (onSync && (sandbox || forceJournal)) {
      try { onSync(state); } catch { /* HUD callback must never break sync */ }
    }
    return state;
  }

  function requestJournal() {
    return syncNow({ forceJournal: true });
  }

  function start() {
    if (timer || typeof setInterval !== "function") return state;
    timer = setInterval(() => {
      syncNow();
    }, intervalMs);
    syncNow(); // hydrate immediately on open
    return state;
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (warmupTimer) {
      clearTimeout(warmupTimer);
      warmupTimer = null;
    }
    if (refetchTimer) {
      clearTimeout(refetchTimer);
      refetchTimer = null;
    }
    return state;
  }

  // worm#274 force seam: POST a debug force to the server-owned world, then
  // re-poll. The server owns durable facts — this only triggers a confirmed
  // server-side action and refreshes the snapshot the renderer already reads;
  // it never fabricates progress client-side. Fail-open: no game/fetch
  // (offline / client-only) or a failed request returns an error envelope
  // rather than throwing, matching the bridge's offline posture.
  async function forceWorld(body) {
    if (!game || !fetchFn) return { ok: false, reason: "no-server" };
    const theme = game.env && typeof game.env.theme === "string" ? game.env.theme : null;
    const seed = Number.isFinite(+game.seed) ? Math.floor(+game.seed) : 0;
    if (!theme) return { ok: false, reason: "no-theme" };
    let resp;
    try {
      resp = await fetchFn(
        apiPath(`/api/world/${encodeURIComponent(theme)}/force?seed=${seed}`),
        {
          method: "POST",
          headers: { accept: "application/json", "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      );
    } catch (err) {
      return { ok: false, reason: "fetch-error", error: String(err) };
    }
    if (!resp || !resp.ok) {
      let detail = null;
      try { detail = await resp.json(); } catch { /* non-JSON error body */ }
      return { ok: false, reason: "http", status: resp ? resp.status : 0, detail };
    }
    const snap = await resp.json();
    // Refresh the landmark lane so the renderer reflects the forced fact.
    await syncNow();
    return {
      ok: true,
      forced: snap && snap.forced ? snap.forced : null,
      landmark: snap && snap.living ? snap.living.landmark : null,
    };
  }

  return {
    syncNow, requestJournal, start, stop, state, appliedIds,
    // worm#274 debug force seam (server-owned): force a weather front or the
    // landmark's next visible change, then resync (see forceWorld above).
    forceFront: (weather) => forceWorld({ front: String(weather) }),
    forceNextEvent: () => forceWorld({ event: "next" }),
    // worm#175 read-only landmark lane (rigs + probes): the frozen pose,
    // the eased install state and a bounded debug summary.
    landmarkPose: () => state.landmark,
    landmarkInstall: () => landmarkSampler.sample(Date.now()),
    landmarkDebug: () => ({
      pose: state.landmark,
      meta: state.landmarkMeta,
      install: landmarkSampler.sample(Date.now()),
      applied: state.landmarkApplied,
      rejected: state.landmarkRejected,
      stale: state.landmarkStale,
      staleDrops: state.staleDrops,
      // Lifetime outcome totals; outcomesSeen below is current-world ring occupancy.
      outcomesHistory: state.landmarkOutcomeHistory,
      outcomesLive: state.landmarkOutcomeLive,
      outcomesSkipped: state.landmarkOutcomeSkipped,
      outcomesSeen: landmarkOutcomeSeen.size,
      error: state.error,
    }),
  };
}