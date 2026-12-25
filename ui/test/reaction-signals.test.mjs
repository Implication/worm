import test from "node:test";
import assert from "node:assert/strict";
import {
  SIGNAL_REACTIONS,
  SIGNAL_TAXONOMY,
  classifySnapshot,
} from "../src/reaction-signals.js";

test("signal taxonomy separates workload from cluster faults", () => {
  for (const signal of ["throughput", "queue"]) {
    assert.equal(SIGNAL_TAXONOMY[signal].category, "workload");
    assert.equal(SIGNAL_TAXONOMY[signal].severity, "info");
  }
  for (const signal of ["alertmanager", "pod_crash", "oom", "sustained_errors"]) {
    assert.equal(SIGNAL_TAXONOMY[signal].category, "fault");
    assert.equal(SIGNAL_TAXONOMY[signal].severity, "critical");
    assert.ok(SIGNAL_REACTIONS[signal], `${signal} needs a reaction preset`);
  }
});

test("snapshot fault fields take precedence over normal throughput", () => {
  const base = { ok: true, engine_up: true, workers: 12 };
  const cases = [
    [{ alertmanager: [{ status: "firing" }] }, "alertmanager"],
    [{ pod_restarts: 1 }, "pod_crash"],
    [{ oom_killed: true }, "oom"],
    [{ sustained_error_rate: 0.2 }, "sustained_errors"],
    [{ deferred: 2 }, "queue"],
    [{}, "throughput"],
  ];
  for (const [extra, expected] of cases) {
    assert.equal(classifySnapshot({ ...base, ...extra }), expected);
  }
  assert.equal(classifySnapshot({ ...base, signal: "throughput", alerts: [{}] }), "alertmanager");
});
