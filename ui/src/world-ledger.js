// World Mutation Ledger (worm#106): the slot-based, theme-agnostic replacement
// for the destructive Chronicle voxel overlays. Death used to stamp raw voxel
// piles (RUIN) wherever the worm died, merged PRs obelisks + billboards, stuck
// patches bamboo, load surges beacons — every one of them fought the authored
// architecture in architecture.js and made the world look broken over time.
// The ledger instead records TYPED mutations against architecture SLOTS
// (slot = a.slot × a.slot cells, addressed sx = floor(x/slot)):
//
//   CONSTRUCT  build (or upgrade) a structure in an EMPTY slot using the
//              active theme's blueprint registry (ARCH_REGISTRY specs)
//   DAMAGE     reduce a slot structure's tiers/height (1–3 points)
//   COLLAPSE   flatten a damaged structure back to empty ground
//   REPAIR     restore a damaged structure to its pristine state
//   COAT       apply a surface state (water / snow / petals / ash / scorch)
//              to a slot region — independent of whatever the slot holds.
//              A depth-0 write is the removal marker (worm#107 weather decay).
//
// DETERMINISM CONTRACT (same shape as chronicle.js): world state is a pure
// function of (seed, themeSpec, ledger). No Math.random, no Date.now inside
// resolution; every derivation is 32-bit integer math or plain field reads.
// Mutation order is part of the state (the ledger is a sequential history —
// DAMAGE after CONSTRUCT differs from CONSTRUCT after DAMAGE), and the
// persisted log order IS the deterministic order; nothing depends on wall
// clock or iteration order. The world is never corrupted: mutations only ever
// target procedural slots — authored downtown cores (architecture.js
// placements) and the spawn clearing are immune, and CONSTRUCT/COLLAPSE can
// never trap the spawn.
//
// The ledger is additive data, NOT terrain stamping: readers (sandbox.js,
// renderer.js) resolve slots on demand, so removing the ledger returns the
// world to its pure procedural state. No DOM at import time; the localStorage
// layer is feature-detected and quota-guarded exactly like chronicle.js.

import { hashCell } from "./chronicle.js";
import { storageKey } from "./preview-base.js";
import {
  constructPlan,
  defaultArchitecture,
  placedAt,
  slotPlan,
} from "./architecture.js";

// ---- typed mutation vocabulary --------------------------------------------

// Every kind the resolver understands. Unknown kinds are rejected at append
// time (never crash a caller) and skipped by the resolver.
export const MUTATION_KINDS = Object.freeze(["CONSTRUCT", "DAMAGE", "COLLAPSE", "REPAIR", "COAT"]);

// Surface states (worm#106 COAT). The list is the vocabulary — themes and
// weather systems (worm#107) apply these names, never per-theme hacks.
export const COAT_SURFACES = Object.freeze(["water", "snow", "petals", "ash", "scorch"]);

// Wire codes for the chunk payload (0 = none). Indexed by COAT_SURFACES + 1
// so sandbox.js and renderer.js agree without a string round-trip per cell.
export const COAT_CODE = Object.freeze(
  Object.fromEntries(COAT_SURFACES.map((s, i) => [s, i + 1])),
);

// Persisted log identity. Bump the version on any breaking entry-shape change
// (old logs fail the normalizer and drop — same contract as chronicle v:1).
export const LEDGER_KEY = "worm:world-ledger:v1";

// Bounded capacity (worm#106). Events are heavier than chronicle entries and
// the weather lane (worm#107) will append COAT mutations at threshold rate, so
// the cap is 2× CHRONICLE_CAP; the oldest entries evict first — resolution
// degrades gracefully back toward the pure procedural world, never crashes.
export const LEDGER_CAP = 512;

// ---- normalization helpers (fail-soft, mirroring chronicle.js) -------------

/**
 * @typedef {object} MutationEntry
 * @property {number} v wire version (1)
 * @property {string} id stable entry id
 * @property {string} kind one of MUTATION_KINDS
 * @property {number} sx slot column
 * @property {number} sy slot row
 * @property {number} t recorded event time (metadata only — never geometry)
 * @property {number} seed recorded world seed (metadata only — never geometry)
 * @property {any} data kind-specific normalized payload
 * @property {number} seq store-assigned append order (0 until appended)
 */

const clampInt = (v, lo, hi) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
};
const clampUnit = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
};
const str = (v, max = 48) => {
  if (typeof v !== "string") return "";
  return v.slice(0, max).replace(/[\u0000-\u001f\u007f]/g, "");
};

// Damage tuning: DAMAGE removes 1–3 tier points per mutation; COLLAPSE
// flattens. A structure never drops below 1 tier / 60% height from DAMAGE —
// only COLLAPSE clears it — so the city never fully crumbles from chip damage
// and a REPAIR always has something to restore.
export const DAMAGE_MAX = 3;
export const DAMAGE_MIN_TIER_FLOOR = 1;
export const DAMAGE_MIN_HEIGHT_FRAC = 0.6;

/**
 * Normalize a mutation's `data` per kind. Sanitization, not validation:
 * garbage fields clamp to safe defaults, never throw (same contract as
 * makeEvent — emitters must not be able to crash the game loop).
 * @param {string} kind
 * @param {any} data
 */
function normalizeData(kind, data) {
  const d = data && typeof data === "object" ? data : {};
  if (kind === "CONSTRUCT") {
    // bp = optional blueprint id from the active theme's registry; an id the
    // spec does not know falls back to the deterministic pick at resolve time
    // (theme swaps can never crash the fold).
    const bp = str(d.bp, 24);
    return bp ? { bp } : {};
  }
  if (kind === "DAMAGE") {
    return { amount: clampInt(d.amount, 1, DAMAGE_MAX) };
  }
  if (kind === "COAT") {
    const surface = COAT_SURFACES.includes(d.surface) ? d.surface : null;
    if (!surface) return null; // a coat without a known surface is meaningless
    return { surface, depth: clampUnit(d.depth === undefined ? 0.5 : d.depth) };
  }
  // COLLAPSE / REPAIR carry no payload.
  return {};
}

// ---- mutation construction --------------------------------------------------

// Monotonic id source. NOT clock-based: the seq is assigned by the store at
// append time, and makeMutation only needs a stable fallback id for direct
// (non-store) use — determinism lives in resolution, never in ids.
let idSeq = 0;

/**
 * Build a ledger mutation entry. Returns null (never throws) for an unknown
 * kind, non-integer/out-of-range slot, or a kind whose data fails to
 * normalize (e.g. COAT with no known surface). The entry is plain JSON-safe
 * data — persistable as-is.
 * @param {string} kind one of MUTATION_KINDS
 * @param {number} sx slot column (floor(x / a.slot))
 * @param {number} sy slot row
 * @param {any} [data] kind-specific payload (see normalizeData)
 * @param {any} [opts] { seed, t, id } — seed/t recorded as metadata only;
 *   geometry NEVER reads them (resolution uses the caller-supplied seed + spec)
 * @returns {MutationEntry | null}
 */
export function makeMutation(kind, sx, sy, data, opts = {}) {
  if (!MUTATION_KINDS.includes(kind)) return null;
  const x = Math.round(Number(sx));
  const y = Math.round(Number(sy));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  // Slots are addressed in a sane world ring (±32768 slots ≈ ±262k cells at
  // slot=8) — garbage coordinates are rejected, not clamped into the world.
  if (Math.abs(x) > 32768 || Math.abs(y) > 32768) return null;
  const norm = normalizeData(kind, data);
  if (!norm) return null;
  const seed = Number.isFinite(Number(opts.seed)) ? Math.round(Number(opts.seed)) : 0;
  const t = Number.isFinite(Number(opts.t)) ? Math.round(Number(opts.t)) : 0;
  const id = str(opts.id, 40) || `wm-${seed}-${t}-${++idSeq}`;
  return { v: 1, id, kind, sx: x, sy: y, t, seed, data: norm, seq: 0 };
}

/**
 * Validate + shape a mutation loaded from storage. Returns null for anything
 * malformed (future/past versions, unknown kinds, bad slots, failed data
 * normalization) — a corrupt log never crashes a reader (chronicle.js contract).
 * @param {any} raw
 * @returns {MutationEntry | null}
 */
export function normalizeStoredMutation(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.v !== 1) return null;
  if (!MUTATION_KINDS.includes(raw.kind)) return null;
  const norm = normalizeData(raw.kind, raw.data);
  if (!norm) return null;
  const x = Math.round(Number(raw.sx));
  const y = Math.round(Number(raw.sy));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (Math.abs(x) > 32768 || Math.abs(y) > 32768) return null;
  return {
    v: 1,
    id: str(raw.id, 40) || `wm-${Math.round(Number(raw.t)) || 0}-${++idSeq}`,
    kind: raw.kind,
    sx: x,
    sy: y,
    t: Number.isFinite(Number(raw.t)) ? Math.round(Number(raw.t)) : 0,
    seed: Number.isFinite(Number(raw.seed)) ? Math.round(Number(raw.seed)) : 0,
    data: norm,
    seq: Number.isFinite(Number(raw.seq)) ? Math.round(Number(raw.seq)) : 0,
  };
}

// ---- slot resolution (the pure fold) ---------------------------------------

/**
 * Resolve one slot's state from the mutation log. PURE: no store, no clock,
 * no randomness — the world state is a function of (seed, arch, entries).
 * Entries are applied in log order (the sequential-history contract); only
 * entries targeting (sx, sy) apply, and each kind folds as:
 *
 *   CONSTRUCT  empty slot ⇒ build a structure from the theme registry
 *              (data.bp or the deterministic pick); an existing structure is
 *              UPGRADED — damage cleared, one tier + one unit of height
 *              restored toward the pristine blueprint profile.
 *   DAMAGE     tiers -= amount, height *= (1 − amount·0.15), damaged = true
 *              (floored at 1 tier / 60% height — never clears a structure).
 *   COLLAPSE   the slot's structure is removed entirely (damaged or not;
 *              COAT states survive a collapse — ground is still ground).
 *   REPAIR     restore the pristine tiers/height, damaged = false.
 *   COAT       last write wins on the slot's surface state; a depth-0 write
 *              is the removal marker (worm#107 decay) and clears the coat.
 *
 * Authored downtown cores are NOT slot-resolvable (architecture.js placements
 * win before the slot scan), so the fold never touches them by construction.
 *
 * @param {number} seed world seed (geometry input — never the entry's seed)
 * @param {any} arch resolved architecture spec (theme registry)
 * @param {number} sx slot column
 * @param {number} sy slot row
 * @param {Array<MutationEntry>} [entries] mutation log (any order; applied as given)
 * @returns {{structure: any, coat: {surface: string, depth: number} | null,
 *   damaged: boolean, constructed: boolean}}
 */
export function resolveSlotState(seed, arch, sx, sy, entries) {
  const a = arch || defaultArchitecture();
  // Base state: the procedural slot plan (null ⇒ empty slot). Authored
  // placements are handled by callers before the slot scan (structureAt), so
  // the fold only ever sees procedural slots.
  let structure = slotPlan(seed, sx, sy, a);
  // Pristine snapshot for REPAIR — captured once, before any fold mutation
  // (lazily extended when a CONSTRUCT builds into an empty slot).
  let pristine = structure ? { tiers: structure.tiers, height: structure.height } : null;
  let coat = null;
  let damaged = false;
  let constructed = false;

  for (const e of entries || []) {
    if (!e || e.sx !== sx || e.sy !== sy) continue;
    if (e.kind === "CONSTRUCT") {
      const bpId = e.data && typeof e.data.bp === "string" ? e.data.bp : undefined;
      if (!structure) {
        structure = constructPlan(seed, sx, sy, a, bpId);
        if (structure) {
          constructed = true;
          // Lazy pristine capture: a ledger-built structure must be REPAIRable
          // too, so its fresh profile becomes the repair baseline.
          if (!pristine) pristine = { tiers: structure.tiers, height: structure.height };
        }
      } else {
        // Upgrade: clear accumulated damage and restore one tier + one unit of
        // height (toward the pristine profile when we have one).
        const up = { ...structure };
        const pt = pristine ? pristine.tiers : up.tiers;
        up.tiers = Math.min(pt, up.tiers + 1);
        if (pristine) up.height = Math.min(pristine.height, up.height + 1);
        structure = up;
        damaged = false;
      }
    } else if (e.kind === "DAMAGE") {
      if (!structure) continue; // nothing to damage
      const amount = clampInt(e.data && e.data.amount, 1, DAMAGE_MAX);
      const up = { ...structure };
      up.tiers = Math.max(DAMAGE_MIN_TIER_FLOOR, up.tiers - amount);
      // Height floor: 60% of the pristine (or current) profile — chip damage
      // never erases a building, only COLLAPSE does.
      const baseH = pristine ? pristine.height : structure.height;
      const floorH = Math.max(1, Math.round(baseH * DAMAGE_MIN_HEIGHT_FRAC));
      up.height = Math.max(floorH, up.height * (1 - amount * 0.15));
      structure = up;
      damaged = true;
    } else if (e.kind === "COLLAPSE") {
      if (!structure) continue;
      structure = null;
      damaged = false;
      // `constructed` stays sticky (the slot WAS built from the ledger) — the
      // renderer may use it for rubble-free empty-slot reads; ground is ground.
    } else if (e.kind === "REPAIR") {
      if (!structure || !pristine) continue;
      const up = { ...structure };
      up.tiers = pristine.tiers;
      up.height = pristine.height;
      structure = up;
      damaged = false;
    } else if (e.kind === "COAT") {
      const surface = e.data && typeof e.data.surface === "string" ? e.data.surface : null;
      if (!COAT_SURFACES.includes(surface)) continue;
      const depth = clampUnit(e.data.depth === undefined ? 0.5 : e.data.depth);
      // worm#107: a depth-0 write is the removal marker — the weather decay
      // lane clears a slot's surface by folding it back to no-coat. The log
      // stays append-only; the tombstone simply wins as the last write.
      coat = depth > 0 ? { surface, depth } : null;
    }
  }

  if (structure) {
    structure = { ...structure, damaged };
  }

  return { structure, coat, damaged, constructed };
}

/**
 * Nearest slot (within `radius` cells, Chebyshev to the structure footprint)
 * that currently holds a structure — the death-mutation targeting rule
 * (game.js): a crash damages the nearest building instead of stamping voxel
 * piles on the ground. Deterministic tie-break: closest, then lowest (sx, sy).
 * Returns { sx, sy, plan, dist } or null when nothing is in range (no
 * mutation — the landscape stays clean).
 *
 * `entries` (optional): the mutation log. When given, a candidate slot only
 * counts while its RESOLVED state still holds a structure — a COLLAPSED slot
 * is skipped, so repeated deaths near the same ruins always find the nearest
 * LIVE building (and a fully-collapsed neighborhood yields null: no mutation,
 * clean landscape). Authored cores are included (they resolve through
 * placedAt), but the fold never damages them — callers that need
 * procedural-only targets should filter by `plan.constructed || !placed`.
 * @param {number} seed
 * @param {any} arch resolved spec
 * @param {number} x cell x
 * @param {number} y cell y
 * @param {number} radius scan radius in cells (clamped 0..8)
 * @param {Array<MutationEntry>} [entries] mutation log for live-structure checks
 */
export function nearestStructureSlot(seed, arch, x, y, radius, entries) {
  const a = arch || defaultArchitecture();
  const r = clampInt(radius, 0, 8);
  const S = a.slot;
  let best = null;
  const sx0 = Math.floor((x - r) / S), sx1 = Math.floor((x + r) / S);
  const sy0 = Math.floor((y - r) / S), sy1 = Math.floor((y + r) / S);
  for (let sy = sy0; sy <= sy1; sy++) {
    for (let sx = sx0; sx <= sx1; sx++) {
      // When entries are provided, resolve the slot through the ledger fold so
      // both CONSTRUCT-ed buildings in originally empty slots are found and
      // COLLAPSE-d slots are skipped.
      const plan = entries
        ? resolveSlotState(seed, a, sx, sy, entries).structure
        : slotPlan(seed, sx, sy, a);
      if (!plan) continue;
      // Chebyshev distance from (x, y) to the structure's footprint rect.
      const dx = Math.max(plan.ax - x, x - (plan.ax + plan.fw - 1), 0);
      const dy = Math.max(plan.ay - y, y - (plan.ay + plan.fh - 1), 0);
      const dist = Math.max(dx, dy);
      if (dist > r) continue;
      if (!best || dist < best.dist ||
          (dist === best.dist && (sx < best.sx || (sx === best.sx && sy < best.sy)))) {
        best = { sx, sy, plan, dist };
      }
    }
  }
  return best;
}

// ---- the store ---------------------------------------------------------------

/**
 * Create a World Mutation Ledger store: bounded append-only mutation log with
 * localStorage persistence (feature-detected, quota-guarded — a browser
 * without localStorage or with a full quota degrades to session-only, same
 * contract as chronicle.js), a revision counter for reader invalidation, and
 * cached slot resolution.
 *
 * readers:
 *   slotState(seed, arch, sx, sy)   → resolveSlotState result (cached per
 *                                    rev+seed+arch reference)
 *   structureAt(seed, arch, x, y)   → placed structure profile at a cell
 *                                    (authored placements first, then slot
 *                                    state with footprint bounds) or null
 *   coatAt(seed, arch, x, y)        → { surface, depth } for a cell's slot or null
 *
 * @param {any} [opts] { storage, capacity }
 */
export function createWorldLedger(opts = {}) {
  const cap = clampInt(opts.capacity === undefined ? LEDGER_CAP : opts.capacity, 1, 4096);
  const entries = []; // append order = seq order = resolution order
  const bySlot = new Map(); // "sx,sy" → entries targeting that slot (index)
  let seq = 0;
  let rev = 0; // bumps on every successful append / clear — reader invalidation
  let storage = null;
  try {
    const s = opts.storage !== undefined ? opts.storage
      : (typeof localStorage !== "undefined" ? localStorage : null);
    storage = s && typeof s.getItem === "function" ? s : null;
  } catch (e) {
    storage = null; // privacy mode can throw on property access
  }

  // Resolution cache: keyed by (rev, seed, arch reference). Any change drops
  // it — resolution is pure, so the cache is an optimization, never a source
  // of truth. Two specs with the same id are still distinct references; the
  // reference check is the safe one.
  const cache = { rev: -1, seed: NaN, arch: null, slots: new Map() };
  function slotState(seed, arch, sx, sy) {
    const a = arch || defaultArchitecture();
    const s = seed | 0;
    if (cache.rev !== rev || cache.seed !== s || cache.arch !== a) {
      cache.rev = rev;
      cache.seed = s;
      cache.arch = a;
      cache.slots = new Map();
    }
    const key = sx + "," + sy;
    let st = cache.slots.get(key);
    if (!st) {
      st = resolveSlotState(s, a, sx, sy, bySlot.get(key) || []);
      cache.slots.set(key, st);
    }
    return st;
  }

  /**
   * Structure profile at a world cell: authored placements (architecture.js
   * downtown core) win, then the slot state with footprint bounds — mirroring
   * architecture.js specStructureAt so sensors and renderer read the same
   * profile by construction.
   */
  function structureAt(seed, arch, x, y) {
    const a = arch || defaultArchitecture();
    const placed = placedAt(a, x, y);
    if (placed) return placed;
    const S = a.slot;
    const sx = Math.floor(x / S), sy = Math.floor(y / S);
    const st = slotState(seed, a, sx, sy);
    if (!st.structure) return null;
    const p = st.structure;
    const lx = x - sx * S, ly = y - sy * S;
    if (lx < p.ox || lx >= p.ox + p.fw) return null;
    if (ly < p.oy || ly >= p.oy + p.fh) return null;
    return p;
  }

  /** Surface state at a world cell (its slot's COAT), or null. */
  function coatAt(seed, arch, x, y) {
    const a = arch || defaultArchitecture();
    const S = a.slot;
    const sx = Math.floor(x / S), sy = Math.floor(y / S);
    return slotState(seed, a, sx, sy).coat;
  }

  // Restore the persisted log once, at construction. Fail-soft: a corrupt or
  // foreign log drops to empty (chronicle.js contract).
  (function restore() {
    if (!storage) return;
    try {
      const raw = storage.getItem(storageKey(LEDGER_KEY));
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        const m = normalizeStoredMutation(item);
        if (!m) continue;
        m.seq = seq++;
        entries.push(m);
      }
      if (entries.length > cap) {
        entries.splice(0, entries.length - cap);
      }
      for (const m of entries) {
        const key = m.sx + "," + m.sy;
        if (!bySlot.has(key)) bySlot.set(key, []);
        bySlot.get(key).push(m);
      }
    } catch (e) {
      // corrupt log → start empty
    }
  })();

  function persist() {
    if (!storage) return;
    try {
      storage.setItem(storageKey(LEDGER_KEY), JSON.stringify(entries));
    } catch (e) {
      // quota exceeded: drop the oldest half and retry once; a still-failing
      // write leaves the session log authoritative (chronicle.js pattern)
      try {
        entries.splice(0, Math.ceil(entries.length / 2));
        bySlot.clear();
        for (const m of entries) {
          const key = m.sx + "," + m.sy;
          if (!bySlot.has(key)) bySlot.set(key, []);
          bySlot.get(key).push(m);
        }
        storage.setItem(storageKey(LEDGER_KEY), JSON.stringify(entries));
      } catch (e2) {
        // still failing: session-only from here on
      }
    }
  }

  /**
   * Append a mutation. Accepts a pre-built entry (makeMutation) or normalizes
   * (kind, sx, sy, data) directly. Returns the stored entry (with seq) or null
   * when invalid. Evicts the oldest entries past capacity — resolution
   * degrades toward the procedural world, never crashes.
   * @param {any} mutationOrKind pre-built entry or mutation kind
   * @param {number} [sx] slot column (form-call)
   * @param {number} [sy] slot row (form-call)
   * @param {any} [data] kind payload (form-call)
   * @param {any} [opts] { seed, t, id } overrides (form-call)
   * @returns {MutationEntry | null}
   */
  function append(mutationOrKind, sx, sy, data, opts) {
    let m = mutationOrKind;
    if (!m || typeof m !== "object" || !("kind" in m)) {
      m = makeMutation(mutationOrKind, sx, sy, data, opts);
    } else {
      m = normalizeStoredMutation(m);
      if (m && opts) {
        if (Number.isFinite(Number(opts.t))) m.t = Math.round(Number(opts.t));
        if (Number.isFinite(Number(opts.seed))) m.seed = Math.round(Number(opts.seed));
      }
    }
    if (!m) return null;
    m.seq = seq++;
    entries.push(m);
    const key = m.sx + "," + m.sy;
    if (!bySlot.has(key)) bySlot.set(key, []);
    bySlot.get(key).push(m);
    if (entries.length > cap) {
      const drop = entries.length - cap;
      entries.splice(0, drop);
      bySlot.clear();
      for (const e of entries) {
        const k = e.sx + "," + e.sy;
        if (!bySlot.has(k)) bySlot.set(k, []);
        bySlot.get(k).push(e);
      }
    }
    rev++;
    persist();
    return m;
  }

  /** Append-only view of the log (seq order). Treat as read-only. */
  function list() {
    return entries.slice();
  }

  /** Bounded stats for HUD/tests: { total, capacity, rev, byKind }. */
  function stats() {
    const byKind = {};
    for (const m of entries) byKind[m.kind] = (byKind[m.kind] || 0) + 1;
    return { total: entries.length, capacity: cap, rev, byKind };
  }

  /** Drop the whole log (session + persisted). Returns the number dropped. */
  function clear() {
    const n = entries.length;
    entries.length = 0;
    bySlot.clear();
    rev++;
    persist();
    return n;
  }

  return { append, list, stats, clear, rev: () => rev, slotState, structureAt, coatAt };
}