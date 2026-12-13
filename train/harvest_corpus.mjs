#!/usr/bin/env node
// Headless corpus harvester + benchmark runner (worm#64).
//
// Runs the LIVE game simulation (ui/src/game.js + stuck-guard.js + sandbox.js)
// with no browser and no requestAnimationFrame: the DOM is stubbed, Math.random
// is seeded per run, and stepGame() is driven in a tight loop. Two policies are
// supported over the SAME seeded worlds:
//
//   current — the built-in v2 path: computeSensors() (12-dim) +
//             runPilotStep() over the generated autopilot weights.
//   legacy  — the pre-#64 v1 path replayed through game.pilotOverride:
//             8-dim isDanger-based sensors + the old 8->12->3 net over the
//             embedded WASM's Data Section tensors (extractWeights).
//
// Every stuck episode the guard captures (startSensors = the running policy's
// sensor vector: 12-dim v2 for `current`, 8-dim v1 for `legacy`) is drained
// into JSONL, alongside one `kind:"run"` summary line per simulated run.
//
// Modes:
//   harvest (default)  N seeded runs -> stuck-episode JSONL (+ run summaries).
//                      --policy legacy|current (default current),
//                      --merge-browser FILE folds a browser __stuckCorpus()
//                      export into the same file.
//   --benchmark        both policies over the same worlds -> JSON report on
//                      stdout (apples/run, stuck-guard interventions/1k,
//                      deaths/run per lane). This is the worm#64 work-item-4
//                      gate feed for train/build_autopilot_brain.py.
//   --smoke            tiny fixed matrix, JSON summary on stdout — used by
//                      ui/test/harvest-smoke.test.mjs.
//
// Determinism: every run is independent. The seeded mulberry32 Math.random
// is installed BEFORE setup (initial food spawns included); the World Scribe
// chronicle + ecosystem/dream timeline are rebuilt per run (the live game
// keeps them alive across runs in a session — worm#66/#67/#68 — which would
// leak world state between benchmark runs); and performance.now() is replaced
// by a per-run monotonic counter so the wall-clock dream lane feeds identical
// timelines to identical runs. The same (--policy, lane, seed) reproduces the
// same record bit-for-bit (ui/test/harvest-smoke.test.mjs pins this).
//
// Usage (from the repo root):
//   node train/harvest_corpus.mjs --runs 5200 --ticks 400 \
//       --out train/corpus/stuck-episodes.jsonl
//   node train/harvest_corpus.mjs --policy legacy --runs 5200 --ticks 400 \
//       --out train/corpus/stuck-episodes-legacy.jsonl
//   node train/harvest_corpus.mjs --benchmark --json
//   node train/harvest_corpus.mjs --smoke

import { pathToFileURL, fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";

// ------------------------------------------------------------- DOM stubs
// game.js reads document.getElementById("game-canvas") at module scope and
// touches a handful of HUD elements per tick; renderer.js reads
// location.search. Everything else (three.js, Tone.js, WebAudio) is lazy or
// try/caught. The stubs below are the minimum the sim path needs.

function makeEl(tag = "div") {
  const el = {
    tagName: String(tag).toUpperCase(),
    textContent: "",
    innerHTML: "",
    className: "",
    value: "",
    width: 640,
    height: 480,
    clientWidth: 800,
    clientHeight: 600,
    style: new Proxy({}, { get: () => "", set: () => true }),
    classList: {
      add() {}, remove() {}, toggle() {}, contains: () => false,
    },
    appendChild() {}, removeChild() {}, remove() {},
    addEventListener() {}, removeEventListener() {},
    setAttribute() {}, getAttribute: () => null,
    querySelector: () => makeEl(),
    querySelectorAll: () => [],
    focus() {}, blur() {}, click() {},
  };
  // 2D context stub: every method is a chainable no-op, every property settable.
  const ctx = new Proxy({}, {
    get: (t, p) => {
      if (p === "canvas") return el;
      if (p === "measureText") return () => ({ width: 0 });
      return (..._a) => ctx;
    },
    set: () => true,
  });
  el.getContext = () => ctx;
  return el;
}

export function installDomStubs() {
  if (globalThis.__wormHarvestStubs) return;
  globalThis.__wormHarvestStubs = true;
  const elements = new Map();
  globalThis.location = {
    search: "", href: "http://localhost/", origin: "http://localhost",
    hostname: "localhost", protocol: "http:", pathname: "/",
    hash: "", port: "",
  };
  globalThis.document = {
    head: makeEl("head"),
    body: makeEl("body"),
    documentElement: makeEl("html"),
    getElementById: (id) => {
      if (!elements.has(id)) elements.set(id, makeEl());
      return elements.get(id);
    },
    createElement: (tag) => makeEl(tag),
    querySelector: () => makeEl(),
    querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {},
  };
  // window stays undefined on purpose: audio.js touches window.AudioContext
  // only inside try/catch (WebAudio absent -> silent), and stuck-guard's
  // localStorage mirror is typeof-guarded (in-memory corpus only).
}

installDomStubs();

// The live sim modules. Dynamic so the stubs above are installed first.
const gameMod = await import("../ui/src/game.js");
const guardMod = await import("../ui/src/stuck-guard.js");
const pilotMod = await import("../ui/src/pilot.js");
const wasmMod = await import("../ui/src/wasm-binary.js");
const dataMod = await import("../ui/src/data.js");
const chronMod = await import("../ui/src/chronicle.js");
const gitopsMod = await import("../ui/src/chronicle-gitops.js");

const {
  game, resetGame, stepGame, setSandbox, newWorldSchedule, resetDirector,
  computeSensors, isDanger, nextPos, nearestFood,
} = gameMod;
const { corpusJSONL, clearCorpus } = guardMod;
const { extractWeights } = pilotMod;
const { WASM_BYTES } = wasmMod;
const { DIRS } = dataMod;
const { createChronicle } = chronMod;
const { GITOPS_CHRONICLE } = gitopsMod;

// ------------------------------------------------------------- seeded RNG

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const REAL_RANDOM = Math.random;
// Bound before any per-run override so runEpisode can restore the real
// wall clock (the dream lane reads performance.now() every tick).
const REAL_NOW = performance.now.bind(globalThis.performance);

// ---------------------------------------------------------- legacy policy
// v1 replay: 8-dim isDanger sensors + the old 8->12->3 net over the embedded
// WASM tensors. Mirrors the pre-#64 game.js::computeSensors + pilot.js
// fallback arithmetic exactly (Float32Array hidden layer, f64 output logits).

const LEGACY_W = (() => {
  const w = extractWeights(WASM_BYTES);
  return { WW1: w.WW1, Wb1: w.Wb1, WW2: w.WW2, Wb2: w.Wb2 };
})();

function softmaxLegacy(y) {
  const m = Math.max(...y);
  const ex = y.map((v) => Math.exp(v - m));
  const s = ex.reduce((a, b) => a + b, 0) || 1;
  return ex.map((v) => v / s);
}

export function mlp8(sensors, W = LEGACY_W) {
  const h = new Float32Array(12);
  for (let j = 0; j < 12; j++) {
    let a = W.Wb1[j];
    for (let i = 0; i < 8; i++) a += W.WW1[j * 8 + i] * sensors[i];
    h[j] = a > 0 ? a : 0;
  }
  const y = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    let a = W.Wb2[k];
    for (let j = 0; j < 12; j++) a += W.WW2[k * 12 + j] * h[j];
    y[k] = a;
  }
  let best = 0;
  if (y[1] > y[best]) best = 1;
  if (y[2] > y[best]) best = 2;
  return { action: best, probs: softmaxLegacy(y) };
}

export function legacySensors() {
  const head = game.worm[0];
  const dS = game.dirIdx;
  const dL = (game.dirIdx + 3) % 4;
  const dR = (game.dirIdx + 1) % 4;
  const dangerS = isDanger(nextPos(head, dS)) ? 1 : 0;
  const dangerL = isDanger(nextPos(head, dL)) ? 1 : 0;
  const dangerR = isDanger(nextPos(head, dR)) ? 1 : 0;
  const target = nearestFood(head) || { x: 10, y: 8 };
  const dx = target.x - head.x;
  const dy = target.y - head.y;
  const fwd = dx * DIRS[dS].x + dy * DIRS[dS].y;
  const right = dx * DIRS[dR].x + dy * DIRS[dR].y;
  return [
    dangerS, dangerL, dangerR,
    fwd > 0 ? 1 : 0,
    right < 0 ? 1 : 0,
    right > 0 ? 1 : 0,
    (fwd < 0 && right === 0) ? 1 : 0,
    game.env.speed === "TURBO" ? 1.0 : 0.0,
  ];
}

export function makeLegacyPolicy() {
  return { sensors: legacySensors, act: (s) => mlp8(s) };
}

// ------------------------------------------------------------ run engine

function wrapGuard(counter) {
  // Count stuck-guard interventions (verdict.dir !== null = forced escape
  // heading). resetGame() swaps the guard object on death, so the harness
  // re-wraps whenever game.stuck changes identity.
  const g = game.stuck;
  const orig = g.tick;
  g.tick = (input) => {
    const v = orig(input);
    if (v && v.dir !== null) counter.n++;
    return v;
  };
  return g;
}

export function setupRun(cfg) {
  // Per-run world isolation (worm#64 harness determinism): the live game
  // deliberately keeps the World Scribe chronicle + ecosystem/dream timeline
  // alive ACROSS runs in a session (worm#66/#67/#68) — chronicle overlay
  // mutations are terrain, so run N would otherwise see run N-1's ruins and
  // boulevards. Benchmark pairs and corpus runs must be independent: fresh
  // chronicle (GitOps seed events for world fidelity; storage:null so nothing
  // rehydrates or persists between runs), rebuilt below by newWorldSchedule.
  game.chron = createChronicle({ seedEvents: GITOPS_CHRONICLE, storage: null });
  if (game.ledger && typeof game.ledger.clear === "function") game.ledger.clear();
  resetDirector();
  game.aiMode = true;
  game.paused = false;
  game.gameOver = false;
  game.llmDrive = null;
  game.env.speed = cfg.speed || "TURBO";
  game.env.theme = cfg.theme || "CYBER";
  game.env.walls = cfg.walls || "WRAP";
  game.env.obstacles = cfg.obstacles || "CLEAR";
  game.env.food = cfg.food || "FEAST";
  // setSandbox resets the run (spawnRocks/syncFoodCount read env above).
  if (cfg.mode === "sandbox") {
    const r = setSandbox(true, cfg.seed);
    if (!r.on) throw new Error(`sandbox blocked (seed ${cfg.seed}): ${JSON.stringify(r)}`);
  } else {
    // Arena worlds are seeded (worm#68 determinism: food placement rides
    // createRng(game.seed), ecosystem too). setSandbox(false) does NOT touch
    // game.seed, so without this every arena run would inherit the previous
    // run's seed (or the 1337 default) — order-dependent worlds. Pin it to
    // the combo's own seed: per-combo diversity, order-independent replay.
    game.seed = cfg.seed | 0;
    setSandbox(false);
  }
  // Fresh ecosystem + dream timeline every run: setSandbox only rebuilds the
  // schedule when the world CHANGES, so repeat same-seed runs would inherit
  // the previous run's evolved NPC/dream state. Called post-reset, the eco
  // focus is the spawn point (deterministic per lane) and the dream
  // scheduler restarts from its seeded baseline.
  newWorldSchedule();
  // Benchmark comparability pin (worm#64): both policies must run the same
  // species-neutral stack. The legacy v1 replay bypasses the #67 species warp
  // entirely (pre-warp vector shape), so the current policy runs the resident
  // Forager — identity warp + zero action bias — which isolates the #64
  // sensor + weight change in the gate. Corpus records are raw v2 sensors
  // (species-independent by construction) either way.
  game.species = "FORAGER";
}

/**
 * One simulated run. Returns { record, episodeLines }.
 * `policy`: "current" (built-in v2 path) or "legacy" (v1 override replay).
 */
export function runEpisode(policyName, cfg, ticks) {
  // Seed BEFORE setup: resetGame's initial food spawns (and any setup-path
  // randomness) must ride the run's stream, not the process's real entropy.
  Math.random = mulberry32(cfg.runSeed);
  // Wall-clock dream lane (worm#67): feed a per-run monotonic counter so
  // identical runs see identical dream timelines no matter when they execute
  // (the browser clock would drift between runs).
  let fakeNow = 0;
  performance.now = () => (fakeNow += 1);
  game.pilotOverride = policyName === "legacy" ? makeLegacyPolicy() : null;

  try {
    setupRun(cfg); // fresh world: chronicle + eco/dream schedule + FORAGER pin
    const counter = { n: 0 };
    let wrapped = wrapGuard(counter);
    let apples = 0;
    let deaths = 0;
    let prevScore = game.score; // 0 after the reset
    for (let t = 0; t < ticks; t++) {
      if (game.stuck !== wrapped) wrapped = wrapGuard(counter);
      stepGame();
      if (game.score < prevScore) deaths++;      // killWorm -> resetGame zeroed it
      else if (game.score > prevScore) apples++; // one fruit eaten
      prevScore = game.score;
    }
    // Fold the still-open episode (resolution "reset") so the run's last
    // wedge is not lost, then drain the guard's corpus store.
    if (game.stuck) game.stuck.onReset(null);
    const episodeLines = corpusJSONL();
    clearCorpus();
    const record = {
      v: 1,
      kind: "run",
      lane: cfg.mode,
      combo: cfg.combo || null,
      seed: cfg.mode === "sandbox" ? cfg.seed : null,
      policy: policyName,
      ticks,
      apples,
      deaths,
      interventions: counter.n,
    };
    return { record, episodeLines };
  } finally {
    Math.random = REAL_RANDOM;
    performance.now = REAL_NOW;
    game.pilotOverride = null;
  }
}

// ------------------------------------------------------------- lane matrix

const ARENA_COMBOS = [];
for (const walls of ["SOLID", "WRAP"]) {
  for (const obstacles of ["CLEAR", "MAZE"]) {
    for (const food of ["SINGLE", "FEAST"]) {
      ARENA_COMBOS.push({ walls, obstacles, food });
    }
  }
}

function laneConfigs(policy, opts) {
  // Deterministic (lane, combo/run index, policy-independent) run seeds so
  // benchmark pairs see identical worlds.
  const configs = [];
  const arenaRuns = opts.runsArena;
  const sandboxRuns = opts.runsSandbox;
  for (let i = 0; i < arenaRuns; i++) {
    const combo = ARENA_COMBOS[i % ARENA_COMBOS.length];
    configs.push({
      mode: "arena",
      walls: combo.walls, obstacles: combo.obstacles, food: combo.food,
      combo: `${combo.walls}/${combo.obstacles}/${combo.food}`,
      seed: null,
      runSeed: (opts.seed * 1000003 + i * 9176 + 11) | 0,
    });
  }
  for (let i = 0; i < sandboxRuns; i++) {
    configs.push({
      mode: "sandbox",
      combo: null,
      seed: (opts.seed + i * 7919) | 0,
      runSeed: (opts.seed * 1000003 + 500000 + i * 6151 + 29) | 0,
    });
  }
  return configs;
}

// ------------------------------------------------------------------- modes

function aggregate(records) {
  const out = {};
  for (const lane of ["arena", "sandbox"]) {
    const rs = records.filter((r) => r.lane === lane);
    const ticks = rs.reduce((a, r) => a + r.ticks, 0) || 1;
    const sum = (k) => rs.reduce((a, r) => a + r[k], 0);
    out[lane] = {
      runs: rs.length,
      apples: rs.length ? sum("apples") / rs.length : 0,
      interventions: sum("interventions"),
      interventions_per_1k: (sum("interventions") / ticks) * 1000,
      deaths: rs.length ? sum("deaths") / rs.length : 0,
    };
  }
  return out;
}

function runMatrix(policyName, opts) {
  const records = [];
  const episodeLines = [];
  const configs = laneConfigs(policyName, opts);
  for (const cfg of configs) {
    const { record, episodeLines: lines } = runEpisode(policyName, cfg, opts.ticks);
    records.push(record);
    if (lines) episodeLines.push(lines);
    if (opts.progress) {
      process.stderr.write(
        `\r  ${policyName}: run ${records.length}/${configs.length} ` +
        `(${cfg.mode}${cfg.combo ? " " + cfg.combo : " seed " + cfg.seed})`);
    }
  }
  if (opts.progress) process.stderr.write("\n");
  return { records, episodeLines: episodeLines.join("\n") };
}

function modeBenchmark(opts) {
  const base = { ...opts };
  const legacy = runMatrix("legacy", base);
  const current = runMatrix("current", base);
  const report = {
    generatedBy: "train/harvest_corpus.mjs --benchmark",
    ticks: opts.ticks,
    seed: opts.seed,
    runs: { arena: opts.runsArena, sandbox: opts.runsSandbox },
    lanes: {
      arena: {
        legacy: aggregate(legacy.records).arena,
        current: aggregate(current.records).arena,
      },
      sandbox: {
        legacy: aggregate(legacy.records).sandbox,
        current: aggregate(current.records).sandbox,
      },
    },
  };
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
}

async function modeHarvest(opts) {
  const { records, episodeLines } = runMatrix(opts.policy, opts);
  const agg = aggregate(records);
  let episodes = episodeLines ? episodeLines.split("\n").filter(Boolean) : [];
  for (const file of opts.mergeBrowser) {
    const text = fs.readFileSync(file, "utf8");
    for (const line of text.split("\n")) {
      const l = line.trim();
      if (!l) continue;
      try {
        const rec = JSON.parse(l);
        if (rec && rec.kind === "run") continue;
        if (rec && Array.isArray(rec.episodes)) {
          for (const ep of rec.episodes) episodes.push(JSON.stringify(ep));
        } else if (rec && rec.startSensors) {
          episodes.push(l);
        }
      } catch { /* unparseable browser export line — skipped */ }
    }
  }
  if (opts.limitEpisodes && episodes.length > opts.limitEpisodes) {
    // Deterministic stride sample across the file (keeps lane/resolution mix).
    const step = episodes.length / opts.limitEpisodes;
    const kept = [];
    for (let i = 0; i < opts.limitEpisodes; i++) {
      kept.push(episodes[Math.floor(i * step)]);
    }
    episodes = kept;
  }
  const outPath = opts.out;
  const body = [...episodes, ...records.map((r) => JSON.stringify(r))].join("\n") + "\n";
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, body);
  const summary = {
    policy: opts.policy,
    ticks: opts.ticks,
    runs: records.length,
    arena: agg.arena,
    sandbox: agg.sandbox,
    episodes: episodes.length,
    out: outPath,
  };
  process.stderr.write(JSON.stringify(summary, null, 2) + "\n");
  if (opts.json) process.stdout.write(JSON.stringify(summary) + "\n");
}

function modeSmoke() {
  const opts = { ticks: 80, runsArena: 4, runsSandbox: 4, seed: 7, progress: false };
  const legacy = runMatrix("legacy", opts);
  const current = runMatrix("current", opts);
  const epCount = (m) =>
    m.episodeLines ? m.episodeLines.split("\n").filter(Boolean).length : 0;
  const report = {
    ok: legacy.records.length === 8 && current.records.length === 8,
    ticks: opts.ticks,
    legacy: { runs: legacy.records.length, episodes: epCount(legacy), ...aggregate(legacy.records) },
    current: { runs: current.records.length, episodes: epCount(current), ...aggregate(current.records) },
  };
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (!report.ok) process.exitCode = 1;
}

// -------------------------------------------------------------------- CLI

function parseArgs(argv) {
  const opts = {
    mode: "harvest",
    policy: "current",
    ticks: 400,
    runs: 5200,
    runsArena: 0,
    runsSandbox: 0,
    seed: 20261209,
    out: fileURLToPath(new URL("../train/corpus/stuck-episodes.jsonl", import.meta.url)),
    mergeBrowser: [],
    limitEpisodes: 0,
    json: false,
    progress: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--benchmark") opts.mode = "benchmark";
    else if (a === "--smoke") opts.mode = "smoke";
    else if (a === "--json") opts.json = true;
    else if (a === "--quiet") opts.progress = false;
    else if (a === "--policy") opts.policy = next();
    else if (a === "--ticks") opts.ticks = parseInt(next(), 10);
    else if (a === "--runs") opts.runs = parseInt(next(), 10);
    else if (a === "--runs-arena") opts.runsArena = parseInt(next(), 10);
    else if (a === "--runs-sandbox") opts.runsSandbox = parseInt(next(), 10);
    else if (a === "--seed") opts.seed = parseInt(next(), 10);
    else if (a === "--out") opts.out = next();
    else if (a === "--merge-browser") opts.mergeBrowser.push(next());
    else if (a === "--limit-episodes") opts.limitEpisodes = parseInt(next(), 10);
    else throw new Error(`unknown argument: ${a}`);
  }
  if (opts.policy !== "current" && opts.policy !== "legacy") {
    throw new Error(`--policy must be current|legacy, got ${opts.policy}`);
  }
  if (opts.mode === "harvest") {
    if (!opts.runsArena && !opts.runsSandbox) {
      // Default split: arena cycles the 12 env combos, sandbox gets 1/5 of
      // the runs on distinct seeds (>= 100 per the issue's work item 1).
      opts.runsArena = Math.max(12, opts.runs - Math.max(120, Math.floor(opts.runs / 5)));
      opts.runsSandbox = Math.max(120, opts.runs - opts.runsArena);
    }
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const t0 = Date.now();
  if (opts.mode === "smoke") return modeSmoke();
  if (opts.mode === "benchmark") return modeBenchmark(opts);
  return modeHarvest(opts);
}

const isMain = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((e) => {
    process.stderr.write(`harvest_corpus: ${e.stack || e}\n`);
    process.exit(1);
  });
}