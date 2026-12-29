// Live cluster-fault producer for the reactive event bus.

import { apiPath } from './preview-base.js';

const SIGNALS = ["alertmanager", "pod_crash", "oom", "sustained_errors"];
const POLL_MS = 5000;

function fallbackKey(signal, fault) {
  if (signal === "alertmanager") return `alert:${fault.name || fault.detail}`;
  if (signal === "sustained_errors") return `errors:${fault.service || fault.detail}`;
  return `${signal === "oom" ? "oom" : "pod"}:${fault.namespace || "unknown"}/${fault.pod || "unknown"}/${fault.container || "unknown"}`;
}

function faultChanged(previous, next) {
  if (next.signal === "sustained_errors") {
    const before = Number(previous.rate || 0);
    const after = Number(next.rate || 0);
    return previous.service !== next.service
      || Math.abs(after - before) >= Math.max(0.1, Math.abs(after) * 0.25);
  }
  return ["detail", "name", "summary", "namespace", "pod", "container"]
    .some((field) => previous[field] !== next[field]);
}

function resolvedEvent(payload) {
  return {
    source: "cluster",
    severity: "info",
    payload: { ...payload, resolved: true, detail: `${payload.detail} — resolved` },
  };
}

export function createClusterSource({
  emit = (event) => globalThis.window?.__fireEvent?.(event),
  fetchImpl = (input, init) => globalThis.fetch(input, init),
  pollMs = POLL_MS,
  setIntervalImpl = globalThis.setInterval,
  clearIntervalImpl = globalThis.clearInterval,
} = {}) {
  let active = new Map();
  let timer = null;
  let enabled = false;
  let generation = 0;
  let polling = false;
  let polls = 0;
  let lastError = null;

  function onSnapshot(snapshot) {
    const errors = Array.isArray(snapshot.errors) ? snapshot.errors : [];
    if (!snapshot.ok && errors.length === 0) return;
    const failed = new Set(!snapshot.ok
      ? errors.map((error) => String(error).split(':')[0]).filter((signal) => SIGNALS.includes(signal))
      : []);
    const next = new Map();
    // A failed producer is unknown, not recovered: retain its last faults.
    for (const [key, payload] of active) {
      if (failed.has(payload.signal)) next.set(key, payload);
    }
    for (const signal of SIGNALS) {
      if (failed.has(signal)) continue;
      for (const fault of snapshot[signal] || []) {
        const key = fault.key || fallbackKey(signal, fault);
        const payload = { ...fault, key, signal, category: "fault" };
        const previous = active.get(key);
        next.set(key, payload);
        if (!previous || faultChanged(previous, payload)) {
          emit({ source: "cluster", severity: "critical", payload });
        }
      }
    }
    for (const [key, payload] of active) {
      if (!next.has(key)) emit(resolvedEvent(payload));
    }
    active = next;
  }

  async function pollOnce() {
    if (polling) return;
    const requestGeneration = generation;
    polling = true;
    polls += 1;
    try {
      const response = await fetchImpl(apiPath('/cluster-status'), { cache: 'no-store' });
      if (!response.ok) throw new Error(`cluster status HTTP ${response.status}`);
      const snapshot = await response.json();
      if (requestGeneration !== generation) return;
      lastError = snapshot.ok === false ? (snapshot.errors?.join('; ') || 'cluster status unavailable') : null;
      onSnapshot(snapshot);
    } catch (error) {
      if (requestGeneration === generation) lastError = String(error?.message || error);
      // Keep the last known faults: an unreachable proxy is not a recovery.
    } finally {
      polling = false;
    }
  }

  function start() {
    if (enabled) return;
    enabled = true;
    generation += 1;
    timer = setIntervalImpl(pollOnce, pollMs);
    void pollOnce();
  }

  function stop() {
    enabled = false;
    generation += 1;
    if (timer !== null) clearIntervalImpl(timer);
    timer = null;
    for (const payload of active.values()) emit(resolvedEvent(payload));
    active = new Map();
  }

  function state() {
    return { enabled, polls, lastError, active: Array.from(active.keys()) };
  }

  return { onSnapshot, pollOnce, start, stop, state };
}

const defaultSource = createClusterSource();

export function setClusterEnabled(on) {
  if (on) defaultSource.start(); else defaultSource.stop();
}

export function onClusterSnapshot(snapshot) {
  defaultSource.onSnapshot(snapshot);
}

export function clusterState() {
  return defaultSource.state();
}
