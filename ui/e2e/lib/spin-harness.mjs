// Shared E2E harness primitives: browser discovery, Spin loopback lifecycle,
// bundle SHA-256 parity preflight, console/page error gating, and page boot.

import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LIB_DIR = fileURLToPath(new URL(".", import.meta.url));
export const UI_DIR = resolve(LIB_DIR, "..", "..");
export const REPO_DIR = resolve(UI_DIR, "..");

export const DEFAULT_VIEWPORT = { width: 1280, height: 800 };
export const PAGE_TIMEOUT_MS = 60_000;
export const BOOT_TIMEOUT_MS = 90_000;
export const HEALTH_TIMEOUT_MS = 60_000;

export const BROWSER_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--enable-unsafe-swiftshader",
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--hide-scrollbars",
  "--force-color-profile=srgb",
  "--mute-audio",
];

// Test-only environment noise allowlist; every other console/page error fails.
export const CONSOLE_ALLOWLIST = [
  /net::ERR_FAILED/,
  /net::ERR_NETWORK_CHANGED/,
  /favicon\.ico/,
];

export class SetupError extends Error {
  constructor(message) {
    super(message);
    this.name = "SetupError";
  }
}

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function normalizeBaseUrl(url, { loopback = false } = {}) {
  if (typeof url !== "string" || !URL.canParse(url)) throw new SetupError("invalid baseUrl");
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new SetupError("expected an HTTP(S) base URL without credentials, query or fragment");
  }
  if (loopback && !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) {
    throw new SetupError("world E2E requires a loopback Spin instance");
  }
  return parsed.href.replace(/\/+$/, "");
}

export function isAllowlistedConsoleError(text, allowlist = CONSOLE_ALLOWLIST) {
  const str = String(text ?? "");
  return allowlist.some((re) => re.test(str));
}

function readdirSafe(p) {
  try { return readdirSync(p); } catch { return []; }
}

export function resolveBrowser(opts = {}) {
  const fromEnv = opts.envBrowser !== undefined ? opts.envBrowser : process.env.WORM_UI_BROWSER;
  if (fromEnv) {
    if (!existsSync(fromEnv)) {
      throw new SetupError(`WORM_UI_BROWSER points at a missing file: ${fromEnv}`);
    }
    return { path: fromEnv, source: "WORM_UI_BROWSER" };
  }
  const cache = opts.cacheDir !== undefined ? opts.cacheDir : join(homedir(), ".cache", "ms-playwright");
  const installHint = "install one with: npx playwright-core install chromium-headless-shell (or `chromium`)";
  if (cache && existsSync(cache)) {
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
  const systemPaths = opts.systemPaths !== undefined
    ? opts.systemPaths
    : ["/usr/bin/chromium-browser", "/usr/bin/chromium", "/snap/bin/chromium"];
  for (const sys of systemPaths) {
    if (existsSync(sys)) return { path: sys, source: "system chromium" };
  }
  throw new SetupError(`no Chromium found. ${installHint}`);
}

export function tryResolveBrowser(opts = {}) {
  try { return resolveBrowser(opts); } catch { return null; }
}

export function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
  });
}

export function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export function gitCommit(cwd = UI_DIR) {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

export async function preflightSpin(baseUrl, opts = {}) {
  const cleanUrl = normalizeBaseUrl(baseUrl);
  const localPath = opts.localBundlePath || join(UI_DIR, "dist", "bundle.js");
  let health;
  try {
    const res = await fetch(`${cleanUrl}/healthz`, { signal: AbortSignal.timeout(opts.healthTimeoutMs || 10_000) });
    health = { status: res.status, body: await res.text() };
  } catch (e) {
    throw new SetupError(
      `Spin not reachable at ${cleanUrl} (${e.message}). Build + serve first:\n` +
      `  npm --prefix ui run build && cargo build --target wasm32-wasip2 --release && spin up --listen 127.0.0.1:3000 &`,
    );
  }
  if (health.status !== 200) {
    throw new SetupError(`Spin /healthz returned ${health.status}: ${health.body.slice(0, 200)}`);
  }
  if (!existsSync(localPath)) {
    throw new SetupError(`ui/dist/bundle.js missing (${localPath}) — run: npm --prefix ui run build`);
  }
  const localSha256 = sha256File(localPath);
  let servedSha256;
  try {
    const res = await fetch(`${cleanUrl}/dist/bundle.js`, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    servedSha256 = createHash("sha256").update(Buffer.from(await res.arrayBuffer())).digest("hex");
  } catch (e) {
    throw new SetupError(`could not fetch served /dist/bundle.js from ${cleanUrl}: ${e.message}`);
  }
  if (servedSha256 !== localSha256) {
    throw new SetupError(
      `served bundle (${servedSha256.slice(0, 16)}…) ≠ built bundle (${localSha256.slice(0, 16)}…) — ` +
      `the wasm embeds the bundle at compile time; touch src/lib.rs, rebuild and restart Spin.`,
    );
  }
  return { localSha256, servedSha256, health };
}

export function startSpin({
  appDir = REPO_DIR,
  spinBin = process.env.WORM_SPIN_BIN || "spin",
  listen,
  logPath,
  stateDir,
} = {}) {
  const args = ["up", "--listen", listen];
  if (stateDir) args.push("--state-dir", stateDir);
  const fd = logPath ? openSync(logPath, "a") : null;
  let child;
  try {
    child = spawn(spinBin, args, { cwd: appDir, stdio: fd === null ? "ignore" : ["ignore", fd, fd] });
  } finally {
    if (fd !== null) closeSync(fd);
  }
  child.on("error", (e) => {
    child._spawnError = e;
  });
  return child;
}

export async function waitForHealth(baseUrl, child = null, timeoutMs = HEALTH_TIMEOUT_MS) {
  const cleanUrl = normalizeBaseUrl(baseUrl);
  const deadline = Date.now() + timeoutMs;
  let lastErr = "no response";
  while (Date.now() < deadline) {
    if (child && child._spawnError) {
      throw new SetupError(`spin spawn failed: ${child._spawnError.message}`);
    }
    if (child && child.exitCode !== null) {
      throw new SetupError(`spin exited early with code ${child.exitCode}`);
    }
    try {
      const res = await fetch(`${cleanUrl}/healthz`, { signal: AbortSignal.timeout(5_000) });
      if (res.status === 200) return;
      lastErr = `HTTP ${res.status}`;
    } catch (e) {
      lastErr = e.message;
    }
    await sleep(250);
  }
  throw new SetupError(`Spin not healthy at ${cleanUrl} within ${timeoutMs}ms (${lastErr})`);
}

export async function stopSpin(child, baseUrl = null) {
  if (!child) return true;
  for (const [signal, timeout] of [["SIGTERM", 8_000], ["SIGKILL", 2_000]]) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) break;
    await new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        child.off("exit", done);
        resolve();
      };
      const timer = setTimeout(done, timeout);
      child.once("exit", done);
      child.kill(signal);
    });
  }
  if (child.pid && child.exitCode === null && child.signalCode === null) return false;
  if (baseUrl) {
    const cleanUrl = normalizeBaseUrl(baseUrl);
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      try { await fetch(`${cleanUrl}/healthz`, { signal: AbortSignal.timeout(1_000) }); }
      catch { return true; }
      await sleep(200);
    }
    return false;
  }
  return true;
}

export async function launchManagedSpin({
  appDir = REPO_DIR,
  spinBin = process.env.WORM_SPIN_BIN || "spin",
  listen = null,
  stateDir = null,
  logDir = null,
  verifyBundle = true,
  localBundlePath = join(appDir, "ui", "dist", "bundle.js"),
} = {}) {
  if (listen && !/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(listen)) {
    throw new SetupError("--listen requires a loopback host:port");
  }
  let spinVersion = null;
  try {
    spinVersion = execFileSync(spinBin, ["--version"], { encoding: "utf8" }).trim().split("\n")[0];
  } catch {
    throw new SetupError(`spin CLI not found (${spinBin}) — install Spin 4.x or pass WORM_E2E_BASE_URL`);
  }
  const wasmPath = join(appDir, "target", "wasm32-wasip2", "release", "worm_lab_spin.wasm");
  if (!existsSync(wasmPath)) {
    throw new SetupError(`wasm component missing: ${wasmPath} — run: cargo build --target wasm32-wasip2 --release`);
  }
  const tempRoot = stateDir ? null : mkdtempSync(join(tmpdir(), "worm-spin-e2e-"));
  const resolvedStateDir = stateDir || join(tempRoot, "state");
  const resolvedLogDir = logDir || tempRoot || resolvedStateDir;
  mkdirSync(resolvedStateDir, { recursive: true });
  mkdirSync(resolvedLogDir, { recursive: true });

  const resolvedListen = listen || `127.0.0.1:${await freePort()}`;
  const baseUrl = `http://${resolvedListen}`;
  let bootCount = 1;
  let child = startSpin({
    appDir,
    spinBin,
    listen: resolvedListen,
    logPath: join(resolvedLogDir, `spin-${bootCount}.log`),
    stateDir: resolvedStateDir,
  });
  try {
    await waitForHealth(baseUrl, child);
    const bundle = verifyBundle ? await preflightSpin(baseUrl, { localBundlePath }) : null;
    return {
      baseUrl,
      listen: resolvedListen,
      managed: true,
      spinVersion,
      stateDir: resolvedStateDir,
      kvDbPath: join(resolvedStateDir, "sqlite_key_value.db"),
      bundleSha256: bundle ? bundle.localSha256 : null,
      async restart() {
        if (!await stopSpin(child, baseUrl)) throw new SetupError("Spin did not release its port");
        bootCount += 1;
        child = startSpin({
          appDir,
          spinBin,
          listen: resolvedListen,
          logPath: join(resolvedLogDir, `spin-${bootCount}.log`),
          stateDir: resolvedStateDir,
        });
        await waitForHealth(baseUrl, child);
        if (verifyBundle) await preflightSpin(baseUrl, { localBundlePath });
      },
      detach() {
        child.unref();
        console.log(`--keep-spin: Spin PID ${child.pid} running at ${baseUrl}, state: ${resolvedStateDir}`);
      },
      async stop({ keepState = false } = {}) {
        if (!await stopSpin(child, baseUrl)) throw new SetupError("Spin did not release its port");
        if (tempRoot && !keepState) {
          rmSync(tempRoot, { recursive: true, force: true });
        }
      },
    };
  } catch (err) {
    await stopSpin(child, baseUrl);
    if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
    throw err;
  }
}

export function createErrorGate(page, { allowlist = CONSOLE_ALLOWLIST } = {}) {
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String((e && e.stack) || e)));
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  const unwhitelisted = () => consoleErrors.filter((t) => !isAllowlistedConsoleError(t, allowlist));
  return {
    pageErrors,
    consoleErrors,
    unwhitelisted,
    summary() {
      return {
        pageErrors: pageErrors.length,
        consoleErrors: consoleErrors.length,
        unwhitelisted: unwhitelisted(),
      };
    },
    assertClean(label = "page") {
      const bad = unwhitelisted();
      if (pageErrors.length || bad.length) {
        const parts = [];
        if (pageErrors.length) parts.push(`pageErrors(${pageErrors.length}): ${pageErrors.slice(0, 3).join(" | ")}`);
        if (bad.length) parts.push(`consoleErrors(${bad.length}): ${bad.slice(0, 3).join(" | ")}`);
        throw new Error(`${label} error contract violated — ${parts.join("; ")}`);
      }
    },
  };
}

export async function settleUi(page) {
  await page.waitForFunction(() => {
    const t = document.getElementById("toast");
    return !t || t.classList.contains("hidden");
  }, null, { polling: 100, timeout: 10_000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready);
}

export async function bootWormPage(page, url, {
  require3d = false,
  pageTimeoutMs = PAGE_TIMEOUT_MS,
  bootTimeoutMs = BOOT_TIMEOUT_MS,
} = {}) {
  await page.goto(url, { waitUntil: "load", timeout: pageTimeoutMs });
  await page.waitForFunction(() => typeof window.__serverWorld === "function", null, {
    polling: 200,
    timeout: bootTimeoutMs,
  });
  if (require3d) {
    await page.waitForFunction(() => {
      const d = window.__voxelDebug ? window.__voxelDebug() : null;
      return !!d && d.mode === "3d" && d.ready === true;
    }, null, { polling: 200, timeout: bootTimeoutMs }).catch(() => {
      throw new SetupError(
        `3D renderer never became ready within ${bootTimeoutMs}ms — three.js CDN unreachable or WebGL failed`,
      );
    });
  }
}

export function makeSeededRandomInitScript(seed = 0x5eed128) {
  return `(() => {
    let a = ${seed >>> 0};
    Math.random = function wormSeededRandom() {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  })();`;
}

export function makeFrozenRafInitScript() {
  return `(() => {
    window.requestAnimationFrame = function wormE2eRafStub() { return 0; };
    window.cancelAnimationFrame = function wormE2eCafStub() {};
  })();`;
}
