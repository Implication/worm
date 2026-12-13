#!/usr/bin/env node
// worm#217 — Director-front persistence: Chromium evidence against the
// built Spin client.
//
// Proves the acceptance criteria of issue #217 in the REAL product (`/`,
// JS/Three.js) with pinned parameters (viewport, seeds, mode — same
// harness pattern as worm#198's residents-toggle e2e):
//
//   S1 THEME ROUND-TRIP: a METEORS front rolled in CYBER (seed 2120)
//      survives CYBER→GARDEN→VOLCANO→CYBER. worm#220 made GARDEN a native
//      METEORS supporter (jade styling), so GARDEN renders the front itself;
//      VOLCANO renders its supported fallback (EMBERFALL) WITHOUT cancelling
//      the front, and returning to CYBER restores METEORS in game.env, the
//      #pill-weather pill AND the weather-menu selection.
//   S2 LEDGER PERSISTENCE: two ledgers keep independent fronts — leaving
//      ledger A (METEORS) resolves its front off the incoming ledger's
//      display; B (2114, AURORA) fires its own; returning to A while
//      A's front is still inside its duration restores METEORS, and
//      returning to B restores AURORA (each ledger's OWN front).
//   S2b EXPIRED-WHILE-AWAY: a front fired on ledger C at directorSpeed 4
//      (tickMs = 52/4 = 13ms ⇒ window 2.9–6.2s) is left live, and after
//      the window elapses, returning resolves cleanly to its baseline
//      (unconditional resync-owned restore) with no active front.
//   S3 2D FALLBACK + UNAFFECTED BEHAVIOR: the ?renderer=2d client shows
//      the same S1 round-trip, and with NO front active the pre-#217
//      theme-hop contract is unchanged (hints apply, no front magic).
//   ERROR CONTRACT: zero page errors and zero unwhitelisted console
//      errors across every session.
//
// Reproduction (repo root):
//   npm --prefix ui ci
//   npm --prefix ui run build
//   cargo build --target wasm32-wasip2 --release
//   spin up --listen 127.0.0.1:3012 &
//   npm --prefix ui run fronts:e2e -- --base-url http://127.0.0.1:3012
//
// Browser resolution mirrors residents-toggle-e2e.mjs: $WORM_UI_BROWSER →
// ms-playwright cache → system chromium. Output (PNGs + manifest) lands in
// gitignored ui/visual-out/director-front-persist/.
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
// Deterministic front draws pinned by ui/test/{world-director,weather-menu-sync}.test.mjs.
const LEDGER_A = 2120; // CYBER rolls METEORS (gated off GARDEN + VOLCANO)
const LEDGER_B = 2114; // CYBER rolls AURORA
const LEDGER_C = 2130; // fresh ledger for the expired-while-away proof
const EXPIRY_SPEED = 4; // tickMs = SPEED_MS.TURBO(52)/4 = 13ms ⇒ window 2.86–6.24s
const EXPIRY_SLEEP_MS = 8_000; // > max window (480 ticks × 13ms)
const PAGE_TIMEOUT_MS = 60_000;
const BOOT_TIMEOUT_MS = 90_000;

const BROWSER_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
];

// Same environment-noise allowlist rationale as residents-toggle-e2e.mjs:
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
  // (worm#128 pattern). Weather-front persistence reads Date.now() ONLY at
  // the game.js seam for the cross-ledger expiry window — the harness
  // controls that window through directorSpeed + real sleeps, not through
  // the frame clock, so the stub does not distort the contract.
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
const step = (page, n = 1) => page.evaluate((k) => window.__stepWorm(k), n);
const forceFront = (page) => page.evaluate(() => window.__directorForce("WEATHER_FRONT"));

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

async function switchLedger(page, seed) {
  await page.fill("#sandbox-seed", String(seed));
  await page.click("#btn-sandbox-seed");
  // One sim step drives the director's world resync (remember the leaving
  // front, adopt the incoming ledger's memory) — the boundary the issue is
  // about. No settleUi here on purpose: the fire→return window must stay
  // small relative to the front's wall-clock persistence window.
  await step(page, 1);
}

async function clickTheme(page, theme) {
  await page.click(`[data-attr="theme"] [data-val="${theme}"]`);
}

function check(failures, cond, msg) {
  if (!cond) failures.push(msg);
  return !!cond;
}

function checkWeatherSync(failures, tag, w, expected, frontWeather) {
  check(failures, w.weather === expected,
    `${tag}: game.env.weather=${w.weather} (expected ${expected})`);
  check(failures, w.pill === expected,
    `${tag}: #pill-weather=${w.pill} (expected ${expected})`);
  check(failures, w.menuSelection === expected,
    `${tag}: weather menu selection=${w.menuSelection} (expected ${expected})`);
  if (frontWeather === null) {
    check(failures, w.activeFront === null,
      `${tag}: expected no active front, got ${JSON.stringify(w.activeFront)}`);
  } else {
    check(failures, !!w.activeFront && w.activeFront.weather === frontWeather,
      `${tag}: active front ${JSON.stringify(w.activeFront)} (expected weather ${frontWeather})`);
  }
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
  const outDir = resolve(process.cwd(), opts.out || join(UI_DIR, "visual-out", "director-front-persist"));
  mkdirSync(outDir, { recursive: true });

  console.log(`worm#217 director-front-persist e2e — ${opts.baseUrl} → ${outDir}`);
  console.log(`browser: ${browserInfo.path} (${browserInfo.source})`);
  console.log(`bundle sha256: ${bundle.localSha256.slice(0, 16)}… (served == built)`);

  const failures = [];
  const evidence = {};
  const browser = await chromium.launch({ executablePath: browserInfo.path, args: BROWSER_ARGS, headless: true });

  try {
    // ---- Session 1: theme round-trip with a live METEORS front (3D) ----
    {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      await context.route("**/api/world/**", (route) => route.abort());
      await context.addInitScript(makeInitScript());
      const page = await context.newPage();
      const entry = { errors: [], consoleErrors: [] };
      trackErrors(page, entry);

      await boot(page, opts.baseUrl + "/");
      await enterSandbox(page, LEDGER_A);

      const fired = await forceFront(page);
      evidence.s1_fire = fired;
      if (check(failures, fired && fired.ok && fired.fired && fired.fired.lane === "WEATHER_FRONT",
        `S1: WEATHER_FRONT did not fire: ${JSON.stringify(fired)}`)) {
        check(failures, fired.fired.weather === "METEORS",
          `S1: seed ${LEDGER_A} in CYBER must roll METEORS, got ${fired.fired.weather}`);
      }
      let w = await weather(page);
      evidence.s1_meteors = w;
      checkWeatherSync(failures, "S1 CYBER/METEORS live", w, "METEORS", "METEORS");
      await settleUi(page);
      await page.screenshot({ path: join(outDir, "s1-cyber-meteors.png"), timeout: PAGE_TIMEOUT_MS });

      await clickTheme(page, "GARDEN");
      w = await weather(page);
      evidence.s1_garden = w;
      // worm#220: GARDEN supports METEORS natively — the front renders as
      // METEORS (jade styling), no RAIN fallback.
      checkWeatherSync(failures, "S1 GARDEN native (front survives)", w, "METEORS", "METEORS");

      await clickTheme(page, "VOLCANO");
      w = await weather(page);
      evidence.s1_volcano = w;
      checkWeatherSync(failures, "S1 VOLCANO fallback (front survives)", w, "EMBERFALL", "METEORS");

      await clickTheme(page, "CYBER");
      w = await weather(page);
      evidence.s1_cyber_restored = w;
      checkWeatherSync(failures, "S1 CYBER restore", w, "METEORS", "METEORS");
      await settleUi(page);
      await page.screenshot({ path: join(outDir, "s1-cyber-restored.png"), timeout: PAGE_TIMEOUT_MS });

      const bad = badConsole(entry);
      evidence.s1_errors = { pageErrors: entry.errors.length, consoleErrors: entry.consoleErrors.length, unwhitelisted: bad };
      if (entry.errors.length || bad.length) {
        failures.push(`S1: ${entry.errors.length} page error(s), ${bad.length} unwhitelisted console error(s)`);
      }
      await context.close();
    }

    // ---- Session 2: per-ledger front persistence (3D) ------------------
    {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      await context.route("**/api/world/**", (route) => route.abort());
      await context.addInitScript(makeInitScript());
      const page = await context.newPage();
      const entry = { errors: [], consoleErrors: [] };
      trackErrors(page, entry);

      await boot(page, opts.baseUrl + "/");
      await enterSandbox(page, LEDGER_A);

      // A fires METEORS.
      const fa = await forceFront(page);
      evidence.s2_fireA = fa;
      check(failures, fa && fa.fired && fa.fired.weather === "METEORS",
        `S2: ledger A must roll METEORS, got ${JSON.stringify(fa && fa.fired)}`);

      // Switch to ledger B: A's live front resolves OFF B's display
      // (leaving resolution, match-guarded) — B runs with no front.
      await switchLedger(page, LEDGER_B);
      let w = await weather(page);
      evidence.s2_onB_afterLeave = w;
      check(failures, w.activeFront === null,
        `S2: B must run with no front after leaving A, got ${JSON.stringify(w.activeFront)}`);
      check(failures, w.weather !== "METEORS",
        "S2: A's METEORS must not stick on ledger B");
      check(failures, w.weather === w.pill && w.weather === w.menuSelection,
        `S2: HUD desync on B after leave: env=${w.weather} pill=${w.pill} menu=${w.menuSelection}`);

      // B fires its OWN front (AURORA).
      const fb = await forceFront(page);
      evidence.s2_fireB = fb;
      check(failures, fb && fb.fired && fb.fired.weather === "AURORA",
        `S2: ledger B must roll AURORA, got ${JSON.stringify(fb && fb.fired)}`);
      w = await weather(page);
      checkWeatherSync(failures, "S2 B/AURORA live", w, "AURORA", "AURORA");

      // Return to A while A's front is still inside its duration → restored.
      await switchLedger(page, LEDGER_A);
      w = await weather(page);
      evidence.s2_backToA = w;
      checkWeatherSync(failures, "S2 return to A (unexpired)", w, "METEORS", "METEORS");
      await settleUi(page);
      await page.screenshot({ path: join(outDir, "s2-ledger-a-restored.png"), timeout: PAGE_TIMEOUT_MS });

      // Return to B → B's OWN front (AURORA), not A's.
      await switchLedger(page, LEDGER_B);
      w = await weather(page);
      evidence.s2_backToB = w;
      checkWeatherSync(failures, "S2 return to B (unexpired)", w, "AURORA", "AURORA");
      await settleUi(page);
      await page.screenshot({ path: join(outDir, "s2-ledger-b-restored.png"), timeout: PAGE_TIMEOUT_MS });

      // ---- S2b: expired-while-away resolves cleanly to baseline -------
      // Speed 4 ⇒ tickMs = 52/4 = 13ms ⇒ a 220–480-tick front lives
      // 2.86–6.24s of wall clock. Fire on a fresh ledger C, leave it live,
      // outlast the window, return.
      await page.evaluate((sp) => window.__directorSpeed(sp), EXPIRY_SPEED);
      await switchLedger(page, LEDGER_C);
      const fc = await forceFront(page);
      evidence.s2b_fireC = fc;
      const cBaseline = fc && fc.fired ? fc.fired.baseline : null;
      const cWeather = fc && fc.fired ? fc.fired.weather : null;
      check(failures, fc && fc.fired && fc.fired.lane === "WEATHER_FRONT",
        `S2b: ledger C front did not fire: ${JSON.stringify(fc)}`);
      w = await weather(page);
      check(failures, w.weather === cWeather,
        `S2b: C shows its own front (${cWeather}), got ${w.weather}`);

      // Leave C while its front is live (well inside the ≥2.86s window).
      await switchLedger(page, LEDGER_A);
      evidence.s2b_leftC = await weather(page);

      // Outlast C's persistence window, then return.
      await new Promise((r) => setTimeout(r, EXPIRY_SLEEP_MS));
      await switchLedger(page, LEDGER_C);
      w = await weather(page);
      evidence.s2b_returnC_expired = w;
      check(failures, w.activeFront === null,
        `S2b: expired-while-away must leave no active front, got ${JSON.stringify(w.activeFront)}`);
      check(failures, w.weather === cBaseline,
        `S2b: returning after expiry must resolve to C's baseline ${cBaseline}, got ${w.weather}`);
      check(failures, w.weather === w.pill && w.weather === w.menuSelection,
        `S2b: HUD desync after expiry: env=${w.weather} pill=${w.pill} menu=${w.menuSelection}`);
      await settleUi(page);
      await page.screenshot({ path: join(outDir, "s2b-ledger-c-expired.png"), timeout: PAGE_TIMEOUT_MS });

      const bad = badConsole(entry);
      evidence.s2_errors = { pageErrors: entry.errors.length, consoleErrors: entry.consoleErrors.length, unwhitelisted: bad };
      if (entry.errors.length || bad.length) {
        failures.push(`S2: ${entry.errors.length} page error(s), ${bad.length} unwhitelisted console error(s)`);
      }
      await context.close();
    }

    // ---- Session 3: 2D fallback round-trip + unaffected no-front hops --
    {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      await context.route("**/api/world/**", (route) => route.abort());
      await context.addInitScript(makeInitScript());
      const page = await context.newPage();
      const entry = { errors: [], consoleErrors: [] };
      trackErrors(page, entry);

      await boot(page, opts.baseUrl + "/?renderer=2d");
      await enterSandbox(page, LEDGER_A);
      const mode = await page.evaluate(() => window.__sandboxState().mode);
      evidence.s3_mode = mode;
      check(failures, mode === "2d", `S3: expected 2d fallback mode, got ${mode}`);

      const fired = await forceFront(page);
      evidence.s3_fire = fired;
      check(failures, fired && fired.fired && fired.fired.weather === "METEORS",
        `S3: 2D client seed ${LEDGER_A} must roll METEORS, got ${JSON.stringify(fired && fired.fired)}`);
      await clickTheme(page, "GARDEN");
      let w = await weather(page);
      evidence.s3_garden = w;
      // worm#220: GARDEN renders the METEORS front natively in 2D too.
      checkWeatherSync(failures, "S3 2D GARDEN native", w, "METEORS", "METEORS");
      await clickTheme(page, "CYBER");
      w = await weather(page);
      evidence.s3_cyber_restored = w;
      checkWeatherSync(failures, "S3 2D CYBER restore", w, "METEORS", "METEORS");
      await settleUi(page);
      await page.screenshot({ path: join(outDir, "s3-2d-cyber-restored.png"), timeout: PAGE_TIMEOUT_MS });

      // Unaffected contract: with NO front active, theme hops behave exactly
      // as before #217 — the theme hint applies, no front restore happens.
      await page.evaluate(() => window.__directorReset());
      w = await weather(page);
      evidence.s3_nofront_afterReset = w;
      check(failures, w.activeFront === null,
        `S3: __directorReset must leave no active front, got ${JSON.stringify(w.activeFront)}`);
      await clickTheme(page, "GARDEN");
      w = await weather(page);
      evidence.s3_nofront_garden = w;
      checkWeatherSync(failures, "S3 no-front GARDEN hop (hint)", w, "RAIN", null);
      await clickTheme(page, "VOLCANO");
      w = await weather(page);
      evidence.s3_nofront_volcano = w;
      checkWeatherSync(failures, "S3 no-front VOLCANO hop (hint)", w, "EMBERFALL", null);

      const bad = badConsole(entry);
      evidence.s3_errors = { pageErrors: entry.errors.length, consoleErrors: entry.consoleErrors.length, unwhitelisted: bad };
      if (entry.errors.length || bad.length) {
        failures.push(`S3: ${entry.errors.length} page error(s), ${bad.length} unwhitelisted console error(s)`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }

  const manifest = {
    harness: "worm#217 director-front-persist e2e",
    gitSha: gitCommit(),
    bundleSha256: bundle.localSha256,
    baseUrl: opts.baseUrl,
    viewport: VIEWPORT,
    mode: "3d (S1/S2) + 2d fallback (S3)",
    seeds: { ledgerA: LEDGER_A, ledgerB: LEDGER_B, ledgerC: LEDGER_C },
    expiry: { directorSpeed: EXPIRY_SPEED, tickMs: 52 / EXPIRY_SPEED, sleepMs: EXPIRY_SLEEP_MS },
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
  console.log("PASS — theme round-trip restores METEORS with HUD in sync, ledgers keep independent fronts, expired-while-away resolves to baseline, 2D fallback + no-front hops unaffected, error contract clean.");
}

main().catch((e) => {
  if (e instanceof SetupError) {
    console.error(`SETUP ERROR: ${e.message}`);
    process.exit(2);
  }
  console.error(`UNEXPECTED: ${e && e.stack || e}`);
  process.exit(2);
});
