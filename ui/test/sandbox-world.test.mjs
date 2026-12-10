// Sandbox world determinism + chunk-streaming contracts.
// Pure-module tests: no DOM, no three.js, no game state.
import test from "node:test";
import assert from "node:assert/strict";
import { ALL_THEMES, SANDBOX_SKINS, sandboxSkin } from "../src/data.js";
import { CHUNK, SAFE_RADIUS, hashCell, cellAt, cellSolid, cellBlocked, propAt, phasingSegments, createChunkStream, groundYAt, districtActive, districtOf, structureAt, towerAt, monorailDeckAt, avenueStep, DIST, ST, MONORAIL } from "../src/sandbox.js";

test("hashCell is deterministic and seed-sensitive", () => {
  assert.equal(hashCell(1337, 3, -7), hashCell(1337, 3, -7));
  assert.notEqual(hashCell(1337, 3, -7), hashCell(1338, 3, -7));
  assert.notEqual(hashCell(1337, 3, -7), hashCell(1337, -7, 3));
});

test("spawn safe zone is always open (reset never traps the worm)", () => {
  for (const seed of [1, 1337, 99999, -42]) {
    for (let x = -SAFE_RADIUS; x <= SAFE_RADIUS; x++) {
      for (let y = -SAFE_RADIUS; y <= SAFE_RADIUS; y++) {
        assert.equal(cellSolid(seed, x, y), false, `seed ${seed} cell ${x},${y} solid`);
      }
    }
  }
});

test("cellAt is a pure function of (seed,x,y) — same seed rebuilds the same world", () => {
  const a = [], b = [];
  for (let x = -64; x < 64; x += 7) {
    for (let y = -64; y < 64; y += 5) {
      a.push(JSON.stringify(cellAt(42, x, y)));
      b.push(JSON.stringify(cellAt(42, x, y)));
    }
  }
  assert.deepEqual(a, b);
});

test("solid density lands near the 6% target", () => {
  let solid = 0, total = 0;
  for (let x = -200; x < 200; x++) {
    for (let y = -200; y < 200; y += 4) {
      total++;
      if (cellSolid(7, x, y)) solid++;
    }
  }
  const pct = solid / total;
  assert.ok(pct > 0.02 && pct < 0.12, `solid density ${pct.toFixed(4)} out of range`);
});

test("propAt never places props on solid cells", () => {
  for (let x = -80; x < 80; x += 3) {
    for (let y = -80; y < 80; y += 3) {
      const p = propAt(11, x, y);
      if (cellSolid(11, x, y)) assert.equal(p.kind, 0);
      assert.ok(p.kind >= 0 && p.kind <= 3);
    }
  }
});

test("chunk stream loads a bounded radius and evicts what falls behind", () => {
  const s = createChunkStream(5, 3);
  s.ensure(0, 0);
  const st0 = s.stats();
  assert.equal(st0.loaded, 49); // (2*3+1)^2
  assert.ok(st0.generated >= 49);
  assert.equal(st0.evicted, 0);
  // Roam ~640 cells away. Retention window is radius+1, so loaded stays
  // bounded by (2*(r+1)+1)^2 = 81 even mid-transition.
  const bound = (2 * (3 + 1) + 1) ** 2;
  for (let i = 1; i <= 40; i++) {
    s.ensure(i * CHUNK * 2, 0);
    assert.ok(s.stats().loaded <= bound, `loaded ${s.stats().loaded} exceeds bound ${bound}`);
  }
  const st1 = s.stats();
  assert.ok(st1.evicted > 0, "expected evictions after long travel");
  // The origin region is fully evicted: nothing cached near (0,0) anymore.
  assert.equal(s.chunksInRect(-8, -8, 16, 16).length, 0, "origin chunks should be evicted");
});

test("chunk payloads match the pure cell functions (streaming is sensor-transparent)", () => {
  const s = createChunkStream(11, 2);
  s.ensure(3, -5);
  let seen = 0;
  for (const ch of s.chunksInRect(-40, -40, 80, 80)) {
    seen++;
    for (let ly = 0; ly < CHUNK; ly++) {
      for (let lx = 0; lx < CHUNK; lx++) {
        const x = ch.cx * CHUNK + lx, y = ch.cy * CHUNK + ly, i = ly * CHUNK + lx;
        assert.equal(!!ch.solid[i], cellSolid(11, x, y), `solid mismatch at ${x},${y}`);
        assert.equal(!!ch.props[i], propAt(11, x, y).kind !== 0, `prop mismatch at ${x},${y}`);
      }
    }
  }
  assert.ok(seen > 0, "no chunks returned for the rect");
});

test("regeneration after eviction is byte-identical (deterministic rebuild)", () => {
  const s = createChunkStream(9, 2);
  s.ensure(0, 0);
  const before = [];
  for (const ch of s.chunksInRect(-16, -16, 32, 32)) before.push(Array.from(ch.solid).join(""));
  for (let i = 1; i <= 30; i++) s.ensure(i * 16, 0); // evict the origin chunks
  s.ensure(0, 0);                                    // stream back home
  const after = [];
  for (const ch of s.chunksInRect(-16, -16, 32, 32)) after.push(Array.from(ch.solid).join(""));
  assert.deepEqual(before, after);
});

test("phasingSegments marks exactly the segments standing on phase-zone cells", () => {
  const seed = 1337;
  let open = null, solid = null;
  for (let x = -40; x < 40 && (!open || !solid); x++) {
    for (let y = -40; y < 40 && (!open || !solid); y++) {
      if (!open && !cellBlocked(seed, x, y)) open = { x, y };
      if (!solid && cellSolid(seed, x, y)) solid = { x, y };
    }
  }
  assert.ok(open && solid, "expected an open cell and a solid cell");
  // (0,0) is always inside the spawn safe zone => never a phase cell
  const worm = [open, { x: 0, y: 0 }, solid, open];
  const idx = phasingSegments(seed, worm, []);
  assert.deepEqual(idx, [2], "only the segment on the solid cell phases");
  // reused out-array: exact rewrite each call, no growth
  const out = [];
  phasingSegments(seed, worm, out);
  assert.deepEqual(out, [2]);
  assert.equal(phasingSegments(seed, [open, { x: 0, y: 0 }], out).length, 0);
});

test("phase-zone cells: solid + pylons/slabs phase, floor studs stay outside", () => {
  const seed = 11;
  let pylons = 0, studs = 0, slabs = 0;
  for (let x = -60; x < 60; x += 2) {
    for (let y = -60; y < 60; y += 2) {
      const blocked = cellBlocked(seed, x, y);
      if (cellSolid(seed, x, y)) { assert.ok(blocked, "solid cell must phase"); continue; }
      const p = propAt(seed, x, y);
      if (p.kind === 1) { assert.ok(blocked, "pylon must phase"); pylons++; }
      else if (p.kind === 3) { assert.ok(blocked, "slab must phase"); slabs++; }
      else { assert.ok(!blocked, `open cell (kind ${p.kind}) must stay outside the zone`); if (p.kind === 2) studs++; }
    }
  }
  assert.ok(pylons > 0 && slabs > 0 && studs > 0, `coverage: pylon=${pylons} stud=${studs} slab=${slabs}`);
});

// Issue #63: the sandbox is unlocked for every theme — each ships its own
// SANDBOX_SKINS entry (no CYBER-only code path), the named themes carry
// custom phase treatments, and the groundY elevation hook is inert for flat
// themes but deterministic + banded under a strata profile.

const PHASE_MODES = ["glitch", "fade", "dissolve", "ember", "rustle", "wisp", "shatter"];

function assertSkinSchema(theme, skin) {
  assert.ok(skin && typeof skin === "object", `${theme}: skin missing`);
  assert.ok(typeof skin.checkerDim === "number" && skin.checkerDim > 0.5 && skin.checkerDim <= 1, `${theme}: checkerDim out of range`);
  assert.ok(skin.traceTile === null || typeof skin.traceTile === "string", `${theme}: traceTile must be null or a color`);
  assert.ok(typeof skin.solidDim === "number" && skin.solidDim > 0 && skin.solidDim <= 1, `${theme}: solidDim out of range`);
  assert.ok(typeof skin.blockTint === "number" && skin.blockTint > 0 && skin.blockTint <= 1.1, `${theme}: blockTint out of range`);
  assert.equal(typeof skin.glowProps, "boolean", `${theme}: glowProps must be boolean`);
  assert.ok(typeof skin.headLight === "number" && skin.headLight >= 0, `${theme}: headLight must be >= 0`);
  const ph = skin.phase;
  assert.ok(ph && typeof ph === "object", `${theme}: phase missing`);
  assert.ok(PHASE_MODES.includes(ph.mode), `${theme}: unknown phase mode ${ph.mode}`);
  assert.equal(typeof ph.color, "string", `${theme}: phase color missing`);
  assert.ok(ph.wire === null || typeof ph.wire === "string", `${theme}: phase wire must be null or a color`);
  assert.ok(ph.shard === null || typeof ph.shard === "string", `${theme}: phase shard must be null or a color`);
  assert.ok(ph.coreOpacity > 0 && ph.coreOpacity <= 1, `${theme}: coreOpacity out of range`);
  assert.ok(ph.wireOpacity >= 0 && ph.wireOpacity <= 1, `${theme}: wireOpacity out of range`);
  assert.ok(ph.flickerHz >= 0 && ph.flickerHz <= 60, `${theme}: flickerHz out of range`);
  assert.ok(ph.jitter >= 0 && ph.jitter <= 1, `${theme}: jitter out of range`);
  assert.ok(Number.isInteger(ph.shards) && ph.shards >= 0 && ph.shards <= 3, `${theme}: shards out of pool range (PHASE_SHARDS=3)`);
  assert.ok(ph.bodyDim > 0 && ph.bodyDim <= 1, `${theme}: bodyDim out of range`);
}

test("every theme ships its own sandbox skin (no CYBER-only code path)", () => {
  assert.ok(ALL_THEMES.length >= 17, `expected the 17-theme catalog, got ${ALL_THEMES.length}`);
  for (const t of ALL_THEMES) {
    assert.equal(sandboxSkin(t), SANDBOX_SKINS[t], `${t} must have its own skin entry`);
    assertSkinSchema(t, SANDBOX_SKINS[t]);
  }

  // Unknown themes still fall back to the plain DEFAULT skin.
  const def = sandboxSkin("NOPE");
  assert.equal(def, SANDBOX_SKINS.DEFAULT);
  assert.equal(def.phase.mode, "fade");
  assert.equal(def.phase.shards, 0);
  assert.equal(def.phase.flickerHz, 0);
  assert.equal(def.phase.wireOpacity, 0);
  assert.ok(def.phase.coreOpacity > 0 && def.phase.coreOpacity < 0.3, "fallback is simple translucency");
});

test("issue #63 custom phase treatments are per-theme data", () => {
  const expect = {
    CYBER: { mode: "glitch", shards: 3 },     // original glitch-hologram stays
    MATRIX: { mode: "dissolve", shards: 3 },  // digital-code dissolve
    VOLCANO: { mode: "ember", shards: 3 },    // molten-ember rise
    GARDEN: { mode: "rustle", shards: 3 },    // leaf-rustle / grass-part
    HALLOWEEN: { mode: "wisp", shards: 2 },   // spectral wisps
    ARCTIC: { mode: "shatter", shards: 3 },   // frost-shatter burst
  };
  for (const [t, want] of Object.entries(expect)) {
    const ph = sandboxSkin(t).phase;
    assert.equal(ph.mode, want.mode, `${t} phase mode`);
    assert.equal(ph.shards, want.shards, `${t} shard count`);
    assert.ok(ph.color && ph.shard, `${t} phase needs tint colors`);
  }
  // Stutter-driven treatments animate off the 60ms quantum (flickerHz > 0);
  // the smooth treatments (ember/rustle/wisp) deliberately don't.
  assert.ok(sandboxSkin("CYBER").phase.flickerHz > 0);
  assert.ok(sandboxSkin("MATRIX").phase.flickerHz > 0);
  assert.ok(sandboxSkin("ARCTIC").phase.flickerHz > 0);
  assert.equal(sandboxSkin("VOLCANO").phase.flickerHz, 0);
  assert.equal(sandboxSkin("GARDEN").phase.flickerHz, 0);
  assert.equal(sandboxSkin("HALLOWEEN").phase.flickerHz, 0);
});

test("groundY hook is inert without a strata profile (flat themes read 0)", () => {
  for (const seed of [1, 1337, -42]) {
    for (let x = -40; x <= 40; x += 3) {
      for (let y = -40; y <= 40; y += 3) {
        assert.equal(groundYAt(seed, x, y, null), 0);
        assert.equal(groundYAt(seed, x, y, undefined), 0);
      }
    }
  }
  // The DEFAULT fallback skin ships no profile => unknown themes stay flat.
  assert.equal(SANDBOX_SKINS.DEFAULT.groundY, undefined);
});

test("groundYAt: deterministic, safe-zone flat, banded under a profile", () => {
  // Synthetic GARDEN-style profile (the issue's example bands).
  const strata = { water: -0.15, base: 0, terrace: 0.25, waterPct: 10, terracePct: 16 };
  // Determinism: same (seed,x,y) => same height, every call.
  for (let x = -30; x <= 30; x += 5) {
    for (let y = -30; y <= 30; y += 5) {
      assert.equal(groundYAt(42, x, y, strata), groundYAt(42, x, y, strata));
    }
  }
  // Spawn safe zone is always flat base (a reset never spawns on a step edge).
  for (const seed of [1, 42, 99999]) {
    for (let x = -SAFE_RADIUS; x <= SAFE_RADIUS; x++) {
      for (let y = -SAFE_RADIUS; y <= SAFE_RADIUS; y++) {
        assert.equal(groundYAt(seed, x, y, strata), 0, `safe-zone cell ${x},${y} must read base`);
      }
    }
  }
  // Banded + covered: outside the safe zone every cell reads one of the three
  // documented heights, and all three bands actually occur.
  const seen = new Set();
  let counted = 0;
  for (let x = -120; x < 120; x++) {
    for (let y = -120; y < 120; y += 2) {
      if (Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS) continue;
      const gy = groundYAt(7, x, y, strata);
      assert.ok(gy === -0.15 || gy === 0 || gy === 0.25, `unexpected height ${gy} at ${x},${y}`);
      seen.add(gy);
      counted++;
    }
  }
  assert.equal(seen.size, 3, `expected all three bands, saw ${[...seen].join(",")}`);
  // Seed sensitivity: a different seed reshuffles the bands.
  let diff = 0;
  for (let x = -60; x < 60; x += 4) {
    for (let y = -60; y < 60; y += 4) {
      if (groundYAt(7, x, y, strata) !== groundYAt(8, x, y, strata)) diff++;
    }
  }
  assert.ok(diff > 0, "groundYAt must be seed-sensitive");
  assert.ok(counted > 0);
});

// ---- District layer (worm#61) -----------------------------------------------
// The Obstacles preset opts the world into chunk-streamed district density.
// Callers passing no usable preset keep the byte-identical legacy world —
// the sensor contract, the headless terrain ports and every vector above.

test("district layer is opt-in: no usable preset => byte-identical legacy world", () => {
  for (const bad of [undefined, null, "", "BOGUS", 42]) {
    assert.equal(districtActive(bad), false, `districtActive(${JSON.stringify(bad)})`);
    assert.equal(avenueStep(bad), 0);
    for (const seed of [5, 1337]) {
      for (let x = -40; x < 40; x += 7) {
        for (let y = -40; y < 40; y += 5) {
          assert.deepEqual(cellAt(seed, x, y, undefined, bad), cellAt(seed, x, y));
          assert.equal(cellSolid(seed, x, y, undefined, bad), cellSolid(seed, x, y));
          assert.deepEqual(propAt(seed, x, y, undefined, bad), propAt(seed, x, y));
          assert.equal(cellBlocked(seed, x, y, undefined, bad), cellBlocked(seed, x, y));
          assert.equal(districtOf(seed, x, y, bad), DIST.NONE);
          assert.equal(structureAt(seed, x, y, undefined, bad), ST.NONE);
          assert.equal(monorailDeckAt(x, y, bad), MONORAIL.NONE);
        }
      }
    }
  }
  // phasingSegments: same indices with and without a junk preset
  const worm = [{ x: 3, y: -4 }, { x: 0, y: 0 }, { x: 12, y: 12 }];
  assert.deepEqual(phasingSegments(1337, worm, [], undefined, "BOGUS"), phasingSegments(1337, worm, []));
});

test("spawn safe zone stays pristine under both district presets", () => {
  for (const obs of ["MAZE", "CLEAR"]) {
    for (const seed of [1, 1337, 99999, -42]) {
      for (let x = -SAFE_RADIUS; x <= SAFE_RADIUS; x++) {
        for (let y = -SAFE_RADIUS; y <= SAFE_RADIUS; y++) {
          // "Never traps" = no solid cells and no volumetric structures. Base
          // props MAY occur here (legacy behavior) — they are phase-through
          // floor furniture, not collision.
          assert.equal(cellSolid(seed, x, y, undefined, obs), false, `seed ${seed} ${obs} cell ${x},${y} solid`);
          assert.equal(structureAt(seed, x, y, undefined, obs), ST.NONE, `seed ${seed} ${obs} structure in safe zone`);
        }
      }
    }
  }
});

test("avenue/plaza cells are carved open and carry no props (both presets)", () => {
  for (const obs of ["MAZE", "CLEAR"]) {
    for (const seed of [7, 2024]) {
      let avenues = 0, plazas = 0;
      for (let x = -120; x < 120; x++) {
        for (let y = -120; y < 120; y++) {
          const d = districtOf(seed, x, y, obs);
          if (d === DIST.NONE) continue;
          if (d === DIST.AVENUE) avenues++; else plazas++;
          assert.equal(cellSolid(seed, x, y, undefined, obs), false, `${obs} avenue/plaza ${x},${y} solid`);
          assert.equal(propAt(seed, x, y, undefined, obs).kind, 0, `${obs} district cell ${x},${y} carries a prop`);
        }
      }
      assert.ok(avenues > 0 && plazas > 0, `${obs} coverage: avenue=${avenues} plaza=${plazas}`);
    }
  }
});

test("MAZE is denser than CLEAR: more solids, sparser avenue grid", () => {
  assert.ok(avenueStep("MAZE") > avenueStep("CLEAR"), "MAZE avenues must be wider-spaced");
  const density = (obs) => {
    let solid = 0, open = 0;
    for (let x = -200; x < 200; x++) {
      for (let y = -200; y < 200; y += 4) {
        if (districtOf(7, x, y, obs) !== DIST.NONE) continue;   // streets are carved by design
        open++;
        if (cellSolid(7, x, y, undefined, obs)) solid++;
      }
    }
    return solid / open;
  };
  const maze = density("MAZE"), clear = density("CLEAR");
  assert.ok(maze > clear, `MAZE density ${maze.toFixed(4)} must exceed CLEAR ${clear.toFixed(4)}`);
});

test("district queries are deterministic and seed-sensitive", () => {
  for (const obs of ["MAZE", "CLEAR"]) {
    for (const [x, y] of [[0, 0], [13, -27], [64, 64], [-8, 40], [100, -100]]) {
      assert.equal(districtOf(42, x, y, obs), districtOf(42, x, y, obs));
      assert.equal(structureAt(42, x, y, undefined, obs), structureAt(42, x, y, undefined, obs));
      assert.equal(monorailDeckAt(x, y, obs), monorailDeckAt(x, y, obs));
      assert.deepEqual(towerAt(42, x, y), towerAt(42, x, y));
    }
    // a different seed reshapes the district somewhere in the sample area
    let differs = false;
    for (let x = -60; x < 60 && !differs; x++) {
      for (let y = -60; y < 60 && !differs; y++) {
        if (districtOf(1, x, y, obs) !== districtOf(2, x, y, obs)) differs = true;
      }
    }
    assert.ok(differs, `${obs}: seed 1 and 2 produced the same district`);
  }
});

test("towerAt profiles: bounded tiers, heights and the tall cutaway flag", () => {
  for (const seed of [5, 1337, -42]) {
    let tall = 0, low = 0;
    for (let x = -100; x < 100; x += 3) {
      for (let y = -100; y < 100; y += 3) {
        const t = towerAt(seed, x, y);
        assert.ok(t.tier >= 0 && t.tier <= 9);
        assert.ok(t.h >= 0.95 && t.h <= 7.25, `height ${t.h} out of range`);
        assert.ok(t.w > 0.3 && t.w < 0.9, `width ${t.w} out of range`);
        assert.equal(t.tall, t.h >= 2.5, "tall flag must match the cutaway threshold");
        if (t.tall) tall++; else low++;
      }
    }
    assert.ok(tall > 0 && low > 0, `seed ${seed}: multi-height coverage tall=${tall} low=${low}`);
  }
});

test("monorail pylons only stand under deck lines, and deck lines are avenues", () => {
  for (const obs of ["MAZE", "CLEAR"]) {
    let pylons = 0, deckCells = 0;
    for (let x = -120; x < 120; x++) {
      for (let y = -120; y < 120; y++) {
        const deck = monorailDeckAt(x, y, obs);
        if (deck !== MONORAIL.NONE) {
          deckCells++;
          assert.equal(districtOf(7, x, y, obs), DIST.AVENUE, `deck cell ${x},${y} off the avenue grid`);
        }
        if (structureAt(7, x, y, undefined, obs) === ST.MONORAIL_PYLON) {
          pylons++;
          assert.notEqual(deck, MONORAIL.NONE, `pylon at ${x},${y} without a deck line`);
        }
      }
    }
    assert.ok(deckCells > 0, `${obs}: no monorail deck cells`);
    assert.ok(pylons > 0, `${obs}: no monorail pylons`);
  }
});

test("volumetric structures join the phase zone; flush street furniture stays outside", () => {
  for (const obs of ["MAZE", "CLEAR"]) {
    let billboards = 0, pylons = 0, vents = 0;
    for (let x = -120; x < 120; x++) {
      for (let y = -120; y < 120; y++) {
        const s = structureAt(7, x, y, undefined, obs);
        const blocked = cellBlocked(7, x, y, undefined, obs);
        if (s === ST.BILLBOARD) { billboards++; assert.ok(blocked, `billboard ${x},${y} must phase`); }
        else if (s === ST.MONORAIL_PYLON) { pylons++; assert.ok(blocked, `pylon ${x},${y} must phase`); }
        else if (s === ST.STEAM_VENT) { vents++; assert.ok(!blocked, `vent ${x},${y} is flush floor furniture`); }
        // solid cells always phase regardless of preset
        if (cellSolid(7, x, y, undefined, obs)) assert.ok(blocked, `solid ${x},${y} must phase`);
      }
    }
    assert.ok(billboards > 0 && pylons > 0 && vents > 0, `${obs} coverage: billboard=${billboards} pylon=${pylons} vent=${vents}`);
  }
});

test("chunk billboards: one slot per chunk, on ordinary open ground only", () => {
  for (const obs of ["MAZE", "CLEAR"]) {
    const perChunk = new Map();
    for (let x = -160; x < 160; x++) {
      for (let y = -160; y < 160; y++) {
        if (structureAt(11, x, y, undefined, obs) !== ST.BILLBOARD) continue;
        assert.equal(cellSolid(11, x, y, undefined, obs), false, "billboard on a solid cell");
        assert.equal(districtOf(11, x, y, obs), DIST.NONE, "billboard on a street cell");
        assert.equal(propAt(11, x, y, undefined, obs).kind, 0, "billboard stacked on a prop cell");
        const ck = Math.floor(x / CHUNK) + ":" + Math.floor(y / CHUNK);
        perChunk.set(ck, (perChunk.get(ck) || 0) + 1);
      }
    }
    assert.ok(perChunk.size > 4, `${obs}: too few billboard chunks (${perChunk.size})`);
    for (const [ck, n] of perChunk) assert.equal(n, 1, `chunk ${ck} holds ${n} billboards`);
  }
});

test("chunk stream decodes the district world (payload matches district-aware reads)", () => {
  for (const obs of ["MAZE", "CLEAR"]) {
    const s = createChunkStream(11, 2, null, obs);
    s.ensure(3, -5);
    let seen = 0;
    for (const ch of s.chunksInRect(-40, -40, 80, 80)) {
      seen++;
      for (let ly = 0; ly < CHUNK; ly++) {
        for (let lx = 0; lx < CHUNK; lx++) {
          const x = ch.cx * CHUNK + lx, y = ch.cy * CHUNK + ly, i = ly * CHUNK + lx;
          assert.equal(!!ch.solid[i], cellSolid(11, x, y, undefined, obs), `solid mismatch ${obs} at ${x},${y}`);
          assert.equal(ch.props[i], propAt(11, x, y, undefined, obs).kind, `prop mismatch ${obs} at ${x},${y}`);
        }
      }
    }
    assert.ok(seen > 0);
  }
  // presets actually reshape the streamed world (not a cosmetic no-op)
  const a = createChunkStream(11, 1, null, "MAZE"); a.ensure(0, 0);
  const b = createChunkStream(11, 1, null, "CLEAR"); b.ensure(0, 0);
  let differs = false;
  for (const ca of a.chunksInRect(-16, -16, 32, 32)) {
    for (const cb of b.chunksInRect(-16, -16, 32, 32)) {
      if (ca.cx === cb.cx && ca.cy === cb.cy) {
        for (let i = 0; i < ca.solid.length; i++) if (ca.solid[i] !== cb.solid[i]) differs = true;
      }
    }
  }
  assert.ok(differs, "MAZE and CLEAR streams produced identical terrain");
});