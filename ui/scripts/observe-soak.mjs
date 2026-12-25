#!/usr/bin/env node
// Continuous Observe soak harness: cycles CYBER/GARDEN/VOLCANO with resize,
// emulated-background freeze, pointer takeover, death-cycle, and GL-loss lanes.
// Exit codes: 0 = pass (warnings allowed), 1 = contract failure, 2 = setup/usage error.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { decodePNG, pngStats, pngDiff } from "./visual-png.mjs";
import {
  BROWSER_ARGS,
  CONSOLE_ALLOWLIST,
  SetupError,
  UsageError,
  gitCommit,
  preflightSpin as preflight,
  resolveBrowser,
} from "../e2e/lib/spin-harness.mjs";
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

const VIEWPORT = { width: 1280, height: 800 };
const DEVICE_SCALE = 1;
const WORLD_SEED = 1337;
const RANDOM_SEED = 0x5eed128;
const PAGE_TIMEOUT_MS = 60_000;
const BOOT_TIMEOUT_MS = 90_000;
const TRANSITION_SETTLE_MS = 4000;
const THREE_URL = "https://cdn.jsdelivr.net/npm/three@0.169.0/build/three.module.js";
const THREE_URL_ALT = "https://unpkg.com/three@0.169.0/build/three.module.js";

const FULL_TOTAL_MINUTES = 30;
const SMOKE_TOTAL_MINUTES = 4;
const DEFAULT_CYCLES = 2;
const SEGMENT_COUNT_MIN = 6;

const THEMES = ["CYBER", "GARDEN", "VOLCANO"];
const THEME_WEATHER = { CYBER: "CLEAR", GARDEN: "RAIN", VOLCANO: "EMBERFALL" };
const THEME_MODES = { CYBER: "arena", GARDEN: "sandbox", VOLCANO: "sandbox" };

const PERTURB = { resize: 0.18, freeze: 0.38, takeover: 0.60, death: 0.78 };
const RESIZE_ALT = { width: 900, height: 1400 };
const LANE_PARAMS = {
  smoke: { freezeMs: 6000, resumeCheckMs: 4000, takeoverBurstMs: 2000, deathDetectMs: 12_000, reacquireMs: 12_000 },
  full: { freezeMs: 20_000, resumeCheckMs: 8000, takeoverBurstMs: 3000, deathDetectMs: 20_000, reacquireMs: 15_000 },
};

// Hard JS work ceiling; pacing p95 is evidence-only under SwiftShader (median < STUCK_PACING_CEILING_MS is hard).
const RAF_WORK_P95_CEILING_MS = 50;
const RAF_PACING_P95_CEILING_MS = 425;
const STUCK_PACING_CEILING_MS = 2000;
const STALL_CEILING_MS = 5000;

const LEAK_BOUNDS = { objects: 32, meshes: 32, instanced: 8, points: 4, lines: 4, sprites: 4, geometries: 12, textures: 6 };

// Cruise p95 is evidence-only; sustained runaway over RUNAWAY_RUN_LENGTH consecutive samples is hard.
const SPEED_P95_CEILING_UPS = 25;
const SNAPBACK_CEILING_UPS = 40;
const RUNAWAY_CEILING_UPS = 45;
const RUNAWAY_RUN_LENGTH = 3;

const RESUME_CEILING_MS = 5000;
const HANDLER_RAF_RATIO_MAX = 1.30;
const TIMER_NET_MAX = 6;
const DRIFT_MAX_REL_GROW = 0.25;

// Sparse cadence so ~3-4 s SwiftShader canvas readbacks don't starve perturbation lanes.
const PIXEL_INTERVAL_MS = 15000;
const TELEMETRY_INTERVAL_MS = 1000;
const CLIP_WINDOW_MS = 60_000;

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
      if (S.hidden) { S.pending.push(cb); return 0; }
      return orig(function wormSoakRafCb(ts) {
        S.frames++;
        const t0 = performance.now();
        try {
          cb(ts);
          if (S.delayMs > 0) {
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
    window.__wormSoakSetHidden = (hidden) => {
      if (hidden) {
        S.hidden = true;
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
        // Snapshot frames atomically with gate flip to avoid in-flight drift.
        return { frames: S.frames, pending: S.pending.length };
      }
      S.hidden = false;
      delete document.visibilityState;
      delete document.hidden;
      const parked = S.pending.splice(0);
      for (const cb of parked) orig(cb);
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
      origSI(sample, ${TELEMETRY_INTERVAL_MS});
    };
    whenReady();
  }`);
  parts.push(`})();`);
  return parts.join("\n");
}

async function ensureChromeForObserve(page) {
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

async function bootPage(page, baseUrl) {
  await page.goto(baseUrl + "/", { waitUntil: "load", timeout: PAGE_TIMEOUT_MS });
  await page.waitForFunction(() => typeof window.__serverWorld === "function", null, {
    polling: 250, timeout: BOOT_TIMEOUT_MS,
  });
}

async function applySegmentSetup(page, seg) {
  await page.evaluate(() => window.__wormPerfResetRandom && window.__wormPerfResetRandom());
  const st = await page.evaluate(() => window.__sandboxState());
  const wantSandbox = seg.mode === "sandbox";
  if (wantSandbox !== st.on) {
    await page.click("#btn-sandbox");
  }
  if (seg.mode === "arena") {
    // Pin SOLID so the death lane's straight drive hits lethal bounds (default is WRAP).
    await page.click(`[data-attr="walls"] [data-val="SOLID"]`);
  }
  await page.click(`[data-attr="theme"] [data-val="${seg.theme}"]`);
  await page.click(`[data-attr="weather"] [data-val="${seg.weather}"]`);
  await page.fill("#sandbox-seed", String(WORLD_SEED));
  await page.click("#btn-sandbox-seed");
  await settleUi(page);
  await page.waitForFunction(() => {
    const d = window.__voxelDebug();
    return !!(d && d.mode === "3d" && d.ready);
  }, null, { polling: 250, timeout: 30_000 });
}

function whitelistedConsoleError(text) {
  return CONSOLE_ALLOWLIST.some((re) => re.test(text));
}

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
  const probePerf0 = wall - perfOffset;
  const buf = await page.locator("#voxel-canvas").screenshot({ type: "png" });
  const probePerf1 = Date.now() - perfOffset;
  const img = decodePNG(buf);
  const stats = pngStats(img);
  let differingPct = null;
  if (prev && prev.img && prev.img.width === img.width && prev.img.height === img.height) {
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

async function resizeLane(page, entry, segStartWall) {
  const rec = { name: "resize", from: VIEWPORT, to: RESIZE_ALT };
  const before = await page.evaluate(() => {
    const w = document.getElementById("arena-wrap");
    const cv = document.getElementById("voxel-canvas");
    return { wrapW: w.clientWidth, wrapH: w.clientHeight, cvW: cv.width, cvH: cv.height, dpr: window.devicePixelRatio };
  });
  rec.before = before;
  await page.setViewportSize(RESIZE_ALT);
  await sleep(2500);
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
  const atHidden = await page.evaluate(() => window.__wormSoakSetHidden(true));
  const framesAtHidden = atHidden.frames;
  // Drain any in-flight frame, then verify zero frames advance during steady-state park.
  await sleep(Math.min(2000, lanes.freezeMs));
  const f2 = await page.evaluate(() => window.__wormSoak.frames);
  await sleep(Math.max(0, lanes.freezeMs - 2000));
  const f3 = await page.evaluate(() => window.__wormSoak.frames);
  rec.framesAtHidden = framesAtHidden;
  rec.framesAdvancedDuringFreeze = f3 - framesAtHidden;
  rec.framesFrozen = f3 - f2 === 0;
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
  rec.wall = Date.now();
  return rec;
}

async function deathLane(page, entry, lanes, segStartWall) {
  const rec = { name: "death-cycle", method: "always-straight pilotOverride (worm#64 seam) → lethal bounds → AI auto-respawn" };
  const baseline = await page.evaluate(() => window.__sandboxState().score);
  rec.baselineScore = baseline;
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
  const install = await page.evaluate(() => {
    const installed = window.__pilotOverride({
      sensors: () => new Array(12).fill(0),
      act: () => ({ action: 0, probs: [1, 0, 0] }),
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

    entry.censusStart = await page.evaluate(() => window.__sceneCensus());
    entry.infoStart = await page.evaluate(() => window.__perfStats());
    entry.timersStart = await page.evaluate(() => window.__wormSoakTimers.net);

    await ensureChromeForObserve(page);
    await enterObserve(page);
    const mark0 = await page.evaluate(() => window.__wormSoakMark("seg-start"));
    const segStartWall = Date.now();
    const perfOffset = mark0.wall - mark0.t;
    const deadline = segStartWall + seg.durationMs;

    const done = { resize: false, freeze: false, takeover: false, death: false };
    const pixelSamples = [];
    let prev = null;
    let nextPixel = segStartWall + 1500;
    let pixelIndex = 0;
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
        // Drop decoded pixel buffer from history; keep only on `prev` for next diff.
        pixelSamples.push({ ...s, img: undefined });
        prev = s;
      }
      await sleep(250);
    }
    entry.laneTimings = laneTimings;
    entry.loopIterations = loopIterations;

    const scheduledLanes = ["resize", "freeze", "takeover"];
    if (seg.isDeathLane) scheduledLanes.push("death");
    const missedLanes = scheduledLanes.filter((name) => !done[name]);
    if (missedLanes.length) {
      fail("HARNESS", `segment ${entry.name}: lane(s) never fired (starved): ${missedLanes.join(", ")} — loopIterations=${loopIterations}; blocking lanes/probes consumed the watch budget before these fracs were reached`);
    }

    // Snapshot end-of-watch state before intentional exit so post-exit follow samples don't pollute owner trace.
    const watchEndWall = Date.now();
    const mark1 = await page.evaluate(() => window.__wormSoakMark("seg-end"));
    entry.censusEnd = await page.evaluate(() => window.__sceneCensus());
    entry.infoEnd = await page.evaluate(() => window.__perfStats());
    entry.timersEnd = await page.evaluate(() => window.__wormSoakTimers.net);

    const rec = await page.evaluate(([a, b]) => window.__wormSoakRange(a, b), [mark0.frames, mark1.frames]);
    const telemetry = await page.evaluate(([w0, w1]) =>
      window.__wormSoakTelemetry.filter((s) => s.wall >= w0 && s.wall <= w1), [segStartWall, watchEndWall]);

    const exitMethod = seg.index % 2 === 0 ? "escape" : "button";
    entry.exitMethod = exitMethod;
    if (exitMethod === "escape") await exitObserveViaEscape(page);
    else await exitObserveViaButton(page);
    entry.exitMs = Date.now() - watchEndWall;
    const segEndWall = watchEndWall;

    // Exclude deltas straddling harness screenshot readbacks or emulated-freeze resume.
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
    const stalls = [];
    for (const d of cleanDeltas) {
      if (d.delta <= STALL_CEILING_MS) continue;
      stalls.push({ index: d.i, ms: Math.round(d.delta) });
    }
    entry.stalls = stalls;
    const budgetWork = checkFrameBudget(workSummary.p95, RAF_WORK_P95_CEILING_MS, `${entry.name}-work`);
    if (!budgetWork.ok) fail("S4", budgetWork.reason);
    if (pacingSummary.median != null && pacingSummary.median > STUCK_PACING_CEILING_MS) {
      fail("S4", `${entry.name}: median frame pacing ${fmtMs(pacingSummary.median)} > ${STUCK_PACING_CEILING_MS} ms — the renderer is effectively stuck (< ${Math.round(1000 / STUCK_PACING_CEILING_MS * 10) / 10} fps); not a pacing-band issue but a dead loop`);
    }
    if (stalls.length) entry.warnings.push(`S4: ${stalls.length} single-frame stall(s) > ${STALL_CEILING_MS} ms (reported, B2 pattern): ${stalls.map((s) => `#${s.index} ${s.ms}ms`).join(", ")}`);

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

    const watchTelemetry = telemetry.filter((s) => s.owner != null);
    const ownerChk = checkOwnerTrace(watchTelemetry, { allowedOwners: ["observe", "focus"], expectActive: true });
    entry.ownerTrace = { n: ownerChk.n, freeCount: ownerChk.freeCount, inactiveCount: ownerChk.inactiveCount, nanPose: ownerChk.nanPose };
    if (!ownerChk.ok) fail("S5", `owner trace: ${ownerChk.violations.join("; ")}`);

    const speedSeries = velocitySeries(telemetry);
    entry.speed = summarizeSpeed(speedSeries);
    const runawayChk = checkRunawaySpeed(speedSeries, { ceiling: RUNAWAY_CEILING_UPS, runLength: RUNAWAY_RUN_LENGTH });
    entry.speed.runaway = { ok: runawayChk.ok, ceiling: runawayChk.ceiling, runLength: runawayChk.runLength };
    if (!runawayChk.ok) fail("S5", runawayChk.reason);

    const usablePixelSamples = pixelSamples.filter((s) => s.cls);
    if (usablePixelSamples.length === 0 && seg.durationMs >= 20_000) {
      fail("S3", `pixel sampling produced no usable samples over ${Math.round(seg.durationMs / 1000)} s (${pixelSamples.length} probes, all skipped) — the pixel lane is vacuous; the canvas visibility/screenshot path is broken, not the product`);
    }
    const blankCount = usablePixelSamples.filter((s) => s.cls && (s.cls.black || s.cls.uniform)).length;
    const runInput = usablePixelSamples.map((s) => ({
      t: s.wall, phase: s.phase, hidden: s.hidden, differingPct: s.differingPct, framesAt: s.framesAt,
    }));
    const runs = detectSuspiciousRuns(runInput);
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
    const lastSample = pixelSamples[pixelSamples.length - 1];
    if (lastSample && lastSample.cls && !lastSample.cls.ok) {
      fail("S3", `final canvas sample invalid: ${lastSample.cls.reasons.join("; ")}`);
    }

    const hardConsole = entry.consoleErrors.filter((e) => !whitelistedConsoleError(e.text));
    entry.errorSummary = { pageErrors: entry.errors.length, consoleHard: hardConsole.length };
    if (entry.errors.length > 0) {
      fail("S2", `${entry.errors.length} page error(s): ${entry.errors.slice(0, 3).map((e) => e.text.split("\n")[0]).join(" | ")}`, entry.errors.map((e) => e.text).slice(0, 5));
    }
    if (hardConsole.length > 0) {
      fail("S2", `${hardConsole.length} non-allowlisted console error(s): ${hardConsole.slice(0, 3).map((e) => e.text).join(" | ")}`);
    }

    if (seg.isDeathLane) {
      const deathRec = entry.perturbations.death;
      if (!deathRec) {
        fail("S7", "death lane never ran (schedule bug)");
      } else if (deathRec.violation) {
        fail("S7", deathRec.violation);
      } else if (deathRec.contract && !deathRec.contract.ok) {
        fail("S7", `death cycle: ${deathRec.contract.violations.join("; ")}`);
      }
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

    const freezeRec = entry.perturbations.freeze;
    if (freezeRec && freezeRec.framesFrozen === false) {
      fail("HARNESS", `freeze park FAILED: ${freezeRec.framesAdvancedDuringFreeze} frame(s) advanced during the emulated background (steady-state rate != 0) — the rAF gate did not stop the loop, so background recovery is not genuinely exercised`);
    }
    if (freezeRec && freezeRec.recovery && !freezeRec.recovery.ok) {
      fail("S9", `freeze recovery: ${freezeRec.recovery.violations.join("; ")}`);
    }
    if (freezeRec && freezeRec.recovery && freezeRec.recovery.ok) {
      const w0 = (freezeRec.shownPerf - lanes.freezeMs) - 2000;
      const w1 = (freezeRec.shownPerf + (freezeRec.resumeMs || 0)) + 2000;
      const window_ = telemetry.filter((s) => s.t >= w0 && s.t <= w1);
      const vs = velocitySeries(window_);
      const snap = checkNoSnapback(vs, SNAPBACK_CEILING_UPS, "resume-continuity");
      freezeRec.resumeSnapback = snap;
      if (!snap.ok) fail("S9", `resume pose continuity: ${snap.reason}`);
    }

    const resizeRec = entry.perturbations.resize;
    if (resizeRec) {
      if (!resizeRec.canvasFollowed) fail("S8", `canvas did not follow the viewport resize (before ${resizeRec.before.cvW}×${resizeRec.before.cvH}, after ${resizeRec.after.cvW}×${resizeRec.after.cvH}, wrap ${resizeRec.after.wrapW}×${resizeRec.after.wrapH})`);
      if (!resizeRec.restoredFollowed) fail("S8", "canvas did not restore after resizing back");
      if (resizeRec.errorsInLane > 0) fail("S8", `${resizeRec.errorsInLane} error(s) during the resize lane`);
    }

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

    entry.censusGrowth = entry.censusStart && entry.censusEnd
      ? Object.fromEntries(Object.keys(entry.censusStart).map((k) => [k, (entry.censusEnd[k] || 0) - (entry.censusStart[k] || 0)]))
      : null;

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
      try { copyFileSync(s.file, dest); clips.push(dest); } catch { /* ignore */ }
    }
  }
  return clips;
}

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
    // Grab WEBGL_lose_context handles before losing (extensions die with the context).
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
    await sleep(3000);
    const framesAfter = await page.evaluate(() => window.__wormSoak.frames);
    entry.framesAdvancedAfterLoss = framesAfter - framesBefore;
    if (framesAfter <= framesBefore) fail("S10", `frames did not advance after the loss (+${framesAfter - framesBefore})`);
    const newErrors = (entry.errors.length + entry.consoleErrors.length) - errorsBefore;
    entry.errorsAfterLoss = newErrors;
    if (newErrors > 0) fail("S10", `${newErrors} error(s) across the context loss (expected a clean preventDefault'd degradation)`);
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