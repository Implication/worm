#!/usr/bin/env node
// worm#219 — CYBER physical destruction: Chromium evidence against the
// built Spin client.
//
// Proves the acceptance criteria of issue #219 in the REAL product (`/`,
// JS/Three.js) with pinned parameters (viewport, seed, mode — same harness
// pattern as worm#217's director-front e2e):
//
//   S1 CYBER HURRICANE: the visible tornado funnels are the vortex force
//      sources (debris.tornadoCoupled), they TEAR roof chunks off live
//      structures (debris.stats.rips > 0, chunks flying), and chunk impacts
//      write real-time ledger damage (debris.lane.writes > 0) — destruction
//      beyond flicker/shake/smoke.
//   S2 CYBER METEORS: a meteor impact writes DIRECT structural damage at
//      the struck slot (debris.stats.directMeteorWrites > 0), blasts rubble,
//      and spawns a shockwave ring.
//   S3 CYBER SNOWSTORM grid blackout: before (grid fully lit,
//      offFraction 0) → during (cold peak: whole grid dark, offFraction ~1)
//      → after (front clears: staggered recovery back to the exact baseline,
//      offFraction 0, storm idle). Screenshots at each stage.
//   S4 FALLBACK + UNAFFECTED: the ?renderer=2d client boots clean, and in
//      GARDEN/VOLCANO the blizzard gate stays OFF (no CYBER grid writes).
//   ERROR CONTRACT: zero page errors and zero unwhitelisted console errors
//      across every session.
//
// Reproduction (repo root):
//   npm --prefix ui ci
//   npm --prefix ui run build
//   cargo build --target wasm32-wasip2 --release
//   spin up --listen 127.0.0.1:3017 &
//   npm --prefix ui run destruction:e2e -- --base-url http://127.0.0.1:3017
//
// Browser resolution mirrors director-front-persist-e2e.mjs:
// $WORM_UI_BROWSER → ms-playwright cache → system chromium.
// Output (PNGs + manifest) lands in gitignored ui/visual-out/cyber-destruction/.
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
const SEED = 2190;                 // CYBER sandbox seed pinned for this run
const DT = 1 / 60;
const RAMP_FRAMES = 18 * 60 + 120; // BG_RAMP_S (18s) + settle margin
const RECOVER_FRAMES = 10 * 60 + 240; // BG_RECOVER_S (10s) + stagger cap margin
const TORNADO_BUDGET = 900;        // frames allowed to find rips + impacts
const METEOR_BUDGET = 1800;        // frames allowed to find a direct write
const PAGE_TIMEOUT_MS = 60_000;
const BOOT_TIMEOUT_MS = 90_000;

const BROWSER_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
];

// Same environment-noise allowlist rationale as the #217/#198 harnesses:
// the harness aborts /api/world/** (isolation), Spin 404s /favicon.ico,
// and CDN flaps are recovered by the product's fallback chain.
const CONSOLE_ALLOWLIST = [
  /net::ERR_FAILED/,
  /net::ERR_NETWORK_CHANGED/,
  /favicon\.ico/,
];

class SetupError extends Error {}

function parseArgs(argv) {
  const opts = { baseUrl: "http://127.0.0.1:3017", out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base-url") opts.baseUrl = argv[++i];
    else if (a === "--out") opts.out = argv[++i];
    else throw new SetupError(`unknown arg: ${a}`);
  }
  return opts;
}

function readdirSafe(p) {
  try { return readdirSync(p); } catch { return []; }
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

async function preflight(baseUrl) {
  try {
    const res = await fetch(baseUrl + "/healthz", { signal: AbortSignal.timeout(10_000) });
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    throw new SetupError(
      `Spin not reachable at ${baseUrl} (${e.message}). Build + serve first:\n` +
      `  npm --prefix ui run build && cargo build --target wasm32-wasip2 --release && spin up --listen 127.0.0.1:3017 &`);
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
  // (worm#128 pattern) through __voxelStep, so the blizzard ramp and the
  // tornado rip windows advance on the harness clock, not the wall clock.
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

const vdbg = (page) => page.evaluate(() => window.__voxelDebug());
const debrisOf = (page) => page.evaluate(() => window.__voxelDebug().debris || null);
const blizzardOf = (page) => page.evaluate(() => {
  const d = window.__voxelDebug();
  return (d.cityFx && d.cityFx.blizzard) || null;
});
const pump = (page, frames, dt = DT) =>
  page.evaluate(([n, d]) => window.__voxelStep(n, d), [frames, dt]);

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

async function clickWeather(page, weather) {
  await page.click(`[data-attr="weather"] [data-val="${weather}"]`);
  await settleUi(page);
  const w = await page.evaluate(() => window.__weatherState());
  if (w.weather !== weather) {
    throw new SetupError(`weather pick did not stick: asked ${weather}, env is ${w.weather}`);
  }
}

function check(failures, cond, msg) {
  if (!cond) failures.push(msg);
  return !!cond;
}

/**
 * Screenshot with settle + retry. Swiftshader compositing of the full CYBER
 * scene can starve the capture path; a short idle plus a generous timeout
 * recovers it. Returns true when the PNG landed.
 */
async function shot(page, outDir, name, tries = 3) {
  for (let i = 1; i <= tries; i++) {
    try {
      await page.evaluate(() => new Promise((r) => setTimeout(r, 500)));
      await page.screenshot({ path: join(outDir, name), timeout: 120_000 });
      return true;
    } catch (e) {
      console.error(`  screenshot ${name} attempt ${i} failed: ${String(e.message).split("\n")[0]}`);
    }
  }
  return false;
}

/**
 * Pump frames in chunks until `pred(debug)` is true or the budget is spent.
 * Returns { hit, frames, best, hitSnap } where `hitSnap` is the exact frame
 * that satisfied `pred` (the frame to assert on and screenshot) and `best`
 * is the highest-`score` frame seen (most dramatic scene).
 */
async function pumpUntil(page, budget, chunk, pred, score = () => 0) {
  let done = false, bestScore = -Infinity, best = null, hitSnap = null, spent = 0;
  while (spent < budget) {
    const n = Math.min(chunk, budget - spent);
    await pump(page, n);
    spent += n;
    const d = await debrisOf(page);
    if (d) {
      const s = score(d);
      if (s > bestScore) { bestScore = s; best = d; }
      if (pred(d)) { done = true; hitSnap = d; break; }
    }
  }
  return { hit: done, frames: spent, best, hitSnap: hitSnap || best };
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
  const outDir = resolve(process.cwd(), opts.out || join(UI_DIR, "visual-out", "cyber-destruction"));
  mkdirSync(outDir, { recursive: true });

  console.log(`worm#219 cyber-destruction e2e — ${opts.baseUrl} → ${outDir}`);
  console.log(`browser: ${browserInfo.path} (${browserInfo.source})`);
  console.log(`bundle sha256: ${bundle.localSha256.slice(0, 16)}… (served == built)`);

  const failures = [];
  const evidence = {};
  const browser = await chromium.launch({ executablePath: browserInfo.path, args: BROWSER_ARGS, headless: true });

  try {
    // ================= S1–S3: CYBER sandbox, 3D =================
    {
      const context = await browser.newContext({ viewport: VIEWPORT });
      await context.addInitScript(makeInitScript());
      const page = await context.newPage();
      const entry = { errors: [], consoleErrors: [] };
      trackErrors(page, entry);
      await boot(page, opts.baseUrl + "/");
      await enterSandbox(page, SEED);
      await clickTheme(page, "CYBER");
      await pump(page, 60);

      // ---- S1: HURRICANE — funnels rip roofs, impacts write damage ----
      await clickWeather(page, "HURRICANE");
      await pump(page, 30);
      const s1 = await pumpUntil(page, TORNADO_BUDGET, 30,
        (d) => d.tornadoCoupled && d.stats.rips >= 1 && d.stats.writes >= 1,
        (d) => d.flying + d.stats.rips * 2 + d.stats.writes * 3);
      evidence.s1_hurricane = { ...s1.hitSnap, framesPumped: s1.frames, hit: s1.hit };
      check(failures, s1.hit,
        `S1: hurricane funnel coupling never reached rips+ledger writes (pumped ${s1.frames} frames): `
        + JSON.stringify(s1.hitSnap && { coupled: s1.hitSnap.tornadoCoupled, vortices: s1.hitSnap.twisterVortices, rips: s1.hitSnap.stats.rips, writes: s1.hitSnap.stats.writes }));
      check(failures, !!s1.hitSnap && s1.hitSnap.tornadoCoupled === true,
        "S1: debris.tornadoCoupled must be true under CYBER HURRICANE with live funnels");
      check(failures, !!s1.hitSnap && s1.hitSnap.twisterVortices >= 1,
        "S1: at least one funnel must register a vortex at its axis");
      check(failures, !!s1.hitSnap && s1.hitSnap.stats.rips >= 1,
        `S1: funnel must tear roof chunks (rips=${s1.hitSnap && s1.hitSnap.stats.rips})`);
      check(failures, !!s1.hitSnap && s1.hitSnap.flying >= 1,
        `S1: torn chunks must be airborne (flying=${s1.hitSnap && s1.hitSnap.flying})`);
      check(failures, !!s1.hitSnap && s1.hitSnap.stats.writes >= 1,
        `S1: chunk impacts must write the ledger (writes=${s1.hitSnap && s1.hitSnap.stats.writes})`);
      if (s1.hitSnap) {
        check(failures, await shot(page, outDir, "s1-cyber-hurricane-debris.png"),
          "S1: screenshot s1-cyber-hurricane-debris.png was not captured");
      }

      // ---- S2: METEORS — direct structural writes + shockwave ----
      await clickWeather(page, "METEORS");
      await pump(page, 30);
      const s2 = await pumpUntil(page, METEOR_BUDGET, 30,
        (d) => d.stats.directMeteorWrites >= 1,
        (d) => d.stats.directMeteorWrites * 10 + d.shocksAlive * 2 + d.flying);
      evidence.s2_meteor = { ...s2.hitSnap, framesPumped: s2.frames, hit: s2.hit };
      check(failures, s2.hit,
        `S2: no direct meteor ledger write within ${METEOR_BUDGET} frames: `
        + JSON.stringify(s2.hitSnap && { writes: s2.hitSnap.stats.directMeteorWrites, blasts: s2.hitSnap.stats.blasts }));
      check(failures, !!s2.hitSnap && s2.hitSnap.stats.directMeteorWrites >= 1,
        `S2: the meteor body must write direct structural damage (directMeteorWrites=${s2.hitSnap && s2.hitSnap.stats.directMeteorWrites})`);
      check(failures, !!s2.hitSnap && s2.hitSnap.shocksAlive >= 1,
        "S2: a meteor impact must spawn a shockwave ring");
      check(failures, !!s2.hitSnap && s2.hitSnap.stats.blasts >= 1,
        "S2: a meteor impact must blast rubble");
      check(failures, await shot(page, outDir, "s2-cyber-meteor-impact.png"),
        "S2: screenshot s2-cyber-meteor-impact.png was not captured");

      const bad = badConsole(entry);
      evidence.s1_s2_errors = {
        pageErrors: entry.errors.length,
        consoleErrors: entry.consoleErrors.length,
        unwhitelisted: bad,
      };
      if (entry.errors.length || bad.length) {
        failures.push(`S1–S2: ${entry.errors.length} page error(s), ${bad.length} unwhitelisted console error(s)`);
      }
      await context.close();
    }

    // ============ S3: CYBER blizzard grid blackout (ARENA mode) ============
    // The fixed-origin CYBER city (window grids, neon signs, street lamps,
    // hazard strobes) is mounted in the ARENA, not the streamed sandbox
    // (citylife: nearOrigin = !game.sandbox), so the electrical-grid
    // blackout is proven here.
    {
      const context = await browser.newContext({ viewport: VIEWPORT });
      await context.addInitScript(makeInitScript());
      const page = await context.newPage();
      const entry = { errors: [], consoleErrors: [] };
      trackErrors(page, entry);
      await boot(page, opts.baseUrl + "/");
      await clickTheme(page, "CYBER");
      await pump(page, 60);
      const arena = await page.evaluate(() => ({ sandbox: window.__voxelDebug().sandbox }));
      evidence.s3_arena = arena;

      // ---- before: grid fully lit, no storm ----
      await clickWeather(page, "CLEAR");
      await pump(page, 240);
      const before = await blizzardOf(page);
      evidence.s3_before = before;
      check(failures, await shot(page, outDir, "s3-before-clear.png"),
        "S3: screenshot s3-before-clear.png was not captured");
      check(failures, !!before && before.gate === false && before.active === false,
        `S3(before): blizzard gate must be off under CLEAR, got ${JSON.stringify(before)}`);
      check(failures, !!before && before.offFraction === 0,
        `S3(before): grid must be fully lit before the storm, offFraction=${before && before.offFraction}`);

      // ---- paired control: snow live, grid still lit ----
      await clickWeather(page, "SNOWSTORM");
      await pump(page, 60);
      const early = await blizzardOf(page);
      evidence.s3_early = early;
      check(failures, !!early && early.active === true && early.offFraction === 0,
        `S3(early): grid must still be fully lit as the front arrives, got ${JSON.stringify(early)}`);
      check(failures, !!early && early.circuits > 0,
        `S3(early): the circuit space must be mapped (arena city mounted), got ${early && early.circuits}`);
      check(failures, await shot(page, outDir, "s3a-snowstorm-grid-live.png"),
        "S3: screenshot s3a-snowstorm-grid-live.png was not captured");

      // ---- cold peak: the grid is dark ----
      await pump(page, RAMP_FRAMES);
      const during = await blizzardOf(page);
      evidence.s3_during = during;
      check(failures, await shot(page, outDir, "s3b-snowstorm-grid-blackout.png"),
        "S3: screenshot s3b-snowstorm-grid-blackout.png was not captured");
      check(failures, !!during && during.gate === true && during.active === true,
        `S3(during): blizzard gate must be ON under CYBER SNOWSTORM, got ${JSON.stringify(during)}`);
      check(failures, !!during && during.severity >= 0.95,
        `S3(during): cold peak not reached (severity=${during && during.severity})`);
      check(failures, !!during && during.offFraction >= 0.9,
        `S3(during): most of the grid must be dark at the cold peak (offFraction=${during && during.offFraction})`);
      check(failures, !!during && during.applied === true,
        `S3(during): the blackout must be applied to the decor (applied=${during && during.applied})`);

      // ---- recovery: staggered restore back to the exact baseline ----
      await clickWeather(page, "CLEAR");
      await pump(page, RECOVER_FRAMES);
      const after = await blizzardOf(page);
      evidence.s3_after = after;
      check(failures, await shot(page, outDir, "s3-after-recovery.png"),
        "S3: screenshot s3-after-recovery.png was not captured");
      check(failures, !!after && after.active === false,
        `S3(after): storm state must be idle after recovery, got ${JSON.stringify(after)}`);
      check(failures, !!after && after.offFraction === 0,
        `S3(after): grid must be fully restored (offFraction=${after && after.offFraction})`);
      check(failures, !!after && after.applied === false,
        `S3(after): the baseline must have sprung back (applied=${after && after.applied})`);

      const bad = badConsole(entry);
      evidence.s3_errors = {
        pageErrors: entry.errors.length,
        consoleErrors: entry.consoleErrors.length,
        unwhitelisted: bad,
      };
      if (entry.errors.length || bad.length) {
        failures.push(`S3: ${entry.errors.length} page error(s), ${bad.length} unwhitelisted console error(s)`);
      }
      await context.close();
    }

    // ================= S4: 2D fallback boots clean =================
    {
      const context = await browser.newContext({ viewport: VIEWPORT });
      await context.addInitScript(makeInitScript());
      const page = await context.newPage();
      const entry = { errors: [], consoleErrors: [] };
      trackErrors(page, entry);
      await boot(page, opts.baseUrl + "/?renderer=2d");
      const mode = await page.evaluate(() => window.__voxelDebug().mode);
      evidence.s4_mode = mode;
      check(failures, mode === "2d", `S4: expected 2d fallback mode, got ${mode}`);
      await pump(page, 120);
      check(failures, await shot(page, outDir, "s4-2d-fallback.png"),
        "S4: screenshot s4-2d-fallback.png was not captured");

      const bad = badConsole(entry);
      evidence.s4_errors = {
        pageErrors: entry.errors.length,
        consoleErrors: entry.consoleErrors.length,
        unwhitelisted: bad,
      };
      if (entry.errors.length || bad.length) {
        failures.push(`S4: ${entry.errors.length} page error(s), ${bad.length} unwhitelisted console error(s)`);
      }
      await context.close();
    }

    // ============ S5: GARDEN / VOLCANO unaffected by the blizzard ============
    // Same SNOWSTORM front, non-CYBER themes: the CYBER electrical-grid
    // lane must never engage (gate/applied must not be true).
    {
      const context = await browser.newContext({ viewport: VIEWPORT });
      await context.addInitScript(makeInitScript());
      const page = await context.newPage();
      const entry = { errors: [], consoleErrors: [] };
      trackErrors(page, entry);
      await boot(page, opts.baseUrl + "/");

      await clickTheme(page, "GARDEN");
      await clickWeather(page, "SNOWSTORM");
      await pump(page, 240);
      const garden = await blizzardOf(page);
      evidence.s5_garden_blizzard = garden;
      check(failures, !garden || (garden.gate !== true && garden.applied !== true),
        `S5: GARDEN must not run the CYBER blizzard lane, got ${JSON.stringify(garden)}`);
      check(failures, await shot(page, outDir, "s5-garden-snowstorm.png"),
        "S5: screenshot s5-garden-snowstorm.png was not captured");

      await clickTheme(page, "VOLCANO");
      await pump(page, 240);
      const volcano = await blizzardOf(page);
      evidence.s5_volcano_blizzard = volcano;
      check(failures, !volcano || (volcano.gate !== true && volcano.applied !== true),
        `S5: VOLCANO must not run the CYBER blizzard lane, got ${JSON.stringify(volcano)}`);
      check(failures, await shot(page, outDir, "s5-volcano-snowstorm.png"),
        "S5: screenshot s5-volcano-snowstorm.png was not captured");

      const bad = badConsole(entry);
      evidence.s5_errors = {
        pageErrors: entry.errors.length,
        consoleErrors: entry.consoleErrors.length,
        unwhitelisted: bad,
      };
      if (entry.errors.length || bad.length) {
        failures.push(`S5: ${entry.errors.length} page error(s), ${bad.length} unwhitelisted console error(s)`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }

  const manifest = {
    harness: "worm#219 cyber-destruction e2e",
    gitSha: gitCommit(),
    bundleSha256: bundle.localSha256,
    baseUrl: opts.baseUrl,
    viewport: VIEWPORT,
    mode: "3d sandbox (S1–S2) + 3d arena (S3) + 2d fallback (S4) + 3d GARDEN/VOLCANO (S5)",
    seed: SEED,
    timings: { dt: DT, rampFrames: RAMP_FRAMES, recoverFrames: RECOVER_FRAMES, tornadoBudget: TORNADO_BUDGET, meteorBudget: METEOR_BUDGET },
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
  console.log("PASS — CYBER funnels tear roofs and write ledger damage, meteors write direct structural damage with shockwaves, the SNOWSTORM grid blacks out at the cold peak and recovers to baseline, 2D fallback + GARDEN/VOLCANO unaffected, error contract clean.");
}

main().catch((e) => {
  if (e instanceof SetupError) {
    console.error(`SETUP ERROR: ${e.message}`);
    process.exit(2);
  }
  console.error(`UNEXPECTED: ${e && e.stack || e}`);
  process.exit(2);
});
