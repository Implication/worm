// Stuck guard (worm#45): anti-wedge detection + escape for AI-driven runs,
// plus stuck-episode capture for the training corpus.
//
// The wedge: the neural pilot is stateless — it cannot see "I have been
// circling for 40 ticks". Under the v1 sensor contract (sandbox, PR #43)
// phaseable terrain read as danger while movement phased through it, so the
// pilot's avoidance reflexes fought the phase-through reality and the worm
// oscillated/circles: net displacement ≈ 0, fruit never eaten, score stalls —
// the run only recovers via a manual reset (or, in manual mode, a game-over).
// LLM chaos turns amplify the oscillation. worm#64's v2 sensor split (lethal-
// only danger + its own phase channel) removes the terrain-friction half of
// the wedge; the guard remains the safety net for the stateless remainder.
//
// This module is the external escape hatch the issue asks for: it tracks the
// progress signals by name (ticks since last fruit, head displacement over a
// window, and — since worm#58 — exact state recurrence), forces the
// most-open heading when any crosses its threshold, holds it until progress
// resumes, and records every stuck episode (sensors, trajectory, escape
// headings, resolution) as JSONL corpus data so a future autopilot retrain
// can learn to break out on its own.
//
// worm#58 upgrade: a fixed 64-slot state-recurrence ring hashes
// (head.x, head.y, dirIdx) every tick; when the exact state has been seen
// recurRepeat× within the ring without fruit in between, the run counts as
// wedged immediately. That catches wide rectangular circuits whose perimeter
// doesn't divide dispWindow — the displacement window reads their net
// movement as healthy while the worm laps the same loop (issue #58).
//
// Pure module: no DOM at import time (localStorage is feature-detected and
// quota-guarded), no Math.random — headless repro via __stepWorm(n) stays
// deterministic. Unit tests: ui/test/stuck-guard.test.mjs.
import { DIRS } from "./data.js";
import { storageKey } from "./preview-base.js";

/** @typedef {{ x: number, y: number }} Pt */
/** @typedef {(head: Pt, dir: number, steps: number) => boolean} BlockedFn */
/** @typedef {(head: Pt, dir: number) => number} AreaFn */

/**
 * Detection + escape tunables.
 *
 * Tick-based, NOT wall-clock: `__stepWorm(n)` drives steps without real time
 * passing, so thresholds must be deterministic for headless repro. At the
 * default TURBO cadence (52 ms/tick) 110 ticks ≈ 5.7 s; the worst-case fruit
 * traversal of the 22×16 arena is ~36 cells, so 110 ticks is ~3× any
 * legitimate forage trip. The displacement window catches circles/oscillation
 * (a period-4 loop has zero net displacement over any window that is a
 * multiple of 4); the fruit clock is the backstop for slow spirals whose
 * window displacement still drifts.
 */
const STUCK_DEFAULTS = {
  /** ticks without fruit before the run counts as wedged */
  fruitTicks: 110,
  /** displacement window, in ticks */
  dispWindow: 40,
  /** net head displacement (Manhattan) below this over the window = wedged */
  dispThreshold: 4,
  /** how long an escape heading is held, in ticks */
  escapeTicks: 14,
  /** ticks the driver keeps agency between escape attempts */
  escapeCooldown: 10,
  /** open-space scan depth when choosing the escape heading */
  maxRun: 6,
  /** worm#58: state-recurrence ring size in ticks (fixed-size per the issue) */
  recurWindow: 64,
  /** worm#58: how many times the exact (x, y, dir) state must appear within
   *  the ring to count as a wedge (2 = one exact repeat without eating
   *  fruit in between) */
  recurRepeat: 2,
};

// Trajectory sampling for the corpus: one head sample every TRAJ_STRIDE
// ticks, capped at TRAJ_CAP samples (~240 ticks of wedge geometry — enough to
// see the oscillation period and the trap shape without unbounded records).
const TRAJ_STRIDE = 6;
const TRAJ_CAP = 40;

/** Episodes kept in the corpus buffer / localStorage (oldest dropped). */
const CORPUS_CAP = 64;
const CORPUS_KEY = "worm-stuck-corpus-v1";

function manhattan(a, b) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

// worm#58: deterministic 32-bit mix of (x, y, dirIdx) for the state-recurrence
// ring. Integer-only (Math.imul / >>>), so headless repro stays engine-stable.
// A hash collision (~64²/2³² per window, in principle) costs one unnecessary
// escape — never a wrong kill — so the fixed-size ring stays exact enough.
function hashState(x, y, dirIdx) {
  let h = Math.imul(x | 0, 0x27d4eb2f) ^ Math.imul(y | 0, 0x9e3779b1) ^ Math.imul(dirIdx | 0, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 13), 0x85ebca6b);
  return (h ^ (h >>> 16)) >>> 0;
}

// Consecutive open cells ahead in `dir` (0..maxRun); 0 means the very first
// cell is blocked. The escape heading is the candidate with the most open
// space (the issue's sanctioned heuristic); ties break deterministically.
function openSpace(head, dir, blocked, maxRun) {
  let score = 0;
  while (score < maxRun && !blocked(head, dir, score + 1)) score++;
  return score;
}

// worm#58 scoring weights, strictly ordered: an immediately lethal cell
// dominates everything (LETHAL_PENALTY), fruit alignment dominates open
// space (FRUIT_WEIGHT 100 > maxRun 6 and > the game's flood-fill cap 48), so
// escape steers at the nearest fruit among safe candidates — straight through
// phaseable matter, which the lethal-only `blocked` probe reads as open — and
// uses open area only to break alignment ties.
const LETHAL_PENALTY = 1000;
const FRUIT_WEIGHT = 100;

// Escape candidates: right turn, left turn, straight — NEVER the reversal
// (dir+2): the cell opposite the heading is body[1], so reversing is always
// fatal. First max wins in this fixed order (deterministic, no RNG).
//
// `target` (nearest fruit) and `area` (bounded self-body flood-fill score,
// higher = more open) are optional worm#58 inputs; without them the score
// degenerates to the legacy open-space scan, behavior-identical.
function pickEscapeDir(head, dirIdx, blocked, maxRun, target, areaFn) {
  const candidates = [(dirIdx + 1) % 4, (dirIdx + 3) % 4, dirIdx];
  let best = candidates[0];
  let bestScore = -Infinity;
  for (const d of candidates) {
    let score = 0;
    if (blocked(head, d, 1)) score -= LETHAL_PENALTY;
    if (target) {
      const np = { x: head.x + DIRS[d].x, y: head.y + DIRS[d].y };
      score += (manhattan(head, target) - manhattan(np, target)) * FRUIT_WEIGHT;
    }
    score += areaFn ? areaFn(head, d) : openSpace(head, d, blocked, maxRun);
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

// ---- Corpus store (module singleton) --------------------------------------
// Episodes live in memory and mirror to localStorage (feature-detected,
// quota-guarded — private mode degrades to in-memory only) so a capture
// session survives reloads. `window.__stuckCorpus()` exports JSONL.
const corpusStore = { episodes: /** @type {any[]} */ ([]), loaded: false };

function loadCorpus() {
  if (corpusStore.loaded) return;
  corpusStore.loaded = true;
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(storageKey(CORPUS_KEY));
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) corpusStore.episodes = arr.slice(-CORPUS_CAP);
      }
    }
  } catch (e) { /* private mode / corrupt blob — start fresh */ }
}

function saveCorpus() {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(storageKey(CORPUS_KEY), JSON.stringify(corpusStore.episodes));
    }
  } catch (e) { /* quota / private mode — in-memory only */ }
}

function addEpisode(ep) {
  loadCorpus();
  corpusStore.episodes.push(ep);
  while (corpusStore.episodes.length > CORPUS_CAP) corpusStore.episodes.shift();
  saveCorpus();
}

/** JSONL export: one episode per line (see train/stuck-corpus.md). */
function corpusJSONL() {
  loadCorpus();
  const lines = corpusStore.episodes.map((e) => JSON.stringify(e));
  return lines.length ? lines.join("\n") + "\n" : "";
}

function corpusSize() {
  loadCorpus();
  return corpusStore.episodes.length;
}

function clearCorpus() {
  corpusStore.episodes = [];
  corpusStore.loaded = true;
  saveCorpus();
}

/**
 * @typedef {object} StuckGuard
 * @property {(input: { head: Pt, dirIdx: number, sensors: number[] | null, blocked: BlockedFn, target?: Pt | null, area?: AreaFn | null }) => { dir: number | null, stuck: boolean, escaping: boolean, trigger: string | null }} tick
 *   One game step, called BEFORE movement after the driver chose a heading.
 *   `blocked` must report LETHAL matter only (worm#58: phaseable terrain is
 *   move-through, so escape probes read it as open). `target` (nearest fruit)
 *   and `area` (bounded flood-fill open-area score) enable phase-aware escape
 *   steering. Returns an override `dir` (assign it to the heading) when
 *   escaping, else null.
 * @property {(head?: Pt | null) => void} onFruit  Fruit eaten — progress signal.
 * @property {(head?: Pt | null) => void} onDeath  Run ended in death.
 * @property {(head?: Pt | null) => void} onReset  Run reset (mode switch, manual reset).
 * @property {() => any} state  Live detector state for __stuckState().
 */

/**
 * Per-run detector/escape. One guard per run (resetGame creates it); call
 * `tick` every AI step, report fruit with `onFruit`, and lifecycle with
 * `onDeath` / `onReset`. Episodes land in the module-level corpus store.
 *
 * @param {{ world?: string, seed?: number | null, onEpisodeClose?: (ep: any) => void } & Partial<typeof STUCK_DEFAULTS>} opts
 * @returns {StuckGuard}
 */
export function createStuckGuard(opts = {}) {
  const o = { ...STUCK_DEFAULTS, ...opts };
  const W = o.dispWindow;
  const s = {
    ticks: 0,
    ticksSinceFruit: 0,
    // Ring of pre-move head positions, W+1 slots: at tick t the slot
    // (t-W) % (W+1) still holds the head from tick t-W (t and t-W never share
    // a slot mod W+1), so displacement is O(1) with bounded memory.
    ring: new Array(W + 1).fill(null),
    // worm#58 state-recurrence ring: fixed recurWindow slots of hashed
    // (head.x, head.y, dirIdx) states, -1 = empty. Slot ticks % recurWindow
    // is overwritten each tick, so the ring spans the last recurWindow ticks;
    // counting BEFORE the overwrite still sees a full-period loop's earlier
    // state sitting in the same slot.
    recurRing: new Array(o.recurWindow).fill(-1),
    recurHits: 0,
    escaping: false,
    escapeDir: 0,
    escapeTicksLeft: 0,
    cooldown: 0,
    everEscaped: false,
    episode: /** @type {any} */ (null),
    episodesThisRun: 0,
  };

  function lastHead() {
    return s.ticks > 0 ? s.ring[s.ticks % (W + 1)] : null;
  }

  function closeEpisode(resolution, head) {
    const ep = s.episode;
    if (!ep) return;
    ep.endedAt = Date.now();
    ep.resolution = resolution;
    const h = head || lastHead();
    ep.endHead = h ? { x: h.x, y: h.y } : null;
    ep.ticks = s.ticks - ep.startedAtTick;
    // Did the escape actually complete before this resolution? ("ate" while
    // escaping still counts as a successful breakout — worm#66 chronicle.)
    ep.escaped = !!s.everEscaped;
    addEpisode(ep);
    s.episode = null;
    // Fresh detector state for whatever comes next (the guard itself keeps
    // running — a new episode may open on the next wedge).
    s.escaping = false;
    s.escapeTicksLeft = 0;
    s.cooldown = 0;
    s.everEscaped = false;
    // World Scribe hook (worm#66): fired AFTER guard state is fully reset so
    // a subscriber failure can never corrupt the detector. Not part of the
    // pure corpus contract — game.js uses it to record STUCK_ESCAPE milestones.
    if (typeof o.onEpisodeClose === "function") o.onEpisodeClose(ep);
  }

  function openEpisode(trigger, input, disp) {
    s.episode = {
      v: 1,
      mode: "ai",
      world: opts.world || "arena",
      seed: opts.seed === undefined ? null : opts.seed,
      startedAt: Date.now(),
      startedAtTick: s.ticks,
      trigger,
      ticksSinceFruitAtStart: s.ticksSinceFruit,
      dispAtStart: disp === Infinity ? null : disp,
      startHead: { x: input.head.x, y: input.head.y },
      startDir: input.dirIdx,
      startSensors: input.sensors ? input.sensors.slice() : null,
      escapes: [],
      fruit: 0,
      traj: [{ x: input.head.x, y: input.head.y }],
      ticks: 0,
      endedAt: null,
      resolution: null,
      endHead: null,
      escaped: false, // escape completed before close (set by closeEpisode)
    };
  }

  function tick(input) {
    s.ticks++;
    s.ticksSinceFruit++;
    s.ring[s.ticks % (W + 1)] = { x: input.head.x, y: input.head.y };
    const dispValid = s.ticks > W;
    const prev = dispValid ? s.ring[(s.ticks - W) % (W + 1)] : null;
    const disp = dispValid ? manhattan(input.head, prev) : Infinity;

    // worm#58 state recurrence: how many of the last recurWindow ticks
    // carried this exact (head.x, head.y, dirIdx) state (counted BEFORE the
    // insert). Arms only once the displacement window is valid: tighter
    // circuits are the displacement signal's job, and when both fire on the
    // same tick displacement wins as the more specific signal. Recurrence
    // exists for the wedge the window misses — a wide circuit whose perimeter
    // doesn't divide dispWindow reads as healthy net movement while the worm
    // laps the same loop.
    const h = hashState(input.head.x, input.head.y, input.dirIdx);
    let recurHits = 0;
    for (let i = 0; i < o.recurWindow; i++) if (s.recurRing[i] === h) recurHits++;
    s.recurRing[s.ticks % o.recurWindow] = h;
    s.recurHits = recurHits;
    const recurStuck = dispValid && recurHits + 1 >= o.recurRepeat;

    const fruitStuck = s.ticksSinceFruit >= o.fruitTicks;
    const dispStuck = dispValid && disp < o.dispThreshold;
    const stuckNow = fruitStuck || dispStuck || recurStuck;

    // Bounded trajectory sample for the open episode.
    if (s.episode && s.episode.traj.length < TRAJ_CAP &&
        (s.ticks - s.episode.startedAtTick) % TRAJ_STRIDE === 0) {
      s.episode.traj.push({ x: input.head.x, y: input.head.y });
    }

    // 1) Escaping: hold the escape heading ("hold it until progress
    // resumes"). worm#58 phase-aware mode: with a `target`, re-steer at the
    // fruit EVERY tick — lethal-aware, never a reversal, bounded-area
    // tie-break — so the escape tracks the target straight through phaseable
    // matter instead of circling it (greedy Manhattan: every held step cuts
    // the distance to the fruit by 1). Without a target, the legacy rule:
    // re-pick only if the held path just became blocked. Candidates stay
    // relative to the held heading either way.
    if (s.escaping) {
      s.escapeTicksLeft--;
      let dir = s.escapeDir;
      if (input.target) {
        const nd = pickEscapeDir(input.head, s.escapeDir, input.blocked, o.maxRun, input.target, input.area);
        if (nd !== dir) {
          dir = s.escapeDir = nd;
          if (s.episode) s.episode.escapes.push({ tick: s.ticks, dir, repick: true });
        }
      } else if (input.blocked(input.head, dir, 1)) {
        dir = pickEscapeDir(input.head, s.escapeDir, input.blocked, o.maxRun);
        s.escapeDir = dir;
        if (s.episode) s.episode.escapes.push({ tick: s.ticks, dir, repick: true });
      }
      if (s.escapeTicksLeft <= 0) {
        s.escaping = false;
        s.cooldown = o.escapeCooldown;
        s.everEscaped = true;
      }
      return { dir, stuck: true, escaping: true, trigger: s.episode ? s.episode.trigger : null };
    }

    // 2) Cooldown between escape attempts (the driver keeps agency).
    if (s.cooldown > 0) s.cooldown--;

    // 3) Wedged and ready: open the episode (once) and force an escape.
    if (stuckNow && s.cooldown === 0) {
      // Signal priority when several are over: displacement is the most
      // specific, then recurrence (worm#58), then the fruit backstop.
      const trigger = dispStuck ? "displacement" : recurStuck ? "recurrence" : "fruit";
      if (!s.episode) {
        openEpisode(trigger, input, disp);
        s.episodesThisRun++;
      }
      const dir = pickEscapeDir(input.head, input.dirIdx, input.blocked, o.maxRun, input.target, input.area);
      s.escaping = true;
      s.escapeDir = dir;
      s.escapeTicksLeft = o.escapeTicks;
      s.episode.escapes.push({ tick: s.ticks, dir });
      return { dir, stuck: true, escaping: true, trigger };
    }

    // 4) Not escaping: an episode whose escape completed and whose head is
    // moving again has resolved — the worm broke out on its own. (Gated on
    // !fruitStuck and !recurStuck: while either signal is still over the
    // wedge is not over, and step 3 would immediately re-open a fresh escape
    // anyway.)
    if (s.episode && s.everEscaped && !fruitStuck && !recurStuck &&
        dispValid && disp >= o.dispThreshold) {
      closeEpisode("escaped", input.head);
    }

    return { dir: null, stuck: stuckNow, escaping: false, trigger: null };
  }

  function onFruit(head) {
    s.ticksSinceFruit = 0;
    // worm#58: fruit is progress — the recurrence ring only counts states
    // seen WITHOUT eating in between, so clear it with the fruit clock.
    s.recurRing.fill(-1);
    s.recurHits = 0;
    if (s.episode) {
      s.episode.fruit++;
      closeEpisode("ate", head);
    }
    // Fruit is progress: release any held escape so the driver resumes now,
    // with the standard cooldown grace — re-wedging the instant after a
    // reward (displacement window still shows the old loop) would nag.
    s.escaping = false;
    s.escapeTicksLeft = 0;
    s.cooldown = o.escapeCooldown;
    s.everEscaped = false;
  }

  function onDeath(head) {
    closeEpisode("died", head);
  }

  function onReset(head) {
    closeEpisode("reset", head);
  }

  function state() {
    const dispValid = s.ticks > W;
    const prev = dispValid ? s.ring[(s.ticks - W) % (W + 1)] : null;
    const cur = lastHead();
    const disp = dispValid && cur && prev ? manhattan(cur, prev) : null;
    const fruitStuck = s.ticksSinceFruit >= o.fruitTicks;
    const dispStuck = disp !== null && disp < o.dispThreshold;
    const recurStuck = dispValid && s.recurHits + 1 >= o.recurRepeat;
    return {
      ticks: s.ticks,
      ticksSinceFruit: s.ticksSinceFruit,
      fruitTicks: o.fruitTicks,
      disp,
      dispThreshold: o.dispThreshold,
      recurWindow: o.recurWindow,
      recurHits: s.recurHits,
      recurStuck,
      stuck: fruitStuck || dispStuck || recurStuck,
      escaping: s.escaping,
      escapeDir: s.escaping ? s.escapeDir : null,
      cooldown: s.cooldown,
      everEscaped: s.everEscaped,
      episodeOpen: !!s.episode,
      episodesThisRun: s.episodesThisRun,
      corpusSize: corpusSize(),
    };
  }

  return { tick, onFruit, onDeath, onReset, state };
}

export { corpusJSONL, corpusSize, clearCorpus, STUCK_DEFAULTS, CORPUS_CAP };