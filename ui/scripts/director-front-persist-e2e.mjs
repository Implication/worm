#!/usr/bin/env node
// CLI wrapper for worm#217 director-front persistence E2E via @playwright/test.
// Preserves `--base-url` and `--out`; runs all 3 sessions in parallel against
// the shared Spin/browser fixture (managed Spin if --base-url is omitted).

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { SetupError, UI_DIR, UsageError, resolveBrowser } from "../e2e/lib/spin-harness.mjs";

function parseArgs(argv) {
  const opts = { baseUrl: process.env.WORM_E2E_BASE_URL || null, out: null, workers: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base-url") opts.baseUrl = argv[++i];
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--workers") opts.workers = argv[++i];
    else if (a === "--help" || a === "-h") {
      console.log("usage: node scripts/director-front-persist-e2e.mjs [--base-url <url>] [--out <dir>] [--workers <n>]");
      process.exit(0);
    } else {
      throw new UsageError(`unknown arg: ${a}`);
    }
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

  const pwBin = resolve(UI_DIR, "node_modules", ".bin", "playwright");
  const res = spawnSync(pwBin, ["test", "e2e/director-front-persist.spec.mjs"], {
    cwd: UI_DIR,
    env,
    stdio: "inherit",
  });
  process.exit(res.status ?? 2);
} catch (e) {
  if (e instanceof SetupError || e instanceof UsageError) {
    console.error(`SETUP ERROR: ${e.message}`);
    process.exit(2);
  }
  console.error(e);
  process.exit(2);
}
