// Multi-worm ecosystem (issue #67). Pure population simulation for sandbox
// mode: one NPC worm per species coexists with the player worm in the same
// world, sharing the same deterministic terrain and the same fruit field.
//
// Design notes:
//   - Movement cadence: each worm carries a fractional accumulator (acc +=
//     species.speedMul per tick; each whole unit = one cell step), so the
//     Greedy Sprinter (1.35) visibly outruns the Cautious (0.6) on the same
//     tick clock without any per-worm timers.
//   - Decision policy: species.policy weights score the 3 legal directions
//     (no reversal) — food pull 1/(1+manhattan-dist) to the species' target,
//     matter avoidance for blocked/adjacent-blocked cells, a glitch-hunt bonus
//     (Apex only: blocked cells ARE phase-through matter in sandbox terrain),
//     a hard containment preference inside BAND of the focus, and a seeded
//     wander jitter. Strict `>` comparison over directions 0..3 keeps ties
//     deterministic.
//   - Containment: worms roam a Chebyshev BAND around the player's head
//     (the roaming focus). Past it they re-home to a fresh ring position —
//     relocation, not death, so the population stays observable.
//   - Mortality: self-collision only (the same rule the player worm follows
//     in sandbox — phase-zone cells are passable). Death respawns the worm
//     at START_LEN on the next tick; eaten/deaths counters feed the #9
//     telemetry bridge (per-species apples/sec).
//   - Determinism: everything runs off the eco's own seeded RNG; no
//     Date/Math.random. Same seed + same ctx timeline ⇒ identical histories.
//   - NPC worms phase through each other (spectral population): only
//     self-collision kills. Documented tradeoff — avoids O(n²) collision and
//     keeps the player's run uninterrupted.

import { DIRS } from "./data.js";
import { SPECIES_BY_ID, SPECIES_IDS } from "./species.js";

const START_LEN = 4;
const BAND = 40;              // Chebyshev containment radius around focus
const SPAWN_RING_MIN = 5;     // spawn/re-home ring around focus
const SPAWN_RING_MAX = 14;
const FAR_TARGET_MAX = 16;    // scavenger "farthest" is clamped to this radius
const CONTAINMENT_PENALTY = 3; // direction score penalty past the band

// mulberry32 (kept local — ecosystem.js stays dependency-free beyond data/species).
function mulberry32(seed) {
  let a = (seed | 0) >>> 0 || 0x9e3779b9;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cheb(a, b) {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

function manhattan(a, b) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

/** Direction index pointing from `from` toward `to` (dominant axis). */
function dirToward(from, to) {
  const dx = to.x - from.x, dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 0 : 2;
  return dy >= 0 ? 1 : 3;
}

/** Deterministic ring position around focus; retries on blocked cells. */
function ringSpot(rng, focus, blocked) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const ang = rng() * Math.PI * 2;
    const r = SPAWN_RING_MIN + rng() * (SPAWN_RING_MAX - SPAWN_RING_MIN);
    const x = Math.round(focus.x + Math.cos(ang) * r);
    const y = Math.round(focus.y + Math.sin(ang) * r);
    if (!blocked || !blocked(x, y)) return { x, y };
  }
  return { x: focus.x + SPAWN_RING_MIN, y: focus.y };
}

/**
 * @typedef {Object} EcoWorm
 * @property {number} id
 * @property {string} species
 * @property {string} color
 * @property {string} brainVariant
 * @property {{x:number,y:number}[]} segments
 * @property {number} dirIdx
 * @property {number} acc        fractional movement accumulator
 * @property {boolean} alive
 * @property {number} eaten      fruit consumed (telemetry, #9 bridge)
 * @property {number} deaths
 */

/**
 * @typedef {Object} Ecosystem
 * @property {EcoWorm[]} worms
 * @property {number} tick
 * @property {number} seed
 * @property {number} startedAt
 * @property {number} lastNowMs
 * @property {() => number} rng
 */

/**
 * Create the population: one worm per species (registry order), spawned on a
 * seeded ring around the focus.
 * @param {{ seed?: number, focus?: {x:number,y:number}, rng?: () => number, speciesIds?: string[] }} [opts]
 * @returns {Ecosystem}
 */
function createEcosystem(opts = {}) {
  const seed = Number.isFinite(opts.seed) ? (opts.seed | 0) : 7;
  const rng = opts.rng || mulberry32(seed ^ 0xe905ec);
  const focus = opts.focus || { x: 0, y: 0 };
  const ids = opts.speciesIds || SPECIES_IDS;
  /** @type {EcoWorm[]} */
  const worms = [];
  ids.forEach((id, i) => {
    const sp = SPECIES_BY_ID[id];
    if (!sp) return;
    const head = ringSpot(rng, focus, null);
    const dir = dirToward(head, focus);
    // Body trails opposite the heading (behind the head, toward spawn ring).
    const back = (dir + 2) % 4;
    const segments = [{ x: head.x, y: head.y }];
    for (let s = 1; s < START_LEN; s++) {
      const prev = segments[segments.length - 1];
      segments.push({ x: prev.x + DIRS[back].x, y: prev.y + DIRS[back].y });
    }
    worms.push({
      id: i, species: id, color: sp.color, brainVariant: sp.brainVariant,
      segments, dirIdx: dir, acc: 0, alive: true, eaten: 0, deaths: 0,
    });
  });
  return { worms, tick: 0, seed, startedAt: 0, lastNowMs: 0, rng };
}

/** Respawn/re-home a dead or stray worm at START_LEN near the focus. */
function rehome(worm, eco, focus, blocked) {
  const head = ringSpot(eco.rng, focus, blocked);
  const dir = dirToward(head, focus);
  const back = (dir + 2) % 4;
  const segments = [{ x: head.x, y: head.y }];
  for (let s = 1; s < START_LEN; s++) {
    const prev = segments[segments.length - 1];
    segments.push({ x: prev.x + DIRS[back].x, y: prev.y + DIRS[back].y });
  }
  worm.segments = segments;
  worm.dirIdx = dir;
  worm.acc = 0;
  worm.alive = true;
}

/**
 * Score the 3 legal directions for one worm. Pure given (worm, ctx).
 * @param {EcoWorm} worm
 * @param {{ foods: {x:number,y:number}[], focus: {x:number,y:number}, blocked?: (x:number,y:number)=>boolean, rng: () => number }} ctx
 */
function chooseDir(worm, ctx) {
  const sp = SPECIES_BY_ID[worm.species];
  const pol = sp.policy;
  const head = worm.segments[0];

  // Target selection: nearest fruit, or (scavenger) the farthest in reach.
  let target = null;
  if (ctx.foods.length) {
    if (pol.target === "farthest") {
      let bestD = -1;
      for (const f of ctx.foods) {
        const d = manhattan(head, f);
        if (d <= FAR_TARGET_MAX && d > bestD) { bestD = d; target = f; }
      }
      if (!target) target = ctx.foods[0]; // nothing in reach ⇒ nearest-ish fallback
    } else {
      let bestD = Infinity;
      for (const f of ctx.foods) {
        const d = manhattan(head, f);
        if (d < bestD) { bestD = d; target = f; }
      }
    }
  }

  let best = -1, bestScore = -Infinity;
  for (let d = 0; d < 4; d++) {
    if (d === (worm.dirIdx + 2) % 4) continue; // no reversal (same rule as the player)
    const nx = head.x + DIRS[d].x, ny = head.y + DIRS[d].y;
    let score = 0;
    if (target) score += pol.food / (1 + manhattan({ x: nx, y: ny }, target));
    const blockedHere = ctx.blocked ? !!ctx.blocked(nx, ny) : false;
    if (blockedHere) score -= pol.safe;
    else {
      // Adjacent-matter penalty: cautious worms keep a wider berth.
      let adj = 0;
      for (const v of DIRS) if (ctx.blocked && ctx.blocked(nx + v.x, ny + v.y)) adj++;
      score -= pol.safe * 0.25 * adj;
    }
    if (blockedHere) score += pol.glitch; // Apex hunts phase-zone matter
    if (cheb({ x: nx, y: ny }, ctx.focus) > BAND) score -= CONTAINMENT_PENALTY;
    score += pol.wander * ctx.rng();
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best === -1 ? (worm.dirIdx + 1) % 4 : best;
}

/**
 * Advance the population one tick.
 * @param {Ecosystem} eco
 * @param {{ foods: {x:number,y:number}[], focus: {x:number,y:number}, blocked?: (x:number,y:number)=>boolean, onEat?: (worm: EcoWorm, foodIndex: number) => void, nowMs?: number }} ctx
 */
function stepEcosystem(eco, ctx) {
  eco.tick++;
  if (Number.isFinite(ctx.nowMs)) eco.lastNowMs = ctx.nowMs;
  // Telemetry clock: first step anchors the elapsed window (apples/sec).
  if (!eco.startedAt && Number.isFinite(ctx.nowMs)) eco.startedAt = ctx.nowMs;
  const stepCtx = { foods: ctx.foods, focus: ctx.focus, blocked: ctx.blocked, rng: eco.rng };
  for (const worm of eco.worms) {
    const sp = SPECIES_BY_ID[worm.species];
    if (!worm.alive) { rehome(worm, eco, ctx.focus, ctx.blocked); continue; }
    // Stray containment check even without a move (teleported focus cases).
    if (cheb(worm.segments[0], ctx.focus) > BAND + 8) { rehome(worm, eco, ctx.focus, ctx.blocked); continue; }
    worm.acc += sp.speedMul;
    let guard = 0;
    while (worm.acc >= 1 && worm.alive && guard++ < 4) {
      worm.acc -= 1;
      const dir = chooseDir(worm, stepCtx);
      worm.dirIdx = dir;
      const head = worm.segments[0];
      const nx = head.x + DIRS[dir].x, ny = head.y + DIRS[dir].y;
      // Self-collision: head into own body (tail tip excluded — it vacates).
      let hitSelf = false;
      for (let i = 1; i < worm.segments.length - 1; i++) {
        if (worm.segments[i].x === nx && worm.segments[i].y === ny) { hitSelf = true; break; }
      }
      if (hitSelf) {
        worm.alive = false;
        worm.deaths++;
        break;
      }
      worm.segments.unshift({ x: nx, y: ny });
      // Eat: first fruit on the destination cell (synchronous callback so a
      // later worm in the same tick sees the updated field).
      let ate = false;
      for (let i = 0; i < ctx.foods.length; i++) {
        if (ctx.foods[i].x === nx && ctx.foods[i].y === ny) {
          if (ctx.onEat) ctx.onEat(worm, i);
          worm.eaten++;
          ate = true;
          break;
        }
      }
      // Growth: eating keeps the new segment (up to the species cap);
      // otherwise the tail pops to hold length. The cap check also repairs an
      // oversized worm defensively — normal play never exceeds maxLen.
      if (ate && worm.segments.length <= sp.maxLen) {
        // grown by one — keep the segment
      } else {
        worm.segments.pop();
        while (worm.segments.length > sp.maxLen) worm.segments.pop();
      }
    }
  }
}

/**
 * Per-species telemetry for the #9 A/B bridge: population, alive, eaten,
 * deaths and apples/sec (elapsed = lastNowMs - startedAt, caller-provided).
 */
function ecosystemTelemetry(eco) {
  const elapsedSec = Math.max(1, (eco.lastNowMs - eco.startedAt) / 1000);
  /** @type {Record<string, {population:number, alive:number, eaten:number, deaths:number, applesPerSec:number, brainVariant:string}>} */
  const out = {};
  for (const worm of eco.worms) {
    const sp = SPECIES_BY_ID[worm.species];
    const row = out[worm.species] || (out[worm.species] = {
      population: 0, alive: 0, eaten: 0, deaths: 0, applesPerSec: 0, brainVariant: sp.brainVariant,
    });
    row.population++;
    if (worm.alive) row.alive++;
    row.eaten += worm.eaten;
    row.deaths += worm.deaths;
  }
  for (const row of Object.values(out)) row.applesPerSec = Math.round((row.eaten / elapsedSec) * 1000) / 1000;
  return out;
}

/** Compact summary for debug hooks / HUD probes. */
function ecosystemSummary(eco) {
  return {
    seed: eco.seed,
    tick: eco.tick,
    worms: eco.worms.map((w) => ({
      species: w.species, alive: w.alive, len: w.segments.length,
      head: { x: w.segments[0].x, y: w.segments[0].y }, eaten: w.eaten, deaths: w.deaths,
    })),
  };
}

export {
  createEcosystem, stepEcosystem, ecosystemTelemetry, ecosystemSummary,
  chooseDir, rehome, START_LEN, BAND,
};