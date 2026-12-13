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
/** Chip size — normal structures take 1; larger structures can take 2. */
export const SCRAPE_AMOUNT = 1;
/** Heavier chip amount occasionally applied to larger structures (tiers>=3 / h>=5). */
export const SCRAPE_LARGE_AMOUNT = 2;
/** Thresholds that qualify a building as a "larger structure". */
export const LARGE_HEIGHT_MIN = 5;
export const LARGE_TIERS_MIN = 3;
export const LARGE_AREA_MIN = 12;

/** True when a structure profile counts as a larger tower/building. */
export function isLargeStructure(p) {
  if (!p) return false;
  return (p.height >= LARGE_HEIGHT_MIN)
    || (p.tiers >= LARGE_TIERS_MIN)
    || ((p.fw || 0) * (p.fh || 0) >= LARGE_AREA_MIN);
}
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
 * @property {boolean} [force] bypasses the probability roll (used when boxed-in
 *   worm punches through a solid building with phaseThrough off)
 */

/**
 * @typedef {object} WormHitEvent
 * @property {number} x head cell x
 * @property {number} y head cell y
 * @property {number} sx ledger slot x
 * @property {number} sy ledger slot y
 * @property {number} height structure height at contact
 * @property {number} amount ledger DAMAGE amount written (0 for authored downtown visual graze)
 * @property {boolean} large true when the hit structure is a larger tower/building
 * @property {boolean} authored true when grazing an authored downtown placement (visual/alarm only)
 */

/**
 * @typedef {object} ScrapeStepResult
 * @property {number} appended DAMAGE mutations written this step (0 or 1)
 * @property {number} damaged successful chips this step (same count — the
 *   lane only ever writes one bounded mutation)
 * @property {number} holds ticks where the draw fired but the per-slot
 *   cooldown held it (observability: the bound working, not a silent skip)
 * @property {WormHitEvent | null} hit contact payload for debris bursts + resident alarm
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
    const result = /** @type {ScrapeStepResult} */ ({ appended: 0, damaged: 0, holds: 0, hit: null });
    if (!ledger || !ctx) return result;
    resync(Number.isFinite(Number(ctx.seed)) ? (ctx.seed | 0) : 0);
    tick++;
    // Fail-closed: no confirmed movement, no interaction at all.
    if (!ctx.moved) return result;
    const head = ctx.head;
    if (!head || !Number.isFinite(head.x) || !Number.isFinite(head.y)) return result;
    const a = ctx.arch || defaultArchitecture();
    const S = a.slot;
    const sx = Math.floor(head.x / S), sy = Math.floor(head.y / S);
    const k = key(sx, sy);

    // Authored downtown cores stay ledger-immune (placedAt wins the fold),
    // but grazing one can still fire a visual rubble/spark hit + resident
    // alarm so massive downtown towers visibly react when brushed.
    const authored = placedAt(a, head.x, head.y);
    if (authored) {
      const roll = hashCell((seed | 0) ^ SCRAPE_SALT, tick, SCRAPE_ROLL_CELL) / 4294967296;
      if (roll >= SCRAPE_CHANCE) return result;
      const last = lastHit.get(k);
      if (last !== undefined && tick - last < SCRAPE_COOLDOWN) {
        result.holds++;
        return result;
      }
      lastHit.set(k, tick);
      while (lastHit.size > SCRAPE_TRACK_CAP) {
        const oldest = lastHit.keys().next().value;
        if (oldest === undefined) break;
        lastHit.delete(oldest);
      }
      result.hit = {
        x: head.x, y: head.y, sx, sy,
        height: Number.isFinite(authored.height) ? authored.height : 8,
        amount: 0, large: true, authored: true,
      };
      return result;
    }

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
    if (!ctx.force && roll >= SCRAPE_CHANCE) return result;
    const last = lastHit.get(k);
    if (last !== undefined && tick - last < SCRAPE_COOLDOWN) {
      result.holds++; // the bound working: draw fired, cooldown held it
      return result;
    }
    const large = isLargeStructure(p);
    // Larger structures occasionally take a heavier 2-tier structural blow
    // (still floored by world-ledger at 1 tier / 60% height — solidity intact).
    const amount = large && (ctx.force || roll < SCRAPE_CHANCE * 0.45) ? SCRAPE_LARGE_AMOUNT : SCRAPE_AMOUNT;
    const m = ledger.append("DAMAGE", sx, sy, { amount }, { seed: seed | 0, t: tick });
    if (!m) return result; // ledger rejected it (fail-soft) — stay quiet
    damaged++;
    result.appended = 1;
    result.damaged = 1;
    result.hit = {
      x: head.x, y: head.y, sx, sy,
      height: Number.isFinite(p.height) ? p.height : 2,
      amount, large, authored: false,
    };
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