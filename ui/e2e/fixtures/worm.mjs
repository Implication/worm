// Shared @playwright/test fixtures for WASI Worm Lab:
// - worker-scoped `spinServer`: reuses WORM_E2E_BASE_URL or manages an
//   isolated loopback Spin server with one-time /healthz + bundle parity check.
// - test-scoped `errorGate`: enforces zero pageerrors / unwhitelisted console errors.
// - test-scoped `bootWorm`: configures route isolation + init scripts and boots `/`.

import { test as base, expect } from "@playwright/test";
import {
  bootWormPage,
  createErrorGate,
  launchManagedSpin,
  makeFrozenRafInitScript,
  makeSeededRandomInitScript,
  normalizeBaseUrl,
  preflightSpin,
  settleUi,
} from "../lib/spin-harness.mjs";

export const test = base.extend({
  // Per-test options configurable via `test.use({ ... })`.
  liveWorld: [false, { option: true }],
  freezeRaf: [false, { option: true }],
  seededRandom: [false, { option: true }],
  countIntervals: [false, { option: true }],

  spinServer: [async ({}, use) => {
    const externalUrl = process.env.WORM_E2E_BASE_URL || process.env.WORM_SMOKE_BASE_URL;
    if (externalUrl) {
      const baseUrl = normalizeBaseUrl(externalUrl, { loopback: true });
      const pre = await preflightSpin(baseUrl);
      await use({
        baseUrl,
        managed: false,
        bundleSha256: pre.localSha256,
        stateDir: null,
        kvDbPath: null,
        async restart() {
          throw new Error("cannot restart externally managed Spin server");
        },
      });
      return;
    }

    const managed = await launchManagedSpin({
      appDir: process.env.WORM_E2E_APP || undefined,
      listen: process.env.WORM_E2E_LISTEN || null,
    });
    try {
      await use(managed);
    } finally {
      if (process.env.WORM_E2E_KEEP_SPIN === "1") managed.detach();
      else await managed.stop();
    }
  }, { scope: "worker", auto: true }],

  errorGate: [async ({ page }, use, testInfo) => {
    const gate = createErrorGate(page);
    await use(gate);
    if (testInfo.status === testInfo.expectedStatus) {
      gate.assertClean(testInfo.title);
    }
  }, { auto: true }],

  bootWorm: async ({ page, context, spinServer, liveWorld, freezeRaf, seededRandom, countIntervals }, use) => {
    if (!liveWorld) {
      await context.route("**/api/world/**", (route) => route.abort());
    }
    if (seededRandom) {
      await context.addInitScript(makeSeededRandomInitScript(0x5eed128));
    }
    if (freezeRaf) {
      await context.addInitScript(makeFrozenRafInitScript());
    }
    if (countIntervals) {
      await context.addInitScript(() => {
        const liveIds = new Set();
        const stats = { created: 0, cleared: 0 };
        const origSet = window.setInterval.bind(window);
        const origClear = window.clearInterval.bind(window);
        window.setInterval = function wormCountedSetInterval(...args) {
          const id = origSet(...args);
          liveIds.add(id);
          stats.created += 1;
          return id;
        };
        window.clearInterval = function wormCountedClearInterval(id) {
          if (liveIds.delete(id)) stats.cleared += 1;
          return origClear(id);
        };
        window.__intervalStats = () => ({ live: liveIds.size, created: stats.created, cleared: stats.cleared });
      });
    }

    const boot = async (path = "/", opts = {}) => {
      const url = `${spinServer.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
      await bootWormPage(page, url, opts);
      return page;
    };
    boot.settleUi = () => settleUi(page);
    await use(boot);
  },
});

export { expect };
