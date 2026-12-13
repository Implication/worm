#!/usr/bin/env node
// worm#156 (A7) — continuous Observe soak: screening, recovery and drift.
//
// Proves Observe survives UNATTENDED viewing, not just the first minute
// (issue #156, part of epic #119; requires the merged #122/#123/#124 lanes).
// One real-clock soak cycles the three flagship worlds (CYBER/GARDEN/VOLCANO)
// twice (cycle-major), each segment a fresh browser context + fresh seeded
// world + a fresh Observe session (the planner restarts at shot-0001 — that
// is what makes first-visit vs last-visit segments "equivalent shots" for the
// drift comparison). Every segment runs the same perturbation schedule:
//
//   resize   (0.18)  viewport 1280×800 → 900×1400 → back; canvas must follow
//   freeze   (0.38)  EMULATED backgrounding: rAF parked + synthetic
//                    visibilitychange (headless Chromium cannot truly
//                    background — Page.setWebLifecycleState is accepted but
//                    inert, measured on the pinned build; the emulation and
//                    its limits are labeled in the manifest, never passed off
//                    as hardware results)
//   takeover (0.60)  pointer drag on the canvas: the planner must adopt the
//                    deviated pose and re-ease within its bounded speeds —
//                    the manual override must NOT be lost
//   death    (0.78, arena segments only) the worm#64 pilot seam drives an
//                    always-straight policy → deterministic death + AI
//                    auto-respawn; the observe session must survive and
//                    re-acquire the subject within a bounded reframe
//
// Telemetry: 1 Hz in-page sampler (owner, planner shotId/phase/targetId/
// motion, camera pose, score, head, chunk counters, scene census, renderer
// info, ambient-HUD counters, heap) + 5 s canvas pixel probes classified IN
// CONTEXT (quiet holds are intentional; exact-zero freezes and near-zero
// motion-phase samples are defects — runs are cross-checked against the rAF
// frame counter so a shader-compile stall is reported as a stall, not a
// stuck render). A test-only rAF recorder (B2's wrapper, extended with the
// hidden gate + timer-net + marks) supplies pacing/work distributions and
// the handler-growth ratio.
//
// Contracts (hard = exit 1; warnings = reported limits, explained in the PR):
//   S1 renderer    3D ready at every segment entry; mode 3d throughout the watch
//   S2 errors      zero pageerrors, zero non-allowlisted console errors
//   S3 scene       no blank/uniform canvas; no suspicious stationary runs
//                  (exact-zero with frames advancing = hard; no-frames-advance
//                  = reported stall warning — B2's VOLCANO shader-compile
//                  signature; near-zero during arc/follow = hard)
//   S4 pacing      per-segment work p95 ≤ 50 ms (B2's runner-pinned JS-bound
//                  ceiling) + median pacing < 2000 ms (renderer alive); pacing
//                  p95 is per-theme evidence (SwiftShader rasterization-bound),
//                  single >5 s stalls reported as warnings
//   S5 owner       unattended watch stays 'observe' (no phantom free-cam =
//                  lost manual override); session active for the whole watch;
//                  finite poses
//   S6 leaks       rAF registrations/frame ratio ≤ 1.30; timer-net delta ≤ 6;
//                  first-vs-last census within B2's leak bounds (hard),
//                  pacing/work/speed growth beyond ±25% = reported warnings
//   S7 death       exactly the driven death, session stays active, bounded
//                  re-acquisition; extra natural AI deaths = reported warning
//   S8 resize      canvas follows the viewport; scene valid after
//   S9 freeze      frames resume within 5 s of un-hide; no errors; bounded
//                  pose continuity across the resume (no snap-back)
//   S10 GL loss    WEBGL_lose_context where supported → clean 2D fallback
//                  (badge, canvas swap, frames keep advancing, no errors);
//                  unsupported adapters are N/A, never a silent pass
//   S11 HUD        idle hide happens; the takeover drag wakes the chrome;
//                  re-hide follows (stuck-HUD detector)
//
// Failure proofs (must trip, mirroring B2): --perturb-delay <ms> busy-waits
// inside every recorded frame callback → S4 fails; --perturb-retained-pool
// serves a wrapped three.module.js that retains decor on theme switch → S6
// drift leak bounds fail. Both exit 1.
//
// Reproduce (from a clean main):
//   npm --prefix ui ci && npm --prefix ui run build
//   cargo build --target wasm32-wasip2 --release
//   spin up --listen 127.0.0.1:3000 &
//   node scripts/observe-soak.mjs --smoke          # ~4 min fast lane
//   node scripts/observe-soak.mjs                  # 30 min scheduled soak
//
// Exit codes: 0 = clean (warnings allowed), 1 = contract failure(s),
// 2 = usage/setup error. Artifacts: manifest.json, summary.md,
// telemetry.csv, pixels.csv, pixels/*.png, clips/*.png under --out.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { decodePNG, pngStats, pngDiff } from "./visual-png.mjs";
import { summarizeFrameMs, checkFrameBudget } from "./perf-stats.mjs";
import {
  buildSegmentSchedule,
  classifyPixelSample,
  detectSuspiciousRuns,
  velocitySeries,
  summarizeSpeed,
  checkRunawaySpeed,
  checkNoSnapback,
  checkFreezeRecovery,
  checkOwnerTrace,
  checkDeathCycle,
  attributeDeathLaneFailure,
  countEscapeTransitions,
  checkDriftWindows,
  firstFailureRecord,
  formatSoakSummaryMd,
  PIXEL_DEFAULTS,
} from "./soak-stats.mjs";

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));
const UI_DIR = resolve(SCRIPT_DIR, "..");

// ---- Pinned run parameters (same resolution/seed discipline as B1/B2) -------
const VIEWPORT = { width: 1280, height: 800 };
const DEVICE_SCALE = 1;
const WORLD_SEED = 1337;          // B1/B2 pinned world seed (UI default)
const RANDOM_SEED = 0x5eed128;    // seeded Math.random override (B1/B2 adapter)
const PAGE_TIMEOUT_MS = 60_000;
const BOOT_TIMEOUT_MS = 90_000;   // CDN-loaded Three.js gets a generous budget
const TRANSITION_SETTLE_MS = 4000;
const THREE_URL = "https://cdn.jsdelivr.net/npm/three@0.169.0/build/three.module.js";
const THREE_URL_ALT = "https://unpkg.com/three@0.169.0/build/three.module.js";

const FULL_TOTAL_MINUTES = 30;    // the issue's real-clock soak
const SMOKE_TOTAL_MINUTES = 4;    // fast lane: same structure, short segments
const DEFAULT_CYCLES = 2;         // first-vs-last drift needs ≥2 visits per theme
const SEGMENT_COUNT_MIN = 6;      // 3 themes × 2 cycles

const THEMES = ["CYBER", "GARDEN", "VOLCANO"];
const THEME_WEATHER = { CYBER: "CLEAR", GARDEN: "RAIN", VOLCANO: "EMBERFALL" };
// CYBER runs the ARENA lane: walled board + lethal bounds make the
// death/reset cycle drivable and deterministic (GARDEN/VOLCANO roam the
// phase-through sandbox — streaming evolution is part of what the soak must
// survive unattended).
const THEME_MODES = { CYBER: "arena", GARDEN: "sandbox", VOLCANO: "sandbox" };

// Perturbation schedule as fractions of each segment's watch window.
const PERTURB = { resize: 0.18, freeze: 0.38, takeover: 0.60, death: 0.78 };
const RESIZE_ALT = { width: 900, height: 1400 };
const LANE_PARAMS = {
  smoke: { freezeMs: 6000, resumeCheckMs: 4000, takeoverBurstMs: 2000, deathDetectMs: 12_000, reacquireMs: 12_000 },
  full: { freezeMs: 20_000, resumeCheckMs: 8000, takeoverBurstMs: 3000, deathDetectMs: 20_000, reacquireMs: 15_000 },
};

// ---- Ceilings (B2-derived; recalibration rule documented per constant) -------
// Frame WORK (JS time inside the rAF callback) is the JS-bound contract and
// stays HARD: B2's runner-pinned ceiling (worst clean p95 × safety factor).
// Under SwiftShader the heavy themes are rasterization-bound, not JS-bound —
// GARDEN work p95 ~33 ms, VOLCANO ~14 ms, CYBER ~7 ms, all far under 50 ms —
// so a JS-work regression is exactly what this gate should catch.
const RAF_WORK_P95_CEILING_MS = 50;

// Frame PACING (rAF-to-rAF delta) p95 is EVIDENCE, not a hard gate. B2's 425 ms
// was derived for B2's quieter lane; the soak runs the product loop UNATTENDED
// with the Observe camera moving every frame, and under SwiftShader the heavy
// themes are software-rasterization-throughput bound: GARDEN (RAIN) median ~367
// ms / p95 ~857 ms, VOLCANO (EMBERFALL) ~250 / ~567, CYBER ~120 / ~250. The
// p95/p50 ratio is ~2.3 for ALL themes (same distribution shape, shifted by
// scene weight) and work p95 stays ≤ 33 ms — so the high pacing is the software
// rasterizer, not a JS regression. A single re-derived ceiling that accommodates
// GARDEN would be ~1000 ms (meaningless) and a per-segment warning would fire on
// most segments (noise). The HARD "renderer is alive" contracts are instead:
//   - median pacing < STUCK_PACING_CEILING_MS (frames actually advance, >0.5 fps),
//   - work p95 ≤ RAF_WORK_P95_CEILING_MS (per-frame JS bounded),
//   - S3 pixel stationary/black detection (the issue's real stuck-frame contract),
//   - first-vs-last pacing drift (buildDriftComparison) for slow degradation.
// CALIBRATION RULE: re-derive from the clean soak's per-theme medians/p95 × the
// same safety factors; never lower a ceiling to hide a clean-run value.
const RAF_PACING_P95_CEILING_MS = 425;   // per-theme evidence band (manifest), not a gate
const STUCK_PACING_CEILING_MS = 2000;    // HARD: median pacing must stay under this (renderer alive)
const STALL_CEILING_MS = 5000;      // single-frame stall → reported warning (B2 pattern)

// Structural leak bounds: B2's theme-revisit bounds (≥8× headroom over
// measured clean growth). Applied to the first-vs-last drift comparison —
// the 30-minute answer to "explain any growth".
const LEAK_BOUNDS = { objects: 32, meshes: 32, instanced: 8, points: 4, lines: 4, sprites: 4, geometries: 12, textures: 6 };

// Camera speed ceilings (world units/s), DERIVED from the planner's bounded
// speeds (shot-planner.js SHOT_DEFAULTS): peak az 0.3 rad/s × max orbit
// distance (~50 u at the wide cap) + dist 2.0 u/s + target 6.0 u/s + el
// ~6 u/s → worst simultaneous ~29 u/s. SNAPBACK adds headroom for the
// takeover re-ease + resume-clamp jump (resumeClampS 0.25 s × bounds).
// CALIBRATION RULE: re-derive from the clean smoke run's measured max/p95
// speeds × the same factors; never lower a ceiling to hide a clean-run value.
//
// The per-segment p95 (SPEED_P95_CEILING_UPS) is EVIDENCE, not a hard gate:
// bounded transients legitimately exceed the cruise band — a viewport-resize
// display-widen (logical dist × the aspect factor, clamped to 60) moves the
// eye ~34 u/s across two NON-consecutive transition intervals, and a
// signature-shot dist reframe adds single-interval spikes. A hard per-segment
// p95 gate would be brittle (p95 of ~39 samples is sensitive to its top 2) and
// false-positives on those. The HARD camera contract is the sustained-runaway
// detector below (RUNAWAY_CEILING_UPS over a RUN of consecutive samples) — it
// catches a genuinely lost / runaway camera and ignores bounded transients.
// Growth across the soak is the DRIFT contract (first-vs-last five minutes).
const SPEED_P95_CEILING_UPS = 25;    // cruise evidence band (manifest), not a gate
const SNAPBACK_CEILING_UPS = 40;     // single-interval max: drag adoption + resume jump
const RUNAWAY_CEILING_UPS = 45;      // sustained-runaway hard gate (> any legit transient)
const RUNAWAY_RUN_LENGTH = 3;        // consecutive over-ceiling samples that declare runaway

// Recovery ceilings. Resume is event-driven (the flushed gameLoop runs on the
// next real frame): 5 s is ~300× the expected latency, still a hard limit.
// Re-acquisition: the planner's death reframe eases over reframeMoveS 4.0 s
// (+ holdEventS quiet beat) — 15 s is ~3× the bounded ease, 12 s in smoke.
const RESUME_CEILING_MS = 5000;

// Handler-growth ratio: gameLoop re-registers exactly one rAF per frame
// (ratio 1.0); one-shot rAFs (scrubber flush, toast, resize) add a small
// constant. 1.30 leaves ≥30% headroom over the measured clean ratio while
// catching a leaked per-frame registration (which grows without bound).
const HANDLER_RAF_RATIO_MAX = 1.30;
// Timer-net delta per segment: the product's standing timers (ambient HUD
// poll, weather rig, dream scheduler, stuck guard…) are created at boot and
// replaced in place; a soak segment must not ADD timers beyond a small
// constant. CALIBRATION RULE: clean smoke delta + 2.
const TIMER_NET_MAX = 6;

// Drift relative-growth warning band (B2's warning-band philosophy: the
// bands carry the drift evidence; only structural growth is hard).
const DRIFT_MAX_REL_GROW = 0.25;

const PIXEL_INTERVAL_MS = 15000;     // canvas probe cadence — a SwiftShader full-canvas
                                     // readback costs ~3-4 s, so probes must be SPARSE
                                     // enough to never starve the perturbation lanes.
const TELEMETRY_INTERVAL_MS = 1000;  // in-page sampler cadence
const CLIP_WINDOW_MS = 60_000;       // first/last minute clips per theme visit

// Console-error allowlist (identical rationale to B1/B2).
const CONSOLE_ALLOWLIST = [
  /net::ERR_FAILED/,          // harness aborts /api/world/** (isolation)
  /net::ERR_NETWORK_CHANGED/, // known host-level CDN flap; product recovers
  /favicon\.ico/,             // Spin 404s it; index.html declares none
];

const BROWSER_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--enable-unsafe-swiftshader", // software WebGL (SwiftShader) in headless
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--hide-scrollbars",
  "--force-color-profile=srgb",
  "--mute-audio",
];

const EMULATION_NOTE =
  "Emulated vs hardware: WebGL runs on SwiftShader software raster (no GPU truth here); " +
  "backgrounding is EMULATED (rAF parked + synthetic visibilitychange — headless Chromium " +
  "cannot truly background; CDP Page.setWebLifecycleState is accepted but inert, measured on " +
  "the pinned build) with timers left unthrottled (real hidden tabs throttle them — the " +
  "sampler keeps 1 Hz); GL loss is EMULATED via WEBGL_lose_context (no hardware removal). " +
  "Everything else is real-clock, real-input, real-rAF product behavior.";

// ---- CLI ---------------------------------------------------------------------
function parseArgs(argv) {
  const opts = {
    baseUrl: process.env.WORM_PERF_BASE_URL || "http://127.0.0.1:3000",
    out: null,
    minutes: null,           // total soak budget in minutes
    smoke: false,            // fast lane (same structure, short segments)
    cycles: DEFAULT_CYCLES,
    perturbDelayMs: 0,       // failure proof: busy-wait per recorded frame
    perturbRetainedPool: false, // failure proof: retained decor pool
    skipGlLoss: false,       // skip the GL-loss lane (fast iteration)
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base-url") opts.baseUrl = argv[++i];
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--minutes") opts.minutes = Math.max(1, parseInt(argv[++i], 10) || FULL_TOTAL_MINUTES);
    else if (a === "--smoke") opts.smoke = true;
    else if (a === "--cycles") opts.cycles = Math.max(1, parseInt(argv[++i], 10) || DEFAULT_CYCLES);
    else if (a === "--perturb-delay") {
      const v = parseInt(argv[++i], 10);
      if (!Number.isFinite(v) || v <= 0) throw new UsageError("--perturb-delay needs a positive ms value");
      opts.perturbDelayMs = v;
    } else if (a === "--perturb-retained-pool") opts.perturbRetainedPool = true;
    else if (a === "--skip-gl-loss") opts.skipGlLoss = true;
    else if (a === "--help" || a === "-h") { printUsage(); process.exit(0); }
    else throw new UsageError(`unknown argument: ${a}`);
  }
  if (opts.smoke && opts.minutes != null) opts.minutes = Math.min(opts.minutes, SMOKE_TOTAL_MINUTES);
  return opts;
}

class UsageError extends Error {}
class SetupError extends Error {}

function printUsage() {
  console.log(`usage: node scripts/observe-soak.mjs [options]
  --base-url <url>          loopback Spin base URL (default http://127.0.0.1:3000)
  --out <dir>               output directory (default soak-out/run-<UTC stamp>)
  --minutes <n>             total soak budget (default ${FULL_TOTAL_MINUTES}; --smoke caps at ${SMOKE_TOTAL_MINUTES})
  --smoke                   fast smoke lane (short segments, same contracts)
  --cycles <n>              visits per theme (default ${DEFAULT_CYCLES}; drift needs ≥2)
  --perturb-delay <ms>      FAILURE PROOF: busy-wait per frame (must trip S4)
  --perturb-retained-pool   FAILURE PROOF: theme switches retain decor (must trip S6)
  --skip-gl-loss            skip the WebGL-loss lane`);
}

// ---- Browser resolution (same chain as B1/B2) ---------------------------------
function resolveBrowser() {
  const fromEnv = process.env.WORM_UI_BROWSER;
  if (fromEnv) {
    if (!existsSync(fromEnv)) throw new SetupError(`WORM_UI_BROWSER points at a missing file: ${fromEnv}`);
    return { path: fromEnv, source: "WORM_UI_BROWSER" };
  }
  const cache = join(homedir(), ".cache", "ms-playwright");
  const installHint = "install one with: npx playwright-core install chromium-headless-shell (or `chromium`)";
  if (existsSync(cache)) {
    // Prefer the newest installed chromium_headless_shell build in the ms-playwright cache.
    const dirs = [];
    for (const entry of readdirSafe(cache)) {
      const m = /^(chromium_headless_shell|chromium)-(\d+)$/.exec(entry);
      if (m) dirs.push({ entry, kind: m[1], rev: Number(m[2]) });
    }
    dirs.sort((a, b) => (a.kind === b.kind ? b.rev - a.rev : a.kind === "chromium_headless_shell" ? -1 : 1));
    for (const d of dirs) {
      const sub = d.kind === "chromium_headless_shell"
        ? join(cache, d.entry, "chrome-headless-shell-linux64", "chrome-headless-shell")
        : join(cache, d.entry, "chrome-linux64", "chrome");
      if (existsSync(sub)) return { path: sub, source: `ms-playwright cache (${d.entry})` };
    }
  }
  for (const sys of ["/usr/bin/chromium-browser", "/usr/bin/chromium", "/snap/bin/chromium"]) {
    if (existsSync(sys)) return { path: sys, source: "system chromium" };
  }
  throw new SetupError(`no Chromium found. ${installHint}`);
}

function readdirSafe(p) {
  try { return readdirSync(p); } catch { return []; }
}

// ---- Preflight: Spin reachable + served bundle == built bundle (B1/B2) --------
async function preflight(baseUrl) {
  let health;
  try {
    const res = await fetch(baseUrl + "/healthz", { signal: AbortSignal.timeout(10_000) });
    health = { status: res.status, body: await res.text() };
  } catch (e) {
    throw new SetupError(
      `Spin not reachable at ${baseUrl} (${e.message}).\n` +
      `Build and serve first:\n` +
      `  npm --prefix ui ci && npm --prefix ui run build\n` +
      `  cargo build --target wasm32-wasip2 --release\n` +
      `  spin up --listen 127.0.0.1:3000 &`
    );
  }
  if (health.status !== 200) {
    throw new SetupError(`Spin /healthz returned ${health.status}: ${health.body.slice(0, 200)}`);
  }
  const localPath = join(UI_DIR, "dist", "bundle.js");
  if (!existsSync(localPath)) {
    throw new SetupError(`ui/dist/bundle.js missing — run: npm --prefix ui run build`);
  }
  const local = createHash("sha256").update(readFileSync(localPath)).digest("hex");
  let served;
  try {
    const res = await fetch(baseUrl + "/dist/bundle.js", { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    served = createHash("sha256").update(Buffer.from(await res.arrayBuffer())).digest("hex");
  } catch (e) {
    throw new SetupError(`could not fetch served /dist/bundle.js from ${baseUrl}: ${e.message}`);
  }
  if (served !== local) {
    throw new SetupError(
      `served bundle (${served.slice(0, 16)}…) ≠ built ui/dist/bundle.js (${local.slice(0, 16)}…). ` +
      `The wasm embeds the bundle at compile time — rebuild and restart Spin.`
    );
  }
  return { localSha256: local, servedSha256: served, health };
}

function gitCommit() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: UI_DIR, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

// ---- In-page test-only adapters (product code untouched) -----------------------
// Seeded Math.random (B1/B2 stream) + the rAF recorder extended for the soak:
//   - the EMULATED-BACKGROUND hidden gate: while hidden, registrations park
//     (the product's gameLoop stops exactly like a truly backgrounded tab);
//     un-hide flushes the parked callbacks through the native rAF,
//   - the timer NET counter (handler-growth contract S6),
//   - the 1 Hz telemetry sampler (null-safe across every probe),
//   - marks + range pulls (per-segment frame slices without in-page growth).
// The busy-wait delay (failure proof) lands INSIDE the callback's timed span,
// same channel B2 established.
function makeInitScript({ delayMs = 0 }) {
  const parts = [`(() => {`];
  parts.push(`{
    const SEED = ${RANDOM_SEED} >>> 0;
    let a = SEED;
    Math.random = function wormSoakSeededRandom() {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    window.__wormPerfResetRandom = () => { a = SEED; };
  }`);
  parts.push(`{
    const S = window.__wormSoak = {
      hidden: false, pending: [], registrations: 0, frames: 0,
      ts: [], workMs: [], marks: [], delayMs: ${delayMs}, delaySpins: 0,
    };
    window.__wormSoakTimers = { net: 0 };
    window.__wormSoakTelemetry = [];
    const orig = window.requestAnimationFrame.bind(window);
    const origSI = window.setInterval.bind(window);
    const origCI = window.clearInterval.bind(window);
    const timerIds = new Set();
    window.requestAnimationFrame = function wormSoakRaf(cb) {
      S.registrations++;
      if (S.hidden) { S.pending.push(cb); return 0; } // emulated background: park
      return orig(function wormSoakRafCb(ts) {
        S.frames++;
        const t0 = performance.now();
        try {
          cb(ts);
          if (S.delayMs > 0) {
            // Failure proof: INSIDE the timed span (B2's channel).
            const end = performance.now() + S.delayMs;
            let x = 0;
            while (performance.now() < end) x++;
            S.delaySpins += x;
          }
        } finally {
          const t1 = performance.now();
          S.ts.push(ts);
          S.workMs.push(t1 - t0);
        }
      });
    };
    window.setInterval = function wormSoakSetInterval(fn, ms, ...args) {
      const id = origSI(fn, ms, ...args);
      timerIds.add(id);
      window.__wormSoakTimers.net++;
      return id;
    };
    window.clearInterval = function wormSoakClearInterval(id) {
      if (timerIds.has(id)) { timerIds.delete(id); window.__wormSoakTimers.net--; }
      return origCI(id);
    };
    // EMULATED backgrounding: park rAF + flip the visibility getters + fire
    // visibilitychange. The product has no visibility listeners (verified on
    // main), so this is fidelity + an honest record, not a behavior trigger.
    window.__wormSoakSetHidden = (hidden) => {
      if (hidden) {
        S.hidden = true;
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
        // Atomic snapshot AT the gate flip: the freeze contract's frame baseline
        // must be read in the same task as the hide. A separate evaluate drifts
        // by the in-flight-frame latency and misreports a working park as broken.
        return { frames: S.frames, pending: S.pending.length };
      }
      S.hidden = false;
      delete document.visibilityState; // restore the prototype getters
      delete document.hidden;
      const parked = S.pending.splice(0);
      for (const cb of parked) orig(cb); // resume: the gameLoop re-registers itself
      return { frames: S.frames, flushed: parked.length };
    };
    window.__wormSoakMark = (name) => {
      const m = { name, frames: S.frames, registrations: S.registrations, t: performance.now(), wall: Date.now() };
      S.marks.push(m);
      return m;
    };
    window.__wormSoakRange = (fromFrames, toFrames) => ({
      ts: S.ts.slice(fromFrames, toFrames),
      workMs: S.workMs.slice(fromFrames, toFrames),
    });
    // 1 Hz telemetry sampler — null-safe across every probe (the GL-loss lane
    // disposes the renderer mid-run; probes go null by contract).
    const sample = () => {
      const dbg = window.__voxelDebug ? window.__voxelDebug() : null;
      const sb = window.__sandboxState ? window.__sandboxState() : null;
      const ah = window.__ambientHud ? window.__ambientHud() : null;
      const perf = window.__perfStats ? window.__perfStats() : null;
      const cen = window.__sceneCensus ? window.__sceneCensus() : null;
      const ob = dbg && dbg.observe ? dbg.observe : null;
      window.__wormSoakTelemetry.push({
        t: performance.now(), wall: Date.now(),
        mode: dbg ? dbg.mode : null, ready: dbg ? dbg.ready : null,
        owner: dbg && dbg.cameraOwnerState ? dbg.cameraOwnerState.owner : null,
        observeActive: ob ? ob.active : null,
        shotId: ob ? ob.shotId : null, phase: ob ? ob.phase : null,
        targetId: ob ? ob.targetId : null, motion: ob ? ob.motion : null,
        internalT: ob ? ob.internalT : null,
        pose: dbg && dbg.cameraPose ? { az: dbg.cameraPose.az, el: dbg.cameraPose.el, dist: dbg.cameraPose.dist, target: dbg.cameraPose.target } : null,
        headPos: dbg ? dbg.headPos : null,
        score: sb ? sb.score : null, head: sb ? sb.head : null,
        chunks: sb && sb.sandbox && sb.sandbox.chunks ? { loaded: sb.sandbox.chunks.loaded, generated: sb.sandbox.chunks.generated, evicted: sb.sandbox.chunks.evicted } : null,
        pools: dbg ? { dustAlive: dbg.dustAlive, rainAlive: dbg.rainAlive, spineCount: dbg.spineCount, reticleCount: dbg.reticleCount } : null,
        census: cen, perf,
        hud: ah ? { state: ah.state, hideCount: ah.hideCount, wakeCount: ah.wakeCount, enterCount: ah.enterCount, exitCount: ah.exitCount } : null,
        heap: performance.memory ? performance.memory.usedJSHeapSize : null,
        visibility: document.visibilityState,
        soakHidden: S.hidden,
      });
    };
    const whenReady = () => {
      if (typeof window.__serverWorld !== "function") { setTimeout(whenReady, 100); return; }
      origSI(sample, ${TELEMETRY_INTERVAL_MS}); // native interval: not net-counted
    };
    whenReady();
  }`);
  parts.push(`})();`);
  return parts.join("\n");
}

// ---- Chrome helpers (B1/A2 patterns: dock open, Lab tab, spectator button) ----
async function ensureChromeForObserve(page) {
  // Dock collapsed? Open it (the toggle is itself chrome — A2 keeps it reachable).
  // The dock is #side-dock with the dock-collapsed class (index.html/main.js).
  const collapsed = await page.evaluate(() => {
    const dock = document.getElementById("side-dock");
    return !!dock && dock.classList.contains("dock-collapsed");
  }).catch(() => false);
  if (collapsed) await page.click("#btn-dock-toggle").catch(() => {});
  const tabBox = await page.locator("#tab-lab").boundingBox();
  if (!tabBox) throw new SetupError("setup: #tab-lab has no bounding box");
  const selected = await page.evaluate(() => {
    const t = document.querySelector("[data-dock-tab][aria-selected='true']");
    return t ? t.id : null;
  });
  if (selected !== "tab-lab") await page.click("#tab-lab");
  await page.waitForFunction(() => {
    const t = document.querySelector("[data-dock-tab][aria-selected='true']");
    return t && t.id === "tab-lab";
  }, null, { polling: 100, timeout: 5000 });
  await page.waitForFunction(() => {
    const b = document.getElementById("btn-spectator");
    return b && b.offsetParent !== null;
  }, null, { polling: 100, timeout: 5000 });
}

async function enterObserve(page) {
  await page.click("#btn-spectator");
  await page.waitForFunction(() => {
    const d = window.__voxelDebug();
    return !!(d && d.observe && d.observe.active && d.observe.owner === "observe" && d.mode === "3d" && d.ready);
  }, null, { polling: 100, timeout: 15_000 });
}

async function exitObserveViaEscape(page) {
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => {
    const d = window.__voxelDebug();
    const ah = window.__ambientHud ? window.__ambientHud() : null;
    return !!(d && (!d.observe || !d.observe.active) && d.cameraOwnerState && d.cameraOwnerState.owner === "follow"
      && ah && ah.state === "off");
  }, null, { polling: 100, timeout: 10_000 });
}

async function exitObserveViaButton(page) {
  // Wake first (the chrome may be ambient-hidden): a stationary tap on the
  // canvas reveals the chrome WITHOUT activating anything under it (A2's
  // click-swallow), then the spectator button toggles the session off.
  const box = await page.locator("#voxel-canvas").boundingBox();
  if (box) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => {
    const b = document.getElementById("btn-spectator");
    return b && b.offsetParent !== null;
  }, null, { polling: 100, timeout: 5000 });
  await page.click("#btn-spectator");
  await page.waitForFunction(() => {
    const d = window.__voxelDebug();
    const ah = window.__ambientHud ? window.__ambientHud() : null;
    return !!(d && (!d.observe || !d.observe.active) && d.cameraOwnerState && d.cameraOwnerState.owner === "follow"
      && ah && ah.state === "off");
  }, null, { polling: 100, timeout: 10_000 });
}

// Wait for deterministic end states (B1/B2 settleUi, verbatim semantics).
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
  // statement of window.onload) — poll for it.
  await page.waitForFunction(() => typeof window.__serverWorld === "function", null, {
    polling: 250, timeout: BOOT_TIMEOUT_MS,
  });
}

// Segment setup: pinned seed + mode + signature weather (B2's applyCaseSetup,
// plus the arena seed re-apply that resets the run deterministically).
async function applySegmentSetup(page, seg) {
  await page.evaluate(() => window.__wormPerfResetRandom && window.__wormPerfResetRandom());
  await page.fill("#sandbox-seed", String(WORLD_SEED));
  const st = await page.evaluate(() => window.__sandboxState());
  const wantSandbox = seg.mode === "sandbox";
  if (wantSandbox !== st.on) {
    await page.click("#btn-sandbox");
  } else if (!wantSandbox) {
    await page.click("#btn-sandbox-seed"); // arena: re-apply pinned seed (resetGame)
  }
  if (seg.mode === "arena") {
    // worm#206: the death lane's always-straight drive needs LETHAL bounds.
    // The UI default is WRAP — the head teleports at the edges, so the bounds
    // never kill and "straight into the bounds" silently laps the torus while
    // the worm keeps eating (no death). Pin SOLID so the arena bounds are
    // actually lethal and the driven-death premise holds. `walls` is part of
    // simConfigKey, so the next tick starts a fresh run on the pinned world.
    await page.click(`[data-attr="walls"] [data-val="SOLID"]`);
  }
  await page.click(`[data-attr="theme"] [data-val="${seg.theme}"]`);
  await page.click(`[data-attr="weather"] [data-val="${seg.weather}"]`);
  await settleUi(page);
  // The renderer must be 3D-ready before the watch (S1).
  await page.waitForFunction(() => {
    const d = window.__voxelDebug();
    return !!(d && d.mode === "3d" && d.ready);
  }, null, { polling: 250, timeout: 30_000 });
}

function whitelistedConsoleError(text) {
  return CONSOLE_ALLOWLIST.some((re) => re.test(text));
}

// Errors with wall timestamps so lane windows can attribute them.
function attachErrorListeners(page, entry) {
  page.on("pageerror", (e) => {
    entry.errors.push({ wall: Date.now(), text: String((e && e.stack) || e) });
  });
  page.on("console", (m) => {
    if (m.type() === "error") entry.consoleErrors.push({ wall: Date.now(), text: m.text() });
  });
}

function errorsInWindow(entry, w0, w1) {
  return entry.errors.filter((e) => e.wall >= w0 && e.wall <= w1).length
    + entry.consoleErrors.filter((e) => !whitelistedConsoleError(e.text) && e.wall >= w0 && e.wall <= w1).length;
}

// WebGL adapter honesty probe (B2's — evidence, not assumption).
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

// ---- Pixel lane -----------------------------------------------------------------
// One canvas probe: element screenshot → decode → stats → diff vs the previous
// sample of the SAME size (a size change resets the diff baseline — there is
// nothing comparable across viewports). Classification happens in CONTEXT:
// phase + hidden state ride along with every sample.
async function pixelProbe(page, prev, outDir, segName, index, perfOffset) {
  const wall = Date.now();
  const ctx = await page.evaluate(() => {
    const d = window.__voxelDebug();
    const cv = document.getElementById("voxel-canvas");
    return {
      hidden: window.__wormSoak.hidden,
      frames: window.__wormSoak.frames,
      phase: d && d.observe ? d.observe.phase : null,
      visible: !!(cv && cv.offsetParent !== null && cv.style.display !== "none"),
      w: cv ? cv.width : 0, h: cv ? cv.height : 0,
    };
  });
  if (!ctx.visible) {
    return { wall, framesAt: ctx.frames, phase: ctx.phase, hidden: ctx.hidden, skipped: "canvas not visible", file: null };
  }
  // The screenshot is the expensive op (~3-4 s GL readback under SwiftShader).
  // Bracket it with NODE timing and convert to the page perf clock via the
  // per-segment offset (mark0.wall - mark0.t) — two extra performance.now()
  // round-trips per probe would queue behind a saturated main thread and cost
  // more than the conversion is worth.
  const probePerf0 = wall - perfOffset;
  const buf = await page.locator("#voxel-canvas").screenshot({ type: "png" });
  const probePerf1 = Date.now() - perfOffset;
  const img = decodePNG(buf);
  const stats = pngStats(img);
  let differingPct = null;
  if (prev && prev.img && prev.img.width === img.width && prev.img.height === img.height) {
    // pngDiff reports a PERCENTAGE; the stats module works in fractions.
    differingPct = pngDiff(prev.img, img).differingPct / 100;
  }
  const cls = classifyPixelSample({
    uniqueColors: stats.uniqueColors,
    topColorFraction: stats.topColorFraction,
    differingPct,
    phase: ctx.phase,
    hidden: ctx.hidden,
  });
  const file = join(outDir, `${segName}-${String(index).padStart(3, "0")}.png`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, buf);
  return {
    wall, framesAt: ctx.frames, phase: ctx.phase, hidden: ctx.hidden,
    w: img.width, h: img.height, stats, differingPct, cls, file, img,
    probeWindow: [probePerf0, probePerf1], probeMs: probePerf1 - probePerf0,
  };
}

// ---- Perturbation lanes -------------------------------------------------------------

async function resizeLane(page, entry, segStartWall) {
  const rec = { name: "resize", from: VIEWPORT, to: RESIZE_ALT };
  const before = await page.evaluate(() => {
    const w = document.getElementById("arena-wrap");
    const cv = document.getElementById("voxel-canvas");
    return { wrapW: w.clientWidth, wrapH: w.clientHeight, cvW: cv.width, cvH: cv.height, dpr: window.devicePixelRatio };
  });
  rec.before = before;
  await page.setViewportSize(RESIZE_ALT);
  await sleep(2500); // ResizeObserver → resizeCanvas → renderer aspect settle
  const after = await page.evaluate(() => {
    const w = document.getElementById("arena-wrap");
    const cv = document.getElementById("voxel-canvas");
    return { wrapW: w.clientWidth, wrapH: w.clientHeight, cvW: cv.width, cvH: cv.height, dpr: window.devicePixelRatio };
  });
  rec.after = after;
  rec.canvasFollowed = Math.abs(after.cvW - after.wrapW * after.dpr) <= 2 && Math.abs(after.cvH - after.wrapH * after.dpr) <= 2;
  rec.errorsInLane = errorsInWindow(entry, segStartWall, Date.now());
  await page.setViewportSize(VIEWPORT);
  await sleep(2000);
  const restored = await page.evaluate(() => {
    const w = document.getElementById("arena-wrap");
    const cv = document.getElementById("voxel-canvas");
    return { wrapW: w.clientWidth, wrapH: w.clientHeight, cvW: cv.width, cvH: cv.height, dpr: window.devicePixelRatio };
  });
  rec.restoredFollowed = Math.abs(restored.cvW - restored.wrapW * restored.dpr) <= 2 && Math.abs(restored.cvH - restored.wrapH * restored.dpr) <= 2;
  return rec;
}

async function freezeLane(page, entry, lanes, segStartWall) {
  const rec = {
    name: "freeze-emulated",
    method: "rAF parked + synthetic visibilitychange (EMULATED — headless cannot truly background; timers left unthrottled)",
    freezeMs: lanes.freezeMs, resumeCheckMs: lanes.resumeCheckMs,
  };
  const shownPerf = await page.evaluate(() => performance.now());
  const hiddenWall = Date.now();
  // setHidden(true) flips the gate AND returns the frame baseline atomically
  // in the same task. Reading frames in a separate evaluate (the old shape)
  // drifted by the in-flight-frame latency and compared a working park against
  // a stale baseline — reporting `framesFrozen: false` for a freeze that worked.
  const atHidden = await page.evaluate(() => window.__wormSoakSetHidden(true));
  const framesAtHidden = atHidden.frames;
  // Drain the already-scheduled callbacks (the in-flight game-loop frame plus
  // any one-shot rAFs), then measure the STEADY-STATE rate: a working park
  // advances ZERO frames across the rest of the window.
  await sleep(Math.min(2000, lanes.freezeMs));
  const f2 = await page.evaluate(() => window.__wormSoak.frames);
  await sleep(Math.max(0, lanes.freezeMs - 2000));
  const f3 = await page.evaluate(() => window.__wormSoak.frames);
  rec.framesAtHidden = framesAtHidden;
  rec.framesAdvancedDuringFreeze = f3 - framesAtHidden;
  rec.framesFrozen = f3 - f2 === 0; // steady-state: the rAF loop truly stopped
  // Read AFTER the freeze: a parked loop leaves its callback sitting in pending.
  rec.parked = await page.evaluate(() => window.__wormSoak.pending.length);
  await page.evaluate(() => window.__wormSoakSetHidden(false));
  rec.flushed = await page.evaluate(() => window.__wormSoak.pending.length === 0);
  await sleep(lanes.resumeCheckMs);
  const resume = await page.evaluate(([shownPerf]) => {
    const S = window.__wormSoak;
    let firstTs = null;
    for (const t of S.ts) { if (t >= shownPerf) { firstTs = t; break; } }
    return { frames: S.frames, firstTsAfterShown: firstTs };
  }, [shownPerf]);
  rec.framesBefore = framesAtHidden;
  rec.framesAfter = resume.frames;
  rec.resumeMs = resume.firstTsAfterShown != null ? resume.firstTsAfterShown - shownPerf : null;
  rec.shownPerf = shownPerf;
  rec.errorsInWindow = errorsInWindow(entry, hiddenWall - 500, Date.now());
  const chk = checkFreezeRecovery({
    framesBefore: framesAtHidden, framesAtShown: framesAtHidden, framesAfter: resume.frames,
    firstFrameAfterShownMs: rec.resumeMs, shownMs: shownPerf, errors: rec.errorsInWindow,
  }, { resumeCeilingMs: RESUME_CEILING_MS });
  rec.recovery = chk;
  return rec;
}

async function takeoverLane(page, entry, lanes, segStartWall) {
  const rec = { name: "takeover-drag", burstMs: lanes.takeoverBurstMs };
  const box = await page.locator("#voxel-canvas").boundingBox();
  if (!box) throw new SetupError("takeover lane: #voxel-canvas has no bounding box");
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const poseBefore = await page.evaluate(() => {
    const p = window.__voxelDebug().cameraPose;
    return p ? { az: p.az, el: p.el, dist: p.dist } : null;
  });
  rec.poseBefore = poseBefore;
  // Drag: pointer down at center, 12 steps of (+15, +3.3) px, up.
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(cx + 15 * i, cy + 3.3 * i);
    await sleep(20);
  }
  await page.mouse.up();
  const poseAfter = await page.evaluate(() => {
    const p = window.__voxelDebug().cameraPose;
    return p ? { az: p.az, el: p.el, dist: p.dist } : null;
  });
  rec.poseAfter = poseAfter;
  rec.deviation = poseBefore && poseAfter
    ? { dAz: Math.abs(poseAfter.az - poseBefore.az), dDist: Math.abs(poseAfter.dist - poseBefore.dist) }
    : null;
  // Pose burst through the takeover adoption + bounded re-ease.
  const burst = await page.evaluate((ms) => new Promise((resolve) => {
    const out = [];
    const t0 = performance.now();
    const id = setInterval(() => {
      const d = window.__voxelDebug();
      const p = d && d.cameraPose;
      out.push({ t: performance.now(), pose: p ? { az: p.az, el: p.el, dist: p.dist, target: p.target } : null });
      if (performance.now() - t0 >= ms) { clearInterval(id); resolve(out); }
    }, 50);
  }), lanes.takeoverBurstMs);
  const series = velocitySeries(burst);
  rec.snapback = checkNoSnapback(series, SNAPBACK_CEILING_UPS, "takeover-re-ease");
  rec.speed = summarizeSpeed(series);
  // Raw pose series (target + orbit) so a snap-back spike is ATTRIBUTABLE:
  // target translation (a respawn re-target — the camera correctly following a
  // teleported worm) vs an orbit swing (az/el/dist changing — a real re-ease
  // snap). cameraPosition folds the target in, so absolute speed alone cannot
  // tell these apart; this series can.
  rec.burst = burst.map((s) => ({
    t: Math.round(s.t),
    target: s.pose && s.pose.target ? [+s.pose.target.x.toFixed(2), +s.pose.target.y.toFixed(2), +s.pose.target.z.toFixed(2)] : null,
    az: s.pose ? +s.pose.az.toFixed(4) : null,
    el: s.pose ? +s.pose.el.toFixed(4) : null,
    dist: s.pose ? +s.pose.dist.toFixed(3) : null,
  }));
  const after = await page.evaluate(() => {
    const d = window.__voxelDebug();
    return { observeActive: d.observe ? d.observe.active : null, owner: d.cameraOwnerState ? d.cameraOwnerState.owner : null };
  });
  rec.sessionSurvived = after.observeActive === true;
  rec.ownerAfter = after.owner;
  rec.errorsInLane = errorsInWindow(entry, segStartWall, Date.now());
  rec.wall = Date.now(); // S11 wake-window anchor (chrome visible around the drag)
  return rec;
}

// Deterministic death/reset cycle via the worm#64 pilot seam: an
// always-straight policy walks the worm into the arena's lethal bounds
// (spawn (10,8), 22×16 board → ≤21 ticks ≈ 2 s), the AI auto-respawn resets
// the field, and the observe session must survive + re-acquire within the
// planner's bounded reframe.
async function deathLane(page, entry, lanes, segStartWall) {
  const rec = { name: "death-cycle", method: "always-straight pilotOverride (worm#64 seam) → lethal bounds → AI auto-respawn" };
  const baseline = await page.evaluate(() => window.__sandboxState().score);
  rec.baselineScore = baseline;
  // Diagnostic: an in-page score/head/guard sampler so a MISSED driven death
  // is ATTRIBUTABLE (worm#206), not just reported. Flat score + null head =
  // the override never took hold (worm dead/respawning); moving head + an
  // escaping stuck guard = the guard owns the heading, not the override (the
  // hijack); a score dip the waitForFunction missed = a detection race.
  await page.evaluate((base) => {
    window.__deathDiag = { baseline: base, timeline: [] };
    const t0 = performance.now();
    window.__deathDiagTimer = setInterval(() => {
      const s = window.__sandboxState();
      const d = window.__voxelDebug();
      const g = window.__stuckState ? window.__stuckState() : null;
      window.__deathDiag.timeline.push({
        t: Math.round(performance.now() - t0),
        score: s && Number.isFinite(s.score) ? s.score : null,
        head: d ? d.headPos : null,
        escaping: !!(g && g.escaping),
      });
    }, 250);
  }, baseline);
  // Install the override and capture the facts the failure attribution needs
  // (worm#206): did the seam actually take hold, and are the arena bounds
  // lethal? The walls value is read from the live HUD pill (no product probe
  // change) — WRAP wraps at the edges (non-lethal), SOLID clamps so the
  // bounds kill. The seam returns true only when CLEARED, so a `false` return
  // here confirms the always-straight policy is installed.
  const install = await page.evaluate(() => {
    const installed = window.__pilotOverride({
      sensors: () => new Array(12).fill(0),
      act: () => ({ action: 0, probs: [1, 0, 0] }), // STRAIGHT
    }) === false;
    const pill = document.getElementById("pill-walls");
    return { installed, walls: pill ? String(pill.textContent || "").trim() : null };
  });
  rec.overrideInstalled = install.installed;
  rec.wallsAtInstall = install.walls;
  const died = await page.waitForFunction((base) => {
    const sb = window.__sandboxState();
    return !!(sb && Number.isFinite(sb.score) && sb.score < base);
  }, baseline, { polling: 100, timeout: lanes.deathDetectMs }).then(() => true).catch(() => false);
  // Remove the override immediately — the trained pilot resumes steering.
  await page.evaluate(() => window.__pilotOverride(null));
  rec.deathDiag = await page.evaluate(() => { clearInterval(window.__deathDiagTimer); return window.__deathDiag; });
  rec.deathDetected = died;
  rec.guardEscapeCount = countEscapeTransitions(rec.deathDiag && rec.deathDiag.timeline);
  if (!died) {
    const reason = attributeDeathLaneFailure({
      died: false,
      overrideInstalled: rec.overrideInstalled,
      wallsLethal: rec.wallsAtInstall !== "WRAP",
      guardEscapeCount: rec.guardEscapeCount,
    });
    rec.violation = `no score reset (death) within ${lanes.deathDetectMs} ms of the always-straight override — ${reason}`;
    return rec;
  }
  const post = await page.evaluate(() => {
    const d = window.__voxelDebug();
    const evts = d && d.observe ? d.observe.events : [];
    const deathEvts = evts.filter((e) => e.kind === "death");
    return {
      deathEventT: deathEvts.length ? deathEvts[deathEvts.length - 1].t : null,
      observeActive: d && d.observe ? d.observe.active : null,
      owner: d && d.cameraOwnerState ? d.cameraOwnerState.owner : null,
    };
  });
  rec.deathEventT = post.deathEventT;
  rec.sessionStayedActive = post.observeActive === true;
  rec.ownerAfter = post.owner;
  // Re-acquisition: the planner's death reframe eases back to the worm
  // (targetId 'worm', or the commanded target within 10 u of the head's
  // world position) — bounded, never a cut and never stuck.
  const t0 = post.deathEventT != null ? post.deathEventT : (await page.evaluate(() => performance.now()));
  const reacqOk = await page.waitForFunction(() => {
    const d = window.__voxelDebug();
    if (!d || !d.observe || !d.observe.pose) return false;
    if (d.observe.targetId === "worm") return true;
    const hp = d.headPos;
    if (!hp) return false;
    const tg = d.observe.pose.target;
    const dx = tg.x - hp[0], dz = tg.z - hp[1];
    return Math.sqrt(dx * dx + dz * dz) <= 10;
  }, null, { polling: 200, timeout: lanes.reacquireMs }).then(() => true).catch(() => false);
  rec.reacquired = reacqOk;
  rec.reacquiredMs = reacqOk ? (await page.evaluate(() => performance.now())) - t0 : null;
  rec.errorsInLane = errorsInWindow(entry, segStartWall, Date.now());
  const chk = checkDeathCycle({
    deathEvents: 1, expectedDeaths: 1,
    reacquiredMs: rec.reacquiredMs, sessionStayedActive: rec.sessionStayedActive,
    errors: rec.errorsInLane,
  }, { reacquireCeilingMs: lanes.reacquireMs });
  rec.contract = chk;
  return rec;
}

function sleep(ms) { return new Promise((res) => setTimeout(res, ms)); }

// ---- Segment runner ------------------------------------------------------------------

async function runSegment(browser, seg, opts, lanes, runCtx) {
  const entry = {
    name: `seg${seg.index}-${seg.theme.toLowerCase()}`,
    theme: seg.theme, mode: seg.mode, weather: seg.weather, cycle: seg.cycle,
    seed: WORLD_SEED, durationMs: seg.durationMs,
    failures: [], errors: [], consoleErrors: [], warnings: [],
    perturbations: {},
  };
  const fail = (contract, message, artifacts) => {
    const f = { at: new Date().toISOString(), seed: WORLD_SEED, theme: seg.theme, mode: seg.mode, contract, message, artifacts: artifacts || [] };
    entry.failures.push(f);
    runCtx.failures.push(f);
  };
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE });
  await context.route("**/api/world/**", (route) => route.abort());
  if (runCtx.threeSource) {
    // Retained-pool failure proof: harness-served three copy (B2's channel).
    await context.route("**/three@0.169.0/build/three.module.js", (route) =>
      route.fulfill({ status: 200, contentType: "text/javascript", body: runCtx.threeSource }));
  }
  await context.addInitScript(makeInitScript({ delayMs: opts.perturbDelayMs }));
  const page = await context.newPage();
  attachErrorListeners(page, entry);
  try {
    await bootPage(page, opts.baseUrl);
    if (opts.perturbRetainedPool) {
      await page.evaluate(() => { window.__wormPerfRetainDecor = true; });
    }
    await applySegmentSetup(page, seg);
    if (!runCtx.gpu.value) runCtx.gpu.value = await probeGpu(page);

    // Boundary probes (drift inputs) + handler/timer baselines.
    entry.censusStart = await page.evaluate(() => window.__sceneCensus());
    entry.infoStart = await page.evaluate(() => window.__perfStats());
    entry.timersStart = await page.evaluate(() => window.__wormSoakTimers.net);

    await ensureChromeForObserve(page);
    await enterObserve(page);
    const mark0 = await page.evaluate(() => window.__wormSoakMark("seg-start"));
    const segStartWall = Date.now();
    // Node-wall → page-perf clock offset, free from the mark (both clocks).
    const perfOffset = mark0.wall - mark0.t;
    const deadline = segStartWall + seg.durationMs;

    // Watch loop: perturbation schedule by fraction + 5 s pixel probes.
    const done = { resize: false, freeze: false, takeover: false, death: false };
    const pixelSamples = [];
    let prev = null;
    let nextPixel = segStartWall + 1500; // first probe ~1.5 s in (scene settled)
    let pixelIndex = 0;
    // Per-lane wall-clock timing — a lane that blocks past the next frac
    // boundary starves every later lane (the loop is single-threaded). This
    // makes that starvation visible in the manifest instead of silent.
    const laneTimings = [];
    let loopIterations = 0;
    const timedLane = async (name, fn) => {
      const startWall = Date.now();
      const r = await fn();
      laneTimings.push({ name, startWall, endWall: Date.now(), ms: Date.now() - startWall });
      return r;
    };
    while (Date.now() < deadline) {
      loopIterations++;
      const now = Date.now();
      const frac = (now - segStartWall) / seg.durationMs;
      if (!done.resize && frac >= PERTURB.resize) {
        done.resize = true;
        entry.perturbations.resize = await timedLane("resize", () => resizeLane(page, entry, segStartWall));
      }
      if (!done.freeze && frac >= PERTURB.freeze) {
        done.freeze = true;
        entry.perturbations.freeze = await timedLane("freeze", () => freezeLane(page, entry, lanes, segStartWall));
      }
      if (!done.takeover && frac >= PERTURB.takeover) {
        done.takeover = true;
        entry.perturbations.takeover = await timedLane("takeover", () => takeoverLane(page, entry, lanes, segStartWall));
      }
      if (seg.isDeathLane && !done.death && frac >= PERTURB.death) {
        done.death = true;
        entry.perturbations.death = await timedLane("death", () => deathLane(page, entry, lanes, segStartWall));
      }
      if (now >= nextPixel) {
        nextPixel = now + PIXEL_INTERVAL_MS;
        const s = await timedLane("pixel-probe", () => pixelProbe(page, prev, runCtx.pixelsDir, entry.name, pixelIndex++, perfOffset));
        // Keep the decoded img ONLY on `prev` (the diff baseline) — the sample
        // list must not retain 4 MB/frame × 60 samples/segment.
        pixelSamples.push({ ...s, img: undefined });
        prev = s;
      }
      await sleep(250);
    }
    entry.laneTimings = laneTimings;
    entry.loopIterations = loopIterations;

    // Harness integrity: every lane scheduled for this segment MUST have fired.
    // A missed lane means the single-threaded loop starved (a blocking lane or
    // a slow probe consumed the budget) — a HARNESS defect, never a product
    // one, and it must never be silently misattributed to a product contract
    // (e.g. an un-fired takeover drag would otherwise read as a "stuck HUD").
    const scheduledLanes = ["resize", "freeze", "takeover"];
    if (seg.isDeathLane) scheduledLanes.push("death");
    const missedLanes = scheduledLanes.filter((name) => !done[name]);
    if (missedLanes.length) {
      fail("HARNESS", `segment ${entry.name}: lane(s) never fired (starved): ${missedLanes.join(", ")} — loopIterations=${loopIterations}; blocking lanes/probes consumed the watch budget before these fracs were reached`);
    }

    // ---- Capture the END-OF-WATCH state BEFORE the intentional exit ----
    // Everything the contracts measure (frame range, census, telemetry) must
    // reflect the WATCH window only. The 1 Hz native sampler keeps firing
    // after we exit Observe (expected: owner→follow, session inactive), so a
    // filter bounded by segEndWall would pull post-exit samples into the
    // owner-trace contract and fail it on correct behaviour. watchEndWall is
    // the hard boundary.
    const watchEndWall = Date.now();
    const mark1 = await page.evaluate(() => window.__wormSoakMark("seg-end"));
    entry.censusEnd = await page.evaluate(() => window.__sceneCensus());
    entry.infoEnd = await page.evaluate(() => window.__perfStats());
    entry.timersEnd = await page.evaluate(() => window.__wormSoakTimers.net);

    const rec = await page.evaluate(([a, b]) => window.__wormSoakRange(a, b), [mark0.frames, mark1.frames]);
    const telemetry = await page.evaluate(([w0, w1]) =>
      window.__wormSoakTelemetry.filter((s) => s.wall >= w0 && s.wall <= w1), [segStartWall, watchEndWall]);

    // Exit: alternate Escape / button so BOTH exit paths are proven per run.
    const exitMethod = seg.index % 2 === 0 ? "escape" : "button";
    entry.exitMethod = exitMethod;
    if (exitMethod === "escape") await exitObserveViaEscape(page);
    else await exitObserveViaButton(page);
    entry.exitMs = Date.now() - watchEndWall; // instrumentation: exit-path latency
    const segEndWall = watchEndWall; // clips + downstream windows bound to the watch

    // ---- Frame pacing / work (S4) ----
    // Product cadence only: deltas straddling a HARNESS measurement op are
    // excluded — (a) the screenshot probe (Playwright locator.screenshot()
    // forces a synchronous GL finish + PNG encode under SwiftShader, delaying
    // the next rAF — measurement overhead, not product pacing) and (b) the
    // emulated-freeze resume delta (rAF parked by construction). Both are
    // identified precisely so normal adjacent deltas are never dropped.
    const probeWindows = pixelSamples.filter((s) => s.probeWindow).map((s) => s.probeWindow);
    const freezeShownPerf = entry.perturbations.freeze ? entry.perturbations.freeze.shownPerf : null;
    const cleanDeltas = [];
    let harnessExcluded = 0;
    for (let i = 1; i < rec.ts.length; i++) {
      const gs = rec.ts[i - 1], ge = rec.ts[i];
      const isFreezeResume = freezeShownPerf != null && gs < freezeShownPerf && ge > freezeShownPerf;
      const isProbeGap = probeWindows.some(([os, oe]) => gs < oe && ge > os);
      if (isFreezeResume || isProbeGap) { harnessExcluded++; continue; }
      cleanDeltas.push({ i, gs, ge, delta: ge - gs });
    }
    const pacing = cleanDeltas.map((d) => d.delta);
    const pacingSummary = summarizeFrameMs(pacing);
    const workSummary = summarizeFrameMs(rec.workMs);
    entry.frames = mark1.frames - mark0.frames;
    entry.pacing = pacingSummary;
    entry.pacingExcludedHarnessGaps = harnessExcluded;
    entry.work = workSummary;
    // Stall detection over the SAME clean cadence (harness gaps already out).
    const stalls = [];
    for (const d of cleanDeltas) {
      if (d.delta <= STALL_CEILING_MS) continue;
      stalls.push({ index: d.i, ms: Math.round(d.delta) });
    }
    entry.stalls = stalls;
    // WORK p95 is the hard JS-bound contract. PACING p95 is evidence (the heavy
    // themes are SwiftShader rasterization-bound, not JS-bound — see the ceiling
    // derivation); the hard "renderer is alive" pacing contract is the MEDIAN
    // (frames actually advance, > 0.5 fps). A stalled renderer blows the median
    // here AND trips the S3 pixel-stationary contract AND the per-frame stall
    // warning below — three independent nets, none of them a brittle p95 gate.
    const budgetWork = checkFrameBudget(workSummary.p95, RAF_WORK_P95_CEILING_MS, `${entry.name}-work`);
    if (!budgetWork.ok) fail("S4", budgetWork.reason);
    if (pacingSummary.median != null && pacingSummary.median > STUCK_PACING_CEILING_MS) {
      fail("S4", `${entry.name}: median frame pacing ${fmtMs(pacingSummary.median)} > ${STUCK_PACING_CEILING_MS} ms — the renderer is effectively stuck (< ${Math.round(1000 / STUCK_PACING_CEILING_MS * 10) / 10} fps); not a pacing-band issue but a dead loop`);
    }
    if (stalls.length) entry.warnings.push(`S4: ${stalls.length} single-frame stall(s) > ${STALL_CEILING_MS} ms (reported, B2 pattern): ${stalls.map((s) => `#${s.index} ${s.ms}ms`).join(", ")}`);

    // ---- Handler growth + timer net (S6) ----
    const dFrames = mark1.frames - mark0.frames;
    const dRegs = mark1.registrations - mark0.registrations;
    entry.handlerRatio = dFrames > 0 ? dRegs / dFrames : null;
    if (entry.handlerRatio != null && entry.handlerRatio > HANDLER_RAF_RATIO_MAX) {
      fail("S6", `rAF registrations/frame ratio ${entry.handlerRatio.toFixed(3)} > ${HANDLER_RAF_RATIO_MAX} (handler growth)`);
    }
    entry.timersDelta = entry.timersEnd - entry.timersStart;
    if (entry.timersDelta > TIMER_NET_MAX) {
      fail("S6", `timer net grew by ${entry.timersDelta} during the segment (> ${TIMER_NET_MAX}) — handler growth`);
    }

    // ---- Owner trace (S5) — the unattended watch ----
    const watchTelemetry = telemetry.filter((s) => s.owner != null);
    const ownerChk = checkOwnerTrace(watchTelemetry, { allowedOwners: ["observe", "focus"], expectActive: true });
    entry.ownerTrace = { n: ownerChk.n, freeCount: ownerChk.freeCount, inactiveCount: ownerChk.inactiveCount, nanPose: ownerChk.nanPose };
    if (!ownerChk.ok) fail("S5", `owner trace: ${ownerChk.violations.join("; ")}`);

    // ---- Camera speed (S5) ----
    // The per-segment p95 is EVIDENCE (manifest), not a hard gate: bounded
    // transients — the viewport-resize display-widen and a signature-shot dist
    // reframe — produce 1-2 high-speed samples that are not a runaway camera,
    // and a hard p95 gate false-positives on them. The HARD contract is the
    // sustained-runaway detector: 3+ consecutive samples over a ceiling above
    // any legitimate transient. Growth over the soak is the DRIFT contract.
    const speedSeries = velocitySeries(telemetry);
    entry.speed = summarizeSpeed(speedSeries);
    const runawayChk = checkRunawaySpeed(speedSeries, { ceiling: RUNAWAY_CEILING_UPS, runLength: RUNAWAY_RUN_LENGTH });
    entry.speed.runaway = { ok: runawayChk.ok, ceiling: runawayChk.ceiling, runLength: runawayChk.runLength };
    if (!runawayChk.ok) fail("S5", runawayChk.reason);

    // ---- Pixel contracts (S3) ----
    // FAIL-CLOSED: a segment that ran long enough to sample but produced NO
    // usable pixel samples is a measurement hole — never a vacuous pass.
    const usablePixelSamples = pixelSamples.filter((s) => s.cls);
    if (usablePixelSamples.length === 0 && seg.durationMs >= 20_000) {
      fail("S3", `pixel sampling produced no usable samples over ${Math.round(seg.durationMs / 1000)} s (${pixelSamples.length} probes, all skipped) — the pixel lane is vacuous; the canvas visibility/screenshot path is broken, not the product`);
    }
    const blankCount = usablePixelSamples.filter((s) => s.cls && (s.cls.black || s.cls.uniform)).length;
    const runInput = usablePixelSamples.map((s) => ({
      t: s.wall, phase: s.phase, hidden: s.hidden, differingPct: s.differingPct, framesAt: s.framesAt,
    }));
    const runs = detectSuspiciousRuns(runInput);
    // Frame-context enrichment: a run with NO frames advanced across it is a
    // stall (shader compile / GC), not a stuck render — reported, not failed.
    for (const run of [...runs.frozenRuns, ...runs.motionStuckRuns]) {
      const bounding = pixelSamples.filter((s) => s.wall >= run.startT && s.wall <= run.endT + PIXEL_INTERVAL_MS);
      let advanced = null;
      if (bounding.length >= 2) advanced = bounding[bounding.length - 1].framesAt - bounding[0].framesAt;
      run.framesAdvanced = advanced;
      if (advanced === 0) {
        run.kind = "stall";
        entry.warnings.push(`S3: ${run.motion ? "motion" : "exact-zero"} run ${run.startT}→${run.endT} (${run.length} samples) with ZERO frames advanced — reported stall (B2 shader-compile signature), not a stuck render`);
      } else if (run.motion) {
        run.kind = "stuck";
        fail("S3", `stalled render during motion phase: ${run.length} near-zero samples ${run.startT}→${run.endT} (frames advancing: ${advanced})`);
      } else {
        run.kind = "stuck";
        fail("S3", `exact-zero canvas freeze with frames advancing: ${run.length} samples ${run.startT}→${run.endT} (frames advancing: ${advanced}) — the render loop is producing identical frames`);
      }
    }
    entry.pixelSummary = {
      samples: pixelSamples.length, blankOrUniform: blankCount,
      frozenRuns: runs.frozenRuns.length, motionStuckRuns: runs.motionStuckRuns.length,
      quietHoldSamples: runs.quietHoldSamples,
    };
    if (blankCount > 0) fail("S3", `${blankCount} blank/uniform canvas sample(s) — empty scene (B1's blank-canvas contract)`);
    // Scene validity right after each lane that can disturb it.
    const lastSample = pixelSamples[pixelSamples.length - 1];
    if (lastSample && lastSample.cls && !lastSample.cls.ok) {
      fail("S3", `final canvas sample invalid: ${lastSample.cls.reasons.join("; ")}`);
    }

    // ---- Errors (S2) ----
    const hardConsole = entry.consoleErrors.filter((e) => !whitelistedConsoleError(e.text));
    entry.errorSummary = { pageErrors: entry.errors.length, consoleHard: hardConsole.length };
    if (entry.errors.length > 0) {
      fail("S2", `${entry.errors.length} page error(s): ${entry.errors.slice(0, 3).map((e) => e.text.split("\n")[0]).join(" | ")}`, entry.errors.map((e) => e.text).slice(0, 5));
    }
    if (hardConsole.length > 0) {
      fail("S2", `${hardConsole.length} non-allowlisted console error(s): ${hardConsole.slice(0, 3).map((e) => e.text).join(" | ")}`);
    }

    // ---- Death lane extras (S7) + natural deaths ----
    if (seg.isDeathLane) {
      const deathRec = entry.perturbations.death;
      if (!deathRec) {
        fail("S7", "death lane never ran (schedule bug)");
      } else if (deathRec.violation) {
        fail("S7", deathRec.violation);
      } else if (deathRec.contract && !deathRec.contract.ok) {
        fail("S7", `death cycle: ${deathRec.contract.violations.join("; ")}`);
      }
      // Natural AI deaths beyond the driven one (product behavior — reported).
      let resets = 0;
      for (let i = 1; i < telemetry.length; i++) {
        const a = telemetry[i - 1].score, b = telemetry[i].score;
        if (Number.isFinite(a) && Number.isFinite(b) && b < a) resets++;
      }
      entry.naturalDeaths = Math.max(0, resets - 1);
      if (entry.naturalDeaths > 0) {
        entry.warnings.push(`S7: ${entry.naturalDeaths} additional natural AI death(s) during the watch (product behavior, reported — the trained pilot is not guaranteed immortal)`);
      }
    }

    // ---- Freeze lane extras (S9): pose continuity across the resume ----
    const freezeRec = entry.perturbations.freeze;
    // Harness integrity: a working park advances ZERO frames in the
    // steady-state window. If the rAF gate failed to stop the loop, the
    // background-recovery lane is not exercising what it claims — a harness
    // defect, never a silent pass dressed as a recovery test.
    if (freezeRec && freezeRec.framesFrozen === false) {
      fail("HARNESS", `freeze park FAILED: ${freezeRec.framesAdvancedDuringFreeze} frame(s) advanced during the emulated background (steady-state rate != 0) — the rAF gate did not stop the loop, so background recovery is not genuinely exercised`);
    }
    if (freezeRec && freezeRec.recovery && !freezeRec.recovery.ok) {
      fail("S9", `freeze recovery: ${freezeRec.recovery.violations.join("; ")}`);
    }
    if (freezeRec && freezeRec.recovery && freezeRec.recovery.ok) {
      // Velocity across [hidden-2s, resume+2s] must stay bounded (no snap-back
      // from the resume jump; the planner's resumeClampS 0.25 s bounds it).
      const w0 = (freezeRec.shownPerf - lanes.freezeMs) - 2000;
      const w1 = (freezeRec.shownPerf + (freezeRec.resumeMs || 0)) + 2000;
      const window_ = telemetry.filter((s) => s.t >= w0 && s.t <= w1);
      const vs = velocitySeries(window_);
      const snap = checkNoSnapback(vs, SNAPBACK_CEILING_UPS, "resume-continuity");
      freezeRec.resumeSnapback = snap;
      if (!snap.ok) fail("S9", `resume pose continuity: ${snap.reason}`);
    }

    // ---- Resize lane extras (S8) ----
    const resizeRec = entry.perturbations.resize;
    if (resizeRec) {
      if (!resizeRec.canvasFollowed) fail("S8", `canvas did not follow the viewport resize (before ${resizeRec.before.cvW}×${resizeRec.before.cvH}, after ${resizeRec.after.cvW}×${resizeRec.after.cvH}, wrap ${resizeRec.after.wrapW}×${resizeRec.after.wrapH})`);
      if (!resizeRec.restoredFollowed) fail("S8", "canvas did not restore after resizing back");
      if (resizeRec.errorsInLane > 0) fail("S8", `${resizeRec.errorsInLane} error(s) during the resize lane`);
    }

    // ---- Takeover lane extras (manual override must not be lost) ----
    const takeoverRec = entry.perturbations.takeover;
    if (takeoverRec) {
      if (!takeoverRec.sessionSurvived) fail("S5", "observe session did not survive the pointer takeover");
      if (takeoverRec.ownerAfter !== "observe") fail("S5", `owner became "${takeoverRec.ownerAfter}" after the pointer takeover (must stay observe — the planner adopts the deviation)`);
      if (!takeoverRec.snapback.ok) fail("S5", `takeover re-ease: ${takeoverRec.snapback.reason}`);
      if (takeoverRec.errorsInLane > 0) fail("S5", `${takeoverRec.errorsInLane} error(s) during the takeover lane`);
      if (takeoverRec.deviation && takeoverRec.deviation.dAz < 0.05) {
        entry.warnings.push(`S5: drag deviation only ${takeoverRec.deviation.dAz.toFixed(4)} rad (< takeoverAzRad 0.05) — the drag may not have orbited (harness defect, reported)`);
      }
    }

    // ---- HUD contracts (S11 — stuck-HUD detector) ----
    const hudSamples = telemetry.filter((s) => s.hud && s.hud.state !== "off");
    if (hudSamples.length) {
      const first = hudSamples[0].hud, last = hudSamples[hudSamples.length - 1].hud;
      entry.hud = { hideDelta: last.hideCount - first.hideCount, wakeDelta: last.wakeCount - first.wakeCount };
      if (entry.hud.hideDelta < 1) fail("S11", `chrome never hid during the unattended watch (idle-hide timer stuck: hideDelta ${entry.hud.hideDelta})`);
      if (entry.hud.wakeDelta < 1) fail("S11", `wake never fired despite the takeover drag (wake stuck: wakeDelta ${entry.hud.wakeDelta})`);
      const sawVisibleAfterDrag = hudSamples.some((s) =>
        s.hud.state === "visible" && entry.perturbations.takeover && s.wall >= entry.perturbations.takeover.wall - 6000);
      const sawHidden = hudSamples.some((s) => s.hud.state === "hidden");
      if (!sawHidden) entry.warnings.push("S11: chrome-hidden state never sampled (hide happened between samples?)");
      if (!sawVisibleAfterDrag) entry.warnings.push("S11: no chrome-visible sample after the takeover drag window (wake state not sampled)");
    } else {
      fail("S11", "no ambient-HUD samples during the watch (HUD not mounted?)");
    }

    // ---- Per-segment structural growth report (drift carries the hard bound) ----
    entry.censusGrowth = entry.censusStart && entry.censusEnd
      ? Object.fromEntries(Object.keys(entry.censusStart).map((k) => [k, (entry.censusEnd[k] || 0) - (entry.censusStart[k] || 0)]))
      : null;

    // ---- Clip capture (first/last minute of the segment) ----
    entry.clips = clipPathsFor(pixelSamples, segStartWall, segEndWall, runCtx, entry.name);

    runCtx.segments.push(entry);
    runCtx.telemetryAll.push(...telemetry.map((s) => ({ ...s, seg: entry.name })));
    runCtx.pixelAll.push(...pixelSamples.map((s) => ({ ...s, seg: entry.name, theme: seg.theme, cycle: seg.cycle })));
    console.log(`  ${entry.name}: ${entry.frames} frames, pacing p95 ${fmtMs(pacingSummary.p95)}, work p95 ${fmtMs(workSummary.p95)}, speed p95 ${fmtNum(entry.speed.p95)} u/s, deaths ${entry.naturalDeaths != null ? entry.naturalDeaths + 1 : 0}, failures ${entry.failures.length}`);
  } catch (e) {
    const f = { at: new Date().toISOString(), seed: WORLD_SEED, theme: seg.theme, mode: seg.mode, contract: "HARNESS", message: `segment error: ${e.message}`, artifacts: [] };
    entry.failures.push(f);
    runCtx.failures.push(f);
    console.error(`  ${entry.name}: HARNESS ERROR ${e.message}`);
  } finally {
    await context.close().catch(() => {});
  }
  return entry;
}

function clipPathsFor(pixelSamples, segStartWall, segEndWall, runCtx, segName) {
  const clips = [];
  const firstCut = segStartWall + CLIP_WINDOW_MS;
  const lastCut = segEndWall - CLIP_WINDOW_MS;
  for (const s of pixelSamples) {
    if (!s.file) continue;
    const isInFirst = s.wall <= firstCut;
    const isInLast = s.wall >= lastCut;
    if (isInFirst || isInLast) {
      const label = isInFirst ? "first" : "last";
      const dest = join(runCtx.clipsDir, `${segName}-${label}-${String(clips.length).padStart(2, "0")}.png`);
      try { copyFileSync(s.file, dest); clips.push(dest); } catch { /* disk full: the pixels/ copy remains */ }
    }
  }
  return clips;
}

// ---- WebGL loss lane -------------------------------------------------------------------

async function runWebglLoss(browser, opts, runCtx) {
  const entry = {
    name: "webgl-loss",
    supported: false, method: "WEBGL_lose_context.loseContext() (EMULATED GPU loss — no hardware removal)",
    failures: [], errors: [], consoleErrors: [], warnings: [],
  };
  const fail = (contract, message) => {
    const f = { at: new Date().toISOString(), seed: WORLD_SEED, theme: "CYBER", mode: "arena", contract, message, artifacts: [] };
    entry.failures.push(f);
    runCtx.failures.push(f);
  };
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE });
  await context.route("**/api/world/**", (route) => route.abort());
  await context.addInitScript(makeInitScript({ delayMs: 0 }));
  const page = await context.newPage();
  attachErrorListeners(page, entry);
  try {
    await bootPage(page, opts.baseUrl);
    const seg = { theme: "CYBER", mode: "arena", weather: "CLEAR" };
    await applySegmentSetup(page, seg);
    await ensureChromeForObserve(page);
    await enterObserve(page);
    entry.gpu = await probeGpu(page);
    // Arm the loss/restore handles BEFORE losing (extensions die with the context).
    const armed = await page.evaluate(() => {
      const cv = document.getElementById("voxel-canvas");
      const gl = cv ? (cv.getContext("webgl2") || cv.getContext("webgl")) : null;
      if (!gl) return { available: false };
      const ext = gl.getExtension("WEBGL_lose_context");
      if (!ext) return { available: false, reason: "WEBGL_lose_context extension unavailable on this adapter" };
      window.__soakGlLose = () => ext.loseContext();
      window.__soakGlRestore = () => ext.restoreContext();
      return { available: true };
    });
    if (!armed.available) {
      entry.supported = false;
      entry.reason = armed.reason || "no WebGL context on the product canvas";
      entry.result = "NOT EXERCISED (N/A — reported, never a silent pass)";
      return entry;
    }
    entry.supported = true;
    const framesBefore = await page.evaluate(() => window.__wormSoak.frames);
    const errorsBefore = entry.errors.length + entry.consoleErrors.length;
    await page.evaluate(() => window.__soakGlLose());
    const fellBack = await page.waitForFunction(() => {
      const d = window.__voxelDebug();
      return !!(d && d.mode === "2d");
    }, null, { polling: 100, timeout: 10_000 }).then(() => true).catch(() => false);
    if (!fellBack) fail("S10", "renderer did not fall back to 2D within 10 s of context loss");
    const post = await page.evaluate(() => {
      const d = window.__voxelDebug();
      const badge = document.getElementById("renderer-badge");
      const vc = document.getElementById("voxel-canvas");
      const gc = document.getElementById("game-canvas");
      return {
        mode: d ? d.mode : null,
        badge: badge ? badge.textContent : null,
        voxelHidden: vc ? vc.style.display === "none" : null,
        gameVisible: gc ? gc.style.display === "block" : null,
        observeNull: d ? d.observe === null : null,
      };
    });
    entry.postLoss = post;
    if (post.badge == null || !/context lost/i.test(post.badge)) fail("S10", `badge after loss: "${post.badge}" (expected a 'context lost' reason)`);
    if (post.voxelHidden !== true) fail("S10", "voxel canvas not hidden after fallback");
    if (post.gameVisible !== true) fail("S10", "2D game canvas not shown after fallback");
    // The 2D loop must keep running: frames advance, no new errors.
    await sleep(3000);
    const framesAfter = await page.evaluate(() => window.__wormSoak.frames);
    entry.framesAdvancedAfterLoss = framesAfter - framesBefore;
    if (framesAfter <= framesBefore) fail("S10", `frames did not advance after the loss (+${framesAfter - framesBefore})`);
    const newErrors = (entry.errors.length + entry.consoleErrors.length) - errorsBefore;
    entry.errorsAfterLoss = newErrors;
    if (newErrors > 0) fail("S10", `${newErrors} error(s) across the context loss (expected a clean preventDefault'd degradation)`);
    // The 2D scene must not be empty (B1's forced-fallback contract).
    await sleep(1000);
    const buf2d = await page.locator("#game-canvas").screenshot({ type: "png" });
    const img2d = decodePNG(buf2d);
    const stats2d = pngStats(img2d);
    entry.scene2d = stats2d;
    const clipFile = join(runCtx.pixelsDir, "webgl-loss-2d.png");
    writeFileSync(clipFile, buf2d);
    entry.scene2dFile = clipFile;
    if (stats2d.uniqueColors < PIXEL_DEFAULTS.blankMinUniqueColors) {
      fail("S10", `2D canvas after fallback is blank (${stats2d.uniqueColors} unique colors)`);
    }
    // Restore attempt: no webglcontextrestored handler exists on main — the
    // measured behavior (stays 2D, no crash) is the contract, reported as such.
    await page.evaluate(() => window.__soakGlRestore && window.__soakGlRestore());
    await sleep(2000);
    const afterRestore = await page.evaluate(() => {
      const d = window.__voxelDebug();
      return { mode: d ? d.mode : null, frames: window.__wormSoak.frames };
    });
    entry.afterRestore = afterRestore;
    const restoreErrors = (entry.errors.length + entry.consoleErrors.length) - errorsBefore;
    if (restoreErrors > newErrors) fail("S10", `${restoreErrors - newErrors} error(s) across the restore attempt`);
    entry.result = fellBack && entry.failures.length === 0
      ? "clean 2D fallback (badge '2D · context lost', canvas swapped, frames advancing, 2D scene non-blank, no errors; restore attempt leaves the page in 2D — no restored-handler on main, measured)"
      : `degradation violated — see failures (${entry.failures.length})`;
  } catch (e) {
    const f = { at: new Date().toISOString(), seed: WORLD_SEED, theme: "CYBER", mode: "arena", contract: "HARNESS", message: `GL-loss lane error: ${e.message}`, artifacts: [] };
    entry.failures.push(f);
    runCtx.failures.push(f);
  } finally {
    await context.close().catch(() => {});
  }
  return entry;
}

// ---- Drift aggregation -------------------------------------------------------------------

function buildDriftComparison(entries, runCtx) {
  const drift = [];
  const byTheme = {};
  for (const e of entries) {
    if (!byTheme[e.theme]) byTheme[e.theme] = [];
    byTheme[e.theme].push(e);
  }
  for (const [theme, visits] of Object.entries(byTheme)) {
    if (visits.length < 2) {
      runCtx.warnings.push(`drift: ${theme} visited ${visits.length}× — first-vs-last comparison needs ≥2 cycles`);
      continue;
    }
    const first = visits[0], last = visits[visits.length - 1];
    // Drift census = scene-graph census MERGED with the renderer.info
    // structural keys (geometries/textures) — LEAK_BOUNDS spans both
    // families (B2's leak lane bound them together); census alone lacks
    // geometries/textures and would fail closed as "unavailable".
    const windowStats = (e) => ({
      pacingP95: e.pacing ? e.pacing.p95 : null,
      workP95: e.work ? e.work.p95 : null,
      speedP95: e.speed ? e.speed.p95 : null,
      chunksGenerated: e.telemetryChunks ? e.telemetryChunks.generatedDelta : null,
      census: e.censusEnd
        ? {
            ...e.censusEnd,
            geometries: e.infoEnd ? e.infoEnd.geometries : null,
            textures: e.infoEnd ? e.infoEnd.textures : null,
          }
        : null,
    });
    const chk = checkDriftWindows(windowStats(first), windowStats(last), {
      bounds: LEAK_BOUNDS, maxRelGrow: DRIFT_MAX_REL_GROW,
    });
    const row = {
      theme,
      firstSeg: first.name, lastSeg: last.name,
      firstPacingP95: first.pacing ? first.pacing.p95 : null,
      lastPacingP95: last.pacing ? last.pacing.p95 : null,
      firstSpeedP95: first.speed ? first.speed.p95 : null,
      lastSpeedP95: last.speed ? last.speed.p95 : null,
      censusGrowth: chk.growth && chk.growth.objects != null ? `objects ${chk.growth.objects >= 0 ? "+" : ""}${chk.growth.objects}` : "n/a",
      ok: chk.ok,
    };
    drift.push(row);
    for (const w of chk.warnings) runCtx.warnings.push(`drift ${theme}: ${w}`);
    if (!chk.ok) {
      for (const v of chk.violations) {
        runCtx.failures.push({ at: new Date().toISOString(), seed: WORLD_SEED, theme, mode: first.mode, contract: "S6", message: `drift: ${v}`, artifacts: [] });
      }
    }
  }
  // The issue's literal ask: first vs last FIVE MINUTES of the whole soak
  // (segment 0 vs the final segment — different themes, so pacing/speed only;
  // structural comparison stays same-theme above).
  if (entries.length >= 2) {
    const a = entries[0], b = entries[entries.length - 1];
    const rel = (x, y) => (Number.isFinite(x) && Number.isFinite(y) && x > 0 ? (y - x) / x : null);
    runCtx.wholeSoakEnds = {
      first: a.name, last: b.name,
      pacingP95: { first: a.pacing ? a.pacing.p95 : null, last: b.pacing ? b.pacing.p95 : null, relGrow: rel(a.pacing ? a.pacing.p95 : NaN, b.pacing ? b.pacing.p95 : NaN) },
      speedP95: { first: a.speed ? a.speed.p95 : null, last: b.speed ? b.speed.p95 : null, relGrow: rel(a.speed ? a.speed.p95 : NaN, b.speed ? b.speed.p95 : NaN) },
      note: "first vs last segment of the soak (different themes — pacing/speed only; same-theme structural drift above)",
    };
  }
  return drift;
}

// ---- Artifacts ----------------------------------------------------------------------------

function writeTelemetryCsv(runCtx, outDir) {
  const cols = ["wall", "t", "seg", "mode", "ready", "owner", "observeActive", "shotId", "phase", "targetId", "motion",
    "az", "el", "dist", "targetX", "targetY", "targetZ", "score", "headX", "headY",
    "chunksLoaded", "chunksGenerated", "chunksEvicted",
    "censusObjects", "censusMeshes", "perfGeometries", "perfTextures", "perfPrograms",
    "hudState", "hudHideCount", "hudWakeCount", "heapBytes", "visibility", "soakHidden"];
  const lines = [cols.join(",")];
  for (const s of runCtx.telemetryAll) {
    const p = s.pose || {};
    const tg = p.target || {};
    const c = s.census || {};
    const pf = s.perf || {};
    const h = s.hud || {};
    const ch = s.chunks || {};
    lines.push([
      s.wall, s.t != null ? Math.round(s.t) : "", s.seg, s.mode, s.ready, s.owner, s.observeActive,
      s.shotId, s.phase, s.targetId, s.motion,
      num(p.az), num(p.el), num(p.dist), num(tg.x), num(tg.y), num(tg.z),
      s.score, s.head ? s.head.x : "", s.head ? s.head.y : "",
      ch.loaded, ch.generated, ch.evicted,
      c.objects, c.meshes, pf.geometries, pf.textures, pf.programs,
      h.state, h.hideCount, h.wakeCount, s.heap, s.visibility, s.soakHidden,
    ].map(csvCell).join(","));
  }
  writeFileSync(join(outDir, "telemetry.csv"), lines.join("\n") + "\n");
}

function writePixelsCsv(runCtx, outDir) {
  const cols = ["wall", "seg", "theme", "cycle", "w", "h", "uniqueColors", "topColorFraction", "meanLuma",
    "differingPct", "phase", "hidden", "black", "uniform", "frozenExact", "stationary", "framesAt", "file"];
  const lines = [cols.join(",")];
  for (const s of runCtx.pixelAll) {
    const st = s.stats || {};
    const cl = s.cls || {};
    lines.push([
      s.wall, s.seg, s.theme, s.cycle, s.w, s.h, st.uniqueColors, st.topColorFraction, st.meanLuma,
      s.differingPct, s.phase, s.hidden, cl.black, cl.uniform, cl.frozenExact, cl.stationary,
      s.framesAt, s.file ? s.file.split("/").pop() : (s.skipped || ""),
    ].map(csvCell).join(","));
  }
  writeFileSync(join(outDir, "pixels.csv"), lines.join("\n") + "\n");
}

function csvCell(v) {
  if (v == null) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function num(v) { return typeof v === "number" && Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : ""; }
function fmtMs(v) { return typeof v === "number" && Number.isFinite(v) ? `${Math.round(v * 10) / 10} ms` : "n/a"; }
function fmtNum(v) { return typeof v === "number" && Number.isFinite(v) ? String(Math.round(v * 100) / 100) : "n/a"; }

// ---- Main ------------------------------------------------------------------------------------

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (e) {
    if (e instanceof UsageError) { console.error(e.message); printUsage(); process.exit(2); }
    throw e;
  }
  const mode = opts.smoke ? "smoke" : "full";
  const lanes = LANE_PARAMS[mode];
  const totalMinutes = opts.smoke ? SMOKE_TOTAL_MINUTES : (opts.minutes || FULL_TOTAL_MINUTES);
  const durationMs = totalMinutes * 60_000;

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outDir = opts.out ? resolve(opts.out) : join(UI_DIR, "soak-out", `run-${stamp}`);
  mkdirSync(join(outDir, "pixels"), { recursive: true });
  mkdirSync(join(outDir, "clips"), { recursive: true });

  console.log(`worm#156 Observe soak — ${mode} lane, ${totalMinutes} min budget, ${DEFAULT_CYCLES} cycles/theme`);
  const browserInfo = resolveBrowser();
  console.log(`browser: ${browserInfo.path} (${browserInfo.source})`);
  const pre = await preflight(opts.baseUrl);
  console.log(`Spin ${opts.baseUrl} healthy; bundle sha256 ${pre.localSha256.slice(0, 16)}… (served == built)`);

  // Retained-pool failure proof: harness-served wrapped three.module.js.
  let threeSource = null;
  if (opts.perturbRetainedPool) {
    let body = null;
    for (const url of [THREE_URL, THREE_URL_ALT]) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
        if (res.ok) { body = await res.text(); break; }
      } catch { /* next CDN */ }
    }
    if (!body) throw new SetupError(`--perturb-retained-pool needs the three@0.169.0 module source; both CDNs failed`);
    threeSource = body + `

// worm#156 test-only soak adapter (harness-served copy, NOT product code).
// --perturb-retained-pool proof: __wormSoakRetainDecor on → Object3D.clear()
// becomes a no-op for groups, so theme switches RETAIN the decor pool.
window.__wormPerfRetainDecor = false;
const wormSoakOrigClear = Object3D.prototype.clear;
Object3D.prototype.clear = function wormSoakClearWrapper() {
  if (window.__wormPerfRetainDecor && this.isGroup && this.children.length > 0) return this;
  return wormSoakOrigClear.call(this);
};
`;
  }

  let playwright;
  try {
    playwright = await import("playwright-core");
  } catch {
    throw new SetupError("playwright-core is not installed — run: npm --prefix ui ci");
  }
  const browser = await playwright.chromium.launch({
    executablePath: browserInfo.path,
    args: BROWSER_ARGS,
  });

  const runCtx = {
    failures: [], warnings: [], segments: [], telemetryAll: [], pixelAll: [],
    gpu: { value: null }, threeSource, pixelsDir: join(outDir, "pixels"), clipsDir: join(outDir, "clips"),
  };

  const schedule = buildSegmentSchedule({
    durationMs, cycles: opts.cycles, themes: THEMES, modes: THEME_MODES, weathers: THEME_WEATHER,
  });
  console.log(`schedule: ${schedule.segments.length} segments × ${Math.round(schedule.segments[0].durationMs / 1000)} s (cycle-major: ${schedule.segments.map((s) => s.theme).join(" → ")})`);

  const t0 = Date.now();
  for (const seg of schedule.segments) {
    console.log(`segment ${seg.index + 1}/${schedule.segments.length}: ${seg.theme} (${seg.mode}, ${seg.weather}) — ${Math.round(seg.durationMs / 1000)} s`);
    await runSegment(browser, seg, opts, lanes, runCtx);
  }

  let glLoss = null;
  if (opts.skipGlLoss) {
    runCtx.warnings.push("S10: WebGL-loss lane skipped (--skip-gl-loss) — NOT exercised, reported");
  } else {
    console.log("webgl-loss lane: emulated context loss on the product canvas");
    glLoss = await runWebglLoss(browser, opts, runCtx);
    console.log(`  webgl-loss: ${glLoss.supported ? glLoss.result : `N/A (${glLoss.reason})`}`);
  }

  await browser.close();

  // ---- Drift + summary ----
  // chunks.generated delta per segment (drift input) — filled BEFORE the
  // comparison so drift runs exactly once (a second run would duplicate
  // failure records).
  for (const e of runCtx.segments) {
    const samples = runCtx.telemetryAll.filter((s) => s.seg === e.name && s.chunks && Number.isFinite(s.chunks.generated));
    e.telemetryChunks = samples.length >= 2
      ? { generatedDelta: samples[samples.length - 1].chunks.generated - samples[0].chunks.generated }
      : null;
  }
  const drift = buildDriftComparison(runCtx.segments, runCtx);

  const segmentRows = runCtx.segments.map((e) => ({
    name: e.name, theme: e.theme, mode: e.mode, cycle: e.cycle,
    frames: e.frames, pacingP50: e.pacing ? e.pacing.p50 : null, pacingP95: e.pacing ? e.pacing.p95 : null,
    workP95: e.work ? e.work.p95 : null, speedP95: e.speed ? e.speed.p95 : null,
    deaths: e.perturbations.death ? ((e.perturbations.death.deathDetected ? 1 : 0) + (e.naturalDeaths || 0)) : 0,
    black: e.pixelSummary ? e.pixelSummary.blankOrUniform : null,
    stuck: e.pixelSummary ? e.pixelSummary.frozenRuns + e.pixelSummary.motionStuckRuns : null,
    errors: e.errorSummary ? e.errorSummary.pageErrors + e.errorSummary.consoleHard : null,
  }));

  const summary = {
    gitCommit: gitCommit(),
    generatedAt: new Date().toISOString(),
    mode, durationMs, cycles: schedule.cycles, segments: schedule.segments,
    runner: `node ${process.version} on ${process.platform}/${process.arch}; chromium ${browserInfo.source}`,
    gpu: runCtx.gpu.value ? `${runCtx.gpu.value.adapterRenderer || "?"} (${runCtx.gpu.value.note})` : "unknown",
    viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE,
    worldSeed: WORLD_SEED, randomSeed: RANDOM_SEED,
    emulationNote: EMULATION_NOTE,
    segmentRows, drift,
    webglLoss: glLoss
      ? { supported: glLoss.supported, result: glLoss.result || glLoss.reason, method: glLoss.method, reason: glLoss.reason || null }
      : { supported: null, result: "SKIPPED (--skip-gl-loss)", method: "n/a" },
    warnings: runCtx.warnings,
    failures: runCtx.failures.map((f) => `${f.contract} @${f.at} ${f.theme}: ${f.message}`),
    firstFailure: firstFailureRecord(runCtx.failures),
  };

  writeTelemetryCsv(runCtx, outDir);
  writePixelsCsv(runCtx, outDir);
  writeFileSync(join(outDir, "summary.md"), formatSoakSummaryMd(summary) + "\n");

  const manifest = {
    issue: "worm#156", harness: "observe-soak.mjs (A7)",
    generatedAt: summary.generatedAt, gitCommit: summary.gitCommit,
    mode, lanes, totalMinutes, cycles: schedule.cycles,
    schedule: schedule.segments,
    runner: {
      node: process.version, platform: `${process.platform}/${process.arch}`, cpus: navigator_cpus(),
      browser: browserInfo, gpu: runCtx.gpu.value, baseUrl: opts.baseUrl,
      bundleSha256: pre.localSha256, spinHealth: pre.health,
    },
    pinned: { viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE, worldSeed: WORLD_SEED, randomSeed: RANDOM_SEED, themes: THEMES, modes: THEME_MODES, weathers: THEME_WEATHER },
    ceilings: {
      rafWorkP95Ms: RAF_WORK_P95_CEILING_MS, rafPacingP95Ms: RAF_PACING_P95_CEILING_MS,
      stuckPacingMs: STUCK_PACING_CEILING_MS,
      stallMs: STALL_CEILING_MS, speedP95Ups: SPEED_P95_CEILING_UPS, snapbackUps: SNAPBACK_CEILING_UPS,
      runawayUps: RUNAWAY_CEILING_UPS, runawayRunLength: RUNAWAY_RUN_LENGTH,
      resumeMs: RESUME_CEILING_MS, reacquireMs: lanes.reacquireMs,
      handlerRatio: HANDLER_RAF_RATIO_MAX, timerNet: TIMER_NET_MAX,
      leakBounds: LEAK_BOUNDS, driftMaxRelGrow: DRIFT_MAX_REL_GROW,
    },
    emulationNote: EMULATION_NOTE,
    perturbations: { delayMs: opts.perturbDelayMs, retainedPool: opts.perturbRetainedPool },
    segments: runCtx.segments.map((e) => ({
      name: e.name, theme: e.theme, mode: e.mode, weather: e.weather, cycle: e.cycle,
      exitMethod: e.exitMethod, frames: e.frames,
      pacing: e.pacing, work: e.work, speed: e.speed, stalls: e.stalls,
      handlerRatio: e.handlerRatio, timersDelta: e.timersDelta,
      ownerTrace: e.ownerTrace, hud: e.hud, pixelSummary: e.pixelSummary,
      censusStart: e.censusStart, censusEnd: e.censusEnd, censusGrowth: e.censusGrowth,
      infoStart: e.infoStart, infoEnd: e.infoEnd,
      perturbations: e.perturbations, naturalDeaths: e.naturalDeaths || 0,
      errorSummary: e.errorSummary, warnings: e.warnings, failures: e.failures,
      clips: e.clips,
      laneTimings: e.laneTimings || null, loopIterations: e.loopIterations || null,
      pacingExcludedHarnessGaps: e.pacingExcludedHarnessGaps || 0, exitMs: e.exitMs || null,
    })),
    drift,
    wholeSoakEnds: runCtx.wholeSoakEnds || null,
    webglLoss: glLoss,
    warnings: runCtx.warnings,
    failures: runCtx.failures,
    firstFailure: summary.firstFailure,
    artifacts: {
      summary: join(outDir, "summary.md"), telemetry: join(outDir, "telemetry.csv"),
      pixels: join(outDir, "pixels.csv"), pixelsDir: join(outDir, "pixels"), clipsDir: join(outDir, "clips"),
    },
  };
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  if (runCtx.failures.length) {
    writeFileSync(join(outDir, "console-errors.txt"),
      runCtx.failures.map((f) => `${f.contract} @${f.at} ${f.theme} ${f.mode}: ${f.message}\n`).join(""));
  }

  console.log(`\n${runCtx.failures.length ? "FAILURES" : "clean"} — ${runCtx.failures.length} hard failure(s), ${runCtx.warnings.length} warning(s), ${((Date.now() - t0) / 60000).toFixed(1)} min`);
  console.log(`artifacts: ${outDir}`);
  if (summary.firstFailure) {
    console.log(`first failure: ${summary.firstFailure.at} seed ${summary.firstFailure.seed} ${summary.firstFailure.contract}: ${summary.firstFailure.message}`);
  }
  process.exit(runCtx.failures.length > 0 ? 1 : 0);
}

function navigator_cpus() {
  try { return execFileSync("nproc", [], { encoding: "utf8" }).trim(); } catch { return null; }
}

main().catch((e) => {
  if (e instanceof UsageError || e instanceof SetupError) { console.error(e.message); process.exit(2); }
  console.error(e);
  process.exit(2);
});