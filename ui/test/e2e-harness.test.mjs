import test from "node:test";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  SetupError,
  UsageError,
  BROWSER_ARGS,
  CONSOLE_ALLOWLIST,
  normalizeBaseUrl,
  isAllowlistedConsoleError,
  resolveBrowser,
  freePort,
  preflightSpin,
  createErrorGate,
  makeSeededRandomInitScript,
  makeFrozenRafInitScript,
} from "../e2e/lib/spin-harness.mjs";
import playwrightConfig from "../playwright.config.mjs";

test("normalizeBaseUrl strips trailing slashes and validates loopback/http urls", () => {
  assert.equal(normalizeBaseUrl("http://127.0.0.1:3000/"), "http://127.0.0.1:3000");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:3012///"), "http://127.0.0.1:3012");
  for (const url of ["", "http://", "http://127.0.0.1@remote.invalid", "https://remote.invalid", "http://localhost/?x"]) {
    assert.throws(() => normalizeBaseUrl(url, { loopback: true }), SetupError, url);
  }
});

test("world CLI reports missing Spin as setup failure", () => {
  const result = spawnSync(process.execPath, ["scripts/world-departure-return-e2e.mjs"], {
    cwd: new URL("../", import.meta.url), encoding: "utf8",
    env: { ...process.env, WORM_SPIN_BIN: "/missing-spin", WORM_UI_BROWSER: process.execPath,
      WORM_E2E_BASE_URL: "", WORM_SMOKE_BASE_URL: "", CI: "" },
  });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /spin CLI not found/);
});

test("isAllowlistedConsoleError filters expected isolation noise and rejects real errors", () => {
  assert.equal(isAllowlistedConsoleError("Failed to load resource: net::ERR_FAILED"), true);
  assert.equal(isAllowlistedConsoleError("GET http://127.0.0.1:3000/favicon.ico 404"), true);
  assert.equal(isAllowlistedConsoleError("net::ERR_NETWORK_CHANGED"), true);
  assert.equal(isAllowlistedConsoleError("Uncaught TypeError: Cannot read properties of null"), false);
  assert.equal(isAllowlistedConsoleError("WebGL context lost unexpectedly"), false);
});

test("resolveBrowser honors WORM_UI_BROWSER, fails with SetupError when missing, and picks newest ms-playwright rev", () => {
  const dir = mkdtempSync(join(tmpdir(), "worm-e2e-browser-"));
  try {
    const fakeBin = join(dir, "custom-chrome");
    writeFileSync(fakeBin, "#!/bin/sh\n");

    const fromEnv = resolveBrowser({ envBrowser: fakeBin, cacheDir: join(dir, "empty"), systemPaths: [] });
    assert.equal(fromEnv.path, fakeBin);
    assert.equal(fromEnv.source, "WORM_UI_BROWSER");

    assert.throws(
      () => resolveBrowser({ envBrowser: join(dir, "does-not-exist"), cacheDir: dir, systemPaths: [] }),
      SetupError,
    );

    const cache = join(dir, "ms-playwright");
    const older = join(cache, "chromium_headless_shell-1200", "chrome-headless-shell-linux64");
    const newer = join(cache, "chromium_headless_shell-1255", "chrome-headless-shell-linux64");
    const full = join(cache, "chromium-1299", "chrome-linux64");
    mkdirSync(older, { recursive: true });
    mkdirSync(newer, { recursive: true });
    mkdirSync(full, { recursive: true });
    writeFileSync(join(older, "chrome-headless-shell"), "");
    writeFileSync(join(newer, "chrome-headless-shell"), "");
    writeFileSync(join(full, "chrome"), "");

    const picked = resolveBrowser({ envBrowser: "", cacheDir: cache, systemPaths: [] });
    assert.equal(picked.path, join(newer, "chrome-headless-shell"));
    assert.match(picked.source, /chromium_headless_shell-1255/);

    assert.throws(
      () => resolveBrowser({ envBrowser: "", cacheDir: join(dir, "none"), systemPaths: [] }),
      SetupError,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("freePort returns a bindable ephemeral localhost port", async () => {
  const p = await freePort();
  assert.equal(Number.isInteger(p), true);
  assert.ok(p > 0 && p < 65536);
});

test("preflightSpin verifies /healthz and /dist/bundle.js SHA-256 parity and throws SetupError on mismatch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "worm-e2e-preflight-"));
  const localBundle = join(dir, "bundle.js");
  const payload = "console.log('worm-bundle-v1');\n";
  writeFileSync(localBundle, payload);
  let servedPayload = payload;
  let healthStatus = 200;

  const srv = createServer((req, res) => {
    if (req.url === "/healthz") {
      res.writeHead(healthStatus, { "content-type": "text/plain" });
      res.end(healthStatus === 200 ? "ok" : "err");
      return;
    }
    if (req.url === "/dist/bundle.js") {
      res.writeHead(200, { "content-type": "application/javascript" });
      res.end(servedPayload);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const ok = await preflightSpin(baseUrl, { localBundlePath: localBundle });
    const wantSha = createHash("sha256").update(payload).digest("hex");
    assert.equal(ok.localSha256, wantSha);
    assert.equal(ok.servedSha256, wantSha);

    servedPayload = "console.log('stale-wasm-bundle');\n";
    await assert.rejects(
      () => preflightSpin(baseUrl, { localBundlePath: localBundle }),
      (err) => err instanceof SetupError && /served bundle/.test(err.message),
    );

    servedPayload = payload;
    healthStatus = 503;
    await assert.rejects(
      () => preflightSpin(baseUrl, { localBundlePath: localBundle }),
      (err) => err instanceof SetupError && /503/.test(err.message),
    );

    await assert.rejects(
      () => preflightSpin(baseUrl, { localBundlePath: join(dir, "missing.js") }),
      SetupError,
    );
  } finally {
    await new Promise((r) => srv.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createErrorGate tracks pageerror and console errors and ignores allowlisted noise", () => {
  const listeners = new Map();
  const fakePage = {
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    emit(event, payload) {
      for (const fn of listeners.get(event) || []) fn(payload);
    },
  };

  const gate = createErrorGate(fakePage);
  fakePage.emit("console", { type: () => "log", text: () => "info" });
  fakePage.emit("console", { type: () => "error", text: () => "Failed to load resource: net::ERR_FAILED" });
  fakePage.emit("console", { type: () => "error", text: () => "GET /favicon.ico 404" });
  assert.equal(gate.unwhitelisted().length, 0);
  assert.doesNotThrow(() => gate.assertClean("allowlisted only"));

  fakePage.emit("console", { type: () => "error", text: () => "ReferenceError: boom is not defined" });
  assert.equal(gate.unwhitelisted().length, 1);
  assert.throws(() => gate.assertClean("real console error"), /boom is not defined/);

  fakePage.emit("pageerror", new Error("uncaught crash"));
  const summary = gate.summary();
  assert.equal(summary.pageErrors, 1);
  assert.equal(summary.consoleErrors, 3);
  assert.equal(summary.unwhitelisted.length, 1);
});

test("init scripts and Playwright config expose parallel worker defaults and SwiftShader args", () => {
  assert.ok(Array.isArray(BROWSER_ARGS) && BROWSER_ARGS.includes("--use-angle=swiftshader"));
  assert.ok(Array.isArray(CONSOLE_ALLOWLIST) && CONSOLE_ALLOWLIST.length >= 3);
  assert.match(makeSeededRandomInitScript(0x5eed128), /Math\.random/);
  assert.match(makeFrozenRafInitScript(), /requestAnimationFrame/);
  assert.equal(new UsageError("bad") instanceof Error, true);

  assert.equal(playwrightConfig.testDir, "./e2e");
  assert.equal(playwrightConfig.fullyParallel, true);
  assert.ok(typeof playwrightConfig.workers === "number" && playwrightConfig.workers >= 1);
  assert.ok(Array.isArray(playwrightConfig.use.launchOptions.args));
  assert.ok(playwrightConfig.use.launchOptions.args.includes("--use-angle=swiftshader"));
});
