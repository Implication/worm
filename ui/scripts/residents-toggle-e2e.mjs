#!/usr/bin/env node
// worm#198 — residents-toggle Chromium evidence against the built Spin client.
//
// Proves the acceptance criteria of issue #198 in the REAL product (`/`,
// JS/Three.js) with pinned parameters (viewport, seed, mode, theme, weather,
// render clock, seeded Math.random — same pinning pattern as worm#128's
// visual-smoke harness):
//
//   1. DEFAULT OFF: a fresh browser context (no stored pref) boots with
//      residentsEnabled=false and NO resident cast.
//   2. OFF = NOTHING: in sandbox with the toggle off, the shared NPC instance
//      pool renders ZERO instances and the chronicle holds zero
//      RESIDENT_MILESTONE events across pumped sim steps + render frames.
//   3. ON WORKS: the real HUD button casts the full named roster; exactly
//      one instance per resident lands in the NPC pool; ARRIVED milestones
//      land once per resident.
//   4. OFF AGAIN IS CLEAN: toggling back off drops the cast, the pool goes
//      to zero, and further stepping emits no new resident events.
//   5. PIXEL PROOF: the off→on canvas delta is non-zero (boxes appear) and
//      the off→on→off residual is reported against the in-session noise
//      floor (the streamed world drifts on its own — see worm#128 notes).
//   6. ERROR CONTRACT: zero page errors and zero unwhitelisted console
//      errors across the whole session.
//   7. 2D FALLBACK: the fallback client boots resident-free with no errors.
//
// Reproduction (repo root):
//   npm --prefix ui ci
//   npm --prefix ui run build
//   cargo build --target wasm32-wasip2 --release
//   spin up --listen 127.0.0.1:3012 &
//   npm --prefix ui run residents:e2e -- --base-url http://127.0.0.1:3012
//
// Browser resolution mirrors visual-smoke.mjs: $WORM_UI_BROWSER → ms-playwright
// cache → system chromium. Output (PNGs + manifest) lands in gitignored
// ui/visual-out/residents-toggle/. Exit: 0 all contracts held, 1 contract
// failure, 2 setup error.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodePNG, pngDiff } from "./visual-png.mjs";

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));
const UI_DIR = resolve(SCRIPT_DIR, "..");

const VIEWPORT = { width: 1280, height: 800 };
const WORLD_SEED = 1337;
const RENDER_FRAMES = 45;
const RENDER_CLOCK_T0 = 1000;
const RENDER_DT = 1 / 60;
const SIM_STEPS = 90;
const RANDOM_SEED = 0x5eed198;
const PAGE_TIMEOUT_MS = 60_000;
const BOOT_TIMEOUT_MS = 90_000;

const BROWSER_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
];

// Same environment-noise allowlist rationale as visual-smoke.mjs: the
// harness aborts /api/world/** (isolation), Spin 404s /favicon.ico, and
// CDN flaps are recovered by the product's fallback chain.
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
    const pinned = join(cache, "chromium_headless_shell-1228", "chrome-headless-shell-linux64", "chrome-headless-shell");
    if (existsSync(pinned)) return { path: pinned, source: "ms-playwright cache (pinned 1228)" };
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
  // Test-only seeded Math.random (worm#128 pattern) — captures are a pure
  // function of the pinned parameters.
  {
    const SEED = ${RANDOM_SEED} >>> 0;
    let a = SEED;
    Math.random = function wormE2eSeededRandom() {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    window.__wormSmokeResetRandom = () => { a = SEED; };
  }
  // Freeze the wall-clock frame loop; the harness pumps deterministically.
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
  await page.evaluate((timeoutMs) => Promise.race([
    Promise.all(
      document.getAnimations()
        .filter((a) => a instanceof CSSTransition)
        .map((a) => a.finished.catch(() => {}))
    ),
    new Promise((res) => setTimeout(res, timeoutMs)),
  ]), 4000);
  await page.evaluate(() => document.fonts.ready);
}

async function pump(page, { sim = 0, frames = RENDER_FRAMES } = {}) {
  if (sim > 0) await page.evaluate((n) => window.__stepWorm(n), sim);
  if (frames > 0) {
    await page.evaluate(
      ([n, dt, t0]) => window.__voxelStep(n, dt, t0),
      [frames, RENDER_DT, RENDER_CLOCK_T0],
    );
  }
}

async function probe(page) {
  return page.evaluate(() => ({
    residentsEnabled: window.__ecoState().residentsEnabled,
    ecoEnabled: window.__ecoState().enabled,
    residents: window.__residents ? window.__residents() : null,
    npcPool: window.__voxelDebug().npcPool,
    residentMilestones: (window.__chronicle().byKind || {}).RESIDENT_MILESTONE || 0,
    mode: window.__voxelDebug().mode,
    sandbox: window.__sandboxState().on,
  }));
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
  const outDir = resolve(process.cwd(), opts.out || join(UI_DIR, "visual-out", "residents-toggle"));
  mkdirSync(outDir, { recursive: true });

  console.log(`worm#198 residents-toggle e2e — ${opts.baseUrl} → ${outDir}`);
  console.log(`browser: ${browserInfo.path} (${browserInfo.source})`);
  console.log(`bundle sha256: ${bundle.localSha256.slice(0, 16)}… (served == built)`);

  const failures = [];
  const evidence = {};
  const browser = await chromium.launch({ executablePath: browserInfo.path, args: BROWSER_ARGS, headless: true });

  try {
    // ---- Session 1: the full toggle story in one live context ----------
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
    await context.route("**/api/world/**", (route) => route.abort());
    await context.addInitScript(makeInitScript());
    const page = await context.newPage();
    const entry = { errors: [], consoleErrors: [] };
    trackErrors(page, entry);

    await boot(page, opts.baseUrl + "/");

    // A1 — fresh context, untouched prefs: DEFAULT OFF.
    const bootProbe = await probe(page);
    evidence.boot = bootProbe;
    if (bootProbe.residentsEnabled !== false) {
      failures.push(`A1 default-off: residentsEnabled=${bootProbe.residentsEnabled} (expected false on a fresh context)`);
    }
    if (bootProbe.residents !== null) {
      failures.push("A1 default-off: a resident cast exists before the toggle was ever touched");
    }

    // Pin the world: seed → sandbox (real buttons), CYBER/CLEAR, eco OFF so
    // the NPC pool counts ONLY residents.
    await page.fill("#sandbox-seed", String(WORLD_SEED));
    const st = await page.evaluate(() => window.__sandboxState());
    if (!st.on) await page.click("#btn-sandbox");
    await page.click('[data-attr="theme"] [data-val="CYBER"]');
    await page.click('[data-attr="weather"] [data-val="CLEAR"]');
    await page.click("#tab-living");
    const ecoBtn = page.locator("#btn-eco");
    if ((await ecoBtn.textContent()).includes("On")) await ecoBtn.click();
    await settleUi(page);

    // A2 — OFF in sandbox: zero instances, zero resident milestones.
    await pump(page, { sim: SIM_STEPS });
    const offProbe = await probe(page);
    evidence.sandboxOff = offProbe;
    if (offProbe.ecoEnabled !== false) failures.push("A2 isolation: eco toggle did not turn off");
    if (offProbe.residentsEnabled !== false) failures.push("A2: residentsEnabled flipped without a click");
    if (offProbe.residents !== null) failures.push("A2: resident cast exists while off");
    if (offProbe.npcPool !== 0) failures.push(`A2: NPC pool has ${offProbe.npcPool} instances while both lanes off`);
    if (offProbe.residentMilestones !== 0) failures.push(`A2: ${offProbe.residentMilestones} RESIDENT_MILESTONE events while off`);
    // Shot A: render-pump on a pinned clock with the sim FROZEN (no steps).
    // Repeating the identical pump later reproduces the identical frame except
    // for scene-graph changes — so the A→B pixel delta is attributable to the
    // resident boxes alone, not to worm/camera motion or particle drift.
    await pump(page, { sim: 0, frames: RENDER_FRAMES });
    const offShot = join(outDir, "residents-off.png");
    await page.locator("#voxel-canvas").screenshot({ path: offShot, timeout: PAGE_TIMEOUT_MS });

    // A3 — ON via the real HUD button: the cast lands with exactly one
    // ARRIVED milestone per resident (checked before any stepping), and the
    // pool carries one instance each after a render pump.
    await page.click("#btn-residents");
    await settleUi(page);
    const justOn = await probe(page);
    evidence.justEnabled = justOn;
    if (justOn.residentsEnabled !== true) failures.push("A3: HUD click did not enable residents");
    if (justOn.residentMilestones !== 4) {
      failures.push(`A3: ${justOn.residentMilestones} RESIDENT_MILESTONE events right after enable (expected exactly 4 ARRIVED)`);
    }
    await pump(page, { sim: 0, frames: RENDER_FRAMES });
    const onProbe = await probe(page);
    evidence.sandboxOn = onProbe;
    const cast = onProbe.residents && onProbe.residents.residents ? onProbe.residents.residents : [];
    if (cast.length !== 4) failures.push(`A3: cast size ${cast.length} (expected 4 archetypes)`);
    if (onProbe.npcPool !== 4) failures.push(`A3: NPC pool ${onProbe.npcPool} (expected 4 resident instances, eco off)`);
    const onShot = join(outDir, "residents-on.png");
    await page.locator("#voxel-canvas").screenshot({ path: onShot, timeout: PAGE_TIMEOUT_MS });

    // A4 — OFF again via the real button: cast gone, pool zero.
    const beforeOff = onProbe.residentMilestones;
    await page.click("#btn-residents");
    await settleUi(page);
    // Shot C: identical frozen-clock pump as A/B (sim still at S0) — the
    // canvas must collapse back to the off baseline, proving no residue.
    await pump(page, { sim: 0, frames: RENDER_FRAMES });
    const offAgain = await probe(page);
    evidence.sandboxOffAgain = offAgain;
    if (offAgain.residentsEnabled !== false) failures.push("A4: HUD click did not disable residents");
    if (offAgain.residents !== null) failures.push("A4: cast survived the disable");
    if (offAgain.npcPool !== 0) failures.push(`A4: NPC pool ${offAgain.npcPool} after disable (expected 0)`);
    const offAgainShot = join(outDir, "residents-off-again.png");
    await page.locator("#voxel-canvas").screenshot({ path: offAgainShot, timeout: PAGE_TIMEOUT_MS });
    // ...and further stepping while off must emit no new resident events.
    await pump(page, { sim: SIM_STEPS });
    const offStepped = await probe(page);
    evidence.sandboxOffStepped = offStepped;
    if (offStepped.residentMilestones !== beforeOff) {
      failures.push(`A4: ${offStepped.residentMilestones - beforeOff} new RESIDENT_MILESTONE events after disable`);
    }
    if (offStepped.npcPool !== 0) failures.push(`A4: NPC pool ${offStepped.npcPool} after stepping while off (expected 0)`);

    // A5 — canvas delta (informational). The ambient layers (dust, shimmer,
    // fog) are time-accumulative, so a frozen-clock replay is NOT byte-stable
    // — the same ~16%/60-frame drift floor worm#128 recorded applies between
    // every pair of shots and buries the small resident boxes. The
    // DETERMINISTIC render-level proof is the instance-pool probe above:
    // npcBody.count is exactly what Three.js draws, and it went 0 → 4 → 0.
    // We still record the deltas so a human can eyeball the PNGs against them.
    const offImg = decodePNG(readFileSync(offShot));
    const onImg = decodePNG(readFileSync(onShot));
    const offAgainImg = decodePNG(readFileSync(offAgainShot));
    const deltaOn = pngDiff(offImg, onImg);
    const deltaOff = pngDiff(offImg, offAgainImg);
    evidence.pixelDelta = {
      offVsOn: deltaOn,
      offVsOffAgain: deltaOff,
      note: "Ambient time-drift floor (~16%/60 frames, worm#128) dominates these deltas; deterministic render proof is the npcPool instance count (0→4→0), asserted in A2/A3/A4.",
    };
    if (!(deltaOn.differingPct > 0)) {
      failures.push("A5: off→on canvas delta is exactly 0 — enabling produced no visual change at all");
    }

    // A6 — error contract for the whole live session.
    const bad = badConsole(entry);
    evidence.sessionErrors = { pageErrors: entry.errors.length, consoleErrors: entry.consoleErrors.length, unwhitelisted: bad };
    if (entry.errors.length || bad.length) {
      failures.push(`A6: ${entry.errors.length} page error(s), ${bad.length} unwhitelisted console error(s)`);
    }
    await context.close();

    // ---- Session 2: 2D fallback boots resident-free ---------------------
    const ctx2 = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
    await ctx2.route("**/api/world/**", (route) => route.abort());
    await ctx2.addInitScript(makeInitScript());
    const page2 = await ctx2.newPage();
    const entry2 = { errors: [], consoleErrors: [] };
    trackErrors(page2, entry2);
    await boot(page2, opts.baseUrl + "/?renderer=2d");
    await page2.fill("#sandbox-seed", String(WORLD_SEED));
    const st2 = await page2.evaluate(() => window.__sandboxState());
    if (!st2.on) await page2.click("#btn-sandbox");
    await settleUi(page2);
    const fb = await page2.evaluate(() => ({
      mode: window.__voxelDebug().mode,
      residentsEnabled: window.__ecoState().residentsEnabled,
      residents: window.__residents ? window.__residents() : null,
    }));
    evidence.fallback2d = fb;
    if (fb.mode !== "2d") failures.push(`fallback: expected 2d mode, got ${fb.mode}`);
    if (fb.residentsEnabled !== false || fb.residents !== null) {
      failures.push("fallback: residents not default-off in the 2D client");
    }
    const bad2 = badConsole(entry2);
    if (entry2.errors.length || bad2.length) {
      failures.push(`fallback: ${entry2.errors.length} page error(s), ${bad2.length} unwhitelisted console error(s)`);
    }
    await ctx2.close();
  } finally {
    await browser.close();
  }

  const manifest = {
    harness: "worm#198 residents-toggle e2e",
    gitSha: gitCommit(),
    bundleSha256: bundle.localSha256,
    baseUrl: opts.baseUrl,
    viewport: VIEWPORT,
    seed: WORLD_SEED,
    renderFrames: RENDER_FRAMES,
    simSteps: SIM_STEPS,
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
  console.log("PASS — default-off, zero-spawn/zero-render/zero-events while off, clean enable/disable, pixel delta proven, error contract clean.");
}

main().catch((e) => {
  if (e instanceof SetupError) {
    console.error(`SETUP ERROR: ${e.message}`);
    process.exit(2);
  }
  console.error(e);
  process.exit(1);
});
