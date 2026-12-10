// World chronicle contracts (worm#68). Pure-module tests: no DOM, no game.
import test from "node:test";
import assert from "node:assert/strict";
import { createChronicle } from "../src/chronicle.js";

test("recordTick appends headings and advances the tick counter", () => {
  const c = createChronicle();
  assert.equal(c.tick, 0);
  assert.equal(c.lastTick(), 0);
  c.recordTick(0); c.recordTick(2); c.recordTick(1);
  assert.equal(c.tick, 3);
  assert.equal(c.lastTick(), 3);
  assert.deepEqual(c.dirs(), [0, 2, 1]);
  assert.equal(c.dirAt(1), 2);
  assert.equal(c.dirAt(3), undefined);
});

test("beginRun resets the history and opens with a run event", () => {
  const c = createChronicle();
  c.recordTick(1); c.recordEvent("eat", { score: 10 });
  c.beginRun({ seed: 42, theme: "CYBER" });
  assert.equal(c.tick, 0);
  assert.deepEqual(c.dirs(), []);
  const runs = c.byType("run");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].tick, 0);
  assert.deepEqual(runs[0].data, { seed: 42, theme: "CYBER" });
});

test("recordEvent timestamps at the current tick and queries slice correctly", () => {
  const c = createChronicle();
  c.recordTick(0);            // tick -> 1
  c.recordEvent("eat", { score: 10 });   // at tick 1
  c.recordTick(1);            // tick -> 2
  c.recordEvent("death", { score: 10 }); // at tick 2
  c.recordTick(2);            // tick -> 3
  assert.equal(c.events().length, 2);
  assert.deepEqual(c.at(1).map(e => e.type), ["eat"]);
  assert.deepEqual(c.at(2).map(e => e.type), ["death"]);
  assert.deepEqual(c.upTo(1).map(e => e.type), ["eat"]);
  assert.deepEqual(c.byType("death").map(e => e.tick), [2]);
});

test("markers() drops the opening run event but keeps the beats", () => {
  const c = createChronicle();
  c.beginRun({ seed: 1 });
  c.recordTick(0); c.recordEvent("eat", {});
  c.recordTick(1); c.recordEvent("death", {});
  const m = c.markers();
  assert.deepEqual(m.map(e => e.type), ["eat", "death"]);
});

test("event ring is bounded: oldest annotations drop, directions never do", () => {
  const c = createChronicle({ eventCap: 4 });
  c.beginRun({});                 // 1 event (run)
  for (let i = 0; i < 10; i++) {  // 10 more events => cap exceeded
    c.recordTick(i % 4);
    c.recordEvent("eat", { i });
  }
  const st = c.stats();
  assert.equal(st.events, 4, "event ring capped at eventCap");
  assert.equal(st.capped, true);
  assert.equal(st.tick, 10, "all 10 headings retained regardless of event cap");
  assert.equal(c.dirs().length, 10, "direction history is never dropped");
});

test("toJSON round-trips the log (audit/export)", () => {
  const c = createChronicle();
  c.beginRun({ seed: 7 });
  c.recordTick(3); c.recordEvent("eat", { score: 10 });
  c.recordTick(1);
  const j = c.toJSON();
  assert.equal(j.v, 1);
  assert.equal(j.tick, 2);
  assert.deepEqual(j.dirs, [3, 1]);
  assert.equal(j.events.length, 2);
  // A rehydrated log reads identically.
  const clone = createChronicle();
  for (const d of j.dirs) clone.recordTick(d);
  assert.deepEqual(clone.dirs(), j.dirs);
});

test("dirs() returns a copy (callers cannot mutate the log)", () => {
  const c = createChronicle();
  c.recordTick(1);
  const d = c.dirs();
  d.push(99);
  assert.deepEqual(c.dirs(), [1], "external mutation must not touch the chronicle");
});