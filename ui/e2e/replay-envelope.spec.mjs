// Portable replay envelope E2E (worm#150): the acceptance evidence, live.
//
// Proves, against a real Spin server + Chromium:
//   1. State digests at start / middle / end are IDENTICAL across a page
//      reload (same envelope → same isolated replay → same digests).
//   2. Truncated / unsupported / tampered files fail with a clear code and
//      leave the live world + scrubber state byte-identical (no partial
//      mutation).
//   3. Exit returns to the exact live state; forced server syncs during
//      review issue ZERO upstream requests (worm#175 gate), and live
//      landmark reads resume after exit.
//   4. No non-GET request ever reaches upstream; saved storage is untouched
//      across the review window.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "./fixtures/worm.mjs";
import { settleUi, sleep } from "./lib/spin-harness.mjs";

const SHOT_DIR = process.env.WORM_E2E_OUT || null;
const RUN_TICKS = 40;
const VIEWPORT = "1280x800"; // DEFAULT_VIEWPORT — recorded with the evidence
const FORCED_SYNCS = 3; // forced poll cycles inside the review window

async function shot(page, name) {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, name) });
}

async function shotPanel(page, name) {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  const btn = page.locator("#btn-replay-export");
  await btn.scrollIntoViewIfNeeded(); // the section lives in the LIVING tab panel
  const box = await btn.boundingBox();
  if (!box) return;
  await page.screenshot({
    path: join(SHOT_DIR, name),
    clip: { x: Math.max(0, box.x - 260), y: Math.max(0, box.y - 60), width: 520, height: 190 },
  });
}

// Real server so the worm#175 gate has something real to suppress.
test.use({ liveWorld: true });

test("portable replay: cross-reload digest parity, strict rejection, live restore, no upstream catch-up", async ({
  page, bootWorm, spinServer,
}) => {
  // Upstream traffic audit: the world bridge is read-only, and the review
  // window must issue zero requests at all.
  let apiRequests = 0;
  let nonGetRequests = 0;
  page.on("request", (req) => {
    if (!req.url().includes("/api/")) return;
    apiRequests += 1;
    if (req.method() !== "GET") nonGetRequests += 1;
  });

  const localStorageSnapshot = () => page.evaluate(() => {
    const out = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      out[k] = localStorage.getItem(k);
    }
    return out;
  });

  // ---- Session A: run → capture → review → digests → exit ------------------
  await bootWorm("/");
  await settleUi(page);
  // The Timeline Scrubber section lives in the LIVING tab panel — open it so
  // the panel evidence shows Export/Import/Live + the tick label.
  await page.locator("#tab-living").click();
  await page.evaluate((n) => window.__stepWorm(n), RUN_TICKS);
  await settleUi(page);

  // Capture the portable envelope; an AI-mode death auto-resets the log, so
  // retry the burst if the capture came back empty.
  let capture = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    capture = await page.evaluate(() => {
      const res = window.__replayExport();
      if (res.ok === false) return { ok: false, error: res.error };
      return {
        ok: true,
        text: JSON.stringify(res.envelope),
        seed: res.envelope.seed,
        end: res.envelope.tickBounds.end,
        events: res.envelope.events.map((e) => e.type),
        contextLedger: res.envelope.context.ledger.length,
        contextChron: res.envelope.context.chron.length,
      };
    });
    if (capture.ok && capture.end > 0) break;
    await page.evaluate((n) => window.__stepWorm(n), 20);
    await settleUi(page);
  }
  expect(capture.ok, `capture failed: ${capture && capture.error && capture.error.code}`).toBe(true);
  expect(capture.end, "envelope captured no ticks").toBeGreaterThan(0);
  const mid = Math.floor(capture.end / 2);
  await shot(page, "replay-1-live-before-import.png");
  await shotPanel(page, "replay-2-scrubber-panel-live.png");

  // Import + review + digests in ONE synchronous evaluate: the pre-import
  // live digest must not race the rAF loop (the sim is frozen inside review).
  const roundTrip = await page.evaluate(({ text, mid, end }) => {
    const before = window.__replayLiveDigest();
    const maxBefore = window.__replayState().maxTick;
    const imp = window.__replayImport(text);
    if (imp.ok === false) return { ok: false, stage: "import", error: imp.error, before, maxBefore };
    const state = window.__replayState();
    return {
      ok: true,
      before,
      maxBefore,
      state,
      digests: {
        start: window.__replayDigest(0),
        mid: window.__replayDigest(mid),
        end: window.__replayDigest(end),
      },
      tickLabel: (document.getElementById("scrub-tick") || {}).textContent || "",
    };
  }, { text: capture.text, mid, end: capture.end });
  expect(roundTrip.ok, `import failed: ${roundTrip.error && roundTrip.error.code}`).toBe(true);
  expect(roundTrip.state.reviewing, "history review did not engage").toBe(true);
  expect(roundTrip.state.mode).toBe("history");
  expect(roundTrip.state.maxTick).toBe(capture.end);
  expect(roundTrip.tickLabel).toContain("history");
  for (const d of Object.values(roundTrip.digests)) {
    expect(d, "isolated digest missing").toMatch(/^h[0-9a-f]{16}$/);
  }

  // The review window: forced sync cycles must stay fully idle upstream
  // (worm#175 gate), and saved storage must not move.
  const storageBefore = await localStorageSnapshot();
  const apiBeforeReview = apiRequests;
  for (let i = 0; i < FORCED_SYNCS; i++) {
    await page.evaluate(() => window.__serverWorldSync());
    await sleep(150);
  }
  expect(apiRequests, "upstream requests leaked into the review window")
    .toBe(apiBeforeReview);
  await shot(page, "replay-3-history-review.png");
  await shotPanel(page, "replay-4-scrubber-panel-history.png");

  const exitA = await page.evaluate(() => {
    const ok = window.__replayExit();
    return {
      ok,
      liveDigest: window.__replayLiveDigest(),
      state: window.__replayState(),
    };
  });
  expect(exitA.ok, "exitReview failed").toBe(true);
  expect(exitA.state.reviewing).toBe(false);
  expect(exitA.state.mode).toBe("run");
  expect(exitA.state.maxTick).toBe(roundTrip.maxBefore);
  expect(exitA.liveDigest, "exit did not restore the exact live world")
    .toBe(roundTrip.before);
  const storageAfter = await localStorageSnapshot();
  expect(storageAfter, "saved storage changed across the review window")
    .toEqual(storageBefore);

  // Live landmark reads RESUME after exit (the gate lifts, sync works).
  const apiAfterExit = apiRequests;
  await page.evaluate(() => window.__serverWorldSync());
  await sleep(300);
  expect(apiRequests, "live landmark sync did not resume after exit")
    .toBeGreaterThan(apiAfterExit);

  // ---- Session B: reload → rejections → tamper → cross-reload parity -------
  await bootWorm("/"); // fresh page load: the "reload" half of the evidence
  await settleUi(page);

  const rejects = await page.evaluate(({ text }) => {
    const liveBefore = window.__replayLiveDigest();
    const stateBefore = window.__replayState();
    const out = {};
    out.truncated = window.__replayImport(text.slice(0, Math.floor(text.length / 2)));
    const e2 = JSON.parse(text); e2.v = 99;
    out.version = window.__replayImport(JSON.stringify(e2));
    const e3 = JSON.parse(text); e3.config.walls = "TELEPORT";
    out.config = window.__replayImport(JSON.stringify(e3));
    const e4 = JSON.parse(text); e4.tickBounds.end += 1;
    out.bounds = window.__replayImport(JSON.stringify(e4));
    return {
      liveBefore, stateBefore, out,
      liveAfter: window.__replayLiveDigest(),
      stateAfter: window.__replayState(),
    };
  }, { text: capture.text });
  expect(rejects.out.truncated.ok).toBe(false);
  expect(rejects.out.truncated.error.code).toBe("not-json");
  expect(rejects.out.version.ok).toBe(false);
  expect(rejects.out.version.error.code).toBe("unsupported-version");
  expect(rejects.out.config.ok).toBe(false);
  expect(rejects.out.config.error.code).toBe("bad-config");
  expect(rejects.out.bounds.ok).toBe(false);
  expect(rejects.out.bounds.error.code).toBe("bounds-mismatch");
  // No partial mutation: live world + scrubber state byte-identical.
  expect(rejects.liveAfter).toBe(rejects.liveBefore);
  expect(rejects.stateAfter).toEqual(rejects.stateBefore);

  // Tampered anchor: shape-valid but the seeded world no longer matches →
  // rejected at replay, never partially reconstructed.
  const tamper = await page.evaluate(({ text }) => {
    const e = JSON.parse(text);
    e.initial.worm[0].x += 1;
    return window.__replayImport(JSON.stringify(e));
  }, { text: capture.text });
  expect(tamper.ok).toBe(false);
  expect(tamper.error.code).toBe("initial-mismatch");
  expect(rejects.stateAfter.reviewing, "a rejected import must not engage review").toBe(false);

  // Cross-reload parity: the SAME envelope reloaded into a fresh page
  // replays to identical digests at start / middle / end.
  const reloadRound = await page.evaluate(({ text, mid, end }) => {
    const before = window.__replayLiveDigest();
    const imp = window.__replayImport(text);
    if (imp.ok === false) return { ok: false, error: imp.error, before };
    return {
      ok: true,
      before,
      state: window.__replayState(),
      digests: {
        start: window.__replayDigest(0),
        mid: window.__replayDigest(mid),
        end: window.__replayDigest(end),
      },
    };
  }, { text: capture.text, mid, end: capture.end });
  expect(reloadRound.ok, `reload import failed: ${reloadRound.error && reloadRound.error.code}`).toBe(true);
  expect(reloadRound.digests, "digest parity across reload broke")
    .toEqual(roundTrip.digests);

  const exitB = await page.evaluate(() => {
    const ok = window.__replayExit();
    return { ok, liveDigest: window.__replayLiveDigest(), state: window.__replayState() };
  });
  expect(exitB.ok).toBe(true);
  expect(exitB.liveDigest).toBe(reloadRound.before);
  await shot(page, "replay-5-live-after-exit.png");

  // ---- Evidence summary (recorded with the run) ----------------------------
  expect(nonGetRequests, "a non-GET request reached upstream").toBe(0);
  console.log(
    `[worm#150 evidence] seed=${capture.seed} viewport=${VIEWPORT} ` +
    `bundle=*** ` +
    `runTicks=${capture.end} digests=${JSON.stringify(roundTrip.digests)} ` +
    `events=${capture.events.join(",") || "none"} contextLedger=${capture.contextLedger} ` +
    `contextChron=${capture.contextChron} forcedSyncsDuringReview=${FORCED_SYNCS} ` +
    `apiRequestsTotal=${apiRequests} nonGet=${nonGetRequests}`,
  );
});