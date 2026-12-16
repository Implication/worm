// Theme pickup shapes: ARCTIC owns its ice-crystal pickup and existing fruit
// reskins when the world hops themes instead of staying CYBER-shaped.
import test from "node:test";
import assert from "node:assert/strict";

// ---- Minimal DOM stubs (game.js touches document at import time) ----------
const stubEl = () => ({
  textContent: "", innerHTML: "", className: "", value: "", src: "",
  style: {}, dataset: {},
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  appendChild() {}, remove() {}, addEventListener() {}, removeEventListener() {},
  getContext: () => new Proxy({}, { get: (t, p) => (p === "canvas" ? {} : () => {}) }),
  width: 0, height: 0, clientWidth: 600,
  querySelector: () => null, querySelectorAll: () => [],
});
globalThis.document = {
  getElementById: () => stubEl(),
  createElement: () => stubEl(),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  body: stubEl(),
  head: stubEl(),
};
globalThis.window = globalThis;
globalThis.location = { search: "", href: "http://localhost/", protocol: "http:" };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
globalThis.fetch = async () => ({ json: async () => ({ ok: false }) });
globalThis.performance = { now: () => 0 };

const { game, syncFoodCount } = await import("../src/game.js");
const { THEME_REGISTRY, FRUIT_SHAPES } = await import("../src/data.js");

test("ARCTIC pickups use the theme-owned iceCrystal shape", () => {
  assert.deepEqual(THEME_REGISTRY.ARCTIC.fruits, ["iceCrystal"]);
  const parts = FRUIT_SHAPES.iceCrystal;
  assert.ok(Array.isArray(parts) && parts.length >= 4, "iceCrystal is a real multi-part pickup");
  const roles = new Set(["food", "lite", "stem", "leaf", "gold", "chrome"]);
  for (const part of parts) {
    assert.equal(part.length, 7);
    for (let i = 0; i < 6; i++) assert.ok(Number.isFinite(part[i]));
    assert.ok(roles.has(part[6]), `unknown fruit role ${part[6]}`);
  }
  assert.ok(!THEME_REGISTRY.ARCTIC.fruits.includes("datacore"));
  assert.ok(!THEME_REGISTRY.ARCTIC.fruits.includes("gem"));
});

test("theme hop replaces CYBER-shaped foods already on the board", () => {
  game.env = { ...game.env, theme: "ARCTIC", food: "SINGLE" };
  game.sandbox = false;
  game.dream = null;
  game.worm = [{ x: 10, y: 8 }, { x: 9, y: 8 }];
  game.rocks = [];
  game.foods = [
    { x: 1, y: 1, phase: 0, shape: "datacore" },
    { x: 2, y: 2, phase: 0, shape: "gem" },
  ];
  syncFoodCount();
  assert.equal(game.foods.length, 1);
  for (const f of game.foods) {
    assert.ok(THEME_REGISTRY.ARCTIC.fruits.includes(f.shape),
      `stale pickup shape ${f.shape} survived the ARCTIC theme hop`);
  }
});
