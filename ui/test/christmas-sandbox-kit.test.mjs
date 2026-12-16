// issue #252 (M3 part 1) — the CHRISTMAS alpine-market Sandbox biome kit.
//
// The streamed Sandbox consumes a theme's architecture spec through
// resolveArchitecture + structureAt. Before #252 CHRISTMAS fell back to the
// empty DEFAULT_SPEC, so the Christmas world was bare. These tests lock the
// contracted registry + skin, prove structureAt actually places the kit (in
// positive AND negative chunk coordinates), and guard the isolation contract:
// no other theme may gain a christmas layer, and DEFAULT stays structure-less.
// Pure-module tests: no DOM, no three.js, no game state.
import test from "node:test";
import assert from "node:assert/strict";
import { ARCH_REGISTRY, resolveArchitecture, structureAt } from "../src/architecture.js";
import { sandboxSkin, SANDBOX_SKINS } from "../src/data.js";

const XMAS = resolveArchitecture("CHRISTMAS", null);
const SEED = 1337;

// ---------------------------------------------------------------------------
// 1. Registry contract: the exact blueprint ids + top-level fields.
// ---------------------------------------------------------------------------

test("resolveArchitecture('CHRISTMAS') ships the contracted structures + landmarks", () => {
  assert.equal(XMAS.id, "CHRISTMAS");
  assert.equal(XMAS.slot, 4);
  assert.equal(XMAS.salt, 0x2c0d15e5);
  assert.equal(XMAS.landmarkPct, 3);
  assert.equal(XMAS.structurePct, 84);
  assert.equal(XMAS.basePct, 2);

  assert.deepEqual(
    XMAS.structures.map((b) => b.id),
    ["chalet", "gingerbread-house", "toy-workshop", "market-stall", "pine", "fir-cluster", "woodshed", "fence"],
  );
  assert.deepEqual(
    XMAS.landmarks.map((b) => b.id),
    ["great-fir", "timber-station"],
  );
  // Both landmarks are beacons (the glowing village fir + the train berth).
  for (const l of XMAS.landmarks) assert.equal(l.beacon, true, `${l.id} must beacon`);

  // The christmas layer flag carries the alpine-market style.
  assert.equal(XMAS.christmas?.style, "alpine-market");
});

test("the raw ARCH_REGISTRY.CHRISTMAS blueprint carries the contracted footprints/heights/weights", () => {
  const spec = ARCH_REGISTRY.CHRISTMAS;
  assert.ok(spec, "CHRISTMAS must exist in ARCH_REGISTRY");

  const struct = (id) => spec.structures.find((b) => b.id === id);
  assert.deepEqual(struct("chalet").footprints, [[3, 2], [2, 3], [2, 2]]);
  assert.deepEqual(struct("market-stall").footprints, [[2, 1], [1, 2]]);
  assert.deepEqual(struct("pine").footprints, [[1, 1], [2, 1], [1, 2]]);
  assert.deepEqual(struct("fir-cluster").footprints, [[2, 2], [1, 2], [2, 1]]);
  assert.deepEqual(struct("woodshed").footprints, [[2, 2], [2, 1]]);
  assert.deepEqual(struct("fence").footprints, [[3, 1], [1, 3]]);

  const lm = (id) => spec.landmarks.find((b) => b.id === id);
  assert.deepEqual(lm("great-fir").footprints, [[2, 2]]);
  assert.deepEqual(lm("timber-station").footprints, [[3, 2], [2, 3]]);

  // Facades drive the renderer's material picks.
  assert.deepEqual(struct("chalet").facades, ["chalet"]);
  assert.deepEqual(struct("gingerbread-house").facades, ["gingerhouse"]);
  assert.deepEqual(struct("toy-workshop").facades, ["workshop"]);
  assert.deepEqual(struct("market-stall").facades, ["stall"]);
  assert.deepEqual(lm("great-fir").facades, ["greatfir"]);
  assert.deepEqual(lm("timber-station").facades, ["station"]);
});

// ---------------------------------------------------------------------------
// 2. structureAt() actually places things over a large sampled grid.
// ---------------------------------------------------------------------------

test("structureAt places chalet/pine/market-stall at a plausible nonzero rate", () => {
  const ids = new Map();
  let placed = 0, total = 0;
  for (let x = -120; x < 120; x += 2) {
    for (let y = -120; y < 120; y += 2) {
      total++;
      const st = structureAt(SEED, x, y, XMAS);
      if (!st) continue;
      placed++;
      ids.set(st.id, (ids.get(st.id) || 0) + 1);
    }
  }
  // A real biome: a meaningful slice of sampled cells carry a structure.
  assert.ok(placed / total > 0.05, `structure occupancy ${(placed / total).toFixed(3)} too low`);
  for (const id of ["chalet", "pine", "market-stall"]) {
    assert.ok((ids.get(id) || 0) > 0, `expected ${id} to appear in the world`);
  }
});

test("great-fir + timber-station landmarks each appear at least once", () => {
  const seen = new Set();
  for (let sx = -30; sx < 30; sx++) {
    for (let sy = -30; sy < 30; sy++) {
      const st = structureAt(SEED, sx * XMAS.slot, sy * XMAS.slot, XMAS);
      if (st && st.isLandmark) seen.add(st.id);
    }
  }
  assert.ok(seen.has("great-fir"), "the glowing village fir must appear");
  assert.ok(seen.has("timber-station"), "the steam-train berth must appear");
});

// ---------------------------------------------------------------------------
// 3. Negative chunk coordinates place too (floor-div slot math, no clamp).
// ---------------------------------------------------------------------------

test("negative chunk coordinates (-200..-40) place structures with the same determinism", () => {
  const ids = new Set();
  let placed = 0;
  const first = [];
  for (let x = -200; x < -40; x += 2) {
    for (let y = -200; y < -40; y += 2) {
      const st = structureAt(SEED, x, y, XMAS);
      const st2 = structureAt(SEED, x, y, XMAS);
      // Determinism holds in negative space identically.
      assert.equal(JSON.stringify(st), JSON.stringify(st2), `neg cell ${x},${y} not stable`);
      first.push(JSON.stringify(st));
      if (!st) continue;
      placed++;
      ids.add(st.id);
    }
  }
  assert.ok(placed > 0, "negative chunk coordinates must place structures");
  // A second independent pass over the same negative window is identical.
  const second = [];
  for (let x = -200; x < -40; x += 2) {
    for (let y = -200; y < -40; y += 2) {
      const st = structureAt(SEED, x, y, XMAS);
      second.push(JSON.stringify(st));
    }
  }
  assert.deepEqual(first, second, "negative-coord placements must be deterministic across passes");
});

// ---------------------------------------------------------------------------
// 4. Determinism: same seed + same coords => identical structure over two passes.
// ---------------------------------------------------------------------------

test("structureAt is deterministic across two independent passes (same seed)", () => {
  const a = [], b = [];
  for (let x = -60; x < 60; x += 3) {
    for (let y = -60; y < 60; y += 3) {
      a.push(JSON.stringify(structureAt(SEED, x, y, XMAS)));
      b.push(JSON.stringify(structureAt(SEED, x, y, XMAS)));
    }
  }
  assert.deepEqual(a, b);
});

// ---------------------------------------------------------------------------
// 5. NO LEAK: DEFAULT stays structure-less; other themes keep their blueprints
//    and none gain a christmas layer.
// ---------------------------------------------------------------------------

test("DEFAULT stays structure-less and structure-free", () => {
  const d = resolveArchitecture("DEFAULT", null);
  assert.equal(d.structures.length, 0);
  assert.equal(d.landmarks.length, 0);
  assert.equal(d.christmas, null);
});

// Structure-id lists captured from the branch BEFORE the CHRISTMAS kit landed.
// Any drift here means the kit leaked into another theme.
const PRIOR_BLUEPRINTS = {
  CYBER:   { s: ["tier-tower", "slab-tower", "needle", "low-rise"], l: ["data-spire"] },
  GARDEN:  { s: ["teahouse", "wall", "torii", "ishidoro", "bamboo", "kaede", "sakura", "bonsai"], l: ["pagoda"] },
  VOLCANO: { s: ["basalt-stack", "fumarole", "stilt-hut", "onsen-hut", "lookout", "lava-arch", "palm-grove", "torch-post"], l: ["caldera-cone", "lighthouse"] },
  MATRIX:  { s: ["code-column", "stack"], l: ["root-node"] },
  ARCADE:  { s: ["megablock", "arcade-pad"], l: ["totem"] },
};

test("CYBER/GARDEN/VOLCANO/MATRIX/ARCADE resolved blueprint ids are unchanged", () => {
  for (const [theme, prior] of Object.entries(PRIOR_BLUEPRINTS)) {
    const a = resolveArchitecture(theme, null);
    assert.deepEqual(a.structures.map((b) => b.id), prior.s, `${theme} structures drifted`);
    assert.deepEqual(a.landmarks.map((b) => b.id), prior.l, `${theme} landmarks drifted`);
    // No theme inherits the christmas layer.
    assert.equal(a.christmas, null, `${theme} must not inherit the christmas layer`);
  }
});

test("the christmas layer flag is isolated to CHRISTMAS only", () => {
  assert.equal(resolveArchitecture("CHRISTMAS", null).christmas?.style, "alpine-market");
  for (const theme of ["DEFAULT", "CYBER", "GARDEN", "VOLCANO", "MATRIX", "ARCADE"]) {
    assert.equal(resolveArchitecture(theme, null).christmas, null, `${theme} must not carry a christmas layer`);
  }
});

// ---------------------------------------------------------------------------
// 6. Skin contract: SANDBOX_SKINS.CHRISTMAS.groundY exists with the GARDEN keys.
// ---------------------------------------------------------------------------

test("SANDBOX_SKINS.CHRISTMAS.groundY carries the contracted strata keys", () => {
  const g = SANDBOX_SKINS.CHRISTMAS.groundY;
  assert.ok(g, "CHRISTMAS skin must ship a groundY block");
  assert.equal(g.water, -0.16);
  assert.equal(g.base, 0);
  assert.equal(g.terrace, 0.22);
  assert.equal(g.waterPct, 12);
  assert.equal(g.terracePct, 18);
  // Same key names GARDEN uses, so the existing generator reads it unchanged.
  assert.deepEqual(Object.keys(g).sort(), ["base", "terrace", "terracePct", "water", "waterPct"]);
});

test("sandboxSkin('CHRISTMAS') returns the groundY block", () => {
  const skin = sandboxSkin("CHRISTMAS");
  assert.ok(skin.groundY, "sandboxSkin('CHRISTMAS') must expose groundY");
  assert.equal(skin.groundY.waterPct, 12);
  // Existing skin fields are preserved alongside groundY.
  assert.equal(skin.snowPocket, false);
});