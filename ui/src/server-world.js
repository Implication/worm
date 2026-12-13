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

import { makeEvent } from "./chronicle.js";
import { apiPath } from "./preview-base.js";
import {
  landmarkSupported, validateLandmarkBlock, freezeLandmarkPose,
  createLandmarkPoseSampler,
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

/**
 * @typedef {{ok: boolean, syncs: number, lastSyncMs: number, appliedLedger: number,
 *   appliedFeed: number, skippedLedger: number, skippedFeed: number,
 *   error: string|null, theme: string|null, seed: number|null,
 *   living: {director: any, residents: any, ledgerTotal: number, journal: any}|null,
 *   landmark: import("./landmark-view.js").LandmarkPose|null,
 *   landmarkMeta: {siteId: string, theme: string, seed: number, revision: number,
 *     pieces: number, phase: string, receivedAtMs: number}|null,
 *   landmarkApplied: number, landmarkRejected: number, landmarkStale: number,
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

  return {
    syncNow, requestJournal, start, stop, state, appliedIds,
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
      error: state.error,
    }),
  };
}