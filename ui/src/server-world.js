// Client sync driver for `/api/world/:theme`: hydrates ledger, chronicle feed, and landmark poses.

import { makeEvent } from "./chronicle.js";
import { apiPath } from "./preview-base.js";
import {
  landmarkSupported, validateLandmarkBlock, freezeLandmarkPose,
  createLandmarkPoseSampler, landmarkOutcomeAnchor, OUTCOME_ACTIONS,
} from "./landmark-view.js";

export const SERVER_WORLD_SYNC_MS = 60_000;
export const JOURNAL_WARMUP_SYNC_MS = 12_000;
// Feed kinds suppressed while `game.residentsEnabled === false` (excludes WORLD_JOURNAL).
export const RESIDENT_FEED_KINDS = Object.freeze(new Set(["RESIDENT_MILESTONE"]));

export function livingBlock(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return null;
  const living = snapshot.living;
  if (!living || typeof living !== "object") return null;
  return living;
}

export function ledgerEntries(living) {
  if (living && living.ledger && Array.isArray(living.ledger.entries)) {
    return living.ledger.entries;
  }
  return [];
}

export function feedRows(living) {
  if (living && Array.isArray(living.feed)) return living.feed;
  return [];
}

export function hydrateLedger(living, ledger, state) {
  const entries = ledgerEntries(living);
  const serverIds = new Set();
  for (const e of entries) {
    if (e && typeof e.id === "string" && e.id) serverIds.add(e.id);
  }
  // Prune ids evicted from the server log so appliedIds stays bounded.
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

const LANDMARK_MILESTONE_ID_PREFIX = "lm:";
const LANDMARK_MILESTONE_ID_MAX = 64;

export function landmarkOutcomeId(pose, outcome) {
  if (!pose || typeof pose !== "object") return null;
  if (typeof pose.site_id !== "string" || !pose.site_id) return null;
  if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) return null;
  if (typeof outcome.id !== "string" || !outcome.id) return null;
  const id = `${LANDMARK_MILESTONE_ID_PREFIX}${pose.site_id}:${outcome.id}`;
  return id.length <= LANDMARK_MILESTONE_ID_MAX ? id : null;
}

export function landmarkOutcomeEvent(outcome, pose, seed, atMs) {
  if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) return null;
  if (!pose || typeof pose !== "object") return null;
  if (typeof pose.site_id !== "string" || !pose.site_id) return null;
  const id = landmarkOutcomeId(pose, outcome);
  if (!id) return null;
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
    landmark: null,
    landmarkMeta: null,
    landmarkApplied: 0,
    landmarkRejected: 0,
    landmarkStale: 0,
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
  let inFlightKey = null;
  let lastObservedKey = null;
  let generation = 0;
  let pendingRefetch = false;
  let refetchTimer = null;
  const landmarkSampler = createLandmarkPoseSampler();
  let landmarkSite = null;
  let landmarkRevision = -1;
  let landmarkPieces = -1;
  const landmarkOutcomeSeen = new Map();
  let landmarkOutcomeFirstSynced = false;

  function currentWorldKey() {
    if (!game) return null;
    const theme = game.env && typeof game.env.theme === "string" ? game.env.theme : null;
    if (!theme) return null;
    const seed = Number.isFinite(+game.seed) ? Math.floor(+game.seed) : 0;
    return `${theme}|${seed}`;
  }

  function observeKey(key) {
    if (!key || key === lastObservedKey) return;
    lastObservedKey = key;
    generation++;
    clearLandmark();
  }

  function clearLandmark() {
    state.landmark = null;
    state.landmarkMeta = null;
    landmarkSite = null;
    landmarkRevision = -1;
    landmarkPieces = -1;
    landmarkSampler.reset();
    landmarkOutcomeSeen.clear();
    landmarkOutcomeFirstSynced = false;
  }

  // First ring observed for a world key is silent catch-up history; new ids on later syncs are live.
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
        state.landmarkOutcomeSkipped++;
      }
    }
    for (const id of landmarkOutcomeSeen.keys()) {
      if (!ringIds.has(id)) landmarkOutcomeSeen.delete(id);
    }
  }

  function applyLandmark(block, theme, seed) {
    if (block == null) return;
    const pose = validateLandmarkBlock(block, theme, seed);
    if (!pose) {
      state.landmarkRejected++;
      return;
    }
    // Monotonicity gate: never replace a newer pose with an out-of-order response.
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
    try {
      hydrateLandmarkOutcomes(frozen, seed);
    } catch { /* feed lane must never break the landmark lane */ }
  }

  async function syncNow(syncOpts = {}) {
    const forceJournal = Boolean(syncOpts && syncOpts.forceJournal);
    if (!game || !fetchFn) return state;
    if (isReplaying()) return state;
    const theme = game.env && typeof game.env.theme === "string" ? game.env.theme : null;
    const seed = Number.isFinite(+game.seed) ? Math.floor(+game.seed) : 0;
    if (!theme) return state;
    const worldKey = `${theme}|${seed}`;
    observeKey(worldKey);
    const sandbox = Boolean(game.sandbox);
    const supported = landmarkSupported(theme);
    if (!sandbox && !forceJournal && !supported) return state;
    if (inFlight) {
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
      if (isReplaying()) {
        state.staleDrops++;
        return state;
      }
      const living = livingBlock(snap);
      if (!living) throw new Error("snapshot has no living block");
      if (sandbox || forceJournal) {
        if (game.ledger) {
          const r = hydrateLedger(living, game.ledger, { appliedIds });
          state.appliedLedger += r.applied;
          state.skippedLedger += r.skipped;
        }
        if (game.chron) {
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
      if (supported && !isReplaying()) {
        applyLandmark(living.landmark, theme, seed);
      }
      state.ok = true;
      state.error = null;
      state.syncs++;
      state.lastSyncMs = Date.now();
      state.theme = theme;
      state.seed = seed;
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
      state.ok = false;
      state.error = String((err && err.message) || err);
    } finally {
      inFlight = false;
      inFlightKey = null;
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
    syncNow();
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
    await syncNow();
    return {
      ok: true,
      forced: snap && snap.forced ? snap.forced : null,
      landmark: snap && snap.living ? snap.living.landmark : null,
    };
  }

  return {
    syncNow, requestJournal, start, stop, state, appliedIds,
    forceFront: (weather) => forceWorld({ front: String(weather) }),
    forceNextEvent: () => forceWorld({ event: "next" }),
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
      outcomesHistory: state.landmarkOutcomeHistory,
      outcomesLive: state.landmarkOutcomeLive,
      outcomesSkipped: state.landmarkOutcomeSkipped,
      outcomesSeen: landmarkOutcomeSeen.size,
      error: state.error,
    }),
  };
}