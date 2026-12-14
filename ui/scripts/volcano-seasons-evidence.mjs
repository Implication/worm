#!/usr/bin/env node
/**
 * volcano-seasons-evidence.mjs — worm#185 (K1) seasonal stills evidence harness.
 *
 * Produces the acceptance stills + metrics the issue asks for:
 *   - four MATCHED harbor wides (one per review pose, identical camera/seed/
 *     viewport — the only variable is the season), read through the review
 *     seam (?volcanoSeason=<NAME>), desktop 1280×800 AND portrait 720×1280;
 *   - a grayscale silhouette strip (the rim/coast-must-change contract,
 *     rendered as CSS grayscale(1) over the four matched wides);
 *   - the rim-to-shore connection from an oblique angle (one per season);
 *   - rechecks the issue names: reduced motion, A→B→A theme round trip with
 *     an unrelated theme (GARDEN) in between, and the 2D fallback (?renderer=2d);
 *   - per-case ready-3D / draw-call / triangle probes and a manifest pinned to
 *     the served==built bundle sha256 and the git SHA.
 *
 * Discipline mirrors arcology-evidence.mjs / visual-smoke.mjs (#128):
 * headless chrome-headless-shell with --no-sandbox, rAF stubbed so every frame
 * is a deterministic __voxelStep pump, /api/world/** aborted for isolation,
 * HUD chrome hidden for the stills, failures recorded per case (never
 * swallowed). These captures are STAGED (loopback Spin, deterministic pump,
 * world API blocked) — labelled as such in the manifest; live claims come
 * from a separate real Spin session, never from these stills.
 *
 * Usage:
 *   node scripts/volcano-seasons-evidence.mjs [--base-url URL] [--out DIR]
 *                                              [--seed N] [--cases name1,name2]
 * Defaults: base-url http://127.0.0.1:3005, out visual-out/volcano-seasons-<UTC>,
 * seed 1337. Weather pinned CLEAR for every case (matched comparison; the
 * silhouette contract needs geometry legibility, not weather noise).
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

// ---- Environment discipline (copied from arcology-evidence.mjs) -----------

const BROWSER_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
];

const CONSOLE_ALLOWLIST = [
  /net::ERR_FAILED/,        // harness aborts /api/world/** for isolation
  /net::ERR_NETWORK_CHANGED/, // known host CDN flap; product recovers
  /favicon\.ico/,           // Spin 404s /favicon.ico; index.html declares none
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

// The review poses (volcano-seasons.js) — the four stills' only variable.
const SEASONS = ["SPRING_RUNOFF", "SUMMER_PRESSURE", "AUTUMN_OVERFLOW", "WINTER_CRUST"];

// ---- Camera rig -------------------------------------------------------------
// The peak center is PKX=−25, PKZ=−19 (decor/volcano.js section 4). The worm
// is teleported to the harbor/pier deck so the camera (worm-anchored) looks
// back across the water gap at the peak. The renderer's orbit convention
// (renderer.js): camera = target + (sin az, cos az)·cos(el)·dist, so the
// camera sits OPPOSITE the peak from the target:
//   az = atan2(wormX − peakX, wormZ − peakZ) = atan2(49, 29) ≈ 1.0368 rad.
const HARBOR_CELL = { x: 24, y: 10 }; // pier deck zone (beacon sockets x 20.5–30.4, z 9.75/11.45)
const PEAK = { x: -25, z: -19 };
const WIDE_AZ = Math.atan2(HARBOR_CELL.x - PEAK.x, HARBOR_CELL.y - PEAK.z); // ≈ 1.0368
const POSES = {
  // Harbor wide: low-ish elevation, far enough to frame peak + shore + pier.
  wide: { az: WIDE_AZ, el: 0.42, dist: 36 },
  // Oblique rim-to-shore: rotated toward the shore side and dropped lower so
  // the switchback → delta → shore-arc descent reads as one connected line.
  oblique: { az: WIDE_AZ - 0.28, el: 0.36, dist: 30 },
};

// HUD chrome hidden for the stills (product untouched — capture-only CSS).
const HUD_HIDE_CSS = `
  header.w-header, #side-dock, #toast, #quick-settings, #btn-dock-toggle,
  .w-feed, #hud-brain { display: none !important; }
`;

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

async function bootCase(page, baseUrl, url) {
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (CONSOLE_ALLOWLIST.some((re) => re.test(text))) return;
    errors.push(`console: ${text}`);
  });
  await page.addInitScript(INIT_SCRIPT);
  await page.goto(url ?? `${baseUrl}/`, { waitUntil: "load", timeout: PAGE_TIMEOUT_MS });
  // polling: a number because rAF is stubbed in this context (raf-based
  // polling would never fire) — same discipline as the arcology harness.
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

// Pin the world through the production controls (visual-smoke applyCaseSetup
// discipline): seed input → arena rebuild → theme → weather. The delegated
// handlers fire the same applyWorld path the real clicks take.
async function applyCaseSetup(page, baseUrl, { theme = "VOLCANO", weather = "CLEAR", seed = WORLD_SEED } = {}) {
  await page.fill("#sandbox-seed", String(seed));
  const st = await page.evaluate(() => window.__sandboxState());
  if (st.on) await page.click("#btn-sandbox"); // back to arena
  await page.click("#btn-sandbox-seed");       // rebuild the arena from the pinned seed
  await page.click(`[data-attr="theme"] [data-val="${theme}"]`);
  await page.click(`[data-attr="weather"] [data-val="${weather}"]`);
  await settleUi(page);
  const after = await page.evaluate(() => window.__sandboxState());
  if (after.seed !== seed) throw new Error(`world seed ${after.seed} ≠ pinned ${seed}`);
}

// Teleport to the harbor deck, settle the camera-target lerp, apply the pose.
async function aimAtHarbor(page, pose) {
  await page.evaluate(([x, y]) => window.__setWormCell(x, y), [HARBOR_CELL.x, HARBOR_CELL.y]);
  await pump(page, RENDER_FRAMES); // target lerp + decor settle
  await page.evaluate((p) => window.__setCamPose(p), pose);
  await pump(page, RENDER_FRAMES);
}

async function captureCanvas(page, outDir, name) {
  const box = await page.locator("#voxel-canvas").boundingBox();
  const png = box
    ? await page.screenshot({ clip: box, timeout: 60_000 })
    : await page.screenshot({ timeout: 60_000 });
  const file = `${name}.canvas.png`;
  writeFileSync(join(outDir, file), png);
  return file;
}

// ---- Case table -------------------------------------------------------------

const CASES = [
  ...SEASONS.map((s) => ({ name: `harbor-wide-${s.toLowerCase().slice(0, 3)}`, kind: "wide", season: s, viewport: DESKTOP })),
  ...SEASONS.map((s) => ({ name: `oblique-${s.toLowerCase().slice(0, 3)}`, kind: "oblique", season: s, viewport: DESKTOP })),
  ...SEASONS.map((s) => ({ name: `portrait-${s.toLowerCase().slice(0, 3)}`, kind: "wide", season: s, viewport: PORTRAIT })),
  { name: "reduced-motion", kind: "reduced", season: "SPRING_RUNOFF", viewport: DESKTOP },
  { name: "roundtrip-garden", kind: "roundtrip", season: "WINTER_CRUST", viewport: DESKTOP },
  { name: "fallback-2d", kind: "fallback", season: null, viewport: DESKTOP },
];

// ---- One case: fresh context, setup, seam, pose, pump, capture --------------

async function runCase(browser, spec, baseUrl, seed, outDir) {
  const failures = [];
  const context = await browser.newContext({
    viewport: { ...spec.viewport },
    deviceScaleFactor: DEVICE_SCALE,
    ...(spec.kind === "reduced" ? { reducedMotion: "reduce" } : {}),
  });
  // Isolation: the server-world bridge must never influence a capture.
  await context.route("**/api/world/**", (route) => route.abort());
  const page = await context.newPage();
  const entry = {
    name: spec.name,
    kind: spec.kind,
    season: spec.season,
    viewport: spec.viewport,
    seed,
    weather: "CLEAR",
    staged: true, // loopback Spin + deterministic pump + world API blocked
    failures,
  };

  try {
    // The review seam rides the URL (decor/volcano.js reads location.search);
    // the product default (SPRING_RUNOFF) is only exercised when the param is
    // absent — every seasonal case pins it explicitly for a matched comparison.
    const url = spec.season ? `${baseUrl}/?volcanoSeason=${spec.season}` : undefined;
    const errors = await bootCase(page, baseUrl, spec.kind === "fallback" ? `${baseUrl}/?renderer=2d` : url);

    if (spec.kind === "fallback") {
      // 2D fallback recheck: the voxel canvas must be hidden, the page must
      // boot clean, and the 2D canvas must be visible (the product's own
      // fallback contract). No 3D still exists to capture.
      await settleUi(page);
      const voxelVisible = await page.locator("#voxel-canvas").isVisible();
      if (voxelVisible) failures.push("2D fallback: #voxel-canvas still visible");
      const dbg = await probe(page);
      entry.debug = { mode: dbg.mode, ready: dbg.ready, theme: dbg.theme };
      if (dbg.mode === "3d") failures.push("2D fallback: renderer mode is 3d");
      for (const e of errors) failures.push(e);
      entry.png = await page.screenshot({ path: join(outDir, `${spec.name}.page.png`), timeout: 60_000 })
        && `${spec.name}.page.png`;
    } else {
      await page.addStyleTag({ content: HUD_HIDE_CSS });
      await applyCaseSetup(page, baseUrl, { seed });
      if (spec.kind === "roundtrip") {
        // A→B→A: VOLCANO(winter) → GARDEN (unrelated theme) → VOLCANO(winter).
        const wide = POSES.wide;
        await aimAtHarbor(page, wide);
        entry.pngA = await captureCanvas(page, outDir, `${spec.name}-a-volcano-winter`);
        entry.poseA = await page.evaluate(() => window.__voxelDebug().cameraPose);

        await page.click('[data-attr="theme"] [data-val="GARDEN"]');
        await settleUi(page);
        await pump(page, RENDER_FRAMES * 2);
        entry.garden = await probe(page);
        if (entry.garden.theme !== "GARDEN") failures.push(`unrelated theme hop: theme=${entry.garden.theme}`);
        entry.pngB = await captureCanvas(page, outDir, `${spec.name}-b-garden`);

        await page.click('[data-attr="theme"] [data-val="VOLCANO"]');
        await settleUi(page);
        // The seam re-resolves from the URL on every decor rebuild: the return
        // visit must land on the SAME winter pose without any re-injection.
        await aimAtHarbor(page, wide);
        entry.pngC = await captureCanvas(page, outDir, `${spec.name}-c-volcano-winter-return`);
        entry.poseC = await page.evaluate(() => window.__voxelDebug().cameraPose);
        const dbg = await probe(page);
        entry.debug = { mode: dbg.mode, ready: dbg.ready, drawCalls: dbg.drawCalls, triangles: dbg.triangles, theme: dbg.theme };
        if (dbg.theme !== "VOLCANO") failures.push(`return hop: theme=${dbg.theme}`);
        if (!dbg.ready || dbg.mode !== "3d") failures.push("return hop: renderer not ready-3d");
      } else {
        const pose = spec.kind === "oblique" ? POSES.oblique : POSES.wide;
        await aimAtHarbor(page, pose);
        entry.pose = pose;
        const dbg = await probe(page);
        entry.debug = {
          mode: dbg.mode, ready: dbg.ready, drawCalls: dbg.drawCalls,
          triangles: dbg.triangles, theme: dbg.theme, weather: dbg.weather,
          headPos: dbg.headPos, cameraPose: dbg.cameraPose,
        };
        if (dbg.mode !== "3d" || !dbg.ready) failures.push(`renderer not ready-3d (mode=${dbg.mode} ready=${dbg.ready})`);
        if (dbg.theme !== "VOLCANO") failures.push(`theme=${dbg.theme}`);
        if (dbg.weather !== "CLEAR") failures.push(`weather=${dbg.weather}`);
        if (!Number.isFinite(dbg.drawCalls) || dbg.drawCalls <= 0) failures.push(`drawCalls=${dbg.drawCalls}`);
        const hp = dbg.headPos;
        if (!hp || Math.abs(hp.x - HARBOR_CELL.x) > 2.5 || Math.abs(hp.z - HARBOR_CELL.y) > 2.5) {
          failures.push(`worm not at harbor deck: ${JSON.stringify(hp)}`);
        }
        entry.png = await captureCanvas(page, outDir, spec.name);
      }
      for (const e of errors) failures.push(e);
    }
  } catch (err) {
    failures.push(`harness: ${err.message}`);
  } finally {
    await context.close().catch(() => {});
  }
  return entry;
}

// ---- In-page PNG stats (mean luminance + spread) ---------------------------

async function pngStats(browser, pngPath) {
  const b64 = readFileSync(pngPath).toString("base64");
  const page = await browser.newPage();
  const stats = await page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const c = new OffscreenCanvas(img.width, img.height);
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, img.width, img.height).data;
    let sum = 0, sumSq = 0, n = 0;
    for (let i = 0; i < d.length; i += 16) { // every 4th pixel
      const lum = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      sum += lum; sumSq += lum * lum; n++;
    }
    const mean = sum / n;
    return { width: img.width, height: img.height, meanLum: +mean.toFixed(2), sdLum: +Math.sqrt(Math.max(0, sumSq / n - mean * mean)).toFixed(2) };
  }, b64);
  await page.close();
  return stats;
}

// ---- Grayscale silhouette strip + contact sheet ----------------------------

async function composeSheets(browser, entries, outDir) {
  const wides = entries.filter((e) => e.kind === "wide" && e.viewport.width === 1280 && e.png);
  // Grayscale strip: the four matched wides through grayscale(1) — the
  // rim/coast silhouette contract made visible (the pure-module tests pin
  // pairwise distinctness; this is the human-review view).
  if (wides.length === 4) {
    const cells = wides.map((e) => {
      const b64 = readFileSync(join(outDir, e.png)).toString("base64");
      return `<figure><img src="data:image/png;base64,${b64}" /><figcaption>${e.season}</figcaption></figure>`;
    }).join("");
    const html = `<!doctype html><html><head><style>
      body { background:#000; margin:0; }
      #strip { display:grid; grid-template-columns:repeat(2, 1fr); gap:2px; }
      figure { margin:0; position:relative; }
      img { width:100%; display:block; filter:grayscale(1) contrast(1.05); }
      figcaption { position:absolute; left:6px; top:6px; color:#fff; background:rgba(0,0,0,.55);
                   font:11px/1.4 monospace; padding:2px 6px; }
    </style></head><body><div id="strip">${cells}</div></body></html>`;
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent(html);
    await page.screenshot({ path: join(outDir, "grayscale-strip.png"), fullPage: true });
    await page.close();
  }
  // Contact sheet: every capture, labeled.
  const shots = entries.flatMap((e) => {
    const files = [e.png, e.pngA, e.pngB, e.pngC].filter(Boolean);
    return files.map((f) => ({ file: f, label: `${e.name}${e.png === f ? "" : ` (${f.replace(".canvas.png", "").replace(`${e.name}-`, "")})`}` }));
  });
  const cells = shots.map(({ file, label }) => {
    const b64 = readFileSync(join(outDir, file)).toString("base64");
    return `<figure><img src="data:image/png;base64,${b64}" /><figcaption><b>${label}</b></figcaption></figure>`;
  }).join("\n");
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
  const outDir = resolve(arg("out", join(UI_ROOT, "visual-out", `volcano-seasons-${stamp}`)));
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
      console.log(entry.failures.length
        ? `FAIL (${entry.failures.length}): ${entry.failures.join("; ")}`
        : `ok · drawCalls ${entry.debug?.drawCalls ?? "—"} · triangles ${entry.debug?.triangles ?? "—"}`);
    }

    // Non-blank proof for every 3D capture (mean luminance + spread).
    for (const e of entries) {
      for (const key of ["png", "pngA", "pngB", "pngC"]) {
        if (!e[key]) continue;
        e[`${key}Stats`] = await pngStats(browser, join(outDir, e[key]));
        const s = e[`${key}Stats`];
        if (s.sdLum < 1) e.failures.push(`${key}: near-uniform frame (sd ${s.sdLum}) — blank capture?`);
      }
    }

    await composeSheets(browser, entries, outDir);
  } finally {
    await browser.close();
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    baseUrl, seed, gitSha,
    captureClass: "STAGED — loopback Spin, rAF-stubbed deterministic __voxelStep pump, /api/world/** aborted; not a live-world claim",
    bundleSha256: freshness.servedSha,
    browser: browserInfo,
    renderDiscipline: { frames: RENDER_FRAMES, dt: RENDER_DT, clockT0: RENDER_CLOCK_T0, deviceScale: DEVICE_SCALE, weather: "CLEAR" },
    cameraRig: { harborCell: HARBOR_CELL, peak: PEAK, poses: POSES },
    cases: entries,
  };
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

  const failed = entries.filter((e) => e.failures.length);
  console.log(`\n${entries.length - failed.length}/${entries.length} cases ok · manifest ${join(outDir, "manifest.json")}`);
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => { console.error(err); process.exitCode = 1; });