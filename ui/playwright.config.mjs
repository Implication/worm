import { cpus } from "node:os";
import { defineConfig } from "@playwright/test";
import {
  BROWSER_ARGS,
  DEFAULT_VIEWPORT,
  tryResolveBrowser,
} from "./e2e/lib/spin-harness.mjs";

const resolvedBrowser = tryResolveBrowser();
const defaultWorkers = Math.min(4, Math.max(2, cpus().length));
const workers = process.env.WORM_E2E_WORKERS
  ? Math.max(1, Number(process.env.WORM_E2E_WORKERS) || 1)
  : defaultWorkers;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.mjs",
  fullyParallel: true,
  workers,
  retries: process.env.CI ? 1 : 0,
  timeout: 180_000,
  expect: {
    timeout: 20_000,
  },
  outputDir: "./visual-out/pw-results",
  reporter: process.env.WORM_E2E_JSON
    ? [["list"], ["json", { outputFile: process.env.WORM_E2E_JSON }]]
    : [["list"]],
  use: {
    headless: true,
    viewport: DEFAULT_VIEWPORT,
    deviceScaleFactor: 1,
    actionTimeout: 30_000,
    navigationTimeout: 60_000,
    launchOptions: {
      args: BROWSER_ARGS,
      ...(resolvedBrowser ? { executablePath: resolvedBrowser.path } : {}),
    },
  },
});
