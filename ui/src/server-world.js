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

import { makeEvent } from "./chronicle.js";
import { apiPath } from "./preview-base.js";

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
 *   living: {director: any, residents: any, ledgerTotal: number, journal: any}|null}} ServerWorldSyncState
 */

/**
 * The sync driver: one poll per `intervalMs` while the sandbox is on.
 * Exposed as a factory (not a singleton) so tests can drive it with a fake
 * fetch and a fake game.
 *
 * @param {{game?: any, fetchImpl?: typeof fetch, intervalMs?: number,
 *   warmupMs?: number, onSync?: (state: ServerWorldSyncState) => void}} [opts]
 * @returns {{syncNow: (syncOpts?: {forceJournal?: boolean}) => Promise<ServerWorldSyncState>,
 *   requestJournal: () => Promise<ServerWorldSyncState>, start: () => ServerWorldSyncState,
 *   stop: () => ServerWorldSyncState, state: ServerWorldSyncState, appliedIds: Set<string>}}
 */
export function createServerWorldSync(opts = {}) {
  const game = opts.game || null;
  const fetchFn = opts.fetchImpl || (typeof fetch === "function" ? fetch : null);
  const onSync = typeof opts.onSync === "function" ? opts.onSync : null;
  const intervalMs = Number.isFinite(+opts.intervalMs)
    ? Math.max(1_000, Math.round(+opts.intervalMs))
    : SERVER_WORLD_SYNC_MS;
  const warmupMs = Number.isFinite(+opts.warmupMs)
    ? Math.max(250, Math.round(+opts.warmupMs))
    : JOURNAL_WARMUP_SYNC_MS;
  /** @type {{ok: boolean, syncs: number, lastSyncMs: number, appliedLedger: number,
   *  appliedFeed: number, skippedLedger: number, skippedFeed: number,
   *  error: string|null, theme: string|null, seed: number|null,
   *  living: {director: any, residents: any, ledgerTotal: number, journal: any}|null}} */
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
  };
  const appliedIds = new Set();
  const warmedKeys = new Set();
  let timer = null;
  let warmupTimer = null;
  let inFlight = false;

  /**
   * @param {{forceJournal?: boolean}} [syncOpts]
   */
  async function syncNow(syncOpts = {}) {
    const forceJournal = Boolean(syncOpts && syncOpts.forceJournal);
    // Offline / client-only fallback: no game, no fetch, or sandbox off
    // (explicit on-demand journal requests are allowed in any mode).
    if (!game || (!game.sandbox && !forceJournal) || !fetchFn) return state;
    const theme = game.env && typeof game.env.theme === "string" ? game.env.theme : null;
    const seed = Number.isFinite(+game.seed) ? Math.floor(+game.seed) : 0;
    if (!theme) return state;
    if (inFlight) return state;
    inFlight = true;
    try {
      const qs = forceJournal ? `seed=${seed}&journal=1` : `seed=${seed}`;
      const resp = await fetchFn(
        apiPath(`/api/world/${encodeURIComponent(theme)}?${qs}`),
        { headers: { accept: "application/json" } },
      );
      if (!resp || !resp.ok) throw new Error(`HTTP ${resp ? resp.status : "?"}`);
      const snap = await resp.json();
      const living = livingBlock(snap);
      if (!living) throw new Error("snapshot has no living block");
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
      state.ok = true;
      state.error = null;
      state.syncs++;
      state.lastSyncMs = Date.now();
      state.theme = theme;
      state.seed = seed;
      state.living = {
        director: living.director || null,
        residents: living.residents || null,
        ledgerTotal: living.ledger ? living.ledger.total : 0,
        journal: living.journal || null,
      };
      // Fresh server worlds start with an empty ledger until a few seconds of
      // lazy ticks elapse; schedule one fast follow-up poll so today's journal
      // lands in ~12s instead of waiting a full 60s interval.
      const key = `${theme}/${seed}`;
      const journalEntries = living.journal && Array.isArray(living.journal.entries)
        ? living.journal.entries
        : null;
      if (
        timer &&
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
      // Fail-open: no server / bad response ⇒ client-only evolution continues.
      state.ok = false;
      state.error = String((err && err.message) || err);
    } finally {
      inFlight = false;
    }
    if (onSync) {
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
    return state;
  }

  return { syncNow, requestJournal, start, stop, state, appliedIds };
}