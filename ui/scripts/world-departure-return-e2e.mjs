#!/usr/bin/env node
// worm#180 — world departure / return / second-viewer evidence against a
// REAL Spin server (`/api/world/**` served, never aborted — the offline
// baselines worm#128/#129 isolate that lane and their passing results do
// not prove hydration).
//
// What this harness proves, in the real product (`/`, JS/Three.js):
//
//   PHASE A — DEPARTURE BEYOND THE CAP, RETURN ON THE SAME KEY:
//     A real early world state is captured for a fresh key (theme CYBER,
//     seed drawn from the clock), ALL viewers are closed for longer than
//     the server-reported catch-up cap (max_catchup_ticks × pace_ms_per_tick,
//     read from the response itself), and the world is reopened on the same
//     key. Asserted: identity preserved (site_id — no regenesis), no
//     backwards counters (revision/pieces), the return request's `advanced`
//     stayed clamped to the cap, persistence.kv stayed "ok", the world
//     actually evolved across the window (elapsed was charged somewhere),
//     and — when no piece completed inside the window — a single-charge
//     bound on stage work (a read- or viewer-multiplication bug would
//     roughly double it). The installed geometry is compared against the
//     live server block (pose + works-rig digest), and the works sequence
//     must NOT replay the one-shot hoist sweep on reopen (the snap-observe
//     contract: a late join shows the right result immediately).
//   PHASE B — SECOND VIEWER, READS VS ELAPSED, SEED SEPARATION:
//     Two rapid server reads ~150ms apart may only advance by the wall
//     elapsed between them (reads never multiply progress). A second browser
//     context opens the same key concurrently and converges on the same
//     world; cumulative landmark work may never exceed wall elapsed. A
//     different seed stays separate server-side (its own genesis, own
//     identity) and client-side (switching seeds clears the old pose — no
//     phantom carry-over).
//   PHASE C — SPIN RESTART AGAINST THE SAME STORE (managed mode only):
//     Spin is killed and relaunched against the same file-backed KV store
//     (.spin/sqlite_key_value.db). The reopened world must CONTINUE from
//     the stored state: tick continuity (tick_after − tick_before_restart ==
//     the response's own `advanced`), identity preserved, counters never
//     lost, recoveries incremented (the restart forces the cold KV-load +
//     recover path), clamp held, and the works sequence still not replaying.
//     Restart scope = single-node file-backed KV; cluster durability is NOT
//     claimed here.
//
//   ERROR CONTRACT: zero page errors and zero unwhitelisted console errors
//   across every session. Bundle parity: the served /dist/bundle.js must
//   hash-equal the built ui/dist/bundle.js before any browser evidence
//   (the wasm embeds the bundle at compile time — a stale wasm fails here).
//
// Modes (repo root):
//   Managed (full evidence incl. Phase C — the script owns the Spin
//   lifecycle; the KV store is the gitignored app-local .spin/ directory,
//   `rm -rf .spin` for a fully fresh store; never writes preview/prod):
//     npm --prefix ui ci
//     npm --prefix ui run build
//     cargo build --target wasm32-wasip2 --release   (touch src/lib.rs first
//       if only the bundle changed — cargo does not fingerprint include_str!)
//     npm --prefix ui run world:e2e
//   External loopback server (Phases A+B only; Phase C is honestly marked
//   skipped and the run is NOT full evidence):
//     spin up --listen 127.0.0.1:3012 &
//     npm --prefix ui run world:e2e -- --base-url http://127.0.0.1:3012
//
// Browser resolution mirrors director-front-persist-e2e.mjs:
// $WORM_UI_BROWSER → ms-playwright cache → system chromium. Output (PNGs +
// manifest + spin logs) lands in gitignored ui/visual-out/world-departure-return/.
// Exit: 0 all contracts held, 1 contract failure, 2 setup error.
//
// NOTE: the frame loop is NOT frozen here (unlike the art baselines) — the
// works rig consumes the confirmed pose per frame, and "ready 3D" evidence
// requires real frames. SwiftShader software rasterization is expected on
// headless hosts; that is recorded in the manifest and never cited as GPU
// performance.

import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));
const UI_DIR = resolve(SCRIPT_DIR, "..");
const REPO_DIR = resolve(UI_DIR, "..");

const VIEWPORT = { width: 1280, height: 800 };
const PAGE_TIMEOUT_MS = 60_000;
const BOOT_TIMEOUT_MS = 90_000;
const POSE_TIMEOUT_MS = 150_000;
const SYNC_POLL_MS = 2_500;      // forced-sync cadence while waiting for a pose
const DEPARTURE_MARGIN_MS = 6_000; // departure = cap + margin (server downtime > cap)
const READS_GAP_MS = 150;       // two-reads-apart window (reads vs elapsed)
const HEALTH_TIMEOUT_MS = 60_000;

const BROWSER_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
];

// Same environment-noise allowlist rationale as director-front-persist-e2e.mjs:
// Spin 404s /favicon.ico and CDN flaps are recovered by the product's fallback
// chain. NOTE: /api/world/** is deliberately NOT aborted anywhere — this is
// the harness that proves the live lane.
const CONSOLE_ALLOWLIST = [
  /net::ERR_FAILED/,
  /net::ERR_NETWORK_CHANGED/,
  /favicon\.ico/,
];

class SetupError extends Error {}

function parseArgs(argv) {
  const opts = { baseUrl: null, app: REPO_DIR, listen: null, seed: null, out: null, keepSpin: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base-url") opts.baseUrl = argv[++i];
    else if (a === "--app") opts.app = resolve(argv[++i]);
    else if (a === "--listen") opts.listen = argv[++i];
    else if (a === "--seed") opts.seed = Number(argv[++i]);
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--keep-spin") opts.keepSpin = true;
    else throw new SetupError(`unknown arg: ${a}`);
  }
  if (opts.baseUrl) {
    // Loopback-only guard: this harness proves a DISPOSABLE LOCAL store.
    let host;
    try { host = new URL(opts.baseUrl).hostname; } catch { throw new SetupError(`--base-url is not a URL: ${opts.baseUrl}`); }
    if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(host)) {
      throw new SetupError(`--base-url must be loopback (got ${host}) — this harness must never point at preview/prod`);
    }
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

function gitCommit() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: UI_DIR, encoding: "utf8" }).trim();
  } catch { return null; }
}

async function fetchWorld(baseUrl, seed) {
  const res = await fetch(`${baseUrl}/api/world/CYBER?seed=${seed}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new SetupError(`world fetch failed: HTTP ${res.status}`);
  return res.json();
}

/** Trimmed server evidence — the landmark lane + accounting fields only. */
function landmarkDigest(snap) {
  const lm = snap && snap.living ? snap.living.landmark : null;
  const d = snap && snap.living ? snap.living.director : null;
  return {
    theme: snap.theme, seed: snap.seed, tick: snap.tick, advanced: snap.advanced,
    paceMsPerTick: snap.pace_ms_per_tick, maxCatchupTicks: snap.max_catchup_ticks,
    persistenceKv: snap.persistence ? snap.persistence.kv : null,
    recoveries: snap.totals ? snap.totals.recoveries : null,
    director: d ? { clock: d.clock, count: d.count, skipped: d.skipped, nextAt: d.next_at, front: d.front ?? null } : null,
    landmark: lm ? {
      siteId: lm.site_id, revision: lm.revision, pieces: lm.pieces, phase: lm.phase, cycle: lm.cycle,
      stage: lm.stage, stageWork: lm.stage.work, repair: lm.repair ?? null, prep: lm.prep ?? null,
      hold: lm.hold ?? null, lastScar: lm.last_scar ?? null, outcomes: (lm.recent_outcomes || []).length,
      appliedFronts: lm.applied_fronts || [],
    } : null,
  };
}

/** Client-side digest: the landmark lane + works-rig probes (no rAF stub —
 *  real frames; the rig consumes the pose per frame). */
function clientDigest(page) {
  return page.evaluate(() => {
    const d = window.__voxelDebug ? window.__voxelDebug() : null;
    const lm = d && d.landmark;
    const w = d && d.works;
    return {
      landmark: lm ? {
        applied: lm.applied, rejected: lm.rejected, stale: lm.stale, staleDrops: lm.staleDrops,
        error: lm.error ?? null,
        meta: lm.meta ? {
          siteId: lm.meta.siteId, theme: lm.meta.theme, seed: lm.meta.seed,
          revision: lm.meta.revision, pieces: lm.meta.pieces, phase: lm.meta.phase,
          receivedAtMs: lm.meta.receivedAtMs,
        } : null,
        pose: lm.pose ? {
          siteId: lm.pose.site_id, revision: lm.pose.revision, pieces: lm.pose.pieces,
          phase: lm.pose.phase, cycle: lm.pose.cycle, stage: lm.pose.stage,
          stageWork: lm.pose.stage.work, repair: lm.pose.repair ?? null,
          prep: lm.pose.prep ?? null, hold: lm.pose.hold ?? null,
        } : null,
      } : null,
      works: w ? {
        active: w.active, groupVisible: w.groupVisible,
        seq: w.seq ? {
          active: w.seq.active, siteId: w.seq.siteId, cycle: w.seq.cycle, phase: w.seq.phase,
          stageIdx: w.seq.stageIdx, stageName: w.seq.stageName, stageFrac: w.seq.stageFrac,
          pieces: w.seq.pieces, liftF: w.seq.liftF, seatConfirmed: w.seq.seatConfirmed,
          sweepFired: w.seq.sweepFired, sweepMode: w.seq.sweepMode ?? null,
        } : null,
      } : null,
    };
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

async function boot(page, url) {
  await page.goto(url, { waitUntil: "load", timeout: PAGE_TIMEOUT_MS });
  await page.waitForFunction(() => typeof window.__serverWorld === "function", null, {
    polling: 250, timeout: BOOT_TIMEOUT_MS,
  });
  // The whole case is pinned to the ready 3D renderer: the CYBER worksite rig
  // (the installed-geometry evidence) is 3D-only, and rendererMode flips to
  // "3d" only once initVoxel3D() succeeds (three.js is fetched from a CDN at
  // runtime). Wait for it rather than assume it — a renderer that never came
  // up must fail loudly, not pass as a null rig.
  await page.waitForFunction(
    () => {
      const d = window.__voxelDebug && window.__voxelDebug();
      return !!d && d.mode === "3d" && d.ready === true;
    },
    null,
    { polling: 250, timeout: BOOT_TIMEOUT_MS },
  ).catch(() => {
    throw new SetupError(
      "3D renderer never became ready (mode/voxel3D.ready) within "
        + `${BOOT_TIMEOUT_MS}ms — three.js CDN unreachable or WebGL failed; `
        + "ready-3D evidence is impossible, refusing to pass on a null rig",
    );
  });
}

/**
 * Point a page at the living world (theme, seed) — in ARENA mode.
 *
 * The landmark lane and the animated works rig are ARENA features: the rig is
 * hard-gated `!game.sandbox` (rigs/cyber-works.js `update`), and the landmark
 * lane is documented as the Arena poll (main.js:32). Entering sandbox would
 * RETIRE the rig (group.visible=false) and let the case fake a "no live
 * project" pass, so we never toggle #btn-sandbox here. The fresh world key is
 * applied with the mode-preserving "Rebuild" control (#btn-sandbox-seed →
 * applySandbox(game.sandbox, seed)), which sets game.seed while arena stays
 * arena — the world key the server registry keys "{theme}/{seed}" on.
 */
async function enterWorld(page, seed, expectedTheme = "CYBER") {
  await page.fill("#sandbox-seed", String(seed));
  // "Rebuild" preserves the current mode: arena stays arena, game.seed becomes
  // the fresh key, and serverWorldSync.observeKey picks up the new world.
  await page.click("#btn-sandbox-seed");
  await settleUi(page);
  // A fresh context boots in arena; be explicit that we never leave sandbox on
  // (it retires the rig). Only flip it back off if a persisted state landed it
  // on — never turn it on.
  let cur = await page.evaluate(() => window.__sandboxState());
  if (cur.on) {
    await page.click("#btn-sandbox");
    await settleUi(page);
    cur = await page.evaluate(() => window.__sandboxState());
  }
  // The whole case is pinned to the CYBER landmark profile (the only activated
  // one); a wrong theme would genesis no landmark and must fail loudly, not
  // silently pass as "no live project". Correct it if a persisted override ever
  // lands off-default, then re-verify.
  if (cur.theme !== expectedTheme) {
    await page.click(`[data-attr="theme"] [data-val="${expectedTheme}"]`);
    await settleUi(page);
    cur = await page.evaluate(() => window.__sandboxState());
  }
  const after = cur;
  if (after.seed !== (seed | 0)) {
    throw new SetupError(`failed to apply world seed ${seed}: ${JSON.stringify(after)}`);
  }
  if (after.on) {
    throw new SetupError(`world stuck in sandbox mode — the works rig would be retired: ${JSON.stringify(after)}`);
  }
  if (after.theme !== expectedTheme) {
    throw new SetupError(`wrong world theme ${after.theme} (expected ${expectedTheme}) — a wrong world must not pass: ${JSON.stringify(after)}`);
  }
}

/**
 * Drive forced syncs until the landmark lane hydrates a pose. A fresh world
 * genesis-es its landmark on the first simulated tick, so the first sync may
 * legitimately answer "no live project yet" — keep polling (each poll also
 * charges the world's elapsed). Throws SetupError with a state dump: a
 * missing pose must never pass silently.
 */
async function waitForPose(page, tag) {
  const deadline = Date.now() + POSE_TIMEOUT_MS;
  let last = null;
  while (Date.now() < deadline) {
    last = await page.evaluate(() => window.__serverWorldSync());
    if (last && last.ok && last.landmarkMeta) return last;
    await sleep(SYNC_POLL_MS);
  }
  throw new SetupError(
    `${tag}: no landmark pose within ${POSE_TIMEOUT_MS}ms — a missing endpoint, ` +
    `unavailable store or frozen pose must not pass. Last state: ` +
    `${JSON.stringify(last && { ok: last.ok, error: last.error, theme: last.theme, seed: last.seed, applied: last.landmarkApplied, rejected: last.landmarkRejected })}`);
}

// ---- Spin lifecycle (managed mode) ----------------------------------------

function startSpin(appDir, listen, logPath, stateDir) {
  const fd = openSync(logPath, "a");
  const args = ["up", "--listen", listen];
  if (stateDir) args.push("--state-dir", stateDir);
  const child = spawn("spin", args, {
    cwd: appDir, stdio: ["ignore", fd, fd], detached: false,
  });
  child.on("error", (e) => { throw new SetupError(`spin spawn failed: ${e.message}`); });
  return child;
}

async function waitForHealth(baseUrl, timeoutMs = HEALTH_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = "no response";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(baseUrl + "/healthz", { signal: AbortSignal.timeout(5_000) });
      if (res.status === 200) return;
      lastErr = `HTTP ${res.status}`;
    } catch (e) { lastErr = e.message; }
    await sleep(500);
  }
  throw new SetupError(`Spin not healthy at ${baseUrl} (${lastErr}) — build first: ` +
    `npm --prefix ui run build && cargo build --target wasm32-wasip2 --release (touch src/lib.rs if only the bundle changed)`);
}

/** SIGTERM, wait for the port to actually release; escalate to SIGKILL. */
async function stopSpin(child, baseUrl) {
  try { child.kill("SIGTERM"); } catch { /* already gone */ }
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try { await fetch(baseUrl + "/healthz", { signal: AbortSignal.timeout(2_000) }); }
    catch { return true; } // connection refused ⇒ listener released
    await sleep(500);
  }
  try { child.kill("SIGKILL"); } catch { /* already gone */ }
  await sleep(2_000);
  try { await fetch(baseUrl + "/healthz", { signal: AbortSignal.timeout(2_000) }); return false; }
  catch { return true; }
}

async function bundleParity(baseUrl) {
  const localPath = join(UI_DIR, "dist", "bundle.js");
  if (!existsSync(localPath)) throw new SetupError("ui/dist/bundle.js missing — run: npm --prefix ui run build");
  const local = createHash("sha256").update(readFileSync(localPath)).digest("hex");
  const res = await fetch(baseUrl + "/dist/bundle.js", { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new SetupError(`served bundle fetch failed: HTTP ${res.status}`);
  const served = createHash("sha256").update(Buffer.from(await res.arrayBuffer())).digest("hex");
  if (served !== local) {
    throw new SetupError(
      `served bundle (${served.slice(0, 16)}…) ≠ built bundle (${local.slice(0, 16)}…) — ` +
      `the wasm embeds the bundle at compile time; touch src/lib.rs, rebuild and restart Spin.`);
  }
  return { localSha256: local, servedSha256: served };
}

function check(failures, cond, msg) {
  if (!cond) failures.push(msg);
  return !!cond;
}

// ---- Main ------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    throw new SetupError("playwright-core is not installed — run: npm --prefix ui ci");
  }
  const browserInfo = resolveBrowser();
  const managed = !opts.baseUrl;
  const outDir = resolve(process.cwd(), opts.out || join(UI_DIR, "visual-out", "world-departure-return"));
  mkdirSync(outDir, { recursive: true });

  // Fresh world key per run (i32-positive). --seed overrides for debugging.
  const SEED = Number.isFinite(opts.seed) ? (opts.seed | 0) : (Date.now() % 2_000_000_000) | 0;
  const OTHER = SEED === 2_000_000_000 - 1 ? SEED - 1 : SEED + 1;

  const failures = [];
  const evidence = {};
  const consoleContract = {};

  // ---- Spin lifecycle -----------------------------------------------------
  let spinChild = null;
  let baseUrl = opts.baseUrl;
  let spinVersion = null;
  let stateDir = null;
  let kvDbPath = null;
  let bundle = null;
  if (managed) {
    try {
      spinVersion = execFileSync("spin", ["--version"], { encoding: "utf8" }).trim().split("\n")[0];
    } catch {
      throw new SetupError("spin CLI not found — install Spin 4.x (see spin-wasm-local-verification)");
    }
    const wasmPath = join(opts.app, "target", "wasm32-wasip2", "release", "worm_lab_spin.wasm");
    if (!existsSync(wasmPath)) {
      throw new SetupError(`wasm component missing: ${wasmPath} — run: cargo build --target wasm32-wasip2 --release`);
    }
    // Disposable per-run Spin state directory (isolated from repo .spin/).
    stateDir = join(outDir, "spin-state");
    rmSync(stateDir, { recursive: true, force: true });
    mkdirSync(stateDir, { recursive: true });
    kvDbPath = join(stateDir, "sqlite_key_value.db");
    const listen = opts.listen || `127.0.0.1:${await freePort()}`;
    baseUrl = `http://${listen}`;
    console.log(`worm#180 world-departure-return e2e — managed Spin ${spinVersion} at ${baseUrl}`);
    spinChild = startSpin(opts.app, listen, join(outDir, "spin-1.log"), stateDir);
    await waitForHealth(baseUrl);
    bundle = await bundleParity(baseUrl);
  } else {
    bundle = await bundleParity(baseUrl);
    console.log(`worm#180 world-departure-return e2e — external loopback ${baseUrl} (Phases A+B only)`);
  }

  console.log(`browser: ${browserInfo.path} (${browserInfo.source})`);
  console.log(`bundle sha256: ${bundle.localSha256.slice(0, 16)}… (served == built)`);
  console.log(`world key: CYBER/${SEED} (fresh per run), separation probe: CYBER/${OTHER}`);

  const browser = await chromium.launch({ executablePath: browserInfo.path, args: BROWSER_ARGS, headless: true });
  const capMs = 59_904; // fallback; the authoritative cap is read from the server response on first capture

  try {
    // ===== PHASE A: departure beyond the cap, return on the same key =====
    const phaseA = { steps: [] };
    evidence.phaseA = phaseA;
    let serverA = null;
    try {
      const ctx1 = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const entry1 = { errors: [], consoleErrors: [] };
      const page1 = await ctx1.newPage();
      trackErrors(page1, entry1);
      await boot(page1, baseUrl + "/");
      await enterWorld(page1, SEED);
      await waitForPose(page1, "A: initial capture");
      serverA = await fetchWorld(baseUrl, SEED);
      const clientA = await clientDigest(page1);
      phaseA.steps.push({ at: "capture", wallMs: Date.now() });

      // Server-side early-state contract.
      check(failures, serverA.theme === "CYBER" && serverA.seed === SEED,
        `A: wrong world echoed: theme=${serverA.theme} seed=${serverA.seed} (expected CYBER/${SEED})`);
      check(failures, serverA.persistence && serverA.persistence.kv === "ok",
        `A: persistence not ok at capture: ${JSON.stringify(serverA.persistence)}`);
      const lmA = serverA.living && serverA.living.landmark;
      check(failures, !!lmA, "A: no landmark block at capture (fresh CYBER world must genesis one)");
      if (lmA) {
        check(failures, lmA.site_id === `cyber:${SEED}`,
          `A: capture site mismatch: ${lmA.site_id} (expected cyber:${SEED})`);
        check(failures, lmA.revision === 0 && lmA.pieces === 0,
          `A: capture is not an early state (revision=${lmA.revision} pieces=${lmA.pieces}) — stale/collided world key`);
        const capMsServer = serverA.max_catchup_ticks * serverA.pace_ms_per_tick;
        check(failures, serverA.tick <= serverA.max_catchup_ticks,
          `A: capture tick ${serverA.tick} exceeds one catch-up window — not an early state`);
        phaseA.capMs = capMsServer;
        phaseA.capUnits = Math.ceil(capMsServer / 250) + 1;
      }
      // Client-side install contract (initial hydration).
      const cA = clientA.landmark;
      check(failures, !!cA && !!cA.meta && !!cA.pose, "A: client landmark lane did not hydrate");
      if (cA && cA.meta && cA.pose) {
        check(failures, cA.meta.siteId === `cyber:${SEED}` && cA.meta.seed === SEED && cA.meta.theme === "CYBER",
          `A: client meta wrong world: ${JSON.stringify(cA.meta)}`);
        check(failures, cA.rejected === 0 && cA.stale === 0,
          `A: client lane rejected/stale poses: rejected=${cA.rejected} stale=${cA.stale}`);
        check(failures, cA.applied >= 1, `A: client applied no pose (applied=${cA.applied})`);
        check(failures, !!clientA.works && clientA.works.active && !!clientA.works.seq && clientA.works.seq.active,
          `A: works rig not active on first hydration: ${JSON.stringify(clientA.works && clientA.works.active)}`);
        if (clientA.works && clientA.works.seq) {
          check(failures, clientA.works.seq.siteId === `cyber:${SEED}`,
            `A: works rig site mismatch: ${clientA.works.seq.siteId}`);
          check(failures, clientA.works.seq.sweepFired === false,
            "A: one-shot hoist sweep fired on FIRST hydration (a late join must snap silently)");
        }
      }
      await settleUi(page1);
      await page1.screenshot({ path: join(outDir, "a1-before-departure.png"), timeout: PAGE_TIMEOUT_MS });
      consoleContract.phaseAViewer1 = { pageErrors: entry1.errors.length, consoleErrors: entry1.consoleErrors.length, unwhitelisted: badConsole(entry1) };
      if (entry1.errors.length || badConsole(entry1).length) {
        failures.push(`A: viewer1 ${entry1.errors.length} page error(s), ${badConsole(entry1).length} unwhitelisted console error(s)`);
      }

      // ---- Departure: close ALL viewers, outlast the cap. ----
      const tDepart = Date.now();
      await ctx1.close();
      const capMsUse = phaseA.capMs || capMs;
      const sleepMs = capMsUse + DEPARTURE_MARGIN_MS;
      console.log(`A: departing — all viewers closed for ${sleepMs}ms (cap ${capMsUse}ms + ${DEPARTURE_MARGIN_MS}ms margin)`);
      await sleep(sleepMs);
      const tReopen = Date.now();
      phaseA.steps.push({ at: "departed", wallMs: tDepart }, { at: "reopening", wallMs: tReopen });
      phaseA.departure = {
        sleepMs, capMs: capMsUse,
        measuredDowntimeMs: tReopen - tDepart,
        note: "server downtime = return-request wall − last checkpoint wall; the last checkpoint is ≤ tDepart, so server downtime ≥ measuredDowntime minus request latency — strictly beyond the cap by construction",
      };

      // ---- Return on the same key. ----
      const ctx2 = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const entry2 = { errors: [], consoleErrors: [] };
      const page2 = await ctx2.newPage();
      trackErrors(page2, entry2);
      // Observe (read-only) the FIRST live /api/world/CYBER?seed=<SEED> response
      // on return so we capture the actual beyond-cap catch-up `advanced` count
      // (a subsequent fetchWorld() after hydration sees advanced ≈ 0).
      let firstReturnResp = null;
      const onReturnResp = async (res) => {
        if (firstReturnResp) return;
        const u = res.url();
        if (res.status() === 200 && u.includes(`/api/world/CYBER`) && u.includes(`seed=${SEED}`)) {
          try {
            firstReturnResp = await res.json();
          } catch { /* ignore parse race */ }
        }
      };
      page2.on("response", onReturnResp);
      await boot(page2, baseUrl + "/");
      await enterWorld(page2, SEED);
      await waitForPose(page2, "A: return capture");
      page2.off("response", onReturnResp);
      const serverB = await fetchWorld(baseUrl, SEED);
      const clientB = await clientDigest(page2);
      const tReturned = Date.now();
      phaseA.steps.push({ at: "returned", wallMs: tReturned });
      phaseA.serverBefore = landmarkDigest(serverA);
      phaseA.serverFirstReturn = firstReturnResp ? landmarkDigest(firstReturnResp) : null;
      phaseA.serverAfter = landmarkDigest(serverB);
      phaseA.clientBefore = clientA;
      phaseA.clientAfter = clientB;

      check(failures, serverB.theme === "CYBER" && serverB.seed === SEED,
        `A: return echoed wrong world: ${serverB.theme}/${serverB.seed}`);
      check(failures, serverB.persistence && serverB.persistence.kv === "ok",
        `A: persistence not ok on return: ${JSON.stringify(serverB.persistence)}`);
      if (firstReturnResp) {
        check(failures, firstReturnResp.advanced === firstReturnResp.max_catchup_ticks,
          `A: first return response advanced ${firstReturnResp.advanced} ≠ cap ${firstReturnResp.max_catchup_ticks} (beyond-cap clamp did not engage as expected)`);
      } else {
        failures.push("A: did not observe the initial return /api/world/CYBER response on viewer2");
      }
      const lmR = firstReturnResp && firstReturnResp.living ? firstReturnResp.living.landmark : null;
      const lmB = serverB.living && serverB.living.landmark;
      check(failures, !!lmB, "A: no landmark block on return");
      if (lmA && lmB) {
        check(failures, lmB.site_id === lmA.site_id,
          `A: identity lost across departure: ${lmA.site_id} → ${lmB.site_id} (regenesis?)`);
        check(failures, lmB.revision >= lmA.revision && lmB.pieces >= lmA.pieces,
          `A: counters went backwards across departure: rev ${lmA.revision}→${lmB.revision} pieces ${lmA.pieces}→${lmB.pieces}`);
        check(failures, serverB.advanced <= serverB.max_catchup_ticks,
          `A: return request advanced ${serverB.advanced} > cap ${serverB.max_catchup_ticks} (clamp broken)`);
        // The world must have evolved across the window — elapsed was charged
        // somewhere (stage work, a completed piece, or an opened repair/prep).
        const aSig = JSON.stringify([lmA.stage.work, lmA.pieces, lmA.phase, lmA.repair, lmA.prep, lmA.hold]);
        const bSig = JSON.stringify([lmB.stage.work, lmB.pieces, lmB.phase, lmB.repair, lmB.prep, lmB.hold]);
        check(failures, aSig !== bSig,
          "A: world did not evolve across a beyond-cap departure (frozen world — elapsed was not charged)");
        // Single-charge bound on the FIRST return response: with no piece/phase
        // transition or front strip inside the departure window, the first return
        // charges at most one clamped window's worth of stage work (+ slack).
        // Checking `firstReturnResp` avoids false failures from the live wall
        // seconds spent booting/hydrating viewer2 before `serverB` is fetched.
        if (lmR) {
          const frontAppliedR = (lmR.applied_fronts || []).length > (lmA.applied_fronts || []).length;
          if (lmR.pieces === lmA.pieces && lmR.phase === lmA.phase && !frontAppliedR) {
            const delta = lmR.stage.work - lmA.stage.work;
            check(failures, delta >= 0 && delta <= phaseA.capUnits,
              `A: first-return stage work delta ${delta} outside single-charge bound [0, ${phaseA.capUnits}] (double charge?)`);
            phaseA.stageWorkDelta = delta;
          } else {
            phaseA.stageWorkDelta = null;
            phaseA.note = "a piece/phase/front transition landed inside the departure window — accounting compared descriptively";
          }
          // Subsequent live elapsed while viewer2 hydrated stays bounded by wall time.
          const frontAppliedAfter = (lmB.applied_fronts || []).length > (lmR.applied_fronts || []).length;
          if (lmB.pieces === lmR.pieces && lmB.phase === lmR.phase && !frontAppliedAfter) {
            const postReturnDelta = lmB.stage.work - lmR.stage.work;
            const postReturnBound = Math.ceil(Math.max(0, tReturned - tReopen) / 250) + 2;
            check(failures, postReturnDelta >= 0 && postReturnDelta <= postReturnBound,
              `A: post-return hydration stage work delta ${postReturnDelta} outside wall bound [0, ${postReturnBound}]`);
            phaseA.postReturnWorkDelta = postReturnDelta;
          }
        }
        phaseA.pathSignal = {
          recoveriesBefore: serverA.totals.recoveries, recoveriesAfter: serverB.totals.recoveries,
          note: "a recoveries delta means the return took the cold KV-load + recover path; no delta means the warm in-memory registry served it — both charge identically (native tests)",
        };
      }
      // Installed geometry vs the live server block (slippage = the fetch that
      // happened after the client's last sync — bounded, never ahead).
      if (cB_ok(clientB) && lmB) {
        const cB = clientB.landmark;
        check(failures, cB.meta.siteId === lmB.site_id,
          `A-return: client meta site ${cB.meta.siteId} ≠ server ${lmB.site_id}`);
        check(failures, cB.meta.revision >= lmB.revision - 1 && cB.meta.revision <= lmB.revision,
          `A-return: client revision ${cB.meta.revision} drifted from server ${lmB.revision}`);
        if (cB.pose.pieces === lmB.pieces && cB.pose.phase === lmB.phase && cB.pose.revision === lmB.revision) {
          check(failures, cB.pose.stageWork <= lmB.stage.work && lmB.stage.work - cB.pose.stageWork <= 8,
            `A-return: installed geometry not the live server state: pose work ${cB.pose.stageWork} vs server ${lmB.stage.work} (frozen pose must not pass)`);
        }
        check(failures, cB.rejected === 0 && cB.stale === 0,
          `A-return: client lane rejected/stale: rejected=${cB.rejected} stale=${cB.stale}`);
        if (clientB.works && clientB.works.seq && lmB.stage) {
          check(failures, clientB.works.seq.siteId === lmB.site_id,
            `A-return: works rig site ${clientB.works.seq.siteId} ≠ ${lmB.site_id}`);
          check(failures, clientB.works.seq.stageIdx === lmB.stage.index,
            `A-return: works rig stageIdx ${clientB.works.seq.stageIdx} ≠ server stage ${lmB.stage.index}`);
          check(failures, clientB.works.seq.pieces === lmB.pieces,
            `A-return: works rig pieces ${clientB.works.seq.pieces} ≠ server ${lmB.pieces}`);
          // Snap-to-current-state: the rig's in-stage fraction equals the
          // server's live work fraction (within fetch slippage). A default /
          // stale / replayed install would sit far from this. (The full
          // one-shot no-replay contract at the lift/seating stages is proven
          // deterministically by ui/test/works-sequence.test.mjs — "late join
          // ... never replays the missed sweep moment", "skipped stage" — which
          // run in `npm run check`; this live path stays in FOUNDATION because
          // a cap-bounded departure can only charge ~239 of the 1440-unit
          // stage target without forbidden interval changes.)
          if (lmB.stage.target > 0) {
            const serverFrac = lmB.stage.work / lmB.stage.target;
            check(failures, Math.abs(clientB.works.seq.stageFrac - serverFrac) <= 0.05,
              `A-return: rig stageFrac ${clientB.works.seq.stageFrac.toFixed(3)} ≠ server ${serverFrac.toFixed(3)} (installed geometry is not the live server state)`);
          }
          check(failures, clientB.works.seq.sweepFired === false,
            "A-return: REOPEN REPLAYED THE OLD LIFT SWEEP (one-shot sweep must never fire on a snap observe)");
        }
      }
      await settleUi(page2);
      await page2.screenshot({ path: join(outDir, "a2-after-return.png"), timeout: PAGE_TIMEOUT_MS });
      consoleContract.phaseAViewer2 = { pageErrors: entry2.errors.length, consoleErrors: entry2.consoleErrors.length, unwhitelisted: badConsole(entry2) };
      if (entry2.errors.length || badConsole(entry2).length) {
        failures.push(`A: viewer2 ${entry2.errors.length} page error(s), ${badConsole(entry2).length} unwhitelisted console error(s)`);
      }

      // ===== PHASE B: second viewer, reads vs elapsed, seed separation =====
      const phaseB = {};
      evidence.phaseB = phaseB;

      // B1 — reads never multiply progress: two rapid server reads.
      const r1 = await fetchWorld(baseUrl, SEED);
      const tR1 = Date.now();
      await sleep(READS_GAP_MS);
      const r2 = await fetchWorld(baseUrl, SEED);
      const tR2 = Date.now();
      const readGapMs = tR2 - tR1;
      const readTickDelta = r2.tick - r1.tick;
      const readWorkDelta = (r2.living?.landmark?.stage.work ?? 0) - (r1.living?.landmark?.stage.work ?? 0);
      phaseB.reads = { gapMs: readGapMs, tickDelta: readTickDelta, stageWorkDelta: readWorkDelta, before: landmarkDigest(r1), after: landmarkDigest(r2) };
      check(failures, readTickDelta >= 0 && readTickDelta <= Math.ceil(readGapMs / serverA.pace_ms_per_tick) + 2,
        `B: reads multiplied progress: tick delta ${readTickDelta} over ${readGapMs}ms (expected ≤ elapsed)`);
      const sameStageB1 = r1.living?.landmark && r2.living?.landmark
        && r2.living.landmark.pieces === r1.living.landmark.pieces
        && r2.living.landmark.phase === r1.living.landmark.phase
        && r2.living.landmark.revision === r1.living.landmark.revision;
      if (sameStageB1) {
        check(failures, readWorkDelta >= 0 && readWorkDelta <= Math.ceil(readGapMs / 250) + 1,
          `B: reads multiplied landmark work: stage delta ${readWorkDelta} over ${readGapMs}ms`);
      }

      // B2 — a second browser context on the same key converges on the same
      // world; cumulative work may never exceed wall elapsed.
      const serverB2 = await fetchWorld(baseUrl, SEED);
      const tB2 = Date.now();
      const ctx3 = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const entry3 = { errors: [], consoleErrors: [] };
      const page3 = await ctx3.newPage();
      trackErrors(page3, entry3);
      await boot(page3, baseUrl + "/");
      await enterWorld(page3, SEED);
      await waitForPose(page3, "B: second viewer");
      const serverB3 = await fetchWorld(baseUrl, SEED);
      const clientC = await clientDigest(page3);
      const dtB = Date.now() - tB2;
      phaseB.secondViewer = {
        dtMs: dtB, serverBefore: landmarkDigest(serverB2), serverAfter: landmarkDigest(serverB3), client: clientC,
      };
      const lmB2 = serverB2.living && serverB2.living.landmark;
      const lmB3 = serverB3.living && serverB3.living.landmark;
      check(failures, !!lmB2 && !!lmB3 && lmB3.site_id === lmB2.site_id,
        `B: second viewer sees a different world: ${lmB2 && lmB2.site_id} → ${lmB3 && lmB3.site_id}`);
      check(failures, lmB2 && lmB3 && lmB3.revision >= lmB2.revision && lmB3.pieces >= lmB2.pieces,
        `B: second viewer reset/rolled back progress`);
      const tickDeltaB = serverB3.tick - serverB2.tick;
      const elapsedTicksB = Math.ceil(dtB / serverA.pace_ms_per_tick) + 4;
      check(failures, tickDeltaB >= 0 && tickDeltaB <= elapsedTicksB,
        `B: opening a second viewer multiplied ticks: tick delta ${tickDeltaB} over ${dtB}ms (bound ${elapsedTicksB})`);
      const frontAppliedB = ((lmB3 && lmB3.applied_fronts) || []).length > ((lmB2 && lmB2.applied_fronts) || []).length;
      if (lmB2 && lmB3 && lmB3.pieces === lmB2.pieces && lmB3.phase === lmB2.phase && !frontAppliedB) {
        const workDeltaB = lmB3.stage.work - lmB2.stage.work;
        const elapsedUnitsB = Math.ceil(dtB / 250) + 2;
        check(failures, workDeltaB >= 0 && workDeltaB <= elapsedUnitsB,
          `B: opening a second viewer multiplied progress: stage delta ${workDeltaB} over ${dtB}ms (bound ${elapsedUnitsB})`);
      }
      if (clientC.landmark && clientC.landmark.meta && lmB3) {
        check(failures, clientC.landmark.meta.siteId === lmB3.site_id,
          `B: second viewer meta site ${clientC.landmark.meta.siteId} ≠ ${lmB3.site_id}`);
      }
      await settleUi(page3);
      await page3.screenshot({ path: join(outDir, "b1-second-viewer.png"), timeout: PAGE_TIMEOUT_MS });

      // B3 — a different seed stays separate server-side (own genesis).
      let otherSnap = null;
      for (let i = 0; i < 4; i++) {
        otherSnap = await fetchWorld(baseUrl, OTHER);
        if (otherSnap.living && otherSnap.living.landmark) break;
        await sleep(3_000);
      }
      const lmO = otherSnap.living && otherSnap.living.landmark;
      phaseB.otherSeedServer = landmarkDigest(otherSnap);
      check(failures, !!lmO, `B: other seed ${OTHER} never genesis-ed a landmark`);
      if (lmO && lmB3) {
        check(failures, lmO.site_id === `cyber:${OTHER}` && lmO.site_id !== lmB3.site_id,
          `B: other seed not separate: ${lmO.site_id}`);
        check(failures, lmO.revision === 0 && lmO.pieces === 0,
          `B: other seed is not its own fresh genesis (rev=${lmO.revision} pieces=${lmO.pieces})`);
        // Compare elapsed (director tick), NOT stage work: a natural peak front
        // can legitimately reset the main world's stage work mid-window (a
        // HURRICANE strips an unfinished panel back to zero), so a stage-work
        // comparison is phase-fragile and false-fails on a real front. Elapsed
        // never resets, and the other seed is a younger genesis — its tick must
        // stay strictly below the main world's. A shared-key collision (the
        // other seed resolving to the main world's checkpoint) would carry the
        // main world's tick and fail this, so it remains a strict separation
        // proof that is robust to whatever phase the main world is in.
        check(failures, otherSnap.tick < serverB3.tick,
          `B: other seed elapsed inflated by the main world: tick ${otherSnap.tick} ≥ ${serverB3.tick}`);
      }

      // B4 — client-side separation: switch the second viewer to the other
      // seed; the old pose must clear (no phantom carry-over).
      await page3.fill("#sandbox-seed", String(OTHER));
      await page3.click("#btn-sandbox-seed");
      await waitForPose(page3, "B: other-seed viewer");
      const clientO = await clientDigest(page3);
      phaseB.otherSeedClient = clientO;
      if (clientO.landmark && clientO.landmark.meta) {
        check(failures, clientO.landmark.meta.siteId === `cyber:${OTHER}`,
          `B: stale pose carried over after seed switch: ${clientO.landmark.meta.siteId}`);
        check(failures, clientO.landmark.pose && clientO.landmark.pose.siteId === `cyber:${OTHER}`,
          `B: pose not switched to the other seed`);
        if (clientO.works && clientO.works.seq) {
          check(failures, clientO.works.seq.siteId === `cyber:${OTHER}`,
            `B: works rig kept the old site after switch: ${clientO.works.seq.siteId}`);
          check(failures, clientO.works.seq.sweepFired === false,
            "B: works rig replayed the sweep on a site switch (snap-observe contract)");
        }
      } else {
        failures.push("B: other-seed viewer did not hydrate a pose");
      }
      await settleUi(page3);
      await page3.screenshot({ path: join(outDir, "b2-other-seed.png"), timeout: PAGE_TIMEOUT_MS });
      consoleContract.phaseBViewer = { pageErrors: entry3.errors.length, consoleErrors: entry3.consoleErrors.length, unwhitelisted: badConsole(entry3) };
      if (entry3.errors.length || badConsole(entry3).length) {
        failures.push(`B: viewer ${entry3.errors.length} page error(s), ${badConsole(entry3).length} unwhitelisted console error(s)`);
      }
      await ctx2.close();
      await ctx3.close();
    } catch (e) {
      if (e instanceof SetupError) throw e;
      failures.push(`A/B: ${e && e.message || e}`);
      evidence.phaseABError = String((e && e.stack) || e);
    }

    // ===== PHASE C: restart Spin against the same store =====
    const phaseC = { ran: false };
    evidence.phaseC = phaseC;
    if (!managed) {
      phaseC.status = "skipped-external-server";
      phaseC.note = "Phase C requires the managed Spin lifecycle (the script must own kill+relaunch). Run `npm --prefix ui run world:e2e` (managed mode) for full evidence; this run is NOT full evidence.";
    } else {
      try {
        const serverPre = await fetchWorld(baseUrl, SEED);
        const tPre = Date.now();
        const kvBefore = existsSync(kvDbPath) ? statSync(kvDbPath).size : null;
        phaseC.serverBeforeRestart = landmarkDigest(serverPre);
        phaseC.kvDb = { path: kvDbPath, sizeBytesBefore: kvBefore };
        check(failures, kvBefore !== null && kvBefore > 0,
          `C: KV store missing/empty at ${kvDbPath} — the world was never persisted (persistence is the contract)`);

        console.log("C: stopping Spin against the same store…");
        const released = await stopSpin(spinChild, baseUrl);
        check(failures, released, "C: Spin did not release the port after SIGTERM/SIGKILL");
        if (!released) throw new SetupError("C: port still held — cannot restart cleanly");

        spinChild = startSpin(opts.app, opts.listen || baseUrl.slice("http://".length), join(outDir, "spin-2.log"), stateDir);
        await waitForHealth(baseUrl);
        bundle = await bundleParity(baseUrl); // same wasm, same store — re-prove freshness
        const tPost = Date.now();
        phaseC.restartGapMs = tPost - tPre;
        // FIRST world request after relaunch: the cold KV-load + recover charges
        // exactly the restart downtime (clamped), so this response is the
        // tick-continuity anchor (tick == pre + its own advanced). serverC below
        // is only fetched after the client's hydration polls, which advance the
        // world too — its `advanced` is already 0 by then.
        const serverC0 = await fetchWorld(baseUrl, SEED);
        phaseC.serverFirstAfterRestart = {
          tick: serverC0.tick, advanced: serverC0.advanced,
          recoveries: serverC0.totals ? serverC0.totals.recoveries : null,
          persistenceKv: serverC0.persistence ? serverC0.persistence.kv : null,
        };

        const ctx4 = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
        const entry4 = { errors: [], consoleErrors: [] };
        const page4 = await ctx4.newPage();
        trackErrors(page4, entry4);
        await boot(page4, baseUrl + "/");
        await enterWorld(page4, SEED);
        await waitForPose(page4, "C: post-restart viewer");
        const serverC = await fetchWorld(baseUrl, SEED);
        const clientE = await clientDigest(page4);
        phaseC.ran = true;
        phaseC.status = "run";
        phaseC.serverAfterRestart = landmarkDigest(serverC);
        phaseC.clientAfterRestart = clientE;
        phaseC.steps = [{ at: "pre-restart", wallMs: tPre }, { at: "post-restart", wallMs: tPost }];

        const lmPre = serverPre.living.landmark;
        const lmC = serverC.living.landmark;
        check(failures, serverC.persistence && serverC.persistence.kv === "ok",
          `C: persistence not ok after restart: ${JSON.stringify(serverC.persistence)}`);
        check(failures, !!lmC && !!lmPre && lmC.site_id === lmPre.site_id,
          `C: world identity lost across restart: ${lmPre && lmPre.site_id} → ${lmC && lmC.site_id} (KV read failed → regenesis?)`);
        check(failures, serverC0.tick >= serverPre.tick + serverC0.advanced - 1 && serverC0.tick <= serverPre.tick + serverC0.advanced + 1,
          `C: tick continuity broken: pre=${serverPre.tick} + advanced=${serverC0.advanced} ≠ post=${serverC0.tick} (world did not continue from the stored state)`);
        check(failures, serverC0.advanced <= serverC0.max_catchup_ticks,
          `C: post-restart advanced ${serverC0.advanced} > cap ${serverC0.max_catchup_ticks}`);
        check(failures, serverC.totals.recoveries > serverPre.totals.recoveries,
          `C: recoveries did not increment (${serverPre.totals.recoveries} → ${serverC.totals.recoveries}) — the restart did not force the cold KV-load path`);
        if (lmC && lmPre) {
          check(failures, lmC.revision >= lmPre.revision && lmC.pieces >= lmPre.pieces,
            `C: counters lost across restart: rev ${lmPre.revision}→${lmC.revision} pieces ${lmPre.pieces}→${lmC.pieces}`);
        }
        if (clientE.landmark && clientE.landmark.meta && lmC) {
          check(failures, clientE.landmark.meta.siteId === lmC.site_id,
            `C: client meta site ${clientE.landmark.meta.siteId} ≠ server ${lmC.site_id}`);
          if (clientE.landmark.pose && clientE.landmark.pose.pieces === lmC.pieces
            && clientE.landmark.pose.phase === lmC.phase && clientE.landmark.pose.revision === lmC.revision) {
            check(failures, clientE.landmark.pose.stageWork <= lmC.stage.work
              && lmC.stage.work - clientE.landmark.pose.stageWork <= 8,
              "C: installed geometry not the post-restart server state");
          }
          if (clientE.works && clientE.works.seq && lmC.stage) {
            check(failures, clientE.works.seq.siteId === lmC.site_id,
              `C: works rig site ${clientE.works.seq.siteId} ≠ ${lmC.site_id}`);
            check(failures, clientE.works.seq.sweepFired === false,
              "C: RESTART REOPEN REPLAYED THE OLD LIFT SWEEP");
          }
        } else {
          failures.push("C: post-restart client lane did not hydrate");
        }
        await settleUi(page4);
        await page4.screenshot({ path: join(outDir, "c1-after-restart.png"), timeout: PAGE_TIMEOUT_MS });
        consoleContract.phaseCViewer = { pageErrors: entry4.errors.length, consoleErrors: entry4.consoleErrors.length, unwhitelisted: badConsole(entry4) };
        if (entry4.errors.length || badConsole(entry4).length) {
          failures.push(`C: viewer ${entry4.errors.length} page error(s), ${badConsole(entry4).length} unwhitelisted console error(s)`);
        }
        await ctx4.close();
        phaseC.kvDbSizeAfter = existsSync(kvDbPath) ? statSync(kvDbPath).size : null;
      } catch (e) {
        // A setup failure in Phase C (e.g. Spin won't come back healthy) is a
        // real contract result for this phase — record it and still write the
        // manifest so the Phases A/B evidence survives, rather than losing it
        // to an exit(2) before the manifest is emitted.
        failures.push(`C: ${e && e.message || e}`);
        evidence.phaseCError = String((e && e.stack) || e);
        phaseC.status = phaseC.ran ? "run" : "failed";
      }
    }
  } finally {
    await browser.close();
    if (managed && spinChild && !opts.keepSpin) {
      await stopSpin(spinChild, baseUrl);
      console.log("C: managed Spin stopped.");
    } else if (managed && opts.keepSpin) {
      console.log(`--keep-spin: Spin left running at ${baseUrl} (kill it manually).`);
    }
  }

  const fullEvidence = managed && evidence.phaseC && evidence.phaseC.ran === true;
  const manifest = {
    harness: "worm#180 world-departure-return e2e",
    gitSha: gitCommit(),
    bundleSha256: bundle.localSha256,
    baseUrl,
    managed,
    spinVersion,
    appDir: managed ? opts.app : null,
    kvDb: evidence.phaseC ? evidence.phaseC.kvDb : null,
    seed: SEED,
    otherSeed: OTHER,
    viewport: VIEWPORT,
    renderer: "3D (JS/Three.js) via SwiftShader software rasterization — never cite as GPU performance; frame loop NOT frozen (the works rig consumes poses per frame)",
    catchUpCap: { note: "cap read from the server response (max_catchup_ticks × pace_ms_per_tick)", phaseA: evidence.phaseA ? { capMs: evidence.phaseA.capMs, sleepMs: evidence.phaseA.departure ? evidence.phaseA.departure.sleepMs : null } : null },
    evidence,
    consoleContract,
    restartScope: "single-node file-backed KV under a disposable per-run --state-dir (gitignored, isolated from repo .spin/); cluster/pod durability is NOT claimed by this harness",
    fullEvidence,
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
  console.log(fullEvidence
    ? "PASS — departure beyond the cap charged elapsed once and kept identity; return + second viewer converged on the same world without multiplying progress or replaying lifts; Spin restart continued from the stored state; error contract clean."
    : "PASS (Phases A+B only — Phase C skipped: external server. Not full evidence; run managed mode for the restart proof.)");
}

/** Client landmark digest sanity (pose+meta present). */
function cB_ok(clientDigestObj) {
  return !!(clientDigestObj && clientDigestObj.landmark && clientDigestObj.landmark.meta && clientDigestObj.landmark.pose);
}

main().catch((e) => {
  if (e instanceof SetupError) {
    console.error(`SETUP ERROR: ${e.message}`);
    process.exit(2);
  }
  console.error(`UNEXPECTED: ${(e && e.stack) || e}`);
  process.exit(2);
});
