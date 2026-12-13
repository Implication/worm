// CYBER blizzard power-grid failure (worm#219): the pure, testable core of
// the progressive electrical blackout that freezing weather drives through
// CYBER's grid during SNOWSTORM. The EERIE broken-city pass (rigs/
// citylife.js) kills the grid instantly at a fixed dead ratio; the blizzard
// instead rides a STORM SEVERITY curve: cold builds over BG_RAMP_S seconds,
// circuits drop out progressively as severity crosses each circuit's
// dropout threshold (brownout flicker → hard cut at the cold peak), and
// when the storm clears the grid recovers on a staggered restore ramp over
// BG_RECOVER_S seconds back to the exact baseline.
//
// DETERMINISM CONTRACT (same shape as debris-physics.js / weather-coats.js):
// no Math.random, no Date.now, no wall clock. Every draw rides the injected
// splitmix64 stream (rng.js createRng); reset() rewinds to the seed state;
// digest() fingerprints the full live state so two runs over the same seed
// + step sequence are provably identical. step(dt) is a pure function of
// (grid state, dt).
//
// CIRCUIT MODEL: a circuit is any independently-switchable electrical
// surface — a window instance, a neon-sign material, a hazard strobe, a
// streetlamp material. The binding (citylife.js) maps its surfaces onto
// circuit indices; this module only knows counts. Each circuit carries a
// seeded dropout threshold dropAt ∈ [BG_DROP_MIN, BG_DROP_MAX] so the
// failure front sweeps the city instead of dying all at once.
//
// Zero-allocation hot path: circuits live in preallocated typed arrays
// (BG_MAX_CIRCUITS hard cap); gain() is a pure read; step() mutates in
// place and never allocates.

import { createRng } from "./rng.js";

// ---- tuning bounds ---------------------------------------------------------
export const BG_MAX_CIRCUITS = 8192;  // hard circuit cap (windows+signs+lamps)
export const BG_RAMP_S = 18;          // s from storm arrival to cold peak (severity 1)
export const BG_RECOVER_S = 10;       // s from storm clearing toward full restore
export const BG_DROP_MIN = 0.08;      // first circuit dies very early in the cold
export const BG_DROP_MAX = 0.98;      // last circuit only dies at the deep peak
export const BG_HYSTERESIS = 0.06;    // severity must fall this far below dropAt to restore
export const BG_CUT_MARGIN = 0.12;    // severity this far above dropAt forces a hard cut
export const BG_OFF_GAIN = 0.02;      // dead filament glow (never a pure 0 — reads dead, not missing)
export const BG_RESTORE_CAP_S = 1.9;  // max staggered restore timer (digest/curve reference)

// Storm lifecycle phases.
export const BG_PHASE_IDLE = 0, BG_PHASE_RAISING = 1, BG_PHASE_RECOVERING = 2;
// Per-circuit states.
export const BG_ON = 0, BG_FLICKER = 1, BG_OFF = 2, BG_RESTORE = 3;

const clampNum = (v, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
};

/**
 * @typedef {object} BlizzardGrid
 * @property {(count: number) => number} ensureCircuits size the circuit space (idempotent)
 * @property {() => void} stormStart begin the cold ramp (front arrival)
 * @property {(recoverFrom?: number) => void} stormEnd begin recovery from the current severity
 * @property {() => boolean} active true while raising or recovering
 * @property {(dt: number) => void} step advance one frame (pure over grid state)
 * @property {(i: number, tick: number) => number} gain brightness multiplier for circuit i
 * @property {() => number} severity current storm severity 0..1
 * @property {() => number} offFraction share of circuits fully dark
 * @property {() => {phase: number, severity: number, circuits: number, on: number, flicker: number, off: number, restore: number}} snapshot
 * @property {() => number} digest deterministic state fingerprint
 * @property {() => void} reset rewind to the seeded all-ON idle state
 */

/**
 * Create the progressive blizzard grid.
 * @param {{ seed?: number }} [opts]
 * @returns {BlizzardGrid}
 */
export function createBlizzardGrid(opts = {}) {
  const seed = Number.isFinite(Number(opts.seed)) ? (Number(opts.seed) | 0) : 0;
  const rng = createRng(seed);
  const seedState = rng.state(); // reset() rewinds the stream to this

  const dropAt = new Float32Array(BG_MAX_CIRCUITS);
  const state = new Uint8Array(BG_MAX_CIRCUITS);
  const timer = new Float32Array(BG_MAX_CIRCUITS);
  let n = 0;
  let phase = BG_PHASE_IDLE;
  let severity = 0;
  let age = 0;
  let recoverFrom = 0;

  // Size the circuit space. New circuits get their seeded dropout threshold
  // on first sight; shrinking just lowers the read window (stale slots are
  // never read, and a later re-grow re-rolls — the stream never rewinds
  // mid-life, so replays stay identical).
  function ensureCircuits(count) {
    const c = clampNum(count, 0, BG_MAX_CIRCUITS) | 0;
    if (c <= n) return n;
    for (let i = n; i < c; i++) {
      dropAt[i] = BG_DROP_MIN + rng.next() * (BG_DROP_MAX - BG_DROP_MIN);
      state[i] = BG_ON;
      timer[i] = 0;
    }
    n = c;
    return n;
  }

  function stormStart() {
    phase = BG_PHASE_RAISING;
    age = 0;
  }

  // Recovery eases from wherever the storm was cut short (defaults to the
  // current severity). Called on front departure.
  function stormEnd(recoverFromOverride) {
    if (phase === BG_PHASE_IDLE) return;
    recoverFrom = clampNum(recoverFromOverride === undefined ? severity : recoverFromOverride, 0, 1);
    if (recoverFrom <= 0) {
      // Nothing to recover — snap home so the binding's restore edge fires.
      phase = BG_PHASE_IDLE;
      severity = 0;
      for (let i = 0; i < n; i++) { state[i] = BG_ON; timer[i] = 0; }
      return;
    }
    phase = BG_PHASE_RECOVERING;
    age = 0;
  }

  function active() { return phase !== BG_PHASE_IDLE; }

  // Flicker duration shrinks as the cold deepens: early brownout sputters
  // hang (0.5–2.2 s), near-peak cuts are quick stutters before the dark.
  function flickerDur() {
    const tight = Math.min(1.6, severity * 1.6);
    return 0.5 + rng.next() * Math.max(0.1, 2.2 - tight);
  }

  function step(dt) {
    const h = Number(dt);
    if (!Number.isFinite(h) || h <= 0) return;

    if (phase === BG_PHASE_RAISING) {
      age += h;
      const t = Math.min(1, age / BG_RAMP_S);
      severity = t * t * (3 - 2 * t); // smoothstep: slow cold onset, accelerating failure
    } else if (phase === BG_PHASE_RECOVERING) {
      age += h;
      severity = Math.max(0, recoverFrom * (1 - age / BG_RECOVER_S));
    }

    const s = severity;
    for (let i = 0; i < n; i++) {
      const d = dropAt[i];
      let st = state[i];
      if (st === BG_ON) {
        if (s >= d) { st = BG_FLICKER; timer[i] = flickerDur(); }
      } else if (st === BG_FLICKER) {
        if (s >= d + BG_CUT_MARGIN) { st = BG_OFF; timer[i] = 0; }
        else {
          timer[i] -= h;
          if (timer[i] <= 0) st = s >= d ? BG_OFF : BG_ON;
        }
      } else if (st === BG_OFF) {
        if (s < d - BG_HYSTERESIS) { st = BG_RESTORE; timer[i] = 0.3 + rng.next() * (BG_RESTORE_CAP_S - 0.3); }
      } else { // BG_RESTORE
        timer[i] -= h;
        if (timer[i] <= 0) st = s >= d - BG_HYSTERESIS ? BG_OFF : BG_ON;
      }
      state[i] = st;
    }

    // Recovery completes when the severity is home AND every circuit is
    // back ON (restore timers run out on their own stagger).
    if (phase === BG_PHASE_RECOVERING && severity <= 0) {
      let allOn = true;
      for (let i = 0; i < n; i++) if (state[i] !== BG_ON) { allOn = false; break; }
      if (allOn) phase = BG_PHASE_IDLE;
    }
  }

  // Brightness multiplier for circuit i at render tick `ts` (ms). Stepped
  // hashes only — never a smooth sine (the EERIE "no rhythmic blinking"
  // rule carries over: neighbours must not pulse in lockstep).
  function gain(i, ts) {
    if (i < 0 || i >= n) return 1;
    const st = state[i];
    if (st === BG_ON) return 1;
    if (st === BG_OFF) return BG_OFF_GAIN;
    if (st === BG_RESTORE) {
      const k = 1 - Math.max(0, Math.min(BG_RESTORE_CAP_S, timer[i])) / BG_RESTORE_CAP_S;
      const q = ((ts * 0.0015 + i * 7) | 0) & 3;
      return 0.40 + 0.10 * q + k * 0.30; // slow stepped warm-up (< 2 Hz, photosensitive-safe)
    }
    // FLICKER: slow, gentle power sag turning off (< 2 Hz, never a rapid strobe).
    const q = ((ts * 0.0018 + i * 29) | 0) & 3;
    return q === 0 ? 0.65 : q === 1 ? 0.28 : q === 2 ? 0.45 : 0.12;
  }

  function offFraction() {
    if (n === 0) return 0;
    let off = 0;
    for (let i = 0; i < n; i++) if (state[i] === BG_OFF) off++;
    return off / n;
  }

  function snapshot() {
    let on = 0, flicker = 0, off = 0, restore = 0;
    for (let i = 0; i < n; i++) {
      const st = state[i];
      if (st === BG_ON) on++;
      else if (st === BG_FLICKER) flicker++;
      else if (st === BG_OFF) off++;
      else restore++;
    }
    return { phase, severity, circuits: n, on, flicker, off, restore };
  }

  // FNV-1a over the quantized live state (phase, severity, per-circuit
  // state + threshold). Two grids over the same seed + call sequence must
  // produce identical digests — the replay/test hook.
  function digest() {
    let h = 0x811c9dc5;
    const mix = (v) => {
      const q = Math.round(v * 1000) | 0;
      h ^= q & 0xff; h = Math.imul(h, 0x01000193);
      h ^= (q >>> 8) & 0xff; h = Math.imul(h, 0x01000193);
      h ^= (q >>> 16) & 0xff; h = Math.imul(h, 0x01000193);
    };
    mix(phase); mix(severity); mix(n);
    for (let i = 0; i < n; i++) { mix(state[i]); mix(dropAt[i]); mix(timer[i]); }
    return h >>> 0;
  }

  function reset() {
    state.fill(0); timer.fill(0); dropAt.fill(0);
    n = 0; phase = BG_PHASE_IDLE; severity = 0; age = 0; recoverFrom = 0;
    rng.restore(seedState);
  }

  function severityNow() { return severity; }

  return { ensureCircuits, stormStart, stormEnd, active, step, gain, offFraction, severity: severityNow, snapshot, digest, reset };
}
