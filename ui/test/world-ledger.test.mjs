// World Mutation Ledger (worm#106): slot-based world evolution replacing the
// retired destructive Chronicle voxel overlays. Acceptance criteria under
// test: (1) every typed mutation kind resolves against architecture slots
// (CONSTRUCT/DAMAGE/COLLAPSE/REPAIR/COAT), (2) determinism — world state is a
// pure function of (seed, themeSpec, ledger), persisted fail-soft in
// localStorage with bounded capacity, (3) death no longer corrupts terrain:
// a crash mutates the nearest LIVE slot instead of stamping voxel piles.
import test from "node:test";
import assert from "node:assert/strict";
import {
  MUTATION_KINDS, COAT_SURFACES, COAT_CODE, LEDGER_KEY, LEDGER_CAP,
  DAMAGE_MAX,
  makeMutation, normalizeStoredMutation, resolveSlotState, nearestStructureSlot,
  createWorldLedger,
} from "../src/world-ledger.js";
import {
  resolveArchitecture, slotPlan, constructPlan, placedAt,
} from "../src/architecture.js";
import { cellAt, cellSolid, cellBlocked, createChunkStream } from "../src/sandbox.js";
import { createChronicle, makeEvent } from "../src/chronicle.js";

// CYBER is the densest registry spec (structurePct 65, slot 4) — plenty of
// planned AND empty slots to exercise the fold against.
const CYBER = resolveArchitecture("CYBER", null);
const SEED = 1337;

// In-memory localStorage shim (chronicle.test.mjs pattern), seeded with a raw
// ledger payload when given one.
function memStorage(seedRaw) {
  const m = new Map();
  if (seedRaw !== undefined) m.set(LEDGER_KEY, seedRaw);
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    _map: m,
  };
}

// A slot with a procedural structure (DAMAGE/REPAIR/upgrade targets).
function findPlannedSlot(seed, arch, minTiers = 1) {
  for (let sx = -30; sx <= 30; sx++) {
    for (let sy = -30; sy <= 30; sy++) {
      const plan = slotPlan(seed, sx, sy, arch);
      if (plan && plan.tiers >= minTiers) return { sx, sy, plan };
    }
  }
  return null;
}

// A slot with NO procedural structure (CONSTRUCT targets). Far from spawn and
// the downtown placement core so the build can't be rejected by either rule.
function findEmptySlot(arch) {
  for (let sx = 10; sx <= 40; sx++) {
    for (let sy = 10; sy <= 40; sy++) {
      if (slotPlan(SEED, sx, sy, arch)) continue;
      return { sx, sy };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// makeMutation: normalization + fail-soft contract
// ---------------------------------------------------------------------------

test("makeMutation builds every typed kind and rejects garbage", () => {
  for (const kind of MUTATION_KINDS) {
    const data = kind === "DAMAGE" ? { amount: 2 }
      : kind === "COAT" ? { surface: "snow", depth: 0.7 }
      : kind === "CONSTRUCT" ? { bp: "needle" } : {};
    const m = makeMutation(kind, 3, -4, data, { seed: 7, t: 123 });
    assert.ok(m, `${kind} builds`);
    assert.equal(m.v, 1);
    assert.equal(m.kind, kind);
    assert.equal(m.sx, 3);
    assert.equal(m.sy, -4);
    assert.equal(m.seed, 7);
    assert.equal(m.t, 123);
    assert.equal(m.seq, 0);
    assert.ok(typeof m.id === "string" && m.id.length > 0);
  }
  // Garbage in, null out — never throws (chronicle.js contract).
  assert.equal(makeMutation("NOPE", 0, 0, {}), null);
  assert.equal(makeMutation("DAMAGE", NaN, 0, {}), null);
  assert.equal(makeMutation("DAMAGE", 0, Infinity, {}), null);
  assert.equal(makeMutation("DAMAGE", 40000, 0, {}), null);   // out of world ring
  assert.equal(makeMutation("COAT", 0, 0, { surface: "lava" }), null); // unknown surface
  // Floats floor to int slots.
  const f = makeMutation("REPAIR", 2.7, -3.2, {});
  assert.equal(f.sx, 3);
  assert.equal(f.sy, -3);
});

test("makeMutation clamps kind payloads (DAMAGE amount, COAT depth)", () => {
  const d = makeMutation("DAMAGE", 0, 0, { amount: 99 });
  assert.equal(d.data.amount, DAMAGE_MAX);
  const d0 = makeMutation("DAMAGE", 0, 0, { amount: -5 });
  assert.equal(d0.data.amount, 1); // a damage mutation always damages ≥ 1 tier
  const c = makeMutation("COAT", 0, 0, { surface: "water" });
  assert.equal(c.data.depth, 0.5); // default depth
  const c2 = makeMutation("COAT", 0, 0, { surface: "ash", depth: 5 });
  assert.equal(c2.data.depth, 1); // clamped unit
  const c3 = makeMutation("COAT", 0, 0, { surface: "scorch", depth: -2 });
  assert.equal(c3.data.depth, 0);
});

test("normalizeStoredMutation drops corrupt/foreign log entries", () => {
  assert.equal(normalizeStoredMutation(null), null);
  assert.equal(normalizeStoredMutation(42), null);
  assert.equal(normalizeStoredMutation({ v: 2, kind: "DAMAGE", sx: 0, sy: 0 }), null); // future version
  assert.equal(normalizeStoredMutation({ v: 1, kind: "NOPE", sx: 0, sy: 0 }), null);
  assert.equal(normalizeStoredMutation({ v: 1, kind: "COAT", sx: 0, sy: 0, data: { surface: "lava" } }), null);
  const ok = normalizeStoredMutation({ v: 1, kind: "COAT", sx: 1, sy: 2, t: 9, seed: 3, seq: 4, data: { surface: "petals", depth: 0.25 } });
  assert.ok(ok);
  assert.equal(ok.seq, 4);
  assert.equal(ok.data.surface, "petals");
});

// ---------------------------------------------------------------------------
// resolveSlotState: the pure fold
// ---------------------------------------------------------------------------

test("CONSTRUCT builds an empty slot from the active theme's registry", () => {
  const { sx, sy } = findEmptySlot(CYBER);
  const st = resolveSlotState(SEED, CYBER, sx, sy, [makeMutation("CONSTRUCT", sx, sy, {})]);
  assert.ok(st.structure, "empty slot builds a structure");
  assert.equal(st.constructed, true);
  const ids = [...CYBER.structures, ...CYBER.landmarks].map((b) => b.id);
  assert.ok(ids.includes(st.structure.id), `built ${st.structure.id} is a registry blueprint`);
  // Footprint stays inside the slot; geometry is sane.
  const S = CYBER.slot;
  assert.ok(st.structure.ax >= sx * S && st.structure.ax + st.structure.fw <= (sx + 1) * S);
  assert.ok(st.structure.ay >= sy * S && st.structure.ay + st.structure.fh <= (sy + 1) * S);
  assert.ok(st.structure.height >= 0.5 && st.structure.tiers >= 1);

  // Explicit blueprint id rides through (structure + landmark categories).
  const needle = resolveSlotState(SEED, CYBER, sx, sy, [makeMutation("CONSTRUCT", sx, sy, { bp: "needle" })]);
  assert.equal(needle.structure.id, "needle");
  assert.equal(needle.structure.isLandmark, false);
  const spire = resolveSlotState(SEED, CYBER, sx, sy, [makeMutation("CONSTRUCT", sx, sy, { bp: "data-spire" })]);
  assert.equal(spire.structure.id, "data-spire");
  assert.equal(spire.structure.isLandmark, true);
  // Unknown id falls back to the deterministic weighted pick — identical to
  // no bp at all (same roll, same pick).
  const junk = resolveSlotState(SEED, CYBER, sx, sy, [makeMutation("CONSTRUCT", sx, sy, { bp: "nope" })]);
  const bare = resolveSlotState(SEED, CYBER, sx, sy, [makeMutation("CONSTRUCT", sx, sy, {})]);
  assert.deepEqual(junk.structure, bare.structure);

  // Determinism: same (seed, spec, entries) ⇒ identical profile, twice.
  assert.deepEqual(
    resolveSlotState(SEED, CYBER, sx, sy, [makeMutation("CONSTRUCT", sx, sy, {})]).structure,
    st.structure,
  );
});

test("DAMAGE floors tiers/height, COLLAPSE clears, REPAIR restores", () => {
  const { sx, sy, plan } = findPlannedSlot(SEED, CYBER);
  const dmg = makeMutation("DAMAGE", sx, sy, { amount: 1 });
  const st = resolveSlotState(SEED, CYBER, sx, sy, [dmg]);
  assert.ok(st.structure);
  assert.equal(st.damaged, true);
  assert.equal(st.structure.tiers, Math.max(1, plan.tiers - 1));
  // Height chip: never below the 60%-of-pristine floor, never above pristine.
  const floorH = Math.max(1, Math.round(plan.height * 0.6));
  assert.ok(st.structure.height >= floorH && st.structure.height <= plan.height);

  // Repeated damage floors at 1 tier / 60% height — chip damage never erases.
  const heavy = resolveSlotState(SEED, CYBER, sx, sy, [
    makeMutation("DAMAGE", sx, sy, { amount: DAMAGE_MAX }),
    makeMutation("DAMAGE", sx, sy, { amount: DAMAGE_MAX }),
  ]);
  assert.equal(heavy.structure.tiers, 1);
  assert.ok(heavy.structure.height >= floorH);

  // Damage on an empty slot is a no-op.
  const { sx: ex, sy: ey } = findEmptySlot(CYBER);
  const emptyDmg = resolveSlotState(SEED, CYBER, ex, ey, [makeMutation("DAMAGE", ex, ey, { amount: 2 })]);
  assert.equal(emptyDmg.structure, null);
  assert.equal(emptyDmg.damaged, false);

  // COLLAPSE removes the structure entirely.
  const col = resolveSlotState(SEED, CYBER, sx, sy, [dmg, makeMutation("COLLAPSE", sx, sy, {})]);
  assert.equal(col.structure, null);
  assert.equal(col.damaged, false);

  // REPAIR restores the pristine profile and clears the damaged flag.
  const rep = resolveSlotState(SEED, CYBER, sx, sy, [dmg, makeMutation("REPAIR", sx, sy, {})]);
  assert.ok(rep.structure);
  assert.equal(rep.damaged, false);
  assert.equal(rep.structure.tiers, plan.tiers);
  assert.ok(Math.abs(rep.structure.height - plan.height) < 1e-9);

  // REPAIR on an empty slot: no-op. REPAIR without damage: identity.
  const repEmpty = resolveSlotState(SEED, CYBER, ex, ey, [makeMutation("REPAIR", ex, ey, {})]);
  assert.equal(repEmpty.structure, null);

  // Order matters (sequential history): [DAMAGE, REPAIR] ≠ [REPAIR, DAMAGE].
  const fwd = resolveSlotState(SEED, CYBER, sx, sy, [dmg, makeMutation("REPAIR", sx, sy, {})]);
  const rev = resolveSlotState(SEED, CYBER, sx, sy, [makeMutation("REPAIR", sx, sy, {}), dmg]);
  assert.equal(fwd.damaged, false);
  assert.equal(rev.damaged, true);

  // Entries targeting other slots are ignored entirely.
  const other = resolveSlotState(SEED, CYBER, sx, sy, [makeMutation("COLLAPSE", sx + 7, sy + 7, {})]);
  assert.deepEqual(other, resolveSlotState(SEED, CYBER, sx, sy, []));
});

test("CONSTRUCT upgrades an existing structure (damage cleared, tier restored)", () => {
  const { sx, sy, plan } = findPlannedSlot(SEED, CYBER, 2); // ≥2 tiers so an upgrade is observable
  const st = resolveSlotState(SEED, CYBER, sx, sy, [
    makeMutation("DAMAGE", sx, sy, { amount: 2 }),
    makeMutation("CONSTRUCT", sx, sy, {}),
  ]);
  assert.ok(st.structure);
  assert.equal(st.damaged, false, "upgrade clears accumulated damage");
  // Exact upgrade math: damage floors at max(1, tiers-2); CONSTRUCT adds one
  // tier back, capped at the pristine profile.
  assert.equal(st.structure.tiers, Math.min(plan.tiers, Math.max(1, plan.tiers - 2) + 1));
  assert.ok(st.structure.tiers > Math.max(1, plan.tiers - 2), "a tier came back");

  // A ledger-built structure is REPAIRable too (lazy pristine capture).
  const { sx: ex, sy: ey } = findEmptySlot(CYBER);
  const built = resolveSlotState(SEED, CYBER, ex, ey, [makeMutation("CONSTRUCT", ex, ey, { bp: "needle" })]);
  const builtH = built.structure.height;
  const repaired = resolveSlotState(SEED, CYBER, ex, ey, [
    makeMutation("CONSTRUCT", ex, ey, { bp: "needle" }),
    makeMutation("DAMAGE", ex, ey, { amount: 2 }),
    makeMutation("REPAIR", ex, ey, {}),
  ]);
  assert.equal(repaired.damaged, false);
  assert.ok(Math.abs(repaired.structure.height - builtH) < 1e-9, "repairs back to the built profile");
});

test("COAT: last write wins, survives COLLAPSE, unknown surfaces ignored", () => {
  const { sx, sy } = findEmptySlot(CYBER);
  const st = resolveSlotState(SEED, CYBER, sx, sy, [
    makeMutation("COAT", sx, sy, { surface: "snow", depth: 0.8 }),
    makeMutation("COAT", sx, sy, { surface: "water", depth: 0.3 }),
  ]);
  assert.deepEqual(st.coat, { surface: "water", depth: 0.3 });
  // Ground is still ground: a collapse keeps the coat.
  const col = resolveSlotState(SEED, CYBER, sx, sy, [
    makeMutation("COAT", sx, sy, { surface: "ash" }),
    makeMutation("COLLAPSE", sx, sy, {}),
  ]);
  assert.equal(col.structure, null);
  assert.deepEqual(col.coat, { surface: "ash", depth: 0.5 });
  // Hand-crafted garbage entry (bypassing makeMutation) is skipped, not fatal.
  const junk = resolveSlotState(SEED, CYBER, sx, sy, [
    { v: 1, id: "x", kind: "COAT", sx, sy, t: 0, seed: 0, seq: 0, data: { surface: "lava" } },
  ]);
  assert.equal(junk.coat, null);
  // Every documented surface normalizes to a wire code.
  for (const s of COAT_SURFACES) {
    assert.ok(COAT_CODE[s] >= 1, `${s} has a wire code`);
  }
});

test("resolution is pure: geometry reads only (seed, spec) — never entry seed/t", () => {
  const { sx, sy } = findEmptySlot(CYBER);
  const a = makeMutation("CONSTRUCT", sx, sy, { bp: "tier-tower" }, { seed: 111, t: 1 });
  const b = makeMutation("CONSTRUCT", sx, sy, { bp: "tier-tower" }, { seed: 999, t: 9e15 });
  // Same (seed, spec, geometry) ⇒ same world, regardless of when/where recorded.
  assert.deepEqual(resolveSlotState(SEED, CYBER, sx, sy, [a]), resolveSlotState(SEED, CYBER, sx, sy, [b]));
  // The CALLER's seed drives geometry: a different seed builds a different
  // profile (found deterministically — no flaky seed pairing).
  let differs = false;
  for (const seed2 of [SEED + 1, SEED + 2, SEED * 7, -SEED]) {
    const p1 = constructPlan(SEED, sx, sy, CYBER, "tier-tower");
    const p2 = constructPlan(seed2, sx, sy, CYBER, "tier-tower");
    if (p1 && p2 && (p1.height !== p2.height || p1.tiers !== p2.tiers || p1.facade !== p2.facade)) { differs = true; break; }
  }
  assert.ok(differs, "construction responds to the world seed");
  // constructPlan determinism: same inputs ⇒ same bytes.
  assert.deepEqual(constructPlan(SEED, sx, sy, CYBER, "tier-tower"), constructPlan(SEED, sx, sy, CYBER, "tier-tower"));
  // A spec with no blueprints can never construct.
  assert.equal(constructPlan(SEED, sx, sy, resolveArchitecture("DEFAULT", null), "tier-tower"), null);
});

// ---------------------------------------------------------------------------
// The store: bounded capacity, persistence, rev invalidation
// ---------------------------------------------------------------------------

test("store appends, indexes, evicts oldest past capacity, and clears", () => {
  const ledger = createWorldLedger({ storage: memStorage(), capacity: 3 });
  assert.equal(ledger.stats().capacity, 3);
  const { sx, sy } = findEmptySlot(CYBER);
  for (let i = 0; i < 5; i++) {
    const m = ledger.append("COAT", sx, sy + i, { surface: "snow" }); // form-call
    assert.ok(m, `append ${i}`);
    assert.equal(m.seq, i);
  }
  const s = ledger.stats();
  assert.equal(s.total, 3, "bounded capacity");
  assert.equal(s.byKind.COAT, 3);
  assert.equal(s.rev, 5);
  const list = ledger.list();
  assert.deepEqual(list.map((m) => m.sy), [sy + 2, sy + 3, sy + 4], "oldest evicted first");
  // Invalid appends are rejected without touching rev.
  const revBefore = ledger.rev();
  assert.equal(ledger.append("NOPE", sx, sy, {}), null);
  assert.equal(ledger.rev(), revBefore);
  assert.equal(ledger.clear(), 3);
  assert.equal(ledger.stats().total, 0);
  assert.ok(ledger.rev() > revBefore, "clear bumps rev — readers invalidate");
});

test("store persists to localStorage and restores fail-soft", () => {
  const storage = memStorage();
  const a = createWorldLedger({ storage });
  const { sx, sy } = findEmptySlot(CYBER);
  a.append(makeMutation("CONSTRUCT", sx, sy, { bp: "needle" }, { seed: SEED }));
  a.append(makeMutation("COAT", sx, sy, { surface: "petals", depth: 0.4 }));
  a.append(makeMutation("DAMAGE", sx + 1, sy, { amount: 1 }));
  // A fresh store over the same storage restores the log (seq reassigned).
  const b = createWorldLedger({ storage });
  assert.equal(b.stats().total, 3);
  assert.deepEqual(b.list().map((m) => m.kind), ["CONSTRUCT", "COAT", "DAMAGE"]);
  assert.equal(b.list()[0].data.bp, "needle");
  assert.equal(b.list()[1].data.depth, 0.4);
  // Restored state resolves identically (world = f(seed, spec, ledger)).
  assert.deepEqual(
    b.slotState(SEED, CYBER, sx, sy),
    a.slotState(SEED, CYBER, sx, sy),
  );
  // Corrupt payload ⇒ empty store, no throw.
  const corrupt = createWorldLedger({ storage: memStorage("{not json") });
  assert.equal(corrupt.stats().total, 0);
  // Partial garbage ⇒ only the valid entries survive.
  const partial = createWorldLedger({ storage: memStorage(JSON.stringify([
    null, 42, { v: 2, kind: "DAMAGE", sx: 0, sy: 0 }, { v: 1, kind: "NOPE", sx: 0, sy: 0 },
    { v: 1, kind: "COAT", sx: 2, sy: 3, data: { surface: "snow" } },
  ])) });
  assert.equal(partial.stats().total, 1);
  assert.equal(partial.list()[0].kind, "COAT");
  // No storage at all ⇒ session-only, still functional.
  const none = createWorldLedger({ storage: null });
  none.append("COAT", 0, 0, { surface: "ash" });
  assert.equal(none.stats().total, 1);
  assert.equal(LEDGER_CAP, 512, "default capacity is the documented bound");
});

// ---------------------------------------------------------------------------
// Reader surface: structureAt / coatAt / nearestStructureSlot
// ---------------------------------------------------------------------------

test("structureAt: authored placements win, footprint bounds, collapse reads open", () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  // Authored downtown core: immune to the ledger by construction.
  const placed = placedAt(CYBER, -16, -14);
  assert.ok(placed, "CYBER has an authored placement at (-16,-14)");
  const viaLedger = ledger.structureAt(SEED, CYBER, -16, -14);
  assert.ok(viaLedger && viaLedger.placed, "placement rides through the ledger reader");
  // A COLLAPSE targeting the placement's slot cannot remove it (fold never
  // sees placements — structureAt checks placedAt first).
  const sx = Math.floor(-16 / CYBER.slot), sy = Math.floor(-14 / CYBER.slot);
  ledger.append(makeMutation("COLLAPSE", sx, sy, {}));
  assert.ok(ledger.structureAt(SEED, CYBER, -16, -14), "authored core survives COLLAPSE");

  // Procedural slot: build, bound-check, damage, collapse.
  const { sx: ex, sy: ey } = findEmptySlot(CYBER);
  assert.equal(ledger.structureAt(SEED, CYBER, ex * CYBER.slot, ey * CYBER.slot), null, "empty slot reads null");
  ledger.append(makeMutation("CONSTRUCT", ex, ey, { bp: "tier-tower" }));
  const st = ledger.slotState(SEED, CYBER, ex, ey);
  const p = st.structure;
  // Inside the footprint ⇒ profile; outside ⇒ null.
  assert.ok(ledger.structureAt(SEED, CYBER, p.ax, p.ay), "footprint min corner reads the profile");
  assert.ok(ledger.structureAt(SEED, CYBER, p.ax + p.fw - 1, p.ay + p.fh - 1), "footprint max corner reads");
  // Footprints are clamped to their slot: an adjacent slot's cell can never
  // read this profile.
  const adj = ledger.structureAt(SEED, CYBER, (ex + 1) * CYBER.slot, ey * CYBER.slot);
  assert.ok(adj === null || adj.key !== p.key, "adjacent slot never reads this profile");
  // DAMAGE keeps the structure readable (dimmed profile), COLLAPSE opens it.
  ledger.append(makeMutation("DAMAGE", ex, ey, { amount: 1 }));
  const dmg = ledger.structureAt(SEED, CYBER, p.ax, p.ay);
  assert.ok(dmg && dmg.tiers < p.tiers, "damaged profile reads with fewer tiers");
  ledger.append(makeMutation("COLLAPSE", ex, ey, {}));
  assert.equal(ledger.structureAt(SEED, CYBER, p.ax, p.ay), null, "collapsed slot reads open");
});

test("coatAt resolves a cell's slot coat; slotState cache invalidates on rev", () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const { sx, sy } = findEmptySlot(CYBER);
  const x = sx * CYBER.slot + 1, y = sy * CYBER.slot + 1;
  assert.equal(ledger.coatAt(SEED, CYBER, x, y), null);
  ledger.append(makeMutation("COAT", sx, sy, { surface: "snow", depth: 0.9 }));
  assert.deepEqual(ledger.coatAt(SEED, CYBER, x, y), { surface: "snow", depth: 0.9 });
  // Cache: same rev ⇒ same object; append bumps rev ⇒ fresh resolution.
  const before = ledger.slotState(SEED, CYBER, sx, sy);
  assert.equal(ledger.slotState(SEED, CYBER, sx, sy), before, "cached within a rev");
  ledger.append(makeMutation("COAT", sx, sy, { surface: "ash" }));
  const after = ledger.slotState(SEED, CYBER, sx, sy);
  assert.notEqual(after, before);
  assert.deepEqual(after.coat, { surface: "ash", depth: 0.5 });
});

test("nearestStructureSlot targets the nearest LIVE structure", () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const { sx, sy, plan } = findPlannedSlot(SEED, CYBER);
  // Query from inside the footprint ⇒ this slot (or a nearer one) wins.
  const hit = nearestStructureSlot(SEED, CYBER, plan.ax, plan.ay, 2, ledger.list());
  assert.ok(hit, "a structure is in range");
  assert.ok(hit.dist <= 2);
  // Radius 0 on an EMPTY slot's cell ⇒ null (no mutation, clean landscape):
  // footprints are clamped to their slot, so an empty slot's cell can never
  // sit inside another slot's footprint.
  const { sx: qx, sy: qy } = findEmptySlot(CYBER);
  assert.equal(nearestStructureSlot(SEED, CYBER, qx * CYBER.slot, qy * CYBER.slot, 0, ledger.list()), null);
  // entries filter: collapsing the found slot removes it as a target.
  const ledger2 = createWorldLedger({ storage: memStorage() });
  ledger2.append(makeMutation("COLLAPSE", hit.sx, hit.sy, {}));
  const after = nearestStructureSlot(SEED, CYBER, plan.ax, plan.ay, 0, ledger2.list());
  if (hit.dist === 0) assert.notEqual(after?.plan?.key, hit.plan.key, "collapsed slot is skipped");
  // Without entries the plan-based scan still works (backward-compatible).
  assert.ok(nearestStructureSlot(SEED, CYBER, plan.ax, plan.ay, 2));
});

// ---------------------------------------------------------------------------
// Acceptance: terrain reads + chunk payloads follow the ledger; death stops
// dumping voxel piles
// ---------------------------------------------------------------------------

test("ledger-built terrain reads solid through sandbox; COLLAPSE opens it again", () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const { sx, sy } = findEmptySlot(CYBER);
  ledger.append(makeMutation("CONSTRUCT", sx, sy, { bp: "tier-tower" }));
  const p = ledger.slotState(SEED, CYBER, sx, sy).structure;
  // Find a footprint cell that is base-open (no procedural structure, base
  // terrain open) so the solidity flip is unambiguous.
  let cell = null;
  for (let fx = p.ax; fx < p.ax + p.fw && !cell; fx++) {
    for (let fy = p.ay; fy < p.ay + p.fh && !cell; fy++) {
      if (!cellAt(SEED, fx, fy, null, null, CYBER).solid) cell = { x: fx, y: fy };
    }
  }
  assert.ok(cell, "footprint has a base-open cell to flip");
  // Ledger structure = solid terrain (sensors + renderer read it).
  assert.equal(cellAt(SEED, cell.x, cell.y, null, null, CYBER, ledger).solid, true);
  assert.equal(cellSolid(SEED, cell.x, cell.y, null, null, CYBER, ledger), true);
  assert.equal(cellBlocked(SEED, cell.x, cell.y, null, null, CYBER, ledger), true, "food avoids built terrain");
  // Damage keeps it solid; collapse reopens it.
  ledger.append(makeMutation("DAMAGE", sx, sy, { amount: 1 }));
  assert.equal(cellAt(SEED, cell.x, cell.y, null, null, CYBER, ledger).solid, true);
  ledger.append(makeMutation("COLLAPSE", sx, sy, {}));
  assert.equal(cellAt(SEED, cell.x, cell.y, null, null, CYBER, ledger).solid, false,
    "collapsed slot reads open — no voxel pile left behind");
  // Without the ledger the cell was always base terrain (pure function check).
  assert.equal(cellAt(SEED, cell.x, cell.y).solid, false);
});

test("chunk stream carries coat + ledger structures and re-decodes on rev bump", () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const { sx, sy } = findEmptySlot(CYBER);
  // Slot near the origin stream window (chunk 0,0 covers world 0..7 per axis).
  const tx = 1, ty = 1; // slot (1,1) = cells 4..7 — inside chunk (0,0)
  const stream = createChunkStream(SEED, 1, null, null, CYBER, ledger);
  stream.ensure(0, 0);
  const chunk = stream.chunksInRect(-4, -4, 8, 8).find((c) => c.cx === 0 && c.cy === 0);
  assert.ok(chunk);
  assert.ok(chunk.coat.every((v) => v === 0), "no coat before any COAT");
  // CONSTRUCT + COAT the slot ⇒ payload reflects both.
  ledger.append(makeMutation("CONSTRUCT", tx, ty, { bp: "tier-tower" }));
  ledger.append(makeMutation("COAT", tx, ty, { surface: "snow", depth: 1 }));
  stream.ensure(0, 0); // same focus — ledger rev must still re-decode
  const after = stream.chunksInRect(-4, -4, 8, 8).find((c) => c.cx === 0 && c.cy === 0);
  assert.ok(after);
  const idx = (x, y) => y * 8 + x;
  assert.equal(after.coat[idx(5, 5)], COAT_CODE.snow, "coat code rides the chunk payload");
  assert.equal(after.coatAmt[idx(5, 5)], 255, "full depth ⇒ 255");
  const p = ledger.slotState(SEED, CYBER, tx, ty).structure;
  let solidBuilt = 0;
  for (let fx = p.ax; fx < p.ax + p.fw; fx++) {
    for (let fy = p.ay; fy < p.ay + p.fh; fy++) {
      if (fx >= 0 && fx < 8 && fy >= 0 && fy < 8 && after.solid[idx(fx, fy)]) solidBuilt++;
    }
  }
  assert.ok(solidBuilt > 0, "ledger structure rides the chunk solid payload");
  assert.ok(stream.stats().redecoded >= 1, "ledger rev bump re-decoded the cache");
});

test("acceptance: CRASH_SITE records lore but never stamps terrain (worm#106)", () => {
  // The death-pile path is gone at the terrain level: a crash event changes
  // no cell read, and the world only changes through the ledger. (The game
  // emitter maps crashes to DAMAGE/COLLAPSE on the nearest live slot —
  // covered by nearestStructureSlot above; here we prove the OLD corruption
  // channel is dead.)
  const chron = createChronicle({ storage: memStorage() });
  chron.append(makeEvent("CRASH_SITE", 24, 24, { intensity: 1, score: 500, length: 40 }));
  for (let dx = -3; dx <= 3; dx++) {
    for (let dy = -3; dy <= 3; dy++) {
      assert.deepEqual(
        cellAt(SEED, 24 + dx, 24 + dy, chron),
        cellAt(SEED, 24 + dx, 24 + dy),
        `crash at 24,24 changed terrain at ${24 + dx},${24 + dy}`,
      );
    }
  }
  // MERGED_PR monuments are gone too.
  chron.append(makeEvent("MERGED_PR", -28, 20, { pr: 99, title: "t", author: "a", mergedAt: 1, lore: "L" }));
  assert.equal(cellSolid(SEED, -28, 20, chron), cellSolid(SEED, -28, 20),
    "merged-PR anchor no longer raises a monument");
});

test("structureAt propagates damaged flag for renderer dimming and beacon drop", () => {
  const ledger = createWorldLedger({ storage: memStorage() });
  const { sx, sy } = findEmptySlot(CYBER);
  ledger.append(makeMutation("CONSTRUCT", sx, sy, { bp: "tier-tower" }));
  const p = ledger.slotState(SEED, CYBER, sx, sy).structure;
  assert.equal(ledger.structureAt(SEED, CYBER, p.ax, p.ay)?.damaged, false);

  ledger.append(makeMutation("DAMAGE", sx, sy, { amount: 1 }));
  assert.equal(ledger.structureAt(SEED, CYBER, p.ax, p.ay)?.damaged, true);

  ledger.append(makeMutation("REPAIR", sx, sy, {}));
  assert.equal(ledger.structureAt(SEED, CYBER, p.ax, p.ay)?.damaged, false);
});

test("nearestStructureSlot finds CONSTRUCT-ed buildings in originally empty slots", () => {
  const { sx, sy } = findEmptySlot(CYBER);
  const entries = [makeMutation("CONSTRUCT", sx, sy, { bp: "tier-tower" })];
  const constructed = resolveSlotState(SEED, CYBER, sx, sy, entries).structure;
  assert.ok(constructed, "empty slot resolved to a constructed building");

  const hit = nearestStructureSlot(SEED, CYBER, constructed.ax, constructed.ay, 0, entries);
  assert.ok(hit, "nearestStructureSlot must find ledger-constructed buildings");
  assert.equal(hit.sx, sx);
  assert.equal(hit.sy, sy);
  assert.equal(hit.dist, 0);
});

test("restore enforces ledger capacity when stored log exceeds cap", () => {
  const storage = memStorage();
  const big = createWorldLedger({ storage, capacity: 10 });
  for (let i = 0; i < 8; i++) {
    big.append(makeMutation("COAT", i + 2, 2, { surface: "snow", depth: 0.5 }));
  }
  const small = createWorldLedger({ storage, capacity: 3 });
  assert.equal(small.list().length, 3, "restore trims persisted entries to capacity");
  assert.equal(small.list()[0].sx, 7, "keeps newest entries on restore trim");
});
test("entries preload seeds an isolated log (worm#150 replay contexts)", () => {
  // A seeded store resolves the fold over the preloaded entries exactly like
  // an appended one — but with storage:null it can never persist.
  const { sx, sy } = findEmptySlot(CYBER);
  const seeded = makeMutation("CONSTRUCT", sx, sy, { bp: "tier-tower" });
  const garbage = { kind: "NOT-A-KIND", sx: 0, sy: 0 };
  const ledger = createWorldLedger({ storage: null, entries: [seeded, garbage] });
  assert.equal(ledger.list().length, 1, "invalid seed entries drop (same contract as restore)");
  assert.equal(ledger.list()[0].seq, 0, "seq is assigned at seed time");
  assert.equal(ledger.stats().total, 1);
  const st = ledger.slotState(SEED, CYBER, sx, sy);
  assert.ok(st.structure, "seeded CONSTRUCT resolves to a structure");
  assert.equal(st.constructed, true);
  // Appends still work on top of the seed, and nothing touches storage.
  ledger.append(makeMutation("DAMAGE", sx, sy, { amount: 1 }));
  assert.equal(ledger.list().length, 2);
  assert.equal(ledger.stats().rev, 1);
});

test("entries preload respects capacity (newest kept, oldest dropped)", () => {
  const entries = [];
  for (let i = 0; i < 8; i++) entries.push(makeMutation("COAT", i + 2, 2, { surface: "snow", depth: 0.5 }));
  const ledger = createWorldLedger({ storage: null, capacity: 3, entries });
  assert.equal(ledger.list().length, 3);
  assert.equal(ledger.list()[0].sx, 7, "keeps newest entries on seed trim");
});
