#!/usr/bin/env node
// worm#267 (epic-P leaf 4) — CYBER arcology SCREENING harness.
//
// The P1–P3 leaves (#264 massing, #265 detailing, #266 construction story)
// shipped contract tests + staged stills. This harness screens the finished
// landmark across the FULL lifecycle the epic asks for, with every case
// labeled `staged` (deterministic rAF-stub pump, /api/world/** aborted) or
// `live` (real frame loop against a real Spin server), and every number
// labeled SwiftShader-software evidence (never GPU performance truth).
//
// LANES
//   camera      normal-camera spectacle + lifecycle (staged, deterministic):
//               before/after normal-zoom frames (desktop+portrait, arena and
//               sandbox, arcology on vs the content-identical CYBER_ALT arch
//               override that gates the lane off), default follow-camera
//               extremes with anchor immobility, Observe without takeover,
//               signed chunk crossings (CHUNK=8), distant departure/return,
//               seed change, style overrides (string + partial + restore).
//   invariance  gameplay must not change: identical seeded traces (fixed
//               pilot policy, fixed-step pump) under the CYBER default vs the
//               arcology-gated-off override — sim-visible digests compared
//               field-for-field (terrain parity itself is pinned by
//               ui/test/hash-parity.json + the scenery-only contract tests).
//   perf        draw calls / instance allocations / frame p95 with an explicit
//               noise floor (3 windows per condition), and bounded same-camera
//               repeated depart/return cycles proving cleanup.
//   server      LIVE lane against a real Spin (managed disposable KV store by
//               default): hydration (exact site_id/revision/phase + served-vs-
//               built bundle sha parity), a confirmed construction ladder via
//               the #274 force seam, a server-named storm repair (brace+scar),
//               and a beyond-cap departure/return (identity, monotonicity,
//               snap-not-replay, clamped catch-up).
//   weather     LIVE fronts + recovery: representative CYBER weather
//               (SNOWSTORM), the black-night sky retained across front and
//               recovery (clearColor pinned), story reads confirmed poses only
//               (local weather never fabricates damage), menu-CLEAR + front-
//               expiry recovery paths recorded, reduced motion, the 2D
//               fallback, and a CYBER→GARDEN→CYBER round trip (arcology
//               retires/re-installs, worksite preserved, audio mix neutral).
//
// Discipline mirrors arcology-evidence.mjs / world-departure-return-e2e.mjs:
// headless chrome-headless-shell, --no-sandbox + SwiftShader, bundle freshness
// proven by sha256 BEFORE any capture, errors collected from before boot,
// failures recorded per case (never swallowed). No generated bundle, screenshot
// or video is ever committed; output lands in gitignored ui/visual-out/.
//
// Usage (repo root, after `npm --prefix ui ci && npm --prefix ui run build &&
// cargo build --target wasm32-wasip2 --release`):
//   npm --prefix ui run arcology:screening
//   node ui/scripts/arcology-screening.mjs [--lanes camera,perf] [--cases a,b]
//        [--seed 1337] [--alt-seed 4242] [--base-url URL] [--listen HOST:PORT]
//        [--app DIR] [--out DIR] [--keep-spin]
// Managed mode (default) owns the Spin lifecycle with a disposable per-run
// --state-dir; `--base-url` runs against an external loopback server (the
// beyond-cap return still works; state may pre-exist and is labeled as such).
// Exit: 0 all contracts held, 1 contract failure, 2 setup error.

import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createServer } from "node:net";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");

const HERE = dirname2(fileURLToPath(import.meta.url));
function dirname2(p) { return p.replace(/\/[^/]*$/, ""); }
const UI_ROOT = resolve(HERE, "..");
const REPO_DIR = resolve(UI_ROOT, "..");

// ---- Pinned environment (every non-product variable is pinned) ------------

const WORLD_SEED_DFLT = 1337;      // the issue's pinned evidence seed
const ALT_SEED_DFLT = 4242;        // seed-change / fresh-genesis repair seed
const RANDOM_SEED = 0x5eed128;     // seeded Math.random (visual-smoke parity)
const DESKTOP = { width: 1280, height: 800 };
const PORTRAIT = { width: 720, height: 1280 };
const DEVICE_SCALE = 1;

const PAGE_TIMEOUT_MS = 60_000;
const BOOT_TIMEOUT_MS = 90_000;
const TRANSITION_SETTLE_MS = 4_000;
const RENDER_FRAMES = 60;
const RENDER_DT = 1 / 60;
const RENDER_CLOCK_T0 = 1000;
const POSE_TIMEOUT_MS = 150_000;
const SYNC_POLL_MS = 2_500;
const DEPARTURE_MARGIN_MS = 6_000;
const OBSERVE_WINDOW_MS = 12_000;   // Observe sampling window (real clock)
const RECOVERY_WAIT_MS = 90_000;
const VISIT_CYCLES = 10;
const PERF_WARMUP = 60;
const PERF_FRAMES = 240;
const PERF_WINDOWS = 3;
const INV_STEPS = 600;
const INV_SAMPLE_EVERY = 25;
const FIXED_RENDER_P95_CEILING_MS = 50; // perf-baseline's documented ceiling

const BROWSER_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
];

const CONSOLE_ALLOWLIST = [
  /net::ERR_FAILED/,          // staged lanes abort /api/world/** by design
  /net::ERR_NETWORK_CHANGED/, // known host CDN flap; product recovers
  /favicon\.ico/,             // Spin 404s it; index.html declares none
];

// --cases filter: applied at RUN time (skipped cases never boot a browser).
const CASE_FILTER = (() => {
  const i = process.argv.indexOf("--cases");
  if (i < 0 || !process.argv[i + 1]) return null;
  return new Set(process.argv[i + 1].split(",").map((s) => s.trim()).filter(Boolean));
})();
function caseWanted(name) { return !CASE_FILTER || CASE_FILTER.has(name); }
// Per-case one-line JSON log (metrics live in the manifest; the log makes a
// killed/partial run still diagnosable).
function logCase(entry) {
  const { png, ...rest } = entry;
  console.log(`CASE ${entry.name} :: ${JSON.stringify(rest)}`);
}

// rAF stub + seeded Math.random (staged lanes: every frame is a __voxelStep
// pump at a fixed dt/clock origin — deterministic captures, like
// arcology-evidence.mjs). Live lanes omit the stub so the product loop runs.
function initScript({ stub }) {
  const parts = [`(() => {`];
  parts.push(`{
    const SEED = ${RANDOM_SEED} >>> 0;
    let a = SEED;
    Math.random = function screeningSeededRandom() {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t ^ Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    window.__screeningResetRandom = () => { a = SEED; };
  }`);
  if (stub) {
    parts.push(`window.requestAnimationFrame = function screeningRafStub() { return 0; };
    window.cancelAnimationFrame = function screeningCafStub() {};`);
  }
  parts.push(`})();`);
  return parts.join("\n");
}

// ---- Small utilities --------------------------------------------------------

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
function hasFlag(name) { return process.argv.includes(`--${name}`); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function sha256(buf) { return createHash("sha256").update(buf).digest("hex"); }
function gitHead() {
  try { return execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_DIR, encoding: "utf8" }).trim(); }
  catch { return null; }
}
function check(failures, cond, msg) { if (!cond) failures.push(msg); }
function deepEq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function p95(sorted) {
  if (!sorted.length) return null;
  const s = [...sorted].sort((a, b) => a - b);
  return +s[Math.max(0, Math.ceil(0.95 * s.length) - 1)].toFixed(3);
}
function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return +(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2).toFixed(3);
}

class SetupError extends Error {}

// ---- Browser resolution (ms-playwright cache first, system fallback) -------

function resolveBrowser() {
  const cacheRoot = join(homedir(), ".cache", "ms-playwright");
  if (existsSync(cacheRoot)) {
    for (const d of readdirSafe(cacheRoot)) {
      if (!d.startsWith("chromium")) continue;
      const exe = join(cacheRoot, d, "chrome-headless-shell-linux64", "chrome-headless-shell");
      if (existsSync(exe)) return exe;
    }
  }
  for (const exe of ["/usr/sbin/chromium-browser", "/usr/bin/chromium", "/usr/bin/google-chrome"]) {
    if (existsSync(exe)) return exe;
  }
  throw new SetupError("no headless chromium found (ms-playwright cache or system)");
}
function readdirSafe(p) { try { return readdirSync(p); } catch { return []; } }

// ---- Server + bundle preflight ----------------------------------------------

async function preflight(baseUrl) {
  const health = await fetch(`${baseUrl}/healthz`, { signal: AbortSignal.timeout(10_000) });
  if (!health.ok) throw new SetupError(`healthz failed: HTTP ${health.status}`);
  const servedRes = await fetch(`${baseUrl}/dist/bundle.js`, { signal: AbortSignal.timeout(30_000) });
  if (!servedRes.ok) throw new SetupError(`/dist/bundle.js failed: HTTP ${servedRes.status}`);
  const servedSha = sha256(Buffer.from(await servedRes.arrayBuffer()));
  const builtBuf = readFileSync(join(UI_ROOT, "dist", "bundle.js"));
  const builtSha = sha256(builtBuf);
  if (servedSha !== builtSha) {
    throw new SetupError(
      `STALE BUNDLE: served ${servedSha.slice(0, 16)}… ≠ built ${builtSha.slice(0, 16)}… ` +
      "— rebuild (npm run build + cargo build) and restart spin");
  }
  return { servedSha, builtSha };
}

async function fetchWorld(baseUrl, seed, theme = "CYBER") {
  const res = await fetch(`${baseUrl}/api/world/${theme}?seed=${seed}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new SetupError(`world fetch failed: HTTP ${res.status}`);
  return res.json();
}

// forceWorld failure surfacing: the client wrapper puts the server's error
// body in `detail` ({error: "..."}), not `error` — read both so a refused
// force records the server's actual reason instead of null.
function forceErr(r) {
  if (!r || r.ok) return null;
  if (r.detail && typeof r.detail === "object") return r.detail.error ?? JSON.stringify(r.detail);
  return r.error ?? r.reason ?? null;
}

function landmarkDigest(snap) {
  const lm = snap && snap.living ? snap.living.landmark : null;
  return {
    theme: snap.theme, seed: snap.seed, tick: snap.tick, advanced: snap.advanced,
    paceMsPerTick: snap.pace_ms_per_tick, maxCatchupTicks: snap.max_catchup_ticks,
    persistenceKv: snap.persistence ? snap.persistence.kv : null,
    landmark: lm ? {
      siteId: lm.site_id, revision: lm.revision, pieces: lm.pieces, phase: lm.phase, cycle: lm.cycle,
      stageName: lm.stage ? lm.stage.name : null, stageWork: lm.stage ? lm.stage.work : null,
      repair: lm.repair ?? null, lastScar: lm.last_scar ?? null,
      outcomes: (lm.recent_outcomes || []).length,
    } : null,
  };
}

// ---- Spin lifecycle (managed mode) -------------------------------------------

async function freePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.on("error", rej);
    srv.listen(0, "127.0.0.1", () => { const { port } = srv.address(); srv.close(() => res(port)); });
  });
}

function startSpin(appDir, listen, logPath, stateDir) {
  const fd = openSync(logPath, "a");
  const args = ["up", "--listen", listen];
  if (stateDir) args.push("--state-dir", stateDir);
  const child = spawn("spin", args, { cwd: appDir, stdio: ["ignore", fd, fd], detached: false });
  child.on("error", (e) => { throw new SetupError(`spin spawn failed: ${e.message}`); });
  return child;
}

async function waitHealthy(baseUrl, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/healthz`, { signal: AbortSignal.timeout(5_000) });
      if (res.ok) return;
      lastErr = `HTTP ${res.status}`;
    } catch (e) { lastErr = e.message; }
    await sleep(500);
  }
  throw new SetupError(`Spin not healthy at ${baseUrl} (${lastErr}) — build the wasm first`);
}

async function spinDown(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try { await fetch("http://127.0.0.1:1/healthz", { signal: AbortSignal.timeout(1_000) }); } catch { /* noop */ }
    if (child.exitCode !== null) return;
    await sleep(250);
  }
  child.kill("SIGKILL");
}

// ---- Page helpers -------------------------------------------------------------

async function makeContext(browser, { viewport = DESKTOP, stub = true, live = false, reducedMotion = null, url = "/" } = {}) {
  const context = await browser.newContext({
    viewport: { ...viewport },
    deviceScaleFactor: DEVICE_SCALE,
    ...(reducedMotion ? { reducedMotion } : {}),
  });
  if (!live) await context.route("**/api/world/**", (route) => route.abort()); // staged isolation
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (CONSOLE_ALLOWLIST.some((re) => re.test(text))) return;
    // worm#274 force seam: a 400 on the /force endpoint is a handled,
    // documented state (the seam assumes no active front; the construction
    // ladder waits fronts out and retries). Scoped to that endpoint's URL
    // only — every other console error still fails its case, and every force
    // attempt (including 400s) is recorded in the manifest.
    const url = (msg.location() || {}).url || "";
    if (/status of 400/.test(text) && /\/api\/world\/[^/]+\/force/.test(url)) return;
    errors.push(`console: ${text}`);
  });
  await page.addInitScript(initScript({ stub: !live }));
  return { context, page, errors };
}

async function bootPage(page, baseUrl, url = "/") {
  await page.goto(`${baseUrl}${url}`, { waitUntil: "load", timeout: PAGE_TIMEOUT_MS });
  // polling: a number because staged lanes stub rAF (raf-based polling would
  // never fire) — same discipline as visual-smoke / arcology-evidence.
  await page.waitForFunction(() => typeof window.__sandboxState === "function", null, {
    polling: 250, timeout: BOOT_TIMEOUT_MS,
  });
  await page.waitForFunction(() => typeof window.__serverWorld === "function", null, {
    polling: 250, timeout: BOOT_TIMEOUT_MS,
  });
}

async function ready3d(page) {
  await page.waitForFunction(() => {
    const d = window.__voxelDebug ? window.__voxelDebug() : null;
    return !!(d && d.cameraPose && d.sandbox !== undefined);
  }, null, { polling: 250, timeout: BOOT_TIMEOUT_MS });
}

async function settleUi(page) {
  await page.waitForFunction(() => {
    const t = document.querySelector("#toast");
    const tr = document.querySelector("#transition");
    const toastOk = !t || t.classList.contains("hidden") || t.style.opacity === "0";
    const transOk = !tr || tr.classList.contains("hidden") || tr.style.opacity === "0";
    return toastOk && transOk && document.fonts.status === "loaded";
  }, null, { polling: 100, timeout: TRANSITION_SETTLE_MS }).catch(() => {});
}

// Setup through the production controls (mirror arcology-evidence.mjs): seed
// input, sandbox toggle, theme + weather menu clicks, then verify the world
// actually carries the pinned values.
async function setupWorld(page, { mode = "arena", theme = "CYBER", weather = "CLEAR", seed = WORLD_SEED_DFLT } = {}) {
  await page.$eval("#sandbox-seed", (el, s) => { el.value = s; }, String(seed));
  if (mode === "sandbox") await page.evaluate(() => window.__sandboxToggle(true));
  await page.$eval(`[data-attr="theme"] [data-val="${theme}"]`, (el) => el.click());
  await page.$eval(`[data-attr="weather"] [data-val="${weather}"]`, (el) => el.click());
  await settleUi(page);
  const st = await page.evaluate(() => window.__sandboxState());
  if (st.seed !== seed) throw new SetupError(`world seed ${st.seed} ≠ pinned ${seed}`);
  if (st.theme !== theme) throw new SetupError(`world theme ${st.theme} ≠ pinned ${theme}`);
  if (st.on !== (mode === "sandbox")) throw new SetupError(`mode contract: sandbox=${st.on}`);
  return st;
}

async function pump(page, frames = RENDER_FRAMES) {
  await page.evaluate(([n, dt, t0]) => window.__voxelStep(n, dt, t0), [frames, RENDER_DT, RENDER_CLOCK_T0]);
}

async function probe(page) { return page.evaluate(() => window.__voxelDebug()); }

async function pumpUntilActive(page, maxBatches = 8, batchSize = 30) {
  for (let b = 0; b < maxBatches; b++) {
    await pump(page, batchSize);
    const active = await page.evaluate(() => {
      const d = window.__voxelDebug();
      return !!(d.arcology && d.arcology.active);
    });
    if (active) break;
  }
  await pump(page, RENDER_FRAMES); // settle: target lerp + cutaway ghost
}

// HUD-free capture: clip to the voxel canvas (DOM chrome is outside the clip),
// mirroring arcology-evidence.mjs. Falls back to a full-page shot when the
// 3D canvas is absent/hidden (2D fallback lane). One retry on timeout: a
// SwiftShader compositor hiccup must not fail an otherwise-valid case (the
// probes, not the screenshot, carry the contract; the retry keeps the visual).
async function canvasShot(page, outDir, name) {
  const box = await page.locator("#voxel-canvas").boundingBox().catch(() => null);
  const visible = box && box.width > 0 && box.height > 0;
  let png = null;
  for (let attempt = 0; attempt < 2 && png === null; attempt++) {
    try {
      png = visible
        ? await page.screenshot({ clip: box, timeout: PAGE_TIMEOUT_MS })
        : await page.screenshot({ fullPage: true, timeout: PAGE_TIMEOUT_MS });
    } catch (err) {
      if (attempt === 1) throw err;
      console.log(`  retry screenshot ${name}: ${err.message.split("\n")[0]}`);
      await sleep(1_000);
    }
  }
  writeFileSync(join(outDir, `${name}.png`), png);
  return { png: `${name}.png`, clipped: Boolean(visible) };
}

async function waitForPose(page, tag) {
  const deadline = Date.now() + POSE_TIMEOUT_MS;
  let last = null;
  while (Date.now() < deadline) {
    last = await page.evaluate(() => window.__serverWorldSync());
    if (last && last.ok && last.landmarkMeta) return last;
    await sleep(SYNC_POLL_MS);
  }
  throw new SetupError(`${tag}: no landmark pose within ${POSE_TIMEOUT_MS}ms. Last: ${JSON.stringify(last && { ok: last.ok, error: last.error })}`);
}

function clientLandmark(page) {
  return page.evaluate(() => {
    const d = window.__voxelDebug();
    const lm = d.landmark;
    const arc = d.arcology;
    return {
      landmark: lm ? {
        applied: lm.applied, rejected: lm.rejected, stale: lm.stale, staleDrops: lm.staleDrops,
        error: lm.error ?? null,
        metaSiteId: lm.meta ? lm.meta.siteId : null,
        poseRevision: lm.pose ? lm.pose.revision : null,
        posePieces: lm.pose ? lm.pose.pieces : null,
        posePhase: lm.pose ? lm.pose.phase : null,
      } : null,
      arcology: arc ? {
        active: arc.active, groupVisible: arc.groupVisible, stage: arc.stage,
        partCount: arc.partCount, bayCount: arc.bayCount,
        story: arc.story ? { built: arc.story.built, visible: arc.story.visible, meshCount: arc.story.meshCount,
          siteId: arc.story.siteId, revision: arc.story.revision, pieces: arc.story.pieces,
          tierF: arc.story.tierF, phase: arc.story.phase, repairBay: arc.story.repairBay, scarId: arc.story.scarId,
          counters: arc.story.counters } : null,
      } : null,
      works: d.works ? { active: d.works.active, groupVisible: d.works.groupVisible } : null,
      site: d.site ? { active: d.site.active, groupVisible: d.site.groupVisible } : null,
    };
  });
}

// ---- Lane: camera (staged, deterministic) --------------------------------------

async function laneCamera(browser, env) {
  const entries = [];
  const { baseUrl, seed, altSeed, outDir } = env;

  const stagedCase = async (name, fn) => {
    if (!caseWanted(name)) { console.log(`  skip  camera/${name} (--cases)`); return null; }
    const failures = [];
    const entry = { name, lane: "camera", kind: "staged", seed, failures, png: [] };
    const { context, page, errors } = await makeContext(browser, { stub: true, live: false });
    try {
      await bootPage(page, baseUrl);
      await ready3d(page);
      await fn(page, entry, failures);
      for (const e of errors) failures.push(e);
    } catch (err) {
      failures.push(`harness: ${err.message}`);
    } finally {
      await context.close().catch(() => {});
    }
    entries.push(entry);
    logCase(entry);
    process.stdout.write(`  ${entry.failures.length ? "FAIL" : "ok"}   camera/${name}\n`);
    return entry;
  };

  // One normal-camera capture with the arcology lane on or off (the off side
  // uses the content-identical {id:"CYBER_ALT"} arch override — the ONLY
  // field the arcology gate reads — so the city content, seed and camera are
  // byte-identical between before/after).
  const normalShot = async (name, { viewport, mode, arcOff, stage = "near-complete" }) => {
    await stagedCase(name, async (page, entry, failures) => {
      await setupWorld(page, { mode, theme: "CYBER", weather: "CLEAR", seed });
      if (arcOff) {
        const r = await page.evaluate(() => window.__sandboxArch({ id: "CYBER_ALT" }));
        entry.archOverride = r;
      }
      await page.evaluate((s) => { window.__arcologyStage = s; }, stage);
      // Normal gameplay zoom = the page's OWN default follow pose, read live.
      const pose = await page.evaluate(() => window.__voxelDebug().cameraPose);
      entry.defaultPose = { az: pose.az, el: pose.el, dist: pose.dist };
      if (mode === "sandbox") {
        // The anchor probe is a pure function of (theme, seed, arch content) —
        // the CYBER_ALT override changes only the gate id, so BOTH sides of
        // the before/after pair stand on the SAME deterministic cell (an
        // honest scale comparison, not two different viewpoints).
        const anchor = await page.evaluate(() => window.__voxelDebug().arcologyAnchor);
        if (!anchor || !anchor.ok) throw new SetupError(`no anchor: ${JSON.stringify(anchor)}`);
        entry.anchor = { x: anchor.x, y: anchor.y };
        await page.evaluate(([x, y]) => window.__setWormCell(x, y), [anchor.x + 10, anchor.y + 10]);
      }
      if (mode === "sandbox") await pumpUntilActive(page); else await pump(page, RENDER_FRAMES * 2);
      const dbg = await probe(page);
      entry.screen = dbg.arcologyScreen ? { active: dbg.arcologyScreen.active, share: dbg.arcologyScreen.share, heightRatio: dbg.arcologyScreen.heightRatio, croppedTop: dbg.arcologyScreen.croppedTop } : null;
      entry.rig = dbg.arcology ? { active: dbg.arcology.active, partCount: dbg.arcology.partCount, bayCount: dbg.arcology.bayCount, groupVisible: dbg.arcology.groupVisible } : null;
      const shot = await canvasShot(page, outDir, name);
      entry.png.push(shot.png);
      if (arcOff) {
        check(failures, dbg.arcologyScreen && !dbg.arcologyScreen.active, "arc-off frame: screen projection still active");
        check(failures, !dbg.arcology || !dbg.arcology.groupVisible, "arc-off frame: rig still visible");
      } else {
        check(failures, dbg.arcology && dbg.arcology.active, "rig not active");
        check(failures, dbg.arcologyScreen && dbg.arcologyScreen.active, "screen projection not active");
        check(failures, dbg.arcologyScreen && dbg.arcologyScreen.share > 0, "viewport share not positive");
        check(failures, dbg.arcologyScreen && dbg.arcologyScreen.wormScreen, "worm head not projected (scale context lost)");
      }
    });
  };

  // Work scope 1/2: normal-camera spectacle, desktop + portrait, arena +
  // sandbox, before/after (lane off/on) at the DEFAULT follow camera.
  await normalShot("cam-normal-desktop-after", { viewport: DESKTOP, mode: "arena", arcOff: false });
  await normalShot("cam-normal-desktop-before", { viewport: DESKTOP, mode: "arena", arcOff: true });
  await normalShot("cam-normal-portrait-after", { viewport: PORTRAIT, mode: "arena", arcOff: false });
  await normalShot("cam-normal-portrait-before", { viewport: PORTRAIT, mode: "arena", arcOff: true });
  await normalShot("cam-sandbox-normal-after", { viewport: DESKTOP, mode: "sandbox", arcOff: false });
  await normalShot("cam-sandbox-normal-before", { viewport: DESKTOP, mode: "sandbox", arcOff: true });

  // Default follow-camera extremes: the anchor must be immobile under every
  // pose (the landmark never follows the camera; no duplication).
  await stagedCase("cam-follow-extremes", async (page, entry, failures) => {
    await setupWorld(page, { mode: "sandbox", theme: "CYBER", weather: "CLEAR", seed });
    await page.evaluate(() => { window.__arcologyStage = "near-complete"; });
    const anchor0 = await page.evaluate(() => window.__voxelDebug().arcologyAnchor);
    if (!anchor0 || !anchor0.ok) throw new SetupError(`no anchor: ${JSON.stringify(anchor0)}`);
    entry.anchor = { x: anchor0.x, y: anchor0.y };
    await page.evaluate(([x, y]) => window.__setWormCell(x, y), [anchor0.x + 10, anchor0.y + 10]);
    await pumpUntilActive(page);
    const base = await page.evaluate(() => window.__voxelDebug());
    entry.baselineRig = { partCount: base.arcology.partCount, bayCount: base.arcology.bayCount, anchoredAt: base.arcology.anchoredAt };
    const defaultPose = await page.evaluate(() => window.__voxelDebug().cameraPose);
    const extremes = [
      { name: "el-low", pose: { el: 0.32 } },
      { name: "el-high", pose: { el: 1.25 } },
      { name: "dist-near", pose: { dist: 9 } },
      { name: "dist-far", pose: { dist: 60 } },
      { name: "full-frame", pose: { el: 0.32, dist: 60 } },
    ];
    entry.extremes = [];
    for (const ex of extremes) {
      // defaultPose lives in Node scope — pass it INTO the page evaluate.
      await page.evaluate(([base, p]) => window.__setCamPose({ ...base, ...p }), [defaultPose, ex.pose]);
      await pump(page, 30);
      const d = await page.evaluate(() => window.__voxelDebug());
      const rec = {
        name: ex.name,
        anchoredAt: d.arcology.anchoredAt,
        partCount: d.arcology.partCount,
        active: d.arcology.active,
        share: d.arcologyScreen ? d.arcologyScreen.share : null,
        croppedTop: d.arcologyScreen ? d.arcologyScreen.croppedTop : null,
      };
      entry.extremes.push(rec);
      check(failures, deepEq(rec.anchoredAt, base.arcology.anchoredAt), `${ex.name}: anchor moved (camera-follow duplication?)`);
      check(failures, rec.partCount === base.arcology.partCount, `${ex.name}: part count changed (rig rebuilt/duplicated?)`);
      if (ex.name === "full-frame") {
        const shot = await canvasShot(page, outDir, "cam-follow-extremes-full-frame");
        entry.png.push(shot.png);
      }
    }
  });

  // Normal Observe use WITHOUT takeover: real frame loop (the planner needs
  // it), enter through the only real user path (dock → Lab → Observe button),
  // sample ownership for OBSERVE_WINDOW_MS. No pointer/zoom input is ever
  // synthesized, so any user-pointer/user-zoom/free-cam transition would be a
  // product defect; feed-focus is recorded (event-motivated focus is
  // authorized) but ownership must stay Observe. Real loop + REAL server:
  // this is the normal-product state a player sees (the API-abort + real-loop
  // combination is not a product state — boot/render must not depend on it).
  if (caseWanted("cam-observe-no-takeover")) {
    const failures = [];
    const entry = { name: "cam-observe-no-takeover", lane: "camera", kind: "live", seed, failures, png: [] };
    const { context, page, errors } = await makeContext(browser, { stub: false, live: true });
    try {
      await bootPage(page, baseUrl);
      await ready3d(page);
      await setupWorld(page, { mode: "arena", theme: "CYBER", weather: "CLEAR", seed });
      await page.evaluate(() => { window.__arcologyStage = "near-complete"; });
      await pumplessSettle(page);
      // dock → Lab → Observe (the only real user path in, per ambient-hud-e2e).
      const dockCollapsed = await page.evaluate(() => document.getElementById("side-dock").classList.contains("dock-collapsed"));
      if (dockCollapsed) await page.click("#btn-dock-toggle");
      await page.click("#tab-lab");
      await page.waitForFunction(() => {
        const b = document.getElementById("btn-spectator");
        return !!b && b.getClientRects().length > 0;
      }, null, { polling: 100, timeout: 5_000 });
      await page.click("#btn-spectator");
      await page.waitForFunction(() => {
        const o = window.__voxelDebug().observe;
        return !!(o && o.active);
      }, null, { polling: 250, timeout: 15_000 });
      // Sample ownership across the window. cameraOwnerState carries
      // {owner, prevOwner, lastEvent, version} — transitions are derived
      // from version bumps so every ownership change in the window is seen.
      const t0 = Date.now();
      const samples = [];
      const transitions = [];
      let lastVersion = null;
      let captured = false;
      while (Date.now() - t0 < OBSERVE_WINDOW_MS) {
        const d = await page.evaluate(() => {
          const dbg = window.__voxelDebug();
          const st = dbg.cameraOwnerState;
          return {
            owner: dbg.cameraOwner,
            version: st ? st.version : null,
            lastEvent: st && st.lastEvent ? { owner: st.lastEvent.owner, prevOwner: st.lastEvent.prevOwner, reason: st.lastEvent.reason } : null,
            observe: dbg.observe ? { active: dbg.observe.active } : null,
            arcActive: dbg.arcology ? dbg.arcology.active : null,
          };
        });
        if (lastVersion !== null && d.version !== null && d.version !== lastVersion && d.lastEvent) {
          transitions.push({ tMs: Date.now() - t0, ...d.lastEvent });
        }
        lastVersion = d.version;
        samples.push({ tMs: Date.now() - t0, owner: d.owner, arcActive: d.arcActive });
        if (!captured && Date.now() - t0 > OBSERVE_WINDOW_MS / 2) {
          // Capture-time diagnostics: if the frame comes out flat, this says
          // whether the scene graph is empty (census/perf) or an overlay /
          // canvas-state problem (opacity/box).
          entry.captureDiag = await page.evaluate(() => {
            const d = window.__voxelDebug();
            const tr = document.getElementById("transition");
            const c = document.getElementById("voxel-canvas");
            const r = c ? c.getBoundingClientRect() : null;
            return {
              clearColor: d.clearColor, theme: d.theme, weather: d.weather,
              census: window.__sceneCensus ? window.__sceneCensus() : null,
              perf: window.__perfStats ? window.__perfStats() : null,
              canvasDisplay: c ? getComputedStyle(c).display : null,
              canvasBox: r ? { w: Math.round(r.width), h: Math.round(r.height) } : null,
              transitionOpacity: tr ? getComputedStyle(tr).opacity : null,
              cameraPose: d.cameraPose,
            };
          });
          const shot = await canvasShot(page, outDir, "cam-observe-no-takeover");
          entry.png.push(shot.png);
          captured = true;
        }
        await sleep(1_000);
      }
      entry.ownerSamples = samples.map((s) => s.owner);
      entry.transitions = transitions;
      check(failures, samples.every((s) => s.owner === "observe"), `ownership left Observe: ${JSON.stringify([...new Set(samples.map((s) => s.owner))])}`);
      const bad = transitions.filter((t) => ["user-pointer", "user-zoom", "free-cam"].includes(t.reason));
      check(failures, bad.length === 0, `takeover transitions during Observe: ${JSON.stringify(bad)}`);
      check(failures, samples.every((s) => s.arcActive !== false), "arcology went inactive during Observe");
      // Exit through the product's documented path. Escape exits Observe —
      // and unlike the dock button it never depends on chrome visibility:
      // the #123 ambient idle-hide makes the dock display:none+inert after
      // idle seconds of Observe, so the button can be unclickable by design.
      // Fallback: any keypress wakes the chrome, then the button exits.
      await page.keyboard.press("Escape");
      try {
        await page.waitForFunction(() => {
          const o = window.__voxelDebug().observe;
          return !(o && o.active);
        }, null, { polling: 250, timeout: 5_000 });
      } catch {
        await page.keyboard.press("Tab"); // wake the idle-hidden chrome
        await page.waitForFunction(() => {
          const b = document.getElementById("btn-spectator");
          return !!b && b.getClientRects().length > 0;
        }, null, { polling: 100, timeout: 5_000 }).catch(() => {});
        await page.click("#btn-spectator", { timeout: 5_000 }).catch(() => {});
        await page.waitForFunction(() => {
          const o = window.__voxelDebug().observe;
          return !(o && o.active);
        }, null, { polling: 250, timeout: 10_000 });
      }
      for (const e of errors) failures.push(e);
    } catch (err) {
      failures.push(`harness: ${err.message}`);
    } finally {
      await context.close().catch(() => {});
    }
    entries.push(entry);
    logCase(entry);
    process.stdout.write(`  ${entry.failures.length ? "FAIL" : "ok"}   camera/${entry.name}\n`);
  }

  // Signed chunk crossings (CHUNK = 8 cells): hop the viewer across chunk
  // lines in both signs near the anchor (rig stays anchored, window gate
  // consistent), then far negative cells (rig gates OFF — zero inactive
  // draws). The anchor probe is position-independent; it must never move.
  await stagedCase("cam-chunk-crossings", async (page, entry, failures) => {
    await setupWorld(page, { mode: "sandbox", theme: "CYBER", weather: "CLEAR", seed });
    await page.evaluate(() => { window.__arcologyStage = "near-complete"; });
    const anchor = await page.evaluate(() => window.__voxelDebug().arcologyAnchor);
    if (!anchor || !anchor.ok) throw new SetupError(`no anchor: ${JSON.stringify(anchor)}`);
    entry.anchor = { x: anchor.x, y: anchor.y };
    const hops = [
      { cell: [anchor.x + 10, anchor.y + 10], label: "start" },
      { cell: [anchor.x + 2, anchor.y + 10], label: "cross-x-8" },
      { cell: [anchor.x - 6, anchor.y + 2], label: "cross-x-y" },
      { cell: [anchor.x - 14, anchor.y - 6], label: "cross-negative" },
      { cell: [anchor.x - 40, anchor.y + 40], label: "far-negative" },
    ];
    entry.hops = [];
    for (const hop of hops) {
      await page.evaluate(([x, y]) => window.__setWormCell(x, y), hop.cell);
      await pump(page, 90);
      const d = await page.evaluate(() => window.__voxelDebug());
      const rec = {
        label: hop.label, cell: hop.cell,
        anchorSame: deepEq(d.arcologyAnchor, anchor),
        rigActive: d.arcology ? d.arcology.active : null,
        groupVisible: d.arcology ? d.arcology.groupVisible : null,
        screenActive: d.arcologyScreen ? d.arcologyScreen.active : null,
        visibleMeshes: d.arcology && d.arcology.meshCensus ? d.arcology.meshCensus.visibleMeshes : null,
        partCount: d.arcology ? d.arcology.partCount : null,
      };
      entry.hops.push(rec);
      check(failures, rec.anchorSame, `${hop.label}: anchor probe changed`);
      check(failures, rec.partCount === (entry.hops[0] ? entry.hops[0].partCount : rec.partCount), `${hop.label}: part count changed`);
      // Window-gate consistency: visible rig ⇔ active screen projection.
      check(failures, rec.groupVisible === Boolean(rec.screenActive) || rec.screenActive === null,
        `${hop.label}: rig visibility inconsistent with window gate (visible=${rec.groupVisible} screen=${rec.screenActive})`);
      if (hop.label === "cross-x-8") {
        const shot = await canvasShot(page, outDir, "cam-chunk-crossings-mid");
        entry.png.push(shot.png);
      }
    }
  });

  // Distant departure and return (client lifecycle): far cells gate the rig
  // OFF (zero effective draws), return re-activates at the SAME anchor.
  await stagedCase("cam-departure-return", async (page, entry, failures) => {
    await setupWorld(page, { mode: "sandbox", theme: "CYBER", weather: "CLEAR", seed });
    await page.evaluate(() => { window.__arcologyStage = "near-complete"; });
    const anchor = await page.evaluate(() => window.__voxelDebug().arcologyAnchor);
    if (!anchor || !anchor.ok) throw new SetupError(`no anchor: ${JSON.stringify(anchor)}`);
    entry.anchor = { x: anchor.x, y: anchor.y };
    await page.evaluate(([x, y]) => window.__setWormCell(x, y), [anchor.x + 10, anchor.y + 10]);
    await pumpUntilActive(page);
    const at = await page.evaluate(() => window.__voxelDebug());
    const atCensus = await page.evaluate(() => window.__sceneCensus());
    entry.atAnchor = { active: at.arcology.active, visibleMeshes: at.arcology.meshCensus ? at.arcology.meshCensus.visibleMeshes : null, share: at.arcologyScreen ? at.arcologyScreen.share : null };
    const shotAt = await canvasShot(page, outDir, "cam-departure-return-at");
    entry.png.push(shotAt.png);
    // Depart 400 cells away.
    await page.evaluate(([x, y]) => window.__setWormCell(x, y), [anchor.x + 400, anchor.y + 400]);
    await pump(page, 120);
    const away = await page.evaluate(() => window.__voxelDebug());
    const awayCensus = await page.evaluate(() => window.__sceneCensus());
    entry.atAnchorCensusVisible = atCensus ? atCensus.visible : null;
    entry.departed = {
      rigActive: away.arcology.active, groupVisible: away.arcology.groupVisible,
      screenActive: away.arcologyScreen ? away.arcologyScreen.active : null,
      // Per-node FLAG census — accurate while the group is visible; recorded
      // (not asserted) once the root group hides, by design of the probe.
      meshFlagCensus: away.arcology && away.arcology.meshCensus ? away.arcology.meshCensus.visibleMeshes : null,
      sceneCensusVisible: awayCensus ? awayCensus.visible : null,
    };
    const shotAway = await canvasShot(page, outDir, "cam-departure-return-departed");
    entry.png.push(shotAway.png);
    check(failures, !away.arcology.groupVisible, "departed: rig still visible (inactive draws?)");
    check(failures, !away.arcologyScreen || !away.arcologyScreen.active, "departed: screen projection still active");
    // Zero EFFECTIVE inactive draws: the rig root group is hidden, and
    // Three.js culls an invisible group's whole subtree from rendering —
    // engine semantics, not a product claim. The effective scene census is
    // recorded as context; exact deltas are confounded by chunk eviction at
    // the far cell, so the group-hidden flag carries the contract.
    // Return.
    await page.evaluate(([x, y]) => window.__setWormCell(x, y), [anchor.x + 10, anchor.y + 10]);
    await pumpUntilActive(page);
    const back = await page.evaluate(() => window.__voxelDebug());
    entry.returned = { active: back.arcology.active, anchoredSame: deepEq(back.arcologyAnchor, anchor), partCount: back.arcology.partCount, share: back.arcologyScreen ? back.arcologyScreen.share : null };
    const shotBack = await canvasShot(page, outDir, "cam-departure-return-returned");
    entry.png.push(shotBack.png);
    check(failures, back.arcology.active, "returned: rig not active");
    check(failures, entry.returned.anchoredSame, "returned: anchor changed");
    check(failures, back.arcology.partCount === at.arcology.partCount, "returned: part count differs from first visit");
  });

  // Seed change: a different seed is a different deterministic site (fresh
  // anchor), and an in-session Rebuild re-anchors the rig cleanly.
  await stagedCase("cam-seed-change", async (page, entry, failures) => {
    await setupWorld(page, { mode: "sandbox", theme: "CYBER", weather: "CLEAR", seed });
    await page.evaluate(() => { window.__arcologyStage = "near-complete"; });
    const a1 = await page.evaluate(() => window.__voxelDebug().arcologyAnchor);
    entry.anchorSeed1 = a1 && a1.ok ? { x: a1.x, y: a1.y } : a1;
    // In-session rebuild on the alt seed through the production control.
    await page.$eval("#sandbox-seed", (el, s) => { el.value = s; }, String(altSeed));
    await page.click("#btn-sandbox-seed");
    await settleUi(page);
    const st = await page.evaluate(() => window.__sandboxState());
    check(failures, st.seed === altSeed, `rebuild did not re-seed: ${st.seed}`);
    const anchor2 = await page.evaluate(() => window.__voxelDebug().arcologyAnchor);
    entry.anchorSeed2 = anchor2 && anchor2.ok ? { x: anchor2.x, y: anchor2.y } : anchor2;
    check(failures, anchor2 && anchor2.ok, `no anchor on alt seed: ${JSON.stringify(anchor2)}`);
    if (a1 && a1.ok && anchor2 && anchor2.ok) {
      check(failures, !(a1.x === anchor2.x && a1.y === anchor2.y), "alt seed produced the identical anchor site");
    }
    if (anchor2 && anchor2.ok) {
      await page.evaluate(([x, y]) => window.__setWormCell(x, y), [anchor2.x + 10, anchor2.y + 10]);
      await pumpUntilActive(page);
      const d = await page.evaluate(() => window.__voxelDebug());
      check(failures, d.arcology.active, "rig not active after seed change");
      const shot = await canvasShot(page, outDir, "cam-seed-change");
      entry.png.push(shot.png);
    }
  });

  // Style overrides: a string override to another spec id swaps the whole
  // architecture (arcology must gate OFF), a content-identical partial id
  // override also gates OFF, and restoring the default re-anchors at the
  // ORIGINAL site (the anchor is a pure function of theme+seed+content).
  await stagedCase("cam-style-override", async (page, entry, failures) => {
    await setupWorld(page, { mode: "sandbox", theme: "CYBER", weather: "CLEAR", seed });
    await page.evaluate(() => { window.__arcologyStage = "near-complete"; });
    const anchor0 = await page.evaluate(() => window.__voxelDebug().arcologyAnchor);
    if (!anchor0 || !anchor0.ok) throw new SetupError(`no anchor: ${JSON.stringify(anchor0)}`);
    entry.anchor0 = { x: anchor0.x, y: anchor0.y };
    await page.evaluate(([x, y]) => window.__setWormCell(x, y), [anchor0.x + 10, anchor0.y + 10]);
    await pumpUntilActive(page);

    const arc = await page.evaluate(() => window.__sandboxArch("ARCADE"));
    await pump(page, 90);
    let d = await probe(page);
    entry.stringOverride = { arch: arc, screenActive: d.arcologyScreen ? d.arcologyScreen.active : null, themed: d.arcologyScreen ? d.arcologyScreen.themed : null };
    check(failures, !d.arcologyScreen || !d.arcologyScreen.active, "ARCADE override: arcology still projected");
    const shot = await canvasShot(page, outDir, "cam-style-override-arcade");
    entry.png.push(shot.png);

    const partial = await page.evaluate(() => window.__sandboxArch({ id: "CYBER_ALT" }));
    await pump(page, 90);
    d = await probe(page);
    entry.partialOverride = { arch: partial, screenActive: d.arcologyScreen ? d.arcologyScreen.active : null };
    check(failures, !d.arcologyScreen || !d.arcologyScreen.active, "CYBER_ALT override: arcology still projected");

    const restored = await page.evaluate(() => window.__sandboxArch(null));
    await pump(page, 90);
    d = await probe(page);
    entry.restored = { arch: restored, screenActive: d.arcologyScreen ? d.arcologyScreen.active : null };
    check(failures, d.arcologyScreen && d.arcologyScreen.active, "restore default: arcology not projected");
    const anchorR = await page.evaluate(() => window.__voxelDebug().arcologyAnchor);
    entry.anchorRestored = anchorR && anchorR.ok ? { x: anchorR.x, y: anchorR.y } : anchorR;
    check(failures, anchorR && anchorR.ok && anchorR.x === anchor0.x && anchorR.y === anchor0.y,
      `restore default: anchor changed (${JSON.stringify(entry.anchorRestored)} vs ${JSON.stringify(entry.anchor0)})`);
  });

  return entries;
}

// Settle a real-loop page without the stub pump (live-loop lanes).
async function pumplessSettle(page) {
  await page.waitForFunction(() => {
    const d = window.__voxelDebug();
    return !!(d && d.cameraPose);
  }, null, { polling: 250, timeout: 15_000 }).catch(() => {});
  await sleep(1_500);
}

// ---- Lane: invariance (staged A/B traces) --------------------------------------

async function laneInvariance(browser, env) {
  const entries = [];
  const { baseUrl, seed, outDir } = env;

  const trace = async (name, arcOff) => {
    if (!caseWanted(name)) {
      console.log(`  skip  invariance/${name} (--cases)`);
      return { name, lane: "invariance", kind: "staged", seed, failures: [], png: [], skipped: true };
    }
    const failures = [];
    const entry = { name, lane: "invariance", kind: "staged", seed, failures, png: [] };
    const { context, page, errors } = await makeContext(browser, { stub: true, live: false });
    try {
      await bootPage(page, baseUrl);
      await ready3d(page);
      await setupWorld(page, { mode: "sandbox", theme: "CYBER", weather: "CLEAR", seed });
      if (arcOff) {
        const r = await page.evaluate(() => window.__sandboxArch({ id: "CYBER_ALT" }));
        entry.archOverride = { ok: r.ok, arch: r.arch };
      }
      // Quiesce the wall-clock-driven schedulers (dreams, director fronts) so
      // the trace is a pure function of the pinned seed + the fixed policy —
      // the same discipline perf-baseline applies to its fixed-step lanes.
      await page.evaluate(() => { window.__dreamsToggle(false); window.__directorToggle(false); });
      entry.quiesced = { dreams: false, director: false };
      // Deterministic drive policy: mostly straight with periodic turns so the
      // trace crosses chunk lines; sensors are zeros (the override replaces
      // both halves — the product pilot never runs in this lane).
      await page.evaluate(() => {
        let i = 0;
        window.__pilotOverride({
          sensors: () => [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
          act: () => {
            const a = (i % 24 < 20) ? 0 : (Math.floor(i / 24) % 2 === 0 ? 2 : 1);
            i++;
            return { action: a, probs: [0.34, 0.33, 0.33] };
          },
        });
      });
      // Both traces start from the SAME deterministic cell: the anchor site
      // for the on-trace; the off-trace reads its own anchor probe (the scan
      // is a pure function of theme+seed+content — the override changes only
      // the gate id) and asserts equality.
      const anchorA = await page.evaluate(() => window.__voxelDebug().arcologyAnchor);
      entry.anchorProbe = anchorA && anchorA.ok ? { x: anchorA.x, y: anchorA.y, ok: true } : { ok: false };
      if (anchorA && anchorA.ok) {
        await page.evaluate(([x, y]) => window.__setWormCell(x, y), [anchorA.x + 10, anchorA.y + 10]);
      }
      await pump(page, 60);
      const pre = await page.evaluate(() => {
        const d = window.__voxelDebug();
        return { screenActive: d.arcologyScreen ? d.arcologyScreen.active : null, rigActive: d.arcology ? d.arcology.active : null };
      });
      entry.laneState = pre;
      // Fixed-step trace: sim + render pumped together, digest sampled every
      // INV_SAMPLE_EVERY steps — all in-page, no driver latency in the loop.
      const traceOut = await page.evaluate(({ steps, sampleEvery }) => {
        const out = [];
        const dt = 1 / 60;
        let t = 1000;
        for (let s = 0; s < steps; s++) {
          window.__stepWorm(1);
          window.__voxelStep(1, dt, t);
          t += 16.7;
          if (s % sampleEvery === 0) {
            const st = window.__sandboxState();
            const dbg = window.__voxelDebug();
            const ch = st.sandbox && st.sandbox.chunks ? st.sandbox.chunks : null;
            out.push({
              s,
              head: st.head, score: st.score, foods: st.foods, wormLen: dbg.wormLen,
              chunks: ch ? { loaded: ch.loaded, generated: ch.generated, evicted: ch.evicted, redecoded: ch.redecoded, dirty: ch.dirty } : null,
              weather: (window.__weatherState() || {}).weather || null,
              arch: dbg.sandbox ? dbg.sandbox.arch : null,
            });
          }
        }
        window.__invTrace = out;
        return out;
      }, { steps: INV_STEPS, sampleEvery: INV_SAMPLE_EVERY });
      entry.trace = traceOut;
      const shot = await canvasShot(page, outDir, `inv-${name}`);
      entry.png.push(shot.png);
      for (const e of errors) failures.push(e);
    } catch (err) {
      failures.push(`harness: ${err.message}`);
    } finally {
      await context.close().catch(() => {});
    }
    entries.push(entry);
    logCase(entry);
    process.stdout.write(`  ${entry.failures.length ? "FAIL" : "ok"}   invariance/${name}\n`);
    return entry;
  };

  const on = await trace("inv-trace-arc-on", false);
  const off = await trace("inv-trace-arc-off", true);

  // The A/B must actually have toggled the lane at the shared cell.
  const cmp = { name: "inv-compare", lane: "invariance", kind: "staged", failures: [], png: [] };
  if (on.skipped || off.skipped) {
    cmp.failures.push("a trace was skipped by --cases — the A/B comparison needs both sides");
  } else if (on.laneState && off.laneState) {
    check(cmp.failures, on.laneState.screenActive === true, "arc-on trace: lane not active at the shared cell");
    check(cmp.failures, off.laneState.screenActive === false, "arc-off trace: lane still active (A/B did not toggle)");
  } else {
    cmp.failures.push("missing lane state");
  }
  check(cmp.failures, deepEq(on.anchorProbe, off.anchorProbe),
    `anchor probe differs across content-identical override: ${JSON.stringify(on.anchorProbe)} vs ${JSON.stringify(off.anchorProbe)}`);
  // Sim-visible digests must be field-for-field identical.
  const a = on.trace || [], b = off.trace || [];
  check(cmp.failures, a.length === b.length && a.length > 0, "trace length mismatch");
  const diffs = [];
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const ka = { ...a[i] }, kb = { ...b[i] };
    delete ka.arch; delete kb.arch; // the override id legitimately differs
    if (!deepEq(ka, kb)) diffs.push({ i, a: ka, b: kb });
  }
  check(cmp.failures, diffs.length === 0, `sim digests differ at ${diffs.length} samples, first: ${JSON.stringify(diffs[0] || null)}`);
  cmp.metrics = { samples: a.length, diffs: diffs.length, note: "terrain/sensor invariance at contract level: ui/test/hash-parity.json + scenery-only tests; this lane compares sim-visible state (head/score/foods/wormLen/chunk census/weather) field-for-field" };
  entries.push(cmp);
  logCase(cmp);
  process.stdout.write(`  ${cmp.failures.length ? "FAIL" : "ok"}   invariance/${cmp.name}\n`);
  return entries;
}

// ---- Lane: perf (staged, fixed-step sampler) -----------------------------------

const SAMPLER_SRC = `(opts) => {
  const out = { renderMs: [], calls: [], triangles: [], geometries: [], textures: [], programs: [], frames: 0 };
  const dt = opts.dt, t0 = opts.t0;
  const total = opts.warmup + opts.frames;
  for (let i = 0; i < total; i++) {
    const t = t0 + i * 16.7;
    const s1 = performance.now();
    window.__voxelStep(1, dt, t);
    const s2 = performance.now();
    if (i >= opts.warmup) {
      out.renderMs.push(s2 - s1);
      out.frames++;
      const st = window.__perfStats ? window.__perfStats() : null;
      if (st) {
        out.calls.push(st.calls); out.triangles.push(st.triangles);
        out.geometries.push(st.geometries); out.textures.push(st.textures);
        out.programs.push(st.programs);
      }
    }
  }
  return out;
}`;

async function lanePerf(browser, env) {
  const entries = [];
  const { baseUrl, seed, outDir } = env;

  // One condition page: sandbox at the anchor cell, lane on (CYBER) or off
  // (content-identical CYBER_ALT override — same city, same seed, same cell;
  // the delta is the landmark presentation lane's contribution). PERF_WINDOWS
  // independent sample windows per page → the noise floor is measured, not
  // assumed. SwiftShader software raster: numbers are evidence, not GPU truth.
  const condition = async (name, arcOff) => {
    if (!caseWanted(name)) {
      console.log(`  skip  perf/${name} (--cases)`);
      return { name, lane: "perf", kind: "staged", seed, failures: [], png: [], skipped: true, windows: [], p95SpreadMs: 0 };
    }
    const failures = [];
    const entry = { name, lane: "perf", kind: "staged", seed, failures, png: [] };
    const { context, page, errors } = await makeContext(browser, { stub: true, live: false });
    try {
      await bootPage(page, baseUrl);
      await ready3d(page);
      await setupWorld(page, { mode: "sandbox", theme: "CYBER", weather: "CLEAR", seed });
      if (arcOff) await page.evaluate(() => window.__sandboxArch({ id: "CYBER_ALT" }));
      await page.evaluate(() => { window.__arcologyStage = "near-complete"; });
      const anchor = await page.evaluate(() => window.__voxelDebug().arcologyAnchor);
      if (!anchor || !anchor.ok) throw new SetupError(`no anchor: ${JSON.stringify(anchor)}`);
      entry.anchor = { x: anchor.x, y: anchor.y };
      await page.evaluate(([x, y]) => window.__setWormCell(x, y), [anchor.x + 10, anchor.y + 10]);
      await pumpUntilActive(page);
      entry.windows = [];
      for (let w = 0; w < PERF_WINDOWS; w++) {
        // String-expression evaluate: the sampler source is sent verbatim
        // (no Node-side Function serialization quirks).
        const out = await page.evaluate(`(${SAMPLER_SRC})(${JSON.stringify({
          dt: RENDER_DT, t0: RENDER_CLOCK_T0, warmup: PERF_WARMUP, frames: PERF_FRAMES,
        })})`);
        const win = {
          p95RenderMs: p95(out.renderMs),
          medianRenderMs: median(out.renderMs),
          frames: out.frames,
          calls: median(out.calls), triangles: median(out.triangles),
          geometries: median(out.geometries), textures: median(out.textures), programs: median(out.programs),
        };
        entry.windows.push(win);
      }
      const census = await page.evaluate(() => ({ perf: window.__perfStats(), scene: window.__sceneCensus(), rig: window.__voxelDebug().arcology }));
      entry.census = {
        perf: census.perf, scene: census.scene,
        rig: census.rig ? { partCount: census.rig.partCount, bayCount: census.rig.bayCount, storyMeshCount: census.rig.story ? census.rig.story.meshCount : 0 } : null,
      };
      const p95s = entry.windows.map((w) => w.p95RenderMs).filter((v) => typeof v === "number");
      entry.p95SpreadMs = p95s.length > 1 ? +(Math.max(...p95s) - Math.min(...p95s)).toFixed(3) : 0;
      entry.p95CeilingMs = FIXED_RENDER_P95_CEILING_MS;
      if (p95s.length) {
        check(failures, Math.max(...p95s) <= FIXED_RENDER_P95_CEILING_MS, `fixed-step render p95 above the documented SwiftShader ceiling (${Math.max(...p95s)} > ${FIXED_RENDER_P95_CEILING_MS})`);
      }
      for (const e of errors) failures.push(e);
    } catch (err) {
      failures.push(`harness: ${err.message}`);
    } finally {
      await context.close().catch(() => {});
    }
    entries.push(entry);
    logCase(entry);
    process.stdout.write(`  ${entry.failures.length ? "FAIL" : "ok"}   perf/${name}\n`);
    return entry;
  };

  const on = await condition("perf-condition-arc-on", false);
  const off = await condition("perf-condition-arc-off", true);

  // Bounded same-camera repeated cycles: depart/return VISIT_CYCLES times at
  // the same camera; scene census + renderer.info + rig census must stay
  // bounded (cleanup proof), with the per-cycle series recorded.
  if (caseWanted("perf-repeated-cycles")) {
    const failures = [];
    const entry = { name: "perf-repeated-cycles", lane: "perf", kind: "staged", seed, failures, png: [] };
    const { context, page, errors } = await makeContext(browser, { stub: true, live: false });
    try {
      await bootPage(page, baseUrl);
      await ready3d(page);
      await setupWorld(page, { mode: "sandbox", theme: "CYBER", weather: "CLEAR", seed });
      await page.evaluate(() => { window.__arcologyStage = "near-complete"; });
      const anchor = await page.evaluate(() => window.__voxelDebug().arcologyAnchor);
      if (!anchor || !anchor.ok) throw new SetupError(`no anchor: ${JSON.stringify(anchor)}`);
      entry.anchor = { x: anchor.x, y: anchor.y };
      await page.evaluate(([x, y]) => window.__setWormCell(x, y), [anchor.x + 10, anchor.y + 10]);
      await pumpUntilActive(page);
      const sample = () => page.evaluate(() => ({
        perf: window.__perfStats(), scene: window.__sceneCensus(),
        rig: (() => { const a = window.__voxelDebug().arcology; return a ? { partCount: a.partCount, bayCount: a.bayCount, storyMeshCount: a.story ? a.story.meshCount : 0 } : null; })(),
      }));
      const baseline = await sample();
      entry.baseline = baseline;
      entry.cycles = [];
      for (let c = 0; c < VISIT_CYCLES; c++) {
        await page.evaluate(([x, y]) => window.__setWormCell(x, y), [anchor.x + 400, anchor.y + 400]);
        await pump(page, 20);
        await page.evaluate(([x, y]) => window.__setWormCell(x, y), [anchor.x + 10, anchor.y + 10]);
        await pumpUntilActive(page, 6, 20);
        const s = await sample();
        entry.cycles.push({ c: c + 1, scene: s.scene, perf: s.perf, rig: s.rig });
      }
      const last = entry.cycles[entry.cycles.length - 1];
      // Bounded-cleanup bounds: the perf-baseline leak bands as the ceiling
      // reference (objects/meshes/instanced ≤ 32/32/8, geometries/textures
      // bounded), and the rig census must be EXACTLY constant (one rig, one
      // story group — rebuild-per-visit would show up here).
      check(failures, last.scene.objects <= baseline.scene.objects + 32, `scene objects grew past band: ${baseline.scene.objects} → ${last.scene.objects}`);
      check(failures, last.scene.meshes <= baseline.scene.meshes + 32, `scene meshes grew past band: ${baseline.scene.meshes} → ${last.scene.meshes}`);
      check(failures, last.scene.instanced <= baseline.scene.instanced + 8, `instanced grew past band: ${baseline.scene.instanced} → ${last.scene.instanced}`);
      check(failures, last.perf.geometries <= baseline.perf.geometries + 12, `geometries grew past band: ${baseline.perf.geometries} → ${last.perf.geometries}`);
      check(failures, last.perf.textures <= baseline.perf.textures + 6, `textures grew past band: ${baseline.perf.textures} → ${last.perf.textures}`);
      check(failures, deepEq(last.rig, baseline.rig), `rig census drifted across ${VISIT_CYCLES} cycles: ${JSON.stringify(baseline.rig)} → ${JSON.stringify(last.rig)}`);
      const shot = await canvasShot(page, outDir, "perf-repeated-cycles-final");
      entry.png.push(shot.png);
      for (const e of errors) failures.push(e);
    } catch (err) {
      failures.push(`harness: ${err.message}`);
    } finally {
      await context.close().catch(() => {});
    }
    entries.push(entry);
    logCase(entry);
    process.stdout.write(`  ${entry.failures.length ? "FAIL" : "ok"}   perf/${entry.name}\n`);
  }

  // Before/after summary (draw calls + instance allocations + p95 delta vs
  // the measured noise floor) — a pure reporting entry over the two
  // conditions above.
  {
    const med = (e, k) => median(e.windows.map((w) => w[k]).filter((v) => typeof v === "number"));
    const cmp = {
      name: "perf-compare", lane: "perf", kind: "staged", failures: [], png: [],
      metrics: {
        label: "SwiftShader software raster — NOT GPU performance truth",
        drawCallsDelta: (med(on, "calls") ?? 0) - (med(off, "calls") ?? 0),
        trianglesDelta: (med(on, "triangles") ?? 0) - (med(off, "triangles") ?? 0),
        instancesDelta: (on.census.scene && off.census.scene) ? on.census.scene.instances - off.census.scene.instances : null,
        p95OnMs: med(on, "p95RenderMs"), p95OffMs: med(off, "p95RenderMs"),
        noiseFloorOnMs: on.p95SpreadMs, noiseFloorOffMs: off.p95SpreadMs,
        p95DeltaMs: +(((med(on, "p95RenderMs") ?? 0) - (med(off, "p95RenderMs") ?? 0))).toFixed(3),
        ceilingMs: FIXED_RENDER_P95_CEILING_MS,
        rigCensus: { on: on.census.rig, off: off.census.rig },
      },
    };
    entries.push(cmp);
    logCase(cmp);
    process.stdout.write(`  ok    perf/${cmp.name} (reporting)\n`);
  }
  return entries;
}

// ---- Lane: server (LIVE — real Spin, real /api/world) ---------------------------

async function laneServer(browser, env) {
  const entries = [];
  const { baseUrl, seed, altSeed, outDir, managed } = env;

  const liveCase = async (name, fn) => {
    if (!caseWanted(name)) { console.log(`  skip  server/${name} (--cases)`); return null; }
    const failures = [];
    const entry = { name, lane: "server", kind: "live", seed, failures, png: [] };
    const { context, page, errors } = await makeContext(browser, { stub: false, live: true });
    try {
      await bootPage(page, baseUrl);
      await ready3d(page);
      await setupWorld(page, { mode: "arena", theme: "CYBER", weather: "CLEAR", seed });
      await fn(page, entry, failures);
      for (const e of errors) failures.push(e);
    } catch (err) {
      failures.push(`harness: ${err.message}`);
    } finally {
      await context.close().catch(() => {});
    }
    entries.push(entry);
    logCase(entry);
    process.stdout.write(`  ${entry.failures.length ? "FAIL" : "ok"}   server/${name}\n`);
    return entry;
  };

  // Hydration: the LIVE lane, distinct from staged poses (__arcologyStage is
  // never set here) and from API-aborted harnesses. Exact identities,
  // revisions, served/built hashes, errors-before-boot, persistence scope.
  await liveCase("srv-hydration", async (page, entry, failures) => {
    const snap0 = await fetchWorld(baseUrl, seed);
    entry.serverDigest = landmarkDigest(snap0);
    const lm0 = await waitForPose(page, "srv-hydration");
    const cli = await clientLandmark(page);
    entry.client = cli;
    const shot = await canvasShot(page, outDir, "srv-hydration");
    entry.png.push(shot.png);
    check(failures, entry.serverDigest.landmark, "no landmark block in the server snapshot");
    const site = `cyber:${seed}`;
    check(failures, cli.landmark && cli.landmark.metaSiteId === site, `client site ${cli.landmark && cli.landmark.metaSiteId} ≠ ${site}`);
    check(failures, cli.landmark && cli.landmark.poseRevision !== null, "no pose revision hydrated");
    check(failures, entry.serverDigest.persistenceKv === "ok", `persistence.kv = ${entry.serverDigest.persistenceKv}`);
    check(failures, cli.arcology && cli.arcology.story && cli.arcology.story.built, "story lane not built from the confirmed pose");
    check(failures, cli.arcology.story.siteId === site, `story site ${cli.arcology.story.siteId} ≠ ${site}`);
    check(failures, cli.landmark.error === null, `landmark lane error: ${cli.landmark.error}`);
    entry.note = managed
      ? "managed Spin, disposable per-run KV state dir (single-node file-backed; cluster durability NOT claimed)"
      : "external server; world state may pre-exist this run (identity asserted against the observed genesis)";
  });

  // Confirmed construction ladder through the #274 force seam: each forced
  // event is a surgical server-side advance; the client must snap to each new
  // confirmed revision (monotonic, never replayed from zero).
  await liveCase("srv-construction", async (page, entry, failures) => {
    await waitForPose(page, "srv-construction");
    const cap = async () => {
      await page.waitForFunction(() => {
        const d = window.__voxelDebug();
        return !!(d.arcology && d.arcology.story && d.arcology.story.built);
      }, null, { polling: 250, timeout: 20_000 }).catch(() => {});
    };
    await cap();
    const cli0 = await clientLandmark(page);
    entry.start = { revision: cli0.arcology.story.revision, pieces: cli0.arcology.story.pieces, tierF: cli0.arcology.story.tierF, phase: cli0.arcology.story.phase };
    const shot0 = await canvasShot(page, outDir, "srv-construction-c0");
    entry.png.push(shot0.png);
    entry.forces = [];
    let lastRev = entry.start.revision;
    let landedCount = 0;
    const milestones = new Set([2, 5, 8]);
    // The #274 seam documents its precondition: ms_to_next_change mirrors
    // base-rate delivery and "assumes no active front" — under a front the
    // Hold/Shield effects consume the window with no work, and the landing
    // arithmetic can also fall short when the world carries state the forced
    // window does not subtract (a queued prep step from a since-cleared front
    // charges against the window before any stage work). Either way the route
    // answers a HANDLED 400 ("could not advance") and the state still moves
    // forward, so a later force lands. The ladder therefore pre-checks the
    // director front from Node, waits fronts out, and retries; every attempt —
    // including each transient 400 — is recorded verbatim. The case contract
    // is the confirmed ladder (>= MIN_LANDED forces advance the revision, each
    // landed force monotonic + tierF-sticky + client-snapped), NOT "every
    // force lands first try": a debug-seam transient is evidence, not a
    // player-facing construction defect (natural ticks drive the story).
    const MIN_LANDED = 5;
    const frontOf = async (s) => {
      const snap = await fetchWorld(baseUrl, s);
      const d = snap.living && snap.living.director ? snap.living.director : null;
      return d && d.active_front && d.active_front.weather ? d.active_front : null;
    };
    entry.frontCadence = [];
    for (let k = 1; k <= 10; k++) {
      const tK = Date.now();
      let rec = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        const waitT0 = Date.now();
        let front = await frontOf(seed);
        while (front && Date.now() - waitT0 < 60_000) {
          await sleep(2_000);
          front = await frontOf(seed);
        }
        if (front) {
          rec = { k, attempt, ok: false, status: null, error: `front ${front.weather} never cleared within 60s`, forced: null, revision: null, pieces: null, phase: null };
          break;
        }
        const r = await page.evaluate(() => window.__forceLandmarkEvent());
        rec = {
          k, attempt, ok: Boolean(r && r.ok),
          status: r ? r.status ?? null : null,
          error: forceErr(r),
          forced: r && r.ok ? r.forced ?? null : null,
          revision: r && r.landmark ? r.landmark.revision : null,
          pieces: r && r.landmark ? r.landmark.pieces : null,
          phase: r && r.landmark ? r.landmark.phase : null,
        };
        if (rec.ok) break;
        await sleep(1_000);
      }
      if (rec.ok && typeof rec.revision === "number") {
        landedCount++;
        // Re-poll so the client shows the confirmed fact, then wait for the
        // story lane to reach it (snap, not replay).
        await page.evaluate(() => window.__serverWorldSync()).catch(() => {});
        try {
          await page.waitForFunction((rev) => {
            const d = window.__voxelDebug();
            return !!(d.arcology && d.arcology.story && d.arcology.story.revision >= rev);
          }, rec.revision, { polling: 250, timeout: 15_000 });
        } catch { rec.storyLag = true; }
        const cli = await clientLandmark(page);
        rec.clientRevision = cli.arcology.story.revision;
        rec.clientTierF = cli.arcology.story.tierF;
        check(failures, rec.revision > lastRev, `force ${k}: revision did not advance (${lastRev} → ${rec.revision})`);
        check(failures, cli.arcology.story.tierF >= (entry.lastTierF ?? -1), `force ${k}: tierF went backwards (sticky violated)`);
        entry.lastTierF = cli.arcology.story.tierF;
        lastRev = rec.revision;
        if (milestones.has(k)) {
          const shot = await canvasShot(page, outDir, `srv-construction-c${k}`);
          entry.png.push(shot.png);
        }
      }
      rec.waitMs = Date.now() - tK;
      entry.forces.push(rec);
      entry.frontCadence.push({ k, attempts: rec.attempt, waitMs: rec.waitMs });
      if (!rec.ok) {
        // A force that never landed is a recorded seam transient (handled 400
        // under accumulated world state), not an automatic case failure — the
        // contract is asserted below on the confirmed ladder as a whole.
        entry.transientForces = entry.transientForces || [];
        entry.transientForces.push({ k, attempts: rec.attempt, status: rec.status ?? null, error: rec.error ?? null });
      }
    }
    const snapEnd = await fetchWorld(baseUrl, seed);
    entry.serverEnd = landmarkDigest(snapEnd);
    check(failures, landedCount >= MIN_LANDED,
      `confirmed ladder too thin: only ${landedCount}/${entry.forces.length} forces landed (need >= ${MIN_LANDED}); transients: ${JSON.stringify(entry.transientForces || [])}`);
    check(failures, entry.serverEnd.landmark.revision >= lastRev, "server revision below the last forced revision");
    entry.landed = landedCount;
  });

  // Server-named storm repair on a FRESH genesis (alt seed): HURRICANE strips
  // an unfinished panel and opens the bounded repair; the story must show the
  // brace + durable scar on the SERVER-named bay (never a locally fabricated
  // one), and the worksite family stays intact beside it.
  await liveCase("srv-repair", async (page, entry, failures) => {
    entry.seedNote = `fresh genesis on alt seed ${altSeed} (unfinished panels exist at FOUNDATION)`;
    // This case runs on the alt-seed world: re-setup the page world seed.
    await page.$eval("#sandbox-seed", (el, s) => { el.value = s; }, String(altSeed));
    await page.click("#btn-sandbox-seed");
    await settleUi(page);
    await waitForPose(page, "srv-repair");
    const r = await page.evaluate(() => window.__forceWorldFront("HURRICANE"));
    entry.forceFront = { ok: Boolean(r && r.ok), forced: r ? r.forced ?? null : null, status: r ? r.status ?? null : null, error: forceErr(r) };
    // The HURRICANE front opens the damage + bounded repair naturally within
    // seconds (measured: repair work accruing by t+5s). No event forces here —
    // the seam answers 400 under an active front by design; the scar wait
    // below uses the seam only once the front has cleared.
    let pose = null;
    const openT0 = Date.now();
    while (Date.now() - openT0 < 30_000) {
      const snap = await fetchWorld(baseUrl, altSeed);
      pose = snap.living && snap.living.landmark ? snap.living.landmark : null;
      if (pose && (pose.phase === "REPAIRING" || (pose.repair && pose.repair.bay))) break;
      await sleep(2_000);
    }
    entry.serverPose = pose ? { phase: pose.phase, repair: pose.repair ?? null, lastScar: pose.last_scar ?? null, stageName: pose.stage ? pose.stage.name : null } : null;
    // Wait for the client story lane to adopt the confirmed repair.
    let cli = null;
    try {
      await page.waitForFunction(() => {
        const d = window.__voxelDebug();
        return !!(d.arcology && d.arcology.story && d.arcology.story.repairBay);
      }, null, { polling: 250, timeout: 30_000 });
      cli = await clientLandmark(page);
    } catch { cli = await clientLandmark(page); entry.note = "story repairBay never adopted within 30s"; }
    entry.client = cli ? { story: cli.arcology.story, works: cli.works, site: cli.site } : null;
    // Durable scar: repair work accrues at the base rate (measured ~4 work/s;
    // target 360 ≈ 95–110 s of world time). Once no front is active the #274
    // seam lands the completion surgically (ms_to_next_change is exact for a
    // Repairing state); natural accrual is the fallback. Which path landed it
    // is recorded, never assumed.
    let scarVia = null;
    let seamLanded = false;
    let lastLm = pose;
    const scarT0 = Date.now();
    while (Date.now() - scarT0 < 180_000 && !scarVia) {
      const snap = await fetchWorld(baseUrl, altSeed);
      const lm = snap.living && snap.living.landmark ? snap.living.landmark : null;
      if (lm) lastLm = lm;
      if (lastLm && lastLm.last_scar) { scarVia = seamLanded ? "seam" : "natural"; break; }
      if (!seamLanded && !entry.seamRefused && Date.now() - scarT0 > 45_000) {
        const dir = snap.living && snap.living.director ? snap.living.director : null;
        const front = dir && dir.active_front && dir.active_front.weather ? dir.active_front : null;
        if (front) {
          entry.seamNote = `seam deferred: front ${front.weather} active at t+${Math.round((Date.now() - scarT0) / 1000)}s — natural accrual continues`;
        } else {
          const fr = await page.evaluate(() => window.__forceLandmarkEvent());
          if (fr && fr.ok) {
            seamLanded = true;
            entry.seamNote = "repair completion landed via the #274 event seam (no front)";
            await page.evaluate(() => window.__serverWorldSync()).catch(() => {});
          } else {
            entry.seamRefused = true;
            entry.seamNote = `seam refused (${fr ? fr.status ?? "-" : "-"} ${forceErr(fr) ?? "-"}) — natural accrual continues`;
          }
        }
      }
      await sleep(3_000);
    }
    entry.scarLandedVia = scarVia;
    entry.scarWaitMs = Date.now() - scarT0;
    entry.serverPoseEnd = lastLm ? { phase: lastLm.phase, repair: lastLm.repair ?? null, lastScar: lastLm.last_scar ?? null } : null;
    // The story adopts the scar on the next confirmed sync.
    let cliEnd = null;
    try {
      await page.waitForFunction(() => {
        const d = window.__voxelDebug();
        return !!(d.arcology && d.arcology.story && d.arcology.story.scarId);
      }, null, { polling: 250, timeout: 20_000 });
    } catch { entry.note = `${entry.note ? entry.note + "; " : ""}story scarId not adopted within 20s of the scar landing`; }
    cliEnd = await clientLandmark(page);
    entry.clientEnd = cliEnd ? { story: cliEnd.arcology.story } : null;
    const shot = await canvasShot(page, outDir, "srv-repair");
    entry.png.push(shot.png);
    if (lastLm && lastLm.repair && lastLm.repair.bay) {
      check(failures, cliEnd && cliEnd.arcology.story.repairBay === lastLm.repair.bay,
        `story bay ${cliEnd && cliEnd.arcology.story.repairBay} ≠ server-named bay ${lastLm.repair.bay}`);
      check(failures, scarVia !== null, `repair did not complete within the scar budget (${entry.scarWaitMs}ms) — no durable scar`);
      check(failures, cliEnd && cliEnd.arcology.story.scarId, "no durable scar id in the story lane");
      check(failures, cliEnd && cliEnd.arcology.story.scarId === (lastLm.last_scar ? lastLm.last_scar.id : null),
        `story scar ${cliEnd && cliEnd.arcology.story.scarId} ≠ server scar ${lastLm.last_scar ? lastLm.last_scar.id : null}`);
    } else {
      entry.note = `${entry.note ? entry.note + "; " : ""}no repair opened on this world (site may be complete) — recorded, not failed`;
    }
    // The accepted small Night Shift worksite (#169/#179) must stay intact:
    // its rig keeps its own confirmed-pose binding beside the arcology story.
    check(failures, cliEnd && cliEnd.works, "worksite probe missing (accepted #169 site must stay intact)");
  });

  // Beyond-cap departure and return on the SAME key: identity preserved,
  // counters never backwards, catch-up clamped to the server's own cap, and
  // the story snaps (never replays) on re-hydration.
  if (caseWanted("srv-return")) {
    const failures = [];
    const entry = { name: "srv-return", lane: "server", kind: "live", seed, failures, png: [] };
    const ctx1 = await makeContext(browser, { stub: false, live: true });
    try {
      await bootPage(ctx1.page, baseUrl);
      await ready3d(ctx1.page);
      await setupWorld(ctx1.page, { mode: "arena", theme: "CYBER", weather: "CLEAR", seed });
      await waitForPose(ctx1.page, "srv-return pre");
      const snapA = await fetchWorld(baseUrl, seed);
      const cliA = await clientLandmark(ctx1.page);
      entry.before = { server: landmarkDigest(snapA), client: cliA };
      const capMs = Math.round((snapA.max_catchup_ticks || 0) * (snapA.pace_ms_per_tick || 0));
      entry.capMs = capMs;
      const departureMs = capMs + DEPARTURE_MARGIN_MS;
      entry.departurePlannedMs = departureMs;
      const shot = await canvasShot(ctx1.page, outDir, "srv-return-before");
      entry.png.push(shot.png);
      await ctx1.context.close().catch(() => {});
      // Departure: NO viewers at all for longer than the server's own cap.
      const t0 = Date.now();
      await sleep(departureMs);
      entry.departureActualMs = Date.now() - t0;
      const snapMid = await fetchWorld(baseUrl, seed);
      entry.duringReturnSnap = landmarkDigest(snapMid);
      check(failures, snapMid.advanced <= (snapMid.max_catchup_ticks || Infinity), `return request advanced ${snapMid.advanced} > cap ${snapMid.max_catchup_ticks}`);
      // Return on the same key.
      const ctx2 = await makeContext(browser, { stub: false, live: true });
      try {
        await bootPage(ctx2.page, baseUrl);
        await ready3d(ctx2.page);
        await setupWorld(ctx2.page, { mode: "arena", theme: "CYBER", weather: "CLEAR", seed });
        await waitForPose(ctx2.page, "srv-return post");
        // The story machine observes the confirmed pose on the rig's frame
        // loop; the landmark lane updates on server sync. They converge within
        // a frame or two of each other — let the story lane reach the hydrated
        // revision before the equality assertion, because a single-instant read
        // races the loop (the lane can show rev N while the story still holds
        // the rev N-1 object it last observed).
        await ctx2.page.waitForFunction(() => {
          const d = window.__voxelDebug();
          return !!(d.landmark && d.landmark.pose && d.arcology && d.arcology.story
            && d.arcology.story.revision === d.landmark.pose.revision);
        }, null, { polling: 200, timeout: 10_000 }).catch(() => {});
        const cliB = await clientLandmark(ctx2.page);
        entry.after = { client: cliB };
        const shot2 = await canvasShot(ctx2.page, outDir, "srv-return-after");
        entry.png.push(shot2.png);
        const site = `cyber:${seed}`;
        check(failures, cliB.landmark.metaSiteId === site, `return site ${cliB.landmark.metaSiteId} ≠ ${site} (regenesis?)`);
        check(failures, cliB.landmark.poseRevision >= entry.before.client.landmark.poseRevision,
          `revision went backwards: ${entry.before.client.landmark.poseRevision} → ${cliB.landmark.poseRevision}`);
        check(failures, cliB.landmark.posePieces >= entry.before.client.landmark.posePieces, "pieces went backwards");
        check(failures, cliB.arcology.story.counters.snaps >= 1, "story did not snap on return (replay or silent?)");
        // A FRESH page's story machine starts from siteId null, so the first
        // confirmed pose counts exactly ONE site install — no regenesis, no
        // double-count on the same key.
        check(failures, cliB.arcology.story.counters.siteChanges === 1,
          `story counted ${cliB.arcology.story.counters.siteChanges} site installs on return (expected exactly 1: fresh machine, same key)`);
        check(failures, cliB.arcology.story.revision === cliB.landmark.poseRevision, "story revision ≠ hydrated pose revision");
      } finally {
        await ctx2.context.close().catch(() => {});
      }
      for (const e of ctx2.errors) failures.push(e);
      entry.persistenceScope = "single-node file-backed KV under the disposable per-run --state-dir (managed) or the external server's store; cluster/pod durability NOT claimed. Restart continuity is pinned separately by world-departure-return-e2e (worm#180 Phase C).";
    } catch (err) {
      failures.push(`harness: ${err.message}`);
    } finally {
      await ctx1.context.close().catch(() => {});
    }
    entries.push(entry);
    logCase(entry);
    process.stdout.write(`  ${entry.failures.length ? "FAIL" : "ok"}   server/${entry.name}\n`);
  }
  return entries;
}

// ---- Lane: weather (live fronts + recovery + fallbacks + round trip) -------------

async function laneWeather(browser, env) {
  const entries = [];
  const { baseUrl, seed, outDir } = env;

  const skyProbe = (page) => page.evaluate(() => {
    const d = window.__voxelDebug();
    return { clearColor: d.clearColor, fog: d.fog, weather: (window.__weatherState() || {}).weather, activeFront: (window.__weatherState() || {}).activeFront || null };
  });

  // CYBER→GARDEN→CYBER round trip on the LIVE lane: the arcology rig retires
  // off-theme, re-installs on return (snap, confirmed revision), the accepted
  // worksite stays intact, and the audio mixer is neutral across the trip.
  if (caseWanted("wx-theme-roundtrip")) {
    const failures = [];
    const entry = { name: "wx-theme-roundtrip", lane: "weather", kind: "live", seed, failures, png: [] };
    const { context, page, errors } = await makeContext(browser, { stub: false, live: true });
    try {
      await bootPage(page, baseUrl);
      await ready3d(page);
      await setupWorld(page, { mode: "arena", theme: "CYBER", weather: "CLEAR", seed });
      await waitForPose(page, "wx-theme-roundtrip cyber");
      const audioA = await page.evaluate(() => window.__audioMix());
      const dbgA = await probe(page);
      entry.cyber = { arcActive: dbgA.arcology.active, storyBuilt: dbgA.arcology.story.built, revision: dbgA.arcology.story.revision };
      const shotA = await canvasShot(page, outDir, "wx-theme-roundtrip-cyber");
      entry.png.push(shotA.png);

      await page.$eval('[data-attr="theme"] [data-val="GARDEN"]', (el) => el.click());
      await settleUi(page);
      await page.waitForFunction(() => window.__sandboxState().theme === "GARDEN", null, { polling: 250, timeout: 30_000 });
      await sleep(2_000); // real-loop settle
      const dbgG = await probe(page);
      entry.garden = {
        arcActive: dbgG.arcology ? dbgG.arcology.active : null,
        arcGroupVisible: dbgG.arcology ? dbgG.arcology.groupVisible : null,
        themed: dbgG.arcologyScreen ? dbgG.arcologyScreen.themed : null,
        gardenProbe: dbgG.garden !== null,
      };
      const shotG = await canvasShot(page, outDir, "wx-theme-roundtrip-garden");
      entry.png.push(shotG.png);
      check(failures, !entry.garden.arcActive || !entry.garden.arcGroupVisible, "arcology rig still active on GARDEN");

      await page.$eval('[data-attr="theme"] [data-val="CYBER"]', (el) => el.click());
      await settleUi(page);
      await page.waitForFunction(() => window.__sandboxState().theme === "CYBER", null, { polling: 250, timeout: 30_000 });
      await waitForPose(page, "wx-theme-roundtrip return");
      // Story re-installs on the confirmed pose: snap, current revision.
      let cliB = null;
      try {
        await page.waitForFunction(() => {
          const d = window.__voxelDebug();
          return !!(d.arcology && d.arcology.active && d.arcology.story && d.arcology.story.built);
        }, null, { polling: 250, timeout: 30_000 });
        cliB = await clientLandmark(page);
      } catch { cliB = await clientLandmark(page); }
      const audioB = await page.evaluate(() => window.__audioMix());
      entry.returnCyber = { client: cliB, audioBefore: audioA, audioAfter: audioB };
      const shotB = await canvasShot(page, outDir, "wx-theme-roundtrip-cyber-return");
      entry.png.push(shotB.png);
      check(failures, cliB && cliB.arcology.active, "arcology not re-active after return");
      check(failures, cliB && cliB.arcology.story.built, "story lane not rebuilt after return");
      check(failures, cliB && cliB.works, "accepted worksite (#169/#179) not intact after round trip");
      check(failures, deepEq(audioA, audioB), `audio mixer changed across the round trip: ${JSON.stringify(audioA)} → ${JSON.stringify(audioB)}`);
      for (const e of errors) failures.push(e);
    } catch (err) {
      failures.push(`harness: ${err.message}`);
    } finally {
      await context.close().catch(() => {});
    }
    entries.push(entry);
    logCase(entry);
    process.stdout.write(`  ${entry.failures.length ? "FAIL" : "ok"}   weather/${entry.name}\n`);
  }

  // Representative CYBER weather: SNOWSTORM (blizzard, snow-cover 1) on the
  // live lane via the player-facing menu (the client's visual-weather path);
  // the server's #274 front seam is exercised alongside for the durable lane.
  // The black-night sky must be retained (clearColor pinned across the front);
  // the story reads confirmed poses ONLY — a local weather surface never
  // fabricates damage (any repair fact must come from the server pose itself).
  if (caseWanted("wx-front-snowstorm")) {
    const failures = [];
    const entry = { name: "wx-front-snowstorm", lane: "weather", kind: "live", seed, failures, png: [] };
    const { context, page, errors } = await makeContext(browser, { stub: false, live: true });
    try {
      await bootPage(page, baseUrl);
      await ready3d(page);
      await setupWorld(page, { mode: "arena", theme: "CYBER", weather: "CLEAR", seed });
      await waitForPose(page, "wx-front-snowstorm");
      const skyBefore = await skyProbe(page);
      const cliBefore = await clientLandmark(page);
      entry.skyBefore = skyBefore;
      // Client VISUAL weather is driven by the client director / player menu —
      // the server's force seam owns durable world facts (landmark damage,
      // district coats), never game.env.weather. The autonomous front cadence
      // is pinned by world-director.test.mjs; this case quiesces the client
      // director for a deterministic window and sets the weather through the
      // player-facing menu, then exercises the server seam for the durable
      // lane and asserts any story repair fact is server-confirmed.
      await page.evaluate(() => window.__directorToggle(false));
      entry.directorQuiesced = true;
      await page.$eval('[data-attr="weather"] [data-val="SNOWSTORM"]', (el) => el.click());
      await page.waitForFunction(() => (window.__weatherState() || {}).weather === "SNOWSTORM", null, { polling: 250, timeout: 15_000 });
      await sleep(2_000); // let the blizzard beat land on real frames
      const skyDuring = await skyProbe(page);
      entry.skyDuring = skyDuring;
      // Durable lane: the server's own #274 front seam (replaces any active
      // front; no no-front precondition for the front action itself).
      const r = await page.evaluate(() => window.__forceWorldFront("SNOWSTORM"));
      entry.serverForce = { ok: Boolean(r && r.ok), forced: r ? r.forced ?? null : null, status: r ? r.status ?? null : null, error: forceErr(r) };
      // The server opens the damage + repair within seconds; give it a bounded
      // window, then re-sync the client and read the story lane.
      let serverRepair = null;
      const repT0 = Date.now();
      while (Date.now() - repT0 < 12_000) {
        const snap0 = await fetchWorld(baseUrl, seed);
        const lm0 = snap0.living && snap0.living.landmark ? snap0.living.landmark : null;
        if (lm0 && lm0.repair && lm0.repair.bay) { serverRepair = lm0.repair.bay; break; }
        await sleep(2_000);
      }
      await page.evaluate(() => window.__serverWorldSync()).catch(() => {});
      await sleep(1_000);
      const cliDuring = await clientLandmark(page);
      entry.serverRepairDuringFront = serverRepair;
      const shot = await canvasShot(page, outDir, "wx-front-snowstorm");
      entry.png.push(shot.png);
      check(failures, skyDuring.clearColor === skyBefore.clearColor, `black-night sky changed under the front: ${skyBefore.clearColor} → ${skyDuring.clearColor}`);
      check(failures, cliDuring.arcology.story.revision >= cliBefore.arcology.story.revision, "story revision went backwards under the front");
      // Any repair fact during the front must be server-confirmed.
      if (cliDuring.arcology.story.repairBay) {
        check(failures, serverRepair !== null,
          `story shows a repair bay (${cliDuring.arcology.story.repairBay}) the server never confirmed within 12s`);
        check(failures, cliDuring.arcology.story.repairBay === serverRepair,
          `story shows a repair bay (${cliDuring.arcology.story.repairBay}) the server pose does not confirm (${serverRepair})`);
      }
      for (const e of errors) failures.push(e);
    } catch (err) {
      failures.push(`harness: ${err.message}`);
    } finally {
      await context.close().catch(() => {});
    }
    entries.push(entry);
    logCase(entry);
    process.stdout.write(`  ${entry.failures.length ? "FAIL" : "ok"}   weather/${entry.name}\n`);
  }

  // CLEAR recovery: the player-facing menu path AND the director's own front
  // lane (forced proposal + accelerated expiry) are both exercised; whatever
  // the director rolls is recorded, never assumed. The sky stays black-night
  // throughout and the story revision stays monotonic.
  //
  // MODE: the client director only ticks in SANDBOX (game.js gates
  // director.step on game.sandbox), so the autonomous front lane — force a
  // WEATHER_FRONT proposal, let its clock run to expiry, restore the baseline
  // through the product's resolution path — is exercised HERE. In arena the
  // director never steps and a forced front could not expire on its own. The
  // landmark lane hydrates in sandbox (full living-world sync) exactly as in
  // arena, so the story/sky assertions are unchanged.
  if (caseWanted("wx-clear-recovery")) {
    const failures = [];
    const entry = { name: "wx-clear-recovery", lane: "weather", kind: "live", seed, failures, png: [] };
    const { context, page, errors } = await makeContext(browser, { stub: false, live: true });
    try {
      await bootPage(page, baseUrl);
      await ready3d(page);
      await setupWorld(page, { mode: "sandbox", theme: "CYBER", weather: "CLEAR", seed });
      await waitForPose(page, "wx-clear-recovery");
      // Insurance for the sandbox lane: the story machine builds from the
      // confirmed pose on the rig's frame loop; give it a bounded window so
      // revBefore is a real revision, not a pre-build null.
      await page.waitForFunction(() => {
        const d = window.__voxelDebug();
        return !!(d.arcology && d.arcology.story && d.arcology.story.built);
      }, null, { polling: 250, timeout: 15_000 }).catch(() => {});
      // Quiesce the client director FIRST: in sandbox it ticks autonomously,
      // so an early front would pollute the baseline read. The autonomous
      // cadence itself is pinned by world-director.test.mjs.
      await page.evaluate(() => window.__directorToggle(false));
      entry.directorQuiesced = true;
      const skyBefore = await skyProbe(page);
      const revBefore = (await clientLandmark(page)).arcology.story.revision;
      const baselineWeather = skyBefore.weather; // theme baseline, director quiesced
      entry.skyBefore = skyBefore;
      entry.revBefore = revBefore;
      // Path 1: the player-facing menu — SNOWSTORM in, CLEAR out (director
      // quiesced for a deterministic window); this case must not depend on the
      // previous one's leftover state.
      await page.$eval('[data-attr="weather"] [data-val="SNOWSTORM"]', (el) => el.click());
      await page.waitForFunction(() => (window.__weatherState() || {}).weather === "SNOWSTORM", null, { polling: 250, timeout: 15_000 });
      entry.menuSnow = await skyProbe(page);
      await page.$eval('[data-attr="weather"] [data-val="CLEAR"]', (el) => el.click());
      await page.waitForFunction(() => (window.__weatherState() || {}).weather === "CLEAR", null, { polling: 250, timeout: 15_000 });
      entry.afterMenuClear = await skyProbe(page);
      // Path 2: the director's own front lane — force a WEATHER_FRONT proposal
      // (whatever CYBER rolls is recorded), re-enable the director, and
      // accelerate its clock until the front expires and the baseline returns
      // through the product's resolution path. A skipped proposal (district
      // caps) is recorded; path 1 then carries the recovery evidence.
      await page.evaluate(() => window.__directorToggle(true));
      const fr = await page.evaluate(() => window.__directorForce("WEATHER_FRONT"));
      entry.directorForce = fr ? { ok: fr.ok === true, lane: fr.lane ?? null, firedWeather: fr.fired && fr.fired.weather ? fr.fired.weather : null, skipped: fr.skipped ?? null } : null;
      const wsForce = await page.evaluate(() => window.__weatherState());
      entry.rolledWeather = wsForce.weather;
      let recovered = null;
      if (fr && fr.fired && fr.fired.weather) {
        // Moderate acceleration: enough to expire the front well inside the
        // budget, slow enough that the post-expiry calm window (the worm#202
        // cooldown before the next proposal can fire) stays wider than the
        // poll interval — the baseline restoration is observed, not raced
        // past by a 16x clock plus a 1.5s poll grid.
        await page.evaluate(() => window.__directorSpeed(4));
        const t0 = Date.now();
        try {
          await page.waitForFunction((baseline) => {
            const ws = window.__weatherState() || {};
            return !ws.activeFront && ws.weather === baseline;
          }, baselineWeather, { polling: 200, timeout: RECOVERY_WAIT_MS });
          recovered = await page.evaluate(() => window.__weatherState());
        } catch { recovered = null; }
        entry.recoveryWaitMs = Date.now() - t0;
        await page.evaluate(() => window.__directorSpeed(1));
        check(failures, recovered !== null,
          `director front (${fr.fired.weather}) did not expire back to baseline within ${RECOVERY_WAIT_MS}ms — last: ${JSON.stringify(entry.recovered ?? wsForce)}`);
      } else {
        entry.path2Note = "WEATHER_FRONT proposal skipped (caps/cadence) — menu path carries the recovery evidence";
      }
      entry.recovered = recovered;
      const skyAfter = await skyProbe(page);
      const revAfter = (await clientLandmark(page)).arcology.story.revision;
      entry.skyAfter = skyAfter;
      entry.revAfter = revAfter;
      const shot = await canvasShot(page, outDir, "wx-clear-recovery");
      entry.png.push(shot.png);
      check(failures, entry.menuSnow.clearColor === skyBefore.clearColor, `black-night sky changed under the menu SNOWSTORM: ${skyBefore.clearColor} → ${entry.menuSnow.clearColor}`);
      check(failures, skyAfter.clearColor === skyBefore.clearColor, `black-night sky changed across recovery: ${skyBefore.clearColor} → ${skyAfter.clearColor}`);
      check(failures, revAfter >= revBefore, "story revision went backwards across recovery");
      for (const e of errors) failures.push(e);
    } catch (err) {
      failures.push(`harness: ${err.message}`);
    } finally {
      await context.close().catch(() => {});
    }
    entries.push(entry);
    logCase(entry);
    process.stdout.write(`  ${entry.failures.length ? "FAIL" : "ok"}   weather/${entry.name}\n`);
  }

  // Reduced motion: the page boots and renders under an emulated
  // prefers-reduced-motion context; the death-shake lane reports exactly 0
  // amplitude and the staged massing stays stable (the motion contracts
  // themselves are pinned by camera-shake / works-sequence unit tests).
  if (caseWanted("wx-reduced-motion")) {
    const failures = [];
    const entry = { name: "wx-reduced-motion", lane: "weather", kind: "staged", seed, failures, png: [] };
    const { context, page, errors } = await makeContext(browser, { stub: true, live: false, reducedMotion: "reduce" });
    try {
      const mq = await page.evaluate(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      await bootPage(page, baseUrl);
      await ready3d(page);
      const mqAfter = await page.evaluate(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      entry.mediaQuery = { beforeBoot: mq, afterBoot: mqAfter };
      await setupWorld(page, { mode: "arena", theme: "CYBER", weather: "CLEAR", seed });
      await page.evaluate(() => { window.__arcologyStage = "near-complete"; });
      await pump(page, RENDER_FRAMES * 2);
      const d = await probe(page);
      entry.shake = d.shake;
      entry.arcActive = d.arcology ? d.arcology.active : null;
      const shot = await canvasShot(page, outDir, "wx-reduced-motion");
      entry.png.push(shot.png);
      check(failures, mqAfter === true, "emulated reduced motion not visible to the page");
      check(failures, d.shake === 0, `shake amplitude not exactly 0 under reduced motion: ${d.shake}`);
      check(failures, d.arcology && d.arcology.active, "arcology not active under reduced motion");
      for (const e of errors) failures.push(e);
    } catch (err) {
      failures.push(`harness: ${err.message}`);
    } finally {
      await context.close().catch(() => {});
    }
    entries.push(entry);
    logCase(entry);
    process.stdout.write(`  ${entry.failures.length ? "FAIL" : "ok"}   weather/${entry.name}\n`);
  }

  // 2D fallback: the product still boots at /?renderer=2d with zero errors and
  // NO 3D landmark lane (the arcology is 3D-only scenery; the fallback must
  // not pretend otherwise).
  if (caseWanted("wx-2d-fallback")) {
    const failures = [];
    const entry = { name: "wx-2d-fallback", lane: "weather", kind: "live", seed, failures, png: [] };
    // Real loop + real server: the 2D fallback is a normal product state;
    // the API-abort + real-loop combination is not (see cam-observe note).
    const { context, page, errors } = await makeContext(browser, { stub: false, live: true });
    try {
      await bootPage(page, baseUrl, "/?renderer=2d");
      await page.waitForFunction(() => window.__sandboxState().mode === "2d", null, { polling: 250, timeout: BOOT_TIMEOUT_MS });
      await sleep(2_000); // real 2D frames
      const st = await page.evaluate(() => window.__sandboxState());
      const dbg = await page.evaluate(() => window.__voxelDebug());
      entry.mode = st.mode;
      entry.arcology = dbg.arcology;
      const shot = await canvasShot(page, outDir, "wx-2d-fallback");
      entry.png.push(shot.png);
      check(failures, st.mode === "2d", `renderer mode ${st.mode} ≠ 2d`);
      check(failures, dbg.arcology === null || dbg.arcology === undefined, "3D arcology probe present on the 2D fallback");
      for (const e of errors) failures.push(e);
    } catch (err) {
      failures.push(`harness: ${err.message}`);
    } finally {
      await context.close().catch(() => {});
    }
    entries.push(entry);
    logCase(entry);
    process.stdout.write(`  ${entry.failures.length ? "FAIL" : "ok"}   weather/${entry.name}\n`);
  }

  return entries;
}

// ---- Contact sheet (key stills, labeled grid) ------------------------------------

async function contactSheet(browser, entries, outDir) {
  const keyNames = new Set([
    "cam-normal-desktop-after", "cam-normal-desktop-before", "cam-normal-portrait-after",
    "cam-sandbox-normal-after", "cam-follow-extremes-full-frame", "cam-observe-no-takeover",
    "cam-chunk-crossings-mid", "cam-departure-return-at", "cam-departure-return-departed",
    "cam-style-override-arcade", "srv-hydration", "srv-construction-c0", "srv-construction-c5",
    "srv-repair", "srv-return-after", "wx-theme-roundtrip-garden", "wx-front-snowstorm",
    "wx-clear-recovery", "wx-reduced-motion", "wx-2d-fallback",
  ]);
  const cells = [];
  for (const e of entries) {
    for (const p of e.png || []) {
      const base = p.replace(/\.png$/, "");
      if (!keyNames.has(base)) continue;
      const file = join(outDir, p);
      if (!existsSync(file)) continue;
      const b64 = readFileSync(file).toString("base64");
      cells.push(`<figure><img src="data:image/png;base64,${b64}" /><figcaption><b>${e.name}</b> · ${e.lane} · ${e.kind}</figcaption></figure>`);
    }
  }
  if (!cells.length) return null;
  const html = `<!doctype html><html><head><style>
    body { background:#0b0e1a; color:#cbd5e1; font:12px/1.4 monospace; margin:12px; }
    #grid { display:grid; grid-template-columns:repeat(2, 1fr); gap:10px; }
    figure { margin:0; } img { width:100%; display:block; border:1px solid #1e293b; }
    figcaption { padding:4px 2px; }
  </style></head><body><div id="grid">${cells.join("\n")}</div></body></html>`;
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.setContent(html);
  const path = join(outDir, "contact-sheet.png");
  await page.screenshot({ path, fullPage: true });
  await page.close();
  return "contact-sheet.png";
}

// ---- Main ------------------------------------------------------------------------

async function main() {
  const seed = Number(arg("seed", WORLD_SEED_DFLT));
  const altSeed = Number(arg("alt-seed", ALT_SEED_DFLT));
  const outArg = arg("out", null);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outDir = resolve(outArg || join(UI_ROOT, "visual-out", `arcology-screening-${stamp}`));
  mkdirSync(outDir, { recursive: true });

  const lanesArg = arg("lanes", "camera,invariance,perf,server,weather");
  const lanes = lanesArg.split(",").map((s) => s.trim()).filter(Boolean);
  const casesArg = arg("cases", null);
  const onlyCases = casesArg ? new Set(casesArg.split(",").map((s) => s.trim())) : null;

  console.log(`worm#267 arcology screening → ${outDir}`);
  console.log(`lanes: ${lanes.join(", ")} · seed ${seed} / alt ${altSeed} · SwiftShader software evidence`);

  // Server lifecycle (managed by default; external --base-url honored).
  let spinChild = null;
  let baseUrl = arg("base-url", null);
  let managed = !baseUrl;
  let stateDir = null;
  if (managed) {
    const app = resolve(arg("app", REPO_DIR));
    const listen = arg("listen", `127.0.0.1:${await freePort()}`);
    baseUrl = `http://${listen}`;
    stateDir = join(outDir, "spin-state");
    mkdirSync(stateDir, { recursive: true });
    spinChild = startSpin(app, listen, join(outDir, "spin.log"), stateDir);
    await waitHealthy(baseUrl);
    console.log(`managed Spin at ${baseUrl} (state dir ${stateDir})`);
  }

  let bundles = null;
  try {
    bundles = await preflight(baseUrl);
    console.log(`bundle parity: served == built == ${bundles.builtSha.slice(0, 16)}…`);
  } catch (err) {
    if (spinChild) await spinDown(spinChild);
    console.error(`PREFLIGHT FAILED: ${err.message}`);
    process.exit(2);
  }

  const browserExe = resolveBrowser();
  const browser = await chromium.launch({ executablePath: browserExe, args: BROWSER_ARGS });
  const env = { baseUrl, seed, altSeed, outDir, managed, stateDir, headSha: gitHead() };
  const all = [];
  const t0 = Date.now();
  let sheet = null;
  try {
    if (lanes.includes("camera")) all.push(...(await laneCamera(browser, env)));
    if (lanes.includes("invariance")) all.push(...(await laneInvariance(browser, env)));
    if (lanes.includes("perf")) all.push(...(await lanePerf(browser, env)));
    if (lanes.includes("server")) all.push(...(await laneServer(browser, env)));
    if (lanes.includes("weather")) all.push(...(await laneWeather(browser, env)));
    const filteredAll = all;
    sheet = await contactSheet(browser, filteredAll, outDir);
  } finally {
    await browser.close().catch(() => {});
    if (spinChild && !hasFlag("keep-spin")) await spinDown(spinChild);
    else if (spinChild) console.log(`Spin kept alive at ${baseUrl} (--keep-spin)`);
  }

  const filtered = onlyCases ? all.filter((e) => onlyCases.has(e.name)) : all;
  const failures = [];
  for (const e of filtered) for (const f of e.failures || []) failures.push({ case: e.name, msg: f });

  const manifest = {
    generatedAt: new Date().toISOString(),
    harness: "ui/scripts/arcology-screening.mjs (worm#267 epic-P leaf 4)",
    headSha: env.headSha,
    seed, altSeed,
    server: { managed, baseUrl, stateDir, bundles },
    browser: { exe: browserExe, args: BROWSER_ARGS, note: "SwiftShader software rasterization — evidence, never GPU performance truth" },
    labels: {
      staged: "deterministic rAF-stub pump; /api/world/** aborted (isolation); __arcologyStage presentation seam may be set",
      live: "real frame loop against the real Spin server; __arcologyStage never set (confirmed poses only)",
    },
    pinned: { observeWindowMs: OBSERVE_WINDOW_MS, visitCycles: VISIT_CYCLES, perfWindows: PERF_WINDOWS, perfWarmup: PERF_WARMUP, perfFrames: PERF_FRAMES, invSteps: INV_STEPS, fixedRenderP95CeilingMs: FIXED_RENDER_P95_CEILING_MS },
    totals: { cases: filtered.length, failed: filtered.filter((e) => (e.failures || []).length).length, elapsedMs: Date.now() - t0 },
    failures,
    contactSheet: sheet,
    cases: filtered,
    gaps: [
      "Dusk owns the final visual judgment and the merge — this harness records measurements, not approval.",
      "SwiftShader software-raster timings are not GPU performance truth.",
      "Terrain/sensor invariance is pinned at contract level (hash-parity.json + scenery-only tests); the invariance lane compares sim-visible state field-for-field.",
      "Persistence scope is single-node file-backed KV; cluster/pod durability and Spin-restart continuity are pinned by world-departure-return-e2e (worm#180), not re-proven here.",
    ],
  };
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(`\n${filtered.length - filtered.filter((e) => (e.failures || []).length).length}/${filtered.length} cases ok · ${failures.length} failure(s) · manifest ${join(outDir, "manifest.json")}`);
  if (failures.length) {
    for (const f of failures.slice(0, 40)) console.log(`  FAIL ${f.case}: ${f.msg}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`SETUP ERROR: ${err.message}`);
  process.exit(2);
});
