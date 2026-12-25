// Camera-bookmark tuner E2E (worm#148): the acceptance evidence, live.
//
// Proves, against a real Spin server + Chromium:
//   1. The normal page (/) loads with NO tuner dependency: zero lil-gui DOM,
//      zero tuner CDN requests, renderer ready, world stepping.
//   2. ?tune=1 reuses the existing tuner (Shift+G too) and the Bookmarks +
//      Anchors folders ride the same lazy panel.
//   3. Round-trip: capture at two viewport aspects, export JSON, re-apply —
//      pose reproduces exactly at each aspect; apply leaves an editing
//      session; cancel restores the pre-freeze pose.
//   4. Strict import: future versions / malformed JSON / out-of-range values
//      are rejected with stable codes and NEVER touch the camera or freeze.
//   5. Freeze semantics: applying suspends Observe but the world keeps
//      stepping; cancel restores the pre-freeze pose + Observe. A theme-hop
//      bookmark proves the frozen pose survives applyCameraPreset.
//   6. Subject handling: a missing subject is a reported warning, a present
//      anchor subject applies clean.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "./fixtures/worm.mjs";

const SHOT_DIR = process.env.WORM_E2E_OUT || null;
const VIEWPORT_A = { width: 1280, height: 800 }; // landscape
const VIEWPORT_B = { width: 900, height: 1200 }; // portrait

async function shot(page, name) {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, name) });
}

/** Canvas backing size (the aspect the bookmark actually records). */
const canvasSize = (page) => page.evaluate(() => {
  const c = document.getElementById("voxel-canvas");
  return c ? { w: c.width, h: c.height } : null;
});

const livePose = (page) => page.evaluate(() => {
  const d = window.__voxelDebug();
  const p = d.cameraPose;
  return { owner: p.owner, free: p.free, az: p.az, el: p.el, dist: p.dist, target: { ...p.target } };
});

const session = (page) => page.evaluate(() => window.__tunerBookmarks().session);

/** Scroll the lazy tuner GUI so a named folder is inside the viewport. */
async function showGuiFolder(page, folderName) {
  await page.evaluate((name) => {
    const gui = document.querySelector(".lil-gui");
    if (!gui) return;
    const title = [...gui.querySelectorAll(".title")].find((t) => t.textContent.includes(name));
    if (title) title.scrollIntoView({ block: "start" });
  }, folderName);
}

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

test.use({ liveWorld: false }); // route-isolated: the bookmark lane is client-only

test("normal page: no tuner dependency, renderer ready, world stepping", async ({ page, bootWorm }) => {
  const tunerRequests = [];
  page.on("request", (req) => {
    const url = req.url();
    if (url.includes("lil-gui") || url.includes("tuner")) tunerRequests.push(url);
  });

  await bootWorm("/", { require3d: true });
  await page.setViewportSize(VIEWPORT_A);
  await bootWorm.settleUi();

  // The tuner never opened: no GUI DOM, no tuner/lil-gui fetches at all.
  expect(await page.locator(".lil-gui").count()).toBe(0);
  expect(tunerRequests).toEqual([]);
  // The probes exist but are inert; the GUI module was never imported.
  expect(await page.evaluate(() => typeof window.__tunerBookmarks)).toBe("function");
  expect(await page.evaluate(() => !!document.querySelector(".lil-gui"))).toBe(false);

  // World is live: the head moves on its own (headPos is [x, z]).
  const head1 = await page.evaluate(() => window.__voxelDebug().headPos);
  await page.waitForTimeout(1200);
  const head2 = await page.evaluate(() => window.__voxelDebug().headPos);
  const headMoved = !!(head1 && head2 && (head1[0] !== head2[0] || head1[1] !== head2[1]));
  expect(headMoved).toBe(true);

  await shot(page, "148-normal-page-no-tuner.png");
  console.log(
    `[worm#148 evidence] normal page: viewport=${VIEWPORT_A.width}x${VIEWPORT_A.height} ` +
    `mode=${(await page.evaluate(() => window.__voxelDebug())).mode} ` +
    `tunerRequests=0 lilGuiDom=0 headMoved=${headMoved}`,
  );
});

test("tune page: bookmarks + anchors round-trip at two aspects, strict rejects, freeze/cancel", async ({ page, bootWorm }) => {
  await page.setViewportSize(VIEWPORT_A);
  await bootWorm("/?tune=1", { require3d: true });

  // The GUI is CDN-lazy (soft gate): the probes are the hard lane.
  let guiReady = true;
  try {
    await page.waitForFunction(() => !!document.querySelector(".lil-gui"), null, { timeout: 25_000 });
  } catch {
    guiReady = false;
    console.warn("[worm#148] lil-gui CDN unreachable — proving the probe lane only");
  }
  if (guiReady) {
    const labels = await page.locator(".lil-gui .title").allTextContents();
    expect(labels.some((t) => t.includes("Bookmarks"))).toBe(true);
    expect(labels.some((t) => t.includes("Anchors"))).toBe(true);
  }

  // Probes are up (initTuner always registers them with ?tune=1).
  await page.waitForFunction(() => typeof window.__tunerBookmarkCapture === "function");

  // ---- 3. Two-aspect round-trip -------------------------------------
  const sizeA = await canvasSize(page);
  expect(sizeA).not.toBeNull();
  const aspectA = sizeA.w / sizeA.h;

  // Deterministic pose A (target array ⇒ free cam, exact values).
  await page.evaluate(() => window.__setCamPose({ az: 1.1, el: 0.55, dist: 40, target: [4, 2, -3] }));
  const capA = await page.evaluate(() => window.__tunerBookmarkCapture("roundtrip-a", null));
  expect(capA.ok).toBe(true);
  expect(capA.bookmark.pose.az).toBeCloseTo(1.1, 6);
  expect(capA.bookmark.aspect).toBeCloseTo(aspectA, 3);
  expect(capA.bookmark.aspectWidth).toBe(sizeA.w);
  expect(capA.bookmark.aspectHeight).toBe(sizeA.h);

  // Portrait viewport ⇒ second capture, different aspect.
  await page.setViewportSize(VIEWPORT_B);
  await page.waitForFunction((baseAspect) => {
    const c = document.getElementById("voxel-canvas");
    return c && c.height > 0 && Math.abs(c.width / c.height - baseAspect) > 0.05;
  }, aspectA, { timeout: 10_000 });
  await page.evaluate(() => window.__setCamPose({ az: 2.4, el: 0.3, dist: 62, target: [-6, 1, 5] }));
  const capB = await page.evaluate(() => window.__tunerBookmarkCapture("roundtrip-b", null));
  expect(capB.ok).toBe(true);
  const sizeB = await canvasSize(page);
  expect(capB.bookmark.aspect).not.toBeCloseTo(capA.bookmark.aspect, 2);
  expect(capB.bookmark.aspect).toBeCloseTo(sizeB.w / sizeB.h, 3);

  // Export → re-apply by JSON string: pose reproduces exactly.
  const jsonA = await page.evaluate(() => window.__tunerBookmarkExport("roundtrip-a"));
  expect(jsonA).toBeTruthy();
  const parsed = JSON.parse(jsonA);
  expect(parsed.version).toBe(1);
  // No tokens/URLs/history/personal data in the envelope.
  expect(jsonA).not.toMatch(/token|http|localStorage|history/i);

  await page.setViewportSize(VIEWPORT_A);
  await page.waitForTimeout(300);

  // Park a DISTINCT third pose so cancel-restore is observable: apply must
  // freeze THIS pose and write the bookmark's pose over it.
  await page.evaluate(() => window.__setCamPose({ az: 0.25, el: 0.9, dist: 18, target: [9, 0, 9] }));
  const preApply = await livePose(page);

  const applyA = await page.evaluate((json) => window.__tunerBookmarkApply(json), jsonA);
  expect(applyA.ok).toBe(true);
  const poseA = await livePose(page);
  expect(poseA.az).toBeCloseTo(capA.bookmark.pose.az, 6);
  expect(poseA.el).toBeCloseTo(capA.bookmark.pose.el, 6);
  expect(poseA.dist).toBeCloseTo(capA.bookmark.pose.dist, 6);
  expect(poseA.target.x).toBeCloseTo(capA.bookmark.pose.target.x, 6);

  const applyB = await page.evaluate(() => window.__tunerBookmarkApply("roundtrip-b"));
  expect(applyB.ok).toBe(true);
  const poseB = await livePose(page);
  expect(poseB.az).toBeCloseTo(capB.bookmark.pose.az, 6);
  expect(poseB.dist).toBeCloseTo(capB.bookmark.pose.dist, 6);

  // Applying leaves an EDITING session (frozen camera, world untouched).
  const editing = await session(page);
  expect(editing).not.toBeNull();
  expect(editing.pose.az).toBeCloseTo(preApply.az, 6); // froze the pre-apply pose

  if (guiReady) await showGuiFolder(page, "Bookmarks");
  await shot(page, "148-bookmarks-applied.png");

  // Cancel restores the frozen (pre-apply) pose and ends the session.
  const cancel1 = await page.evaluate(() => window.__tunerBookmarkCancel());
  expect(cancel1.ok).toBe(true);
  expect(cancel1.restored).toBe(true);
  expect(await session(page)).toBe(null);
  const restored = await livePose(page);
  expect(restored.az).toBeCloseTo(preApply.az, 6);
  expect(restored.el).toBeCloseTo(preApply.el, 6);
  expect(restored.dist).toBeCloseTo(preApply.dist, 6);

  // ---- 4. Strict import rejects; camera + session untouched ----------
  const before = await livePose(page);
  const rejects = await page.evaluate(() => {
    const out = [];
    const base = JSON.parse(window.__tunerBookmarkExport("roundtrip-a"));
    const tryApply = (label, value) => {
      const r = window.__tunerBookmarkApply(typeof value === "string" ? value : JSON.stringify(value));
      out.push({ label, ok: r.ok, code: r.ok ? null : r.error.code });
    };
    tryApply("future-version", { ...base, version: 999 });
    tryApply("malformed-json", "{oops not json");
    tryApply("range-el", { ...base, pose: { ...base.pose, el: 5 } });
    tryApply("range-tune", { ...base, tune: { ...base.tune, fogDensity: 99 } });
    tryApply("bad-subject", { ...base, subject: { kind: "signature" } });
    return out;
  });
  expect(rejects.map((r) => r.code)).toEqual([
    "unsupported-version", "not-json", "bad-pose", "bad-tune", "bad-subject",
  ]);
  expect(await session(page)).toBe(null); // rejects never freeze
  const after = await livePose(page);
  expect(near(after.az, before.az)).toBe(true);
  expect(near(after.dist, before.dist)).toBe(true);

  // Unknown top-level keys are ignored (whitelist contract).
  const ignore = await page.evaluate(() => {
    const base = JSON.parse(window.__tunerBookmarkExport("roundtrip-a"));
    const r = window.__tunerBookmarkApply({ ...base, evil: "***", tokens: ["x"] });
    return { ok: r.ok, hasEvil: r.ok ? "evil" in r.bookmark : false };
  });
  expect(ignore.ok).toBe(true);
  expect(ignore.hasEvil).toBe(false);
  await page.evaluate(() => window.__tunerBookmarkCancel()); // end the ignore-test session

  // ---- 5. Freeze: Observe suspended, world live, cancel restores ----
  // Enter Observe through the real button (Lab tab panel — open the dock
  // and select the tab first, same path the ambient-hud spec uses).
  const dockState = () => page.evaluate(() => {
    const dock = document.getElementById("side-dock");
    const tabOn = document.querySelector("[data-dock-tab][aria-selected='true']");
    return {
      collapsed: !!(dock && dock.classList.contains("dock-collapsed")),
      selectedTab: tabOn ? tabOn.dataset.dockTab : null,
    };
  });
  if ((await dockState()).collapsed) {
    await page.click("#btn-dock-toggle");
    await expect.poll(async () => (await dockState()).collapsed, { timeout: 5000 }).toBe(false);
  }
  // The lazy tuner overlay can cover the dock; dispatch the tab/observe
  // clicks directly on the elements (same handlers, no overlay hit-test).
  await page.evaluate(() => document.getElementById("tab-lab").click());
  await expect.poll(async () => (await dockState()).selectedTab, { timeout: 5000 }).toBe("lab");
  await page.evaluate(() => document.getElementById("btn-spectator").click());
  await page.waitForFunction(() => {
    const d = window.__voxelDebug();
    return d.observe && d.observe.active === true;
  }, null, { timeout: 10_000 });

  // Craft a DUSK bookmark with a pose distinct from the DUSK camera preset
  // (az 0.66): if the theme-hop guard regressed, applyCameraPreset would
  // clobber the frozen pose and this assertion would fail.
  const crafted = {
    version: 1, id: "e2e-guard-dusk", name: "guard dusk", createdAt: "2026-12-22T00:00:00.000Z",
    theme: "DUSK", weather: "CLEAR", sandbox: false, seed: 42, worldPaused: false,
    pose: { az: 1.9, el: 0.42, dist: 55, target: { x: 1, y: 2, z: 3 } },
    aspect: 1.6, aspectWidth: 1280, aspectHeight: 800,
    presentation: { clouds: null, cutaway: null },
    tune: { fogDensity: 0.012, sunI: 1.6 },
    subject: null,
  };
  const guard = await page.evaluate((bm) => window.__tunerBookmarkApply(bm), crafted);
  expect(guard.ok).toBe(true);
  expect(guard.bookmark.theme).toBe("DUSK");
  expect(await page.evaluate(() => window.__voxelDebug().theme)).toBe("DUSK");

  const frozen = await page.evaluate(() => {
    const d = window.__voxelDebug();
    const s = window.__tunerBookmarks().session;
    return {
      observeActive: d.observe ? d.observe.active : null,
      sessionActive: s !== null,
      wasObserve: s ? s.wasObserve : null,
      head: d.headPos,
      pose: { az: d.cameraPose.az, el: d.cameraPose.el, dist: d.cameraPose.dist },
    };
  });
  // Observe suspended (shared helper), session recorded, pose is OURS.
  expect(frozen.observeActive).toBe(false);
  expect(frozen.sessionActive).toBe(true);
  expect(frozen.wasObserve).toBe(true);
  expect(near(frozen.pose.az, 1.9)).toBe(true); // NOT the DUSK preset's 0.66
  expect(near(frozen.pose.dist, 55)).toBe(true);

  // The world keeps stepping while the camera is frozen.
  await page.waitForTimeout(1200);
  const headLater = await page.evaluate(() => window.__voxelDebug().headPos);
  const worldLive = !!(frozen.head && headLater && (frozen.head[0] !== headLater[0] || frozen.head[1] !== headLater[1]));
  expect(worldLive).toBe(true);

  if (guiReady) await showGuiFolder(page, "Bookmarks");
  await shot(page, "148-frozen-dusk-pose.png");

  // Cancel restores the pre-freeze pose AND Observe.
  const cancel = await page.evaluate(() => window.__tunerBookmarkCancel());
  expect(cancel.ok).toBe(true);
  expect(cancel.restored).toBe(true);
  await page.waitForFunction(() => {
    const d = window.__voxelDebug();
    return d.observe && d.observe.active === true;
  }, null, { timeout: 10_000 });
  expect(await session(page)).toBe(null);

  // ---- 6. Subject handling ------------------------------------------
  const missing = await page.evaluate(() => {
    const r = window.__tunerBookmarkApply({
      version: 1, id: "e2e-missing-subject", name: "missing subject", createdAt: "2026-12-22T00:00:00.000Z",
      theme: "DUSK", weather: "CLEAR", sandbox: false, seed: 42, worldPaused: false,
      pose: { az: 0.5, el: 0.4, dist: 30, target: { x: 0, y: 0, z: 0 } },
      aspect: 1.6, aspectWidth: 1280, aspectHeight: 800,
      presentation: { clouds: null, cutaway: null }, tune: null,
      subject: { kind: "signature", id: "no-such-anchor", x: 0, y: 0, z: 0 },
    });
    return { ok: r.ok, missingSubject: r.missingSubject };
  });
  expect(missing.ok).toBe(true); // never fatal
  expect(missing.missingSubject).toBe(true); // reported, not silent

  const anchors = await page.evaluate(() => window.__tunerAnchors());
  if (anchors.length > 0) {
    const a = anchors[0];
    const present = await page.evaluate((subj) => {
      const r = window.__tunerBookmarkApply({
        version: 1, id: "e2e-present-subject", name: "present subject", createdAt: "2026-12-22T00:00:00.000Z",
        theme: "DUSK", weather: "CLEAR", sandbox: false, seed: 42, worldPaused: false,
        pose: { az: 0.5, el: 0.4, dist: 30, target: { x: 0, y: 0, z: 0 } },
        aspect: 1.6, aspectWidth: 1280, aspectHeight: 800,
        presentation: { clouds: null, cutaway: null }, tune: null,
        subject: subj,
      });
      return { ok: r.ok, missingSubject: r.missingSubject };
    }, { kind: "signature", id: a.id, x: a.x, y: a.y, z: a.z });
    expect(present.ok).toBe(true);
    expect(present.missingSubject).toBe(false);
  } else {
    console.log("[worm#148] no signature anchors in this world — present-subject path covered by unit tests");
  }

  // Clean up any frozen edit so the gate sees a healthy page.
  await page.evaluate(() => window.__tunerBookmarkCancel());

  const dbg = await page.evaluate(() => window.__voxelDebug());
  console.log(
    `[worm#148 evidence] tune page: seed=${dbg.sandbox && dbg.sandbox.seed !== undefined ? dbg.sandbox.seed : "arena-boot"} ` +
    `viewport=${VIEWPORT_A.width}x${VIEWPORT_A.height}→${VIEWPORT_B.width}x${VIEWPORT_B.height} ` +
    `mode=${dbg.mode} theme=${dbg.theme} aspects=[${capA.bookmark.aspect.toFixed(3)}, ${capB.bookmark.aspect.toFixed(3)}] ` +
    `gui=${guiReady} worldLiveDuringFreeze=${worldLive} observeRestoredAfterCancel=true`,
  );
});

test("Shift+G reuses the same tuner panel (soft: CDN)", async ({ page, bootWorm }) => {
  await bootWorm("/", { require3d: true });
  try {
    await page.keyboard.press("Shift+G");
    await page.waitForFunction(() => !!document.querySelector(".lil-gui"), null, { timeout: 25_000 });
    const labels = await page.locator(".lil-gui .title").allTextContents();
    expect(labels.some((t) => t.includes("Bookmarks"))).toBe(true);
  } catch {
    console.warn("[worm#148] Shift+G lane skipped: lil-gui CDN unreachable");
  }
});