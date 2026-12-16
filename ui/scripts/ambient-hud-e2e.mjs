#!/usr/bin/env node
// CLI wrapper for worm#123 ambient HUD E2E via @playwright/test.
// Preserves `--base-url`, `--out`, and `--only <csv>`; runs all cases in
// parallel against the shared Spin/browser fixture.

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { SetupError, UI_DIR, UsageError, resolveBrowser } from "../e2e/lib/spin-harness.mjs";

const KNOWN_CASES = [
  "desktop-keyboard",
  "desktop-swallow",
  "mobile-portrait",
  "mobile-landscape",
  "mobile-background",
  "ten-cycles",
  "reduced-off",
  "reduced-on",
];

function parseArgs(argv) {
  const opts = { baseUrl: process.env.WORM_E2E_BASE_URL || process.env.WORM_SMOKE_BASE_URL || null, out: null, only: null, workers: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base-url") opts.baseUrl = argv[++i];
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--only") opts.only = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--workers") opts.workers = argv[++i];
    else if (a === "--help" || a === "-h") {
      console.log(`usage: node scripts/ambient-hud-e2e.mjs [--base-url <url>] [--out <dir>] [--only <csv>] [--workers <n>]\n  cases: ${KNOWN_CASES.join(", ")}`);
      process.exit(0);
    } else {
      throw new UsageError(`unknown argument: ${a}`);
    }
  }
  if (opts.only) {
    const missing = opts.only.filter((n) => !KNOWN_CASES.includes(n));
    if (missing.length) throw new UsageError(`unknown case(s): ${missing.join(", ")}`);
  }
  return opts;
}

try {
  const opts = parseArgs(process.argv.slice(2));
  resolveBrowser();
  const env = { ...process.env };
  if (opts.baseUrl) env.WORM_E2E_BASE_URL = opts.baseUrl;
  if (opts.out) env.WORM_E2E_OUT = resolve(process.cwd(), opts.out);
  if (opts.workers) env.WORM_E2E_WORKERS = String(opts.workers);

  const args = ["test", "e2e/ambient-hud.spec.mjs"];
  if (opts.only && opts.only.length) {
    args.push("-g", opts.only.join("|"));
  }
  const pwBin = resolve(UI_DIR, "node_modules", ".bin", "playwright");
  const res = spawnSync(pwBin, args, { cwd: UI_DIR, env, stdio: "inherit" });
  process.exit(res.status ?? 2);
} catch (e) {
  if (e instanceof SetupError || e instanceof UsageError) {
    console.error(`SETUP: ${e.message}`);
    process.exit(2);
  }
  console.error(e);
  process.exit(2);
}
