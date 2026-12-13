// Weather-driven surface persistence (worm#107): the weather lane of the
// World Mutation Ledger. Sustained weather states write bounded COAT marks
// onto architecture slots around the live focus — puddles/flooded low cells
// for RAIN/STORM, snow accumulation for SNOW/SNOWSTORM, petal carpets for
// PETALS, ash/scorch dusting for ASHFALL/LAVARAIN — and major weather chips
// structures with DAMAGE: a bounded onset burst when a peak front arrives
// (STORM/SNOWSTORM/HURRICANE, worm#202) plus rare trickle damage while the
// peak sustains. CLEAR weather decays every coating back to a depth-0 removal
// marker so the map never stays junked (world-ledger.js folds depth-0 COAT
// back to no-coat).
//
// DETERMINISM CONTRACT (same shape as world-ledger.js / chronicle.js): no
// Math.random, no Date.now. Every draw is 32-bit integer hash math over
// (seed, tick, slot), so the same seed + the same step sequence produces a
// byte-identical mutation log, and the ledger fold stays a pure function of
// (seed, themeSpec, ledger). Theme respect is resolution-only: the active
// weather is run through resolveThemeWeather (weatherSupport / weatherHint),
// and coats ride the ledger's theme-agnostic COAT surface vocabulary — never
// per-theme voxel hacks.
//
// BOUNDS (the ledger is capped; short showers must not junk the map):
//   * accumulation needs COAT_SUSTAIN_TICKS consecutive weather ticks,
//   * per-slot depth is quantized to COAT_MIN_STEP writes (capped at 1),
//   * MAX_COAT_APPENDS / MAX_DECAY_APPENDS bound writes per step,
//   * COAT_TRACK_CAP bounds the in-memory slot tracker (LRU eviction),
//   * storm DAMAGE is rare (seed-drawn per-tick probability) and cools down
//     per slot (STORM_DAMAGE_COOLDOWN ticks).

import { hashCell } from "./chronicle.js";
import { bandAt, BAND } from "./sandbox.js";
import { defaultArchitecture, placedAt } from "./architecture.js";
import { resolveThemeWeather } from "./data.js";

// ---- weather → coat plan vocabulary ----------------------------------------
// One plan per WEATHER_REGISTRY state that leaves a persistent mark. Surfaces
// are the ledger's COAT_SURFACES vocabulary (world-ledger.js); anything not
// listed here (CLEAR, FOG, EERIE, AURORA, …) runs the decay lane.
//   rate        depth gained per sustained tick (before flood scaling)
//   flood       water-plan flag: WATER-band (low) cells flood faster, dry
//               cells only read as damp surfaces
//   peak        structural-damage eligible (gated: HURRICANE/SNOWSTORM
//               always, STORM only once sustained >= STORM_PEAK_TICKS)
export const WEATHER_COAT_PLANS = Object.freeze({
  RAIN:      Object.freeze({ surface: "water",  rate: 0.08, flood: true }),
  STORM:     Object.freeze({ surface: "water",  rate: 0.14, flood: true, peak: true }),
  HURRICANE: Object.freeze({ surface: "water",  rate: 0.18, flood: true, peak: true }),
  WETFOG:    Object.freeze({ surface: "water",  rate: 0.05, flood: false }),
  SNOW:      Object.freeze({ surface: "snow",   rate: 0.10, flood: false }),
  SNOWSTORM: Object.freeze({ surface: "snow",   rate: 0.16, flood: false, peak: true }),
  PETALS:    Object.freeze({ surface: "petals", rate: 0.10, flood: false }),
  ASHFALL:   Object.freeze({ surface: "ash",    rate: 0.10, flood: false }),
  LAVARAIN:  Object.freeze({ surface: "scorch", rate: 0.12, flood: false }),
});

// Per-surface hash salts: different weathers coat slightly different slot
// subsets of the same world (visual variety, still deterministic per seed).
const SURFACE_SALT = Object.freeze({
  water: 0x0ca7e915, snow: 0x5c0b7a13, petals: 0x9e7ac511,
  ash: 0x6b4c0de2, scorch: 0x2c4a8e71,
});

// Tuning bounds (all pure integers / plain fractions — no wall clock).
export const COAT_SUSTAIN_TICKS = 2;    // consecutive ticks before a coat starts
export const COAT_MIN_STEP = 0.08;      // write quantization step (depth units)
export const COAT_TAKEOVER_RATE = 0.06; // new-surface starting depth over a foreign coat
export const COAT_CLEAR_DECAY = 0.07;   // depth lost per CLEAR tick (residual-quantized)
export const COAT_RADIUS_SLOTS = 4;     // candidate window: ±R slots around the focus slot
export const COAT_DENSITY_PPM = 550;    // part-per-thousand of window slots that receive coats
export const COAT_FLOOD_BONUS = 1.6;    // WATER-band rate multiplier under flood plans
export const COAT_FLOOD_DAMP = 0.65;    // dry-cell rate multiplier under flood plans
export const STORM_PEAK_TICKS = 25;     // sustained ticks before STORM counts as "peak"
export const STORM_DAMAGE_CHANCE = Object.freeze({ hurricane: 0.0055, storm: 0.0022, snowstorm: 0.0035 });
export const STORM_DAMAGE_COOLDOWN = 90;  // ticks between DAMAGE on the same slot
// worm#202 major-weather impact: a peak front's onset chips a bounded,
// hash-ranked cluster of undamaged structures around the focus — one
// consequential blow per event on top of the rare trickle.
export const PEAK_IMPACT_HURRICANE = 5; // structures chipped at HURRICANE onset
export const PEAK_IMPACT_SNOWSTORM = 4; // structures chipped at SNOWSTORM onset
export const PEAK_IMPACT_STORM = 3;     // structures chipped at sustained-STORM onset
const PEAK_IMPACT_SALT = 0x2b7f41d9;    // slot-ranking salt (positional variety)
const STORM_SALT = 0x5ea5d017;
export const MAX_COAT_APPENDS = 12;     // accumulation write budget per step
export const MAX_DECAY_APPENDS = 12;    // decay write budget per step
export const COAT_TRACK_CAP = 256;      // in-memory slot tracker bound (LRU)

const round2 = (v) => Math.round(v * 100) / 100;

/**
 * @typedef {object} LedgerLike
 * @property {(kind: string, sx: number, sy: number, data: any, opts?: any) => any} append
 * @property {() => any[]} [list] full log (seq order) — used to re-seed the tracker
 * @property {(seed: number, arch: any, sx: number, sy: number) => any} [slotState] resolved slot state
 */

/**
 * @typedef {object} WeatherStepContext
 * @property {number} seed world seed (geometry input, like every ledger read)
 * @property {string} [themeId] active theme — gates weather via weatherSupport
 * @property {string} weather requested weather id (game.env.weather)
 * @property {{x: number, y: number} | null} [focus] live focus cell (worm head); the coat window rides it
 * @property {any} [arch] resolved architecture spec (defaults to the default spec)
 * @property {any} [strata] theme ground strata (SANDBOX_SKINS[theme].groundY) for flood bands
 */

/**
 * @typedef {object} WeatherStepResult
 * @property {number} appended COAT/DAMAGE mutations written this step
 * @property {number} cleared decay writes (incl. depth-0 removal markers)
 * @property {number} damaged structural damage writes this step (worm#202
 *   onset burst + rare trickle; 0 on calm weather)
 * @property {string} weather theme-resolved weather the lane acted on
 * @property {number} sustained consecutive ticks of that weather
 */

/**
 * @typedef {object} WeatherCoatDriver
 * @property {(ctx: WeatherStepContext) => WeatherStepResult} step advance the lane one tick
 * @property {() => { tick: number, sustained: number, weather: string | null, tracked: number }} snapshot bounded state read (tests/HUD)
 */

/**
 * Create the weather lane driver. The driver owns only derived state (a slot
 * tracker + damage cooldowns); every mark it makes is a normal ledger
 * mutation, so persistence, capacity and resolution stay world-ledger.js's
 * contract. Fail-soft by construction: a missing/broken ledger degrades to a
 * no-op, never a throw into the game loop.
 * @param {{ ledger?: LedgerLike }} [opts]
 * @returns {WeatherCoatDriver}
 */
export function createWeatherCoatDriver(opts = {}) {
  const ledger = opts.ledger && typeof opts.ledger.append === "function" ? opts.ledger : null;
  /** @type {number | null} */ let seed = null;
  /** @type {string | null} */ let themeId = null;
  /** @type {string | null} */ let resolved = null;
  let sustained = 0;
  let tick = 0;
  /** @type {Map<string, {sx: number, sy: number, surface: string, depth: number, written: number}>} */
  const coats = new Map();
  /** @type {Map<string, number>} */
  const lastDamage = new Map();

  const key = (sx, sy) => sx + "," + sy;

  // Re-seed the tracker when the world identity changes: rebuild from the
  // persisted log (fold COAT writes in log order; depth-0 markers remove).
  function resync(nextSeed, nextTheme) {
    if (nextSeed === seed && nextTheme === themeId) return;
    const worldChanged = nextSeed !== seed;
    seed = nextSeed;
    themeId = nextTheme;
    sustained = 0;
    resolved = null;
    coats.clear();
    lastDamage.clear();
    if (!worldChanged || !ledger || typeof ledger.list !== "function") return;
    for (const m of ledger.list()) {
      if (!m || m.kind !== "COAT" || !m.data) continue;
      const d = Number.isFinite(m.data.depth) ? m.data.depth : 0;
      const k = key(m.sx, m.sy);
      if (d <= 0) coats.delete(k);
      else coats.set(k, { sx: m.sx, sy: m.sy, surface: m.data.surface, depth: d, written: d });
    }
  }

  /**
   * Deterministic candidate window: the (2R+1)² slots around the focus slot,
   * kept at COAT_DENSITY_PPM via a per-surface hash — a stable subset per
   * (seed, surface), scanned in (sy, sx) order so every write order is
   * reproducible.
   * @param {number} fsx focus slot column
   * @param {number} fsy focus slot row
   * @param {number} surface
   */
  function candidateSlots(fsx, fsy, surface) {
    const out = [];
    const salt = (SURFACE_SALT[surface] || 0) | 0;
    const R = COAT_RADIUS_SLOTS;
    for (let sy = fsy - R; sy <= fsy + R; sy++) {
      for (let sx = fsx - R; sx <= fsx + R; sx++) {
        if ((hashCell((seed | 0) ^ salt, sx, sy) % 1000) < COAT_DENSITY_PPM) out.push([sx, sy]);
      }
    }
    return out;
  }

  /**
   * Advance the lane one tick. Reads the resolved weather, then runs exactly
   * one lane: accumulation (a coat plan is active and sustained long enough),
   * decay (no plan — CLEAR and friends), plus the rare storm-damage draw for
   * peak plans.
   * @param {WeatherStepContext} ctx
   * @returns {WeatherStepResult}
   */
  function step(ctx) {
    const result = /** @type {WeatherStepResult} */ ({ appended: 0, cleared: 0, damaged: 0, weather: "", sustained: 0 });
    if (!ledger || !ctx) return result;
    resync(Number.isFinite(Number(ctx.seed)) ? (ctx.seed | 0) : 0, typeof ctx.themeId === "string" ? ctx.themeId : null);
    tick++;
    const want = typeof ctx.weather === "string" ? ctx.weather : "CLEAR";
    const next = resolveThemeWeather(themeId || "", want);
    if (next !== resolved) { resolved = next; sustained = 0; }
    sustained++;
    result.weather = resolved;
    result.sustained = sustained;

    const a = ctx.arch || defaultArchitecture();
    const S = a.slot;
    const focus = ctx.focus && Number.isFinite(ctx.focus.x) && Number.isFinite(ctx.focus.y)
      ? ctx.focus : { x: 0, y: 0 };
    const fsx = Math.floor(focus.x / S), fsy = Math.floor(focus.y / S);
    const plan = WEATHER_COAT_PLANS[resolved];

    if (plan && sustained >= COAT_SUSTAIN_TICKS) {
      // ---- accumulation: sustained weather deposits its surface ------------
      const strata = ctx.strata || null;
      for (const [sx, sy] of candidateSlots(fsx, fsy, plan.surface)) {
        if (result.appended >= MAX_COAT_APPENDS) break;
        const k = key(sx, sy);
        let cur = coats.get(k);
        if (!cur) {
          cur = { sx, sy, surface: plan.surface, depth: 0, written: 0 };
        } else if (cur.surface !== plan.surface) {
          // Foreign coat (e.g. snow under rain): the new surface takes over at
          // a slow start and grows from there — last-write-wins is the
          // ledger's one-surface-per-slot model.
          cur = { sx, sy, surface: plan.surface, depth: COAT_TAKEOVER_RATE, written: 0 };
        }
        let rate = plan.rate;
        if (plan.flood && strata) {
          // Puddles collect in the low cells: WATER-band slots flood at the
          // bonus rate, dry slots only read as damp surfaces.
          const cx = sx * S + (S >> 1), cy = sy * S + (S >> 1);
          rate *= bandAt(seed | 0, cx, cy, strata) === BAND.WATER ? COAT_FLOOD_BONUS : COAT_FLOOD_DAMP;
        }
        cur.depth = Math.min(1, cur.depth + rate);
        coats.delete(k); coats.set(k, cur); // LRU touch
        if (cur.written <= 0 || cur.depth - cur.written >= COAT_MIN_STEP) {
          const d = round2(cur.depth);
          const m = ledger.append("COAT", sx, sy, { surface: cur.surface, depth: d }, { seed: seed | 0, t: tick });
          if (m) { cur.written = d; result.appended++; }
        }
      }
    } else if (!plan) {
      // ---- decay: fair weather recedes every coating back to clean ground ---
      for (const [k, cur] of Array.from(coats.entries())) {
        if (result.cleared >= MAX_DECAY_APPENDS) break;
        cur.depth = Math.max(0, cur.depth - COAT_CLEAR_DECAY);
        if (cur.depth <= 0) {
          // Depth-0 removal marker: the fold clears the slot's surface; the
          // tracker forgets the slot (the log entry stays as history).
          if (cur.written > 0) {
            const m = ledger.append("COAT", cur.sx, cur.sy, { surface: cur.surface, depth: 0 }, { seed: seed | 0, t: tick });
            if (m) result.cleared++;
          }
          coats.delete(k);
          continue;
        }
        if (cur.written - cur.depth >= COAT_MIN_STEP) {
          const d = round2(cur.depth);
          const m = ledger.append("COAT", cur.sx, cur.sy, { surface: cur.surface, depth: d }, { seed: seed | 0, t: tick });
          if (m) { cur.written = d; result.cleared++; }
        }
      }
    }

    // ---- structural damage: onset burst + rare trickle on peak plans -------
    if (plan && plan.peak && typeof ledger.slotState === "function") {
      // worm#202 major-weather impact: the first tick of a peak weather chips
      // a bounded, hash-ranked cluster of undamaged structures around the
      // focus — one consequential blow per event instead of trickle only.
      if (sustained === 1) {
        const budget = resolved === "HURRICANE" ? PEAK_IMPACT_HURRICANE
          : resolved === "SNOWSTORM" ? PEAK_IMPACT_SNOWSTORM
          : PEAK_IMPACT_STORM;
        const eligible = [];
        for (const [sx, sy] of candidateSlots(fsx, fsy, plan.surface)) {
          const k = key(sx, sy);
          const last = lastDamage.get(k);
          if (last !== undefined && tick - last < STORM_DAMAGE_COOLDOWN) continue;
          // Authored downtown cores stay immune (placedAt wins the read);
          // already-damaged slots wait for the REPAIR lane instead.
          const cx = sx * S + (S >> 1), cy = sy * S + (S >> 1);
          if (placedAt(a, cx, cy)) continue;
          const st = ledger.slotState(seed | 0, a, sx, sy);
          if (!st || !st.structure || st.damaged) continue;
          eligible.push({ sx, sy, rank: hashCell((seed | 0) ^ PEAK_IMPACT_SALT, sx, sy) });
        }
        eligible.sort((p, q) => p.rank - q.rank); // stable; ties keep scan order
        for (const e of eligible.slice(0, budget)) {
          const m = ledger.append("DAMAGE", e.sx, e.sy, { amount: 1 }, { seed: seed | 0, t: tick });
          if (m) {
            lastDamage.set(key(e.sx, e.sy), tick);
            result.damaged++;
            result.appended++;
          }
        }
      }
      // Rare trickle while the peak sustains: HURRICANE/SNOWSTORM always
      // eligible, STORM once sustained past its peak threshold.
      const chance = resolved === "HURRICANE" ? STORM_DAMAGE_CHANCE.hurricane
        : resolved === "SNOWSTORM" ? STORM_DAMAGE_CHANCE.snowstorm
        : sustained >= STORM_PEAK_TICKS ? STORM_DAMAGE_CHANCE.storm : 0;
      if (chance > 0) {
        const roll = hashCell((seed | 0) ^ STORM_SALT, tick, 0x51a2) / 4294967296;
        if (roll < chance) {
          for (const [sx, sy] of candidateSlots(fsx, fsy, plan.surface)) {
            const k = key(sx, sy);
            const last = lastDamage.get(k);
            if (last !== undefined && tick - last < STORM_DAMAGE_COOLDOWN) continue;
            // Authored downtown cores stay immune (placedAt wins the read);
            // empty slots fold to a no-op anyway — only live structures count.
            const cx = sx * S + (S >> 1), cy = sy * S + (S >> 1);
            if (placedAt(a, cx, cy)) continue;
            const st = ledger.slotState(seed | 0, a, sx, sy);
            if (!st || !st.structure) continue;
            const m = ledger.append("DAMAGE", sx, sy, { amount: 1 }, { seed: seed | 0, t: tick });
            if (m) { lastDamage.set(k, tick); result.damaged = 1; result.appended++; }
            break;
          }
        }
      }
    }

    // Tracker bound: evict oldest-touched slots past the cap (their ledger
    // entries persist until the ledger's own capacity evicts them).
    while (coats.size > COAT_TRACK_CAP) {
      const oldest = coats.keys().next().value;
      if (oldest === undefined) break;
      coats.delete(oldest);
    }
    return result;
  }

  function snapshot() {
    return { tick, sustained, weather: resolved, tracked: coats.size };
  }

  return { step, snapshot };
}
