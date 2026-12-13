#!/usr/bin/env node
// worm#220 — GARDEN theme-native meteor + real-time physical storm
// destruction: Chromium evidence against the built Spin client.
//
// Proves the acceptance criteria of issue #220 in the REAL product (`/`,
// JS/Three.js) with pinned parameters (viewport, seeds, mode — same
// harness pattern as worm#217's director-front e2e). The render loop runs
// for real (no rAF stub) so the debris physics + meteor blast lane actually
// execute between the force and the read-back:
//
//   S1 GARDEN METEOR: seed 2218 rolls a METEORS front in GARDEN. The
//      live theme resolves the garden-jade meteor palette (green flash /
//      emerald sparks / jade sheet — never CYBER neon, never VOLCANO
//      molten), and while the front is live the debris rig fires meteor
//      blasts that spawn flying chunks and write live DAMAGE to the
//      ledger (debris.stats.blasts > 0, chunksSpawned > 0, writes > 0).
//   S2 GARDEN SEVERE STORM: a STORM front on the garden world drives the
//      L1 onset burst + vortex/gust fields — chunks spawn and collide in
//      real time (debris.stats.onsetBursts > 0, chunksSpawned > 0).
//   S3 CYBER CONTRAST: the same METEORS front in CYBER resolves the
//      cyber-neon palette (cyan flash / magenta spark). Theme isolation:
//      the GARDEN palette and the CYBER palette are disjoint — no green in
//      CYBER, no cyan/magenta in GARDEN.
//   S4 2D FALLBACK: the ?renderer=2d client shows the GARDEN METEORS
//      front with the same jade palette resolution and zero errors.
//   ERROR CONTRACT: zero page errors and zero unwhitelisted console
//      errors across every session.
//
// Reproduction (repo root):
//   npm --prefix ui ci
//   npm --prefix ui run build
//   cargo build --target wasm32-wasip2 --release
//   spin up --listen 127.0.0.1:3012 &
//   npm --prefix ui run meteor:e2e -- --base-url http://127.0.0.1:3012
//
// Browser resolution mirrors director-front-persist-e2e.mjs:
// $WORM_UI_BROWSER → ms-playwright cache → system chromium. Output (PNGs +
// manifest) lands in gitignored ui/visual-out/garden-meteor/.
// Exit: 0 all contracts held, 1 contract failure, 2 setup error.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));
const UI_DIR = resolve(SCRIPT_DIR, "..");

const VIEWPORT = { width: 1280, height: 800 };
// Seed pinned by the scratch draw sweep: GARDEN rolls a METEORS front.
const GARDEN_METEOR_SEED = 2218;
// A GARDEN seed that rolls a STORM front (severe-wind onset).
const GARDEN_STORM_SEED = 2218;
const PAGE_TIMEOUT_MS = 60_000;
const BOOT_TIMEOUT_MS = 90_000;
// Real-time settle windows for the render loop to run meteor blasts / storm
// onset before we read the debris census back.
const METEOR_SETTLE_MS = 5_000;
const STORM_SETTLE_MS = 3_500;

const BROWSER_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
];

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
const meteorStyle = (page) => page.evaluate(() => window.__meteorStyle());
const debris = (page) => page.evaluate(() => {
  const d = window.__voxelDebug ? window.__voxelDebug().debris : null;
  return d;
});
const forceFront = (page) => page.evaluate(() => window.__directorForce("WEATHER_FRONT"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function enterSandbox(page, seed) {
  await page.fill("#sandbox-seed", String(seed));
  const st = await page.evaluate(() => window.__sandboxState());
  if (!st.on) await page.click("#btn-sandbox");
  else if (st.seed !== (seed | 0)) await page.click("#btn-sandbox-seed");
  // Poll only for the sandbox to be live — NO settleUi here on purpose. The
  // weather-coat lane starts coating the focus district a few ticks after
  // the GARDEN RAIN hint lands, and a coated focus district (>= cap) makes
  // the WEATHER_FRONT lane non-actionable. We force the front inside the
  // sustain window, before the cap can trip.
  await page.waitForFunction((s) => {
    const x = window.__sandboxState();
    return x.on && x.seed === (s | 0);
  }, seed, { polling: 100, timeout: 30_000 });
}

async function clickTheme(page, theme) {
  await page.click(`[data-attr="theme"] [data-val="${theme}"]`);
}

// Force a WEATHER_FRONT and, if the focus district is already at the coat
// cap (front not actionable), clear the ledger's coatings and retry once.
// The retry is deterministic: a cleared ledger reports coated=0, so the
// forced front always fires on the second attempt.
async function forceMeteorFront(page) {
  let r = await forceFront(page);
  if (r && r.fired) return r;
  if (r && r.skipped && /not actionable/.test(r.skipped)) {
    await page.evaluate(() => window.__ledgerClear && window.__ledgerClear());
    r = await forceFront(page);
  }
  return r;
}

function check(failures, cond, msg) {
  if (!cond) failures.push(msg);
  return !!cond;
}

// A hex color is "green-dominant" when its green channel strictly exceeds
// both red and blue — the jade/emerald signature.
function greenDominant(hex) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return g > r && g > b;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    throw new SetupError("playwright-core is not installed — run: npm --prefix ui ci");
  }
  const browserInfo = resolveBrowser();
  const bundle = await preflight(opts.baseUrl);
  const outDir = resolve(process.cwd(), opts.out || join(UI_DIR, "visual-out", "garden-meteor"));
  mkdirSync(outDir, { recursive: true });

  console.log(`worm#220 garden-meteor e2e — ${opts.baseUrl} → ${outDir}`);
  console.log(`browser: ${browserInfo.path} (${browserInfo.source})`);
  console.log(`bundle sha256: ${bundle.localSha256.slice(0, 16)}… (served == built)`);

  const failures = [];
  const evidence = {};
  const browser = await chromium.launch({ executablePath: browserInfo.path, args: BROWSER_ARGS, headless: true });

  try {
    // ---- Session 1: GARDEN native METEOR + real-time blast damage (3D) --
    {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      await context.route("**/api/world/**", (route) => route.abort());
      const page = await context.newPage();
      const entry = { errors: [], consoleErrors: [] };
      trackErrors(page, entry);

      await boot(page, opts.baseUrl + "/");
      await enterSandbox(page, GARDEN_METEOR_SEED);
      await clickTheme(page, "GARDEN");

      const fired = await forceMeteorFront(page);
      evidence.s1_fire = fired;
      check(failures, fired && fired.ok && fired.fired && fired.fired.lane === "WEATHER_FRONT",
        `S1: WEATHER_FRONT did not fire: ${JSON.stringify(fired)}`);
      check(failures, fired && fired.fired && fired.fired.weather === "METEORS",
        `S1: seed ${GARDEN_METEOR_SEED} in GARDEN must roll METEORS, got ${fired && fired.fired && fired.fired.weather}`);

      let w = await weather(page);
      const ms = await meteorStyle(page);
      evidence.s1_weather = w;
      evidence.s1_meteorStyle = ms;
      check(failures, w.weather === "METEORS", `S1: game.env.weather=${w.weather} (expected METEORS)`);
      check(failures, w.theme === "GARDEN", `S1: theme=${w.theme} (expected GARDEN)`);
      check(failures, ms.id === "garden-jade", `S1: meteor style id=${ms.id} (expected garden-jade)`);
      check(failures, greenDominant(ms.flash), `S1: GARDEN flash ${ms.flash} is green`);
      check(failures, greenDominant(ms.sparkA), `S1: GARDEN sparkA ${ms.sparkA} is green`);
      check(failures, greenDominant(ms.sparkB), `S1: GARDEN sparkB ${ms.sparkB} is green`);
      check(failures, greenDominant(ms.sheet), `S1: GARDEN sheet ${ms.sheet} is green`);
      await settleUi(page);
      await page.screenshot({ path: join(outDir, "s1-garden-meteor-front.png"), timeout: PAGE_TIMEOUT_MS });

      // Let the render loop run: fast meteors land, the blast lane fires,
      // chunks fly and collide with GARDEN structures → live DAMAGE.
      await sleep(METEOR_SETTLE_MS);
      const d = await debris(page);
      evidence.s1_debris = d;
      check(failures, d && d.stats && d.stats.blasts > 0,
        `S1: meteor blast lane must fire (blasts=${d && d.stats && d.stats.blasts})`);
      check(failures, d && d.stats && d.stats.chunksSpawned > 0,
        `S1: blast must spawn flying chunks (chunksSpawned=${d && d.stats && d.stats.chunksSpawned})`);
      check(failures, d && d.stats && d.stats.writes > 0,
        `S1: chunk impacts must write live DAMAGE (writes=${d && d.stats && d.stats.writes})`);
      await page.screenshot({ path: join(outDir, "s1-garden-meteor-debris.png"), timeout: PAGE_TIMEOUT_MS });

      const bad = badConsole(entry);
      evidence.s1_errors = { pageErrors: entry.errors.length, consoleErrors: entry.consoleErrors.length, unwhitelisted: bad };
      if (entry.errors.length || bad.length) {
        failures.push(`S1: ${entry.errors.length} page error(s), ${bad.length} unwhitelisted console error(s)`);
      }
      await context.close();
    }

    // ---- Session 2: GARDEN severe storm real-time physical debris (3D) ---
    {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      await context.route("**/api/world/**", (route) => route.abort());
      const page = await context.newPage();
      const entry = { errors: [], consoleErrors: [] };
      trackErrors(page, entry);

      await boot(page, opts.baseUrl + "/");
      await enterSandbox(page, GARDEN_STORM_SEED);
      await clickTheme(page, "GARDEN");
      // Drive a STORM front through the weather menu (the real product path).
      await page.click('[data-attr="weather"] [data-val="STORM"]');
      await settleUi(page);
      let w = await weather(page);
      evidence.s2_weather = w;
      check(failures, w.weather === "STORM", `S2: game.env.weather=${w.weather} (expected STORM)`);

      // Let the render loop run: STORM arrival tears the L1 onset cluster
      // and the vortex/gust fields keep chunks airborne.
      await sleep(STORM_SETTLE_MS);
      const d = await debris(page);
      evidence.s2_debris = d;
      check(failures, d && d.stats && d.stats.onsetBursts > 0,
        `S2: storm onset burst must fire (onsetBursts=${d && d.stats && d.stats.onsetBursts})`);
      check(failures, d && d.stats && d.stats.chunksSpawned > 0,
        `S2: storm must spawn flying chunks (chunksSpawned=${d && d.stats && d.stats.chunksSpawned})`);
      await page.screenshot({ path: join(outDir, "s2-garden-storm-debris.png"), timeout: PAGE_TIMEOUT_MS });

      const bad = badConsole(entry);
      evidence.s2_errors = { pageErrors: entry.errors.length, consoleErrors: entry.consoleErrors.length, unwhitelisted: bad };
      if (entry.errors.length || bad.length) {
        failures.push(`S2: ${entry.errors.length} page error(s), ${bad.length} unwhitelisted console error(s)`);
      }
      await context.close();
    }

    // ---- Session 3: CYBER contrast + theme isolation (3D) ---------------
    {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      await context.route("**/api/world/**", (route) => route.abort());
      const page = await context.newPage();
      const entry = { errors: [], consoleErrors: [] };
      trackErrors(page, entry);

      await boot(page, opts.baseUrl + "/");
      await enterSandbox(page, GARDEN_METEOR_SEED);
      await clickTheme(page, "CYBER");
      const ms = await meteorStyle(page);
      evidence.s3_cyberStyle = ms;
      check(failures, ms.id === "cyber-neon", `S3: CYBER meteor style id=${ms.id} (expected cyber-neon)`);
      check(failures, ms.flash === "#22d3ee", `S3: CYBER flash stays neon cyan (${ms.flash})`);
      // Theme isolation: the CYBER palette carries no green-dominant colors.
      check(failures, !greenDominant(ms.flash), "S3: CYBER flash must not be green");
      check(failures, !greenDominant(ms.sparkA) && !greenDominant(ms.sparkB),
        "S3: CYBER sparks must not be green (no GARDEN bleed)");
      await settleUi(page);
      await page.screenshot({ path: join(outDir, "s3-cyber-meteor-contrast.png"), timeout: PAGE_TIMEOUT_MS });

      const bad = badConsole(entry);
      evidence.s3_errors = { pageErrors: entry.errors.length, consoleErrors: entry.consoleErrors.length, unwhitelisted: bad };
      if (entry.errors.length || bad.length) {
        failures.push(`S3: ${entry.errors.length} page error(s), ${bad.length} unwhitelisted console error(s)`);
      }
      await context.close();
    }

    // ---- Session 4: 2D fallback + unaffected (GARDEN METEORS) ----------
    {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      await context.route("**/api/world/**", (route) => route.abort());
      const page = await context.newPage();
      const entry = { errors: [], consoleErrors: [] };
      trackErrors(page, entry);

      await boot(page, opts.baseUrl + "/?renderer=2d");
      await enterSandbox(page, GARDEN_METEOR_SEED);
      const mode = await page.evaluate(() => window.__sandboxState().mode);
      evidence.s4_mode = mode;
      check(failures, mode === "2d", `S4: expected 2d fallback mode, got ${mode}`);
      await clickTheme(page, "GARDEN");
      const fired = await forceMeteorFront(page);
      evidence.s4_fire = fired;
      check(failures, fired && fired.fired && fired.fired.weather === "METEORS",
        `S4: 2D client seed ${GARDEN_METEOR_SEED} must roll METEORS, got ${JSON.stringify(fired && fired.fired)}`);
      const ms = await meteorStyle(page);
      evidence.s4_meteorStyle = ms;
      check(failures, ms.id === "garden-jade", `S4: 2D GARDEN still resolves garden-jade (${ms.id})`);
      await settleUi(page);
      await page.screenshot({ path: join(outDir, "s4-2d-garden-meteor.png"), timeout: PAGE_TIMEOUT_MS });

      const bad = badConsole(entry);
      evidence.s4_errors = { pageErrors: entry.errors.length, consoleErrors: entry.consoleErrors.length, unwhitelisted: bad };
      if (entry.errors.length || bad.length) {
        failures.push(`S4: ${entry.errors.length} page error(s), ${bad.length} unwhitelisted console error(s)`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }

  const manifest = {
    harness: "worm#220 garden-meteor e2e",
    gitSha: gitCommit(),
    bundleSha256: bundle.localSha256,
    baseUrl: opts.baseUrl,
    viewport: VIEWPORT,
    mode: "3d (S1/S2/S3) + 2d fallback (S4)",
    seeds: { gardenMeteor: GARDEN_METEOR_SEED, gardenStorm: GARDEN_STORM_SEED },
    evidence,
    failures,
    passed: failures.length === 0,
  };
  const manifestPath = join(outDir, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  console.log(`manifest: ${manifestPath}`);
  if (failures.length) {
    console.error(`FAIL (${failures.length}):`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log("PASS — GARDEN renders a theme-native jade meteor with real-time blast debris + live DAMAGE writes, severe storms tear chunks in real time, CYBER keeps its neon palette (no bleed), 2D fallback unaffected, error contract clean.");
}

main().catch((e) => {
  if (e instanceof SetupError) {
    console.error(`SETUP ERROR: ${e.message}`);
    process.exit(2);
  }
  console.error(`UNEXPECTED: ${e && e.stack || e}`);
  process.exit(2);
});
