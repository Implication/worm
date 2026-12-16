// Per-world architecture spec contracts (worm#83).
// Pure-module tests: no DOM, no three.js, no game state.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ARCH_REGISTRY, DEFAULT_SPEC, resolveArchitecture, defaultArchitecture,
  slotPlan, structureAt, propMixKind, cyberNeighborhood,
} from "../src/architecture.js";
import { createChronicle, makeEvent } from "../src/chronicle.js";
import { CHUNK, SAFE_RADIUS, hashCell, cellAt, cellSolid, cellBlocked, propAt, phasingSegments, createChunkStream, archStructureAt, districtOf, DIST } from "../src/sandbox.js";

const CYBER = resolveArchitecture("CYBER", null);
const ARCADE = resolveArchitecture("ARCADE", null);
const SEEDS = [1337, 42, -42, 11, 7, 99999];

// ---------------------------------------------------------------------------
// 1. DEFAULT spec = the legacy world, bit-identically (regression guard).
//    Fixture pinned from main @ b4f47f2 BEFORE the refactor.
// ---------------------------------------------------------------------------

const fx = JSON.parse(readFileSync(new URL("./fixtures/legacy-world.json", import.meta.url), "utf8"));

test("DEFAULT spec carries the legacy world constants", () => {
  const d = resolveArchitecture(null, null);
  assert.equal(d.id, "DEFAULT");
  assert.equal(d.basePct, 6);
  assert.equal(d.props.pct, 10);
  assert.equal(d.props.salt, 0x5f3a7c11);
  assert.deepEqual(d.props.mix, [[1, 4], [2, 7], [3, 10]]);
  assert.equal(d.props.heightScale, 1);
  assert.equal(d.structures.length, 0);
  assert.equal(d.landmarks.length, 0);
  assert.equal(DEFAULT_SPEC.id, "DEFAULT");
});

test("legacy parity: DEFAULT spec reproduces the pre-#83 world bit-identically", () => {
  const dflt = defaultArchitecture();
  for (const [seed, x, y, solid, variant] of fx.cell) {
    const a = cellAt(seed, x, y);                    // no-arch path
    const b = cellAt(seed, x, y, null, null, dflt);   // explicit DEFAULT spec
    assert.equal(a.solid ? 1 : 0, solid, `cell ${seed},${x},${y} solid`);
    assert.equal(a.variant, variant, `cell ${seed},${x},${y} variant`);
    assert.equal(b.solid, a.solid);
    assert.equal(b.variant, a.variant);
    assert.equal(b.struct, null);
  }
  for (const [seed, x, y, kind, tint, h] of fx.prop) {
    const p = propAt(seed, x, y);
    assert.equal(p.kind, kind, `prop ${seed},${x},${y} kind`);
    assert.equal(p.tint, tint, `prop ${seed},${x},${y} tint`);
    assert.equal(Math.round(p.h * 255), h, `prop ${seed},${x},${y} height`);
  }
});

// ---------------------------------------------------------------------------
// 2. Spec resolution + normalization (a bad override can never crash the world).
// ---------------------------------------------------------------------------

test("resolveArchitecture: theme default, id swap, partial merge, unknown theme", () => {
  assert.equal(resolveArchitecture("CYBER", null).id, "CYBER");
  assert.equal(resolveArchitecture("CYBER", null).slot, 4);
  assert.equal(resolveArchitecture("CYBER", "ARCADE").id, "ARCADE");       // id swap
  assert.equal(resolveArchitecture("NOPE-THEME", null).id, "DEFAULT");      // unknown theme
  const merged = resolveArchitecture("CYBER", { structurePct: 50, props: { pct: 20 } });
  assert.equal(merged.id, "CYBER");                    // id survives a partial merge
  assert.equal(merged.structurePct, 50);
  assert.equal(merged.props.pct, 20);
  assert.equal(merged.props.salt, CYBER.props.salt);   // untouched prop fields survive
  assert.equal(merged.slot, CYBER.slot);
});

test("resolveArchitecture normalizes hostile overrides", () => {
  const a = resolveArchitecture("CYBER", {
    slot: 0, structurePct: -5, landmarkPct: 500, basePct: NaN,
    structures: [{ id: "x", footprints: [[99, -3]], hMin: -1, hMax: 0, tiers: [0, 0], weight: -2 }],
    props: { pct: 300, mix: "nope", heightScale: -1 },
  });
  assert.equal(a.slot, 1);
  assert.equal(a.structurePct, 0);
  assert.equal(a.landmarkPct, 100);
  assert.equal(a.basePct, 0);
  assert.deepEqual(a.structures[0].footprints, [[1, 1]]);   // clamped to slot
  assert.ok(a.structures[0].hMin >= 0.5);
  assert.ok(a.structures[0].hMax >= a.structures[0].hMin);
  assert.ok(a.structures[0].tiers[0] >= 1);
  assert.equal(a.props.pct, 100);
  assert.ok(Array.isArray(a.props.mix));
  assert.ok(a.props.heightScale >= 0);
});

test("propMixKind resolves cumulative percent bands", () => {
  const mix = [[1, 4], [2, 7], [3, 10]];
  assert.equal(propMixKind(0, mix), 1);
  assert.equal(propMixKind(3, mix), 1);
  assert.equal(propMixKind(4, mix), 2);
  assert.equal(propMixKind(6, mix), 2);
  assert.equal(propMixKind(7, mix), 3);
  assert.equal(propMixKind(9, mix), 3);
  assert.equal(propMixKind(10, mix), 0);
  assert.equal(propMixKind(99, mix), 0);
});

// ---------------------------------------------------------------------------
// 3. Determinism: same seed + same spec ⇒ same world.
// ---------------------------------------------------------------------------

test("slotPlan/structureAt are deterministic and seed-sensitive", () => {
  for (const seed of SEEDS) {
    const mine = [], theirs = [];
    for (let s = -6; s < 6; s++) {
      const p1 = slotPlan(seed, s, 3, CYBER);
      mine.push(JSON.stringify(p1));
      theirs.push(JSON.stringify(slotPlan(seed + 1, s, 3, CYBER)));
      assert.deepEqual(slotPlan(seed, s, 3, CYBER), p1, `slot ${s},3 seed ${seed} not stable`);
    }
    assert.notDeepEqual(mine, theirs, `seed ${seed} vs ${seed + 1} must reshape the world`);
  }
});

test("structureAt is pure across repeated window rebuilds", () => {
  const a = [], b = [];
  for (let x = -60; x < 60; x += 3) {
    for (let y = -60; y < 60; y += 3) {
      a.push(JSON.stringify(structureAt(1337, x, y, CYBER)));
      b.push(JSON.stringify(structureAt(1337, x, y, CYBER)));
    }
  }
  assert.deepEqual(a, b);
});

// ---------------------------------------------------------------------------
// 4. Structure geometry contracts: uniform profiles, disjoint footprints,
//    solidity, safe zone.
// ---------------------------------------------------------------------------

test("every cell of a structure returns the same profile and covers its footprint", () => {
  const seen = new Map();   // key → plan
  for (let x = -48; x < 48; x++) {
    for (let y = -48; y < 48; y++) {
      const st = structureAt(1337, x, y, CYBER);
      if (!st) continue;
      const prev = seen.get(st.key);
      if (prev) {
        assert.equal(prev.height, st.height);
        assert.equal(prev.ax, st.ax);
        assert.equal(prev.ay, st.ay);
      } else {
        seen.set(st.key, st);
      }
      // The cell must lie inside the profile's own footprint rectangle.
      assert.ok(x >= st.ax && x < st.ax + st.fw, `cell ${x},${y} outside footprint x`);
      assert.ok(y >= st.ay && y < st.ay + st.fh, `cell ${x},${y} outside footprint y`);
    }
  }
  assert.ok(seen.size > 50, `expected a dense district, got ${seen.size} structures`);
  // Footprints are disjoint: no cell belongs to two structures.
  const cellOwner = new Map();
  for (const st of seen.values()) {
    for (let x = st.ax; x < st.ax + st.fw; x++) {
      for (let y = st.ay; y < st.ay + st.fh; y++) {
        const k = x + ":" + y;
        assert.ok(!cellOwner.has(k), `cell ${k} owned by two structures`);
        cellOwner.set(k, st.key);
      }
    }
  }
  assert.equal(cellOwner.size, [...seen.values()].reduce((n, st) => n + st.fw * st.fh, 0));
});

test("structure cells are solid terrain; base cells keep base rules", () => {
  for (const seed of SEEDS) {
    for (let x = -40; x < 40; x += 2) {
      for (let y = -40; y < 40; y += 2) {
        if (Math.max(Math.abs(x), Math.abs(y)) <= SAFE_RADIUS) continue; // clearing has its own contract
        const st = structureAt(seed, x, y, CYBER);
        const c = cellAt(seed, x, y, null, null, CYBER);
        if (st) {
          assert.equal(c.solid, true, `structure cell ${seed},${x},${y} must be solid`);
          assert.equal(c.struct.key, st.key);
        } else {
          // Non-structure: solidity is the base-terrain read at the spec's basePct.
          assert.equal(c.solid, (hashCell(seed, x, y) % 100) < CYBER.basePct, `base cell ${seed},${x},${y}`);
        }
      }
    }
  }
});

test("spawn safe zone stays open even under CYBER architecture", () => {
  for (const seed of SEEDS) {
    for (let x = -SAFE_RADIUS; x <= SAFE_RADIUS; x++) {
      for (let y = -SAFE_RADIUS; y <= SAFE_RADIUS; y++) {
        assert.equal(cellSolid(seed, x, y, null, null, CYBER), false, `safe zone ${seed},${x},${y}`);
        // Placement rule: no structure footprint may even anchor in the clearing.
        assert.equal(structureAt(seed, x, y, CYBER), null, `structure in safe zone ${seed},${x},${y}`);
      }
    }
  }
});

test("structure occupancy stays in a sane band (spec densities are honored)", () => {
  // CYBER: 36% of slots carry a structure, avg footprint ≈ 5.6/16 cells ⇒ ~13%.
  let occ = 0, total = 0;
  for (const seed of SEEDS) {
    for (let x = -200; x < 200; x += 2) {
      for (let y = -200; y < 200; y += 2) {
        total++;
        if (structureAt(seed, x, y, CYBER)) occ++;
      }
    }
  }
  const pct = occ / total;
  assert.ok(pct > 0.05 && pct < 0.3, `structure occupancy ${pct.toFixed(4)} out of range`);
});

test("landmarks exist and are rare (landmarkPct honored)", () => {
  let landmarks = 0, structures = 0;
  for (const seed of SEEDS) {
    for (let sx = -12; sx < 12; sx++) {
      for (let sy = -12; sy < 12; sy++) {
        const p = slotPlan(seed, sx, sy, CYBER);
        if (!p) continue;
        if (p.isLandmark) landmarks++; else structures++;
      }
    }
  }
  assert.ok(landmarks >= 1, "CYBER world must contain at least one landmark");
  assert.ok(landmarks < structures, `landmarks (${landmarks}) must be rarer than structures (${structures})`);
});

// ---------------------------------------------------------------------------
// 5. Customization proof: same seed + two specs ⇒ different worlds.
// ---------------------------------------------------------------------------

test("A/B proof: same seed, CYBER vs ARCADE specs generate different worlds", () => {
  let diff = 0, total = 0;
  for (let x = -120; x < 120; x += 2) {
    for (let y = -120; y < 120; y += 2) {
      total++;
      if (cellSolid(1337, x, y, null, null, CYBER) !== cellSolid(1337, x, y, null, null, ARCADE)) diff++;
    }
  }
  const pct = diff / total;
  assert.ok(pct > 0.03, `CYBER/ARCADE worlds differ on only ${(pct * 100).toFixed(2)}% of cells`);
});

test("A/B proof: CYBER is the tall tiered skyline, ARCADE the short chunky one", () => {
  let maxCyber = 0, maxArcade = 0, spire = 0, totem = 0;
  for (const seed of SEEDS) {
    for (let sx = -10; sx < 10; sx++) {
      for (let sy = -10; sy < 10; sy++) {
        const pc = slotPlan(seed, sx, sy, CYBER);
        if (pc) {
          maxCyber = Math.max(maxCyber, pc.height);
          if (pc.id === "data-spire") spire++;
          assert.ok(pc.tiers >= 1);
        }
        const pa = slotPlan(seed, sx, sy, ARCADE);
        if (pa) {
          maxArcade = Math.max(maxArcade, pa.height);
          if (pa.id === "totem") totem++;
        }
      }
    }
  }
  assert.ok(maxCyber > maxArcade, `CYBER max height ${maxCyber} must exceed ARCADE ${maxArcade}`);
  assert.ok(maxCyber >= 6, `CYBER must raise a data-spire landmark (max ${maxCyber.toFixed(2)})`);
  assert.ok(spire >= 1 && totem >= 1, "both specs must place their landmark at least once");
});

test("A/B proof: prop sets differ per spec", () => {
  let cyberProps = 0, arcadeProps = 0, total = 0;
  for (const seed of SEEDS) {
    for (let x = -100; x < 100; x += 2) {
      for (let y = -100; y < 100; y += 2) {
        total++;
        if (propAt(seed, x, y, null, null, CYBER).kind !== 0) cyberProps++;
        if (propAt(seed, x, y, null, null, ARCADE).kind !== 0) arcadeProps++;
      }
    }
  }
  assert.notEqual(cyberProps, arcadeProps, "prop densities must differ between specs");
  assert.ok(cyberProps / total > 0.05 && arcadeProps / total > 0.02, "prop bands sane");
});

test("props never spawn on structure cells", () => {
  for (const seed of SEEDS) {
    for (let x = -40; x < 40; x += 2) {
      for (let y = -40; y < 40; y += 2) {
        if (structureAt(seed, x, y, CYBER)) {
          assert.equal(propAt(seed, x, y, null, null, CYBER).kind, 0, `prop on structure ${seed},${x},${y}`);
        }
      }
    }
  }
});

// ---------------------------------------------------------------------------
// 6. Generator consumption: chunk stream + phase-through contract.
// ---------------------------------------------------------------------------

test("chunk stream carries architecture: payload solidity == pure reads, stats report the spec", () => {
  const s = createChunkStream(1337, 3, null, null, CYBER);
  s.ensure(0, 0);
  assert.equal(s.stats().arch, "CYBER");
  let structCells = 0;
  for (const ch of s.chunksInRect(-24, -24, 48, 48)) {
    for (let ly = 0; ly < CHUNK; ly++) {
      for (let lx = 0; lx < CHUNK; lx++) {
        const x = ch.cx * CHUNK + lx, y = ch.cy * CHUNK + ly, i = ly * CHUNK + lx;
        assert.equal(!!ch.solid[i], cellSolid(1337, x, y, null, null, CYBER), `payload mismatch at ${x},${y}`);
        if (structureAt(1337, x, y, CYBER)) {
          assert.equal(ch.solid[i], 1, `structure cell ${x},${y} not solid in payload`);
          structCells++;
        }
      }
    }
  }
  assert.ok(structCells > 20, `streamed footprint should contain structure cells, got ${structCells}`);
});

test("chunk stream with architecture stays deterministic + evicts boundedly", () => {
  const a = createChunkStream(5, 3, null, null, CYBER);
  const b = createChunkStream(5, 3, null, null, CYBER);
  a.ensure(0, 0); b.ensure(0, 0);
  const ka = [...a.chunksInRect(-8, -8, 16, 16)].map(c => Array.from(c.solid).join(""));
  const kb = [...b.chunksInRect(-8, -8, 16, 16)].map(c => Array.from(c.solid).join(""));
  assert.deepEqual(ka, kb);
  // Same seed, DIFFERENT spec ⇒ different payloads (the world content changed).
  const c = createChunkStream(5, 3, null, null, ARCADE);
  c.ensure(0, 0);
  const kc = [...c.chunksInRect(-8, -8, 16, 16)].map(ch => Array.from(ch.solid).join(""));
  assert.notDeepEqual(ka, kc, "spec swap must change chunk payloads");
  // Eviction bound (legacy contract, now with architecture).
  for (let i = 0; i < 40; i++) a.ensure(i * 8, 0);
  assert.ok(a.stats().loaded <= 81, `stream loaded ${a.stats().loaded} chunks (bound 81)`);
});

test("phase-through contract: structures are phaseable matter, sensors see them", () => {
  // Find a structure cell, put a worm segment on it: the segment must register
  // as phasing (cellBlocked true) — terrain the pilot phases through, never a
  // hard wall (worm#58 doctrine: sensors read danger, movement glides).
  let target = null;
  for (let x = 6; x < 60 && !target; x++) {
    for (let y = -60; y < 60 && !target; y++) {
      if (structureAt(1337, x, y, CYBER)) target = { x, y };
    }
  }
  assert.ok(target, "no structure cell found to test phasing");
  assert.equal(cellBlocked(1337, target.x, target.y, null, null, CYBER), true);
  const worm = [{ x: target.x, y: target.y }, { x: target.x + 1, y: target.y }];
  const segs = phasingSegments(1337, worm, [], null, null, CYBER);
  assert.ok(segs.includes(0), "segment inside a structure must phase");
});

test("registry ships the CYBER proof case + a contrast spec", () => {
  assert.ok(ARCH_REGISTRY.CYBER, "CYBER spec must exist (the proof case)");
  assert.ok(ARCH_REGISTRY.CYBER.structures.length >= 2, "CYBER needs multiple tower blueprints");
  assert.ok(ARCH_REGISTRY.CYBER.landmarks.length >= 1, "CYBER needs a landmark");
  assert.ok(ARCH_REGISTRY.CYBER.landmarks.some(l => l.beacon), "the CYBER landmark carries a beacon");
  assert.ok(ARCH_REGISTRY.ARCADE, "ARCADE contrast spec must exist");
});

// ---------------------------------------------------------------------------
// 7. Downtown retention set (worm#83): authored placements port main's
//    hand-built arena skyline into the streamed world — fixed anchors,
//    seed-independent, immune to the obstacles dial.
// ---------------------------------------------------------------------------

test("CYBER ships the downtown retention set (authored, seed-independent)", () => {
  const placed = structureAt(1337, -13, -19, CYBER);   // main's tallest tower
  assert.ok(placed, "downtown anchor cell must carry its placement");
  assert.equal(placed.placed, true);
  assert.equal(placed.id, "data-spire");
  assert.equal(placed.height, 12);
  assert.equal(placed.isLandmark, true);
  assert.equal(placed.beacon, true);
  assert.equal(placed.facade, "spire");
  for (const seed of SEEDS) {
    const p = structureAt(seed, -13, -19, CYBER);
    assert.equal(p.key, placed.key, `downtown must be seed-independent (seed ${seed})`);
    assert.equal(p.height, 12);
  }
  const arc = structureAt(1337, -13, -19, ARCADE);
  assert.ok(!arc || !arc.placed, "ARCADE has no authored downtown");
  assert.equal(defaultArchitecture().placements.length, 0, "DEFAULT carries no placements");
  assert.ok(CYBER.placements.length >= 8, "the retention set ports main's skyline");
});

test("downtown placements are solid, prop-free terrain", () => {
  for (const p of CYBER.placements) {
    const st = structureAt(1337, p.ax, p.ay, CYBER);
    assert.ok(st && st.placed, `placement ${p.bp}@${p.ax},${p.ay} must resolve`);
    for (let x = st.ax; x < st.ax + st.fw; x++) {
      for (let y = st.ay; y < st.ay + st.fh; y++) {
        const c = cellAt(1337, x, y, null, null, CYBER);
        assert.equal(c.solid, true, `downtown cell ${x},${y} must be solid`);
        assert.equal(c.struct.key, st.key);
        assert.equal(c.struct.placed, true);
        assert.equal(cellSolid(1337, x, y, null, null, CYBER), true);
        assert.equal(propAt(1337, x, y, null, null, CYBER).kind, 0, `prop on downtown ${x},${y}`);
      }
    }
  }
});

test("authored downtown is immune to street rejection; procedural structures yield", () => {
  // The MAZE avenue grid (x or y ≡ 0 mod step) cuts through downtown:
  // procedural spec structures yield on those cells entirely, the authored
  // retention set does not — the spawn neighborhood stays stable.
  let immune = 0, yielded = 0;
  for (const p of CYBER.placements) {
    const st = structureAt(1337, p.ax, p.ay, CYBER);
    for (let x = st.ax; x < st.ax + st.fw; x++) {
      for (let y = st.ay; y < st.ay + st.fh; y++) {
        if (districtOf(1337, x, y, "MAZE") === DIST.NONE) continue;
        immune++;
        const w = archStructureAt(1337, x, y, "MAZE", CYBER);
        assert.ok(w && w.placed, `placement cell ${x},${y} must survive the street grid`);
      }
    }
  }
  assert.ok(immune > 0, "downtown must intersect the MAZE avenue grid somewhere");
  for (let x = -60; x < 60 && yielded < 3; x++) {
    for (let y = -60; y < 60; y++) {
      if (districtOf(1337, x, y, "MAZE") === DIST.NONE) continue;
      const pure = structureAt(1337, x, y, CYBER);
      if (!pure || pure.placed) continue;
      assert.equal(archStructureAt(1337, x, y, "MAZE", CYBER), null, `procedural structure must yield on the street at ${x},${y}`);
      yielded++;
      break;
    }
  }
  assert.ok(yielded > 0, "expected procedural structures to intersect the street grid");
});

test("no placement touches the spawn clearing", () => {
  for (const p of CYBER.placements) {
    const st = structureAt(1337, p.ax, p.ay, CYBER);
    for (let x = st.ax; x < st.ax + st.fw; x++) {
      for (let y = st.ay; y < st.ay + st.fh; y++) {
        assert.ok(Math.max(Math.abs(x), Math.abs(y)) > SAFE_RADIUS, `placement cell ${x},${y} inside the clearing`);
      }
    }
  }
});

test("resolveArchitecture normalizes hostile placements", () => {
  const a = resolveArchitecture("CYBER", {
    placements: [
      { ax: NaN, ay: 0, bp: "tier-tower" },              // non-finite anchor: dropped
      { ax: 5, ay: 5 },                                   // no blueprint ref: dropped
      { ax: 6.7, ay: -2.3, bp: "tier-tower", h: -4 },     // floored + clamped
    ],
  });
  assert.equal(a.placements.length, 1);
  assert.deepEqual(a.placements[0], { ax: 6, ay: -3, bp: "tier-tower", h: 0.5 });
  // A partial override keeps the theme's downtown (key-level merge).
  const partial = resolveArchitecture("CYBER", { structurePct: 50 });
  assert.equal(partial.placements.length, CYBER.placements.length);
});

test("cityLife is strictly isolated to CYBER (zero bleed into other themes)", () => {
  assert.equal(CYBER.cityLife?.style, "cyber-tokyo");
  assert.equal(CYBER.cityLife?.torii, true);
  assert.equal(CYBER.cityLife?.subways, true);
  assert.equal(CYBER.cityLife?.rooftopPeds, true);
  for (const theme of ["DEFAULT", "ARCADE", "MATRIX", "GARDEN", "ARCTIC", "VOLCANO", "DESERT", "HALLOWEEN", "CHRISTMAS"]) {
    const spec = resolveArchitecture(theme, null);
    assert.equal(spec.cityLife, null, `${theme} must not inherit CYBER cityLife`);
  }
});

test("cyberNeighborhood keeps mainly cyan/magenta with purple & yellow accent pockets", () => {
  assert.equal(cyberNeighborhood(1337, 0, -10), "purple", "pocket near north Tokyo gate is purple");
  assert.equal(cyberNeighborhood(1337, -8, 14), "yellow", "compact south-west pocket is yellow");
  assert.equal(cyberNeighborhood(1337, 16, 0), "cyber", "most of downtown stays main cyan/magenta");
  let cyber = 0, purple = 0, yellow = 0;
  for (let x = -240; x <= 240; x += 18) {
    for (let y = -240; y <= 240; y += 18) {
      const z1 = cyberNeighborhood(1337, x, y);
      const z2 = cyberNeighborhood(1337, x, y);
      assert.equal(z1, z2, "neighborhood must be deterministic");
      if (z1 === "cyber") cyber++; else if (z1 === "purple") purple++; else yellow++;
    }
  }
  assert.ok(cyber > purple + yellow, `expected cyber (${cyber}) to dominate over purple (${purple}) + yellow (${yellow})`);
  assert.ok(purple > 5 && yellow > 5, `expected both purple (${purple}) and yellow (${yellow}) accent pockets`);
});

test("chronicle appends never dirty chunks — terrain no longer depends on play history (#306)", () => {
  const chron = createChronicle({ storage: null, seedEvents: [] });
  const stream = createChunkStream(1337, 2, chron, "CLEAR", CYBER);
  stream.ensure(0, 0);
  const loadedBefore = stream.stats().loaded;
  const genBefore = stream.stats().generated;
  const origin = stream.chunksInRect(-4, -4, 8, 8).find((c) => c.cx === 0 && c.cy === 0);
  const solidOrigin = Array.from(origin.solid);

  // worm#106 retired the destructive overlays; #306 retired the last stamper
  // (HIGH_SCORE boulevards). Nothing an event carries can change a chunk any
  // more, so no append may dirty anything — on-screen or off.
  chron.append(makeEvent("HIGH_SCORE", 200, 200, { trail: [{ x: 200, y: 200 }, { x: 201, y: 200 }] }));
  assert.equal(stream.touchedInRect(-16, -16, 32, 32), false, "off-screen append dirties nothing");
  assert.equal(stream.stats().redecoded, 0, "off-screen append must not evict loaded chunks");

  chron.append(makeEvent("HIGH_SCORE", 10, 10, { trail: [{ x: 10, y: 10 }, { x: 11, y: 10 }] }));
  assert.equal(stream.touchedInRect(-16, -16, 32, 32), false,
    "on-screen append dirties nothing — no terrain stamper remains");
  assert.equal(stream.stats().redecoded, 0, "on-screen append must not re-decode");

  stream.ensure(0, 0);
  const after = stream.chunksInRect(-4, -4, 8, 8).find((c) => c.cx === 0 && c.cy === 0);
  assert.deepEqual(Array.from(after.solid), solidOrigin, "chunk bytes unchanged by play history");
  assert.ok(after.overlay.every((v) => v === 0), "overlay layer stays empty");
  assert.equal(stream.stats().generated, genBefore, "no chunk regenerates from an append");
  assert.equal(stream.stats().loaded, loadedBefore, "loaded set is stable");
});