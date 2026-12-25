// Slot-based world mutation ledger: append-only log + pure slot resolver.

import { hashCell } from "./chronicle.js";
import { storageKey } from "./preview-base.js";
import {
  constructPlan,
  defaultArchitecture,
  placedAt,
  slotPlan,
} from "./architecture.js";

export const MUTATION_KINDS = Object.freeze(["CONSTRUCT", "DAMAGE", "COLLAPSE", "REPAIR", "COAT"]);

export const COAT_SURFACES = Object.freeze(["water", "snow", "petals", "ash", "scorch"]);

// Chunk payload wire codes (0 = none), shared by sandbox.js and renderer.js.
export const COAT_CODE = Object.freeze(
  Object.fromEntries(COAT_SURFACES.map((s, i) => [s, i + 1])),
);

export const LEDGER_KEY = "worm:world-ledger:v1";

export const LEDGER_CAP = 512;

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

export const DAMAGE_MAX = 3;
export const DAMAGE_MIN_TIER_FLOOR = 1;
export const DAMAGE_MIN_HEIGHT_FRAC = 0.6;

function normalizeData(kind, data) {
  const d = data && typeof data === "object" ? data : {};
  if (kind === "CONSTRUCT") {
    const bp = str(d.bp, 24);
    return bp ? { bp } : {};
  }
  if (kind === "DAMAGE") {
    return { amount: clampInt(d.amount, 1, DAMAGE_MAX) };
  }
  if (kind === "COAT") {
    const surface = COAT_SURFACES.includes(d.surface) ? d.surface : null;
    if (!surface) return null;
    return { surface, depth: clampUnit(d.depth === undefined ? 0.5 : d.depth) };
  }
  return {};
}

let idSeq = 0;

export function makeMutation(kind, sx, sy, data, opts = {}) {
  if (!MUTATION_KINDS.includes(kind)) return null;
  const x = Math.round(Number(sx));
  const y = Math.round(Number(sy));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (Math.abs(x) > 32768 || Math.abs(y) > 32768) return null;
  const norm = normalizeData(kind, data);
  if (!norm) return null;
  const seed = Number.isFinite(Number(opts.seed)) ? Math.round(Number(opts.seed)) : 0;
  const t = Number.isFinite(Number(opts.t)) ? Math.round(Number(opts.t)) : 0;
  const id = str(opts.id, 40) || `wm-${seed}-${t}-${++idSeq}`;
  return { v: 1, id, kind, sx: x, sy: y, t, seed, data: norm, seq: 0 };
}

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

// Pure fold of mutation entries for a single procedural slot.
export function resolveSlotState(seed, arch, sx, sy, entries) {
  const a = arch || defaultArchitecture();
  let structure = slotPlan(seed, sx, sy, a);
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
          if (!pristine) pristine = { tiers: structure.tiers, height: structure.height };
        }
      } else {
        const up = { ...structure };
        const pt = pristine ? pristine.tiers : up.tiers;
        up.tiers = Math.min(pt, up.tiers + 1);
        if (pristine) up.height = Math.min(pristine.height, up.height + 1);
        structure = up;
        damaged = false;
      }
    } else if (e.kind === "DAMAGE") {
      if (!structure) continue;
      const amount = clampInt(e.data && e.data.amount, 1, DAMAGE_MAX);
      const up = { ...structure };
      up.tiers = Math.max(DAMAGE_MIN_TIER_FLOOR, up.tiers - amount);
      const baseH = pristine ? pristine.height : structure.height;
      const floorH = Math.max(1, Math.round(baseH * DAMAGE_MIN_HEIGHT_FRAC));
      up.height = Math.max(floorH, up.height * (1 - amount * 0.15));
      structure = up;
      damaged = true;
    } else if (e.kind === "COLLAPSE") {
      if (!structure) continue;
      structure = null;
      damaged = false;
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
      // depth 0 is the append-only tombstone used by weather decay to clear a coat.
      coat = depth > 0 ? { surface, depth } : null;
    }
  }

  if (structure) {
    structure = { ...structure, damaged };
  }

  return { structure, coat, damaged, constructed };
}

// Nearest live structure slot within Chebyshev `radius` (clamped 0..8);
// tie-breaks by lowest (sx, sy).
export function nearestStructureSlot(seed, arch, x, y, radius, entries) {
  const a = arch || defaultArchitecture();
  const r = clampInt(radius, 0, 8);
  const S = a.slot;
  let best = null;
  const sx0 = Math.floor((x - r) / S), sx1 = Math.floor((x + r) / S);
  const sy0 = Math.floor((y - r) / S), sy1 = Math.floor((y + r) / S);
  for (let sy = sy0; sy <= sy1; sy++) {
    for (let sx = sx0; sx <= sx1; sx++) {
      const plan = entries
        ? resolveSlotState(seed, a, sx, sy, entries).structure
        : slotPlan(seed, sx, sy, a);
      if (!plan) continue;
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

export function createWorldLedger(opts = {}) {
  const cap = clampInt(opts.capacity === undefined ? LEDGER_CAP : opts.capacity, 1, 4096);
  const entries = [];
  const bySlot = new Map();
  let seq = 0;
  let rev = 0;
  let storage = null;
  try {
    const s = opts.storage !== undefined ? opts.storage
      : (typeof localStorage !== "undefined" ? localStorage : null);
    storage = s && typeof s.getItem === "function" ? s : null;
  } catch (e) {
    storage = null;
  }

  const indexSlot = (m) => {
    const key = m.sx + "," + m.sy;
    if (!bySlot.has(key)) bySlot.set(key, []);
    bySlot.get(key).push(m);
  };

  if (Array.isArray(opts.entries)) {
    for (const item of opts.entries) {
      const m = normalizeStoredMutation(item);
      if (!m) continue;
      m.seq = seq++;
      entries.push(m);
      indexSlot(m);
    }
    if (entries.length > cap) {
      entries.splice(0, entries.length - cap);
      bySlot.clear();
      for (const m of entries) indexSlot(m);
    }
  }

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

  function coatAt(seed, arch, x, y) {
    const a = arch || defaultArchitecture();
    const S = a.slot;
    const sx = Math.floor(x / S), sy = Math.floor(y / S);
    return slotState(seed, a, sx, sy).coat;
  }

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
      // ignore corrupt persisted log
    }
  })();

  function persist() {
    if (!storage) return;
    try {
      storage.setItem(storageKey(LEDGER_KEY), JSON.stringify(entries));
    } catch (e) {
      // On quota overflow, evict oldest half and retry once.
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
        // session-only fallback
      }
    }
  }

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

  function list() {
    return entries.slice();
  }

  function stats() {
    const byKind = {};
    for (const m of entries) byKind[m.kind] = (byKind[m.kind] || 0) + 1;
    return { total: entries.length, capacity: cap, rev, byKind };
  }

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