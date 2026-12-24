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
  // worm#365: boot, mode flips and theme hops all re-roll the world seed —
  // settle mode + theme first, then pin the seed through the production
  // control (the only explicit-seed path) so the server-world key lands on it.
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
  await page.fill("#sandbox-seed", String(seed));
  await page.click("#btn-sandbox-seed");
  await settleUi(page);
  cur = await page.evaluate(() => window.__sandboxState());
  expect(cur.seed).toBe(seed | 0);
  expect(cur.on).toBe(false);
  expect(cur.theme).toBe(expectedTheme);
}

async function waitForPose(page, seed) {
  const siteId = `cyber:${seed}`;
  await expect.poll(async () => {
    const sync = await page.evaluate(() => window.__serverWorldSync());
    return sync.ok && sync.landmarkMeta?.siteId;
  }, { timeout: 150_000, intervals: [1_000, 2_500] }).toBe(siteId);
  await expect.poll(() => clientDigest(page)).toMatchObject({
    landmark: {
      meta: { siteId, theme: "CYBER", seed }, pose: { siteId },
      applied: expect.any(Number), rejected: 0, stale: 0,
    },
    works: { active: true, seq: { active: true, siteId, sweepFired: false } },
  });
  const client = await clientDigest(page);
  expect(client.landmark.applied).toBeGreaterThan(0);
  return client;
}

function expectProgress(before, after) {
  expect(after.site_id).toBe(before.site_id);
  expect(after.revision).toBeGreaterThanOrEqual(before.revision);
  expect(after.pieces).toBeGreaterThanOrEqual(before.pieces);
}

function expectWorkBound(before, after, elapsedMs, slack = 2) {
  if (after.stage.index !== before.stage.index || after.phase !== before.phase) return;
  if ((after.applied_fronts?.length ?? 0) > (before.applied_fronts?.length ?? 0)) return;
  // landmark.rs delivers four units per 250ms until the third piece.
  const rate = before.pieces < 3 ? 4 : 1;
  const bound = Math.ceil(elapsedMs * rate / 250) + slack;
  const delta = after.stage.work - before.stage.work;
  expect(delta).toBeGreaterThanOrEqual(0);
  expect(delta).toBeLessThanOrEqual(bound);
}

function expectInstalled(client, landmark) {
  const { meta, pose } = client.landmark;
  expect(meta.revision).toBeGreaterThanOrEqual(landmark.revision - 1);
  expect(meta.revision).toBeLessThanOrEqual(landmark.revision);
  if (pose.pieces === landmark.pieces && pose.phase === landmark.phase && pose.revision === landmark.revision) {
    expect(landmark.stage.work - pose.stageWork).toBeGreaterThanOrEqual(0);
    expect(landmark.stage.work - pose.stageWork).toBeLessThanOrEqual(8);
  }
  const seq = client.works.seq;
  expect(seq.stageIdx).toBe(landmark.stage.index);
  expect(seq.pieces).toBe(landmark.pieces);
  if (landmark.stage.target > 0) {
    expect(Math.abs(seq.stageFrac - landmark.stage.work / landmark.stage.target)).toBeLessThanOrEqual(0.05);
  }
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
  const clientA = await waitForPose(page1, SEED);
  const serverA = await fetchWorld(baseUrl, SEED);
  expect(serverA.tick).toBeLessThanOrEqual(serverA.max_catchup_ticks);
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

  await ctx1.close();
  await sleep(capMs + DEPARTURE_MARGIN_MS);

  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page2 = await ctx2.newPage();
  const gate2 = createErrorGate(page2);
  const reopened = Date.now();
  await bootWormPage(page2, `${baseUrl}/`, { require3d: true });
  const [response, clientB] = await Promise.all([
    page2.waitForResponse(res => {
      const url = new URL(res.url());
      return res.ok() && url.pathname.endsWith("/api/world/CYBER") && url.searchParams.get("seed") === String(SEED);
    }, { timeout: 150_000 }),
    enterWorld(page2, SEED).then(() => waitForPose(page2, SEED)),
  ]);
  const firstReturnResp = await response.json();
  const serverB = await fetchWorld(baseUrl, SEED);
  expect(serverB).toMatchObject({ theme: "CYBER", seed: SEED, persistence: { kv: "ok" } });
  expect(firstReturnResp.advanced).toBe(firstReturnResp.max_catchup_ticks);
  const lmB = serverB.living.landmark;
  expectProgress(lmA, lmB);
  expect(serverB.advanced).toBeLessThanOrEqual(serverB.max_catchup_ticks);
  const progress = lm => [lm.stage.work, lm.pieces, lm.phase, lm.repair, lm.prep, lm.hold];
  expect(progress(lmB)).not.toEqual(progress(lmA));
  const lmR = firstReturnResp.living.landmark;
  expectWorkBound(lmA, lmR, capMs, 1);
  expectWorkBound(lmR, lmB, Date.now() - reopened);
  expectInstalled(clientB, lmB);
  await maybeShot(page2, "a2-after-return.png");
  gate2.assertClean("Phase A viewer 2");

  // Phase B: rapid reads vs elapsed, second viewer convergence, seed separation
  const r1 = await fetchWorld(baseUrl, SEED);
  const tR1 = Date.now();
  await sleep(READS_GAP_MS);
  const r2 = await fetchWorld(baseUrl, SEED);
  const readGapMs = Date.now() - tR1;
  expect(r2.tick).toBeGreaterThanOrEqual(r1.tick);
  expect(r2.tick - r1.tick).toBeLessThanOrEqual(Math.ceil(readGapMs / serverA.pace_ms_per_tick) + 2);
  if (r1.living.landmark.revision === r2.living.landmark.revision) {
    expectWorkBound(r1.living.landmark, r2.living.landmark, readGapMs, 1);
  }

  const serverB2 = await fetchWorld(baseUrl, SEED);
  const tB2 = Date.now();
  const ctx3 = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page3 = await ctx3.newPage();
  const gate3 = createErrorGate(page3);
  await bootWormPage(page3, `${baseUrl}/`, { require3d: true });
  await enterWorld(page3, SEED);
  await waitForPose(page3, SEED);
  const serverB3 = await fetchWorld(baseUrl, SEED);
  const dtB = Date.now() - tB2;
  expectProgress(serverB2.living.landmark, serverB3.living.landmark);
  expectWorkBound(serverB2.living.landmark, serverB3.living.landmark, dtB);
  expect(serverB3.tick).toBeGreaterThanOrEqual(serverB2.tick);
  expect(serverB3.tick - serverB2.tick).toBeLessThanOrEqual(Math.ceil(dtB / serverA.pace_ms_per_tick) + 4);
  await maybeShot(page3, "b1-second-viewer.png");

  let otherSnap = null;
  for (let i = 0; i < 4; i++) {
    otherSnap = await fetchWorld(baseUrl, OTHER);
    if (otherSnap.living?.landmark) break;
    await sleep(3_000);
  }
  expect(otherSnap.living.landmark).toMatchObject({ site_id: `cyber:${OTHER}`, revision: 0, pieces: 0 });
  expect(otherSnap.tick).toBeLessThan(serverB3.tick);

  await enterWorld(page3, OTHER);
  await waitForPose(page3, OTHER);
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
  const clientE = await waitForPose(page4, SEED);
  const serverC = await fetchWorld(baseUrl, SEED);
  expectProgress(serverPre.living.landmark, serverC.living.landmark);
  expectInstalled(clientE, serverC.living.landmark);
  expect(serverC.persistence?.kv).toBe("ok");
  expect(serverC.living?.landmark?.site_id).toBe(serverPre.living.landmark.site_id);
  expect(serverC.totals.recoveries).toBeGreaterThan(serverPre.totals.recoveries);
  expect(clientE.landmark?.meta?.siteId).toBe(serverC.living.landmark.site_id);
  expect(clientE.works?.seq?.sweepFired).toBe(false);
  await maybeShot(page4, "c1-after-restart.png");
  gate4.assertClean("Phase C viewer");
  await ctx4.close();
});
