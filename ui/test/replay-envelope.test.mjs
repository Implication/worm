// Portable replay envelope contracts (worm#150): bounded, versioned, local-only
// historical snapshots that replay in an isolated read-only world.
//
// Failure/contract-first per the issue: every rejection path is asserted to
// leave inputs and live state untouched, and parity is asserted across a
// simulated reload (fresh parse + fresh isolated stores) at start/middle/end.
import test from "node:test";
import assert from "node:assert/strict";
import * as sim from "../src/sim.js";
import { createReplayLog } from "../src/replay.js";
import { createScrubber } from "../src/chronicle-scrubber.js";
import { createWorldLedger } from "../src/world-ledger.js";
import { createChronicle, makeEvent } from "../src/chronicle.js";
import {
  buildEnvelope,
  parseEnvelope,
  parseReplayText,
  resolveHistoryContext,
  simConfigFor,
  replayEnvelope,
  stateDigest,
  ENVELOPE_VERSION,
  SIM_CONTRACT,
  RNG_CONTRACT,
  MAX_TICKS,
  MAX_ENVELOPE_BYTES,
} from "../src/replay-envelope.js";

// ---- helpers ----------------------------------------------------------------

const ARENA = { seed: 42, sandbox: false, walls: "WRAP", obstacles: "CLEAR", food: "FEAST", aiMode: true, fruits: ["apple"] };
const SANDBOX = { seed: 7, sandbox: true, walls: "WRAP", obstacles: "CLEAR", food: "FEAST", aiMode: true, fruits: ["apple", "cherry"] };

// Drive a run exactly like game.js does: create the world, step it, record the
// heading per tick. Digests are captured at requested ticks for parity checks.
function runSession(config, steps, dirAt, digestTicks = []) {
  const chron = createChronicle({ storage: null });
  const ledger = createWorldLedger({ storage: null });
  const full = { ...config, chron, arch: null, ledger };
  const world = sim.createWorld(full);
  const replay = createReplayLog();
  replay.beginRun({ seed: config.seed });
  const g = {
    ...world, replay,
    _runConfig: full,
    seed: config.seed,
    chron, ledger,
    sandbox: !!config.sandbox,
    env: { obstacles: config.obstacles },
  };
  const want = new Set(digestTicks);
  const marks = { 0: stateDigest(g) };
  for (let t = 0; t < steps; t++) {
    const dir = dirAt(t);
    replay.recordTick(dir);
    sim.stepWorld(g, full, dir);
    if (want.has(t + 1)) marks[t + 1] = stateDigest(g);
  }
  return { g, marks };
}

function envelopeOf(g) {
  const res = buildEnvelope(g);
  assert.equal(res.ok, true, `buildEnvelope failed: ${res.error && res.error.message}`);
  return res.envelope;
}

function deepFreeze(v) {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

// ---- capture ------------------------------------------------------------------

test("buildEnvelope captures a versioned envelope with seed, config, dirs, bounds, beats and context", () => {
  const { g } = runSession(ARENA, 30, (t) => (t * 7 + 3) % 4);
  g.replay.recordEvent("eat", { score: 20, privateNote: "x" });
  const env = envelopeOf(g);
  assert.equal(env.v, ENVELOPE_VERSION);
  assert.deepEqual(env.compat, { sim: SIM_CONTRACT, rng: RNG_CONTRACT });
  assert.equal(env.seed, ARENA.seed);
  assert.equal(env.config.sandbox, false);
  assert.equal(env.config.walls, "WRAP");
  assert.equal(env.config.aiMode, true);
  assert.equal(env.config.endless, false);
  assert.deepEqual(env.config.fruits, ["apple"]);
  assert.equal(env.dirs.length, 30);
  assert.deepEqual(env.tickBounds, { start: 0, end: 30 });
  // The opening run beat is captured; private data fields are stripped.
  const runBeat = env.events.find((e) => e.type === "run");
  assert.ok(runBeat, "run beat captured");
  const eat = env.events.find((e) => e.type === "eat");
  assert.equal(eat.data.score, 20);
  assert.equal("privateNote" in eat.data, false, "non-allowlisted data fields are stripped");
  // Context is a bounded, plain-data snapshot.
  assert.ok(Array.isArray(env.context.ledger));
  assert.ok(Array.isArray(env.context.chron));
  assert.equal(env.context.arch, null, "no arch spec → null (replay falls back to the default)");
  // Initial anchor: the deterministic tick-0 world for the captured config.
  assert.equal(env.initial.tick, 0);
  assert.equal(env.initial.gameOver, false);
  assert.ok(Array.isArray(env.initial.worm) && env.initial.worm.length > 0);
});

test("buildEnvelope excludes non-public beats (private external events never travel)", () => {
  const { g } = runSession(ARENA, 5, (t) => t % 4);
  // Simulate a private/external emitter slipping a beat into the log.
  g.replay.recordEvent("llm-narration", { text: "secret", source: "llm" });
  g.replay.recordEvent("server-state", { blob: { x: 1 } });
  const env = envelopeOf(g);
  const types = new Set(env.events.map((e) => e.type));
  assert.equal(types.has("llm-narration"), false);
  assert.equal(types.has("server-state"), false);
  for (const t of types) {
    assert.ok(["run", "eat", "death", "respawn", "world", "hop"].includes(t), `unexpected beat ${t}`);
  }
});

test("buildEnvelope refuses runs past the tick bound (bounded portable replay)", () => {
  const { g } = runSession(ARENA, 5, (t) => t % 4);
  // Inflate the log past MAX_TICKS without stepping the sim.
  for (let i = 0; i < MAX_TICKS + 10; i++) g.replay.recordTick(i % 4);
  const res = buildEnvelope(g);
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "too-many-ticks");
});

test("buildEnvelope refuses a run with no governing config yet", () => {
  const res = buildEnvelope({ replay: createReplayLog(), _runConfig: null, chron: null, ledger: null, seed: 1 });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "no-run");
});

test("chronicle snapshot retains GitOps provenance and newest local events", () => {
  const { g } = runSession(ARENA, 0, () => 0);
  const seed = makeEvent("MERGED_PR", 10, 10, { pr: 2, title: "seed", author: "a", mergedAt: 1, lore: "seed" }, { id: "seed" });
  const chron = createChronicle({ storage: null, seedEvents: [seed] });
  for (let i = 0; i < 300; i++) {
    chron.append(makeEvent("CRASH_SITE", i, 0, { intensity: 0.2 }, { id: `local-${i}` }));
  }
  g.chron = chron;
  g._runConfig.chron = chron;

  const env = envelopeOf(g);
  assert.equal(env.context.chron.length, 256);
  assert.equal(env.context.chron[0].id, "seed");
  assert.equal(env.context.chron.at(-1).id, "local-299");

  const parsed = parseReplayText(JSON.stringify(env));
  assert.equal(parsed.ok, true);
  const ctx = resolveHistoryContext(parsed.envelope);
  assert.equal(ctx.chron.stats().gitops, 1);
  assert.equal(ctx.chron.stats().local, 255);
  assert.deepEqual(ctx.chron.events().slice(0, 2).map((e) => e.id), ["seed", "local-45"]);
  assert.equal(ctx.chron.events().at(-1).id, "local-299");
});

// ---- parse / validate ---------------------------------------------------------

test("parseEnvelope round-trips a captured envelope through JSON text", () => {
  const { g } = runSession(SANDBOX, 40, (t) => (t * 5) % 4, [40]);
  const env = envelopeOf(g);
  const text = JSON.stringify(env);
  const parsed = parseReplayText(text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.envelope.tickBounds.end, 40);
  assert.notEqual(parsed.envelope, env, "parse returns a fresh normalized copy, never the input reference");
});

test("arena extension survives replay serialization and isolated replay", () => {
  const config = { ...ARENA, fruits: ["gem"], arenaEffects: true, theme: "GARDEN" };
  const { g } = runSession(config, 8, () => 0, [8]);
  const env = envelopeOf(g);
  assert.equal(env.config.arenaEffects, true);
  assert.equal(env.config.theme, "GARDEN");
  const parsed = parseReplayText(JSON.stringify(env));
  assert.equal(parsed.ok, true);
  const replayed = replayEnvelope(parsed.envelope, null, 8);
  assert.equal(replayed.ok, true);
  assert.deepEqual(replayed.state.arena, g.arena);
});

test("parseEnvelope rejects truncated / non-JSON files with a clear code", () => {
  const { g } = runSession(ARENA, 10, (t) => t % 4);
  const text = JSON.stringify(envelopeOf(g));
  const truncated = text.slice(0, Math.floor(text.length / 2));
  const res = parseReplayText(truncated);
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "not-json");
  assert.equal(parseReplayText("").ok, false);
  assert.equal(parseReplayText("null").error.code, "not-object");
  assert.equal(parseReplayText("[]").error.code, "not-object");
  assert.equal(parseReplayText('"a string"').error.code, "not-object");
});

test("parseEnvelope rejects unsupported versions and incompatible contracts", () => {
  const { g } = runSession(ARENA, 5, (t) => t % 4);
  const base = envelopeOf(g);
  const v2 = parseEnvelope({ ...base, v: ENVELOPE_VERSION + 1 });
  assert.equal(v2.ok, false);
  assert.equal(v2.error.code, "unsupported-version");
  const badSim = parseEnvelope({ ...base, compat: { sim: "worm-sim-999", rng: RNG_CONTRACT } });
  assert.equal(badSim.error.code, "incompatible-sim");
  const badRng = parseEnvelope({ ...base, compat: { sim: SIM_CONTRACT, rng: "lcg-v0" } });
  assert.equal(badRng.error.code, "incompatible-rng");
  const noCompat = parseEnvelope({ ...base, compat: null });
  assert.equal(noCompat.ok, false);
});

test("parseEnvelope validates sizes, counts and types before replay", () => {
  const { g } = runSession(ARENA, 5, (t) => t % 4);
  const base = envelopeOf(g);
  const mut = (fn) => { const e = JSON.parse(JSON.stringify(base)); fn(e); return e; };

  assert.equal(parseEnvelope(mut((e) => { e.seed = "42"; })).error.code, "bad-seed");
  assert.equal(parseEnvelope(mut((e) => { e.seed = 1.5; })).error.code, "bad-seed");
  assert.equal(parseEnvelope(mut((e) => { e.dirs = [0, 1.5, 2]; })).error.code, "bad-dirs");
  assert.equal(parseEnvelope(mut((e) => { e.dirs = [0, -1, 2]; })).error.code, "bad-dirs");
  assert.equal(parseEnvelope(mut((e) => { e.dirs = [0, 4, 2]; })).error.code, "bad-dirs");
  assert.equal(parseEnvelope(mut((e) => { e.dirs = "012"; })).error.code, "bad-dirs");
  assert.equal(parseEnvelope(mut((e) => { e.dirs = new Array(MAX_TICKS + 1).fill(0); })).error.code, "bad-dirs");
  assert.equal(parseEnvelope(mut((e) => { e.tickBounds = { start: 1, end: 5 }; })).error.code, "bad-bounds");
  assert.equal(parseEnvelope(mut((e) => { e.tickBounds = { start: 0, end: 4 }; })).error.code, "bounds-mismatch");
  assert.equal(parseEnvelope(mut((e) => { e.tickBounds = { start: 0, end: MAX_TICKS + 1 }; })).error.code, "bad-bounds");
  assert.equal(parseEnvelope(mut((e) => { e.config = { ...e.config, walls: "TELEPORT" }; })).error.code, "bad-config");
  assert.equal(parseEnvelope(mut((e) => { e.config = { ...e.config, food: 7 }; })).error.code, "bad-config");
  assert.equal(parseEnvelope(mut((e) => { e.config = { ...e.config, aiMode: "yes" }; })).error.code, "bad-config");
  assert.equal(parseEnvelope(mut((e) => { e.config = null; })).error.code, "bad-config");
  assert.equal(parseEnvelope(mut((e) => { e.initial = { ...e.initial, tick: 3 }; })).error.code, "bad-initial");
  assert.equal(parseEnvelope(mut((e) => { e.initial = { ...e.initial, worm: [{ x: "a", y: 0 }] }; })).error.code, "bad-initial");
  assert.equal(parseEnvelope(mut((e) => { e.initial = { ...e.initial, gameOver: true }; })).error.code, "bad-initial");
  assert.equal(parseEnvelope(mut((e) => { e.events = [{ tick: 99, type: "eat", data: {} }]; })).error.code, "bad-events");
  assert.equal(parseEnvelope(mut((e) => { e.events = [{ tick: 1, type: "private-beat", data: {} }]; })).error.code, "unknown-beat");
  assert.equal(parseEnvelope(mut((e) => { e.context = { ledger: [{ kind: "NOPE", sx: 0, sy: 0 }], chron: [], arch: null }; })).error.code, "bad-context");
  assert.equal(parseEnvelope(mut((e) => { e.context = null; })).error.code, "bad-context");
});

test("parseEnvelope rejects oversized files before any heavy validation", () => {
  const { g } = runSession(ARENA, 5, (t) => t % 4);
  const base = envelopeOf(g);
  const huge = { ...base, seed: 1, dirs: new Array(10).fill(0), tickBounds: { start: 0, end: 10 }, initial: { ...base.initial } };
  // Blow the byte bound with a fat context blob while keeping counts legal.
  huge.context = { ledger: [], chron: [], arch: { blob: "x".repeat(MAX_ENVELOPE_BYTES + 1024) } };
  const res = parseEnvelope(huge);
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "too-large");
});

test("parseEnvelope never mutates its input (frozen input survives every path)", () => {
  const { g } = runSession(ARENA, 8, (t) => t % 4);
  const env = envelopeOf(g);
  deepFreeze(env);
  const ok = parseEnvelope(env);
  assert.equal(ok.ok, true, "a valid frozen envelope still parses");
  const bad = { ...JSON.parse(JSON.stringify(env)), v: 99 };
  deepFreeze(bad);
  const res = parseEnvelope(bad);
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "unsupported-version");
  // Inputs are returned byte-identical; the normalized copy is fresh.
  assert.equal(env.v, ENVELOPE_VERSION);
  assert.ok(ok.envelope !== env);
});

// ---- isolated replay + parity across reload -----------------------------------

test("arena replay reproduces live digests at start, middle and end across a reload", () => {
  const { g, marks } = runSession(ARENA, 60, (t) => (t * 7 + 3) % 4, [0, 30, 60]);
  const env = envelopeOf(g);
  // Simulate the reload: serialize → re-parse → fresh isolated stores.
  const reloaded = parseReplayText(JSON.stringify(env));
  assert.equal(reloaded.ok, true);
  const ctx = resolveHistoryContext(reloaded.envelope);
  for (const tick of [0, 30, 60]) {
    const r = replayEnvelope(reloaded.envelope, ctx, tick);
    assert.equal(r.ok, true, `replay to ${tick}: ${r.error && r.error.message}`);
    assert.equal(r.digest, marks[tick], `digest parity at tick ${tick}`);
  }
  // The replay never touched the live world.
  assert.equal(stateDigest(g), marks[60]);
});

test("sandbox replay reproduces live digests against the captured context snapshot", () => {
  const { g, marks } = runSession(SANDBOX, 80, (t) => (t * 5 + 1) % 4, [0, 40, 80]);
  const env = envelopeOf(g);
  const reloaded = parseReplayText(JSON.stringify(env));
  const ctx = resolveHistoryContext(reloaded.envelope);
  for (const tick of [0, 40, 80]) {
    const r = replayEnvelope(reloaded.envelope, ctx, tick);
    assert.equal(r.ok, true, `replay to ${tick}: ${r.error && r.error.message}`);
    assert.equal(r.digest, marks[tick], `digest parity at tick ${tick}`);
  }
});

test("replay is isolated: fresh stores, no shared references, no writes", () => {
  const { g } = runSession(SANDBOX, 20, (t) => t % 4);
  const env = envelopeOf(g);
  const ctx = resolveHistoryContext(env);
  // Isolated context stores must not be the live ones.
  assert.notEqual(ctx.ledger, g.ledger);
  assert.notEqual(ctx.chron, g.chron);
  // A write trap on localStorage + fetch proves the replay path is silent.
  const realLS = globalThis.localStorage;
  let writes = 0;
  let fetches = 0;
  globalThis.localStorage = { getItem: () => null, setItem: () => { writes++; }, removeItem: () => {} };
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => { fetches++; throw new Error("network"); };
  try {
    const r = replayEnvelope(env, ctx, 20);
    assert.equal(r.ok, true);
    assert.equal(writes, 0, "replay must not write to saved storage");
    assert.equal(fetches, 0, "replay must not reach upstream");
    // Appending to the isolated ledger store must not touch the live log.
    ctx.ledger.append("CONSTRUCT", 1, 1, {}, { seed: env.seed });
    assert.equal(g.ledger.list().length, 0, "live ledger untouched by isolated-context writes");
  } finally {
    if (realLS === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = realLS;
    globalThis.fetch = realFetch;
  }
});

test("tampered initial state is rejected at replay (initial-mismatch)", () => {
  const { g } = runSession(ARENA, 12, (t) => t % 4);
  const env = envelopeOf(g);
  const tampered = JSON.parse(JSON.stringify(env));
  tampered.initial.worm[0].x += 1;
  const parsed = parseEnvelope(tampered);
  assert.equal(parsed.ok, true, "shape is valid — the mismatch is semantic");
  const ctx = resolveHistoryContext(parsed.envelope);
  const r = replayEnvelope(parsed.envelope, ctx, 5);
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "initial-mismatch");
});

test("replay bounds the tick window: out-of-range seeks are rejected, never unbounded", () => {
  const { g } = runSession(ARENA, 10, (t) => t % 4);
  const env = envelopeOf(g);
  const ctx = resolveHistoryContext(env);
  const over = replayEnvelope(env, ctx, 11);
  assert.equal(over.ok, false);
  assert.equal(over.error.code, "tick-out-of-bounds");
  const neg = replayEnvelope(env, ctx, -1);
  assert.equal(neg.ok, false);
  assert.equal(neg.error.code, "tick-out-of-bounds");
  const frac = replayEnvelope(env, ctx, 2.5);
  assert.equal(frac.ok, false);
  assert.equal(frac.error.code, "tick-out-of-bounds");
});

test("stateDigest is deterministic and state-sensitive", () => {
  const { g } = runSession(ARENA, 10, (t) => t % 4);
  const a = stateDigest(g);
  assert.equal(a, stateDigest(g), "same state → same digest");
  sim.stepWorld(g, g._runConfig, 1);
  assert.notEqual(stateDigest(g), a, "a stepped world digests differently");
});

// ---- scrubber integration (existing scrubber for seek/exit) --------------------

test("history review rides the existing scrubber: seek works, exit restores live", () => {
  // Live run (seed 42) + a foreign historical envelope (seed 99) — the
  // strongest case: world AND render context must swap and swap back.
  const { g, marks } = runSession(ARENA, 50, (t) => (t * 3 + 1) % 4, [50]);
  const hist = runSession({ ...ARENA, seed: 99 }, 25, (t) => (t * 5 + 2) % 4, [25]);
  const env = envelopeOf(hist.g);
  const ctx = resolveHistoryContext(env);

  const scrubber = createScrubber(g);
  const loaded = scrubber.loadHistory({
    dirs: env.dirs,
    end: env.tickBounds.end,
    events: env.events,
    simConfig: simConfigFor(env, ctx),
    render: {
      seed: env.seed,
      obstacles: env.config.obstacles,
      chron: ctx.chron,
      arch: ctx.arch,
      ledger: ctx.ledger,
    },
  });
  assert.equal(loaded, true);
  assert.equal(scrubber.mode, "history");

  scrubber.enterReview(25);
  assert.equal(scrubber.reviewing, true);
  assert.equal(g.paused, true, "live sim frozen during history review");
  assert.equal(g.seed, 99, "render context swapped to the historical seed");
  const r = replayEnvelope(env, ctx, 25);
  assert.equal(stateDigest(g), r.digest, "reviewed world == isolated replay world");

  scrubber.scrubTo(10);
  const r10 = replayEnvelope(env, ctx, 10);
  assert.equal(stateDigest(g), r10.digest, "seek inside history works");

  scrubber.exitReview();
  assert.equal(scrubber.reviewing, false);
  assert.equal(scrubber.mode, "run", "exit reverts the source to the live run");
  assert.equal(g.seed, 42, "render context restored");
  assert.equal(g.paused, false, "live sim resumes");
  assert.equal(stateDigest(g), marks[50], "live world restored exactly");
  assert.equal(scrubber.maxTick(), 50, "scrubber bound is the live head again");

  // Loading history while reviewing is refused (no silent state swap).
  scrubber.enterReview(5);
  assert.equal(scrubber.loadHistory({ dirs: [], end: 0, events: [], simConfig: null, render: null }), false);
  scrubber.exitReview();
});

test("history markers drive the scrubber without touching the live log", () => {
  const { g } = runSession(ARENA, 20, (t) => t % 4);
  g.replay.recordEvent("eat", { score: 10 });
  const hist = runSession(ARENA, 15, (t) => (t + 1) % 4);
  hist.g.replay.recordEvent("death", { score: 5 });
  const env = envelopeOf(hist.g);
  const ctx = resolveHistoryContext(env);
  const scrubber = createScrubber(g);
  scrubber.loadHistory({
    dirs: env.dirs, end: env.tickBounds.end, events: env.events,
    simConfig: simConfigFor(env, ctx),
    render: { seed: env.seed, obstacles: env.config.obstacles, chron: ctx.chron, arch: ctx.arch, ledger: ctx.ledger },
  });
  scrubber.enterReview(15);
  const markers = scrubber.markers();
  assert.ok(markers.some((m) => m.type === "death"), "history beats surface as markers");
  assert.equal(markers.some((m) => m.type === "run"), false, "the run beat is not a marker");
  scrubber.exitReview();
  // Live markers are intact after the excursion.
  assert.ok(scrubber.markers().some((m) => m.type === "eat"));
});