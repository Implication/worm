#!/usr/bin/env node
// worm#123 — ambient HUD e2e harness: Observe-only idle chrome hide, touch
// wake, keyboard wake and reduced motion, against the built Spin client in
// real Chromium.
//
// Companion to the node contract tests (ui/test/ambient-hud.test.mjs, which
// prove the pure controller on synthetic time). This harness proves the
// DOM integration end-to-end: the single poll timer, the capture-phase wake
// listeners, the click swallow, the dock/tab snapshot-restore, and the
// renderer's authoritative Observe state — in portrait, landscape, desktop,
// touch and keyboard lanes, ten enter/exit cycles deep, with reduced motion
// both ways.
//
// Reproduction (from a fresh checkout, repo root):
//   npm --prefix ui ci
//   npm --prefix ui run build                              # ui/dist/bundle.js
//   cargo build --target wasm32-wasip2 --release           # embeds the bundle
//   spin up --listen 127.0.0.1:3000 &                      # loopback Spin
//   node ui/scripts/ambient-hud-e2e.mjs                    # this harness
//   node ui/scripts/ambient-hud-e2e.mjs --only ten-cycles  # subset
//
// The browser binary resolves exactly like the visual-smoke harness
// ($WORM_UI_BROWSER → pinned ms-playwright build 1228 → system chromium).
// WebGL runs through SwiftShader. The render loop is NOT stubbed here: the
// Observe camera keeps flying while the chrome is hidden, so the captured
// "HUD-free" frames are a genuinely continuous sequence.
//
// Capture contracts (all must hold or the run exits 1):
//   A1 arm        Observe entry arms the ambient session: state visible,
//                 timer armed, live-interval delta exactly +1 (the ONE poll
//                 timer — no duplicates); outside Observe everything is off.
//   A2 idle-hide  After the idle window with no interaction and no blocker,
//                 chrome hides: body.ambient-hidden, header+dock display:none,
//                 inert + aria-hidden, ZERO visible focusable controls inside
//                 the hidden chrome, no focus left inside it, and the Observe
//                 session itself survives (a stationary tap never ends it).
//   A3 restore    Exit restores chrome AND the actual dock/tab state (the tab
//                 selected before entering is selected again; dock visibility
//                 is untouched), the timer disarms (interval baseline exact).
//   A4 wake-tap   The first tap/click after hiding reveals the chrome WITHOUT
//                 acting on whatever sits under the tap (the settings button's
//                 popover stays closed); the SECOND tap at the same spot
//                 activates it. Works with mouse and touch.
//   A5 keyboard   Tab wakes the chrome; Escape exits Observe (chrome restored);
//                 focus inside the chrome blocks the hide until it leaves.
//   A6 background While the page is hidden (simulated — headless cannot truly
//                 suspend), no spontaneous wake and the timer survives; after
//                 resume the chrome stays hidden until the first interaction.
//   A7 cycles     Ten enter/exit cycles: per-cycle interval delta +1/−1 exact,
//                 enter/exit/hide counters exact, no timer accumulation, final
//                 baseline == initial baseline. (?ambientIdle= is verified.)
//   A8 reduced    With prefers-reduced-motion: reduce the full cycle works and
//                 the shot planner reports REDUCED motion (FULL with it off) —
//                 runtime media-query respect, not build-time. A continuous
//                 HUD-free frame sequence is captured in both modes.
//   A9 errors     Zero page errors and zero unwhitelisted console errors in
//                 every case (same allowlist rationale as visual-smoke).
//
// Exit codes: 0 = all contracts held, 1 = contract failure(s),
// 2 = setup error (Spin unreachable, stale bundle, missing browser, bad args).

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));
const UI_DIR = resolve(SCRIPT_DIR, "..");

// ---- Pinned harness parameters ---------------------------------------------
const WORLD_SEED = 1337;          // pinned world seed (the UI default)
const IDLE_SHORT_MS = 800;        // harness idle window (product min is 500)
const IDLE_PARAM_MS = 1200;       // ?ambientIdle= value the cycles case verifies
const HIDE_WAIT_MS = 20_000;      // ceiling: toast(2s) + idle + poll + SwiftShader lag
const STATE_WAIT_MS = 10_000;     // ceiling for a single ambient state transition
const PAGE_TIMEOUT_MS = 60_000;
const BOOT_TIMEOUT_MS = 90_000;   // CDN-loaded Three.js gets a generous budget
const SETTLE_MS = 1200;           // boot-time intervals must all be armed first

const BROWSER_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--enable-unsafe-swiftshader", // software WebGL (SwiftShader) in headless
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--hide-scrollbars",
  "--force-color-profile=srgb",
  "--mute-audio",
];

// Console-error allowlist: same rationale as the visual-smoke harness.
const CONSOLE_ALLOWLIST = [
  // The harness aborts /api/world/** (server-world bridge) so cases are a
  // pure function of the pinned inputs; the browser logs the aborted fetch.
  /net::ERR_FAILED/,
  // Known host-level CDN flap; the renderer's multi-CDN fallback recovers.
  /net::ERR_NETWORK_CHANGED/,
  // Spin's catch-all route 404s /favicon.ico; index.html declares none.
  /favicon\.ico/,
];

class SetupError extends Error {}
class UsageError extends Error {}

// ---- CLI ---------------------------------------------------------------------
function parseArgs(argv) {
  const opts = {
    baseUrl: process.env.WORM_SMOKE_BASE_URL || "http://127.0.0.1:3000",
    out: null,
    only: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base-url") opts.baseUrl = argv[++i];
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--only") opts.only = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--help" || a === "-h") { printUsage(); process.exit(0); }
    else throw new UsageError(`unknown argument: ${a}`);
  }
  return opts;
}

function printUsage() {
  console.log(`usage: node scripts/ambient-hud-e2e.mjs [options]
  --base-url <url>    loopback Spin base URL (default http://127.0.0.1:3000)
  --out <dir>         output directory (default ambient-out/run-<UTC stamp>)
  --only <csv>        comma-separated subset of case names`);
}

// ---- Browser resolution (identical ladder to visual-smoke) --------------------
function resolveBrowser() {
  const fromEnv = process.env.WORM_UI_BROWSER;
  if (fromEnv) {
    if (!existsSync(fromEnv)) {
      throw new SetupError(`WORM_UI_BROWSER points at a missing file: ${fromEnv}`);
    }
    return { path: fromEnv, source: "WORM_UI_BROWSER" };
  }
  const cache = join(homedir(), ".cache", "ms-playwright");
  const installHint = "install one with: npx playwright-core install chromium-headless-shell (or `chromium`)";
  if (existsSync(cache)) {
    const pinned = join(cache, "chromium_headless_shell-1228", "chrome-headless-shell-linux64", "chrome-headless-shell");
    if (existsSync(pinned)) return { path: pinned, source: "ms-playwright cache (pinned build 1228)" };
    const dirs = [];
    for (const entry of readdirSafe(cache)) {
      const m = /^(chromium_headless_shell|chromium)-(\d+)$/.exec(entry);
      if (m) dirs.push({ entry, kind: m[1], rev: Number(m[2]) });
    }
    dirs.sort((a, b) => (a.kind === b.kind ? b.rev - a.rev : a.kind === "chromium_headless_shell" ? -1 : 1));
    for (const d of dirs) {
      const sub = d.kind === "chromium_headless_shell"
        ? join(cache, d.entry, "chrome-headless-shell-linux64", "chrome-headless-shell")
        : join(cache, d.entry, "chrome-linux64", "chrome");
      if (existsSync(sub)) return { path: sub, source: `ms-playwright cache (${d.entry})` };
    }
  }
  for (const sys of ["/usr/bin/chromium-browser", "/usr/bin/chromium", "/snap/bin/chromium"]) {
    if (existsSync(sys)) return { path: sys, source: "system chromium" };
  }
  throw new SetupError(`no Chromium found. ${installHint}`);
}

function readdirSafe(p) {
  try { return readdirSync(p); } catch { return []; }
}

// ---- Preflight: Spin reachable + served bundle == built bundle -----------------
async function preflight(baseUrl) {
  let health;
  try {
    const res = await fetch(baseUrl + "/healthz", { signal: AbortSignal.timeout(10_000) });
    health = { status: res.status, body: await res.text() };
  } catch (e) {
    throw new SetupError(
      `Spin not reachable at ${baseUrl} (${e.message}).\n` +
      `Build and serve first:\n` +
      `  npm --prefix ui ci && npm --prefix ui run build\n` +
      `  cargo build --target wasm32-wasip2 --release\n` +
      `  spin up --listen 127.0.0.1:3000 &`
    );
  }
  if (health.status !== 200) {
    throw new SetupError(`Spin /healthz returned ${health.status}: ${health.body.slice(0, 200)}`);
  }
  const localPath = join(UI_DIR, "dist", "bundle.js");
  if (!existsSync(localPath)) {
    throw new SetupError(`ui/dist/bundle.js missing — run: npm --prefix ui run build`);
  }
  const local = createHash("sha256").update(readFileSync(localPath)).digest("hex");
  let served;
  try {
    const res = await fetch(baseUrl + "/dist/bundle.js", { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    served = createHash("sha256").update(Buffer.from(await res.arrayBuffer())).digest("hex");
  } catch (e) {
    throw new SetupError(`could not fetch served /dist/bundle.js from ${baseUrl}: ${e.message}`);
  }
  if (served !== local) {
    throw new SetupError(
      `served bundle (${served.slice(0, 16)}…) ≠ built ui/dist/bundle.js (${local.slice(0, 16)}…).\n` +
      `The wasm embeds the bundle at compile time — rebuild and restart Spin.`
    );
  }
  return { localSha256: local, servedSha256: served, health };
}

function gitCommit() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: UI_DIR, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

// ---- In-page test-only adapters ------------------------------------------------
function makeInitScript() {
  return `(() => {
  // worm#123 test-only: seeded Math.random (same stream as visual-smoke) so
  // scene randomness is reproducible per run. Production code is untouched.
  {
    const SEED = 0x5eed128 >>> 0;
    let a = SEED;
    Math.random = function wormAmbientSeededRandom() {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // worm#123 test-only: interval accounting. The ambient-HUD contract is
  // "ONE poll timer, armed only while Observe is active, never duplicated" —
  // wrapping setInterval/clearInterval with a live-id set makes that count
  // observable from the harness (every app interval is created after this
  // init script runs, so nothing escapes the accounting).
  {
    const liveIds = new Set();
    const stats = { created: 0, cleared: 0 };
    const origSet = window.setInterval.bind(window);
    const origClear = window.clearInterval.bind(window);
    window.setInterval = function wormAmbientCountedSetInterval(...args) {
      const id = origSet(...args);
      liveIds.add(id);
      stats.created += 1;
      return id;
    };
    window.clearInterval = function wormAmbientCountedClearInterval(id) {
      if (liveIds.delete(id)) stats.cleared += 1;
      return origClear(id);
    };
    window.__intervalStats = () => ({ live: liveIds.size, created: stats.created, cleared: stats.cleared });
  }
})();`;
}

// ---- Probes (evaluated in-page) --------------------------------------------------
const PROBE_AMBIENT = () => window.__ambientHud();

const PROBE_DOM = () => {
  const header = document.querySelector("header.w-header");
  const dock = document.getElementById("side-dock");
  const focusSel = "button, input, select, textarea, a[href], [tabindex]";
  const visibleFocusables = [];
  for (const root of [header, dock]) {
    if (!root) continue;
    for (const el of root.querySelectorAll(focusSel)) {
      if (el.getClientRects().length > 0) visibleFocusables.push(el.id || el.tagName);
    }
  }
  const ae = document.activeElement;
  const dbg = window.__voxelDebug();
  const pop = document.getElementById("quick-settings");
  const tabOn = document.querySelector("[data-dock-tab][aria-selected='true']");
  return {
    bodyHidden: document.body.classList.contains("ambient-hidden"),
    headerDisplay: header ? getComputedStyle(header).display : "missing",
    dockDisplay: dock ? getComputedStyle(dock).display : "missing",
    headerInert: header ? header.inert : null,
    dockInert: dock ? dock.inert : null,
    headerAria: header ? header.getAttribute("aria-hidden") : null,
    dockAria: dock ? dock.getAttribute("aria-hidden") : null,
    visibleFocusables,
    focusInChrome: !!(ae && (header.contains(ae) || dock.contains(ae))),
    selectedTab: tabOn ? tabOn.dataset.dockTab : null,
    dockCollapsed: dock ? dock.classList.contains("dock-collapsed") : null,
    toastVisible: !document.getElementById("toast").classList.contains("hidden"),
    popoverOpen: !!(pop.matches(":popover-open") || pop.classList.contains(":popover-open")),
    observeActive: !!(dbg.observe && dbg.observe.active),
    plannerMotion: dbg.observe && dbg.observe.motion ? dbg.observe.motion : null,
    rendererMode: dbg.mode,
    seed: (document.getElementById("sandbox-seed") || {}).value ?? null,
    sandboxBtn: ((document.getElementById("btn-sandbox") || {}).textContent || "").trim(),
    theme: dbg.theme,
    weather: dbg.weather,
  };
};

async function probeDom(page) { return page.evaluate(PROBE_DOM); }
async function probeAmbient(page) { return page.evaluate(PROBE_AMBIENT); }
// The ambient snapshot has no observe field by design (the HUD never mutates
// the session); read the authoritative flag from the renderer debug hook.
async function probeObserve(page) {
  return page.evaluate(() => {
    const o = window.__voxelDebug().observe;
    return { observeActive: !!(o && o.active) };
  });
}
async function intervalStats(page) { return page.evaluate(() => window.__intervalStats()); }

async function waitAmbient(page, state, timeout = STATE_WAIT_MS) {
  await page.waitForFunction((want) => window.__ambientHud().state === want, state, { polling: 100, timeout });
}

async function waitObserve(page, active, timeout = STATE_WAIT_MS) {
  await page.waitForFunction(
    (want) => { const o = window.__voxelDebug().observe; return !!o && o.active === want; },
    active, { polling: 100, timeout }
  );
}

async function canvasCenter(page) {
  return page.evaluate(() => {
    const canvases = [...document.querySelectorAll("canvas")];
    const c = canvases.find((el) => el.getBoundingClientRect().width > 0) || canvases[0];
    const r = c.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });
}

async function bootPage(page, baseUrl, bootOpts = {}) {
  const path = bootOpts.path || "/";
  await page.goto(baseUrl + path, { waitUntil: "load", timeout: PAGE_TIMEOUT_MS });
  // onload installs every debug hook last (__serverWorld is the final
  // statement of window.onload), so its presence means boot completed.
  await page.waitForFunction(() => typeof window.__serverWorld === "function", null, {
    polling: 250, timeout: BOOT_TIMEOUT_MS,
  });
  // Observe needs the 3D voxel renderer — fail loudly on the 2D fallback
  // (same gate as visual-smoke's C1).
  await page.waitForFunction(() => {
    const d = window.__voxelDebug ? window.__voxelDebug() : null;
    return !!d && d.mode === "3d" && d.ready === true;
  }, null, { polling: 250, timeout: BOOT_TIMEOUT_MS });
  if (bootOpts.setIdle !== false) {
    await page.evaluate((ms) => window.__ambientHud({ idleMs: ms }), IDLE_SHORT_MS);
  }
  // Settle: boot-time intervals (stats 600ms, scrubber 250ms, spectator
  // 400ms, server-world bridge when sandbox) must all be armed before any
  // baseline is taken — otherwise entry deltas are measured against a
  // still-arming app.
  await page.waitForTimeout(SETTLE_MS);
}

// The Observe button lives in the dock's Lab tab (panel-lab) — expanding the
// dock and selecting Lab is the only real user path in (and out, while the
// chrome is up). The helper performs exactly that, mouse or touch.
async function enterObserve(page, { touch }) {
  const dom0 = await probeDom(page);
  if (dom0.dockCollapsed) {
    const mt = await page.locator("#btn-dock-toggle").boundingBox();
    if (!mt) throw new Error("setup: #btn-dock-toggle has no bounding box");
    if (touch) await page.touchscreen.tap(mt.x + mt.width / 2, mt.y + mt.height / 2);
    else await page.click("#btn-dock-toggle");
    await page.waitForFunction(() => !document.getElementById("side-dock").classList.contains("dock-collapsed"), null, { polling: 100, timeout: 5_000 });
  }
  const tab = await page.locator("#tab-lab").boundingBox();
  if (!tab) throw new Error("setup: #tab-lab has no bounding box");
  if (touch) await page.touchscreen.tap(tab.x + tab.width / 2, tab.y + tab.height / 2);
  else await page.click("#tab-lab");
  await page.waitForFunction(() => {
    const t = document.querySelector("[data-dock-tab][aria-selected='true']");
    return !!t && t.dataset.dockTab === "lab";
  }, null, { polling: 100, timeout: 5_000 });
  // The Observe button only becomes visible once panel-lab is shown.
  await page.waitForFunction(() => {
    const b = document.getElementById("btn-spectator");
    return !!b && b.getClientRects().length > 0;
  }, null, { polling: 100, timeout: 5_000 });
  const ob = await page.locator("#btn-spectator").boundingBox();
  if (!ob) throw new Error("setup: #btn-spectator has no bounding box after Lab selection");
  if (touch) await page.touchscreen.tap(ob.x + ob.width / 2, ob.y + ob.height / 2);
  else await page.click("#btn-spectator");
}

// Exit through the same button (touch lane — no keyboard on a phone).
async function exitObserveViaButton(page, { touch }) {
  const ob = await page.locator("#btn-spectator").boundingBox();
  if (!ob) throw new Error("setup: #btn-spectator not visible for the exit tap");
  if (touch) await page.touchscreen.tap(ob.x + ob.width / 2, ob.y + ob.height / 2);
  else await page.click("#btn-spectator");
}

// Shared hidden-chrome assertions (A2). Returns failure strings.
function checkHiddenDom(dom, label) {
  const f = [];
  if (!dom.bodyHidden) f.push(`${label}: body.ambient-hidden missing while hidden`);
  if (dom.headerDisplay !== "none") f.push(`${label}: header display=${dom.headerDisplay} (expected none)`);
  if (dom.dockDisplay !== "none") f.push(`${label}: dock display=${dom.dockDisplay} (expected none)`);
  if (!dom.headerInert || !dom.dockInert) f.push(`${label}: header/dock not inert while hidden`);
  if (dom.headerAria !== "true" || dom.dockAria !== "true") f.push(`${label}: aria-hidden not set while hidden`);
  if (dom.visibleFocusables.length !== 0) {
    f.push(`${label}: ${dom.visibleFocusables.length} visible focusable controls inside hidden chrome: ${dom.visibleFocusables.slice(0, 6).join(", ")}`);
  }
  if (dom.focusInChrome) f.push(`${label}: focus stuck inside hidden chrome`);
  if (!dom.observeActive) f.push(`${label}: Observe session ended while chrome hidden`);
  return f;
}

// Shared restored-chrome assertions (A3).
function checkRestoredDom(dom, label, expect) {
  const f = [];
  if (dom.bodyHidden || dom.headerDisplay === "none" || dom.dockDisplay === "none") {
    f.push(`${label}: chrome not restored (bodyHidden=${dom.bodyHidden} header=${dom.headerDisplay} dock=${dom.dockDisplay})`);
  }
  if (dom.headerInert || dom.dockInert) f.push(`${label}: chrome still inert after restore`);
  if (dom.selectedTab !== expect.selectedTab) {
    f.push(`${label}: original tab not restored (selectedTab=${dom.selectedTab}, expected ${expect.selectedTab})`);
  }
  if (dom.dockCollapsed !== expect.dockCollapsed) {
    f.push(`${label}: dock visibility changed by ambient cycle (collapsed=${dom.dockCollapsed}, expected ${expect.dockCollapsed})`);
  }
  return f;
}

// ---- Cases ---------------------------------------------------------------------

// A1 + A2 + A3 + A5 on desktop: tab selection, idle hide, focus block,
// Tab wake, Escape exit, restore with the original tab selected.
async function caseDesktopKeyboard(page, ctx) {
  const f = [];
  const baseline = await intervalStats(page);

  // A1: enter Observe through the real user path (dock → Lab → Observe).
  // The Lab tab is the distinctive non-default tab under test: whatever the
  // ambient cycle does, exit must leave it selected (A3).
  const before = await intervalStats(page);
  await enterObserve(page, { touch: false });
  await waitObserve(page, true);
  await page.waitForFunction(() => window.__ambientHud().active === true, null, { polling: 100, timeout: STATE_WAIT_MS });
  let amb = await probeAmbient(page);
  let stats = await intervalStats(page);
  if (!amb.timerArmed) f.push("A1: ambient timer not armed after Observe entry");
  if (stats.live - before.live !== 1) f.push(`A1: interval delta on entry ${stats.live - before.live} (expected exactly +1 — one poll timer)`);
  if (amb.state !== "visible") f.push(`A1: state after entry ${amb.state} (expected visible)`);

  // A2: the entry toast defers the first hide; then idle hides the chrome.
  let dom = await probeDom(page);
  if (!dom.toastVisible) ctx.notes.push("entry toast not visible at probe time — live deferral not observed (toast auto-hides on its 2s timer)");
  await waitAmbient(page, "hidden", HIDE_WAIT_MS);
  amb = await probeAmbient(page);
  dom = await probeDom(page);
  f.push(...checkHiddenDom(dom, "A2"));
  if (amb.hideCount !== 1) f.push(`A2: hideCount ${amb.hideCount} (expected 1)`);
  await ctx.shot(page, "hidden-hud");

  // A5: focus inside the chrome blocks the hide until it leaves.
  const c = await canvasCenter(page);
  await page.mouse.click(c.x, c.y); // wake tap on the canvas (stationary)
  await waitAmbient(page, "visible");
  amb = await probeAmbient(page);
  const obsAfterWake = await probeObserve(page);
  if (!obsAfterWake.observeActive) f.push("A5: stationary wake tap ended the Observe session");
  await page.evaluate(() => document.getElementById("btn-settings").focus());
  await page.waitForTimeout(IDLE_SHORT_MS + 1600); // past the deadline + several polls
  amb = await probeAmbient(page);
  dom = await probeDom(page);
  if (amb.state !== "visible" || dom.bodyHidden) {
    f.push(`A5: hide NOT blocked by focused chrome control (state=${amb.state} bodyHidden=${dom.bodyHidden})`);
  }
  await page.evaluate(() => document.activeElement.blur());
  await waitAmbient(page, "hidden", HIDE_WAIT_MS);

  // A5: Tab wakes; Escape exits Observe through the controller.
  await page.keyboard.press("Tab");
  await waitAmbient(page, "visible");
  await page.keyboard.press("Escape");
  await waitAmbient(page, "off");
  await waitObserve(page, false);
  amb = await probeAmbient(page);
  stats = await intervalStats(page);
  dom = await probeDom(page);
  if (amb.timerArmed) f.push("A3: ambient timer still armed after exit");
  if (stats.live !== baseline.live) f.push(`A3: interval baseline drift after exit (${stats.live} vs ${baseline.live})`);
  f.push(...checkRestoredDom(dom, "A3", { selectedTab: "lab", dockCollapsed: false }));
  if (amb.exitCount !== 1) f.push(`A3: exitCount ${amb.exitCount} (expected 1)`);
  await ctx.shot(page, "restored-hud");
  return { failures: f };
}

// A4 with a mouse: the wake click must not activate the button under it.
async function caseDesktopSwallow(page, ctx) {
  const f = [];
  const box = await page.locator("#btn-settings").boundingBox();
  if (!box) return { failures: ["setup: #btn-settings has no bounding box"] };
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;

  await enterObserve(page, { touch: false });
  await waitObserve(page, true);
  await waitAmbient(page, "hidden", HIDE_WAIT_MS);
  // Hold the chrome up for the two-click assertion: a screenshot on software
  // GL can outlast the short test idle, and a re-hide between the clicks
  // would turn click 2 into another reveal tap instead of an activation.
  await page.evaluate(() => window.__ambientHud({ idleMs: 60_000 }));

  // First click at the settings button's position: reveals chrome, swallowed.
  await page.mouse.click(cx, cy);
  await waitAmbient(page, "visible");
  let dom = await probeDom(page);
  if (dom.popoverOpen) f.push("A4: wake click activated the background button (popover opened)");
  if (!dom.observeActive) f.push("A4: wake click ended the Observe session");
  await ctx.shot(page, "swallow-woke");

  // Second click at the same position: activates normally.
  await page.mouse.click(cx, cy);
  await page.waitForFunction(() => {
    const p = document.getElementById("quick-settings");
    return p.matches(":popover-open") || p.classList.contains(":popover-open");
  }, null, { polling: 100, timeout: 5_000 }).catch(() => {});
  dom = await probeDom(page);
  if (!dom.popoverOpen) f.push("A4: second click did not activate the settings button");
  await ctx.shot(page, "swallow-activated");

  // Teardown: outside click closes the popover, Escape exits Observe.
  const c = await canvasCenter(page);
  await page.mouse.click(c.x, c.y);
  await page.keyboard.press("Escape");
  await waitAmbient(page, "off");
  return { failures: f };
}

// A1–A4 on touch portrait: tap entry, hidden capture, tap-twice swallow,
// tap exit with the collapsed-dock state preserved.
async function caseMobilePortrait(page, ctx) {
  const f = [];
  const baseline = await intervalStats(page);

  // Measure the chrome button's position while the chrome is visible — the
  // hidden chrome is display:none, so there is no box to measure after hide.
  const set = await page.locator("#btn-settings").boundingBox();
  if (!set) return { failures: ["setup: #btn-settings has no bounding box (portrait)"] };
  const sx = set.x + set.width / 2, sy = set.y + set.height / 2;

  // Touch entry: expand dock → Lab tab → Observe (the only real path in).
  const before = await intervalStats(page);
  await enterObserve(page, { touch: true });
  await waitObserve(page, true);
  await page.waitForFunction(() => window.__ambientHud().active === true, null, { polling: 100, timeout: STATE_WAIT_MS });
  let stats = await intervalStats(page);
  if (stats.live - before.live !== 1) f.push(`A1(touch): interval delta on entry ${stats.live - before.live} (expected +1)`);
  await waitAmbient(page, "hidden", HIDE_WAIT_MS);
  f.push(...checkHiddenDom(await probeDom(page), "A2(touch)"));
  await ctx.shot(page, "portrait-hidden");
  // Hold the chrome up for the two-tap assertion (same reason as desktop).
  await page.evaluate(() => window.__ambientHud({ idleMs: 60_000 }));

  // A4(touch): tap the settings position twice — first reveals (swallowed),
  // second activates. The coordinates were measured while the chrome was up.
  await page.touchscreen.tap(sx, sy);
  await waitAmbient(page, "visible");
  let dom = await probeDom(page);
  if (dom.popoverOpen) f.push("A4(touch): wake tap opened the background button's popover");
  if (!dom.observeActive) f.push("A4(touch): wake tap ended the Observe session");
  await page.touchscreen.tap(sx, sy);
  await page.waitForFunction(() => {
    const p = document.getElementById("quick-settings");
    return p.matches(":popover-open") || p.classList.contains(":popover-open");
  }, null, { polling: 100, timeout: 5_000 }).catch(() => {});
  dom = await probeDom(page);
  if (!dom.popoverOpen) f.push("A4(touch): second tap did not activate the settings button");
  await ctx.shot(page, "portrait-swallow");

  // Teardown: outside tap closes the popover, tap exits Observe.
  const c = await canvasCenter(page);
  await page.touchscreen.tap(c.x, c.y);
  await page.waitForTimeout(300);
  await exitObserveViaButton(page, { touch: true });
  await waitAmbient(page, "off");
  await waitObserve(page, false);
  stats = await intervalStats(page);
  if (stats.live !== baseline.live) f.push(`A3(touch): interval baseline drift (${stats.live} vs ${baseline.live})`);
  // State-neutral exit: the Lab tab (distinctive, non-default) is selected
  // again and the dock is exactly as the hide-time capture left it (expanded
  // — entering Observe requires it, and the ambient cycle must not clobber
  // it either way).
  f.push(...checkRestoredDom(await probeDom(page), "A3(touch)", { selectedTab: "lab", dockCollapsed: false }));
  await ctx.shot(page, "portrait-restored");
  return { failures: f };
}

// Same core cycle in landscape (the issue requires both orientations).
async function caseMobileLandscape(page, ctx) {
  const f = [];
  await enterObserve(page, { touch: true });
  await waitObserve(page, true);
  await waitAmbient(page, "hidden", HIDE_WAIT_MS);
  f.push(...checkHiddenDom(await probeDom(page), "A2(landscape)"));
  await ctx.shot(page, "landscape-hidden");
  // Tap wake (stationary) then exit through the button (no keyboard on a phone).
  const c = await canvasCenter(page);
  await page.touchscreen.tap(c.x, c.y);
  await waitAmbient(page, "visible");
  const amb = await probeAmbient(page);
  const obsWake = await probeObserve(page);
  if (!obsWake.observeActive) f.push("A4(landscape): wake tap ended the Observe session");
  await exitObserveViaButton(page, { touch: true });
  await waitAmbient(page, "off");
  f.push(...checkRestoredDom(await probeDom(page), "A3(landscape)", { selectedTab: "lab", dockCollapsed: false }));
  await ctx.shot(page, "landscape-restored");
  return { failures: f };
}

// A6: background/resume — no spontaneous wake while hidden, timer survives,
// chrome stays hidden after resume until the first interaction.
async function caseBackground(page, ctx) {
  const f = [];
  await enterObserve(page, { touch: true });
  await waitObserve(page, true);
  await waitAmbient(page, "hidden", HIDE_WAIT_MS);

  // Simulate backgrounding: headless cannot truly suspend the page, but the
  // HUD contract is observable — nothing may wake it on visibilitychange,
  // and the poll must survive. (A real background tab additionally throttles
  // timers; performance.now() keeps advancing, so the deadline logic is
  // unaffected either way.)
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForTimeout(1600);
  let amb = await probeAmbient(page);
  if (amb.state !== "hidden") f.push(`A6: spontaneous wake while backgrounded (state=${amb.state})`);
  if (!amb.timerArmed) f.push("A6: poll timer lost while backgrounded");

  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForTimeout(400);
  amb = await probeAmbient(page);
  if (amb.state !== "hidden") f.push(`A6: chrome woke without interaction after resume (state=${amb.state})`);

  const c = await canvasCenter(page);
  await page.mouse.click(c.x, c.y); // first interaction after resume
  await waitAmbient(page, "visible");
  amb = await probeAmbient(page);
  const obsResume = await probeObserve(page);
  if (!obsResume.observeActive) f.push("A6: resume tap ended the Observe session");
  await page.keyboard.press("Escape");
  await waitAmbient(page, "off");
  return { failures: f };
}

// A7: ten enter/exit cycles — the no-duplicate-timers/listeners contract.
// Also verifies the ?ambientIdle= URL window on the way in.
async function caseTenCycles(page, ctx) {
  const f = [];
  const ambParam = await probeAmbient(page);
  if (ambParam.idleMs !== IDLE_PARAM_MS) {
    f.push(`A7: ?ambientIdle=${IDLE_PARAM_MS} not honored (idleMs=${ambParam.idleMs})`);
  }
  await page.evaluate((ms) => window.__ambientHud({ idleMs: ms }), IDLE_SHORT_MS);
  // One setup pass (dock → Lab → Observe); every cycle then re-enters through
  // the still-visible Observe button and exits via Escape — the tab/dock stay
  // selected/expanded across cycles precisely because the ambient cycle is
  // state-neutral (asserted per cycle below).
  await enterObserve(page, { touch: false });
  await waitObserve(page, true);
  await page.keyboard.press("Escape"); // undo the setup entry; cycles start clean
  await waitAmbient(page, "off");
  // The setup cycle already counted one enter/exit — cycles assert deltas
  // against this baseline, not absolute counts.
  const counters = await probeAmbient(page);
  const baseline = await intervalStats(page);
  for (let i = 1; i <= 10; i++) {
    const before = await intervalStats(page);
    await page.click("#btn-spectator");
    await waitObserve(page, true);
    await page.waitForFunction(() => window.__ambientHud().active === true, null, { polling: 100, timeout: STATE_WAIT_MS });
    const afterEnter = await intervalStats(page);
    if (afterEnter.live - before.live !== 1) {
      f.push(`A7 cycle ${i}: entry interval delta ${afterEnter.live - before.live} (expected +1)`);
    }
    await waitAmbient(page, "hidden", HIDE_WAIT_MS);
    let amb = await probeAmbient(page);
    if (amb.hideCount !== i) f.push(`A7 cycle ${i}: hideCount ${amb.hideCount} (expected ${i})`);
    // Keyboard exit (Escape) — also exercises the wake-on-keydown path.
    await page.keyboard.press("Escape");
    await waitAmbient(page, "off");
    await waitObserve(page, false);
    const afterExit = await intervalStats(page);
    if (afterExit.live !== before.live) {
      f.push(`A7 cycle ${i}: exit did not restore the interval baseline (${afterExit.live} vs ${before.live})`);
    }
    amb = await probeAmbient(page);
    if (amb.enterCount !== counters.enterCount + i || amb.exitCount !== counters.exitCount + i) {
      f.push(`A7 cycle ${i}: counters enter=${amb.enterCount} exit=${amb.exitCount} (expected ${counters.enterCount + i}/${counters.exitCount + i})`);
    }
    if (amb.timerArmed) f.push(`A7 cycle ${i}: timer still armed after exit`);
  }
  const final = await intervalStats(page);
  if (final.live !== baseline.live) f.push(`A7: final interval baseline drift (${final.live} vs ${baseline.live})`);
  const dom = await probeDom(page);
  if (dom.bodyHidden) f.push("A7: chrome still hidden after ten cycles");
  if (dom.selectedTab !== "lab") f.push(`A7: tab state drifted (selectedTab=${dom.selectedTab}, expected lab)`);
  ctx.notes.push(`interval accounting after 10 cycles: ${JSON.stringify(final)}`);
  return { failures: f };
}

// A8: reduced motion on/off — full cycle + planner motion + continuous
// HUD-free frame sequence in both modes.
async function caseReduced(page, ctx, reduced) {
  const f = [];
  const tag = reduced ? "on" : "off";
  await enterObserve(page, { touch: false });
  await waitObserve(page, true);
  await waitAmbient(page, "hidden", HIDE_WAIT_MS);

  // The renderer reads the media query live per frame; the planner's motion
  // must reflect it (REDUCED with prefers-reduced-motion: reduce, else FULL).
  const dom = await probeDom(page);
  const wantMotion = reduced ? "reduced" : "full"; // shot-planner MOTION constants are lowercase
  if (dom.plannerMotion === null) {
    ctx.notes.push(`A8(${tag}): planner motion probe null at capture time (recorded, not failed)`);
  } else if (dom.plannerMotion !== wantMotion) {
    f.push(`A8(${tag}): planner motion ${dom.plannerMotion} (expected ${wantMotion} for reducedMotion=${reduced ? "reduce" : "no-preference"})`);
  }

  // Continuous HUD-free sequence: frames while the chrome stays hidden.
  for (let i = 1; i <= 3; i++) {
    await ctx.shot(page, `reduced-${tag}-frame${i}`);
    const amb = await probeAmbient(page);
    if (amb.state !== "hidden") f.push(`A8(${tag}): chrome not hidden during HUD-free sequence (state=${amb.state})`);
    await page.waitForTimeout(800);
  }

  await page.keyboard.press("Escape");
  await waitAmbient(page, "off");
  f.push(...checkRestoredDom(await probeDom(page), `A3(${tag})`, { selectedTab: "lab", dockCollapsed: false }));
  return { failures: f };
}

const CASES = [
  { name: "desktop-keyboard", context: { viewport: { width: 1280, height: 800 } }, run: caseDesktopKeyboard },
  { name: "desktop-swallow", context: { viewport: { width: 1280, height: 800 } }, run: caseDesktopSwallow },
  { name: "mobile-portrait", context: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, run: caseMobilePortrait },
  { name: "mobile-landscape", context: { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true }, run: caseMobileLandscape },
  { name: "mobile-background", context: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, run: caseBackground },
  { name: "ten-cycles", context: { viewport: { width: 1280, height: 800 } }, run: caseTenCycles, boot: { path: `/?ambientIdle=${IDLE_PARAM_MS}`, setIdle: false } },
  { name: "reduced-off", context: { viewport: { width: 1280, height: 800 }, reducedMotion: "no-preference" }, run: (p, c) => caseReduced(p, c, false) },
  { name: "reduced-on", context: { viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" }, run: (p, c) => caseReduced(p, c, true) },
];

// ---- Runner ---------------------------------------------------------------------
async function runCase(spec, browser, baseUrl, outDir) {
  const context = await browser.newContext(spec.context);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push({ kind: "pageerror", text: String((e && e.message) || e) }));
  page.on("console", (m) => { if (m.type() === "error") errors.push({ kind: "console", text: m.text() }); });
  // Same isolation as visual-smoke: abort the server-world bridge so cases
  // are a pure function of the pinned inputs (the abort is allowlisted).
  await context.route("**/api/world/**", (route) => route.abort());
  await page.addInitScript(makeInitScript());
  const ctx = {
    baseUrl,
    notes: [],
    shot: async (p, name) => {
      const file = join(outDir, `${spec.name}-${name}.png`);
      // Render settle: hiding the chrome resizes the canvas (existing
      // ResizeObserver → resizeCanvas path), which clears the backing store;
      // on software GL the first post-resize frame can lag the capture and a
      // too-early shot records a blank canvas. Every visible-state shot in
      // this suite sits in a stable state (off, or a 60 s idle), so the delay
      // cannot race an assertion.
      await p.waitForTimeout(900);
      await p.screenshot({ path: file });
      return file;
    },
  };
  let failures = [];
  let dom = null;
  try {
    await bootPage(page, baseUrl, spec.boot);
    dom = await probeDom(page);
    // The manifest pins seed 1337 — verify the page actually booted with it.
    if (dom.seed !== null && dom.seed !== String(WORLD_SEED)) {
      failures.push(`setup: world seed ${dom.seed} ≠ pinned ${WORLD_SEED}`);
    }
    const res = await spec.run(page, ctx);
    failures = res.failures || [];
  } catch (e) {
    failures.push(`harness error: ${e && e.message ? e.message : String(e)}`);
  }
  // A9: error contract (allowlisted environment noise excluded).
  for (const e of errors) {
    if (!CONSOLE_ALLOWLIST.some((re) => re.test(e.text))) {
      failures.push(`A9: ${e.kind}: ${e.text.slice(0, 240)}`);
    }
  }
  await context.close();
  return {
    name: spec.name,
    context: spec.context,
    seed: dom ? dom.seed : null,
    theme: dom ? dom.theme : null,
    weather: dom ? dom.weather : null,
    rendererMode: dom ? dom.rendererMode : null,
    sandboxBtn: dom ? dom.sandboxBtn : null,
    failures,
    notes: ctx.notes,
    allowlistedErrors: errors.filter((e) => CONSOLE_ALLOWLIST.some((re) => re.test(e.text))).length,
    rawErrorCount: errors.length,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19) + "Z";
  const outDir = resolve(opts.out || join(UI_DIR, "ambient-out", `run-${stamp}`));
  mkdirSync(outDir, { recursive: true });

  const browser = resolveBrowser();
  const pre = await preflight(opts.baseUrl);

  const selected = opts.only ? CASES.filter((c) => opts.only.includes(c.name)) : CASES;
  const missing = (opts.only || []).filter((n) => !CASES.some((c) => c.name === n));
  if (missing.length) throw new UsageError(`unknown case(s): ${missing.join(", ")}`);

  console.log(`ambient-hud e2e — ${selected.length} case(s), browser: ${browser.source}`);
  console.log(`base url: ${opts.baseUrl}  bundle sha256: ${pre.localSha256.slice(0, 16)}…  out: ${outDir}`);

  const chromiumBrowser = await chromium.launch({ executablePath: browser.path, args: BROWSER_ARGS });
  const results = [];
  try {
    for (const spec of selected) {
      const t0 = Date.now();
      const res = await runCase(spec, chromiumBrowser, opts.baseUrl, outDir);
      results.push(res);
      const status = res.failures.length ? `FAIL (${res.failures.length})` : "ok";
      console.log(`  [${status}] ${res.name} — ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      for (const fail of res.failures) console.log(`      ✗ ${fail}`);
      for (const note of res.notes) console.log(`      · ${note}`);
    }
  } finally {
    await chromiumBrowser.close();
  }

  const failed = results.reduce((n, r) => n + r.failures.length, 0);
  const manifest = {
    harness: "ambient-hud-e2e (worm#123)",
    generatedAt: new Date().toISOString(),
    gitCommit: gitCommit(),
    baseUrl: opts.baseUrl,
    browser,
    bundle: { localSha256: pre.localSha256, servedSha256: pre.servedSha256 },
    worldSeed: WORLD_SEED,
    harnessIdleMs: IDLE_SHORT_MS,
    contracts: ["A1 arm", "A2 idle-hide", "A3 restore", "A4 wake-tap", "A5 keyboard", "A6 background", "A7 cycles", "A8 reduced", "A9 errors"],
    results,
    summary: { cases: results.length, failedCases: results.filter((r) => r.failures.length).length, failures: failed },
  };
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(`\n${failed === 0 ? "ALL CONTRACTS HELD" : `${failed} FAILURE(S)`} — ${results.length} case(s), manifest: ${join(outDir, "manifest.json")}`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  if (e instanceof SetupError || e instanceof UsageError) {
    console.error(`SETUP: ${e.message}`);
    process.exit(2);
  }
  console.error(e);
  process.exit(2);
});