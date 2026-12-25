#!/usr/bin/env node
// worm#129 (B2) — perf baseline harness: frame pacing, chunk churn and
// theme-switch leaks, measured against the built Spin client.
//
// B2 of epic #127: establish meaningful limits BEFORE performance becomes a
// blocking check. Builds on the B1 visual-smoke harness (PR #163): same
// pinned-Chromium resolution model, same served==built bundle preflight,
// same test-only in-page adapters (seeded Math.random, rAF handling), same
// console allowlist. Where B1 pinned the clock to make PICTURES repeatable,
// this harness pins the clock to make FRAME COSTS repeatable, and adds the
// one lane B1 deliberately froze out: the real requestAnimationFrame loop.
//
// Reproduction (from a fresh main checkout, repo root):
//   npm --prefix ui ci
//   npm --prefix ui run build                              # ui/dist/bundle.js
//   cargo build --target wasm32-wasip2 --release           # embeds the bundle
//   spin up --listen 127.0.0.1:3111 &                      # loopback Spin
//   npm --prefix ui run perf:baseline -- --base-url http://127.0.0.1:3111
//   # three trials per scenario (default), baseline JSON + summary → ui/perf-out/
//
// THE TWO LANES (issue #129 scope 1 — never conflate them):
//   fixed-step lane  rAF stubbed; the harness drives __stepWorm/__voxelStep
//     synchronously on a pinned render clock and times each call in-page.
//     Deterministic: the same pinned scenario must produce IDENTICAL sim
//     counters (chunks generated/evicted, head position) across trials —
//     that equality is a hard contract (checkTrialEquality). Any wall-clock
//     or unseeded-randomness leak into the pump breaks it loudly.
//   real-rAF lane    rAF NOT stubbed; a test-only in-page recorder wraps the
//     product's own requestAnimationFrame registration and records frame
//     timestamps (pacing), callback work ms, and per-frame renderer.info.
//     Non-deterministic by nature — reported as variance, never as truth.
//
// Scenarios (all pinned: viewport 1280×800@1, seed 1337, seeded Math.random
// stream 0x5eed128, /api/world/** blocked, same browser binary + args):
//   fixed-arena-<THEME>   ×3  fixed views, warmup 60 + sample 180 frames
//   fixed-sandbox-<THEME> ×3  same, streamed window (no stepping → no churn)
//   roam-<THEME>          ×3  fixed-step roam: 400 seeded ticks with sim and
//                             render timed separately; chunk churn sampled
//   raf-roam-cyber        ×3  real-rAF roam window (AI pilot wander)
//   cycle-themes          ×3  leak lane: CYBER→GARDEN→VOLCANO→CYBER then
//                             CYBER→VOLCANO→GARDEN→CYBER (all three themes,
//                             both directions) in one arena session; same-
//                             theme revisits must restore the structural
//                             census/info within the leak bounds
//   loop-parity           ×1  full recorder vs counter-only wrapper vs
//                             unwrapped product + lightweight frame observer;
//                             all rates use counts / measured wall time
//
// Limit model (issue #129 scope 3):
//   - Three trials per scenario → median-of-medians + worst p95, and a
//     RELATIVE warning band from cross-trial variance (MAD-based; see
//     perf-stats.mjs). Warnings establish the limit; they do not fail a
//     clean run.
//   - Absolute per-frame ceilings (FIXED_RENDER / ROAM_SIM / RAF_WORK /
//     RAF_PACING below) are runner-pinned SwiftShader sanity limits derived
//     from the measured baseline × a safety factor. They catch regressions
//     and perturbations; they are NOT portable GPU truth.
//   - GPU honesty: the manifest records the WebGL adapter string. Under
//     headless SwiftShader every frame-ms number here is software-raster
//     evidence; real-GPU performance is reported UNAVAILABLE, never guessed.
//   - Spector.js deliberately NOT used: it would add a runtime/capture
//     dependency and its capture overhead distorts exactly the pacing this
//     harness measures. Per-frame work ms + renderer.info + scene census
//     answer the baseline questions without it (issue: "only if useful").
//
// Contracts (hard — a clean run exits 1 if any trips):
//   H1 renderer    real WebGL (mode 3d, ready) in every scenario
//   H2 errors      zero page errors, zero unwhitelisted console errors
//   H3 ceilings    per-frame p95 ≤ the documented SwiftShader ceilings (the
//                  worm#369 host-drift gate may classify an in-window raf
//                  pacing breach with healthy work p95 as a warning)
//   H4 leaks       same-theme revisits restore structural census/info within
//                  the leak bounds (retained pools / artificial delays fail)
//   H5 churn       roam chunk window stays within the MECHANICAL bound
//                  (loaded ≤ 169 = the radius-5 eviction ring). Eviction and
//                  churn counters are collected metrics: evicted=0 or a
//                  re-decode thrash rate are WARNINGS (measured findings —
//                  GARDEN+RAIN invalidation thrash, frozen-focus roams),
//                  never hard failures
//   H6 determinism fixed-step roam counters identical across trials.
//                  Fixed-step lanes quiesce the wall-clock dream scheduler
//                  (#67) via dev-only __perfQuiesceDreams: for seed 1337
//                  its first sweep lands ~106.7 s wall after page load —
//                  right at the fixed-step trial-window edge — so without
//                  the quiesce H6 measured machine-load-dependent dream
//                  timing (measured cross-trial divergence on main@bee50f7,
//                  GARDEN/VOLCANO roams) instead of the pinned lane. The
//                  real-rAF lane keeps the scheduler live.
//   H7 parity      recorder vs counter-only measured rates within 20%
// Warnings (relative bands, loop half-drift, unwrapped-rate agreement): recorded,
// printed, never fatal — they are the limits being established.
//
// Failure-proof knobs (each MUST make the run exit non-zero — the harness
// asserts the limit, these knobs violate it on purpose):
//   --perturb-delay <ms>        busy-wait INSIDE every sampled frame's timed
//                               bracket (both lanes) → frame p95 must exceed
//                               the ceiling (the channel a real regression
//                               travels — verified by the proof runs)
//   --perturb-retained-pool     harness-served three.js adapter wraps
//                               Object3D.prototype.clear (decorGroup.clear is
//                               the renderer's only Object3D clear) so theme
//                               switches RETAIN the previous decor pool →
//                               the leak contract must fire. The product
//                               bundle is untouched; the adapter exists only
//                               in the proof context's route interception.
// Proof runs disable the worm#369 pacing drift gate, so every perturbation
// still trips a hard failure (exit non-zero) — the gate only ever applies to
// clean runs.
// There is deliberately no baseline-update mode: baselines are attached to
// the PR as evidence, never committed (ui/perf-out/ is gitignored).
//
// Exit codes: 0 = clean run (warnings allowed), 1 = contract failure(s) or
// proof mode that failed to detect its perturbation, 2 = setup error
// (Spin unreachable, stale bundle, missing browser, bad args).

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  median as medianOf,
  summarizeFrameMs, checkFrameBudget, checkLeakGrowth,
  checkChunkBounds, checkTrialEquality, checkLoopParity,
  aggregateScenario, formatSummaryMd,
} from "./perf-stats.mjs";
import {
  BROWSER_ARGS,
  SetupError,
  UsageError,
  gitCommit,
  preflightSpin as preflight,
  resolveBrowser,
} from "../e2e/lib/spin-harness.mjs";

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));
const UI_DIR = resolve(SCRIPT_DIR, "..");

// ---- Pinned measurement parameters (the whole point of the harness) --------
const VIEWPORT = { width: 1280, height: 800 };   // same resolution every trial
const DEVICE_SCALE = 1;
const WORLD_SEED = 1337;          // pinned world seed (B1's, the UI default)
const RANDOM_SEED = 0x5eed128;    // seeded Math.random override (B1 adapter)
const RENDER_DT = 1 / 60;
const RENDER_CLOCK_T0 = 1000;     // pinned render-clock base (ms) for pumps
const WARMUP_FRAMES = 60;         // fixed views: damping/particle settle
const SAMPLE_FRAMES = 180;        // fixed views: sampled frames per trial
const CYCLE_WARMUP = 30;          // leak lane: shorter warmup per phase
const CYCLE_SAMPLES = 60;         // leak lane: sampled frames per phase
const ROAM_TICKS = 400;           // fixed-step roam: seeded ticks per trial
const ROAM_WARMUP = 30;           // roam: initial-stream settle frames
const RAF_WINDOW_MS = 15_000;     // real-rAF roam window (wall-clock by design)
const PARITY_WINDOW_MS = 12_000;  // loop-parity windows
const PAGE_TIMEOUT_MS = 60_000;
const BOOT_TIMEOUT_MS = 90_000;   // CDN-loaded Three.js gets a generous budget
const TRANSITION_SETTLE_MS = 4000;
const THREE_URL = "https://cdn.jsdelivr.net/npm/three@0.169.0/build/three.module.js";
const THREE_URL_ALT = "https://unpkg.com/three@0.169.0/build/three.module.js";

// ---- Absolute per-frame ceilings (SwiftShader sanity limits) ----------------
// DERIVATION (issue #129 "define relative warning bands from variance"):
// these are NOT portable performance targets. They are the worst measured
// clean-baseline p95 on the pinned runner (bosgame headless Chromium,
// SwiftShader software raster, 1280×800@1, seed 1337) × a documented safety
// factor, rounded up. Scan run 2026-12-12 (1 trial, all scenarios):
//   fixed/roam render p95: worst 15.51 ms (roam-garden)        ×3    → 50 ms
//   roam sim p95:          worst  4.80 ms (roam-garden)        ×3    → 25 ms (floor)
//   real-rAF work p95:     worst 16.45 ms (raf-roam-cyber)     ×3    → 50 ms
//   real-rAF pacing p95:   worst 333.28 ms (raf-roam-cyber)    ×1.25 → 425 ms
// Pacing gets the tight factor because it is the true end-to-end cadence
// (rasterization-bound, load-sensitive); the relative warning band carries
// the drift evidence for that lane. Their job is to catch regressions and
// perturbations (an artificial delay or retained pool that moves frame cost
// by multiples), not to encode GPU truth. Recalibrate only by re-running the
// clean baseline on the same runner and re-deriving with the same factors.
//
// HOST-DRIFT GATE (worm#369): the 2026-12-24 re-measurement on this runner
// (main a808a6d, 3 trials) put raf-roam-cyber pacing p95 at 383.33 / 465.77 /
// 481.63 ms — 2/3 trials breach the 425 ms ceiling while work p95 stayed at
// 14.00–16.94 ms (historical work worst 16.45 ms): frame WORK has not
// drifted, only frame-DELIVERY pacing (host/compositor stalls; the breach
// reproduces on unmerged main, so it is host-state drift, not a product
// regression). The bound is NOT recalibrated from a drifted, non-uniform run
// (the rule above requires a clean baseline), so a breach is classified
// instead:
//   host-drift window: pacing p95 ≤ 650 ms (ceiling × 1.5, rounded up to
//   25 ms) AND work p95 ≤ the work ceiling → drift classification: warning +
//   entry.pacingDrift manifest annotation, never a hard failure.
// Fail closed: a breach beyond the window, an unhealthy work p95, missing
// samples, or any --perturb-* proof run (gate disabled — the proof controls
// must exit non-zero) still hard-fails. The gate distinguishes known host
// drift from regressions; it does not widen the bound.
const FIXED_RENDER_P95_CEILING_MS = 50;   // fixed-step render-call p95 (fixed + roam lanes)
const ROAM_SIM_P95_CEILING_MS = 25;       // per-tick stepGame p95 (sim lane)
const RAF_WORK_P95_CEILING_MS = 50;       // real-rAF callback work p95
const RAF_PACING_P95_CEILING_MS = 425;    // real-rAF inter-frame pacing p95
// worm#369 host-drift gate window (derivation + rationale in the header
// block): a raf pacing breach ≤ this bound WITH healthy work p95 classifies
// as host/compositor drift (warning + entry.pacingDrift), never a hard
// failure. Proof mode (--perturb-*) disables the gate.
const RAF_PACING_DRIFT_MAX_MS = 650;

// Single-frame stall detector (WARNING, not hard): any sampled frame over
// this is reported with its index. The scan measured a deterministic VOLCANO
// stall — 14.9 s (arena) / 20.6 s (sandbox) at sample index 83 in every
// scene and trial: a time-gated VOLCANO effect (~3.4 s into the pinned render
// clock) compiling its shader under SwiftShader. p95/bands govern the limits;
// the stall warning keeps one-off spikes visible instead of buried in `max`.
const STALL_CEILING_MS = 5000;

// ---- Theme-switch leak bounds (structural keys, same-theme revisit) ---------
// Clean runs rebuild decor deterministically (seeded stream rewound per
// phase): structural growth on revisit is ~0. Bounds carry ≥8× headroom over
// the measured clean growth; a retained decor pool adds ≥100 objects per
// phase and trips every bound here. Stateful keys (visible/instances —
// ambient particle aliveness drifts in-session) are REPORTED, never bound.
const LEAK_BOUNDS = { objects: 32, meshes: 32, instanced: 8, points: 4, lines: 4, sprites: 4, geometries: 12, textures: 6 };

// Chunk window bound — MECHANICAL: the renderer builds its stream with
// radius 5 (renderer.js: `createChunkStream(game.seed, 5, …)`); ensure()
// decodes the 11×11 ring and evicts beyond lim = radius+1 = 6, so the cache
// holds at most (2·6+1)² = 169 chunks no matter how far the worm roams. The
// scan observed a 121–144 oscillation (steady ring + partial overlap windows
// as the focus chunk moves).
const CHUNK_MAX_LOADED = 169;
// Churn-rate warning threshold (invalidation-thrash detector): re-decodes per
// simulated tick. Clean roams measured ≤ ~1.5/tick (CYBER 579/400, VOLCANO
// 579/400); GARDEN+RAIN measured ~66/tick — the weather-coating ledger rev
// bumps invalidate the whole cache nearly every tick (26.5k re-decodes over
// 400 ticks, evicted 0 because invalidation preempts the eviction ring).
// Reported as a warning: a measured product finding for follow-up, never a
// harness failure.
const CHURN_REDECODED_PER_TICK_WARN = 5;

// Loop-parity tolerances (all controls use measured wall-clock rates).
const PARITY_RATE_MAX_REL_DIFF = 0.20;
const PARITY_HALF_DRIFT_MAX = 0.20;
const PARITY_UNWRAPPED_MAX_REL_DIFF = 0.25; // warning: observer overhead + run noise

// Console-error allowlist (identical rationale to B1's visual-smoke.mjs).
const CONSOLE_ALLOWLIST = [
  /net::ERR_FAILED/,          // harness aborts /api/world/** (isolation)
  /net::ERR_NETWORK_CHANGED/, // known host-level CDN flap; product recovers
  /favicon\.ico/,             // Spin 404s it; index.html declares none
];

// ---- Scenario tables ---------------------------------------------------------
// Weather pinned per theme to that theme's signature weather (B1's table).
const THEMES = ["CYBER", "GARDEN", "VOLCANO"];
const THEME_WEATHER = { CYBER: "CLEAR", GARDEN: "RAIN", VOLCANO: "EMBERFALL" };

const FIXED_CASES = [];
for (const mode of ["arena", "sandbox"]) {
  for (const theme of THEMES) {
    FIXED_CASES.push({
      name: `fixed-${mode}-${theme.toLowerCase()}`,
      kind: "fixed", theme, mode, weather: THEME_WEATHER[theme],
    });
  }
}
const ROAM_CASES = THEMES.map((theme) => ({
  name: `roam-${theme.toLowerCase()}`,
  kind: "roam", theme, mode: "sandbox", weather: THEME_WEATHER[theme],
}));
const RAF_CASES = [{
  name: "raf-roam-cyber",
  kind: "raf", theme: "CYBER", mode: "sandbox", weather: THEME_WEATHER.CYBER,
}];
// Leak lane: all three themes, BOTH directions, one arena session. Forward
// cycle C→G→V→C, then reverse cycle C→V→G→C (the shared middle C is sampled
// once more as the reverse-cycle anchor). Same-theme revisit pairs:
// C(0)→C(3), C(3)→C(6), G(1)→G(5), V(2)→V(4) — every pair must restore the
// structural census/info within LEAK_BOUNDS. Arena (not sandbox) isolates
// theme switching from streaming evolution (B1's round-trip rationale).
const CYCLE_PHASES = [
  { theme: "CYBER" }, { theme: "GARDEN" }, { theme: "VOLCANO" }, { theme: "CYBER" },
  { theme: "VOLCANO" }, { theme: "GARDEN" }, { theme: "CYBER" },
];
const CYCLE_REVISITS = [[0, 3], [3, 6], [1, 5], [2, 4]];

const ALL_CASE_NAMES = [
  ...FIXED_CASES.map((c) => c.name),
  ...ROAM_CASES.map((c) => c.name),
  ...RAF_CASES.map((c) => c.name),
  "cycle-themes",
  "loop-parity",
];

// Shared BROWSER_ARGS imported from ../e2e/lib/spin-harness.mjs.

// ---- CLI ---------------------------------------------------------------------
function parseArgs(argv) {
  const opts = {
    baseUrl: process.env.WORM_PERF_BASE_URL || "http://127.0.0.1:3000",
    out: null,
    trials: 3,
    cases: null,
    frames: null,          // override sampled frames (fixed views)
    roamTicks: null,       // override roam ticks
    rafWindowMs: null,     // override rAF window
    perturbDelayMs: 0,     // failure proof: busy-wait per frame
    perturbRetainedPool: false, // failure proof: retained decor pool
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base-url") opts.baseUrl = argv[++i];
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--trials") opts.trials = Math.max(1, parseInt(argv[++i], 10) || 1);
    else if (a === "--cases") opts.cases = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--frames") opts.frames = Math.max(1, parseInt(argv[++i], 10) || SAMPLE_FRAMES);
    else if (a === "--roam-ticks") opts.roamTicks = Math.max(10, parseInt(argv[++i], 10) || ROAM_TICKS);
    else if (a === "--raf-window") opts.rafWindowMs = Math.max(1000, parseInt(argv[++i], 10) || RAF_WINDOW_MS);
    else if (a === "--perturb-delay") {
      const v = parseInt(argv[++i], 10);
      if (!Number.isFinite(v) || v <= 0) throw new UsageError("--perturb-delay needs a positive ms value");
      opts.perturbDelayMs = v;
    } else if (a === "--perturb-retained-pool") opts.perturbRetainedPool = true;
    else if (a === "--help" || a === "-h") { printUsage(); process.exit(0); }
    else throw new UsageError(`unknown argument: ${a}`);
  }
  return opts;
}

function printUsage() {
  console.log(`usage: node scripts/perf-baseline.mjs [options]
  --base-url <url>          loopback Spin base URL (default http://127.0.0.1:3000)
  --out <dir>               output directory (default perf-out/run-<UTC stamp>)
  --trials <n>              trials per scenario (default 3, same runner+resolution)
  --cases <csv>             comma-separated subset of: ${ALL_CASE_NAMES.join(", ")}
  --frames <n>              override sampled frames for fixed views (default ${SAMPLE_FRAMES})
  --roam-ticks <n>          override roam ticks (default ${ROAM_TICKS})
  --raf-window <ms>         override real-rAF window (default ${RAF_WINDOW_MS})
  --perturb-delay <ms>      FAILURE PROOF: busy-wait per frame (must trip ceilings)
  --perturb-retained-pool   FAILURE PROOF: theme switches retain decor (must trip leaks)`);
}

// Browser resolution, Spin preflight, and gitCommit live in ../e2e/lib/spin-harness.mjs.

// ---- In-page test-only adapters (product code untouched) ----------------------
// Seeded Math.random + optional rAF stub (fixed lane) and/or the rAF recorder
// (real lane). Same stream/algorithm as B1 so both harnesses agree on what
// "seeded" means.
function makeInitScript({ rafStub, rafRecorder, rafObserver = false }) {
  const parts = [`(() => {`];
  parts.push(`{
    const SEED = ${RANDOM_SEED} >>> 0;
    let a = SEED;
    Math.random = function wormPerfSeededRandom() {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    window.__wormPerfResetRandom = () => { a = SEED; };
  }`);
  if (rafStub) {
    parts.push(`// Fixed-step lane: freeze the wall-clock frame loop; the harness
    // pumps __stepWorm/__voxelStep synchronously on a pinned clock instead.
    window.requestAnimationFrame = function wormPerfRafStub() { return 0; };
    window.cancelAnimationFrame = function wormPerfCafStub() {};`);
  }
  if (rafRecorder) {
    parts.push(`// Real-rAF lane: test-only recorder wrapping the product's rAF
    // registration. mode off|counter|full; counter = count frames only (the
    // loop-parity control); full = timestamps + work ms + renderer.info.
    window.__wormPerfRaf = { mode: "off", delayMs: 0, frames: 0, delaySpins: 0, ts: [], workMs: [], calls: [], triangles: [], geometries: [], textures: [], programs: [], startedAt: null, endedAt: null };
    (function installWormPerfRafRecorder() {
      const orig = window.requestAnimationFrame.bind(window);
      const S = window.__wormPerfRaf;
      window.requestAnimationFrame = function wormPerfRafTracked(cb) {
        return orig(function wormPerfRafTrackedCb(ts) {
          if (S.mode === "off") return cb(ts);
          S.frames++;
          if (S.mode === "counter") return cb(ts);
          const t0 = performance.now();
          try {
            cb(ts);
            if (S.delayMs > 0) {
              // Failure proof: the busy-wait lands INSIDE the callback's
              // timed span — an artificial frame-cost regression must show
              // up in workMs/p95 (and in the next frame's pacing), the same
              // channels a real stall travels.
              const end = performance.now() + S.delayMs;
              let x = 0;
              while (performance.now() < end) x++;
              S.delaySpins += x;
            }
          } finally {
            const t1 = performance.now();
            S.ts.push(ts);
            S.workMs.push(t1 - t0);
            const st = window.__perfStats ? window.__perfStats() : null;
            if (st) {
              S.calls.push(st.calls); S.triangles.push(st.triangles);
              S.geometries.push(st.geometries); S.textures.push(st.textures);
              S.programs.push(st.programs);
            }
          }
        });
      };
      window.__wormPerfRafStart = (mode, delayMs) => {
        S.mode = mode; S.delayMs = delayMs || 0;
        S.frames = 0; S.delaySpins = 0;
        S.ts.length = 0; S.workMs.length = 0;
        S.calls.length = 0; S.triangles.length = 0;
        S.geometries.length = 0; S.textures.length = 0; S.programs.length = 0;
        S.startedAt = performance.now(); S.endedAt = null;
      };
      window.__wormPerfRafStop = () => { S.mode = "off"; S.endedAt = performance.now(); };
    })();`);
  }
  if (rafObserver) {
    parts.push(`{
      // Unwrapped-product control: one lightweight observer, no callback wrapper.
      const raf = window.requestAnimationFrame.bind(window);
      const caf = window.cancelAnimationFrame.bind(window);
      const S = window.__wormPerfBare = { frames: 0, startedAt: null, endedAt: null, rafId: null };
      window.__wormPerfBareStart = () => {
        S.frames = 0; S.startedAt = performance.now(); S.endedAt = null;
        const count = () => { S.frames++; S.rafId = raf(count); };
        S.rafId = raf(count);
      };
      window.__wormPerfBareStop = () => {
        caf(S.rafId);
        S.endedAt = performance.now();
      };
    }`);
  }
  parts.push(`})();`);
  return parts.join("\n");
}

// Fixed-step sampler: runs ENTIRELY in-page (one round trip per scenario
// trial) so no driver latency lands inside the timed regions. Times each
// __stepWorm/__voxelStep call, samples renderer.info per frame via the inert
// __perfStats hook, and samples chunk stats every `chunkEvery` ticks.
const SAMPLER_SRC = `window.__wormPerfSample = (opts) => {
  const out = { renderMs: [], simMs: [], calls: [], triangles: [], geometries: [], textures: [], programs: [], chunkSamples: [], delaySpins: 0, frames: 0 };
  const dt = opts.dt, t0 = opts.t0, warmup = opts.warmup, total = warmup + opts.frames;
  for (let i = 0; i < total; i++) {
    const t = t0 + i * 16.7;
    const s0 = performance.now();
    if (opts.stepPerFrame) window.__stepWorm(1);
    const s1 = performance.now();
    window.__voxelStep(1, dt, t);
    if (opts.delayMs > 0) {
      // Failure proof: the busy-wait lands INSIDE the timed bracket — an
      // artificial frame-cost regression must show up in renderMs/p95, the
      // same channel a real regression travels.
      const end = performance.now() + opts.delayMs;
      let x = 0;
      while (performance.now() < end) x++;
      out.delaySpins += x;
    }
    const s2 = performance.now();
    if (opts.stepPerFrame) out.simMs.push(s1 - s0);
    if (i >= warmup) {
      out.renderMs.push(s2 - s1);
      out.frames++;
      const st = window.__perfStats ? window.__perfStats() : null;
      if (st) {
        out.calls.push(st.calls); out.triangles.push(st.triangles);
        out.geometries.push(st.geometries); out.textures.push(st.textures);
        out.programs.push(st.programs);
      }
    }
    if (opts.chunkEvery && window.__sandboxState && i % opts.chunkEvery === 0) {
      const sb = window.__sandboxState();
      const ch = sb && sb.sandbox && sb.sandbox.chunks;
      if (ch) out.chunkSamples.push({ i, loaded: ch.loaded, generated: ch.generated, evicted: ch.evicted, redecoded: ch.redecoded });
    }
  }
  return out;
};`;

// Pool/structure probe: the "visible pool counts" + structural census the
// leak lane bands. Stateful pool counts are reported; structural keys are
// what checkLeakGrowth binds. Shapes verified against main.js/__voxelDebug
// (no pocketsAlive key exists — weatherFx carries precip state) and
// __sandboxState().sandbox (renderer.js sandboxDebug).
async function probeScene(page) {
  return page.evaluate(() => {
    const dbg = window.__voxelDebug();
    const sb = window.__sandboxState();
    const sand = sb && sb.sandbox;
    return {
      census: window.__sceneCensus ? window.__sceneCensus() : null,
      info: window.__perfStats ? window.__perfStats() : null,
      mode: dbg.mode,
      ready: dbg.ready,
      theme: dbg.theme,
      weather: dbg.weather,
      pools: {
        dustAlive: dbg.dustAlive, trailAlive: dbg.trailAlive, rainAlive: dbg.rainAlive,
        spineCount: dbg.spineCount, reticleCount: dbg.reticleCount,
        fruitCarried: dbg.fruitCarried,
        blocks: sand ? sand.blocks : null, props: sand ? sand.props : null,
        towers: sand && sand.structures ? sand.structures.towers : null,
        chunks: sand && sand.chunks ? { loaded: sand.chunks.loaded, generated: sand.chunks.generated, evicted: sand.chunks.evicted, redecoded: sand.chunks.redecoded } : null,
      },
      head: sb ? sb.head : null,
      score: dbg.score,
      gameOver: !document.getElementById("gameover-overlay").classList.contains("hidden"),
    };
  });
}

// WebGL adapter honesty probe: reads the PRODUCT canvas's own context (same
// adapter three.js renders on) so the SwiftShader-vs-GPU split is evidence,
// not assumption.
async function probeGpu(page) {
  return page.evaluate(() => {
    const cv = document.getElementById("voxel-canvas");
    if (!cv) return { adapterRenderer: null, swiftshader: null, note: "no voxel canvas" };
    const gl = cv.getContext("webgl2") || cv.getContext("webgl");
    if (!gl) return { adapterRenderer: null, swiftshader: null, note: "no WebGL context on product canvas" };
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const rendererStr = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
    return {
      adapterRenderer: rendererStr,
      swiftshader: /swiftshader/i.test(rendererStr),
      note: ext ? "UNMASKED_RENDERER_WEBGL" : "RENDERER (debug ext unavailable)",
    };
  });
}

// Wait for deterministic end states (B1's settleUi, verbatim semantics).
async function settleUi(page) {
  await page.waitForFunction(() => {
    const t = document.getElementById("toast");
    return !t || t.classList.contains("hidden");
  }, null, { polling: 100, timeout: 10_000 }).catch(() => {
    // A stuck toast is not a measurement blocker by itself.
  });
  await page.evaluate((timeoutMs) => Promise.race([
    Promise.all(
      document.getAnimations()
        .filter((a) => a instanceof CSSTransition)
        .map((a) => a.finished.catch(() => {}))
    ),
    new Promise((res) => setTimeout(res, timeoutMs)),
  ]), TRANSITION_SETTLE_MS);
  await page.evaluate(() => document.fonts.ready);
}

async function bootPage(page, baseUrl) {
  await page.goto(baseUrl + "/", { waitUntil: "load", timeout: PAGE_TIMEOUT_MS });
  // onload installs every debug hook last (__serverWorld is the final
  // statement of window.onload) — polling, because the fixed lane stubs rAF.
  await page.waitForFunction(() => typeof window.__serverWorld === "function", null, {
    polling: 250, timeout: BOOT_TIMEOUT_MS,
  });
}

async function applyCaseSetup(page, spec) {
  await page.evaluate(() => window.__wormPerfResetRandom && window.__wormPerfResetRandom());
  // worm#365: boot, theme hops and mode flips re-roll the world seed —
  // world-identity actions first, explicit pin LAST through the production
  // control so the trial runs on WORLD_SEED (workload determinism).
  const st = await page.evaluate(() => window.__sandboxState());
  const wantSandbox = spec.mode === "sandbox";
  if (wantSandbox !== st.on) {
    await page.click("#btn-sandbox");
  }
  await page.click(`[data-attr="theme"] [data-val="${spec.theme}"]`);
  await page.click(`[data-attr="weather"] [data-val="${spec.weather}"]`);
  await page.fill("#sandbox-seed", String(WORLD_SEED));
  await page.click("#btn-sandbox-seed"); // explicit pin: rebuild on WORLD_SEED
  await settleUi(page);
}

function whitelistedConsoleError(text) {
  return CONSOLE_ALLOWLIST.some((re) => re.test(text));
}

function newErrorListeners(page, entry) {
  page.on("pageerror", (e) => entry.errors.push(String((e && e.stack) || e)));
  page.on("console", (m) => {
    if (m.type() === "error") entry.consoleErrors.push(m.text());
  });
}

// The retained-pool proof adapter: harness-served three.module.js copy with a
// tiny appended wrapper. decorGroup.clear() is the renderer's ONLY Object3D
// clear (all other .clear() calls are Map/Set), so wrapping Object3D clear
// behind a window flag targets decor retention exactly. The flag defaults
// off; the proof context turns it on before theme cycling. Product bundle
// untouched — this rides the same route-interception channel B1's ecosystem
// used for CDN stability.
async function fetchRetainAdapterThree() {
  let body = null;
  for (const url of [THREE_URL, THREE_URL_ALT]) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (res.ok) { body = await res.text(); break; }
    } catch { /* try the next CDN */ }
  }
  if (!body) {
    throw new SetupError(
      `--perturb-retained-pool needs the three@0.169.0 module source to wrap; ` +
      `both CDN sources failed (${THREE_URL}, ${THREE_URL_ALT}).`
    );
  }
  const adapter = `

// worm#129 test-only perf adapter (harness-served copy, NOT product code).
// --perturb-retained-pool proof: when __wormPerfRetainDecor is on, Object3D
// .clear() becomes a no-op so theme switches RETAIN the previous decor pool
// (decorGroup.clear is the renderer's only Object3D clear). Off by default.
window.__wormPerfRetainDecor = false;
const wormPerfOrigClear = Object3D.prototype.clear;
Object3D.prototype.clear = function wormPerfClearWrapper() {
  if (window.__wormPerfRetainDecor && this.isGroup && this.children.length > 0) return this;
  return wormPerfOrigClear.call(this);
};
`;
  return body + adapter;
}

// ---- Scenario runners ----------------------------------------------------------

/** One fixed-step scenario trial: boot → setup → in-page sampler → probes. */
async function runFixedTrial(browser, spec, opts, trial, gpuOut) {
  const entry = {
    name: spec.name, kind: spec.kind, theme: spec.theme, mode: spec.mode,
    weather: spec.weather, seed: WORLD_SEED, trial,
    warmupFrames: spec.kind === "roam" ? ROAM_WARMUP : WARMUP_FRAMES,
    frames: spec.kind === "roam" ? (opts.roamTicks || ROAM_TICKS) : (opts.frames || SAMPLE_FRAMES),
    roamTicks: spec.kind === "roam" ? (opts.roamTicks || ROAM_TICKS) : 0,
    renderClockT0: RENDER_CLOCK_T0,
    failures: [], errors: [], consoleErrors: [],
  };
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE });
  await context.route("**/api/world/**", (route) => route.abort());
  await context.addInitScript(makeInitScript({ rafStub: true, rafRecorder: false }));
  const page = await context.newPage();
  newErrorListeners(page, entry);
  try {
    await bootPage(page, opts.baseUrl);
    await applyCaseSetup(page, spec);
    // Fixed-step lanes pin the sim to the seeded core: quiesce the
    // wall-clock dream scheduler (#67) so the roam determinism contract
    // asserts what this lane pins, not machine-load-dependent dream
    // timing (measured: seed 1337 first sweep ~106.7 s wall after page
    // load — right at the trial-window edge; see main.js hook comment).
    entry.dreamsQuiesced = await page.evaluate(() => window.__perfQuiesceDreams());
    if (!gpuOut.value) gpuOut.value = await probeGpu(page);
    await page.evaluate(SAMPLER_SRC);
    const stepPerFrame = spec.kind === "roam";
    const frames = stepPerFrame ? 0 : (opts.frames || SAMPLE_FRAMES);
    const ticks = stepPerFrame ? (opts.roamTicks || ROAM_TICKS) : 0;
    if (stepPerFrame) {
      // Roam drives the tick loop itself (sim + render timed per tick, chunk
      // samples every ticks/8). page.evaluate carries no timeout — the long
      // in-page loop runs to completion; only the boot/setup waits above are
      // bounded (explicit timeouts on every waitForFunction).
      entry.sampled = await page.evaluate(
        ([o]) => {
          const out = { renderMs: [], simMs: [], chunkSamples: [], chunkStart: null, chunkFinal: null, chunkPeakLoaded: null, invalidChunks: false, delaySpins: 0, frames: 0 };
          const dt = o.dt, t0 = o.t0;
          const chunkSnapshot = (i) => {
            const ch = window.__sandboxState()?.sandbox?.chunks;
            if (!ch || !Number.isFinite(ch.loaded)) { out.invalidChunks = true; return null; }
            out.chunkPeakLoaded = Math.max(out.chunkPeakLoaded ?? 0, ch.loaded);
            return { i, loaded: ch.loaded, generated: ch.generated, evicted: ch.evicted, redecoded: ch.redecoded };
          };
          for (let i = 0; i < o.warmup; i++) window.__voxelStep(1, dt, t0 + i * 16.7);
          out.chunkStart = chunkSnapshot(-1);
          for (let i = 0; i < o.ticks; i++) {
            const t = t0 + (o.warmup + i) * 16.7;
            const s0 = performance.now();
            window.__stepWorm(1);
            const s1 = performance.now();
            window.__voxelStep(1, dt, t);
            if (o.delayMs > 0) {
              // Failure proof: INSIDE the timed bracket (see SAMPLER_SRC).
              const end = performance.now() + o.delayMs;
              let x = 0;
              while (performance.now() < end) x++;
              out.delaySpins += x;
            }
            const s2 = performance.now();
            out.simMs.push(s1 - s0);
            out.renderMs.push(s2 - s1);
            out.frames++;
            // Read every tick outside the timed brackets; retain only periodic
            // snapshots plus the final tick, but enforce the whole-run peak.
            const chunk = chunkSnapshot(i);
            if (i % o.chunkEvery === 0 || i === o.ticks - 1) {
              if (chunk) out.chunkSamples.push(chunk);
            }
            out.chunkFinal = chunk;
          }
          return out;
        },
        [{ dt: RENDER_DT, t0: RENDER_CLOCK_T0, warmup: ROAM_WARMUP, ticks, chunkEvery: Math.max(1, Math.floor(ticks / 8)), delayMs: opts.perturbDelayMs }]
      );
    } else {
      // Fixed views: the in-page frame sampler (warmup + sampled frames on
      // the pinned render clock; no sim stepping → no chunk churn).
      entry.sampled = await page.evaluate(
        (o) => window.__wormPerfSample(o),
        { dt: RENDER_DT, t0: RENDER_CLOCK_T0, warmup: WARMUP_FRAMES, frames, stepPerFrame: false, chunkEvery: 0, delayMs: opts.perturbDelayMs }
      );
    }
    entry.probe = await probeScene(page);
    entry.frameMsSummary = summarizeFrameMs(entry.sampled.renderMs);
    entry.simMsSummary = entry.sampled.simMs.length ? summarizeFrameMs(entry.sampled.simMs) : null;
  } catch (e) {
    entry.failures.push(`harness error: ${e.message}`);
    entry.errors.push(String((e && e.stack) || e));
  } finally {
    await context.close().catch(() => {});
  }
  return entry;
}

/** One real-rAF scenario trial. */
async function runRafTrial(browser, spec, opts, trial, gpuOut) {
  const entry = {
    name: spec.name, kind: "raf", theme: spec.theme, mode: spec.mode,
    weather: spec.weather, seed: WORLD_SEED, trial,
    windowMs: opts.rafWindowMs || RAF_WINDOW_MS,
    failures: [], errors: [], consoleErrors: [],
  };
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE });
  await context.route("**/api/world/**", (route) => route.abort());
  // Real-rAF lane: NO rAF stub — the product's own loop runs. Recorder wraps
  // its rAF registration (test-only; off until the harness starts the window).
  await context.addInitScript(makeInitScript({ rafStub: false, rafRecorder: true }));
  const page = await context.newPage();
  newErrorListeners(page, entry);
  try {
    await bootPage(page, opts.baseUrl);
    await applyCaseSetup(page, spec);
    if (!gpuOut.value) gpuOut.value = await probeGpu(page);
    entry.failures.push(...checkRendererProbe(await probeScene(page)));
    page.setDefaultTimeout(entry.windowMs + 60_000);
    // The measurement window IS wall-clock by design (this is the real-rAF
    // lane); everything before it is resource/transition waits, never sleeps.
    await page.evaluate(([mode, delayMs]) => window.__wormPerfRafStart(mode, delayMs),
      ["full", opts.perturbDelayMs]);
    await page.waitForTimeout(entry.windowMs);
    entry.raf = await page.evaluate(() => {
      window.__wormPerfRafStop();
      const S = window.__wormPerfRaf;
      return {
        frames: S.frames, delaySpins: S.delaySpins, startedAt: S.startedAt, endedAt: S.endedAt,
        ts: S.ts, workMs: S.workMs, calls: S.calls, triangles: S.triangles,
        geometries: S.geometries, textures: S.textures, programs: S.programs,
      };
    });
    entry.workMsSummary = summarizeFrameMs(entry.raf.workMs);
    const pacing = [];
    for (let i = 1; i < entry.raf.ts.length; i++) pacing.push(entry.raf.ts[i] - entry.raf.ts[i - 1]);
    entry.pacingMsSummary = summarizeFrameMs(pacing);
    entry.probe = await probeScene(page);
  } catch (e) {
    entry.failures.push(`harness error: ${e.message}`);
    entry.errors.push(String((e && e.stack) || e));
  } finally {
    await context.close().catch(() => {});
  }
  return entry;
}

/** One leak-lane trial: full both-direction theme cycle in one context. */
async function runCycleTrial(browser, opts, trial, gpuOut, threeSource) {
  const entry = {
    name: "cycle-themes", kind: "cycle", mode: "arena", seed: WORLD_SEED, trial,
    warmupFrames: CYCLE_WARMUP, frames: CYCLE_SAMPLES,
    failures: [], errors: [], consoleErrors: [], phases: [],
  };
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE });
  await context.route("**/api/world/**", (route) => route.abort());
  if (threeSource) {
    // Retained-pool proof: harness-served three copy with the clear() wrapper.
    await context.route("**/three@0.169.0/build/three.module.js", (route) =>
      route.fulfill({ status: 200, contentType: "text/javascript", body: threeSource }));
  }
  await context.addInitScript(makeInitScript({ rafStub: true, rafRecorder: false }));
  const page = await context.newPage();
  newErrorListeners(page, entry);
  try {
    await bootPage(page, opts.baseUrl);
    // worm#365: boot re-rolls the world seed; each cycle phase below re-pins
    // WORLD_SEED through the production control after its theme hop.
    const st = await page.evaluate(() => window.__sandboxState());
    if (st.on) await page.click("#btn-sandbox"); // leak lane is arena-only
    await settleUi(page);
    // Same fixed-step quiesce as runFixedTrial: the cycle lane samples
    // with rAF stubbed, so the wall-clock dream scheduler must not leak
    // load-dependent morphs into the phase medians.
    entry.dreamsQuiesced = await page.evaluate(() => window.__perfQuiesceDreams());
    if (!gpuOut.value) gpuOut.value = await probeGpu(page);
    await page.evaluate(SAMPLER_SRC);
    if (opts.perturbRetainedPool) {
      // Arm the retention wrapper BEFORE any theme switch.
      await page.evaluate(() => { window.__wormPerfRetainDecor = true; });
    }
    for (let p = 0; p < CYCLE_PHASES.length; p++) {
      const ph = CYCLE_PHASES[p];
      const weather = THEME_WEATHER[ph.theme];
      await page.evaluate(() => window.__wormPerfResetRandom && window.__wormPerfResetRandom());
      await page.click(`[data-attr="theme"] [data-val="${ph.theme}"]`);
      await page.click(`[data-attr="weather"] [data-val="${weather}"]`);
      await settleUi(page);
      // worm#365: theme hops re-roll the seed — re-pin so every phase samples
      // the pinned WORLD_SEED world (cross-phase timing comparability).
      await page.fill("#sandbox-seed", String(WORLD_SEED));
      await page.click("#btn-sandbox-seed");
      await settleUi(page);
      // Theme-switch cost data point: one timed render immediately after the
      // switch (decor rebuild happens inside it), then warmup + steady samples.
      const switchMs = await page.evaluate((t0Base) => {
        const t0 = performance.now();
        window.__voxelStep(1, 1 / 60, t0Base);
        return performance.now() - t0;
      }, RENDER_CLOCK_T0);
      const sampled = await page.evaluate(
        (o) => window.__wormPerfSample(o),
        { dt: RENDER_DT, t0: RENDER_CLOCK_T0, warmup: CYCLE_WARMUP, frames: CYCLE_SAMPLES, stepPerFrame: false, chunkEvery: 0, delayMs: opts.perturbDelayMs }
      );
      const probe = await probeScene(page);
      entry.failures.push(...checkRendererProbe(probe).map((f) => `phase ${p}: ${f}`));
      entry.phases.push({
        index: p, theme: ph.theme, weather, switchMs,
        renderMs: sampled.renderMs,
        frameMsSummary: summarizeFrameMs(sampled.renderMs),
        probe,
      });
      if (probe.theme !== ph.theme) {
        entry.failures.push(`phase ${p}: theme did not take effect (${probe.theme} != ${ph.theme})`);
      }
    }
    entry.phaseFrameMs = entry.phases.map((ph) => ph.frameMsSummary.median);
  } catch (e) {
    entry.failures.push(`harness error: ${e.message}`);
    entry.errors.push(String((e && e.stack) || e));
  } finally {
    await context.close().catch(() => {});
  }
  return entry;
}

/**
 * Loop-parity scenario: three contexts over the same pinned window —
 *   full    recorder with timestamps/work/info (the measuring instrument)
 *   counter counter-only wrapper (the control: same wrap, no measurement work)
 *   bare    unwrapped product with a separate count-only rAF observer
 * All three rates use frame counts / actual elapsed wall time. Full-vs-counter
 * rate parity is hard; half-drift and unwrapped-rate agreement are warnings.
 * The observer is minimal instrumentation, not a zero-overhead oracle.
 */
async function runLoopParity(browser, opts, gpuOut) {
  const entry = {
    name: "loop-parity", kind: "parity", theme: "CYBER", mode: "arena",
    weather: "CLEAR", seed: WORLD_SEED,
    windowMs: PARITY_WINDOW_MS,
    failures: [], errors: [], consoleErrors: [], runs: {},
  };
  const spec = { name: "loop-parity", theme: "CYBER", mode: "arena", weather: "CLEAR" };
  for (const mode of ["full", "counter", "bare"]) {
    const run = { mode, failures: [], errors: [], consoleErrors: [] };
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE });
    await context.route("**/api/world/**", (route) => route.abort());
    await context.addInitScript(makeInitScript({
      rafStub: false,
      rafRecorder: mode !== "bare",
      rafObserver: mode === "bare",
    }));
    const page = await context.newPage();
    newErrorListeners(page, run);
    try {
      await bootPage(page, opts.baseUrl);
      await applyCaseSetup(page, spec);
      if (!gpuOut.value) gpuOut.value = await probeGpu(page);
      run.failures.push(...checkRendererProbe(await probeScene(page)));
      if (mode === "bare") {
        await page.evaluate(() => window.__wormPerfBareStart());
      } else {
        await page.evaluate((m) => window.__wormPerfRafStart(m, 0), mode);
      }
      page.setDefaultTimeout(entry.windowMs + 60_000);
      await page.waitForTimeout(entry.windowMs);
      if (mode === "bare") {
        const bare = await page.evaluate(() => {
          window.__wormPerfBareStop();
          const S = window.__wormPerfBare;
          return { frames: S.frames, startedAt: S.startedAt, endedAt: S.endedAt };
        });
        Object.assign(run, bare);
      } else {
        const raf = await page.evaluate(() => {
          window.__wormPerfRafStop();
          const S = window.__wormPerfRaf;
          return { frames: S.frames, ts: S.ts, workMs: S.workMs, startedAt: S.startedAt, endedAt: S.endedAt };
        });
        run.frames = raf.frames;
        run.startedAt = raf.startedAt;
        run.endedAt = raf.endedAt;
        if (mode === "full") {
          run.workMsSummary = summarizeFrameMs(raf.workMs);
          // First-vs-final loop rate: split the recorded window at its time
          // midpoint and compare the two half-rates (accumulating profiler
          // overhead would decay the late rate).
          if (raf.ts.length > 10) {
            const mid = (raf.ts[0] + raf.ts[raf.ts.length - 1]) / 2;
            let firstN = 0, lastN = 0;
            for (const t of raf.ts) { if (t <= mid) firstN++; else lastN++; }
            const firstSpan = (mid - raf.ts[0]) / 1000;
            const lastSpan = (raf.ts[raf.ts.length - 1] - mid) / 1000;
            run.rateFirstHalf = firstSpan > 0 ? firstN / firstSpan : null;
            run.rateLastHalf = lastSpan > 0 ? lastN / lastSpan : null;
          }
        }
      }
      run.durationMs = run.endedAt - run.startedAt;
      run.rate = run.durationMs > 0 ? run.frames * 1000 / run.durationMs : null;
      if (!Number.isFinite(run.rate) || run.frames < 10) {
        run.failures.push(`loop parity: insufficient ${mode} frames or invalid measurement window`);
      }
      run.probe = await probeScene(page);
      run.failures.push(...checkRendererProbe(run.probe));
    } catch (e) {
      run.failures.push(`harness error: ${e.message}`);
      run.errors.push(String((e && e.stack) || e));
    } finally {
      await context.close().catch(() => {});
    }
    entry.runs[mode] = run;
  }
  return entry;
}

// ---- Contract assembly ----------------------------------------------------------

function collectEntryFailures(entry) {
  const badConsole = (entry.consoleErrors || []).filter((t) => !whitelistedConsoleError(t));
  if ((entry.errors || []).length || badConsole.length) {
    return [`error contract: ${(entry.errors || []).length} page error(s), ${badConsole.length} console error(s)`];
  }
  return [];
}

function checkRendererProbe(probe) {
  const failures = [];
  if (!probe || probe.mode !== "3d" || probe.ready !== true) {
    failures.push(`renderer contract: mode=${probe?.mode} ready=${probe?.ready} (expected 3D WebGL)`);
  }
  const counters = { ...probe?.census, geometries: probe?.info?.geometries, textures: probe?.info?.textures };
  for (const key of Object.keys(LEAK_BOUNDS)) {
    if (!Number.isFinite(counters[key]) || counters[key] < 0) {
      failures.push(`renderer contract: required ${key} count unavailable or invalid`);
    }
  }
  return failures;
}

function checkFixedEntry(entry, warnings) {
  const failures = [...collectEntryFailures(entry), ...checkRendererProbe(entry.probe)];
  // H3 ceilings (fixed-step render lane).
  if (entry.frameMsSummary) {
    const ceil = checkFrameBudget(entry.frameMsSummary.p95, FIXED_RENDER_P95_CEILING_MS, "fixed-render-p95");
    if (!ceil.ok) failures.push(`frame ceiling: ${ceil.reason}`);
  } else {
    failures.push("frame ceiling: no render samples");
  }
  // Stall detector (warning): deterministic single-frame spikes stay visible
  // with their index instead of hiding inside `max`.
  const rm = entry.sampled ? entry.sampled.renderMs : [];
  for (let i = 0; i < rm.length; i++) {
    if (rm[i] > STALL_CEILING_MS) {
      warnings.push(`${entry.name}: single-frame stall ${Math.round(rm[i])} ms at sample index ${i} (> ${STALL_CEILING_MS} ms) — reported, not banded (p95 governs the limit)`);
    }
  }
  if (entry.kind === "roam") {
    if (entry.simMsSummary) {
      const sim = checkFrameBudget(entry.simMsSummary.p95, ROAM_SIM_P95_CEILING_MS, "roam-sim-p95");
      if (!sim.ok) failures.push(`sim ceiling: ${sim.reason}`);
    }
    const sampled = entry.sampled;
    const lastChunk = sampled?.chunkFinal;
    const peak = sampled?.invalidChunks ? null : sampled?.chunkPeakLoaded;
    const churn = checkChunkBounds(lastChunk ? { ...lastChunk, loaded: peak } : null, { maxLoaded: CHUNK_MAX_LOADED, requireEviction: false });
    if (!churn.ok) failures.push(...churn.violations.map((v) => `chunk bound: ${v}`));
    if (lastChunk && typeof lastChunk.evicted === "number" && lastChunk.evicted === 0) {
      warnings.push(`${entry.name}: roam never evicted a chunk (focus frozen or invalidation thrash — see re-decode rate)`);
    }
    if (lastChunk && sampled.frames > 0 && Number.isFinite(lastChunk.redecoded) && Number.isFinite(sampled.chunkStart?.redecoded)) {
      const redecoded = lastChunk.redecoded - sampled.chunkStart.redecoded;
      const perTick = redecoded / sampled.frames;
      if (perTick > CHURN_REDECODED_PER_TICK_WARN) {
        warnings.push(`${entry.name}: chunk cache invalidation thrash — ${redecoded} re-decodes over ${sampled.frames} ticks (${perTick.toFixed(1)}/tick > ${CHURN_REDECODED_PER_TICK_WARN})`);
      }
    }
  }
  return failures;
}

// Round for human-readable warning text (manifest entries keep raw precision).
function roundMs(v) { return Math.round(v * 100) / 100; }

function checkRafEntry(entry, warnings, opts = {}) {
  const failures = [...collectEntryFailures(entry), ...checkRendererProbe(entry.probe)];
  if (!entry.raf || entry.raf.frames < 10) {
    failures.push(`real-rAF lane: only ${entry.raf ? entry.raf.frames : 0} frames recorded in ${entry.windowMs} ms window`);
    return failures;
  }
  const work = checkFrameBudget(entry.workMsSummary.p95, RAF_WORK_P95_CEILING_MS, "raf-work-p95");
  if (!work.ok) failures.push(`frame ceiling: ${work.reason}`);
  const pacing = checkFrameBudget(entry.pacingMsSummary.p95, RAF_PACING_P95_CEILING_MS, "raf-pacing-p95");
  if (!pacing.ok) {
    // worm#369 host-drift gate (derivation in the header block): a pacing
    // breach is host/compositor drift — not a renderer regression — only when
    // the frame WORK is healthy and the breach stays inside the bounded
    // window. Fail closed: missing samples, an unhealthy work p95, or an
    // out-of-window breach hard-fail; proof mode keeps the gate off so the
    // --perturb-* controls always exit non-zero.
    const inWindow = typeof pacing.p95 === "number" && pacing.p95 <= RAF_PACING_DRIFT_MAX_MS;
    if (opts.proofMode !== true && work.ok && inWindow) {
      entry.pacingDrift = {
        p95: pacing.p95,
        ceiling: RAF_PACING_P95_CEILING_MS,
        windowMax: RAF_PACING_DRIFT_MAX_MS,
        workP95: entry.workMsSummary.p95,
        workCeiling: RAF_WORK_P95_CEILING_MS,
      };
      warnings.push(`${entry.name}: host-drift classification (worm#369) — pacing p95 ${roundMs(pacing.p95)} ms > ceiling ${RAF_PACING_P95_CEILING_MS} ms but ≤ drift window ${RAF_PACING_DRIFT_MAX_MS} ms with work p95 ${roundMs(entry.workMsSummary.p95)} ms ≤ ${RAF_WORK_P95_CEILING_MS} ms: frame-delivery pacing drift (host/compositor stalls), reported not fatal`);
    } else {
      failures.push(`frame ceiling: ${pacing.reason}`);
    }
  }
  // Stall detector (warning) on the synchronous callback work.
  const wm = entry.raf.workMs || [];
  for (let i = 0; i < wm.length; i++) {
    if (wm[i] > STALL_CEILING_MS) {
      warnings.push(`${entry.name}: real-rAF callback stall ${Math.round(wm[i])} ms at frame index ${i} (> ${STALL_CEILING_MS} ms) — reported, not banded`);
    }
  }
  return failures;
}

// ---- Main -------------------------------------------------------------------------
async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    if (e instanceof UsageError) { console.error(e.message); printUsage(); process.exit(2); }
    throw e;
  }
  let chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    throw new SetupError("playwright-core is not installed — run: npm --prefix ui ci");
  }
  const browserInfo = resolveBrowser();
  const bundle = await preflight(opts.baseUrl);

  const proofKnobs = [
    opts.perturbDelayMs > 0 && `--perturb-delay ${opts.perturbDelayMs}`,
    opts.perturbRetainedPool && "--perturb-retained-pool",
  ].filter(Boolean);
  if (proofKnobs.length) {
    console.log(`FAILURE-PROOF MODE: ${proofKnobs.join(", ")} — this run is EXPECTED to exit non-zero.`);
  }

  // Retained-pool proof needs the three source once (both CDNs may flap).
  let threeSource = null;
  if (opts.perturbRetainedPool) threeSource = await fetchRetainAdapterThree();

  const outDir = resolve(process.cwd(), opts.out || join("perf-out", `run-${new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "")}`));
  mkdirSync(outDir, { recursive: true });

  let browser;
  try {
    browser = await chromium.launch({ executablePath: browserInfo.path, args: BROWSER_ARGS, headless: true });
  } catch (e) {
    throw new SetupError(`could not launch ${browserInfo.path}: ${e.message}`);
  }

  const wanted = opts.cases && opts.cases.length ? new Set(opts.cases) : null;
  if (wanted) {
    const missing = [...wanted].filter((n) => !ALL_CASE_NAMES.includes(n));
    if (missing.length) throw new SetupError(`unknown case(s): ${missing.join(", ")}`);
  }
  const want = (name) => !wanted || wanted.has(name);

  console.log(`worm#129 perf baseline — ${opts.baseUrl} → ${outDir}`);
  console.log(`browser: ${browserInfo.path} (${browserInfo.source})`);
  console.log(`bundle sha256: ${bundle.localSha256.slice(0, 16)}… (served == built)`);
  console.log(`trials: ${opts.trials} · viewport ${VIEWPORT.width}×${VIEWPORT.height}@${DEVICE_SCALE} · seed ${WORLD_SEED}`);

  const started = Date.now();
  const gpuOut = { value: null };
  /** @type {any[]} */
  const scenarioResults = [];
  const hardFailures = [];
  const warnings = [];

  const runScenario = async (name, fn) => {
    process.stdout.write(`  scenario ${name} … `);
    const t0 = Date.now();
    const result = await fn();
    result.durationMs = Date.now() - t0;
    scenarioResults.push(result);
    const fails = result.failures || [];
    console.log(fails.length ? `FAIL (${fails.length}) [${(result.durationMs / 1000).toFixed(1)}s]` : `ok [${(result.durationMs / 1000).toFixed(1)}s]`);
    for (const f of fails) hardFailures.push(`${name}: ${f}`);
    return result;
  };

  // --- Fixed-step scenarios (fixed views + roam), trials outer per scenario ---
  for (const spec of [...FIXED_CASES, ...ROAM_CASES]) {
    if (!want(spec.name)) continue;
    await runScenario(spec.name, async () => {
      const trials = [];
      for (let t = 1; t <= opts.trials; t++) {
        const entry = await runFixedTrial(browser, spec, opts, t, gpuOut);
        const fails = checkFixedEntry(entry, warnings);
        entry.failures.push(...fails);
        trials.push(entry);
      }
      const agg = aggregateScenario(spec.name, trials.map((tr) => ({ frameMsSummary: tr.frameMsSummary })), {});
      for (const w of agg.warnings) warnings.push(`${spec.name}: ${w}`);
      // H6 determinism (roam only): sim counters identical across trials.
      if (spec.kind === "roam") {
        const counters = trials.map((tr) => {
          const last = tr.sampled?.chunkFinal;
          return last ? { generated: last.generated, evicted: last.evicted, loaded: last.loaded, head: tr.probe && tr.probe.head, score: tr.probe && tr.probe.score } : null;
        });
        const det = checkTrialEquality(counters, "roam-determinism");
        if (!det.ok) for (const v of det.violations) hardFailures.push(`${spec.name}: determinism: ${v}`);
        trials[0].determinism = det;
      }
      return {
        name: spec.name, kind: spec.kind, theme: spec.theme, mode: spec.mode,
        trials: trials.length, aggregate: agg, trialEntries: trials,
        failures: trials.flatMap((tr) => tr.failures),
        warnings: agg.warnings,
      };
    });
  }

  // --- Real-rAF scenario ---
  for (const spec of RAF_CASES) {
    if (!want(spec.name)) continue;
    await runScenario(spec.name, async () => {
      const trials = [];
      for (let t = 1; t <= opts.trials; t++) {
        const entry = await runRafTrial(browser, spec, opts, t, gpuOut);
        entry.failures.push(...checkRafEntry(entry, warnings, { proofMode: proofKnobs.length > 0 }));
        trials.push(entry);
      }
      const agg = aggregateScenario(spec.name, trials.map((tr) => ({ frameMsSummary: tr.workMsSummary })), {});
      for (const w of agg.warnings) warnings.push(`${spec.name}: ${w}`);
      return {
        name: spec.name, kind: "raf", theme: spec.theme, mode: spec.mode,
        trials: trials.length, aggregate: agg, trialEntries: trials,
        failures: trials.flatMap((tr) => tr.failures),
        warnings: agg.warnings,
      };
    });
  }

  // --- Leak lane: both-direction theme cycle ---
  if (want("cycle-themes")) {
    await runScenario("cycle-themes", async () => {
      const trials = [];
      for (let t = 1; t <= opts.trials; t++) {
        const entry = await runCycleTrial(browser, opts, t, gpuOut, threeSource);
        // H4 leak contracts: every same-theme revisit pair within bounds.
        for (const [a, b] of CYCLE_REVISITS) {
          const pa = entry.phases[a] && entry.phases[a].probe;
          const pb = entry.phases[b] && entry.phases[b].probe;
          if (!pa || !pb) { entry.failures.push(`leak pair ${a}→${b}: missing phase probe`); continue; }
          const first = { ...(pa.census || {}), geometries: pa.info ? pa.info.geometries : null, textures: pa.info ? pa.info.textures : null };
          const last = { ...(pb.census || {}), geometries: pb.info ? pb.info.geometries : null, textures: pb.info ? pb.info.textures : null };
          const leak = checkLeakGrowth(first, last, LEAK_BOUNDS, `cycle-revisit-${a}-${b}`);
          if (!leak.ok) for (const v of leak.violations) entry.failures.push(`leak contract (${CYCLE_PHASES[a].theme} ${a}→${b}): ${v}`);
          entry.phases[a].leakVs = entry.phases[b].leakVs = leak;
        }
        entry.failures.push(...collectEntryFailures(entry));
        trials.push(entry);
      }
      // Aggregate: per-trial pooled phase medians feed the variance band;
      // per-trial p95 is the worst phase p95 (conservative). Switch cost is
      // reported separately (not banded — it is a one-shot rebuild spike).
      const perTrial = trials.map((tr) => {
        const p95s = tr.phases.map((ph) => ph.frameMsSummary.p95).filter((v) => typeof v === "number");
        return {
          frameMsSummary: {
            n: tr.phases.length,
            dropped: 0,
            min: null, max: null, spread: null,
            mean: medianOf(tr.phases.map((ph) => ph.frameMsSummary.median)),
            median: medianOf(tr.phases.map((ph) => ph.frameMsSummary.median)),
            p95: p95s.length ? Math.max(...p95s) : null,
          },
        };
      });
      const agg = aggregateScenario("cycle-themes", perTrial, {});
      for (const w of agg.warnings) warnings.push(`cycle-themes: ${w}`);
      return {
        name: "cycle-themes", kind: "cycle", mode: "arena",
        trials: trials.length,
        aggregate: agg,
        trialEntries: trials,
        failures: trials.flatMap((tr) => tr.failures),
        warnings: agg.warnings,
        phaseMedians: trials.map((tr) => tr.phases.map((ph) => ph.frameMsSummary.median)),
        switchMs: trials.map((tr) => tr.phases.map((ph) => ph.switchMs)),
        leakBounds: LEAK_BOUNDS,
      };
    });
  }

  // --- Loop parity (no-permanent-overhead evidence) ---
  if (want("loop-parity")) {
    await runScenario("loop-parity", async () => {
      const entry = await runLoopParity(browser, opts, gpuOut);
      const { full, counter, bare } = entry.runs;
      // H7 compares throughput over the actual wall-clock windows.
      const parity = checkLoopParity(counter.rate, full.rate, PARITY_RATE_MAX_REL_DIFF, "recorder-vs-counter");
      entry.parity = parity;
      if (!parity.ok) entry.failures.push(`loop parity: ${parity.reason} (full=${full.rate} counter=${counter.rate})`);
      // First-vs-final loop rate (warning band evidence).
      if (full.rateFirstHalf != null && full.rateLastHalf != null) {
        const drift = checkLoopParity(full.rateFirstHalf, full.rateLastHalf, PARITY_HALF_DRIFT_MAX, "half-drift");
        entry.halfDrift = drift;
        if (!drift.ok) warnings.push(`loop-parity: ${drift.reason}`);
      }
      // Unwrapped product vs recorder: comparable unclamped wall-clock rates.
      if (bare.rate != null && full.rate != null) {
        const agree = checkLoopParity(bare.rate, full.rate, PARITY_UNWRAPPED_MAX_REL_DIFF, "bare-vs-full");
        entry.bareAgreement = agree;
        if (!agree.ok) warnings.push(`loop-parity: unwrapped rate ${bare.rate} vs full rate ${full.rate}: ${agree.reason}`);
      }
      for (const run of Object.values(entry.runs)) {
        entry.failures.push(...run.failures);
        const bad = collectEntryFailures(run);
        entry.failures.push(...bad);
      }
      return entry;
    });
  }

  await browser.close().catch(() => {});

  // ---- Summary + manifest -----------------------------------------------------
  const gpu = gpuOut.value || { adapterRenderer: null, swiftshader: null, note: "not probed (no scenario ran)" };
  const gpuEvidence = {
    adapterRenderer: gpu.adapterRenderer,
    swiftshader: gpu.swiftshader,
    realGpuAvailable: false,
    note: gpu.swiftshader
      ? "Headless Chromium SwiftShader software rasterization. EVERY frame-ms number in this manifest is software-raster evidence, NOT GPU performance. Real-GPU numbers require a headed run on GPU hardware — reported unavailable here, never guessed."
      : "Adapter string recorded above; treat frame-ms as this runner's evidence only.",
    probeNote: gpu.note,
  };

  const summaryScenarios = scenarioResults.map((r) => ({
    name: r.name,
    kind: r.kind,
    trials: r.trials,
    frameMs: r.aggregate ? r.aggregate.frameMs : null,
    band: r.aggregate ? r.aggregate.band : null,
    // Loop parity is a RATE contract, not a frame-ms contract — its row
    // carries the loop-rate evidence instead (honest: no ms numbers invented).
    rates: r.kind === "parity" ? {
      fullRate: r.runs.full.rate, counterRate: r.runs.counter.rate, bareRate: r.runs.bare.rate,
      rateFirstHalf: r.runs.full.rateFirstHalf, rateLastHalf: r.runs.full.rateLastHalf,
      parity: r.parity || null, halfDrift: r.halfDrift || null, bareAgreement: r.bareAgreement || null,
    } : undefined,
    warnings: r.warnings || [],
  }));

  const summary = {
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    gitCommit: gitCommit(),
    runner: `headless Chromium ${browserInfo.source} @ bosgame`,
    gpu: gpu.swiftshader ? "SwiftShader (software raster) — NOT GPU evidence" : String(gpu.adapterRenderer),
    trials: opts.trials,
    viewport: VIEWPORT,
    deviceScaleFactor: DEVICE_SCALE,
    ceilings: {
      FIXED_RENDER_P95_CEILING_MS, ROAM_SIM_P95_CEILING_MS,
      RAF_WORK_P95_CEILING_MS, RAF_PACING_P95_CEILING_MS,
      RAF_PACING_DRIFT_MAX_MS,
    },
    leakBounds: LEAK_BOUNDS,
    scenarios: summaryScenarios,
    warnings,
    failures: hardFailures,
    proofKnobs,
  };

  const manifest = {
    generatedAt: summary.generatedAt,
    durationMs: summary.durationMs,
    baseUrl: opts.baseUrl,
    gitCommit: summary.gitCommit,
    bundle,
    browser: {
      executablePath: browserInfo.path,
      source: browserInfo.source,
      version: browser.version(),
      args: BROWSER_ARGS,
    },
    viewport: VIEWPORT,
    deviceScaleFactor: DEVICE_SCALE,
    pinned: {
      worldSeed: WORLD_SEED,
      mathRandomSeed: RANDOM_SEED,
      mathRandomOverridden: true,
      renderClockT0: RENDER_CLOCK_T0,
      renderDt: RENDER_DT,
      fixedWarmupFrames: WARMUP_FRAMES,
      fixedSampleFrames: opts.frames || SAMPLE_FRAMES,
      cycleWarmupFrames: CYCLE_WARMUP,
      cycleSampleFrames: CYCLE_SAMPLES,
      roamTicks: opts.roamTicks || ROAM_TICKS,
      rafWindowMs: opts.rafWindowMs || RAF_WINDOW_MS,
      parityWindowMs: PARITY_WINDOW_MS,
      rafStubbedPerLane: { fixed: true, raf: false },
      dreamsQuiescedPerLane: {
        fixedStep: true,
        realRaf: false,
        note: "fixed-step lanes (fixed views, roam, theme cycle) drop the wall-clock dream scheduler via dev-only __perfQuiesceDreams; real-rAF and parity lanes keep it live",
      },
      serverWorldBlocked: true,
    },
    gpuEvidence,
    ceilings: summary.ceilings,
    leakBounds: LEAK_BOUNDS,
    chunkMaxLoaded: CHUNK_MAX_LOADED,
    proofKnobs,
    scenarios: scenarioResults,
    summary,
  };

  const manifestPath = join(outDir, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  const summaryJsonPath = join(outDir, "summary.json");
  writeFileSync(summaryJsonPath, JSON.stringify(summary, null, 2) + "\n");
  const summaryMdPath = join(outDir, "summary.md");
  writeFileSync(summaryMdPath, formatSummaryMd(summary) + "\n");

  console.log(`\nmanifest:  ${manifestPath}`);
  console.log(`summary:   ${summaryJsonPath}`);
  console.log(`summary.md: ${summaryMdPath}`);
  console.log(`gpu: ${gpuEvidence.adapterRenderer || "unknown"} (swiftshader=${gpu.swiftshader})`);

  if (hardFailures.length) {
    console.error(`\n${hardFailures.length} CONTRACT FAILURE(S):`);
    for (const f of hardFailures) console.error(`  - ${f}`);
    if (proofKnobs.length) {
      console.error(`\nFailure proof PASSED: the perturbation (${proofKnobs.join(", ")}) was detected by the contracts above — exit 1.`);
    }
    process.exit(1);
  }
  if (warnings.length) {
    console.log(`\n${warnings.length} WARNING(S) (non-blocking — relative bands / worm#369 host-drift classifications):`);
    for (const w of warnings) console.log(`  - ${w}`);
  }
  console.log(`\nclean baseline: ${scenarioResults.length} scenarios × ${opts.trials} trials in ${(summary.durationMs / 1000).toFixed(1)} s — no hard contract violated.`);
  if (proofKnobs.length) {
    console.error("FAILURE-PROOF MODE was set but no contract failed — the harness is NOT proving the failure path. Investigate.");
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    if (e instanceof SetupError || e instanceof UsageError) {
      console.error(`setup error: ${e.message}`);
      process.exit(2);
    }
    console.error(e);
    process.exit(2);
  });
}

export {
  makeInitScript, runFixedTrial, runCycleTrial, runLoopParity, checkFixedEntry,
  checkRafEntry,
  FIXED_RENDER_P95_CEILING_MS, ROAM_SIM_P95_CEILING_MS,
  RAF_WORK_P95_CEILING_MS, RAF_PACING_P95_CEILING_MS, RAF_PACING_DRIFT_MAX_MS,
};