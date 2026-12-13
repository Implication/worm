// Worm-to-structure contact lane (worm#204): the main worm's occasional
// physical interaction with the buildings it moves through. The sandbox is
// 100% phase-through (terrain solidity feeds sensors only, never collision —
// sim.js isLethal), so the worm already travels THROUGH structure footprints
// without a scratch. This lane makes that transit occasionally READ: while
// the head cell sits inside a live structure's footprint, a seeded draw chips
// the slot with a bounded ledger DAMAGE (amount 1) — the same mutation
// vocabulary the death lane (#106) and the weather lane (#107/#202) already
// use, so persistence, capacity, resolution and the renderer's damaged-state
// dimming come for free.
//
// DETERMINISM CONTRACT (same shape as world-ledger.js / weather-coats.js):
// no Math.random, no Date.now. The per-tick draw is 32-bit integer hash math
// over (seed, tick), so the same seed + the same step sequence produces a
// byte-identical mutation log, and the ledger fold stays a pure function of
// (seed, themeSpec, ledger).
//
// SAFETY CONTRACTS (why this can never hurt the game):
//   * DAMAGE never changes terrain solidity — world-ledger.js floors a chip
//     at 1 tier / 60% height and only COLLAPSE clears a structure, and this
//     lane never emits COLLAPSE. Sensors, collision, food placement and
//     replay therefore read exactly the same world with or without chips
//     (pinned in ui/test/worm-scrapes.test.mjs).
//   * COOLDOWN: one chip per slot per SCRAPE_COOLDOWN ticks — the worm cannot
//     flatten the map by loitering in a district.
//   * An already-damaged slot waits for the REPAIR lane (World Director #108)
//     before it can be chipped again: one chip per repair cycle, so damage
//     stays occasional and visibly healable.
//   * Authored downtown cores (architecture.js placements) stay immune — the
//     fold never touches them and this lane does not even write for them.
//   * The lane only acts on a tick where the head actually MOVED
//     (ctx.moved) — a held/boxed worm never grinds a building down.
//
// FAIL-SOFT: a missing or broken ledger degrades to a no-op, never a throw
// into the game loop (same contract as weather-coats.js).

import { hashCell } from "./chronicle.js";
import { defaultArchitecture, placedAt } from "./architecture.js";

// ---- tuning bounds (all pure constants — no wall clock) ---------------------

/** Per-tick chip probability while the head is inside an undamaged footprint. */
export const SCRAPE_CHANCE = 0.15;
/** Ticks between chips on the SAME slot (loiter/through-traffic bound). */
export const SCRAPE_COOLDOWN = 120;
/** Chip size — the lane only ever writes amount 1 (bounded chip damage). */
export const SCRAPE_AMOUNT = 1;
/** Hash salt — independent of every other seeded subsystem's stream. */
export const SCRAPE_SALT = 0x51c7a4d3;
/** Fixed hash cell for the per-tick roll (the tick is the varying input). */
export const SCRAPE_ROLL_CELL = 0x204;
/** In-memory cooldown-map bound (LRU eviction; ledger entries persist). */
export const SCRAPE_TRACK_CAP = 64;

/**
 * @typedef {object} LedgerLike
 * @property {(kind: string, sx: number, sy: number, data: any, opts?: any) => any} append
 * @property {(seed: number, arch: any, sx: number, sy: number) => any} slotState
 */

/**
 * @typedef {object} ScrapeStepContext
 * @property {number} seed world seed (geometry input, like every ledger read)
 * @property {any} [arch] resolved architecture spec (defaults to the default spec)
 * @property {{x: number, y: number} | null} [head] the main worm's head cell
 * @property {boolean} [moved] did the head actually move this tick — a held
 *   worm never grinds a building (fail-closed: falsy ⇒ no draw at all)
 */

/**
 * @typedef {object} ScrapeStepResult
 * @property {number} appended DAMAGE mutations written this step (0 or 1)
 * @property {number} damaged successful chips this step (same count — the
 *   lane only ever writes one bounded mutation)
 * @property {number} holds ticks where the draw fired but the per-slot
 *   cooldown held it (observability: the bound working, not a silent skip)
 */

/**
 * @typedef {object} WormScrapeDriver
 * @property {(ctx: ScrapeStepContext) => ScrapeStepResult} step advance the lane one tick
 * @property {() => { tick: number, damaged: number, tracked: number, chance: number, cooldown: number }} snapshot bounded state read (tests/HUD/debug hook)
 */

/**
 * Create the worm contact lane driver. The driver owns only derived state (a
 * per-slot cooldown map); every mark it makes is a normal ledger DAMAGE
 * mutation, so persistence, capacity and resolution stay world-ledger.js's
 * contract.
 * @param {{ ledger?: LedgerLike }} [opts]
 * @returns {WormScrapeDriver}
 */
export function createWormScrapeDriver(opts = {}) {
  const ledger = opts.ledger && typeof opts.ledger.append === "function"
    && typeof opts.ledger.slotState === "function" ? opts.ledger : null;
  /** @type {number | null} */ let seed = null;
  let tick = 0;
  let damaged = 0; // cumulative successful chips (lane lifetime)
  /** @type {Map<string, number>} slot key → driver tick of the last chip */
  const lastHit = new Map();

  const key = (sx, sy) => sx + "," + sy;

  // Re-sync on world identity change: cooldowns are per-world derived state.
  function resync(nextSeed) {
    if (nextSeed === seed) return;
    seed = nextSeed;
    lastHit.clear();
  }

  /**
   * Advance the lane one tick. Gates, in order: ledger present → head moved →
   * head is a real cell → not an authored placement → the head cell sits
   * inside a LIVE (undamaged) structure footprint → seeded draw → per-slot
   * cooldown. Only a full pass writes the bounded DAMAGE mutation.
   * @param {ScrapeStepContext} ctx
   * @returns {ScrapeStepResult}
   */
  function step(ctx) {
    const result = /** @type {ScrapeStepResult} */ ({ appended: 0, damaged: 0, holds: 0 });
    if (!ledger || !ctx) return result;
    resync(Number.isFinite(Number(ctx.seed)) ? (ctx.seed | 0) : 0);
    tick++;
    // Fail-closed: no confirmed movement, no interaction at all.
    if (!ctx.moved) return result;
    const head = ctx.head;
    if (!head || !Number.isFinite(head.x) || !Number.isFinite(head.y)) return result;
    const a = ctx.arch || defaultArchitecture();
    const S = a.slot;
    // Authored downtown cores stay immune (placedAt wins the read; the fold
    // never touches them either — the lane simply never writes for them).
    if (placedAt(a, head.x, head.y)) return result;
    const sx = Math.floor(head.x / S), sy = Math.floor(head.y / S);
    const st = ledger.slotState(seed | 0, a, sx, sy);
    if (!st || !st.structure) return result; // empty slot: nothing to interact with
    const p = st.structure;
    // The head must sit INSIDE the structure footprint (grazing the block the
    // worm phases through), not merely share the 8×8 slot.
    const lx = head.x - sx * S, ly = head.y - sy * S;
    if (lx < p.ox || lx >= p.ox + p.fw || ly < p.oy || ly >= p.oy + p.fh) return result;
    // An already-damaged slot waits for the REPAIR lane: one chip per repair
    // cycle keeps the interaction occasional and the world visibly healable.
    if (st.damaged) return result;
    // Seeded draw: (seed, tick) hash over [0, 1) — reproducible per step
    // sequence, independent of every other subsystem's stream.
    const roll = hashCell((seed | 0) ^ SCRAPE_SALT, tick, SCRAPE_ROLL_CELL) / 4294967296;
    if (roll >= SCRAPE_CHANCE) return result;
    const k = key(sx, sy);
    const last = lastHit.get(k);
    if (last !== undefined && tick - last < SCRAPE_COOLDOWN) {
      result.holds++; // the bound working: draw fired, cooldown held it
      return result;
    }
    const m = ledger.append("DAMAGE", sx, sy, { amount: SCRAPE_AMOUNT }, { seed: seed | 0, t: tick });
    if (!m) return result; // ledger rejected it (fail-soft) — stay quiet
    damaged++;
    result.appended = 1;
    result.damaged = 1;
    lastHit.set(k, tick);
    // Cooldown-map bound: evict oldest-touched slots past the cap (their
    // ledger entries persist until the ledger's own capacity evicts them).
    while (lastHit.size > SCRAPE_TRACK_CAP) {
      const oldest = lastHit.keys().next().value;
      if (oldest === undefined) break;
      lastHit.delete(oldest);
    }
    return result;
  }

  function snapshot() {
    return { tick, damaged, tracked: lastHit.size, chance: SCRAPE_CHANCE, cooldown: SCRAPE_COOLDOWN };
  }

  return { step, snapshot };
}