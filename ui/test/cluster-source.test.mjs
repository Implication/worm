import test from "node:test";
import assert from "node:assert/strict";

const { createClusterSource } = await import("../src/cluster-source.js");

test("cluster faults emit once per edge", () => {
  const events = [];
  const source = createClusterSource({ emit: (event) => events.push(event) });
  const snapshot = {
    ok: true,
    alertmanager: [{ key: "alert:HighMemoryPressure", detail: "HighMemoryPressure: memory pressure" }],
  };

  source.onSnapshot(snapshot);
  source.onSnapshot(snapshot);
  assert.equal(events.length, 1);
  assert.equal(events[0].severity, "critical");
  assert.equal(events[0].payload.signal, "alertmanager");
  assert.equal(events[0].payload.detail, "HighMemoryPressure: memory pressure");
});

test("prometheus faults emit rich details and recover when the snapshot clears", () => {
  const events = [];
  const source = createClusterSource({ emit: (event) => events.push(event) });
  source.onSnapshot({
    ok: true,
    pod_crash: [{ key: "pod:worm/api/api", detail: "worm/api/api restarted 2 times" }],
    oom: [{ key: "oom:worm/api/api", detail: "worm/api/api OOMKilled" }],
    sustained_errors: [{ key: "errors:strix", detail: "strix: 0.25 errors/s" }],
  });
  assert.deepEqual(events.map((event) => event.payload.signal).sort(), [
    "oom", "pod_crash", "sustained_errors",
  ]);
  assert.ok(events.every((event) => event.payload.detail.length > 0));

  source.onSnapshot({ ok: true });
  const resolved = events.filter((event) => event.payload.resolved);
  assert.deepEqual(resolved.map((event) => event.payload.signal).sort(), [
    "oom", "pod_crash", "sustained_errors",
  ]);
});

test("poller fails soft on fetch errors and does not spam steady polls", async () => {
  const events = [];
  let calls = 0;
  let fail = false;
  const source = createClusterSource({
    emit: (event) => events.push(event),
    fetchImpl: async () => {
      calls += 1;
      if (fail) throw new Error("upstream unavailable");
      return { ok: true, json: async () => ({
        ok: true,
        oom: [{ key: "oom:worm/api", detail: "worm/api OOMKilled" }],
      }) };
    },
  });

  await source.pollOnce();
  await source.pollOnce();
  assert.equal(calls, 2);
  assert.equal(events.length, 1);

  fail = true;
  await source.pollOnce();
  assert.equal(events.length, 1, "an unreachable upstream must not clear active faults");
  assert.match(source.state().lastError, /upstream unavailable/);

  fail = false;
  source.onSnapshot({ ok: true });
  assert.equal(events.filter((event) => event.payload.resolved).length, 1);
});

test("stop ignores an in-flight poll response", async () => {
  const events = [];
  let resolveFetch;
  const source = createClusterSource({
    emit: (event) => events.push(event),
    fetchImpl: () => new Promise((resolve) => { resolveFetch = resolve; }),
    setIntervalImpl: () => 1,
    clearIntervalImpl: () => {},
  });
  source.start();
  source.stop();
  resolveFetch({ ok: true, json: async () => ({ ok: true, oom: [{ key: "oom:worm/api" }] }) });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(events.length, 0);
});

test("changed fault details emit once without steady-poll spam", () => {
  const events = [];
  const source = createClusterSource({ emit: (event) => events.push(event) });
  const snapshot = (summary) => ({
    ok: true,
    alertmanager: [{ key: "alert:TargetDown", detail: `TargetDown: ${summary}` }],
  });
  source.onSnapshot(snapshot("target unavailable"));
  source.onSnapshot(snapshot("target unavailable"));
  assert.equal(events.length, 1);
  source.onSnapshot(snapshot("target connection refused"));
  assert.equal(events.length, 2);
  assert.match(events[1].payload.detail, /connection refused/);
});

test("partial upstream failures keep prior faults and still emit healthy ones", () => {
  const events = [];
  const source = createClusterSource({ emit: (event) => events.push(event) });
  source.onSnapshot({
    ok: true,
    alertmanager: [{ key: "alert:HighMemoryPressure", detail: "HighMemoryPressure: memory pressure" }],
  });
  source.onSnapshot({
    ok: false,
    errors: ["alertmanager: unreachable"],
    oom: [{ key: "oom:worm/api", detail: "worm/api OOMKilled" }],
  });
  assert.equal(events.length, 2, "healthy OOM data must survive an Alertmanager outage");
  assert.equal(events[1].payload.signal, "oom");
  assert.equal(events.some((event) => event.payload.resolved), false);
});
