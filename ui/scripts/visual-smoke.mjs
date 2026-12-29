#!/usr/bin/env node
// Deterministic headless Chromium visual smoke harness against the built Spin client.
// Exit codes: 0 = pass, 1 = contract failure, 2 = setup/usage error.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { cpus, homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodePNG, pngStats, pngDiff } from "./visual-png.mjs";
import { selectCapturePlan } from "./visual-smoke-plan.mjs";
import { findLeakedDuskBatches } from "./dusk-cleanup-contract.mjs";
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

const VIEWPORT = { width: 1280, height: 800 };
const DEVICE_SCALE = 1;
const WORLD_SEED = 1337;
const SIM_STEPS = 24;
// 60 frames lets follow-camera damping and particle counts plateau.
const RENDER_FRAMES = 60;
const RENDER_CLOCK_T0 = 1000;
const RENDER_DT = 1 / 60;
const RANDOM_SEED = 0x5eed128;
const BLANK_MAX_UNIQUE_COLORS = 8;
const TRANSITION_SETTLE_MS = 4000;
const PAGE_TIMEOUT_MS = 60_000;
// Generous budget so SwiftShader can drain raster backlog after long pumps.
const SCREENSHOT_TIMEOUT_MS = 300_000;
const BOOT_TIMEOUT_MS = 90_000;
// Loose catastrophic-break guard (in-session ambient drift is ~35-38% / mean delta ~10-11).
const ROUNDTRIP_MAX_DIFFERING_PCT = 55;
const ROUNDTRIP_MAX_MEAN_DELTA = 20;

const CASES = [
  { name: "arena-cyber", theme: "CYBER", mode: "arena", weather: "CLEAR", steps: SIM_STEPS },
  { name: "arena-garden", theme: "GARDEN", mode: "arena", weather: "RAIN", steps: SIM_STEPS },
  { name: "arena-volcano", theme: "VOLCANO", mode: "arena", weather: "EMBERFALL", steps: SIM_STEPS },
  { name: "sandbox-cyber", theme: "CYBER", mode: "sandbox", weather: "CLEAR", steps: SIM_STEPS },
  { name: "sandbox-garden", theme: "GARDEN", mode: "sandbox", weather: "RAIN", steps: SIM_STEPS },
  { name: "sandbox-volcano", theme: "VOLCANO", mode: "sandbox", weather: "EMBERFALL", steps: SIM_STEPS },
  { name: "arena-arctic", theme: "ARCTIC", mode: "arena", weather: "AURORA", steps: SIM_STEPS },
  { name: "arena-cube-cyber", theme: "CYBER", mode: "arena", weather: "CLEAR", obstacles: "CUBE3D", steps: 0,
    camera: { az: 0.72, el: 0.68, dist: 46, target: [0, 4, 0] } },
  { name: "arena-cube-garden", theme: "GARDEN", mode: "arena", weather: "RAIN", obstacles: "CUBE3D", steps: 0,
    camera: { az: 0.72, el: 0.68, dist: 46, target: [0, 4, 0] } },
  { name: "arena-cube-volcano", theme: "VOLCANO", mode: "arena", weather: "EMBERFALL", obstacles: "CUBE3D", steps: 0,
    camera: { az: 0.72, el: 0.68, dist: 46, target: [0, 4, 0] } },
  { name: "arena-cube-arctic", theme: "ARCTIC", mode: "arena", weather: "SNOW", obstacles: "CUBE3D", steps: 0,
    camera: { az: 0.72, el: 0.68, dist: 46, target: [0, 4, 0] } },
  { name: "arena-cube-desert", theme: "DESERT", mode: "arena", weather: "CLEAR", obstacles: "CUBE3D", steps: 0,
    camera: { az: 0.72, el: 0.68, dist: 48, target: [0, 4, 0] } },
  { name: "arena-cube-dusk", theme: "DUSK", mode: "arena", weather: "CLEAR", obstacles: "CUBE3D", steps: 0,
    camera: { az: 0.72, el: 0.68, dist: 46, target: [0, 4, 0] } },
  { name: "arena-cube-christmas", theme: "CHRISTMAS", mode: "arena", weather: "SNOW", obstacles: "CUBE3D", steps: 0,
    camera: { az: 0.72, el: 0.68, dist: 46, target: [0, 4, 0] } },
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
// Arena (not sandbox) isolates theme-switch restoration from streamed chunk evolution.
const DEFAULT_ROUNDTRIP = {
  name: "roundtrip",
  mode: "arena",
  phases: [
    { theme: "CYBER", weather: "CLEAR" },
    { theme: "GARDEN", weather: "RAIN" },
    { theme: "CYBER", weather: "CLEAR" },
  ],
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

// 3300 frames (55 s) lets SNOWSTORM ground residue (52 s decay) fully clear before closing capture.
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

const NOISE_FLOOR = {
  name: "noise-floor",
  theme: "CYBER",
  mode: "arena",
  weather: "CLEAR",
};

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

function makeInitScript({ injectError }) {
  return `(() => {
  // Deterministic Math.random + stubbed rAF so captures depend only on pinned inputs.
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
  window.requestAnimationFrame = function wormSmokeRafStub() { return 0; };
  window.cancelAnimationFrame = function wormSmokeCafStub() {};
  ${injectError ? `console.error("WORM_SMOKE_INJECTED_ERROR: this run is expected to fail the error contract");
  setTimeout(() => { throw new Error("WORM_SMOKE_INJECTED_UNCAUGHT: this run is expected to fail the error contract"); }, 0);` : ""}
})();`;
}

async function settleUi(page) {
  await page.waitForFunction(() => {
    const t = document.getElementById("toast");
    return !t || t.classList.contains("hidden");
  }, null, { polling: 100, timeout: 10_000 }).catch(() => {});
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

async function bootCase(page, opts) {
  const url = opts.forceFallback ? opts.baseUrl + "/?renderer=2d" : opts.baseUrl + "/";
  await page.goto(url, { waitUntil: "load", timeout: PAGE_TIMEOUT_MS });
  // Numeric polling required because requestAnimationFrame is stubbed.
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
  await page.evaluate(() => window.__wormSmokeResetRandom && window.__wormSmokeResetRandom());
  const st = await page.evaluate(() => window.__sandboxState());
  const wantSandbox = spec.mode === "sandbox";
  if (wantSandbox !== st.on) {
    await domClick(page, "#btn-sandbox");
  }
  await domClick(page, `[data-attr="theme"] [data-val="${spec.theme}"]`);
  await domClick(page, `[data-attr="weather"] [data-val="${spec.weather}"]`);
  if (spec.obstacles) {
    await domClick(page, `[data-attr="obstacles"] [data-val="${spec.obstacles}"]`);
  }
  await settleUi(page);
  // Pin seed last because theme hops and mode flips re-roll the world seed.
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
      obstacles: (document.getElementById("pill-obstacles") || {}).textContent || "",
      gameoverVisible: !document.getElementById("gameover-overlay").classList.contains("hidden"),
    };
  });
}

async function runCase(browser, spec, opts, outDir) {
  const entry = {
    name: spec.name,
    theme: spec.theme,
    mode: spec.mode,
    weather: spec.weather,
    obstacles: spec.obstacles || null,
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
  // Isolate captures from server-world checkpoint state.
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
      obstacles: probe.obstacles,
      cameraPose: probe.cameraPose,
      scene: probe.scene,
      decorBatches: probe.decorBatches,
      weatherFx: probe.weatherFx,
      dusk: probe.dusk,
    };
    if (probe.dbg.mode !== "3d" || probe.dbg.ready !== true) {
      entry.failures.push(`renderer contract: mode=${probe.dbg.mode} ready=${probe.dbg.ready} badge="${probe.badge}" (expected 3D WebGL)`);
    }
    if (probe.dbg.drawCalls <= 0 || probe.dbg.triangles <= 0) {
      entry.failures.push(`draw contract: drawCalls=${probe.dbg.drawCalls} triangles=${probe.dbg.triangles} (expected > 0 after pump)`);
    }
    if (probe.dbg.theme !== spec.theme || probe.dbg.weather !== spec.weather) {
      entry.failures.push(`world contract: theme=${probe.dbg.theme} weather=${probe.dbg.weather} (expected ${spec.theme}/${spec.weather})`);
    }
    if (spec.obstacles && probe.obstacles !== spec.obstacles) {
      entry.failures.push(`layout contract: obstacles=${probe.obstacles} (expected ${spec.obstacles})`);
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
    const caps = await capturePngs(page, outDir, spec.name);
    entry.screenshot = caps.pagePath;
    entry.canvasScreenshot = caps.canvasPath;
    entry.pageSha256 = caps.pageSha256;
    entry.canvasSha256 = caps.canvasSha256;
    if (caps.canvasImg) {
      entry.canvasPixels = { width: caps.canvasImg.width, height: caps.canvasImg.height };
    }
    entry.stats = caps.stats;
    if (caps.stats && caps.stats.uniqueColors < BLANK_MAX_UNIQUE_COLORS) {
      entry.failures.push(`blank-canvas contract: canvas PNG has ${caps.stats.uniqueColors} unique colors (< ${BLANK_MAX_UNIQUE_COLORS}), topColorFraction=${caps.stats.topColorFraction}`);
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
    const st = await page.evaluate(() => window.__sandboxState());
    if (ROUNDTRIP.mode === "sandbox" && !st.on) await domClick(page, "#btn-sandbox");
    await settleUi(page);
    const phases = [];
    for (let i = 0; i < ROUNDTRIP.phases.length; i++) {
      const ph = ROUNDTRIP.phases[i];
      await page.evaluate(() => window.__wormSmokeResetRandom && window.__wormSmokeResetRandom());
      await domClick(page, `[data-attr="theme"] [data-val="${ph.theme}"]`);
      await domClick(page, `[data-attr="weather"] [data-val="${ph.weather}"]`);
      await settleUi(page);
      await page.fill("#sandbox-seed", String(WORLD_SEED));
      await domClick(page, "#btn-sandbox-seed");
      await settleUi(page);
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
    for (const ph of phases) {
      if (ph.state.sandbox.seed !== WORLD_SEED) {
        entry.failures.push(`round trip: phase ${ph.stem} seed drifted to ${ph.state.sandbox.seed} (expected ${WORLD_SEED})`);
      }
    }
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
      // worm#367: leaked CONTENT, not scene-graph membership — persistent
      // dusk pools (dusk-sandbox-mist) stay in the scene parked hidden +
      // zero-instance; only instances or live visibility are outgoing state.
      const outgoingBatches = findLeakedDuskBatches(phases[1].state.decorBatches);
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

function runCompare(dirA, dirB) {
  const manA = JSON.parse(readFileSync(join(dirA, "manifest.json"), "utf8"));
  const manB = JSON.parse(readFileSync(join(dirB, "manifest.json"), "utf8"));
  const byNameB = new Map(manB.cases.map((c) => [c.name, c]));
  const rows = [];
  for (const a of manA.cases) {
    if (a.captures && a.captures.length) continue;
    const b = byNameB.get(a.name);
    if (!b) { rows.push({ name: a.name, status: "missing-in-B" }); continue; }
    if (!a.canvasSha256 || !b.canvasSha256) { rows.push({ name: a.name, status: "no-capture-in-one-run" }); continue; }
    const diff = pngDiff(decodePNG(readFileSync(a.canvasScreenshot)), decodePNG(readFileSync(b.canvasScreenshot)));
    rows.push({ name: a.name, status: "ok", ...diff });
  }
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