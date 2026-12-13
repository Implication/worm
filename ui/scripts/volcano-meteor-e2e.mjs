#!/usr/bin/env node
// worm#221 — Volcano-native meteor + real-time weather destruction:
// Chromium evidence against the built Spin client.
//
// Proves the acceptance criteria of issue #221 in the REAL product (`/`,
// JS/Three.js) with pinned parameters (viewport, seed, mode — same harness
// pattern as director-front-persist-e2e.mjs):
//
//   S1 VOLCANO METEORS: the crimson/molten bolide strikes the volcanic
//      harbor — the debris lane spawns flying chunks, blasts fire, and the
//      impact lane writes live DAMAGE while the front runs. Pixel evidence:
//      the canvas carries a meaningful population of strict molten-red
//      flash pixels (#ff3b1f-class: R≥220, G≤90, B≤80) that the VOLCANO
//      CLEAR baseline does not.
//   S2 VOLCANO LAVARAIN: falling blobs physically strike — rig stats
//      report strikes > 0 with structure hits, live DAMAGE writes and
//      airborne chunks (not just passive dimming).
//   S3 VOLCANO STORM: the theme-agnostic vortex/gust lane (worm#218)
//      tears the onset cluster and keeps chunks airborne with live writes.
//   S4 CYBER METEORS (isolation): CYBER keeps its neon cyan hologram —
//      cyan-dominant flash pixels present, strict molten-red population
//      far below VOLCANO's (the red never leaks across themes).
//   S5 GARDEN gating: the weather menu renders METEORS as a gated
//      (disabled + wc-disabled) row in GARDEN — visible, never selectable.
//   S6 2D FALLBACK: ?renderer=2d boots VOLCANO METEORS with zero errors.
//   ERROR CONTRACT: zero page errors and zero unwhitelisted console
//      errors across every session.
//
// Reproduction (repo root):
//   npm --prefix ui ci
//   npm --prefix ui run build
//   cargo build --target wasm32-wasip2 --release
//   spin up --listen 127.0.0.1:3012 &
//   npm --prefix ui run volcano:e2e -- --base-url http://127.0.0.1:3012
//
// Browser resolution mirrors the other e2e scripts: $WORM_UI_BROWSER →
// ms-playwright cache → system chromium. Output (PNGs + manifest) lands in
// gitignored ui/visual-out/volcano-meteor/.
// Exit: 0 all contracts held, 1 contract failure, 2 setup error.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodePNG } from "./visual-png.mjs";

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));
const UI_DIR = resolve(SCRIPT_DIR, "..");

const VIEWPORT = { width: 1280, height: 800 };
const SEED = 2210; // pinned volcanic harbor seed
const PUMP_FRAMES = 720; // 12 s of pinned render clock per weather session
const PUMP_CHUNK = 60; // sample debris state every second
const PAGE_TIMEOUT_MS = 60_000;
const BOOT_TIMEOUT_MS = 90_000;

const BROWSER_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
];

// Same environment-noise allowlist rationale as the other e2e scripts:
// the harness aborts /api/world/** (isolation), Spin 404s /favicon.ico,
// and CDN flaps are recovered by the product's fallback chain.
const CONSOLE_ALLOWLIST = [
  /net::ERR_FAILED/,
  /net::ERR_NETWORK_CHANGED/,
  /favicon\.ico/,
];

class SetupError extends Error {}

function parseArgs(argv) {
  const opts = { baseUrl: "http://127.0.0.1:3012", out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base-url") opts.baseUrl = argv[++i];
    else if (a === "--out") opts.out = argv[++i];
    else throw new SetupError(`unknown arg: ${a}`);
  }
  return opts;
}

function resolveBrowser() {
  const fromEnv = process.env.WORM_UI_BROWSER;
  if (fromEnv) {
    if (!existsSync(fromEnv)) throw new SetupError(`WORM_UI_BROWSER missing: ${fromEnv}`);
    return { path: fromEnv, source: "WORM_UI_BROWSER" };
  }
  const cache = join(homedir(), ".cache", "ms-playwright");
  const hint = "install one with: npx playwright-core install chromium-headless-shell";
  if (existsSync(cache)) {
    for (const entry of readdirSafe(cache).sort().reverse()) {
      const sub = entry.startsWith("chromium_headless_shell")
        ? join(cache, entry, "chrome-headless-shell-linux64", "chrome-headless-shell")
        : entry.startsWith("chromium-") ? join(cache, entry, "chrome-linux64", "chrome") : null;
      if (sub && existsSync(sub)) return { path: sub, source: `ms-playwright cache (${entry})` };
    }
  }
  for (const sys of ["/usr/bin/chromium-browser", "/usr/bin/chromium", "/snap/bin/chromium"]) {
    if (existsSync(sys)) return { path: sys, source: "system chromium" };
  }
  throw new SetupError(`no Chromium found. ${hint}`);
}

function readdirSafe(p) {
  try { return readdirSync(p); } catch { return []; }
}

async function preflight(baseUrl) {
  try {
    const res = await fetch(baseUrl + "/healthz", { signal: AbortSignal.timeout(10_000) });
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    throw new SetupError(
      `Spin not reachable at ${baseUrl} (${e.message}). Build + serve first:\n` +
      `  npm --prefix ui run build && cargo build --target wasm32-wasip2 --release && spin up --listen 127.0.0.1:3012 &`);
  }
  const localPath = join(UI_DIR, "dist", "bundle.js");
  if (!existsSync(localPath)) throw new SetupError("ui/dist/bundle.js missing — run: npm --prefix ui run build");
  const local = createHash("sha256").update(readFileSync(localPath)).digest("hex");
  const res = await fetch(baseUrl + "/dist/bundle.js", { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new SetupError(`served bundle fetch failed: HTTP ${res.status}`);
  const served = createHash("sha256").update(Buffer.from(await res.arrayBuffer())).digest("hex");
  if (served !== local) {
    throw new SetupError(
      `served bundle (${served.slice(0, 16)}…) ≠ built bundle (${local.slice(0, 16)}…) — ` +
      `the wasm embeds the bundle at compile time; rebuild and restart Spin.`);
  }
  return { localSha256: local, servedSha256: served };
}

function gitCommit() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: UI_DIR, encoding: "utf8" }).trim();
  } catch { return null; }
}

function makeInitScript() {
  return `(() => {
  // Freeze the wall-clock frame loop; the harness pumps deterministically
  // (worm#128 pattern): __stepWorm for sim ticks, __voxelStep for the
  // pinned render clock that drives the weather/debris rigs.
  window.requestAnimationFrame = function wormE2eRafStub() { return 0; };
  window.cancelAnimationFrame = function wormE2eCafStub() {};
})();`;
}

async function boot(page, url) {
  await page.goto(url, { waitUntil: "load", timeout: PAGE_TIMEOUT_MS });
  await page.waitForFunction(() => typeof window.__serverWorld === "function", null, {
    polling: 250, timeout: BOOT_TIMEOUT_MS,
  });
}

function trackErrors(page, entry) {
  page.on("pageerror", (e) => entry.errors.push(String((e && e.stack) || e)));
  page.on("console", (m) => {
    if (m.type() === "error") entry.consoleErrors.push(m.text());
  });
}

const badConsole = (entry) => entry.consoleErrors.filter((t) => !CONSOLE_ALLOWLIST.some((re) => re.test(t)));

async function settleUi(page) {
  await page.waitForFunction(() => {
    const t = document.getElementById("toast");
    return !t || t.classList.contains("hidden");
  }, null, { polling: 100, timeout: 10_000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready);
}

const weather = (page) => page.evaluate(() => window.__weatherState());
const debris = (page) => page.evaluate(() => {
  const d = window.__voxelDebug();
  return d && d.debris ? d.debris : null;
});

async function enterSandbox(page, seed) {
  await page.fill("#sandbox-seed", String(seed));
  const st = await page.evaluate(() => window.__sandboxState());
  if (!st.on) await page.click("#btn-sandbox");
  else if (st.seed !== (seed | 0)) await page.click("#btn-sandbox-seed");
  await settleUi(page);
  const after = await page.evaluate(() => window.__sandboxState());
  if (!after.on || after.seed !== (seed | 0)) {
    throw new SetupError(`failed to enter sandbox seed ${seed}: ${JSON.stringify(after)}`);
  }
}

async function clickTheme(page, theme) {
  await page.click(`[data-attr="theme"] [data-val="${theme}"]`);
  await settleUi(page);
}

async function setWeather(page, w) {
  await page.click(`.wc-row[data-attr="weather"] [data-val="${w}"]`);
  await settleUi(page);
  const st = await weather(page);
  if (st.weather !== w) throw new SetupError(`weather pick ${w} did not stick: ${JSON.stringify(st)}`);
}

// Pump the pinned render clock (drives weatherfx + the debris rig) until the
// debris lane shows the wanted signal or the frame budget runs out.
async function pumpUntilDebris(page, want, maxFrames = PUMP_FRAMES) {
  let frames = 0;
  let d = null;
  while (frames < maxFrames) {
    await page.evaluate(([n, dt]) => window.__voxelStep(n, dt), [PUMP_CHUNK, 1 / 60]);
    frames += PUMP_CHUNK;
    d = await debris(page);
    if (d && want(d)) break;
  }
  return { frames, d };
}

async function captureCanvas(page, outDir, stem) {
  const canvasLoc = page.locator("#voxel-canvas");
  if (!(await canvasLoc.isVisible())) return null;
  const p = join(outDir, `${stem}.canvas.png`);
  await canvasLoc.screenshot({ path: p, timeout: PAGE_TIMEOUT_MS });
  return { path: p, img: decodePNG(readFileSync(p)), sha256: createHash("sha256").update(readFileSync(p)).digest("hex") };
}

// Strict molten-red flash population: bright red cores (#ff3b1f / #dc2626
// / #ef4444 class) that the warm amber volcanic baseline (magma #f59e0b,
// ember #fbbf59 — G ≥ 140) never reaches.
function countMoltenRed(img) {
  const { width, height, data } = img;
  let n = 0;
  for (let i = 0; i < width * height; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    if (r >= 220 && g <= 90 && b <= 80) n++;
  }
  return n;
}
// CYBER neon-cyan flash population (#22d3ee class).
function countCyan(img) {
  const { width, height, data } = img;
  let n = 0;
  for (let i = 0; i < width * height; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    if (b >= 180 && g >= 150 && r <= 120) n++;
  }
  return n;
}

function check(failures, cond, msg) {
  if (!cond) failures.push(msg);
  return !!cond;
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  const outDir = opts.out || join(UI_DIR, "visual-out", "volcano-meteor");
  mkdirSync(outDir, { recursive: true });
  const browserInfo = resolveBrowser();
  const bundle = await preflight(opts.baseUrl);
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ executablePath: browserInfo.path, args: BROWSER_ARGS });
  const failures = [];
  const cases = [];

  try {
    // ---- S1: VOLCANO METEORS — crimson bolide + flying debris + DAMAGE --
    {
      const entry = { id: "S1-volcano-meteors", errors: [], consoleErrors: [] };
      cases.push(entry);
      const ctx = await browser.newContext({ viewport: VIEWPORT });
      const page = await ctx.newPage();
      trackErrors(page, entry);
      await page.addInitScript(makeInitScript());
      await boot(page, opts.baseUrl + "/");
      await enterSandbox(page, SEED);
      await clickTheme(page, "VOLCANO");
      // Baseline capture BEFORE the meteor front: the calm harbor.
      await setWeather(page, "CLEAR");
      await page.evaluate(([n, dt]) => window.__voxelStep(n, dt), [60, 1 / 60]);
      const base = await captureCanvas(page, outDir, "s1-volcano-clear-baseline");
      await setWeather(page, "METEORS");
      const st = await weather(page);
      check(failures, st.weather === "METEORS", `S1: weather ${st.weather} ≠ METEORS`);
      check(failures, st.theme === "VOLCANO", `S1: theme ${st.theme} ≠ VOLCANO`);
      const { frames, d } = await pumpUntilDebris(page, (x) => x.stats.chunksSpawned > 0 && x.stats.blasts > 0);
      check(failures, !!d && d.stats.chunksSpawned > 0, `S1: no flying debris after ${frames} frames`);
      check(failures, !!d && d.stats.blasts > 0, `S1: no meteor blasts after ${frames} frames`);
      // Keep pumping for live structural damage (blast chunks must reach a
      // structure before the lane writes).
      const dmg = await pumpUntilDebris(page, (x) => x.stats.writes > 0, 1440);
      check(failures, !!dmg.d && dmg.d.stats.writes > 0, `S1: no live DAMAGE writes after ${dmg.frames} frames`);
      const shot = await captureCanvas(page, outDir, "s1-volcano-meteors");
      const red = shot ? countMoltenRed(shot.img) : 0;
      const baseRed = base ? countMoltenRed(base.img) : 0;
      check(failures, red >= 200, `S1: molten-red flash pixels ${red} < 200 (not visibly red)`);
      check(failures, red > baseRed * 3 + 50, `S1: red population ${red} not clearly above CLEAR baseline ${baseRed}`);
      entry.state = {
        weather: st.weather, framesToDebris: frames, framesToDamage: dmg.frames,
        debris: d && d.stats, finalDebris: dmg.d && dmg.d.stats,
        moltenRedPixels: red, baselineRedPixels: baseRed,
        canvasSha256: shot && shot.sha256, baselineSha256: base && base.sha256,
      };
      await ctx.close();
    }

    // ---- S2: VOLCANO LAVARAIN — blobs physically strike ------------------
    {
      const entry = { id: "S2-volcano-lavarain", errors: [], consoleErrors: [] };
      cases.push(entry);
      const ctx = await browser.newContext({ viewport: VIEWPORT });
      const page = await ctx.newPage();
      trackErrors(page, entry);
      await page.addInitScript(makeInitScript());
      await boot(page, opts.baseUrl + "/");
      await enterSandbox(page, SEED);
      await clickTheme(page, "VOLCANO");
      await setWeather(page, "LAVARAIN");
      const { frames, d } = await pumpUntilDebris(page, (x) => x.stats.strikes > 0 && x.stats.struckStructures > 0);
      check(failures, !!d && d.stats.strikes > 0, `S2: no weather strikes after ${frames} frames`);
      check(failures, !!d && d.stats.struckStructures > 0, `S2: no strikes hit a structure after ${frames} frames`);
      const dmg = await pumpUntilDebris(page, (x) => x.stats.writes > 0, 1440);
      check(failures, !!dmg.d && dmg.d.stats.writes > 0, `S2: no live DAMAGE writes after ${dmg.frames} frames`);
      check(failures, !!dmg.d && dmg.d.stats.chunksSpawned > 0, `S2: no flying debris`);
      const shot = await captureCanvas(page, outDir, "s2-volcano-lavarain");
      entry.state = {
        weather: (await weather(page)).weather, framesToStrike: frames, framesToDamage: dmg.frames,
        debris: dmg.d && dmg.d.stats, canvasSha256: shot && shot.sha256,
      };
      await ctx.close();
    }

    // ---- S3: VOLCANO STORM — vortex/gust lane tears + debris -------------
    {
      const entry = { id: "S3-volcano-storm", errors: [], consoleErrors: [] };
      cases.push(entry);
      const ctx = await browser.newContext({ viewport: VIEWPORT });
      const page = await ctx.newPage();
      trackErrors(page, entry);
      await page.addInitScript(makeInitScript());
      await boot(page, opts.baseUrl + "/");
      await enterSandbox(page, SEED);
      await clickTheme(page, "VOLCANO");
      await setWeather(page, "STORM");
      const { frames, d } = await pumpUntilDebris(page, (x) => x.stats.chunksSpawned > 0);
      check(failures, !!d && d.stats.chunksSpawned > 0, `S3: storm launched no debris after ${frames} frames`);
      const dmg = await pumpUntilDebris(page, (x) => x.stats.writes > 0, 1440);
      check(failures, !!dmg.d && dmg.d.stats.writes > 0, `S3: no live DAMAGE writes after ${dmg.frames} frames`);
      const shot = await captureCanvas(page, outDir, "s3-volcano-storm");
      entry.state = {
        weather: (await weather(page)).weather, framesToDebris: frames, framesToDamage: dmg.frames,
        debris: dmg.d && dmg.d.stats, canvasSha256: shot && shot.sha256,
      };
      await ctx.close();
    }

    // ---- S4: CYBER METEORS — neon stays neon, red stays in VOLCANO -------
    {
      const entry = { id: "S4-cyber-meteors-isolation", errors: [], consoleErrors: [] };
      cases.push(entry);
      const ctx = await browser.newContext({ viewport: VIEWPORT });
      const page = await ctx.newPage();
      trackErrors(page, entry);
      await page.addInitScript(makeInitScript());
      await boot(page, opts.baseUrl + "/");
      await enterSandbox(page, SEED);
      await clickTheme(page, "CYBER");
      await setWeather(page, "METEORS");
      const { frames, d } = await pumpUntilDebris(page, (x) => x.stats.blasts > 0);
      check(failures, !!d && d.stats.blasts > 0, `S4: CYBER meteor blasts never fired`);
      const shot = await captureCanvas(page, outDir, "s4-cyber-meteors");
      const red = shot ? countMoltenRed(shot.img) : 0;
      const cyan = shot ? countCyan(shot.img) : 0;
      const volRed = cases[0].state.moltenRedPixels;
      check(failures, cyan > 0, `S4: CYBER flash population shows no cyan (got ${cyan})`);
      check(failures, red < volRed / 4 + 20, `S4: CYBER molten-red population ${red} too close to VOLCANO's ${volRed} — theme leak?`);
      entry.state = {
        weather: (await weather(page)).weather, framesToBlast: frames,
        debris: d && d.stats, moltenRedPixels: red, cyanPixels: cyan, volcanoRedReference: volRed,
        canvasSha256: shot && shot.sha256,
      };
      await ctx.close();
    }

    // ---- S5: GARDEN gating — METEORS row stays disabled in the menu -----
    {
      const entry = { id: "S5-garden-gating", errors: [], consoleErrors: [] };
      cases.push(entry);
      const ctx = await browser.newContext({ viewport: VIEWPORT });
      const page = await ctx.newPage();
      trackErrors(page, entry);
      await page.addInitScript(makeInitScript());
      await boot(page, opts.baseUrl + "/");
      await clickTheme(page, "GARDEN");
      await settleUi(page);
      // weather-hud contract (#201): unsupported weather rows stay visible
      // but disabled (disabled attr + wc-disabled), never selectable.
      const row = await page.evaluate(() => {
        const b = document.querySelector('.wc-row[data-attr="weather"] [data-val="METEORS"]');
        return b ? { present: true, disabled: !!b.disabled, disabledClass: b.classList.contains("wc-disabled") }
          : { present: false };
      });
      check(failures, row.present && row.disabled && row.disabledClass,
        `S5: GARDEN must render METEORS as a gated (disabled) menu row, got ${JSON.stringify(row)}`);
      const st = await weather(page);
      check(failures, st.theme === "GARDEN", `S5: theme ${st.theme} ≠ GARDEN`);
      entry.state = { theme: st.theme, weather: st.weather, meteorRow: row };
      await ctx.close();
    }

    // ---- S6: 2D fallback — VOLCANO METEORS boots clean -------------------
    {
      const entry = { id: "S6-2d-fallback", errors: [], consoleErrors: [] };
      cases.push(entry);
      const ctx = await browser.newContext({ viewport: VIEWPORT });
      const page = await ctx.newPage();
      trackErrors(page, entry);
      await page.addInitScript(makeInitScript());
      await boot(page, opts.baseUrl + "/?renderer=2d");
      await enterSandbox(page, SEED);
      await clickTheme(page, "VOLCANO");
      await setWeather(page, "METEORS");
      await page.evaluate(() => window.__stepWorm(30));
      const st = await weather(page);
      check(failures, st.weather === "METEORS", `S6: 2D fallback weather ${st.weather} ≠ METEORS`);
      const mode = await page.evaluate(() => window.__voxelDebug().mode);
      check(failures, mode !== "3d", `S6: expected non-3d renderer mode, got ${mode}`);
      await page.screenshot({ path: join(outDir, "s6-2d-fallback.page.png"), timeout: PAGE_TIMEOUT_MS });
      entry.state = { mode, weather: st.weather };
      await ctx.close();
    }

    // ---- Error contract ---------------------------------------------------
    for (const c of cases) {
      const bad = badConsole(c);
      check(failures, c.errors.length === 0, `${c.id}: ${c.errors.length} page error(s): ${c.errors[0] || ""}`);
      check(failures, bad.length === 0, `${c.id}: ${bad.length} unwhitelisted console error(s): ${bad[0] || ""}`);
    }
  } finally {
    await browser.close();
  }

  const manifest = {
    issue: "worm#221",
    generatedAt: new Date().toISOString(),
    gitCommit: gitCommit(),
    baseUrl: opts.baseUrl,
    viewport: VIEWPORT,
    seed: SEED,
    mode: "sandbox (volcanic harbor), pinned render clock, rAF stubbed",
    browser: browserInfo,
    bundle: bundle,
    cases,
    failures,
  };
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  if (failures.length) {
    console.error(`FAIL (${failures.length} contract violation(s)):`);
    for (const f of failures) console.error("  - " + f);
    process.exit(1);
  }
  console.log(`PASS — ${cases.length} sessions, all worm#221 contracts held. Manifest: ${join(outDir, "manifest.json")}`);
  for (const c of cases) console.log(`  ${c.id}: ${JSON.stringify(c.state)}`);
  process.exit(0);
}

run().catch((e) => {
  console.error(`SETUP ERROR: ${e && e.stack || e}`);
  process.exit(2);
});
