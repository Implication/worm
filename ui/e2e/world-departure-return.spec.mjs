// Live-Spin world departure / return / second-viewer / restart contracts (worm#180).

import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "./fixtures/worm.mjs";
import { bootWormPage, createErrorGate, settleUi, sleep } from "./lib/spin-harness.mjs";

const DEPARTURE_MARGIN_MS = 6_000;
const READS_GAP_MS = 150;
const SHOT_DIR = process.env.WORM_E2E_OUT || null;

test.use({ liveWorld: true });

async function fetchWorld(baseUrl, seed) {
  const res = await fetch(`${baseUrl}/api/world/CYBER?seed=${seed}`, { signal: AbortSignal.timeout(30_000) });
  expect(res.ok).toBe(true);
  return res.json();
}

function clientDigest(page) {
  return page.evaluate(() => {
    const d = window.__voxelDebug ? window.__voxelDebug() : null;
    const lm = d && d.landmark;
    const w = d && d.works;
    return {
      landmark: lm ? {
        applied: lm.applied, rejected: lm.rejected, stale: lm.stale,
        meta: lm.meta ? {
          siteId: lm.meta.siteId, theme: lm.meta.theme, seed: lm.meta.seed,
          revision: lm.meta.revision, pieces: lm.meta.pieces, phase: lm.meta.phase,
        } : null,
        pose: lm.pose ? {
          siteId: lm.pose.site_id, revision: lm.pose.revision, pieces: lm.pose.pieces,
          phase: lm.pose.phase, cycle: lm.pose.cycle, stageWork: lm.pose.stage.work,
        } : null,
      } : null,
      works: w ? {
        active: w.active,
        seq: w.seq ? {
          active: w.seq.active, siteId: w.seq.siteId, stageIdx: w.seq.stageIdx,
          stageFrac: w.seq.stageFrac, pieces: w.seq.pieces, sweepFired: w.seq.sweepFired,
        } : null,
      } : null,
    };
  });
}

async function enterWorld(page, seed, expectedTheme = "CYBER") {
  await page.fill("#sandbox-seed", String(seed));
  await page.click("#btn-sandbox-seed");
  await settleUi(page);
  let cur = await page.evaluate(() => window.__sandboxState());
  if (cur.on) {
    await page.click("#btn-sandbox");
    await settleUi(page);
    cur = await page.evaluate(() => window.__sandboxState());
  }
  if (cur.theme !== expectedTheme) {
    await page.click(`[data-attr="theme"] [data-val="${expectedTheme}"]`);
    await settleUi(page);
    cur = await page.evaluate(() => window.__sandboxState());
  }
  expect(cur.seed).toBe(seed | 0);
  expect(cur.on).toBe(false);
  expect(cur.theme).toBe(expectedTheme);
}

async function waitForPose(page) {
  let last = null;
  await expect.poll(async () => {
    last = await page.evaluate(() => window.__serverWorldSync());
    return !!(last && last.ok && last.landmarkMeta);
  }, { timeout: 150_000, intervals: [1_000, 2_500] }).toBe(true);
  return last;
}

async function maybeShot(page, name) {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  await settleUi(page);
  await page.screenshot({ path: join(SHOT_DIR, name) });
}

test("world departure, return, second viewer, seed separation, and Spin restart continuity", async ({ browser, spinServer }) => {
  test.setTimeout(300_000);
  const { baseUrl } = spinServer;
  const seedEnv = process.env.WORM_E2E_SEED ? Number(process.env.WORM_E2E_SEED) : NaN;
  const SEED = Number.isFinite(seedEnv) ? (seedEnv | 0) : ((Date.now() % 2_000_000_000) | 0);
  const OTHER = SEED === 2_000_000_000 - 1 ? SEED - 1 : SEED + 1;

  // Phase A: initial hydration -> beyond-cap departure -> return
  const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page1 = await ctx1.newPage();
  const gate1 = createErrorGate(page1);
  await bootWormPage(page1, `${baseUrl}/`, { require3d: true });
  await enterWorld(page1, SEED);
  await waitForPose(page1);

  const serverA = await fetchWorld(baseUrl, SEED);
  const clientA = await clientDigest(page1);
  expect(serverA.theme).toBe("CYBER");
  expect(serverA.seed).toBe(SEED);
  expect(serverA.persistence?.kv).toBe("ok");
  const lmA = serverA.living?.landmark;
  expect(lmA?.site_id).toBe(`cyber:${SEED}`);
  expect(lmA.revision).toBe(0);
  expect(lmA.pieces).toBe(0);
  expect(clientA.landmark?.meta?.siteId).toBe(`cyber:${SEED}`);
  expect(clientA.landmark?.rejected).toBe(0);
  expect(clientA.landmark?.stale).toBe(0);
  expect(clientA.works?.seq?.sweepFired).toBe(false);
  await maybeShot(page1, "a1-before-departure.png");
  gate1.assertClean("Phase A viewer 1");

  const capMs = serverA.max_catchup_ticks * serverA.pace_ms_per_tick;
  const capUnits = Math.ceil(capMs / 250) + 1;
  await ctx1.close();
  await sleep(capMs + DEPARTURE_MARGIN_MS);

  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page2 = await ctx2.newPage();
  const gate2 = createErrorGate(page2);
  let firstReturnResp = null;
  page2.on("response", async (res) => {
    if (firstReturnResp) return;
    if (res.status() === 200 && res.url().includes("/api/world/CYBER") && res.url().includes(`seed=${SEED}`)) {
      try { firstReturnResp = await res.json(); } catch { /* ignore */ }
    }
  });
  await bootWormPage(page2, `${baseUrl}/`, { require3d: true });
  await enterWorld(page2, SEED);
  await waitForPose(page2);

  const serverB = await fetchWorld(baseUrl, SEED);
  const clientB = await clientDigest(page2);
  expect(firstReturnResp).not.toBeNull();
  expect(firstReturnResp.advanced).toBe(firstReturnResp.max_catchup_ticks);
  const lmB = serverB.living?.landmark;
  expect(lmB?.site_id).toBe(lmA.site_id);
  expect(lmB.revision).toBeGreaterThanOrEqual(lmA.revision);
  expect(lmB.pieces).toBeGreaterThanOrEqual(lmA.pieces);
  expect(serverB.advanced).toBeLessThanOrEqual(serverB.max_catchup_ticks);

  const lmR = firstReturnResp.living?.landmark;
  const frontAppliedR = (lmR?.applied_fronts || []).length > (lmA.applied_fronts || []).length;
  if (lmR && lmR.pieces === lmA.pieces && lmR.phase === lmA.phase && !frontAppliedR) {
    const delta = lmR.stage.work - lmA.stage.work;
    expect(delta).toBeGreaterThanOrEqual(0);
    expect(delta).toBeLessThanOrEqual(capUnits);
  }
  expect(clientB.landmark?.meta?.siteId).toBe(lmB.site_id);
  expect(clientB.works?.seq?.sweepFired).toBe(false);
  await maybeShot(page2, "a2-after-return.png");
  gate2.assertClean("Phase A viewer 2");

  // Phase B: rapid reads vs elapsed, second viewer convergence, seed separation
  const r1 = await fetchWorld(baseUrl, SEED);
  const tR1 = Date.now();
  await sleep(READS_GAP_MS);
  const r2 = await fetchWorld(baseUrl, SEED);
  const readGapMs = Date.now() - tR1;
  expect(r2.tick - r1.tick).toBeLessThanOrEqual(Math.ceil(readGapMs / serverA.pace_ms_per_tick) + 2);

  const serverB2 = await fetchWorld(baseUrl, SEED);
  const tB2 = Date.now();
  const ctx3 = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page3 = await ctx3.newPage();
  const gate3 = createErrorGate(page3);
  await bootWormPage(page3, `${baseUrl}/`, { require3d: true });
  await enterWorld(page3, SEED);
  await waitForPose(page3);
  const serverB3 = await fetchWorld(baseUrl, SEED);
  const dtB = Date.now() - tB2;
  expect(serverB3.living?.landmark?.site_id).toBe(serverB2.living?.landmark?.site_id);
  expect(serverB3.tick - serverB2.tick).toBeLessThanOrEqual(Math.ceil(dtB / serverA.pace_ms_per_tick) + 4);
  await maybeShot(page3, "b1-second-viewer.png");

  let otherSnap = null;
  for (let i = 0; i < 4; i++) {
    otherSnap = await fetchWorld(baseUrl, OTHER);
    if (otherSnap.living?.landmark) break;
    await sleep(3_000);
  }
  expect(otherSnap.living?.landmark?.site_id).toBe(`cyber:${OTHER}`);
  expect(otherSnap.tick).toBeLessThan(serverB3.tick);

  await page3.fill("#sandbox-seed", String(OTHER));
  await page3.click("#btn-sandbox-seed");
  await waitForPose(page3);
  const clientO = await clientDigest(page3);
  expect(clientO.landmark?.meta?.siteId).toBe(`cyber:${OTHER}`);
  expect(clientO.works?.seq?.sweepFired).toBe(false);
  await maybeShot(page3, "b2-other-seed.png");
  gate3.assertClean("Phase B viewer");
  await ctx2.close();
  await ctx3.close();

  // Phase C: managed Spin restart against the same SQLite KV store
  if (!spinServer.managed) return;
  const serverPre = await fetchWorld(baseUrl, SEED);
  expect(existsSync(spinServer.kvDbPath)).toBe(true);
  expect(statSync(spinServer.kvDbPath).size).toBeGreaterThan(0);

  await spinServer.restart();
  const serverC0 = await fetchWorld(baseUrl, SEED);
  expect(serverC0.tick).toBeGreaterThanOrEqual(serverPre.tick + serverC0.advanced - 1);
  expect(serverC0.tick).toBeLessThanOrEqual(serverPre.tick + serverC0.advanced + 1);
  expect(serverC0.advanced).toBeLessThanOrEqual(serverC0.max_catchup_ticks);

  const ctx4 = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page4 = await ctx4.newPage();
  const gate4 = createErrorGate(page4);
  await bootWormPage(page4, `${baseUrl}/`, { require3d: true });
  await enterWorld(page4, SEED);
  await waitForPose(page4);
  const serverC = await fetchWorld(baseUrl, SEED);
  const clientE = await clientDigest(page4);
  expect(serverC.persistence?.kv).toBe("ok");
  expect(serverC.living?.landmark?.site_id).toBe(serverPre.living.landmark.site_id);
  expect(serverC.totals.recoveries).toBeGreaterThan(serverPre.totals.recoveries);
  expect(clientE.landmark?.meta?.siteId).toBe(serverC.living.landmark.site_id);
  expect(clientE.works?.seq?.sweepFired).toBe(false);
  await maybeShot(page4, "c1-after-restart.png");
  gate4.assertClean("Phase C viewer");
  await ctx4.close();
});
