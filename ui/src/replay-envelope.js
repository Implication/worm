// replay-envelope.js — bounded, portable, local-only historical snapshots
// (worm#150).
//
// The per-run replay log (replay.js) records headings + beats, but a portable
// replay also needs the world context the log never carried: the governing sim
// config, the tick-0 anchor and the ledger/chron/arch context the sandbox
// sensors read. This module captures all of that into a versioned JSON
// envelope and replays it in an ISOLATED read-only world: fresh in-memory
// stores (no persistence), no upstream calls, no references into the live
// session. Everything is validated (size, counts, types, contracts) before a
// single simulation step runs.
//
// Reconstruction contract — what an envelope CAN rebuild:
//   exact:  the deterministic sim core (seed + config + ordered headings) and
//           the terrain context AS CAPTURED (ledger/chron/arch snapshot).
// NOT rebuilt (stated explicitly per the issue):
//   ledger/chronicle changes after capture (replay resolves against the
//   captured snapshot — the live log has no per-tick versioning), mid-run
//   theme swaps (theme is not a sim-affecting attr), weather/dream/resident/
//   ecosystem/server-world state, and beats beyond the replay log's ring cap.

import * as sim from "./sim.js";
import { createChronicle, normalizeStored } from "./chronicle.js";
import { createWorldLedger, normalizeStoredMutation } from "./world-ledger.js";
import { WALLS, OBSTACLES, FOODS } from "./data.js";

/** Bump on any breaking envelope-shape change (old logs fail parse clearly). */
export const ENVELOPE_VERSION = 1;
/** Deterministic sim rule version (sim.js createWorld/stepWorld + rng). */
export const SIM_CONTRACT = "worm-sim-1";
/** PRNG stream contract (rng.js splitmix64 port). */
export const RNG_CONTRACT = "splitmix64-v1";

// Bounds — "bounded portable replay": no unbounded simulation, no oversized
// files. Every rejection below is a clear { code, message }, never a throw.
export const MAX_ENVELOPE_BYTES = 2 * 1024 * 1024;
export const MAX_TICKS = 100_000;
export const MAX_EVENTS = 4096;
export const MAX_CONTEXT_LEDGER = 512; // mirrors LEDGER_CAP
export const MAX_CONTEXT_CHRON = 256;  // mirrors CHRONICLE_CAP
const MAX_WORM = 4096;
const MAX_FOODS = 64;
const MAX_ROCKS = 64;
const MAX_FRUITS = 12;

/**
 * The public beat vocabulary. Anything else (LLM narration, server state,
 * private external events) is stripped at capture and rejected at parse —
 * a portable envelope only ever carries the public run beats.
 */
export const PUBLIC_BEATS = Object.freeze(["run", "eat", "death", "respawn", "world", "hop"]);

// Per-beat data allowlist: only these keys travel. Unknown/private fields are
// stripped at capture and re-sanitized at parse (never trusted from a file).
const BEAT_FIELDS = Object.freeze({
  run: ["seed", "sandbox", "walls", "obstacles", "food", "aiMode", "theme", "arenaEffects"],
  eat: ["score"],
  death: ["score"],
  respawn: [],
  world: [],
  hop: ["theme"],
});

/**
 * @typedef {{ code: string, message: string }} EnvelopeError
 * @typedef {{ ok: false, error: EnvelopeError }} ParseFailure
 */

/**
 * @param {string} code @param {string} message
 * @returns {ParseFailure}
 */
function fail(code, message) {
  return { ok: false, error: { code, message } };
}

const inVocab = (v, list) => list.includes(v);
const shortStr = (v, max = 24) => typeof v === "string" && v.length > 0 && v.length <= max;

/** JSON-safe deep copy (plain data only); null when not serializable. */
function jsonSafeCopy(v) {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? null : JSON.parse(s);
  } catch (e) {
    return null;
  }
}

/** Approximate wire size in bytes (UTF-8) of any JSON-serializable value. */
export function envelopeBytes(v) {
  try {
    const s = JSON.stringify(v);
    if (typeof s !== "string") return Infinity;
    return typeof TextEncoder !== "undefined"
      ? new TextEncoder().encode(s).length
      : s.length;
  } catch (e) {
    return Infinity;
  }
}

/**
 * Deterministic digest of a world state (or an envelope's initial snapshot —
 * same field shape). Canonical field order, FNV-1a 64: no clock, no randomness,
 * stable across reloads — the acceptance-evidence primitive for "same world at
 * tick N" comparisons.
 * @param {{worm:any[], foods:any[], rocks:any[], score:number, dirIdx:number, tick:number, gameOver:boolean}} state
 * @returns {string}
 */
export function stateDigest(state) {
  const canon = JSON.stringify({
    w: (state.worm || []).map((s) => [s.x, s.y]),
    f: (state.foods || []).map((f) => [f.x, f.y, f.phase, f.shape]),
    r: (state.rocks || []).map((r) => [r.x, r.y]),
    s: state.score,
    d: state.dirIdx,
    t: state.tick,
    g: !!state.gameOver,
  });
  const mask = (1n << 64n) - 1n;
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < canon.length; i++) {
    h ^= BigInt(canon.charCodeAt(i));
    h = (h * 0x100000001b3n) & mask;
  }
  return "h" + h.toString(16).padStart(16, "0");
}

/** Keep only allowlisted, scalar beat fields (private data never travels). */
function sanitizeBeatData(type, data) {
  const allowed = BEAT_FIELDS[type] || [];
  const src = data && typeof data === "object" && !Array.isArray(data) ? data : {};
  const out = {};
  for (const k of allowed) {
    const v = src[k];
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof v === "string" && v.length <= 32) out[k] = v;
    else if (typeof v === "boolean") out[k] = v;
  }
  return out;
}

// ---- capture ------------------------------------------------------------------

/**
 * Capture the live run into a portable envelope. Pure read of `game`: no
 * writes, no storage, no upstream. The initial anchor is derived with the
 * SAME captured context the replay will resolve against, so the parse-time
 * anchor check is self-consistent by construction.
 * @param {any} game live game object (replay log + _runConfig + chron/ledger)
 * @returns {{ok:true, envelope:any} | {ok:false, error:{code:string, message:string}}}
 */
export function buildEnvelope(game) {
  const cfg = game && game._runConfig;
  if (!cfg || !game.replay || typeof game.replay.dirs !== "function") {
    return fail("no-run", "the run has no governing sim config yet — nothing to export");
  }
  const dirs = game.replay.dirs();
  if (dirs.length > MAX_TICKS) {
    return fail("too-many-ticks", `run exceeds the ${MAX_TICKS}-tick portable bound — it is too long to carry`);
  }
  const config = {
    sandbox: !!cfg.sandbox,
    walls: String(cfg.walls),
    obstacles: String(cfg.obstacles),
    food: String(cfg.food),
    fruits: Array.isArray(cfg.fruits) && cfg.fruits.length
      ? cfg.fruits.filter((f) => typeof f === "string").slice(0, MAX_FRUITS)
      : ["apple"],
    aiMode: !!cfg.aiMode,
    endless: !!cfg.endless,
    ...(cfg.arenaEffects === true ? { arenaEffects: true } : {}),
    ...(typeof cfg.theme === "string" ? { theme: cfg.theme } : {}),
  };
  const seed = Number.isFinite(Number(cfg.seed)) ? Math.trunc(Number(cfg.seed)) : 0;

  // Context snapshot: retain GitOps seeds and the newest local events without
  // dropping the seed merely because local history filled the cap.
  const chronEvents = game.chron && typeof game.chron.events === "function"
    ? game.chron.events() : [];
  const chronStats = game.chron && typeof game.chron.stats === "function" ? game.chron.stats() : null;
  const chronSeedCount = chronStats
    ? Math.max(0, Math.min(chronEvents.length, chronStats.gitops || 0)) : 0;
  const chronSeeds = chronEvents.slice(0, chronSeedCount);
  const chronLocal = chronEvents.slice(chronSeedCount);
  const keptSeeds = chronSeeds.slice(0, MAX_CONTEXT_CHRON);
  const localCap = MAX_CONTEXT_CHRON - keptSeeds.length;
  const keptLocal = localCap > 0 ? chronLocal.slice(-localCap) : [];
  const chronSnapshot = keptSeeds.concat(keptLocal);
  const ledgerEntries = game.ledger && typeof game.ledger.list === "function"
    ? game.ledger.list() : [];
  const arch = jsonSafeCopy(cfg.arch) || null;

  // Tick-0 anchor — derived with the captured context (same reads the replay
  // will make), so envelope.initial and the parse-time derivation agree.
  const anchorChron = createChronicle({ storage: null, seedEvents: keptSeeds, entries: keptLocal });
  const anchorLedger = createWorldLedger({ storage: null, entries: ledgerEntries.slice(-MAX_CONTEXT_LEDGER) });
  const anchor = sim.createWorld({
    seed, sandbox: config.sandbox, walls: config.walls, obstacles: config.obstacles,
    food: config.food, fruits: config.fruits, aiMode: config.aiMode, endless: config.endless,
    arenaEffects: config.arenaEffects, theme: config.theme,
    chron: anchorChron, arch, ledger: anchorLedger,
  });
  const initial = {
    worm: anchor.worm.map((s) => ({ x: s.x, y: s.y })),
    foods: anchor.foods.map((f) => ({ x: f.x, y: f.y, phase: f.phase, shape: f.shape })),
    rocks: anchor.rocks.map((r) => ({ x: r.x, y: r.y })),
    score: anchor.score,
    dirIdx: anchor.dirIdx,
    tick: anchor.tick,
    gameOver: anchor.gameOver,
  };

  const events = [];
  for (const ev of game.replay.events()) {
    if (!ev || !PUBLIC_BEATS.includes(ev.type)) continue; // private/external beats never travel
    events.push({ tick: Number.isInteger(ev.tick) ? ev.tick : 0, type: ev.type, data: sanitizeBeatData(ev.type, ev.data) });
    if (events.length >= MAX_EVENTS) break;
  }

  const envelope = {
    v: ENVELOPE_VERSION,
    compat: { sim: SIM_CONTRACT, rng: RNG_CONTRACT },
    seed,
    config,
    initial,
    dirs,
    tickBounds: { start: 0, end: dirs.length },
    events,
    context: {
      ledger: ledgerEntries.slice(-MAX_CONTEXT_LEDGER),
      chron: chronSnapshot,
      chronSeedCount: keptSeeds.length,
      arch,
    },
  };
  const bytes = envelopeBytes(envelope);
  if (bytes > MAX_ENVELOPE_BYTES) {
    return fail("too-large", `envelope is ~${Math.ceil(bytes / 1024)} KB — over the ${MAX_ENVELOPE_BYTES / 1024} KB bound`);
  }
  return { ok: true, envelope };
}

// ---- parse / validate -----------------------------------------------------------

/**
 * Parse + validate envelope text (the file-import path). A truncated or
 * corrupted file fails here with a clear code — nothing downstream ever sees
 * a partially-read log.
 * @param {string} text
 */
export function parseReplayText(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return fail("not-json", "the file is not valid JSON (truncated or corrupted?)");
  }
  return parseEnvelope(raw);
}

/**
 * Validate + normalize a parsed envelope. STRICT and pure: the input is never
 * mutated (only read), the result is a fresh copy with sanitized data, and
 * every rejection is a { code, message } — never a throw, never a partial
 * accept. Size, counts and types are all checked before any replay could run.
 * @param {any} raw
 * @returns {{ok:true, envelope:any} | {ok:false, error:{code:string, message:string}}}
 */
export function parseEnvelope(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return fail("not-object", "a replay envelope must be a JSON object");
  }
  if (raw.v !== ENVELOPE_VERSION) {
    return fail("unsupported-version", `envelope v${raw.v} — this build reads v${ENVELOPE_VERSION}`);
  }
  const compat = raw.compat;
  if (!compat || typeof compat !== "object" || Array.isArray(compat)) {
    return fail("incompatible-sim", "missing compatibility metadata");
  }
  if (compat.sim !== SIM_CONTRACT) {
    return fail("incompatible-sim", `sim contract "${compat.sim}" ≠ "${SIM_CONTRACT}" — the sim rules changed`);
  }
  if (compat.rng !== RNG_CONTRACT) {
    return fail("incompatible-rng", `rng contract "${compat.rng}" ≠ "${RNG_CONTRACT}"`);
  }
  if (envelopeBytes(raw) > MAX_ENVELOPE_BYTES) {
    return fail("too-large", `envelope exceeds the ${MAX_ENVELOPE_BYTES / 1024} KB bound`);
  }
  if (!Number.isSafeInteger(raw.seed)) {
    return fail("bad-seed", "seed must be an integer");
  }

  const cfgRes = parseConfig(raw.config);
  if (cfgRes.ok === false) return cfgRes;
  const dirsRes = parseDirs(raw.dirs);
  if (dirsRes.ok === false) return dirsRes;
  const boundsRes = parseBounds(raw.tickBounds, raw.dirs.length);
  if (boundsRes.ok === false) return boundsRes;
  const initialRes = parseInitial(raw.initial);
  if (initialRes.ok === false) return initialRes;
  const eventsRes = parseEvents(raw.events, boundsRes.value);
  if (eventsRes.ok === false) return eventsRes;
  const contextRes = parseContext(raw.context);
  if (contextRes.ok === false) return contextRes;

  return {
    ok: true,
    envelope: {
      v: ENVELOPE_VERSION,
      compat: { sim: SIM_CONTRACT, rng: RNG_CONTRACT },
      seed: raw.seed,
      config: cfgRes.value,
      initial: initialRes.value,
      dirs: dirsRes.value,
      tickBounds: { start: 0, end: boundsRes.value },
      events: eventsRes.value,
      context: contextRes.value,
    },
  };
}

/**
 * @param {any} c
 * @returns {{ ok: true, value: any } | ParseFailure}
 */
function parseConfig(c) {
  if (!c || typeof c !== "object" || Array.isArray(c)) return fail("bad-config", "config must be an object");
  if (typeof c.sandbox !== "boolean") return fail("bad-config", "config.sandbox must be boolean");
  if (!inVocab(c.walls, WALLS)) return fail("bad-config", `unknown walls "${c.walls}" — incompatible with this build`);
  if (!inVocab(c.obstacles, OBSTACLES)) return fail("bad-config", `unknown obstacles "${c.obstacles}" — incompatible with this build`);
  if (!inVocab(c.food, FOODS)) return fail("bad-config", `unknown food "${c.food}" — incompatible with this build`);
  if (typeof c.aiMode !== "boolean" || typeof c.endless !== "boolean") {
    return fail("bad-config", "config.aiMode/config.endless must be boolean");
  }
  let fruits = ["apple"];
  if (c.fruits !== undefined && c.fruits !== null) {
    if (!Array.isArray(c.fruits) || c.fruits.length === 0 || c.fruits.length > MAX_FRUITS
        || !c.fruits.every((f) => shortStr(f))) {
      return fail("bad-config", `config.fruits must be 1-${MAX_FRUITS} short strings`);
    }
    fruits = c.fruits.slice();
  }
  if (c.arenaEffects !== undefined && typeof c.arenaEffects !== "boolean") {
    return fail("bad-config", "config.arenaEffects must be a boolean");
  }
  if (c.theme !== undefined && !shortStr(c.theme)) {
    return fail("bad-config", "config.theme must be a short string");
  }
  return { ok: true, value: {
    sandbox: c.sandbox, walls: c.walls, obstacles: c.obstacles, food: c.food, fruits, aiMode: c.aiMode, endless: c.endless,
    ...(c.arenaEffects === true ? { arenaEffects: true } : {}),
    ...(typeof c.theme === "string" ? { theme: c.theme } : {}),
  } };
}

/**
 * @param {any} d
 * @returns {{ ok: true, value: any } | ParseFailure}
 */
function parseDirs(d) {
  if (!Array.isArray(d)) return fail("bad-dirs", "dirs must be an array of headings");
  if (d.length > MAX_TICKS) return fail("bad-dirs", `more than the ${MAX_TICKS}-tick bound`);
  for (let i = 0; i < d.length; i++) {
    if (!Number.isInteger(d[i]) || d[i] < 0 || d[i] > 3) {
      return fail("bad-dirs", `dirs[${i}] is not a heading in 0-3`);
    }
  }
  return { ok: true, value: d.slice() };
}

/**
 * @param {any} b @param {number} dirCount
 * @returns {{ ok: true, value: any } | ParseFailure}
 */
function parseBounds(b, dirCount) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return fail("bad-bounds", "tickBounds must be an object");
  if (!Number.isInteger(b.start) || b.start !== 0) {
    return fail("bad-bounds", "replay envelopes always start at tick 0");
  }
  if (!Number.isInteger(b.end) || b.end < 0 || b.end > MAX_TICKS) {
    return fail("bad-bounds", `tickBounds.end must be an integer in 0-${MAX_TICKS}`);
  }
  if (b.end !== dirCount) {
    return fail("bounds-mismatch", `tickBounds.end ${b.end} ≠ ${dirCount} recorded headings`);
  }
  return { ok: true, value: b.end };
}

/**
 * @param {any} ini
 * @returns {{ ok: true, value: any } | ParseFailure}
 */
function parseInitial(ini) {
  if (!ini || typeof ini !== "object" || Array.isArray(ini)) return fail("bad-initial", "initial must be an object");
  if (ini.tick !== 0) return fail("bad-initial", "the anchor must be the tick-0 world");
  if (ini.gameOver !== false) return fail("bad-initial", "the anchor world is never game-over");
  if (!Number.isFinite(ini.score)) return fail("bad-initial", "initial.score must be a finite number");
  if (!Number.isInteger(ini.dirIdx) || ini.dirIdx < 0 || ini.dirIdx > 3) {
    return fail("bad-initial", "initial.dirIdx must be 0-3");
  }
  /**
   * @param {any[]} arr @param {number} max @param {string} name
   * @returns {{ ok: true, value: any[] } | ParseFailure}
   */
  const pts = (arr, max, name) => {
    if (!Array.isArray(arr) || arr.length > max) return fail("bad-initial", `${name} must be an array (≤ ${max})`);
    for (const p of arr) {
      if (!p || !Number.isSafeInteger(p.x) || !Number.isSafeInteger(p.y)) {
        return fail("bad-initial", `${name} entries need integer x/y`);
      }
    }
    return { ok: true, value: arr.map((p) => ({ x: p.x, y: p.y })) };
  };
  const worm = pts(ini.worm, MAX_WORM, "initial.worm");
  if (!worm.ok) return worm;
  const rocks = pts(ini.rocks, MAX_ROCKS, "initial.rocks");
  if (!rocks.ok) return rocks;
  if (!Array.isArray(ini.foods) || ini.foods.length > MAX_FOODS) {
    return fail("bad-initial", `initial.foods must be an array (≤ ${MAX_FOODS})`);
  }
  const foods = [];
  for (const f of ini.foods) {
    if (!f || !Number.isSafeInteger(f.x) || !Number.isSafeInteger(f.y)
        || !Number.isFinite(f.phase) || !shortStr(f.shape, 24)) {
      return fail("bad-initial", "foods entries need integer x/y, finite phase, short shape");
    }
    foods.push({ x: f.x, y: f.y, phase: f.phase, shape: f.shape });
  }
  return { ok: true, value: { worm: worm.value, foods, rocks: rocks.value, score: ini.score, dirIdx: ini.dirIdx, tick: 0, gameOver: false } };
}

/**
 * @param {any} events @param {number} end
 * @returns {{ ok: true, value: any } | ParseFailure}
 */
function parseEvents(events, end) {
  if (!Array.isArray(events) || events.length > MAX_EVENTS) {
    return fail("bad-events", `events must be an array (≤ ${MAX_EVENTS})`);
  }
  const out = [];
  for (const ev of events) {
    if (!ev || typeof ev !== "object" || Array.isArray(ev)) return fail("bad-events", "event must be an object");
    if (!Number.isInteger(ev.tick) || ev.tick < 0 || ev.tick > end) {
      return fail("bad-events", `beat tick ${ev.tick} outside 0-${end}`);
    }
    if (!PUBLIC_BEATS.includes(ev.type)) {
      return fail("unknown-beat", `beat type "${ev.type}" is not a public beat — private events never travel`);
    }
    out.push({ tick: ev.tick, type: ev.type, data: sanitizeBeatData(ev.type, ev.data) });
  }
  return { ok: true, value: out };
}

/**
 * @param {any} cx
 * @returns {{ ok: true, value: any } | ParseFailure}
 */
function parseContext(cx) {
  if (!cx || typeof cx !== "object" || Array.isArray(cx)) return fail("bad-context", "context must be an object");
  if (!Array.isArray(cx.ledger) || cx.ledger.length > MAX_CONTEXT_LEDGER) {
    return fail("bad-context", `context.ledger must be an array (≤ ${MAX_CONTEXT_LEDGER})`);
  }
  const ledger = [];
  for (const item of cx.ledger) {
    const m = normalizeStoredMutation(item);
    if (!m) return fail("bad-context", "a ledger entry failed normalization");
    ledger.push(m);
  }
  if (!Array.isArray(cx.chron) || cx.chron.length > MAX_CONTEXT_CHRON) {
    return fail("bad-context", `context.chron must be an array (≤ ${MAX_CONTEXT_CHRON})`);
  }
  if (cx.chronSeedCount !== undefined
      && (!Number.isInteger(cx.chronSeedCount) || cx.chronSeedCount < 0 || cx.chronSeedCount > cx.chron.length)) {
    return fail("bad-context", "context.chronSeedCount must be within the chronicle array");
  }
  const chron = [];
  for (const item of cx.chron) {
    const e = normalizeStored(item);
    if (!e) return fail("bad-context", "a chronicle entry failed normalization");
    chron.push(e);
  }
  let arch = null;
  if (cx.arch !== null && cx.arch !== undefined) {
    if (typeof cx.arch !== "object" || Array.isArray(cx.arch)) {
      return fail("bad-context", "context.arch must be an object or null");
    }
    arch = jsonSafeCopy(cx.arch);
    if (!arch) return fail("bad-context", "context.arch is not JSON-safe");
  }
  return { ok: true, value: { ledger, chron, chronSeedCount: cx.chronSeedCount, arch } };
}

// ---- isolated replay -------------------------------------------------------------

/**
 * Build the isolated read-only world context for an envelope: fresh in-memory
 * stores seeded from the captured snapshot (storage: null — no persistence,
 * no quota, no shared references with the live session).
 * @param {any} envelope validated envelope
 */
export function resolveHistoryContext(envelope) {
  const chron = envelope.context.chron || [];
  const hasSeedSplit = Number.isInteger(envelope.context.chronSeedCount);
  const seedCount = hasSeedSplit ? envelope.context.chronSeedCount : chron.length;
  return {
    chron: createChronicle({
      storage: null,
      seedEvents: chron.slice(0, seedCount),
      entries: hasSeedSplit ? chron.slice(seedCount) : [],
    }),
    arch: envelope.context.arch || null,
    ledger: createWorldLedger({ storage: null, entries: envelope.context.ledger }),
  };
}

/**
 * The governing sim config for an envelope replay: the captured config subset
 * plus the isolated context stores. Pure data — never the live session's refs.
 * @param {any} envelope @param {{chron:any, arch:any, ledger:any} | null} ctx
 */
export function simConfigFor(envelope, ctx) {
  const c = envelope.config;
  return {
    seed: envelope.seed,
    sandbox: c.sandbox,
    walls: c.walls,
    obstacles: c.obstacles,
    food: c.food,
    fruits: c.fruits,
    aiMode: c.aiMode,
    endless: c.endless,
    ...(c.arenaEffects === true ? { arenaEffects: true } : {}),
    ...(typeof c.theme === "string" ? { theme: c.theme } : {}),
    chron: ctx ? ctx.chron : null,
    arch: ctx ? ctx.arch : null,
    ledger: ctx ? ctx.ledger : null,
  };
}

/**
 * Replay an envelope to `targetTick` in an isolated world. BOUNDED: the tick
 * must sit inside the envelope window (no unbounded simulation), the derived
 * tick-0 anchor must match the envelope's initial state (incompatible logs are
 * rejected, never partially reconstructed), and the run happens on a fresh
 * seeded state — no live refs, no storage, no upstream.
 * @param {any} envelope @param {any} ctx @param {number} targetTick
 * @returns {{ok:true, state:any, digest:string} | {ok:false, error:{code:string, message:string}}}
 */
export function replayEnvelope(envelope, ctx, targetTick) {
  const end = envelope.tickBounds.end;
  if (!Number.isInteger(targetTick) || targetTick < 0 || targetTick > end) {
    return fail("tick-out-of-bounds", `tick ${targetTick} outside the envelope window 0-${end}`);
  }
  const config = simConfigFor(envelope, ctx);
  const anchor = sim.createWorld(config);
  if (stateDigest(anchor) !== stateDigest(envelope.initial)) {
    return fail("initial-mismatch", "the envelope's initial state does not match this build's seeded world — incompatible log");
  }
  const state = sim.replayTo(config, envelope.dirs, targetTick);
  return { ok: true, state, digest: stateDigest(state) };
}