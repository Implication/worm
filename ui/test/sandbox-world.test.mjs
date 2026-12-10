// Sandbox world determinism + chunk-streaming contracts.
// Pure-module tests: no DOM, no three.js, no game state.
import test from "node:test";
import assert from "node:assert/strict";
import { SANDBOX_THEMES, SANDBOX_SKINS, sandboxSkin } from "../src/data.js";
import { CHUNK, SAFE_RADIUS, hashCell, cellAt, cellSolid, cellBlocked, propAt, phasingSegments, createChunkStream } from "../src/sandbox.js";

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

test("solid density lands in the M2 city-grid band", () => {
  let solid = 0, total = 0;
  for (let x = -200; x < 200; x++) {
    for (let y = -200; y < 200; y += 4) {
      total++;
      if (cellSolid(7, x, y)) solid++;
    }
  }
  const pct = solid / total;
  // City footprints: ~26% expected (plaza 22% open / mid-rise 30% @62% fill /
  // tower 48% full 5×5 cores over the non-street interior).
  assert.ok(pct > 0.15 && pct < 0.4, `solid density ${pct.toFixed(4)} out of range`);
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

test("phase-through skins are per-theme data (CYBER glitch, fallback fade)", () => {
  assert.deepEqual(SANDBOX_THEMES, ["CYBER"], "sandbox stays CYBER-gated this phase");
  const cyber = sandboxSkin("CYBER").phase;
  assert.equal(cyber.mode, "glitch");
  assert.ok(cyber.shards > 0 && cyber.flickerHz > 0 && cyber.jitter > 0, "CYBER phase must glitch");
  assert.ok(cyber.coreOpacity > 0.3 && cyber.wireOpacity > 0.5, "CYBER phase must read clearly");
  assert.ok(cyber.color && cyber.wire && cyber.shard, "CYBER phase needs tint colors");
  for (const t of ["MATRIX", "GARDEN", "VOLCANO", "NOPE"]) {
    const ph = sandboxSkin(t).phase; // no entry -> DEFAULT fallback
    assert.equal(ph.mode, "fade");
    assert.equal(ph.shards, 0);
    assert.equal(ph.flickerHz, 0);
    assert.equal(ph.wireOpacity, 0);
    assert.ok(ph.coreOpacity > 0 && ph.coreOpacity < 0.3, "fallback is simple translucency");
  }
  assert.equal(sandboxSkin("CYBER"), SANDBOX_SKINS.CYBER);
});

test("M2 city grid: street lines are always open and prop-free", () => {
  for (const seed of [1, 1337, -42, 99999]) {
    for (let v = -80; v <= 80; v += 8) {
      assert.equal(cellSolid(seed, v, 25), false, `seed ${seed} street column x=${v} solid`);
      assert.equal(propAt(seed, v, 25).kind, 0, `seed ${seed} street column x=${v} prop`);
      assert.equal(cellSolid(seed, 25, v), false, `seed ${seed} street row y=${v} solid`);
      assert.equal(propAt(seed, 25, v).kind, 0, `seed ${seed} street row y=${v} prop`);
    }
  }
});

test("M2 city grid: block interiors carry deliberate footprints", () => {
  let solid = 0, total = 0, maxVariant = 0;
  for (let x = -96; x < 96; x++) {
    for (let y = -96; y < 96; y++) {
      if (Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS) continue;
      total++;
      const c = cellAt(7, x, y);
      if (c.solid) solid++;
      if (c.variant > maxVariant) maxVariant = c.variant;
    }
  }
  assert.ok(solid / total > 0.15, "building footprints exist");
  assert.ok(solid / total < 0.45, "interiors stay navigable");
  assert.ok(maxVariant >= 4, "tower variant band (4..7) produced");
});