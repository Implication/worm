#!/usr/bin/env node
// CLI wrapper for worm#180 world departure / return / restart E2E via @playwright/test.
// Preserves `--base-url`, `--listen`, `--seed`, and `--out`; manages Spin automatically
// (including Phase C restart against the same SQLite KV store) when --base-url is omitted.

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { SetupError, UI_DIR, UsageError, resolveBrowser } from "../e2e/lib/spin-harness.mjs";

function parseArgs(argv) {
  const opts = { baseUrl: null, listen: null, seed: null, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base-url") opts.baseUrl = argv[++i];
    else if (a === "--listen") opts.listen = argv[++i];
    else if (a === "--seed") opts.seed = argv[++i];
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--help" || a === "-h") {
      console.log("usage: node scripts/world-departure-return-e2e.mjs [--base-url <url>] [--listen <host:port>] [--seed <n>] [--out <dir>]");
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
  else delete env.WORM_E2E_BASE_URL;
  if (opts.listen) env.WORM_E2E_LISTEN = opts.listen;
  if (opts.seed !== null) env.WORM_E2E_SEED = String(opts.seed);
  if (opts.out) env.WORM_E2E_OUT = resolve(process.cwd(), opts.out);

  const pwBin = resolve(UI_DIR, "node_modules", ".bin", "playwright");
  const res = spawnSync(pwBin, ["test", "e2e/world-departure-return.spec.mjs"], {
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
