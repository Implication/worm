// LLM activity source adapter: the worm moves with local inference load.
// Dusk's spec: no workers in flight = the worm freezes; more workers =
// faster steps and more chaotic turns; tier transitions feed the reactive
// event bus so the world reacts (aurora, bursts, mood) on top of movement.
//
// Engine source is selectable (halogen :8731 / vLLM :8100 / all = summed);
// the browser can't poll either directly (no CORS headers, and an http://
// endpoint from an https page is mixed-content blocked), so this polls the
// same-origin /llm-status proxy that the Spin component forwards
// server-side. Telemetry failures degrade to a one-shot warn and never
// punish the game: the last known drive stays in effect.

import { game } from './game.js';
import { makeEvent } from './chronicle.js';

const POLL_MS = 3500;
const STATUS_URL = '/llm-status';
const ENGINES = ['halogen', 'vllm', 'all'];

// Tier table: in-flight workers (+ queued strain) -> worm drive + bus severity.
// idle is silent by design — a frozen worm needs no storm.
const TIERS = [
  { id: 'idle',     drive: { frozen: true,  speedMul: 1.0, chaos: 0.00 }, severity: null },
  { id: 'active',   drive: { frozen: false, speedMul: 1.4, chaos: 0.06 }, severity: 'info' },
  { id: 'busy',     drive: { frozen: false, speedMul: 2.2, chaos: 0.18 }, severity: 'warn' },
  { id: 'overload', drive: { frozen: false, speedMul: 3.2, chaos: 0.35 }, severity: 'critical' },
];
// Sustained-load re-fire cadence (in polls): "more workers = more chaotic
// events". active never re-fires; transitions alone keep it calm.
const REPEAT_POLLS = { active: 0, busy: 4, overload: 2 };

let enabled = false;
let engine = 'all';        // which local model(s) drive the worm
let timer = null;
let curTier = null;       // tier id, 'engine-down', or null
let downWarned = false;   // one warn per proxy-outage episode
let pollCount = 0;
let lastSnapshot = null;

function tierFor(snap) {
  const w = Math.round(snap.workers || 0);
  let idx = 0;
  if (w > 0) idx = w <= 2 ? 1 : w <= 4 ? 2 : 3;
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

function emitTier(tier, snap) {
  emit(tier.severity, {
    workers: Math.round(snap.workers || 0),
    deferred: snap.deferred || 0,
    kv_waiting: snap.kv_waiting || 0,
    busy_for: snap.busy_for || 0,
    tier: tier.id,
  });
}

// World Scribe (worm#66): reactive LLM surge milestone. When inference load
// spikes (busy/overload tier TRANSITION), the worm's current cell gains a
// beacon pillar — the world reacts to cluster state, not just the HUD.
// Edge-triggered only (transitions, not the repeat-poll re-fire) so surges
// stay bounded without a rate limiter; the beacon footprint is deterministic
// from (kind, x, y, tier intensity) like every other chronicle event.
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

function onSnapshot(snap) {
  lastSnapshot = snap;
  pollCount += 1;

  // Proxy/upstream unreachable: keep the last drive (a telemetry failure
  // must not freeze the game), warn once per episode.
  if (!snap.ok) {
    if (!downWarned) {
      downWarned = true;
      emit('warn', { tier: 'down', detail: snap.error || 'status unreachable' });
    }
    return;
  }
  downWarned = false;

  // Engine down is real "no work": freeze + one warn per episode.
  if (!snap.engine_up) {
    if (curTier !== 'engine-down') {
      curTier = 'engine-down';
      game.llmDrive = { ...TIERS[0].drive };
      emit('warn', { tier: 'engine-down', detail: 'inference engine not up' });
    }
    return;
  }

  const tier = tierFor(snap);
  if (tier.id !== curTier) {
    curTier = tier.id;
    game.llmDrive = { ...tier.drive };
    if (tier.severity) emitTier(tier, snap);
    recordSurge(tier, snap); // World Scribe (worm#66): beacon at the surge
    return;
  }
  // Same tier: re-fire while load persists so busy/overload keeps the world
  // reacting (edge-triggered transitions alone would go quiet).
  const every = REPEAT_POLLS[tier.id];
  if (every && tier.severity && pollCount % every === 0) emitTier(tier, snap);
}

async function pollOnce() {
  try {
    const res = await fetch(`${STATUS_URL}?engine=${engine}`, { cache: 'no-store' });
    onSnapshot(await res.json());
  } catch (e) {
    onSnapshot({ ok: false, error: String((e && e.message) || e) });
  }
}

// Switch engine source. Re-poll immediately and clear the tier so the new
// source's load fires fresh transitions (no stale drive carried over).
export function setLlmEngine(next) {
  if (!ENGINES.includes(next) || next === engine) return;
  engine = next;
  curTier = null;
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
    downWarned = false;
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
  };
}