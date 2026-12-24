#!/usr/bin/env node
// worm#128 — repeatable Chromium contact sheet against the built Spin client.
//
// Gives reviewers comparable pictures of the product client (`/`, JS/Three.js)
// across themes, modes and weather, with every non-product variable pinned:
// viewport, world seed, camera state (Free Cam off), simulation step count,
// render clock, weather, and the browser's Math.random stream (seeded
// test-only override — see makeInitScript). Captures are written as named
// PNGs plus a contact sheet and a JSON manifest (git SHA, served-vs-built
// bundle hash, browser, seeds, per-case state and errors) into a gitignored
// output directory. Nothing here touches production behavior: the only
// product-side change is the optional pinned render clock argument on the
// existing __voxelStep headless hook (src/main.js).
//
// Reproduction (from a fresh main checkout, repo root):
//   npm --prefix ui ci
//   npm --prefix ui run build                              # ui/dist/bundle.js
//   cargo build --target wasm32-wasip2 --release           # embeds the bundle
//   spin up --listen 127.0.0.1:3000 &                      # loopback Spin
//   npm --prefix ui run smoke:visual                       # one happy-path capture
//   npm --prefix ui run smoke:visual -- --full             # complete matrix + diagnostics
//   npm --prefix ui run smoke:visual -- --out visual-out/run2
//   npm --prefix ui run smoke:visual -- --compare visual-out/run1 visual-out/run2
//
// The browser binary is resolved from (first match wins):
//   1. $WORM_UI_BROWSER
//   2. newest ~/.cache/ms-playwright/chromium_headless_shell-* (installed by
//      playwright-core), then any other cached chromium build
//   3. system chromium / chromium-browser
// Install one with:  npx playwright-core install chromium-headless-shell
// (or `chromium`). WebGL runs through SwiftShader (--use-angle=swiftshader),
// so captures are software-rasterized but deterministic per machine.
//
// Capture contracts (all must hold or the run exits 1):
//   C1 renderer   real WebGL (mode "3d", ready true) — never the 2D fallback
//   C2 draw       drawCalls/triangles > 0 after the pinned pump
//   C3 world      pinned theme/weather/mode/seed took effect; no game-over
//   C4 blank      captured canvas PNG has >= BLANK_MAX_UNIQUE_COLORS colors
//   C5 errors     zero page errors and zero unwhitelisted console errors
// The default run captures only arena-cyber. The optional --full matrix also
// includes the theme round trip (A→B→A): terrain parity + state restoration are
// HARD contracts; its A-vs-A2 pixel diff is reported as evidence against the
// in-session noise floor (the live scene keeps spawning ambient particles, so
// byte-identity within one session is not a valid contract — see the
// ROUNDTRIP_MAX_* bounds and the noise-floor case).
//
// Failure-proof knobs (each MUST make the run exit non-zero — the harness
// asserts the contract, these knobs violate it on purpose):
//   --force-fallback  load /?renderer=2d → the WebGL contract must fail
//   --blank           skip the render pump → blank-canvas + drawCalls must fail
//   --inject-error    emit a console error at page init → error contract fails
// Env equivalents: WORM_SMOKE_FORCE_FALLBACK / WORM_SMOKE_BLANK /
// WORM_SMOKE_INJECT_ERROR (=1). There is deliberately no baseline-update
// mode: generated screenshots are never committed, and --compare is read-only.
//
// Exit codes: 0 = all contracts held, 1 = contract failure(s), 2 = setup error
// (Spin unreachable, stale bundle, missing browser, bad args).

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { cpus, homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodePNG, pngStats, pngDiff } from "./visual-png.mjs";
import { selectCapturePlan } from "./visual-smoke-plan.mjs";
import {
  BROWSER_ARGS,
  CONSOLE_ALLOWLIST,
  SetupError,
  UsageError,
  gitCommit,
  preflightSpin as preflight,
  resolveBrowser,
} from "../e2e/lib/spin-harness.mjs";

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));
const UI_DIR = resolve(SCRIPT_DIR, "..");

// ---- Pinned capture parameters (the whole point of the harness) ----------
const VIEWPORT = { width: 1280, height: 800 };
const DEVICE_SCALE = 1;
const WORLD_SEED = 1337;        // pinned world seed (the UI default)
const SIM_STEPS = 24;           // deterministic __stepWorm ticks per case
// 60 render frames: the follow-camera damping converges by ~60 frames
// (measured: 30-frame captures still carry a camera transient worth ~40%
// pixel delta vs a converged frame; 60+ frames plateau). Dust/particle
// counts also plateau near 60-120 frames.
const RENDER_FRAMES = 60;
const RENDER_CLOCK_T0 = 1000;   // pinned render-clock base (ms) for __voxelStep
const RENDER_DT = 1 / 60;
const RANDOM_SEED = 0x5eed128;  // seeded Math.random override (test-only)
const BLANK_MAX_UNIQUE_COLORS = 8; // canvas PNGs below this are "blank"
const TRANSITION_SETTLE_MS = 4000; // ceiling for the CSS-transition wait
const PAGE_TIMEOUT_MS = 60_000;
// Screenshots of a heavy scene right after a long synchronous pump can stall
// the SwiftShader compositor for minutes (the capture waits out a raster
// backlog); goto keeps the tight budget, captures get room to drain it.
const SCREENSHOT_TIMEOUT_MS = 300_000;
const BOOT_TIMEOUT_MS = 90_000; // CDN-loaded Three.js gets a generous budget
// Round-trip pixel guard: NOT a precision contract — the streamed scene stays
// alive in-session (ambient dust/particles keep spawning; measured in-session
// drift is ~35-38% pixels / mean Δ~10-11 even with NO theme excursion), so
// byte-identity across a theme round trip is unattainable without freezing
// the product. These loose bounds catch catastrophic breakage (wrong theme
// rendered ≈ 90%+ delta) while the exact numbers are reported as evidence.
const ROUNDTRIP_MAX_DIFFERING_PCT = 55;
const ROUNDTRIP_MAX_MEAN_DELTA = 20;

// Shared CONSOLE_ALLOWLIST imported from ../e2e/lib/spin-harness.mjs.

// ---- Case table: CYBER/GARDEN/VOLCANO × Arena/Sandbox ---------------------
// Weather is pinned per theme to that theme's signature weather (all are in
// the theme's supported roster: CYBER accepts every weather, GARDEN supports
// RAIN, VOLCANO supports EMBERFALL).
const CASES = [
  { name: "arena-cyber", theme: "CYBER", mode: "arena", weather: "CLEAR", steps: SIM_STEPS },
  { name: "arena-garden", theme: "GARDEN", mode: "arena", weather: "RAIN", steps: SIM_STEPS },
  { name: "arena-volcano", theme: "VOLCANO", mode: "arena", weather: "EMBERFALL", steps: SIM_STEPS },
  { name: "sandbox-cyber", theme: "CYBER", mode: "sandbox", weather: "CLEAR", steps: SIM_STEPS },
  { name: "sandbox-garden", theme: "GARDEN", mode: "sandbox", weather: "RAIN", steps: SIM_STEPS },
  { name: "sandbox-volcano", theme: "VOLCANO", mode: "sandbox", weather: "EMBERFALL", steps: SIM_STEPS },
  { name: "arena-arctic", theme: "ARCTIC", mode: "arena", weather: "AURORA", steps: SIM_STEPS },
  { name: "sandbox-arctic", theme: "ARCTIC", mode: "sandbox", weather: "AURORA", steps: SIM_STEPS },
  { name: "sandbox-dusk", theme: "DUSK", mode: "sandbox", weather: "FOG", steps: SIM_STEPS,
    cameraAfterSettle: { az: 0.66, el: 0.72, dist: 46, target: [0, 2, -8] } },
  { name: "sandbox-dusk-landmark", theme: "DUSK", mode: "sandbox", weather: "FOG", steps: 0,
    focusAnchor: { pool: "chapel", kind: "belltower", az: 0.66, el: 0.48, dist: 18 } },
  { name: "sandbox-dusk-negative", theme: "DUSK", mode: "sandbox", weather: "FOG", steps: 0,
    wormCell: [-100, -100],
    camera: { az: 0.66, el: 0.55, dist: 34, target: [-110.5, 2, -110.5] },
    cameraAfterSettle: { az: 0.66, el: 0.55, dist: 34, target: [-110.5, 2, -110.5] } },
  { name: "dusk-wide", theme: "DUSK", mode: "arena", weather: "CLEAR", steps: SIM_STEPS,
    viewport: { width: 1280, height: 800 }, camera: { az: 0.66, el: 0.72, dist: 46, target: [0, 2, -8] } },
  { name: "dusk-default", theme: "DUSK", mode: "arena", weather: "CLEAR", steps: SIM_STEPS },
  { name: "dusk-free-cam-follow", theme: "DUSK", mode: "arena", weather: "CLEAR", steps: SIM_STEPS, freeCam: false },
  { name: "dusk-close", theme: "DUSK", mode: "arena", weather: "CLEAR", steps: SIM_STEPS,
    camera: { az: 0.66, el: 0.55, dist: 22, target: [6, 4, -20] } },
  { name: "dusk-low", theme: "DUSK", mode: "arena", weather: "CLEAR", steps: SIM_STEPS,
    camera: { az: 0.66, el: 0.32, dist: 32, target: [0, 3, -10] } },
  { name: "dusk-portrait", theme: "DUSK", mode: "arena", weather: "CLEAR", steps: SIM_STEPS,
    viewport: { width: 720, height: 1280 }, camera: { az: 0.66, el: 0.62, dist: 42, target: [0, 2, -8] } },
  { name: "dusk-fog", theme: "DUSK", mode: "arena", weather: "FOG", steps: SIM_STEPS,
    camera: { az: 0.66, el: 0.72, dist: 46, target: [0, 2, -8] } },
  { name: "dusk-petals", theme: "DUSK", mode: "arena", weather: "PETALS", steps: SIM_STEPS,
    camera: { az: 0.66, el: 0.72, dist: 46, target: [0, 2, -8] } },
  // issue #251: the Christmas market — wide, close (station + train berth),
  // portrait, and the settled-SNOWSTORM key state.
  { name: "arena-christmas", theme: "CHRISTMAS", mode: "arena", weather: "CLEAR", steps: SIM_STEPS },
  { name: "arena-christmas-close", theme: "CHRISTMAS", mode: "arena", weather: "CLEAR", steps: SIM_STEPS,
    camera: { az: 0.9, el: 0.42, dist: 20, target: [13, 2, 11] } },
  { name: "arena-christmas-portrait", theme: "CHRISTMAS", mode: "arena", weather: "CLEAR", steps: SIM_STEPS,
    viewport: { width: 720, height: 1280 } },
  { name: "arena-christmas-snowstorm", theme: "CHRISTMAS", mode: "arena", weather: "SNOWSTORM", steps: SIM_STEPS,
    frames: 900 },
  { name: "sandbox-christmas", theme: "CHRISTMAS", mode: "sandbox", weather: "SNOWSTORM", steps: SIM_STEPS,
    frames: 900 },
];
// Theme round trip: CYBER → GARDEN → CYBER inside one context, zero sim steps.
// No stepping means no milestone events, so the ledger/chronicle stay empty and
// the return to CYBER must restore the exact world (terrain parity is probed
// via __chronicleWorld base cells; food is NOT re-rolled because syncFoodCount
// only tops up/trims to the target count).
//
// Arena, not sandbox: the streamed sandbox world evolves in-session on its own
// (chunk origin re-centering, LRU eviction, city-life agent generations —
// measured at ~72% pixel drift / meanΔ~31 across the excursion), which would
// conflate streaming evolution with theme-switch restoration. Arena isolates
// the theme-switch effect; the per-case captures cover the streamed sandbox lane.
const DEFAULT_ROUNDTRIP = {
  name: "roundtrip",
  mode: "arena",
  phases: [
    { theme: "CYBER", weather: "CLEAR" },
    { theme: "GARDEN", weather: "RAIN" },
    { theme: "CYBER", weather: "CLEAR" },
  ],
  // Fixed cells probed before/after the round trip for terrain parity.
  probeCells: [
    [0, 0], [12, -7], [-20, 33], [40, 40], [7, 7],
  ],
};

const ROUNDTRIP = DEFAULT_ROUNDTRIP;
const DUSK_ROUNDTRIP = {
  name: "dusk-roundtrip",
  mode: "arena",
  phases: [
    { theme: "DUSK", weather: "CLEAR" },
    { theme: "CYBER", weather: "CLEAR" },
    { theme: "DUSK", weather: "CLEAR" },
  ],
  probeCells: [[0, 0], [12, -7], [-20, 33], [40, 40], [7, 7]],
};

// issue #251 acceptance strips. Every phase pumps the SAME frame count so the
// render clock ends identically in a1 and a2 — train phase, fairy/warm-glow
// breathing and particle systems all land on the same state, and the residual
// isolates the theme/weather excursion (exactly what the noise floor meters).
// The weather strip's a2 phase is 3300 frames (55 s): the SNOWSTORM ground
// residue (weatherfx, 52 s decay life) must fully fade before the closing
// capture, or the a1/a2 residual measures the residue system, not the theme.
// 900 frames (15 s) of SNOWSTORM settles the roof/awning/crown blanket to
// ~2/3 coverage — clearly visible, mid-stagger.
const CHRISTMAS_WEATHER_ROUNDTRIP = {
  name: "christmas-weather-roundtrip",
  mode: "arena",
  phases: [
    { theme: "CHRISTMAS", weather: "CLEAR", frames: 3300 },
    { theme: "CHRISTMAS", weather: "SNOWSTORM", frames: 900 },
    { theme: "CHRISTMAS", weather: "CLEAR", frames: 3300 },
  ],
  probeCells: [[0, 0], [12, -7], [-20, 33], [40, 40], [7, 7]],
};

const CHRISTMAS_THEME_ROUNDTRIP = {
  name: "christmas-theme-roundtrip",
  mode: "arena",
  phases: [
    { theme: "CHRISTMAS", weather: "SNOW", frames: 900 },
    { theme: "CYBER", weather: "CLEAR", frames: 900 },
    { theme: "CHRISTMAS", weather: "SNOW", frames: 900 },
  ],
  probeCells: [[0, 0], [12, -7], [-20, 33], [40, 40], [7, 7]],
};

// In-session noise floor (the meter, not a contract): two captures 60 render
// frames apart in ONE context, no theme excursion, no stream reset between.
// Measures how much the live scene drifts by itself (ambient dust/particles
// keep spawning). The round-trip residual is only meaningful against this
// floor: excursion residual ≈ floor ⇒ theme switching leaks no pixel state.
const NOISE_FLOOR = {
  name: "noise-floor",
  theme: "CYBER",
  mode: "arena",
  weather: "CLEAR",
};

// Shared BROWSER_ARGS imported from ../e2e/lib/spin-harness.mjs.

// ---- CLI -------------------------------------------------------------------
function parseArgs(argv) {
  const defaultConc = Math.min(4, Math.max(2, cpus().length));
  const opts = {
    baseUrl: process.env.WORM_SMOKE_BASE_URL || "http://127.0.0.1:3000",
    out: null,
    cases: null,
    full: false,
    compare: null,
    concurrency: Number(process.env.WORM_SMOKE_CONCURRENCY || defaultConc),
    forceFallback: process.env.WORM_SMOKE_FORCE_FALLBACK === "1",
    blank: process.env.WORM_SMOKE_BLANK === "1",
    injectError: process.env.WORM_SMOKE_INJECT_ERROR === "1",
    duskRoundTrip: false,
    christmasRoundTrip: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base-url") opts.baseUrl = argv[++i];
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--cases") opts.cases = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--full") opts.full = true;
    else if (a === "--compare") { opts.compare = [argv[++i], argv[++i]]; }
    else if (a === "--concurrency") opts.concurrency = Number(argv[++i]);
    else if (a === "--force-fallback") opts.forceFallback = true;
    else if (a === "--blank") opts.blank = true;
    else if (a === "--inject-error") opts.injectError = true;
    else if (a === "--dusk-roundtrip") opts.duskRoundTrip = true;
    else if (a === "--christmas-roundtrip") opts.christmasRoundTrip = true;
    else if (a === "--help" || a === "-h") { printUsage(); process.exit(0); }
    else throw new UsageError(`unknown argument: ${a}`);
  }
  if (!Number.isInteger(opts.concurrency) || opts.concurrency < 1) {
    throw new UsageError("--concurrency must be a positive integer");
  }
  if (opts.compare && (opts.compare.length !== 2 || !opts.compare[0] || !opts.compare[1])) {
    throw new UsageError("--compare needs two directories");
  }
  return opts;
}

function printUsage() {
  console.log(`usage: node scripts/visual-smoke.mjs [options]
  --base-url <url>    loopback Spin base URL (default http://127.0.0.1:3000)
  --out <dir>         output directory (default visual-out/run-<UTC stamp>)
  --cases <csv>       comma-separated subset of case names (default: arena-cyber)
  --full              run every case plus round-trip and noise-floor diagnostics
  --compare <a> <b>   read-only per-case pixel-noise diff of two output dirs
  --force-fallback    FAILURE PROOF: load /?renderer=2d (must fail loudly)
  --blank             FAILURE PROOF: skip the render pump (must fail loudly)
  --inject-error      FAILURE PROOF: inject a console error (must fail loudly)
  --dusk-roundtrip    run DUSK → CYBER → DUSK cleanup and restoration checks
  --christmas-roundtrip  run the issue #251 acceptance strips (CLEAR →
                         SNOWSTORM → CLEAR weather strip + CHRISTMAS → CYBER →
                         CHRISTMAS residue return)`);
}

// Browser resolution, Spin preflight, and gitCommit live in ../e2e/lib/spin-harness.mjs.

// ---- In-page test-only adapters --------------------------------------------
function makeInitScript({ injectError }) {
  return `(() => {
  // worm#128 test-only: seeded Math.random. Food spots/shapes/phases draw from
  // it (see sandboxFoodSpot/syncFoodCount in src/game.js); a fixed stream makes
  // captures a pure function of (seed, theme, mode, weather, steps). Production
  // code is untouched — the override lives only in this browser context.
  // __wormSmokeResetRandom rewinds the stream so multi-phase sessions (theme
  // round trip, noise floor) start each phase from the same position.
  {
    const SEED = ${RANDOM_SEED} >>> 0;
    let a = SEED;
    Math.random = function wormSmokeSeededRandom() {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    window.__wormSmokeResetRandom = () => { a = SEED; };
  }
  // worm#128: freeze the wall-clock frame loop. The harness pumps simulation
  // (__stepWorm) and rendering (__voxelStep with a pinned clock) deterministically
  // instead — the repo's established headless pattern (see src/main.js hook docs).
  window.requestAnimationFrame = function wormSmokeRafStub() { return 0; };
  window.cancelAnimationFrame = function wormSmokeCafStub() {};
  ${injectError ? `console.error("WORM_SMOKE_INJECTED_ERROR: this run is expected to fail the error contract");
  // Deferred uncaught exception — proves the pageerror channel as well. The
  // setTimeout keeps it off the boot path: the init script itself must not
  // break loading; the error contract is what has to catch it.
  setTimeout(() => { throw new Error("WORM_SMOKE_INJECTED_UNCAUGHT: this run is expected to fail the error contract"); }, 0);` : ""}
})();`;
}

// Wait for deterministic end states — resources and transitions, not sleeps.
async function settleUi(page) {
  // Toasts auto-hide on a timer; wait for the hidden class rather than guessing.
  await page.waitForFunction(() => {
    const t = document.getElementById("toast");
    return !t || t.classList.contains("hidden");
  }, null, { polling: 100, timeout: 10_000 }).catch(() => {
    // A stuck toast is not a capture blocker by itself; the error contract and
    // transition wait below still apply. Record nothing — screenshots show it.
  });
  // All finite CSS transitions (chrome recolor, vignette fades) must finish;
  // infinite CSS animations (pulse dots) are excluded — they never finish.
  await page.evaluate((timeoutMs) => Promise.race([
    Promise.all(
      document.getAnimations()
        .filter((a) => a instanceof CSSTransition)
        .map((a) => a.finished.catch(() => {}))
    ),
    new Promise((res) => setTimeout(res, timeoutMs)),
  ]), TRANSITION_SETTLE_MS);
  // Web fonts: capture only after font loading settles.
  await page.evaluate(() => document.fonts.ready);
}

// ---- Per-case execution ----------------------------------------------------
async function bootCase(page, opts) {
  const url = opts.forceFallback ? opts.baseUrl + "/?renderer=2d" : opts.baseUrl + "/";
  await page.goto(url, { waitUntil: "load", timeout: PAGE_TIMEOUT_MS });
  // onload installs every debug hook last (__serverWorld is the final statement
  // of window.onload), so its presence means boot completed. polling: a number
  // because requestAnimationFrame is stubbed in this context.
  await page.waitForFunction(() => typeof window.__serverWorld === "function", null, {
    polling: 250, timeout: BOOT_TIMEOUT_MS,
  });
}

function whitelistedConsoleError(text) {
  return CONSOLE_ALLOWLIST.some((re) => re.test(text));
}

async function capturePngs(page, outDir, stem) {
  const pagePath = join(outDir, `${stem}.page.png`);
  const canvasPath = join(outDir, `${stem}.canvas.png`);
  await page.screenshot({ path: pagePath, timeout: SCREENSHOT_TIMEOUT_MS });
  // In the 2D fallback the voxel canvas is display:none — there is no 3D
  // artifact to capture. The renderer contract (C1) already fails those runs;
  // record canvasScreenshot: null instead of a confusing element error.
  const canvasLoc = page.locator("#voxel-canvas");
  if (!(await canvasLoc.isVisible())) {
    return { pagePath, canvasPath: null, canvasImg: null, pageSha256: sha256File(pagePath), canvasSha256: null, stats: null };
  }
  await canvasLoc.screenshot({ path: canvasPath, timeout: SCREENSHOT_TIMEOUT_MS });
  const canvasImg = decodePNG(readFileSync(canvasPath));
  return {
    pagePath, canvasPath, canvasImg,
    pageSha256: sha256File(pagePath),
    canvasSha256: sha256File(canvasPath),
    stats: pngStats(canvasImg),
  };
}

function sha256File(p) {
  return createHash("sha256").update(readFileSync(p)).digest("hex");
}

async function domClick(page, selector) {
  await page.evaluate((selector) => {
    const element = document.querySelector(selector);
    if (!element) throw new Error(`missing control: ${selector}`);
    element.click();
  }, selector);
}

async function applyCaseSetup(page, spec) {
  // Rewind the seeded-random stream so setup + pump consume from a fixed
  // position (no-op drift protection for multi-phase sessions).
  await page.evaluate(() => window.__wormSmokeResetRandom && window.__wormSmokeResetRandom());
  // 1. Mode through the real buttons (clicks count as user gestures for audio;
  //    __sandboxToggle is the same applySandbox path but hook-only).
  const st = await page.evaluate(() => window.__sandboxState());
  const wantSandbox = spec.mode === "sandbox";
  if (wantSandbox !== st.on) {
    await domClick(page, "#btn-sandbox");
  }
  // 2. Theme + weather through the real registry buttons (delegated applyWorld).
  await domClick(page, `[data-attr="theme"] [data-val="${spec.theme}"]`);
  await domClick(page, `[data-attr="weather"] [data-val="${spec.weather}"]`);
  await settleUi(page);
  // 3. Pin the seed through the production control LAST (worm#365): boot,
  //    theme hops and mode flips all re-roll the world seed, so the explicit
  //    Rebuild click is the only deterministic pin — it also covers the
  //    no-op case (arena at boot, same theme) via resetGame.
  await page.evaluate((seed) => {
    document.getElementById("sandbox-seed").value = seed;
  }, String(spec.seed ?? WORLD_SEED));
  await domClick(page, "#btn-sandbox-seed");
  if (spec.freeCam === false && await page.evaluate(() => !!window.__voxelDebug().freeCam)) {
    await domClick(page, "#btn-freecam");
  }
  if (spec.wormCell) {
    const moved = await page.evaluate(([x, y]) => window.__setWormCell(x, y), spec.wormCell);
    if (!moved) throw new Error(`could not reposition worm to ${spec.wormCell.join(",")}`);
  }
  if (spec.camera) {
    await page.evaluate((pose) => window.__setCamPose(pose), spec.camera);
  }
}

async function pumpAndProbe(page, spec) {
  // Deterministic pumps: fixed sim ticks, then fixed render frames on a pinned
  // clock. --blank skips the render pump on purpose (failure proof).
  const renderFrames = spec.frames ?? (spec.freeCam === false ? RENDER_FRAMES + 60 : RENDER_FRAMES);
  if (spec.steps > 0) {
    await page.evaluate((n) => window.__stepWorm(n), spec.steps);
  }
  if (!spec.skipRenderPump) {
    await page.evaluate(
      ([n, dt, t0]) => window.__voxelStep(n, dt, t0),
      [renderFrames, RENDER_DT, RENDER_CLOCK_T0]
    );
    if (spec.cameraAfterSettle) {
      await page.evaluate((pose) => window.__setCamPose(pose), spec.cameraAfterSettle);
      await page.evaluate(
        ([n, dt, t0]) => window.__voxelStep(n, dt, t0),
        [2, RENDER_DT, RENDER_CLOCK_T0 + renderFrames * RENDER_DT]
      );
    }
    if (spec.focusAnchor) {
      const pose = await page.evaluate((focus) => {
        const pool = window.__voxelDebug()?.dusk?.sandboxAnchors?.[focus.pool];
        const anchor = pool?.records.find((r) => r.kind === focus.kind) || pool?.records[0];
        if (!anchor) return null;
        return { az: focus.az, el: focus.el, dist: focus.dist, target: [anchor.x, 2, anchor.z] };
      }, spec.focusAnchor);
      if (!pose) throw new Error(`missing ${spec.focusAnchor.pool}/${spec.focusAnchor.kind} anchor`);
      await page.evaluate((p) => window.__setCamPose(p), pose);
      await page.evaluate(
        ([n, dt, t0]) => window.__voxelStep(n, dt, t0),
        [2, RENDER_DT, RENDER_CLOCK_T0 + (renderFrames + 2) * RENDER_DT]
      );
    }
  }
  return page.evaluate(() => {
    const dbg = window.__voxelDebug();
    return {
      dbg,
      cameraPose: dbg.cameraPose,
      scene: window.__sceneCensus(),
      decorBatches: window.__decorBatches(),
      weatherFx: dbg.weatherFx,
      dusk: dbg.dusk,
      sandbox: window.__sandboxState(),
      badge: (document.getElementById("renderer-badge") || {}).textContent || "",
      gameoverVisible: !document.getElementById("gameover-overlay").classList.contains("hidden"),
    };
  });
}

/**
 * Run one theme×mode×weather case in a fresh isolated context.
 * Returns a manifest entry; contract violations are recorded in `failures`
 * (the run continues so every case reports, then the process exits 1).
 */
async function runCase(browser, spec, opts, outDir) {
  const entry = {
    name: spec.name,
    theme: spec.theme,
    mode: spec.mode,
    weather: spec.weather,
    viewport: spec.viewport || VIEWPORT,
    camera: spec.camera || spec.cameraAfterSettle || spec.focusAnchor || null,
    wormCell: spec.wormCell || null,
    focusAnchor: spec.focusAnchor || null,
    seed: spec.seed ?? WORLD_SEED,
    simSteps: spec.steps,
    renderFrames: spec.skipRenderPump ? 0 : (spec.frames ?? (spec.freeCam === false ? RENDER_FRAMES + 60 : RENDER_FRAMES)),
    renderClockT0: RENDER_CLOCK_T0,
    failures: [],
    errors: [],
    consoleErrors: [],
  };
  const context = await browser.newContext({ viewport: spec.viewport || VIEWPORT, deviceScaleFactor: DEVICE_SCALE });
  // Test-only isolation: block the server-world bridge so a capture is a pure
  // function of the pinned case parameters — no server checkpoint state.
  await context.route("**/api/world/**", (route) => route.abort());
  await context.addInitScript(makeInitScript({ injectError: opts.injectError }));
  const page = await context.newPage();
  page.on("pageerror", (e) => entry.errors.push(String((e && e.stack) || e)));
  page.on("console", (m) => {
    if (m.type() === "error") entry.consoleErrors.push(m.text());
  });
  try {
    await bootCase(page, opts);
    await applyCaseSetup(page, spec);
    const probe = await pumpAndProbe(page, spec);
    entry.state = {
      rendererMode: probe.dbg.mode,
      ready: probe.dbg.ready,
      drawCalls: probe.dbg.drawCalls,
      triangles: probe.dbg.triangles,
      theme: probe.dbg.theme,
      weather: probe.dbg.weather,
      headPos: probe.dbg.headPos,
      score: probe.dbg.score,
      wormLen: probe.dbg.wormLen,
      foods: probe.dbg.foods,
      sandboxOn: probe.sandbox.on,
      sandboxSeed: probe.sandbox.seed,
      renderArch: probe.dbg.sandbox?.renderArch || null,
      duskSandbox: probe.dbg.sandbox?.duskSandbox || null,
      cyberTraffic: {
        cars: probe.dbg.sandbox?.cars || 0,
        trains: probe.dbg.sandbox?.trains || 0,
        districts: probe.dbg.sandbox?.districts || false,
      },
      sandboxChunks: probe.sandbox.sandbox && probe.sandbox.sandbox.chunks
        ? { loaded: probe.sandbox.sandbox.chunks.loaded, generated: probe.sandbox.sandbox.chunks.generated }
        : null,
      gameoverVisible: probe.gameoverVisible,
      badge: probe.badge,
      cameraPose: probe.cameraPose,
      scene: probe.scene,
      decorBatches: probe.decorBatches,
      weatherFx: probe.weatherFx,
      dusk: probe.dusk,
    };
    // C1 — real WebGL, not the 2D fallback.
    if (probe.dbg.mode !== "3d" || probe.dbg.ready !== true) {
      entry.failures.push(`renderer contract: mode=${probe.dbg.mode} ready=${probe.dbg.ready} badge="${probe.badge}" (expected 3D WebGL)`);
    }
    // C2 — the renderer actually drew (blank-canvas guard, renderer side).
    // NOTE: no skipRenderPump exemption — in --blank proof mode the missing
    // pump MUST trip this contract (that is the proof).
    if (probe.dbg.drawCalls <= 0 || probe.dbg.triangles <= 0) {
      entry.failures.push(`draw contract: drawCalls=${probe.dbg.drawCalls} triangles=${probe.dbg.triangles} (expected > 0 after pump)`);
    }
    // C3 — the pinned world parameters took effect.
    if (probe.dbg.theme !== spec.theme || probe.dbg.weather !== spec.weather) {
      entry.failures.push(`world contract: theme=${probe.dbg.theme} weather=${probe.dbg.weather} (expected ${spec.theme}/${spec.weather})`);
    }
    if (probe.sandbox.on !== (spec.mode === "sandbox") || probe.sandbox.seed !== (spec.seed ?? WORLD_SEED)) {
      entry.failures.push(`mode contract: sandbox=${probe.sandbox.on} seed=${probe.sandbox.seed} (expected ${spec.mode}/${spec.seed ?? WORLD_SEED})`);
    }
    if (spec.freeCam === false) {
      const pose = probe.cameraPose;
      const head = probe.dbg.headPos;
      if (pose.owner !== "follow" || pose.free) {
        entry.failures.push(`Free Cam Off contract: owner=${pose.owner} free=${pose.free} (expected follow)`);
      }
      if (pose.dist > 30) {
        entry.failures.push(`Free Cam Off framing contract: dist=${pose.dist} (expected standard follow distance)`);
      }
      if (head && Math.hypot(pose.target.x - head[0], pose.target.z - head[1]) > 1.5) {
        entry.failures.push(`Free Cam Off follow contract: target=[${pose.target.x}, ${pose.target.z}] head=[${head}]`);
      }
    }
    if (probe.gameoverVisible) {
      entry.failures.push("game-over overlay visible at capture time — case parameters let the worm die; adjust steps/seed");
    }
    if (spec.mode === "sandbox" && probe.sandbox.sandbox && probe.sandbox.sandbox.chunks
        && probe.sandbox.sandbox.chunks.loaded <= 0) {
      entry.failures.push("sandbox contract: no terrain chunks loaded after pump");
    }
    // Captures (page context + canvas element).
    const caps = await capturePngs(page, outDir, spec.name);
    entry.screenshot = caps.pagePath;
    entry.canvasScreenshot = caps.canvasPath;
    entry.pageSha256 = caps.pageSha256;
    entry.canvasSha256 = caps.canvasSha256;
    if (caps.canvasImg) {
      entry.canvasPixels = { width: caps.canvasImg.width, height: caps.canvasImg.height };
    }
    entry.stats = caps.stats;
    // C4 — blank-canvas contract on the captured artifact itself (no
    // skipRenderPump exemption: --blank proof mode must trip this loudly).
    if (caps.stats && caps.stats.uniqueColors < BLANK_MAX_UNIQUE_COLORS) {
      entry.failures.push(`blank-canvas contract: canvas PNG has ${caps.stats.uniqueColors} unique colors (< ${BLANK_MAX_UNIQUE_COLORS}), topColorFraction=${caps.stats.topColorFraction}`);
    }
    // C5 — error contract: no page errors, no unwhitelisted console errors.
    const badConsole = entry.consoleErrors.filter((t) => !whitelistedConsoleError(t));
    if (entry.errors.length || badConsole.length) {
      entry.failures.push(`error contract: ${entry.errors.length} page error(s), ${badConsole.length} console error(s)`);
      entry.consoleErrorsFiltered = badConsole;
    }
  } catch (e) {
    entry.failures.push(`harness error: ${e.message}`);
    entry.errors.push(String((e && e.stack) || e));
  } finally {
    await context.close().catch(() => {});
  }
  return entry;
}

// ---- Theme round trip (A → B → A) ------------------------------------------
async function runRoundTrip(browser, opts, outDir, ROUNDTRIP = DEFAULT_ROUNDTRIP) {
  const entry = {
    name: ROUNDTRIP.name,
    mode: ROUNDTRIP.mode,
    seed: WORLD_SEED,
    simSteps: 0,
    renderFrames: RENDER_FRAMES,
    renderClockT0: RENDER_CLOCK_T0,
    failures: [],
    errors: [],
    consoleErrors: [],
    captures: [],
  };
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE });
  await context.route("**/api/world/**", (route) => route.abort());
  await context.addInitScript(makeInitScript({ injectError: opts.injectError }));
  const page = await context.newPage();
  page.on("pageerror", (e) => entry.errors.push(String((e && e.stack) || e)));
  page.on("console", (m) => {
    if (m.type() === "error") entry.consoleErrors.push(m.text());
  });
  try {
    await bootCase(page, opts);
    // worm#365: boot re-rolls the world seed; each phase below re-pins
    // WORLD_SEED through the production control after its theme hop.
    const st = await page.evaluate(() => window.__sandboxState());
    if (ROUNDTRIP.mode === "sandbox" && !st.on) await domClick(page, "#btn-sandbox");
    await settleUi(page);
    /** @type {Array<{ theme: string, weather: string, state: any, caps: any, probes: any }>} */
    const phases = [];
    for (let i = 0; i < ROUNDTRIP.phases.length; i++) {
      const ph = ROUNDTRIP.phases[i];
      // Rewind the stream per phase: decor/city rebuilds on theme entry draw
      // from Math.random, so each phase starts from the same stream position.
      await page.evaluate(() => window.__wormSmokeResetRandom && window.__wormSmokeResetRandom());
      await domClick(page, `[data-attr="theme"] [data-val="${ph.theme}"]`);
      await domClick(page, `[data-attr="weather"] [data-val="${ph.weather}"]`);
      await settleUi(page);
      // worm#365: theme hops re-roll the world seed — re-pin through the
      // production control so every phase (and the A→A return) lands on
      // WORLD_SEED and terrain parity stays a pure function of the seed.
      await page.fill("#sandbox-seed", String(WORLD_SEED));
      await domClick(page, "#btn-sandbox-seed");
      await settleUi(page);
      // Zero sim steps: no milestone events, so the ledger stays empty and the
      // world must come back identical. Render pump only.
      const pumpStarted = performance.now();
      await page.evaluate(
        ([n, dt, t0]) => window.__voxelStep(n, dt, t0),
        [ph.frames ?? RENDER_FRAMES, RENDER_DT, RENDER_CLOCK_T0]
      );
      const pumpMs = performance.now() - pumpStarted;
      const state = await page.evaluate(() => {
        const dbg = window.__voxelDebug();
        return {
          dbg,
          sandbox: window.__sandboxState(),
          cameraPose: dbg.cameraPose,
          scene: window.__sceneCensus(),
          decorBatches: window.__decorBatches(),
          weatherFx: dbg.weatherFx,
          dusk: dbg.dusk,
          // issue #251: instance-pool deltas across the strip.
          xmasTrain: window.__xmasTrainDebug ? window.__xmasTrainDebug() : null,
          xmasWeather: window.__xmasWeatherDebug ? window.__xmasWeatherDebug() : null,
        };
      });
      const probes = await page.evaluate(
        (cells) => cells.map(([x, y]) => window.__chronicleWorld(x, y).base),
        ROUNDTRIP.probeCells
      );
      const stem = `${ROUNDTRIP.name}-${["a1", "b", "a2"][i]}`;
      const caps = await capturePngs(page, outDir, stem);
      phases.push({ theme: ph.theme, weather: ph.weather, state, probes, caps, stem });
      entry.captures.push({
        stem, theme: ph.theme, weather: ph.weather,
        pageSha256: caps.pageSha256, canvasSha256: caps.canvasSha256,
        screenshot: caps.pagePath, canvasScreenshot: caps.canvasPath,
        stats: caps.stats,
        headPos: state.dbg.headPos, score: state.dbg.score,
        drawCalls: state.dbg.drawCalls, triangles: state.dbg.triangles,
        scene: state.scene, decorBatches: state.decorBatches,
        cameraPose: state.cameraPose,
        renderFrames: ph.frames ?? RENDER_FRAMES, pumpMs,
        xmasTrain: state.xmasTrain, xmasWeather: state.xmasWeather,
      });
    }
    const [a1, , a2] = phases;
    // worm#365 seed contract: every phase must have landed on WORLD_SEED via
    // the per-phase re-pin above — a drift here means the pin path broke.
    for (const ph of phases) {
      if (ph.state.sandbox.seed !== WORLD_SEED) {
        entry.failures.push(`round trip: phase ${ph.stem} seed drifted to ${ph.state.sandbox.seed} (expected ${WORLD_SEED})`);
      }
    }
    // Terrain parity across the round trip: base cells are pure functions of
    // (seed, chronicle, obstacles, arch) — they must be bit-identical.
    const terrainEqual = JSON.stringify(a1.probes) === JSON.stringify(a2.probes);
    if (!terrainEqual) {
      entry.failures.push(`terrain parity: base cells differ across round trip ${JSON.stringify(a1.probes)} vs ${JSON.stringify(a2.probes)}`);
    }
    if (ROUNDTRIP.name === DUSK_ROUNDTRIP.name) {
      const signature = (phase) => {
        const dusk = phase.state.dusk;
        const anchors = Object.fromEntries(Object.entries(dusk?.anchors || {})
          .filter(([name]) => name !== "gen")
          .map(([name, pool]) => [name, {
            n: pool.n, len: pool.len,
            records: (pool.records || []).map(({ gen, ...record }) => record),
          }]));
        return {
          meshes: dusk?.meshes || null,
          batches: dusk?.batches || null,
          features: dusk?.features || null,
          anchors,
        };
      };
      const before = signature(a1);
      const after = signature(a2);
      const restored = JSON.stringify(before) === JSON.stringify(after);
      const outgoingBatches = (phases[1].state.decorBatches || [])
        .filter((batch) => String(batch.name).startsWith("dusk-"));
      entry.duskCleanup = {
        restored,
        before, after,
        generations: [a1.state.dusk?.anchors?.gen, a2.state.dusk?.anchors?.gen],
        drawCalls: [a1.state.dbg.drawCalls, a2.state.dbg.drawCalls],
        triangles: [a1.state.dbg.triangles, a2.state.dbg.triangles],
        sceneInstances: [a1.state.scene?.instances, a2.state.scene?.instances],
        cyberDuskBatches: outgoingBatches,
      };
      if (!a1.state.dusk || !a2.state.dusk || !restored) {
        entry.failures.push("DUSK cleanup: DUSK → CYBER → DUSK did not restore identical owned diorama content");
      }
      if (phases[1].state.dusk !== null || outgoingBatches.length) {
        entry.failures.push(`DUSK cleanup: outgoing DUSK state remained during CYBER (${outgoingBatches.length} batches)`);
      }
    }
    if (a2.state.dbg.theme !== ROUNDTRIP.phases[0].theme) {
      entry.failures.push(`round trip did not restore theme: ${a2.state.dbg.theme}`);
    }
    if (JSON.stringify(a1.state.dbg.headPos) !== JSON.stringify(a2.state.dbg.headPos)
        || a1.state.dbg.score !== a2.state.dbg.score) {
      entry.failures.push("round trip changed run state (headPos/score) — zero-step captures must not");
    }
    // Pixel fidelity A vs A2 — a loose catastrophic-break guard, NOT a
    // precision contract. Measured in-session drift (ambient dust/particles
    // keep spawning; ~35-38% pixels / mean Δ~10-11 even with no theme
    // excursion) sets the noise floor; the excursion residual sits at that
    // floor, i.e. theme switching leaks no measurable pixel state beyond it.
    // Exact numbers are recorded as evidence (manifest.roundTripPixelNoise).
    entry.roundTripDiff = pngDiff(a1.caps.canvasImg, a2.caps.canvasImg);
    entry.roundTripPixelNoise = {
      ...entry.roundTripDiff,
      note: "in-session aliveness floor ≈35-38% / meanΔ≈10-11 (measured, no-excursion control); byte-identity is not a valid contract for a live scene",
      bounds: { maxDifferingPct: ROUNDTRIP_MAX_DIFFERING_PCT, maxMeanDelta: ROUNDTRIP_MAX_MEAN_DELTA },
    };
    if (entry.roundTripDiff.differingPct > ROUNDTRIP_MAX_DIFFERING_PCT
        || entry.roundTripDiff.meanAbsDelta > ROUNDTRIP_MAX_MEAN_DELTA) {
      entry.failures.push(`round-trip pixel guard: ${entry.roundTripDiff.differingPct}% pixels differ, meanΔ=${entry.roundTripDiff.meanAbsDelta} (bounds ${ROUNDTRIP_MAX_DIFFERING_PCT}% / Δ${ROUNDTRIP_MAX_MEAN_DELTA}) — theme switch leaked state beyond the in-session noise floor`);
    }
    const badConsole = entry.consoleErrors.filter((t) => !whitelistedConsoleError(t));
    if (entry.errors.length || badConsole.length) {
      entry.failures.push(`error contract: ${entry.errors.length} page error(s), ${badConsole.length} console error(s)`);
      entry.consoleErrorsFiltered = badConsole;
    }
  } catch (e) {
    entry.failures.push(`harness error: ${e.message}`);
    entry.errors.push(String((e && e.stack) || e));
  } finally {
    await context.close().catch(() => {});
  }
  return entry;
}

// ---- In-session noise floor (meter) ----------------------------------------
async function runNoiseFloor(browser, opts, outDir) {
  const entry = {
    name: NOISE_FLOOR.name,
    theme: NOISE_FLOOR.theme,
    mode: NOISE_FLOOR.mode,
    weather: NOISE_FLOOR.weather,
    seed: WORLD_SEED,
    simSteps: 0,
    renderFrames: RENDER_FRAMES * 2,
    renderClockT0: RENDER_CLOCK_T0,
    failures: [],
    errors: [],
    consoleErrors: [],
    captures: [],
  };
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE });
  await context.route("**/api/world/**", (route) => route.abort());
  await context.addInitScript(makeInitScript({ injectError: opts.injectError }));
  const page = await context.newPage();
  page.on("pageerror", (e) => entry.errors.push(String((e && e.stack) || e)));
  page.on("console", (m) => {
    if (m.type() === "error") entry.consoleErrors.push(m.text());
  });
  try {
    await bootCase(page, opts);
    await page.evaluate(() => window.__wormSmokeResetRandom && window.__wormSmokeResetRandom());
    await domClick(page, `[data-attr="theme"] [data-val="${NOISE_FLOOR.theme}"]`);
    await domClick(page, `[data-attr="weather"] [data-val="${NOISE_FLOOR.weather}"]`);
    await settleUi(page);
    const shots = [];
    for (const stem of ["noise-floor-a", "noise-floor-b"]) {
      // First stem: capture after setup. Second: 60 frames later — no stream
      // reset, no excursion: pure in-session aliveness drift.
      await page.evaluate(
        ([n, dt, t0]) => window.__voxelStep(n, dt, t0),
        [RENDER_FRAMES, RENDER_DT, RENDER_CLOCK_T0]
      );
      const caps = await capturePngs(page, outDir, stem);
      const dbg = await page.evaluate(() => window.__voxelDebug());
      shots.push(caps);
      entry.captures.push({
        stem, theme: NOISE_FLOOR.theme, weather: NOISE_FLOOR.weather,
        pageSha256: caps.pageSha256, canvasSha256: caps.canvasSha256,
        screenshot: caps.pagePath, canvasScreenshot: caps.canvasPath,
        stats: caps.stats, dustAlive: dbg.dustAlive, triangles: dbg.triangles,
      });
    }
    entry.noiseFloorDiff = pngDiff(shots[0].canvasImg, shots[1].canvasImg);
    entry.noiseFloorNote =
      "in-session aliveness drift over " + RENDER_FRAMES + " render frames, no theme excursion, no stream reset — the floor the round-trip residual is measured against";
  } catch (e) {
    entry.failures.push(`harness error: ${e.message}`);
    entry.errors.push(String((e && e.stack) || e));
  } finally {
    await context.close().catch(() => {});
  }
  return entry;
}

// ---- Contact sheet ----------------------------------------------------------
async function buildContactSheet(browser, entries, outDir) {
  const tiles = [];
  for (const e of entries) {
    if (e.captures) {
      for (const c of e.captures) {
        const theme = c.theme || e.theme;
        const weather = c.weather || e.weather;
        tiles.push({ label: `${c.stem} — ${theme} · ${e.mode} · ${weather} · ${e.simSteps} steps`, file: c.canvasScreenshot });
      }
    } else if (e.canvasScreenshot && existsSync(e.canvasScreenshot)) {
      tiles.push({ label: `${e.name} — ${e.theme} · ${e.mode} · ${e.weather} · ${e.simSteps} steps`, file: e.canvasScreenshot });
    }
  }
  if (!tiles.length) return null;
  const first = decodePNG(readFileSync(tiles[0].file));
  const tileW = 460;
  const tileH = Math.round((tileW * first.height) / first.width);
  const cols = 3;
  const gap = 14;
  const pad = 18;
  const labelH = 34;
  const rows = Math.ceil(tiles.length / cols);
  const width = pad * 2 + cols * tileW + (cols - 1) * gap;
  const height = pad * 2 + rows * (tileH + labelH) + (rows - 1) * gap;
  const imgs = tiles.map((t) => {
    const b64 = readFileSync(t.file).toString("base64");
    return `<div style="background:#11141f;border:1px solid #2a2f3f;border-radius:8px;overflow:hidden">
  <div style="height:${labelH}px;line-height:${labelH}px;padding:0 10px;font-size:12px;color:#dbe4f5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${t.label}</div>
  <img src="data:image/png;base64,${b64}" style="width:${tileW}px;height:${tileH}px;display:block">
</div>`;
  }).join("\n");
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#0b0e17;font-family:'JetBrains Mono',ui-monospace,monospace}
#grid{display:grid;grid-template-columns:repeat(${cols},${tileW}px);gap:${gap}px;padding:${pad}px;width:${width}px}
</style></head><body><div id="grid">${imgs}</div></body></html>`;
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.setContent(html, { waitUntil: "load" });
  await page.evaluate(() => Promise.all(Array.from(document.images).map((img) => img.decode().catch(() => {}))));
  await page.evaluate(() => document.fonts.ready);
  const sheetPath = join(outDir, "contact-sheet.png");
  await page.locator("#grid").screenshot({ path: sheetPath, timeout: SCREENSHOT_TIMEOUT_MS });
  await context.close().catch(() => {});
  return sheetPath;
}

// ---- Compare mode (read-only noise quantification) --------------------------
function runCompare(dirA, dirB) {
  const manA = JSON.parse(readFileSync(join(dirA, "manifest.json"), "utf8"));
  const manB = JSON.parse(readFileSync(join(dirB, "manifest.json"), "utf8"));
  const byNameB = new Map(manB.cases.map((c) => [c.name, c]));
  const rows = [];
  for (const a of manA.cases) {
    if (a.captures && a.captures.length) continue; // handled below
    const b = byNameB.get(a.name);
    if (!b) { rows.push({ name: a.name, status: "missing-in-B" }); continue; }
    if (!a.canvasSha256 || !b.canvasSha256) { rows.push({ name: a.name, status: "no-capture-in-one-run" }); continue; }
    const diff = pngDiff(decodePNG(readFileSync(a.canvasScreenshot)), decodePNG(readFileSync(b.canvasScreenshot)));
    rows.push({ name: a.name, status: "ok", ...diff });
  }
  // Multi-capture entries (round trip, noise floor): diff same-stem captures
  // across the two runs.
  for (const a of manA.cases) {
    if (!a.captures || !a.captures.length) continue;
    const b = byNameB.get(a.name);
    if (!b || !b.captures) { rows.push({ name: a.name, status: "missing-in-B" }); continue; }
    for (let i = 0; i < a.captures.length; i++) {
      const ca = a.captures[i];
      const cb = b.captures[i];
      if (!ca || !cb) continue;
      const diff = pngDiff(decodePNG(readFileSync(ca.canvasScreenshot)), decodePNG(readFileSync(cb.canvasScreenshot)));
      rows.push({ name: `${a.name}/${ca.stem}`, status: "ok", ...diff });
    }
  }
  const ok = rows.filter((r) => r.status === "ok");
  console.log(`compare ${dirA} vs ${dirB}`);
  console.log("case                          identical  differing%  meanAbsDelta  maxDelta");
  for (const r of rows) {
    if (r.status !== "ok") { console.log(`${r.name.padEnd(28)} ${r.status}`); continue; }
    console.log(
      `${r.name.padEnd(28)} ${String(r.identical).padEnd(10)} ${String(r.differingPct).padEnd(11)} ${String(r.meanAbsDelta).padEnd(12)} ${r.maxDelta}`
    );
  }
  const identicalCount = ok.filter((r) => r.identical).length;
  const maxPct = ok.reduce((m, r) => Math.max(m, r.differingPct), 0);
  const maxMean = ok.reduce((m, r) => Math.max(m, r.meanAbsDelta), 0);
  console.log(`\n${identicalCount}/${ok.length} cases pixel-identical; worst differing%%=${maxPct}%, worst meanAbsDelta=${maxMean}`);
  const outPath = join(dirA, `compare-vs-${dirB.split("/").pop()}.json`);
  writeFileSync(outPath, JSON.stringify({ dirA, dirB, rows }, null, 2) + "\n");
  console.log(`wrote ${outPath}`);
  return rows.some((r) => r.status !== "ok") ? 1 : 0;
}

// ---- Main --------------------------------------------------------------------
async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    if (e instanceof UsageError) { console.error(e.message); printUsage(); process.exit(2); }
    throw e;
  }
  if (opts.compare) process.exit(runCompare(opts.compare[0], opts.compare[1]));
  const capturePlan = selectCapturePlan({
    requested: opts.cases,
    full: opts.full,
    caseSpecs: CASES,
    roundTrip: ROUNDTRIP.name,
    noiseFloor: NOISE_FLOOR.name,
  });

  // playwright-core is a pinned devDependency (no browser auto-download — the
  // binary is resolved explicitly below, keeping `npm ci` in CI lightweight).
  let chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    throw new SetupError("playwright-core is not installed — run: npm --prefix ui ci");
  }
  const browserInfo = resolveBrowser();
  const bundle = await preflight(opts.baseUrl);
  const outDir = resolve(process.cwd(), opts.out || join("visual-out", `run-${new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "")}`));
  mkdirSync(outDir, { recursive: true });

  const proofKnobs = [
    opts.forceFallback && "--force-fallback",
    opts.blank && "--blank",
    opts.injectError && "--inject-error",
  ].filter(Boolean);
  if (proofKnobs.length) {
    console.log(`FAILURE-PROOF MODE: ${proofKnobs.join(", ")} — this run is EXPECTED to exit non-zero.`);
  }

  let browser;
  try {
    browser = await chromium.launch({ executablePath: browserInfo.path, args: BROWSER_ARGS, headless: true });
  } catch (e) {
    throw new SetupError(`could not launch ${browserInfo.path}: ${e.message}`);
  }

  const cases = capturePlan.cases;

  console.log(`worm#128 visual smoke — ${opts.baseUrl} → ${outDir}`);
  console.log(`browser: ${browserInfo.path} (${browserInfo.source})`);
  console.log(`bundle sha256: ${bundle.localSha256.slice(0, 16)}… (served == built)`);

  const started = Date.now();
  const wantRoundTrip = !opts.blank && capturePlan.roundTrip;
  const wantDuskRoundTrip = !opts.blank && (opts.duskRoundTrip || opts.full);
  const wantNoiseFloor = !opts.blank && capturePlan.noiseFloor;

  /** @type {{ label: string, run: () => Promise<any> }[]} */
  const tasks = cases.map((spec) => {
    const runSpec = opts.blank ? { ...spec, skipRenderPump: true } : spec;
    return { label: spec.name, run: () => runCase(browser, runSpec, opts, outDir) };
  });
  if (wantRoundTrip) {
    tasks.push({ label: `${ROUNDTRIP.name} (A→B→A)`, run: () => runRoundTrip(browser, opts, outDir) });
  } else if (opts.blank) {
    console.log(`  case ${ROUNDTRIP.name} (A→B→A) … skipped (blank-proof mode)`);
  }
  if (wantDuskRoundTrip) {
    tasks.push({ label: `${DUSK_ROUNDTRIP.name} (A→B→A)`, run: () => runRoundTrip(browser, opts, outDir, DUSK_ROUNDTRIP) });
  }
  if (opts.christmasRoundTrip || opts.full) {
    tasks.push({ label: `${CHRISTMAS_WEATHER_ROUNDTRIP.name} (CLEAR→SNOWSTORM→CLEAR)`, run: () => runRoundTrip(browser, opts, outDir, CHRISTMAS_WEATHER_ROUNDTRIP) });
    tasks.push({ label: `${CHRISTMAS_THEME_ROUNDTRIP.name} (CHRISTMAS→CYBER→CHRISTMAS)`, run: () => runRoundTrip(browser, opts, outDir, CHRISTMAS_THEME_ROUNDTRIP) });
  }
  if (wantNoiseFloor) {
    tasks.push({ label: `${NOISE_FLOOR.name} (in-session drift meter)`, run: () => runNoiseFloor(browser, opts, outDir) });
  } else if (opts.blank) {
    console.log(`  case ${NOISE_FLOOR.name} … skipped (blank-proof mode)`);
  }

  const workers = Math.min(opts.concurrency, Math.max(1, tasks.length));
  console.log(`running ${tasks.length} capture(s) with concurrency=${workers}`);
  /** @type {any[]} */
  const entries = new Array(tasks.length);
  let nextIdx = 0;
  await Promise.all(Array.from({ length: workers }, async () => {
    while (nextIdx < tasks.length) {
      const idx = nextIdx++;
      const task = tasks[idx];
      const entry = await task.run();
      entries[idx] = entry;
      const status = entry.failures.length ? `FAIL (${entry.failures.length})` : "ok";
      console.log(`  case ${task.label} … ${status}`);
      if (entry.roundTripPixelNoise) {
        console.log(`    round-trip pixel noise: ${entry.roundTripPixelNoise.differingPct}% differ, meanΔ=${entry.roundTripPixelNoise.meanAbsDelta}`);
      }
      if (entry.noiseFloorDiff) {
        console.log(`    noise floor: ${entry.noiseFloorDiff.differingPct}% drift over ${RENDER_FRAMES} frames, meanΔ=${entry.noiseFloorDiff.meanAbsDelta}`);
      }
    }
  }));

  const sheetPath = await buildContactSheet(browser, entries, outDir).catch((e) => {
    console.error(`contact sheet failed: ${e.message}`);
    return null;
  });

  const manifest = {
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    baseUrl: opts.baseUrl,
    gitCommit: gitCommit(),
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
      simSteps: SIM_STEPS,
      renderFrames: RENDER_FRAMES,
      renderClockT0: RENDER_CLOCK_T0,
      renderDt: RENDER_DT,
      mathRandomSeed: RANDOM_SEED,
      mathRandomOverridden: true,
      rafStubbed: true,
      serverWorldBlocked: true,
    },
    failureProofKnobs: proofKnobs,
    blankMaxUniqueColors: BLANK_MAX_UNIQUE_COLORS,
    contactSheet: sheetPath,
    cases: entries,
  };
  const manifestPath = join(outDir, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

  await browser.close().catch(() => {});

  const allFailures = entries.flatMap((e) => e.failures.map((f) => `${e.name}: ${f}`));
  console.log(`\nmanifest: ${manifestPath}`);
  if (sheetPath) console.log(`contact sheet: ${sheetPath}`);
  if (allFailures.length) {
    console.error(`\n${allFailures.length} CONTRACT FAILURE(S):`);
    for (const f of allFailures) console.error(`  - ${f}`);
    if (proofKnobs.length) {
      console.error(`\nFailure proof PASSED: the knobs (${proofKnobs.join(", ")}) were violated and the harness failed loudly, exit 1.`);
    }
    process.exit(1);
  }
  console.log(`\nall ${entries.length} cases passed every contract in ${manifest.durationMs} ms.`);
  if (proofKnobs.length) {
    console.error("FAILURE-PROOF MODE was set but no contract failed — the harness is NOT proving the failure path. Investigate.");
    process.exit(1);
  }
}

main().catch((e) => {
  if (e instanceof SetupError || e instanceof UsageError) {
    console.error(`setup error: ${e.message}`);
    process.exit(2);
  }
  console.error(e);
  process.exit(2);
});