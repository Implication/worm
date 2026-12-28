// LLM activity source adapter: the worm moves with local inference load.

import { game } from './game.js';
import { makeEvent } from './chronicle.js';
import { apiPath } from './preview-base.js';
import { SIGNAL_TAXONOMY, classifySnapshot } from './reaction-signals.js';

const POLL_MS = 3500;
const STATUS_URL = '/llm-status';
const ENGINES = ['strix', 'vllm', 'all'];

// Tier table: in-flight workers (+ queued strain) -> worm drive + bus severity.
// These tiers describe movement demand, not cluster health; only fault signals
// below may produce warn/critical reactions.
const TIERS = [
  { id: 'idle',     drive: { frozen: true,  speedMul: 1.0, chaos: 0.00, hunger: 0.00 }, severity: null },
  { id: 'active',   drive: { frozen: false, speedMul: 1.4, chaos: 0.06, hunger: 0.00 }, severity: 'info' },
  { id: 'busy',     drive: { frozen: false, speedMul: 2.2, chaos: 0.18, hunger: 0.45 }, severity: 'info' },
  { id: 'overload', drive: { frozen: false, speedMul: 3.2, chaos: 0.35, hunger: 0.80 }, severity: 'info' },
];
// Workload is edge-triggered: a healthy batch must not keep firing reactions.
const REPEAT_POLLS = { active: 0, busy: 0, overload: 0 };
// Tier hysteresis (worm#72): a single snapshot must not flip the drive —
const TIER_CONFIRM_POLLS = 2;

let enabled = false;
let engine = 'all';        // which local model(s) drive the worm
let timer = null;
let curTier = null;       // tier id, 'engine-down', or null
let pendingTier = null;   // hysteresis: candidate tier id awaiting confirmation
let pendingPolls = 0;     // hysteresis: consecutive snapshots agreeing on it
let downWarned = false;   // one warn per proxy-outage episode
let activeFault = null;   // fault signal already emitted for this episode
let pollCount = 0;
let lastSnapshot = null;

function tierFor(snap) {
  const w = Math.round(snap.workers || 0);
  let idx = 0;
  if (w > 0) idx = w <= 2 ? 1 : w <= 8 ? 2 : 3;
  // Queued work (deferred slots, KV waiters) counts as strain even at 0 in flight.
  const queued = (snap.deferred || 0) > 0 || (snap.kv_waiting || 0) > 0;
  if (queued && idx < 3) idx += 1;
  return TIERS[idx];
}

// Events go through the debug-hook emitter (same path the Pulse button uses)
// — initReactive() installs it on the bus before any toggle can fire.
function emit(severity, payload) {
  window.__fireEvent?.({ source: 'llm', severity, payload });
}

function emitFault(signal, snap, detail) {
  const meta = SIGNAL_TAXONOMY[signal];
  const tier = signal === 'engine_down' ? 'engine-down'
    : signal === 'telemetry' ? 'down' : curTier;
  emit(meta.severity, {
    tier,
    detail,
    workers: Math.round(snap.workers || 0),
    category: meta.category,
    signal,
  });
}

function emitTier(tier, snap) {
  const signal = classifySnapshot(snap);
  const meta = SIGNAL_TAXONOMY[signal] || SIGNAL_TAXONOMY.throughput;
  emit(meta.severity, {
    workers: Math.round(snap.workers || 0),
    deferred: snap.deferred || 0,
    kv_waiting: snap.kv_waiting || 0,
    busy_for: snap.busy_for || 0,
    tier: tier.id,
    engine: snap.engine || engine,
    detail: `${snap.engine || engine}: ${Math.round(snap.workers || 0)} workers${(snap.deferred || 0) > 0 ? `, ${snap.deferred} queued` : ''}`,
    category: meta.category,
    signal,
  });
}

// World Scribe (worm#66): reactive LLM surge milestone. When inference load
function recordSurge(tier, snap) {
  if (tier.id !== 'busy' && tier.id !== 'overload') return;
  const head = game.worm && game.worm[0];
  if (!head || !game.chron || typeof game.chron.append !== 'function') return;
  game.chron.append(makeEvent('LLM_SURGE', head.x, head.y, {
    tier: tier.id,
    workers: Math.round(snap.workers || 0),
    severity: tier.severity || tier.id,
    intensity: tier.id === 'overload' ? 1 : 0.65,
  }, { seed: game.sandbox ? game.seed : null }));
}

function applyTier(tier, snap) {
  curTier = tier.id;
  pendingTier = null;
  pendingPolls = 0;
  game.llmDrive = { ...tier.drive };
  if (tier.severity) emitTier(tier, snap);
  recordSurge(tier, snap); // World Scribe (worm#66): beacon at the surge
}

// Exported for the headless probe (worm#72 acceptance): the tier-hysteresis
// lane is driven by feeding snapshots directly instead of the poll timer.
export function onSnapshot(snap) {
  lastSnapshot = snap;
  pollCount += 1;

  // Proxy/upstream unreachable: keep the last drive (a telemetry failure
  // must not freeze the game), warn once per episode.
  if (!snap.ok) {
    activeFault = 'telemetry';
    if (!downWarned) {
      downWarned = true;
      emitFault('telemetry', snap, snap.error || 'status unreachable');
    }
    return;
  }
  downWarned = false;

  // Engine down is real "no work": freeze + one warn per episode.
  if (!snap.engine_up) {
    activeFault = 'engine_down';
    if (curTier !== 'engine-down') {
      curTier = 'engine-down';
      pendingTier = null; // a stale workload candidate must not leak through
      pendingPolls = 0;
      game.llmDrive = { ...TIERS[0].drive };
      emitFault('engine_down', snap, 'inference engine not up');
    }
    return;
  }

  const signal = classifySnapshot(snap);
  if (SIGNAL_TAXONOMY[signal]?.category === 'fault') {
    if (activeFault !== signal) {
      activeFault = signal;
      emitFault(signal, snap, snap.detail || signal);
    }
    return;
  }
  activeFault = null;

  const tier = tierFor(snap);
  if (tier.id !== curTier) {
    if (curTier === null) {
      applyTier(tier, snap); // first tier of this session: immediate
      return;
    }
    // worm#72 hysteresis: the new tier must hold for TIER_CONFIRM_POLLS
    // consecutive snapshots before it applies — a boundary oscillation
    // (busy→active→busy…) resets the candidate every time and never flips.
    if (tier.id === pendingTier) {
      pendingPolls += 1;
      if (pendingPolls >= TIER_CONFIRM_POLLS) applyTier(tier, snap);
    } else {
      pendingTier = tier.id;
      pendingPolls = 1;
    }
    return;
  }
  // Same tier: clear any pending candidate. Workload reactions are
  // edge-triggered; sustained load changes the drive, not the alert cadence.
  pendingTier = null;
  pendingPolls = 0;
  const every = REPEAT_POLLS[tier.id];
  if (every && tier.severity && pollCount % every === 0) emitTier(tier, snap);
}

async function pollOnce() {
  try {
    const res = await fetch(apiPath(`${STATUS_URL}?engine=${engine}`), { cache: 'no-store' });
    onSnapshot(await res.json());
  } catch (e) {
    onSnapshot({ ok: false, error: String((e && e.message) || e) });
  }
}

// Switch engine source. Re-poll immediately and clear the tier so the new
// source's load fires fresh transitions (no stale drive carried over).
export function setLlmEngine(next) {
  const normalized = next === 'halogen' ? 'strix' : next;
  if (!ENGINES.includes(normalized) || normalized === engine) return;
  engine = normalized;
  curTier = null;
  pendingTier = null; // fresh source → fresh transitions, no stale candidate
  pendingPolls = 0;
  activeFault = null;
  if (enabled) pollOnce();
}

export function setLlmEnabled(on) {
  enabled = on;
  if (on) {
    if (!timer) timer = setInterval(pollOnce, POLL_MS);
    pollOnce();
  } else {
    if (timer) { clearInterval(timer); timer = null; }
    game.llmDrive = null;
    curTier = null;
    pendingTier = null;
    pendingPolls = 0;
    downWarned = false;
    activeFault = null;
    lastSnapshot = null;
    pollCount = 0;
  }
}

export function llmState() {
  return {
    enabled,
    engine,
    tier: curTier,
    workers: lastSnapshot ? (lastSnapshot.workers ?? null) : null,
    drive: game.llmDrive ? { ...game.llmDrive } : null,
    polls: pollCount,
    lastError: lastSnapshot && lastSnapshot.ok === false ? (lastSnapshot.error || 'unreachable') : null,
    // worm#72 telemetry: per-run chaos-gate/hunger counters + the hysteresis
    // candidate (preview + probe observability).
    stats: { ...game.llmDriveStats },
    pendingTier,
  };
}