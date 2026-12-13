// worm#221 — weather-strike rig seam: the VOLCANO-only gate + rate limiter
// in rigs/voxel-debris.js, exercised against the REAL physics core and a
// real world ledger (THREE mocked like volcano-rig.test.mjs). Proves:
//   * a VOLCANO LAVARAIN/EMBERFALL landing spawns chunks into the struck
//     structure and the lane writes live DAMAGE as the frames run;
//   * back-to-back landings are rate-limited (minInterval), then fire again;
//   * the seam is theme-isolated (CYBER LAVARAIN never strikes), weather-
//     gated (CLEAR never strikes) and sandbox-only (arena never strikes).
import test from "node:test";
import assert from "node:assert/strict";
import { createVoxelDebrisRig } from "../src/rigs/voxel-debris.js";
import { resolveArchitecture, placedAt } from "../src/architecture.js";
import { cellAt } from "../src/sandbox.js";
import { createWorldLedger } from "../src/world-ledger.js";

const SEED = 2211;
const DT = 1 / 60;
const LAVARAIN_MIN_INTERVAL = 0.35; // must match WEATHER_PROFILES.LAVARAIN.strike

// ---- mocks (same shape as volcano-rig.test.mjs) --------------------------

class Batch {
  instanceMatrix = { setUsage() {}, needsUpdate: false };
  instanceColor = { setUsage() {}, needsUpdate: false };
  constructor(geometry, material, limit) {
    this.limit = limit;
    this.material = material;
    this.count = 0;
  }
  setMatrixAt(i, m) { assert.ok(i < this.limit && m.every(Number.isFinite)); }
  setColorAt() {}
  dispose() {}
}
class Material {
  constructor(options) { Object.assign(this, options); }
  dispose() {}
}
const three = {
  InstancedMesh: Batch,
  MeshStandardMaterial: Material,
  MeshBasicMaterial: Material,
  DynamicDrawUsage: 1,
};
const dummy = {
  position: { set() {} },
  rotation: { set() {} },
  scale: { set() {} },
  matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  updateMatrix() {},
};
const scene = { add() {}, remove() {} };
function mockColor() {
  const c = { r: 1, g: 1, b: 1 };
  c.set = (v) => {
    if (typeof v === "string") {
      const h = v.replace("#", "");
      c.r = parseInt(h.slice(0, 2), 16) / 255;
      c.g = parseInt(h.slice(2, 4), 16) / 255;
      c.b = parseInt(h.slice(4, 6), 16) / 255;
    }
    return c;
  };
  c.setRGB = (r, g, b) => { c.r = r; c.g = g; c.b = b; return c; };
  return c;
}

// Recording ledger (same pattern as debris-physics.test.mjs).
function recordingLedger(capacity = 512) {
  const inner = createWorldLedger({ storage: null, capacity });
  const appends = [];
  return {
    appends,
    append(kind, sx, sy, data, opts) {
      const m = inner.append(kind, sx, sy, data, opts);
      if (m) appends.push(m);
      return m;
    },
    list: () => inner.list(),
    slotState: (s, a, x, y) => inner.slotState(s, a, x, y),
  };
}

// A VOLCANO spec-structure cell FAR from the onset focus (cam target 0,0)
// so the DAMAGE asserted below can only come from the strike seam, not the
// front-arrival onset burst. Authored downtown cores are skipped (immune).
function findFarStructCell(arch, ledger, obstacles) {
  const S = arch.slot;
  for (let y = 5 * S; y <= 9 * S; y++) {
    for (let x = 5 * S; x <= 9 * S; x++) {
      if (placedAt(arch, x, y)) continue;
      const c = cellAt(SEED, x, y, null, obstacles, arch, ledger);
      if (c.struct) return { x, y, h: c.struct.height };
    }
  }
  return null;
}

function fixture({ theme = "VOLCANO", weather = "LAVARAIN", sandbox = true } = {}) {
  const ledger = recordingLedger();
  const arch = resolveArchitecture(theme);
  const game = {
    seed: SEED, sandbox, tick: 100, chron: null,
    env: { theme, weather, obstacles: "MAZE" },
    arch, ledger,
  };
  const rig = createVoxelDebrisRig(three, {
    box: {}, dummy, scene, game,
    tmpColor: mockColor(), cx: 0, cz: 0,
    cam: { target: { x: 0, z: 0 } },
  });
  // First frame establishes world identity (resync) and runs the onset —
  // before any strike exists.
  rig.update(DT, 0);
  return { rig, game, ledger };
}

// ---- the seam fires: VOLCANO LAVARAIN → live DAMAGE ----------------------

test("worm#221: VOLCANO LAVARAIN strike spawns into the structure and writes live DAMAGE", () => {
  const { rig, game, ledger } = fixture();
  const cell = findFarStructCell(game.arch, ledger, "MAZE");
  assert.ok(cell, "VOLCANO world must contain a strikable spec-structure cell");
  const baseline = ledger.appends.length; // onset-burst writes stay below this line

  assert.equal(rig.weatherStrike(cell.x, cell.y), true, "declared strike weather fires");
  const mid = rig.debug();
  assert.equal(mid.stats.strikes, 1);
  assert.equal(mid.stats.struckStructures, 1, "the strike must register as a structure hit");
  assert.ok(mid.stats.chunksSpawned >= 2, "contact chunks spawn at the strike point");

  // Drive frames: the chunks fall back into the struck volume and the rig's
  // consumeEvents writes DAMAGE through the ledger lane in real time.
  for (let f = 0; f < 120 && ledger.appends.length === baseline; f++) {
    game.tick++;
    rig.update(DT, (f + 1) * 16);
  }
  const fresh = ledger.appends.slice(baseline);
  assert.ok(fresh.length > 0, "strike must produce live ledger writes while the front runs");
  assert.ok(fresh.some((m) => m.kind === "DAMAGE"), "expected a DAMAGE write, got " + fresh.map((m) => m.kind).join(","));
  const d = rig.debug();
  assert.ok(d.stats.writes > 0, "rig stats must count the lane writes");
  assert.ok(d.stats.impacts + d.stats.shatters > 0, "collision events must fire");
});

test("worm#221: EMBERFALL cinder pops strike too (VOLCANO baseline hint)", () => {
  const { rig, game } = fixture({ weather: "EMBERFALL" });
  const cell = findFarStructCell(game.arch, game.ledger, "MAZE");
  assert.ok(cell);
  assert.equal(rig.weatherStrike(cell.x, cell.y), true);
  assert.equal(rig.debug().stats.struckStructures, 1);
});

// ---- rate limiter ---------------------------------------------------------

test("worm#221: strike rate limiter bounds a full-screen downpour", () => {
  const { rig, game } = fixture();
  const cell = findFarStructCell(game.arch, game.ledger, "MAZE");
  assert.ok(cell);
  assert.equal(rig.weatherStrike(cell.x, cell.y), true, "first landing fires");
  assert.equal(rig.weatherStrike(cell.x + 0.4, cell.y), false, "inside minInterval → rejected");
  assert.equal(rig.weatherStrike(cell.x - 0.4, cell.y + 0.4), false, "still rejected");
  assert.equal(rig.debug().stats.strikes, 1, "only the first landing counted");
  // Drain the interval through the frame clock, then it fires again.
  const frames = Math.ceil(LAVARAIN_MIN_INTERVAL / DT) + 1;
  for (let f = 0; f < frames; f++) { game.tick++; rig.update(DT, f * 16); }
  assert.equal(rig.weatherStrike(cell.x - 0.4, cell.y), true, "after the interval → fires again");
  assert.equal(rig.debug().stats.strikes, 2);
});

// ---- isolation gates ------------------------------------------------------

test("worm#221: the strike seam is theme-isolated, weather-gated and sandbox-only", () => {
  const probe = fixture();
  const cell = findFarStructCell(probe.game.arch, probe.ledger, "MAZE");
  assert.ok(cell);
  probe.rig.weatherStrike(cell.x, cell.y); // positive control

  // CYBER runs the SAME weather id but never declared `strikes` → no seam.
  const cyber = fixture({ theme: "CYBER", weather: "LAVARAIN" });
  assert.equal(cyber.rig.weatherStrike(cell.x, cell.y), false, "CYBER LAVARAIN must not strike");
  assert.equal(cyber.rig.debug().stats.strikes, 0);

  // VOLCANO CLEAR never strikes.
  const clear = fixture({ weather: "CLEAR" });
  assert.equal(clear.rig.weatherStrike(cell.x, cell.y), false);

  // VOLCANO STORM rides the vortex/gust fields, not the strike seam.
  const storm = fixture({ weather: "STORM" });
  assert.equal(storm.rig.weatherStrike(cell.x, cell.y), false);

  // Arena (non-sandbox): the damage lane never runs.
  const arena = fixture({ sandbox: false });
  assert.equal(arena.rig.weatherStrike(cell.x, cell.y), false);
});

test("worm#221: VOLCANO ocean meteor impact floods nearby coastal structures with water COAT + DAMAGE", () => {
  const { rig, game, ledger } = fixture({ weather: "METEORS" });
  const cell = findFarStructCell(game.arch, ledger, "MAZE");
  assert.ok(cell, "VOLCANO world must contain a coastal structure cell");
  const baseline = ledger.appends.length;

  // Impact just outside the structure triggers coastal surge/flooding.
  assert.equal(rig.oceanImpact(cell.x + 1, cell.y + 1), true);
  const fresh = ledger.appends.slice(baseline);
  assert.ok(fresh.some((m) => m.kind === "COAT" && m.data && m.data.surface === "water"),
    "ocean impact must apply water COAT flooding");
  assert.ok(fresh.some((m) => m.kind === "DAMAGE"),
    "ocean impact must apply coastal water DAMAGE");
  assert.equal(rig.debug().stats.oceanImpacts, 1);

  // Rate limiter + theme isolation
  assert.equal(rig.oceanImpact(cell.x, cell.y), false, "cooldown blocks immediate repeat");
  const cyber = fixture({ theme: "CYBER", weather: "METEORS" });
  assert.equal(cyber.rig.oceanImpact(cell.x, cell.y), false, "CYBER has no volcanic island ocean surge");
});
