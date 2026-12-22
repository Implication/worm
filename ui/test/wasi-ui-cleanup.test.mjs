import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const main = readFileSync(new URL("../src/main.js", import.meta.url), "utf8");

test("Lab removes WASI inspector chrome and keeps product controls", () => {
  for (const id of ["cap-wasi-io", "wasi-stdout", "wasi-syscalls", "env-latency"]) {
    assert.ok(!html.includes(`id="${id}"`), `${id} must not remain in the UI`);
    assert.ok(!main.includes(`getElementById("${id}")`), `${id} must not have a DOM binding`);
  }
  for (const id of [
    "hud-brain", "species-picker", "btn-species", "btn-download",
    "btn-spectator", "btn-reactive", "btn-pulse",
  ]) {
    assert.ok(html.includes(`id="${id}"`), `${id} must remain available`);
  }
  assert.ok(html.includes("Spectator Worlds"));
  assert.ok(html.includes("Cluster Reactive"));
  assert.ok(html.includes("<span>Apply</span>"));
  assert.ok(!html.includes("Apply via WASI"));
});

test("AI pilot and wasm download wiring remain intact", () => {
  assert.ok(html.includes("Mode: AI Pilot"));
  assert.ok(!html.includes("WASI AI Pilot"));
  assert.ok(!html.includes("WASI Worm Lab"));
  assert.ok(main.includes("Mode: AI Pilot"));
  assert.ok(!main.includes("WASI AI Pilot"));
  assert.ok(main.includes("runWasiDirector(text, game.allowIo)"));
  assert.ok(main.includes('getElementById("btn-download").addEventListener("click"'));
});
