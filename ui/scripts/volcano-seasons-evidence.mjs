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
 *                                              [--compose-only DIR]
 * Defaults: base-url http://127.0.0.1:3005, out visual-out/volcano-seasons-<UTC>,
 * seed 1337. Weather pinned CLEAR for every case (matched comparison; the
 * silhouette contract needs geometry legibility, not weather noise).
 * --compose-only DIR recomposes the review sheets from a recorded run's
 * manifest (no browser captures, no server) — sheet-design iteration only.
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { decodePNG, pngStats as pngModuleStats } from "./visual-png.mjs";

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
// Blank-canvas contract (visual-smoke.mjs C4): a rendered low-poly scene has
// far more than this many unique colors; a cleared/stale WebGL buffer (the
// hudOff resize-clear failure mode) collapses to a handful. Proven threshold.
const BLANK_MAX_UNIQUE_COLORS = 8;

const DESKTOP = { width: 1280, height: 800 };
const PORTRAIT = { width: 720, height: 1280 };

// The review poses (volcano-seasons.js) — the four stills' only variable.
const SEASONS = ["SPRING_RUNOFF", "SUMMER_PRESSURE", "AUTUMN_OVERFLOW", "WINTER_CRUST"];

// ---- Camera rig -------------------------------------------------------------
// The peak center is PKX=−25, PKZ=−19 (decor/volcano.js section 4), in the
// RENDERED world frame. The renderer places worm segments at
// `seg.x − cx, seg.y − cz` (renderer.js worm placement loop): the game-cell
// frame is offset from the rendered frame by a fixed world center. The pier
// approach cell (24, 10) therefore snaps the render head to the deterministic
// coast point (13.5, 2.5) — measured, not assumed: aimAtHarbor asserts the
// snap and derives the camera azimuth from the ACTUAL head position.
// The renderer's orbit convention: camera = target + (sin az, cos az)·cos(el)·dist.
const PIER_APPROACH_CELL = { x: 24, y: 10 };
const COAST_SNAP = { x: 13.5, z: 2.5 }; // deterministic render-frame landing point
const PEAK = { x: -25, z: -19 };
const POSES = {
  // Harbor wide: the coast point, peak dead ahead — water, pier edge and the
  // seasonal rim/coast read in one matched frame (pose verified legible under
  // SwiftShader; ~50% fog at peak range, cone + plumes punch through).
  wide: { el: 0.38, dist: 22 },
  // Oblique rim-to-shore: rotated toward the switchback→delta→shore-arc line
  // (the channel spans az ≈ peak±0.06 from the coast point) and dropped lower
  // + closer so the descent reads as one connected run.
  oblique: { azOffset: 0.05, el: 0.34, dist: 18 },
};

// HUD chrome hidden for the stills (product untouched — capture-only CSS).
// Scoped to a body class so multi-phase cases (A→B→A) can toggle it: the
// dock houses the seed input + theme/weather buttons, which must be visible
// while the delegated setup/hop clicks fire.
const HUD_HIDE_CSS = `
  body.hud-off header.w-header, body.hud-off #side-dock, body.hud-off #toast,
  body.hud-off #quick-settings, body.hud-off #btn-dock-toggle,
  body.hud-off .w-feed, body.hud-off #hud-brain { display: none !important; }
  /* The Spin dev server injects a fixed "server brains API" banner before
     </body> (src/lib.rs with_banner) — capture noise unrelated to the render
     under review. Hide it for the stills (staged loopback captures only). */
  body.hud-off div:has(> a[href="./api"]),
  body.hud-off div[style*="z-index:99"] { display: none !important; }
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
  // Narrow viewports collapse the dock by default on first load (main.js:
  // window.innerWidth < 960, mobile-first "worm fills the screen") — open it
  // through the production toggle so the seed input and the delegated
  // theme/weather controls are reachable. At <=959px the dock is an absolute
  // slide-over, so opening it never reflows the canvas.
  if (!(await page.locator("#sandbox-seed").isVisible())) {
    await page.click("#btn-dock-toggle");
    await page.locator("#sandbox-seed").waitFor({ state: "visible", timeout: 5_000 });
  }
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

// Teleport to the pier-approach cell, let the render head snap to the coast
// point, then derive the camera azimuth from the ACTUAL head position (the
// render frame is offset from the game-cell frame by a fixed world center, so
// we never assume the landing point — we measure it). Returns the resolved
// pose (with the computed az) and the measured head for the record.
async function aimAtHarbor(page, pose) {
  await page.evaluate(([x, y]) => window.__setWormCell(x, y), [PIER_APPROACH_CELL.x, PIER_APPROACH_CELL.y]);
  await pump(page, RENDER_FRAMES); // head snap + decor settle
  const head = await page.evaluate(() => window.__voxelDebug().headPos); // [x, z] render frame
  const az = Math.atan2(head[0] - PEAK.x, head[1] - PEAK.z) + (pose.azOffset ?? 0);
  const resolved = { az: +az.toFixed(4), el: pose.el, dist: pose.dist };
  await page.evaluate((p) => window.__setCamPose(p), resolved);
  await pump(page, RENDER_FRAMES);
  return { resolved, head };
}

async function captureCanvas(page, outDir, name, { attempts = 3 } = {}) {
  // Hiding the HUD reflows the layout: the canvas grows from ~947×759 to the
  // full viewport, and a canvas resize CLEARS the WebGL backing store. The
  // last render therefore leaves a blank buffer — re-render at the new size
  // before reading the box / capturing (diag5: 7 KB blank → 285 KB rendered).
  // A mid-session theme rebuild can also present one stale cleared beat later
  // (roundtrip pngC: the probe right after showed 42 draw calls while the
  // capture was flat) — verify EVERY capture against the blank-canvas contract
  // and re-pump with a real-time settle instead of shipping a blank still.
  // The post-run guard stays the final authority: a capture still blank after
  // the last attempt fails its case.
  const file = `${name}.canvas.png`;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await pump(page, RENDER_FRAMES);
    const box = await page.locator("#voxel-canvas").boundingBox();
    const png = box
      ? await page.screenshot({ clip: box, timeout: 60_000 })
      : await page.screenshot({ timeout: 60_000 });
    writeFileSync(join(outDir, file), png);
    const s = pngStats(join(outDir, file));
    if (s.uniqueColors >= BLANK_MAX_UNIQUE_COLORS) return file;
    if (attempt < attempts) {
      const dbg = await page.evaluate(() => window.__voxelDebug());
      console.log(
        `\n    [${name}] attempt ${attempt}/${attempts} blank (${s.uniqueColors} unique colors; ` +
        `drawCalls=${dbg.drawCalls} theme=${dbg.theme} ready=${dbg.ready}) — settling + re-pumping`,
      );
      await page.waitForTimeout(400);
    }
  }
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
      // Scoped hide rules injected once; the body class toggles per phase —
      // the dock houses the setup controls, so chrome must be visible while
      // the delegated clicks fire and hidden for every capture.
      await page.addStyleTag({ content: HUD_HIDE_CSS });
      const hudOff = (on) => page.evaluate((v) => document.body.classList.toggle("hud-off", v), on);
      await applyCaseSetup(page, baseUrl, { seed });
      if (spec.kind === "roundtrip") {
        // A→B→A: VOLCANO(winter) → GARDEN (unrelated theme) → VOLCANO(winter).
        const wide = POSES.wide;
        await aimAtHarbor(page, wide);
        await hudOff(true);
        entry.pngA = await captureCanvas(page, outDir, `${spec.name}-a-volcano-winter`);
        entry.poseA = await page.evaluate(() => window.__voxelDebug().cameraPose);

        await hudOff(false);
        await page.click('[data-attr="theme"] [data-val="GARDEN"]');
        await settleUi(page);
        await pump(page, RENDER_FRAMES * 2);
        entry.garden = await probe(page);
        if (entry.garden.theme !== "GARDEN") failures.push(`unrelated theme hop: theme=${entry.garden.theme}`);
        await hudOff(true);
        entry.pngB = await captureCanvas(page, outDir, `${spec.name}-b-garden`);

        await hudOff(false);
        await page.click('[data-attr="theme"] [data-val="VOLCANO"]');
        await settleUi(page);
        // The seam re-resolves from the URL on every decor rebuild: the return
        // visit must land on the SAME winter pose without any re-injection.
        await aimAtHarbor(page, wide);
        await hudOff(true);
        entry.pngC = await captureCanvas(page, outDir, `${spec.name}-c-volcano-winter-return`);
        entry.poseC = await page.evaluate(() => window.__voxelDebug().cameraPose);
        const dbg = await probe(page);
        entry.debug = { mode: dbg.mode, ready: dbg.ready, drawCalls: dbg.drawCalls, triangles: dbg.triangles, theme: dbg.theme };
        if (dbg.theme !== "VOLCANO") failures.push(`return hop: theme=${dbg.theme}`);
        if (!dbg.ready || dbg.mode !== "3d") failures.push("return hop: renderer not ready-3d");
      } else {
        const pose = spec.kind === "oblique" ? POSES.oblique : POSES.wide;
        const { resolved } = await aimAtHarbor(page, pose);
        await hudOff(true);
        entry.pose = resolved;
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
        // headPos is [x, z] in the RENDER frame; the pier-approach teleport must
        // snap to the deterministic coast point. A miss means the world build
        // changed — flag it loudly rather than mis-framing silently.
        const hp = dbg.headPos;
        if (!Array.isArray(hp) || Math.abs(hp[0] - COAST_SNAP.x) > 0.75 || Math.abs(hp[1] - COAST_SNAP.z) > 0.75) {
          failures.push(`worm not at coast snap ${JSON.stringify(COAST_SNAP)}: ${JSON.stringify(hp)}`);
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

// ---- PNG stats (unique colors + luma), via the shared decoder --------------
// Uses visual-png.mjs — the same decoder/stats visual-smoke.mjs relies on — so
// the blank-canvas guard measures uniqueColors: the robust signal that catches
// a cleared WebGL backing store, which a plain luminance spread misses (a dark
// blank frame still carries sdLum > 1, so the old guard let it through).

function pngStats(pngPath) {
  const img = decodePNG(readFileSync(pngPath));
  return { width: img.width, height: img.height, ...pngModuleStats(img) };
}

// ---- Grayscale silhouette strip + contact sheet ----------------------------

async function composeSheets(browser, entries, outDir) {
  const wides = entries.filter((e) => e.kind === "wide" && e.viewport.width === 1280 && e.png);
  // Grayscale strip: the four matched harbor wides through grayscale(1) — the
  // rim/coast silhouette contract made visible (the pure-module tests pin
  // pairwise distinctness; this is the human-review view).
  //
  // Three stacked sections, each a 2×2 grid of the SAME four matched captures
  // (no new renders — the zoom rows are CSS windows into the same frames, so
  // the matched-camera discipline carries through):
  //   1. full frames — scene context per season;
  //   2. rim zoom — the cone region where the seasonal rim/vent geometry lands
  //      (pixel-diff hot band, x 460–980 / y 0–280);
  //   3. coast zoom — the shelf-edge waterline band where the seasonal coast
  //      geometry lands: foam line, winter crust steps, autumn/winter lobe,
  //      gap headland (projected from render coords x −22.5..−15.7 /
  //      z −19..−10.3 through the wide camera → screen x ~590–790, y ~195–220;
  //      crop x 520–880 / y 150–300 with margin);
  //   4. oblique connection zoom — the rim-to-shore path (notch → switchback
  //      channel → delta apron → shore) from the OBLIQUE camera family, cropped
  //      to the cone+shelf band (x 520–1020 / y 0–360). This is the separate
  //      "rim-to-shore connection from an oblique angle" acceptance item made
  //      legible: at full-frame scale the connection reads as a faint dark-red
  //      patch (bloom/postfx is bypassed on software GL, so emissive voxels do
  //      not glow); zoomed, the stepped channel beds + revetment walls + delta
  //      fan + shelf read as continuous geometry.
  // Why the zoom rows: at full-frame scale the seasonal silhouette deltas fall
  // below perception — a reviewer reading the old 2×2-only strip called all
  // four panels identical even though the pixel diff shows the cone region
  // changing (max Δlum 178). The contract must be legible, not just true.
  // Grayscale safety: every delta below is proven on the LUMINANCE channel
  // (region diff = 0.2126R+0.7152G+0.0722B), so grayscale(1) preserves it by
  // construction; contrast(1.08) only amplifies deviation from mid-gray.
  const obliques = entries.filter((e) => e.kind === "oblique" && e.viewport.width === 1280 && e.png);
  if (wides.length === 4) {
    const CELL_W = 780;
    const ZOOMS = [
      { title: "1 · MATCHED HARBOR WIDES — full frames, identical camera/seed (grayscale)", crop: null, src: wides },
      { title: "2 · RIM ZOOM — cone region cropped from the same matched frames (grayscale)", crop: [460, 0, 980, 280], src: wides },
      { title: "3 · COAST ZOOM — shelf-edge waterline: foam line / winter steps / autumn lobe / gap headland, cropped from the same matched frames (grayscale)", crop: [520, 150, 880, 300], src: wides },
    ];
    if (obliques.length === 4) {
      ZOOMS.push({ title: "4 · OBLIQUE CONNECTION ZOOM — rim notch → switchback channel → delta → shore, from the oblique camera (grayscale)", crop: [520, 0, 1020, 360], src: obliques });
    }
    const sections = ZOOMS.map(({ title, crop, src }) => {
      const [cw, ch] = crop ? [crop[2] - crop[0], crop[3] - crop[1]] : [1280, 800];
      const scale = CELL_W / cw;
      const cellH = Math.round(ch * scale);
      const cells = src.map((e) => {
        const b64 = readFileSync(join(outDir, e.png)).toString("base64");
        const img = crop
          ? `<div class="win" style="height:${cellH}px"><img src="data:image/png;base64,${b64}" ` +
            `style="width:${Math.round(1280 * scale)}px;margin-left:${Math.round(-crop[0] * scale)}px;margin-top:${Math.round(-crop[1] * scale)}px" /></div>`
          : `<img src="data:image/png;base64,${b64}" style="width:${CELL_W}px" />`;
        return `<figure>${img}<figcaption>${e.season}</figcaption></figure>`;
      }).join("");
      return `<section><h2>${title}</h2><div class="grid">${cells}</div></section>`;
    }).join("");
    const html = `<!doctype html><html><head><style>
      body { background:#000; margin:0; color:#e5e7eb; font:13px/1.4 monospace; }
      section { padding:10px 12px 4px; }
      h2 { font-size:13px; font-weight:600; margin:0 0 8px; color:#9ca3af; }
      .grid { display:grid; grid-template-columns:repeat(2, ${CELL_W}px); gap:6px; }
      figure { margin:0; position:relative; }
      .win { overflow:hidden; position:relative; background:#000; }
      img { display:block; filter:grayscale(1) contrast(1.08); }
      figcaption { position:absolute; left:6px; top:6px; color:#fff; background:rgba(0,0,0,.6);
                   font:12px/1.4 monospace; padding:2px 8px; z-index:2; }
    </style></head><body>${sections}</body></html>`;
    const page = await browser.newPage({ viewport: { width: CELL_W * 2 + 30, height: 900 } });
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
  // Recompose the review sheets from an existing run (no captures, no server
  // needed) — iterates the strip/sheet design against the recorded manifest.
  const composeOnly = arg("compose-only", null);
  if (composeOnly) {
    const dir = resolve(composeOnly);
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    const browserInfo = resolveBrowser();
    const browser = await chromium.launch({ executablePath: browserInfo.exe, args: BROWSER_ARGS });
    try {
      await composeSheets(browser, manifest.cases, dir);
    } finally {
      await browser.close();
    }
    console.log(`recomposed sheets in ${dir} from ${manifest.cases.length} recorded cases`);
    return;
  }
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

    // Non-blank proof for every 3D capture: unique-color count (the
    // blank-canvas contract). A cleared WebGL buffer collapses to a handful of
    // colors; a rendered scene is far above the threshold.
    for (const e of entries) {
      for (const key of ["png", "pngA", "pngB", "pngC"]) {
        if (!e[key]) continue;
        e[`${key}Stats`] = pngStats(join(outDir, e[key]));
        const s = e[`${key}Stats`];
        if (s.uniqueColors < BLANK_MAX_UNIQUE_COLORS) {
          e.failures.push(`${key}: blank-canvas contract — ${s.uniqueColors} unique colors (< ${BLANK_MAX_UNIQUE_COLORS}), topColorFraction=${s.topColorFraction}`);
        }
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
    cameraRig: { pierApproachCell: PIER_APPROACH_CELL, coastSnap: COAST_SNAP, peak: PEAK, poses: POSES },
    cases: entries,
  };
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

  const failed = entries.filter((e) => e.failures.length);
  console.log(`\n${entries.length - failed.length}/${entries.length} cases ok · manifest ${join(outDir, "manifest.json")}`);
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => { console.error(err); process.exitCode = 1; });