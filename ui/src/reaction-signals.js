// Signal taxonomy shared by telemetry producers and reactive consumers.
// Workload describes healthy demand; faults describe conditions that need an alert.

export const SIGNAL_TAXONOMY = {
  throughput: { category: "workload", severity: "info" },
  queue: { category: "workload", severity: "info" },
  engine_down: { category: "fault", severity: "warn" },
  telemetry: { category: "fault", severity: "warn" },
  alertmanager: { category: "fault", severity: "critical" },
  pod_crash: { category: "fault", severity: "critical" },
  oom: { category: "fault", severity: "critical" },
  sustained_errors: { category: "fault", severity: "critical" },
};

// Signal presets customize the reaction, not the theme's weather roster.
// `baseSeverity` chooses the theme table entry; the remaining fields describe
// the signal kind and are merged by reactive.js.
export const SIGNAL_REACTIONS = {
  throughput: {
    baseSeverity: "info", mood: "THINKING", holdMs: 7000, pulse: 0.45,
    toast: "Throughput — normal inference burst", burstParts: ["head"],
  },
  queue: {
    baseSeverity: "info", mood: "STRAINED", holdMs: 7000, pulse: 0.65,
    toast: "Queue activity — deferred inference work", burstParts: ["head", "mid"],
  },
  engine_down: {
    baseSeverity: "warn", mood: "STRAINED", holdMs: 11000, pulse: 0.9,
    toast: "Inference engine down", burstParts: ["head", "mid"], shake: 0.04,
  },
  telemetry: {
    baseSeverity: "warn", mood: "STRAINED", holdMs: 11000, pulse: 0.9,
    toast: "Telemetry unavailable — last drive retained", burstParts: ["head", "mid"], shake: 0.04,
  },
  alertmanager: {
    baseSeverity: "critical", mood: "INFERNO", holdMs: 15000, pulse: 1.3,
    toast: "Cluster alert — Alertmanager firing", burstParts: ["head", "mid", "tail"], shake: 0.10,
  },
  pod_crash: {
    baseSeverity: "critical", mood: "INFERNO", holdMs: 15000, pulse: 1.3,
    toast: "Cluster fault — pod crash or restart", burstParts: ["head", "mid", "tail"], shake: 0.10,
  },
  oom: {
    baseSeverity: "critical", mood: "INFERNO", holdMs: 15000, pulse: 1.3,
    toast: "Cluster fault — out of memory", burstParts: ["head", "mid", "tail"], shake: 0.10,
  },
  sustained_errors: {
    baseSeverity: "critical", mood: "INFERNO", holdMs: 15000, pulse: 1.3,
    toast: "Cluster fault — sustained inference errors", burstParts: ["head", "mid", "tail"], shake: 0.10,
  },
};

/** Classify the snapshot's signal without confusing demand for a fault. */
export function classifySnapshot(snap) {
  if (!snap.ok) return "telemetry";
  if (!snap.engine_up) return "engine_down";

  const present = (value) => Array.isArray(value) ? value.length > 0 : Boolean(value);
  if (present(snap.alertmanager) || present(snap.alertmanager_fires) || present(snap.alerts)) {
    return "alertmanager";
  }
  if (present(snap.pod_crash) || present(snap.pod_restarts) || present(snap.crashes)) {
    return "pod_crash";
  }
  if (present(snap.oom) || present(snap.oom_killed)) return "oom";
  if (present(snap.sustained_errors) || present(snap.sustained_error_rate)) {
    return "sustained_errors";
  }
  if (typeof snap.signal === "string" && SIGNAL_TAXONOMY[snap.signal]) return snap.signal;
  if ((snap.deferred || 0) > 0 || (snap.kv_waiting || 0) > 0) return "queue";
  return "throughput";
}
