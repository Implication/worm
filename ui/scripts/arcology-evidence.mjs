#!/usr/bin/env node
/**
 * arcology-evidence.mjs — worm#264 CYBER arcology massing evidence harness.
 *
 * Produces the staged stills and honest framing metrics the issue asks for:
 *   - early + near-complete stages at NORMAL gameplay zoom (the camera's own
 *     default pose, read live from the page — never hand-tuned), desktop and
 *     portrait, Arena and Sandbox;
 *   - camera-extreme framing (el min/max, dist min/max) at the sandbox anchor;
 *   - screen-bounds metrics projected through the ACTUAL camera (the
 *     arcologyScreen probe): normalized bounds, viewport share, crop flags,
 *     roofline comparison against ordinary city structures, worm visibility.
 *
 * Discipline mirrors visual-smoke.mjs: headless chrome-headless-shell with
 * --no-sandbox, rAF stubbed so every frame is a deterministic __voxelStep
 * pump, /api/world/** aborted for isolation, bundle freshness proven by
 * sha256 before any capture, failures recorded per case (never swallowed).
 *
 * Usage:
 *   node scripts/arcology-evidence.mjs [--base-url URL] [--out DIR] [--seed N]
 *                                      [--cases name1,name2]
 * Defaults: base-url http://127.0.0.1:3005, out evidence/arcology-<UTC>, seed 1337.
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");

const HERE = dirname(fileURLToPath(import.meta.url));
const UI_ROOT = resolve(HERE, "..");

// ---- Environment discipline (copied from visual-smoke.mjs) ----------------

const BROWSER_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
];

const CONSOLE_ALLOWLIST = [
  // Harness aborts /api/world/** for isolation; the aborted fetch logs noise.
  /net::ERR_FAILED/,
  // Known host CDN flap; the product's multi-CDN chain recovers.
  /net::ERR_NETWORK_CHANGED/,
  // Spin 404s /favicon.ico; index.html declares none.
  /favicon\.ico/,
];

const PAGE_TIMEOUT_MS = 60_000;
const BOOT_TIMEOUT_MS = 90_000;
const TRANSITION_SETTLE_MS = 4000;
const RENDER_FRAMES = 60;
const RENDER_DT = 1 / 60;
const RENDER_CLOCK_T0 = 1000;
const WORLD_SEED = 1337;
const DEVICE_SCALE = 1;

const DESKTOP = { width: 1280, height: 800 };
const PORTRAIT = { width: 720, height: 1280 };

// The rAF stub: the product frame loop never runs on its own; every frame is
// a __voxelStep pump at a fixed dt and clock origin (deterministic captures).
const INIT_SCRIPT = `(() => {
  window.requestAnimationFrame = function evidenceRafStub() { return 0; };
  window.cancelAnimationFrame = function evidenceCafStub() {};
})();`;

// ---- Browser resolution (ms-playwright cache first, system fallback) ------

function resolveBrowser() {
  const cacheRoot = join(homedir(), ".cache", "ms-playwright");
  if (existsSync(cacheRoot)) {
    for (const dir of readdirSync(cacheRoot)) {
      const m = dir.match(/^chromium_headless_shell-(\d+)$/);
      if (!m) continue;
      const exe = join(cacheRoot, dir, "chrome-headless-shell-linux64", "chrome-headless-shell");
      if (existsSync(exe)) return { exe, source: `ms-playwright:${m[1]}` };
    }
  }
  for (const exe of ["/usr/sbin/chromium-browser", "/usr/bin/chromium", "/usr/bin/google-chrome"]) {
    if (existsSync(exe)) return { exe, source: "system" };
  }
  throw new Error("no headless browser found (ms-playwright cache or system chromium)");
}

// ---- Preflight: server health + served-bundle freshness -------------------

function sha256(buf) { return createHash("sha256").update(buf).digest("hex"); }

async function preflight(baseUrl) {
  const health = await fetch(`${baseUrl}/healthz`);
  if (!health.ok) throw new Error(`healthz failed: HTTP ${health.status}`);
  const servedRes = await fetch(`${baseUrl}/dist/bundle.js`);
  if (!servedRes.ok) throw new Error(`/dist/bundle.js failed: HTTP ${servedRes.status}`);
  const servedBuf = Buffer.from(await servedRes.arrayBuffer());
  const builtBuf = readFileSync(join(UI_ROOT, "dist", "bundle.js"));
  const servedSha = sha256(servedBuf);
  const builtSha = sha256(builtBuf);
  if (servedSha !== builtSha) {
    throw new Error(
      `STALE BUNDLE: served ${servedSha.slice(0, 16)}… ≠ built ${builtSha.slice(0, 16)}… ` +
      `— rebuild (npm run build + cargo build) and restart spin`,
    );
  }
  return { servedSha, builtSha };
}

// ---- Page helpers ----------------------------------------------------------

async function bootCase(page, baseUrl) {
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (CONSOLE_ALLOWLIST.some((re) => re.test(text))) return;
    errors.push(`console: ${text}`);
  });
  await page.addInitScript(INIT_SCRIPT);
  await page.goto(`${baseUrl}/`, { waitUntil: "load", timeout: PAGE_TIMEOUT_MS });
  // polling: a number because rAF is stubbed in this context (raf-based
  // polling would never fire) — same discipline as visual-smoke's bootCase.
  await page.waitForFunction(() => typeof window.__serverWorld === "function", null, {
    polling: 250, timeout: BOOT_TIMEOUT_MS,
  });
  return errors;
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

async function pump(page, frames = RENDER_FRAMES) {
  await page.evaluate(
    ([n, dt, t0]) => window.__voxelStep(n, dt, t0),
    [frames, RENDER_DT, RENDER_CLOCK_T0],
  );
}

async function probe(page) {
  return page.evaluate(() => window.__voxelDebug());
}

// Sandbox: pump in batches until the rig reports active (chunks streamed,
// anchor inside the window), capped; then a settle pump for the camera-target
// lerp and the cutaway ghost.
async function pumpUntilActive(page, maxBatches = 8) {
  for (let b = 0; b < maxBatches; b++) {
    await pump(page, 30);
    const active = await page.evaluate(() => {
      const d = window.__voxelDebug();
      return !!(d.arcology && d.arcology.active);
    });
    if (active) break;
  }
  await pump(page, RENDER_FRAMES); // settle: target lerp + ghost converge
}

// ---- Case table -------------------------------------------------------------
// stage: presentation stage via the __arcologyStage seam (product default is
// near-complete; "early" and "active" are the construction ladder's lower
// poses — the three-pose monotone-growth contract of worm#265).
// Camera-extreme cases. The product camera is worm-anchored (target = the
// worm) with el clamped to [0.32, 1.25] and dist to [9, 60], so the frame's
// top edge stays near the horizon: at the default el 41° only the podium/
// base massing is in frame (the product's skyline language crops every tall
// background mass — the existing far rings included), and NOTHING above the
// camera height is ever in frame at any distance. The visibility envelope
// was measured per pose (see the PR evidence matrix):
//   default (el 41°/dist 23):  local y <= ~2   (podium + deck)
//   el-low  (0.32/dist 23):    local y <= ~8   (wings, spire base, crane masts)
//   Observe (0.45/dist 38):    local y <= ~17  (stepped spire, sky-lobby void,
//                             crane2 jib, skeletal east tower — the product's
//                             own cinematic framing, elMin 0.45/wideDist 38)
//   clamp corner (0.32/60):    local y <= ~22.5 — the WHOLE massing (top
//                             21.4) frames here: the full-silhouette proof.
const CASES = [
  { name: "arena-desktop-near",      mode: "arena",   stage: "near-complete", viewport: DESKTOP,  pose: null },
  { name: "arena-desktop-active",    mode: "arena",   stage: "active",        viewport: DESKTOP,  pose: null },
  { name: "arena-desktop-early",     mode: "arena",   stage: "early",         viewport: DESKTOP,  pose: null },
  { name: "arena-portrait-near",     mode: "arena",   stage: "near-complete", viewport: PORTRAIT, pose: null },
  { name: "arena-extreme-el-low",    mode: "arena",   stage: "near-complete", viewport: DESKTOP,  pose: { el: 0.32 } },
  { name: "arena-extreme-el-high",   mode: "arena",   stage: "near-complete", viewport: DESKTOP,  pose: { el: 1.25 } },
  { name: "arena-extreme-full-frame", mode: "arena",  stage: "near-complete", viewport: DESKTOP,  pose: { el: 0.32, dist: 60 } },
  { name: "arena-extreme-full-frame-early", mode: "arena", stage: "early", viewport: DESKTOP, pose: { el: 0.32, dist: 60 } },
  { name: "arena-observe-frame",     mode: "arena",   stage: "near-complete", viewport: DESKTOP,  pose: { el: 0.45, dist: 38 } },
  { name: "sandbox-desktop-near",    mode: "sandbox", stage: "near-complete", viewport: DESKTOP,  pose: null },
  { name: "sandbox-desktop-active",  mode: "sandbox", stage: "active",        viewport: DESKTOP,  pose: null },
  { name: "sandbox-desktop-early",   mode: "sandbox", stage: "early",         viewport: DESKTOP,  pose: null },
  { name: "sandbox-portrait-near",   mode: "sandbox", stage: "near-complete", viewport: PORTRAIT, pose: null },
  { name: "sandbox-extreme-el-low",  mode: "sandbox", stage: "near-complete", viewport: DESKTOP,  pose: { el: 0.32 } },
  { name: "sandbox-extreme-el-high", mode: "sandbox", stage: "near-complete", viewport: DESKTOP,  pose: { el: 1.25 } },
  { name: "sandbox-extreme-dist-near", mode: "sandbox", stage: "near-complete", viewport: DESKTOP, pose: { dist: 9 } },
  { name: "sandbox-extreme-dist-far",  mode: "sandbox", stage: "near-complete", viewport: DESKTOP, pose: { dist: 60 } },
  { name: "sandbox-extreme-full-frame", mode: "sandbox", stage: "near-complete", viewport: DESKTOP, pose: { el: 0.32, dist: 60 } },
  { name: "sandbox-extreme-full-frame-early", mode: "sandbox", stage: "early", viewport: DESKTOP, pose: { el: 0.32, dist: 60 } },
  { name: "sandbox-observe-frame",     mode: "sandbox", stage: "near-complete", viewport: DESKTOP, pose: { el: 0.45, dist: 38 } },
];

// ---- One case: fresh context, setup, stage seam, pose, pump, capture -------

async function runCase(browser, spec, baseUrl, seed, outDir) {
  const failures = [];
  const context = await browser.newContext({
    viewport: { ...spec.viewport },
    deviceScaleFactor: DEVICE_SCALE,
  });
  // Isolation: the server-world bridge must never influence a capture.
  await context.route("**/api/world/**", (route) => route.abort());
  const page = await context.newPage();
  const entry = {
    name: spec.name,
    mode: spec.mode,
    stage: spec.stage,
    viewport: spec.viewport,
    seed,
    poseRequested: spec.pose,
    failures,
  };

  try {
    const errors = await bootCase(page, baseUrl);
    // Setup through the production controls — but panel-visibility-proof:
    // the portrait viewport collapses the control panels, so seed/mode/theme/
    // weather go through JS assignment/click (the delegated handlers fire the
    // same applySandbox/applyWorld path the real clicks take). Audio user
    // gestures are irrelevant for canvas stills.
    await page.$eval("#sandbox-seed", (el, s) => { el.value = s; }, String(seed));
    if (spec.mode === "sandbox") {
      await page.evaluate(() => window.__sandboxToggle(true));
    }
    await page.$eval('[data-attr="theme"] [data-val="CYBER"]', (el) => el.click());
    await page.$eval('[data-attr="weather"] [data-val="CLEAR"]', (el) => el.click());
    await settleUi(page);
    // The world must actually carry the pinned seed (guard against a UI
    // default drift silently re-seeding the evidence).
    const st = await page.evaluate(() => window.__sandboxState());
    if (st.seed !== seed) failures.push(`world seed ${st.seed} ≠ pinned ${seed}`);

    // Record the page's own default camera pose = normal gameplay zoom.
    const defaultPose = await page.evaluate(() => window.__voxelDebug().cameraPose);
    entry.defaultPose = { az: defaultPose.az, el: defaultPose.el, dist: defaultPose.dist };

    if (spec.mode === "sandbox") {
      // Teleport the viewer to a deterministic spot beside the anchor. The
      // offset (10, 10) keeps the worm OUTSIDE the cutaway footprint gate and
      // the head→camera ray misses the massing box, so the stills show the
      // full solid massing; the massing sits ~10 cells behind the worm along
      // the default view axis (background, worm in foreground = scale context).
      const anchor = await page.evaluate(() => window.__voxelDebug().arcologyAnchor);
      if (!anchor || !anchor.ok) {
        failures.push(`no anchor for seed ${seed}: ${JSON.stringify(anchor)}`);
      } else {
        entry.anchor = { x: anchor.x, y: anchor.y, gy: anchor.gy, firstR: anchor.firstR ?? null };
        await page.evaluate(([x, y]) => window.__setWormCell(x, y), [anchor.x + 10, anchor.y + 10]);
      }
    }

    // Stage seam + explicit pose (deterministic; normal cases set the recorded
    // default back, extremes override el/dist).
    await page.evaluate((stage) => { window.__arcologyStage = stage; }, spec.stage);
    const pose = spec.pose
      ? { az: defaultPose.az, el: defaultPose.el, dist: defaultPose.dist, ...spec.pose }
      : { az: defaultPose.az, el: defaultPose.el, dist: defaultPose.dist };
    await page.evaluate((p) => window.__setCamPose(p), pose);
    entry.poseApplied = pose;

    if (spec.mode === "sandbox") {
      await pumpUntilActive(page);
    } else {
      await pump(page, RENDER_FRAMES);
      await pump(page, RENDER_FRAMES); // settle
    }

    const dbg = await probe(page);
    entry.arcology = dbg.arcology;
    entry.arcologyScreen = dbg.arcologyScreen;

    // Contract checks (recorded, never swallowed).
    if (!dbg.arcology || !dbg.arcology.active) failures.push("rig not active");
    const scr = dbg.arcologyScreen;
    if (!scr || !scr.active) failures.push("screen projection not active");
    if (scr && !scr.anyInFront) failures.push("massing entirely behind camera / outside frustum");
    if (scr && (!Number.isFinite(scr.share) || scr.share <= 0)) failures.push("viewport share not positive");
    if (scr && !scr.wormScreen) failures.push("worm head not projected (viewer visibility lost)");
    for (const e of errors) failures.push(e);

    // Clipped PAGE screenshot: element screenshots wait for the canvas box to
    // be "stable", which flakily times out in sandbox (the streaming window
    // jitters the box); a clip from boundingBox() skips that wait entirely.
    // 60s budget matches visual-smoke's PAGE_TIMEOUT_MS — sandbox compositing
    // under SwiftShader (software raster of the streamed world) is slow.
    const box = await page.locator("#voxel-canvas").boundingBox();
    const png = box
      ? await page.screenshot({ clip: box, timeout: 60_000 })
      : await page.screenshot({ timeout: 60_000 });
    writeFileSync(join(outDir, `${spec.name}.canvas.png`), png);
    entry.png = `${spec.name}.canvas.png`;
  } catch (err) {
    failures.push(`harness: ${err.message}`);
  } finally {
    await context.close().catch(() => {});
  }
  return entry;
}

// ---- Contact sheet: labeled grid of the canvas captures ---------------------

async function contactSheet(browser, entries, outDir) {
  const cells = entries
    .filter((e) => e.png)
    .map((e) => {
      const b64 = readFileSync(join(outDir, e.png)).toString("base64");
      const scr = e.arcologyScreen || {};
      const bounds = scr.bounds
        ? `x ${scr.bounds.left.toFixed(2)}–${scr.bounds.right.toFixed(2)}  y ${scr.bounds.top.toFixed(2)}–${scr.bounds.bottom.toFixed(2)}`
        : "—";
      return `<figure>
        <img src="data:image/png;base64,${b64}" />
        <figcaption><b>${e.name}</b><br/>stage ${e.stage} · share ${(scr.share * 100 || 0).toFixed(1)}% · ${bounds}</figcaption>
      </figure>`;
    })
    .join("\n");
  const html = `<!doctype html><html><head><style>
    body { background:#0b0e1a; color:#cbd5e1; font:12px/1.4 monospace; margin:12px; }
    #grid { display:grid; grid-template-columns:repeat(2, 1fr); gap:10px; }
    figure { margin:0; } img { width:100%; display:block; border:1px solid #1e293b; }
    figcaption { padding:4px 2px; }
  </style></head><body><div id="grid">${cells}</div></body></html>`;
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.setContent(html);
  await page.screenshot({ path: join(outDir, "contact-sheet.png"), fullPage: true });
  await page.close();
}

// ---- Main --------------------------------------------------------------------

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

async function main() {
  const baseUrl = arg("base-url", "http://127.0.0.1:3005");
  const seed = Number(arg("seed", WORLD_SEED));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outDir = resolve(arg("out", join(UI_ROOT, "evidence", `arcology-${stamp}`)));
  const only = arg("cases", null);
  const cases = only
    ? CASES.filter((c) => only.split(",").includes(c.name))
    : CASES;
  if (!cases.length) throw new Error(`no cases match --cases ${only}`);

  mkdirSync(outDir, { recursive: true });
  const browserInfo = resolveBrowser();
  const freshness = await preflight(baseUrl);
  const gitSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: UI_ROOT }).toString().trim();

  console.log(`base-url ${baseUrl} · seed ${seed} · browser ${browserInfo.exe}`);
  console.log(`bundle sha256 ${freshness.servedSha.slice(0, 16)}… (served == built)`);
  console.log(`git ${gitSha} · out ${outDir}`);

  const browser = await chromium.launch({ executablePath: browserInfo.exe, args: BROWSER_ARGS });
  const entries = [];
  try {
    for (const spec of cases) {
      process.stdout.write(`case ${spec.name} … `);
      const entry = await runCase(browser, spec, baseUrl, seed, outDir);
      entries.push(entry);
      const scr = entry.arcologyScreen || {};
      console.log(
        entry.failures.length
          ? `FAIL (${entry.failures.length}): ${entry.failures.join("; ")}`
          : `ok · share ${((scr.share || 0) * 100).toFixed(1)}% · crop ${scr.croppedTop ? "T" : "-"}${scr.croppedBottom ? "B" : "-"}${scr.croppedLeft ? "L" : "-"}${scr.croppedRight ? "R" : "-"}`,
      );
    }
    await contactSheet(browser, entries, outDir);
  } finally {
    await browser.close();
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    baseUrl, seed, gitSha,
    bundleSha256: freshness.servedSha,
    browser: browserInfo,
    renderDiscipline: { frames: RENDER_FRAMES, dt: RENDER_DT, clockT0: RENDER_CLOCK_T0, deviceScale: DEVICE_SCALE },
    cases: entries,
  };
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

  const failed = entries.filter((e) => e.failures.length);
  console.log(`\n${entries.length - failed.length}/${entries.length} cases ok · manifest ${join(outDir, "manifest.json")}`);
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => { console.error(err); process.exitCode = 1; });